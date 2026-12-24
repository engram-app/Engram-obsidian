/**
 * File edits that went into a note's doc before this device knew the server's
 * news (#835).
 *
 * Obsidian starts and takes in what changed while it was closed; a file changes
 * while the device is offline. The other device's edit then meets it as a
 * concurrent change, and where both sides moved paragraphs, Yjs mixes the two
 * into a text neither device had. So the note's state from just before the edit
 * is kept until the device has caught up, and each server change is checked: did
 * the two sides mix (`mixed`)? Then the local text gets a copy.
 *
 * That state is saved beside the doc (`save`), so an edit from an earlier session
 * is checked too: the doc has it, and its row may read as synced (#818).
 */
import * as Y from "yjs";
import { CONTENT_KEY, frontmatterOf, rawFrontmatterOf } from "./frontmatter-codec";
import { keptBothSides } from "./lca-merge";
import { toLf } from "./line-endings";
import { type DeleteRanges, dsCovers } from "./yjs-covers";

/** One update of the server: as it came, and what of it was new to the doc. */
interface ServerUpdate {
	raw: Uint8Array;
	news: Uint8Array | null;
}

interface EarlyEdit {
	/** The doc's state before the edit, and what each side added since. */
	before: Uint8Array;
	ours: Uint8Array[];
	theirs: ServerUpdate[];
}

/** The note as `updates` make it. What builds on changes that are not among them
 *  is left out: it was made knowing the other side, or its first part is still to
 *  come. */
function docOf(updates: Uint8Array[]): Y.Doc {
	const doc = new Y.Doc();
	for (const u of updates) Y.applyUpdate(doc, u);
	doc.store.pendingStructs = null;
	doc.store.pendingDs = null;
	return doc;
}

const bodyOf = (doc: Y.Doc) => toLf(doc.getText(CONTENT_KEY).toJSON());

/** May the server have had our edits when it sent `update`? Its deletions then
 *  include ours, and nothing tells which of them the other device made too. */
function mayHoldOurs(update: Uint8Array, ours: Uint8Array): boolean {
	const { to } = Y.parseUpdateMeta(update);
	for (const [client, clock] of Y.parseUpdateMeta(ours).from)
		if ((to.get(client) ?? 0) > clock) return true;
	const deleted = deletedBy(ours);
	return deleted.size > 0 && dsCovers(deletedBy(update), deleted);
}

const deletedBy = (update: Uint8Array): DeleteRanges => Y.decodeUpdate(update).ds.clients;

/** Did the other device add or delete text right where our edits deleted some?
 *  Then it may have deleted that too, and put it back elsewhere or anew.
 *  `asSent` has its updates as they came. */
function changedWhereWeDeleted(base: Y.Doc, asSent: Y.Doc, ours: Uint8Array): boolean {
	const deleted = deletedBy(ours);
	const gone = deletedBy(Y.mergeUpdates([Y.encodeStateAsUpdate(base), ours]));
	const { from } = Y.parseUpdateMeta(ours);
	const known = Y.decodeStateVector(Y.encodeStateVector(base));
	let [weDeleted, theyChanged] = [false, false];
	for (let i = asSent.getText(CONTENT_KEY)._start; i !== null; i = i.right) {
		const { client, clock } = i.id;
		if (clock >= (from.get(client) ?? Number.POSITIVE_INFINITY)) continue; // ours
		if (clock >= (known.get(client) ?? 0)) theyChanged = true;
		else if (i.deleted) {
			const end = clock + i.length;
			weDeleted ||= (deleted.get(client) ?? []).some(
				(r) => r.clock < end && clock < r.clock + r.len,
			);
			theyChanged ||= !dsCovers(gone, new Map([[client, [{ clock, len: i.length }]]]));
		} else [weDeleted, theyChanged] = [false, false];
		if (weDeleted && theyChanged) return true;
	}
	return false;
}

/** What is left of the text of `base` in `mine`: only the characters that never
 *  went away, not equal ones typed since. */
function keptOf(base: Y.Doc, mine: Y.Doc): string {
	const known = Y.decodeStateVector(Y.encodeStateVector(base));
	let text = "";
	for (let i = mine.getText(CONTENT_KEY)._start; i !== null; i = i.right)
		if (!i.deleted && i.id.clock < (known.get(i.id.client) ?? 0))
			text += i.content.getContent().join("");
	return toLf(text);
}

/** Does `now` have another value of a property, or of the unreadable block, than
 *  the two sides' changes make? The doc keeps one of two values, and the one it
 *  keeps can be a value that a side only put back. */
function propertiesClash(base: Y.Doc, mine: Y.Doc, theirs: Y.Doc, now: Y.Doc): boolean {
	const clash = (read: (doc: Y.Doc) => Record<string, string>) => {
		const [b, m, t, n] = [read(base), read(mine), read(theirs), read(now)];
		return Object.keys({ ...b, ...m, ...t, ...n }).some((k) => {
			const both = m[k] !== b[k] && t[k] !== b[k] && m[k] !== t[k];
			return both || n[k] !== (m[k] === b[k] ? t[k] : m[k]);
		});
	};
	return clash((d) => frontmatterOf(d).values) || clash(rawFrontmatterOf);
}

