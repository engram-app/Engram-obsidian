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
 * In memory only: an edit from an earlier session is not checked.
 */
import * as Y from "yjs";
import { CONTENT_KEY, frontmatterOf, rawFrontmatterOf } from "./frontmatter-codec";
import { keptBothSides } from "./lca-merge";
import { toLf } from "./line-endings";

interface EarlyEdit {
	/** The doc's state before the edit, and what each side added since. */
	before: Uint8Array;
	ours: Uint8Array[];
	theirs: Uint8Array[];
}

interface NoteState {
	doc: Y.Doc;
	body: string;
	/** Not all of it could be read: it builds on changes that are missing. */
	partial: boolean;
}

function stateOf(updates: Uint8Array[]): NoteState {
	const doc = new Y.Doc();
	for (const u of updates) Y.applyUpdate(doc, u);
	const partial = doc.store.pendingStructs !== null || doc.store.pendingDs !== null;
	return { doc, body: bodyOf(doc), partial };
}

const bodyOf = (doc: Y.Doc) => toLf(doc.getText(CONTENT_KEY).toJSON());

/** Did both sides set one property, or the unreadable block, to other values? The
 *  doc keeps one of them. */
function propertiesClash(base: Y.Doc, mine: Y.Doc, theirs: Y.Doc): boolean {
	const clash = (read: (doc: Y.Doc) => Record<string, string>) => {
		const [b, m, t] = [read(base), read(mine), read(theirs)];
		return Object.keys({ ...b, ...m, ...t }).some(
			(k) => m[k] !== b[k] && t[k] !== b[k] && m[k] !== t[k],
		);
	};
	return clash((d) => frontmatterOf(d).values) || clash(rawFrontmatterOf);
}

export class EarlyEdits {
	private readonly edits = new Map<string, EarlyEdit>();

	/** Call right before a file edit goes into `doc`. */
	start(noteId: string, doc: Y.Doc): void {
		if (this.edits.has(noteId)) return; // this one is checked together with the last
		this.edits.set(noteId, { before: Y.encodeStateAsUpdate(doc), ours: [], theirs: [] });
	}

	/** An update the doc just took. */
	add(noteId: string, update: Uint8Array, from: "ours" | "theirs"): void {
		this.edits.get(noteId)?.[from].push(update);
	}

	/** Did the server's changes and the local ones mix in `doc`? Returns a doc of
	 *  the local side alone, whose text needs a copy; null when all is well. */
	mixed(noteId: string, doc: Y.Doc): Y.Doc | null {
		const edit = this.edits.get(noteId);
		if (!edit || edit.theirs.length === 0) return null;
		const known = Y.mergeUpdates([edit.before, ...edit.theirs]);
		const base = stateOf([edit.before]);
		const mine = stateOf([edit.before, ...edit.ours]);
		const theirs = stateOf([known]);
		// Changes made on top of the edit are missing from `theirs`: the doc has more
		// than the merge then, and only the part made beside the edit is judged.
		const now = theirs.partial ? null : bodyOf(doc);
		if (
			propertiesClash(base.doc, mine.doc, theirs.doc) ||
			!keptBothSides(base.body, mine.body, theirs.body, now)
		)
			return mine.doc;
		// More may come in another part: it is checked on top of this one.
		if (theirs.partial) this.edits.delete(noteId);
		else Object.assign(edit, { before: known, theirs: [] });
		return null;
	}

	drop(noteId: string): void {
		this.edits.delete(noteId);
	}

	clear(): void {
		this.edits.clear();
	}

	/** Forget the edits of every note but `waiting`. */
	keepOnly(waiting: (noteId: string) => boolean): void {
		for (const id of [...this.edits.keys()]) if (!waiting(id)) this.edits.delete(id);
	}
}