/** What `doc` has that `before`, an older state of it, does not. Through a doc's
 *  `update` event: the difference of the two states would hold every deletion
 *  `doc` ever had, not only the ones made since. */
function madeSince(before: Uint8Array, doc: Y.Doc): Uint8Array[] {
	const old = docOf([before]);
	const since: Uint8Array[] = [];
	old.on("update", (u: Uint8Array) => since.push(u));
	Y.applyUpdate(old, Y.encodeStateAsUpdate(doc));
	return since;
}

export class EarlyEdits {
	private readonly edits = new Map<string, EarlyEdit>();

	/** `save`: keep a note's `before` across a restart; null forgets it. */
	constructor(
		private readonly save: (noteId: string, before: Uint8Array | null) => void = () => {},
	) {}

	/** The doc was loaded from its store, with a `before` that was saved for it. */
	resume(noteId: string, before: Uint8Array, doc: Y.Doc): void {
		if (this.edits.has(noteId)) return;
		this.edits.set(noteId, { before, ours: madeSince(before, doc), theirs: [] });
	}

	/** Call right before a file edit goes into `doc`. */
	start(noteId: string, doc: Y.Doc): void {
		if (this.edits.has(noteId)) return; // this one is checked together with the last
		const before = Y.encodeStateAsUpdate(doc);
		this.edits.set(noteId, { before, ours: [], theirs: [] });
		this.save(noteId, before);
	}

	has(noteId: string): boolean {
		return this.edits.has(noteId);
	}

	/** A local update the doc just took. */
	add(noteId: string, update: Uint8Array): void {
		this.edits.get(noteId)?.ours.push(update);
	}

	/** An update of the server, right BEFORE the doc takes it. As it came: the doc's
	 *  own `update` event leaves out what the doc had deleted already, and does not
	 *  come at all when that is everything. A line that both sides took out, and the
	 *  other device put back, would then look as if that device had never touched it. */
	receive(noteId: string, raw: Uint8Array): void {
		const edit = this.edits.get(noteId);
		if (!edit) return;
		try {
			Y.decodeUpdate(raw);
		} catch {
			return; // malformed: the doc refuses it too
		}
		edit.theirs.push({ raw, news: null });
	}

	/** The part of it that was new to the doc. */
	took(noteId: string, news: Uint8Array): void {
		const theirs = this.edits.get(noteId)?.theirs ?? [];
		const last = theirs[theirs.length - 1];
		if (last) last.news = news;
	}

	/** Did the server's changes and the local ones mix in the doc? Returns a doc of
	 *  the local side alone, whose text needs a copy; null when all is well.
	 *  Only what the two sides did beside each other is judged: what was made on
	 *  top of both is not in either (`docOf`). */
	mixed(noteId: string): Y.Doc | null {
		const edit = this.edits.get(noteId);
		if (!edit || edit.theirs.length === 0 || edit.ours.length === 0) return null;
		const ours = Y.mergeUpdates(edit.ours);
		let guessed = false;
		const news = edit.theirs.flatMap(({ raw, news }) => {
			if (!mayHoldOurs(raw, ours)) return [raw];
			guessed = true;
			return news ? [news] : [];
		});
		const known = Y.mergeUpdates([edit.before, ...news]);
		const [base, mine, theirs, asSent] = [
			docOf([edit.before]),
			docOf([edit.before, ours]),
			docOf([known]),
			docOf([edit.before, ...edit.theirs.map((u) => u.raw)]),
		];
		const now = docOf([mine, theirs].map((d) => Y.encodeStateAsUpdate(d)));
		if (
			(guessed && changedWhereWeDeleted(base, asSent, ours)) ||
			// A value that lost to ours counts as deleted in `theirs`, and one that we
			// replaced does in `asSent`: only what both show is their doing.
			(propertiesClash(base, mine, theirs, now) &&
				propertiesClash(base, mine, asSent, now)) ||
			!keptBothSides(
				bodyOf(base),
				bodyOf(mine),
				bodyOf(theirs),
				bodyOf(now),
				guessed ? keptOf(base, mine) : null,
			)
		)
			return mine;
		// More may come in another part: it is checked on top of this one.
		Object.assign(edit, { before: known, theirs: [] });
		this.save(noteId, known);
		return null;
	}

	drop(noteId: string): void {
		if (this.edits.delete(noteId)) this.save(noteId, null);
	}

	/** The docs are unloaded; what was saved stays. */
	clear(): void {
		this.edits.clear();
	}

	/** Forget the edits of every note but `waiting`. */
	keepOnly(waiting: (noteId: string) => boolean): void {
		for (const id of [...this.edits.keys()]) if (!waiting(id)) this.drop(id);
	}
}
