// The live editor<->Y.Text binding: a self-contained CM6 ViewPlugin that
// CodeMirror owns.
//
// Derived from No-Instructions/Relay (MIT); see THIRD-PARTY-NOTICES.md.
// One instance is created PER EditorView, so it
// is re-created automatically whenever Obsidian rebuilds a leaf's editor — no
// Compartment to be wiped by setViewData, no poll, no re-bind race, no double
// bind. That structurally erases the whole file-switch wedge class.
//
// It bridges directly (like LiveNode): observe Y.Text deltas -> editor.dispatch;
// forward local editor changes -> Y.Text. An origin (Y side) + an annotation (CM
// side) guard the echo loop. There is NO yCollab/ySync layer, so the elaborate
// native-undo rerouting yCollab required is simply gone: a native undo is just
// more editor changes the plugin forwards to Y.Text as ordinary deltas. Every
// paint of doc content goes through `syncDispatch`, which keeps it out of CM6
// history: otherwise Ctrl+Z undoes a REMOTE edit and forwards the inverse as a
// local one, reverting it on every device (Engram#2480). That holds for the drift
// repair too, so undo cannot bring back typing it takes away: that goes into a
// copy first.
//
// Doc hydration is async (the anti-lag design): the plugin binds immediately
// against the resident (possibly still-hydrating) Y.Text and does the initial
// reconcile once `ready` resolves, so opening a note never blocks on the
// IndexedDB replay.
//
// The bound Y.Text is the note BODY only (frontmatter lives in a separate Y.Map
// handled by CrdtFrontmatterHook); in Live Preview the CM document is body-only
// too, so editor text and Y.Text are directly comparable: both hold LF (the
// doc is LF-only, ../line-endings.ts). A doc can still hold a CR until the
// server room heals it (a doc from before that rule, or a live update from an
// old plugin); only the room removes those, so meanwhile the binding reads the
// doc through its LF view and maps its own edits back to raw offsets.

import { Annotation, type ChangeSpec, Transaction } from "@codemirror/state";
import { type EditorView, type PluginValue, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import type * as Y from "yjs";
import { noteRef } from "../../note-ref";
import { rlog } from "../../remote-log";
import type { UndecidedEditor } from "../../sync";
import { isDestroyedError } from "../destroyed-error";
import { fenceGap } from "../frontmatter-codec";
import { hasCr, lfEditsToRaw, toLf } from "../line-endings";
import { bodyWasEmptied, liftBodyFence } from "../note-seed";
import {
	applyCmChangesToYText,
	type CmChangeSpec,
	textDiffToChangeSpec,
	wholeCharEdit,
	type YDeltaEntry,
	yDeltaToChangeSpec,
} from "./cm-yjs-bridge";
import { keepShownText, type OwnCopy, retryUntilKept, type WaitingEditor } from "./keep-shown-text";
import {
	classifyEditSpan,
	decideLoadedReconcile,
	decideOtherNote,
	decideReconcile,
	type EditorOwnerInfo,
	fmCreationBodyDiff,
	frontmatterPrefixLen,
	holdsAllOf,
	needsReattach,
	ownedMarkdownPath,
	type ReconcileAction,
} from "./live-binding-decisions";
import { NoteHold, type Pane } from "./note-hold";

/** Interval for the drift backstop. */
const DRIFT_CHECK_MS = 3000;
/** How often an editor of a renamed note asks whether the id map has followed. */
const ID_FOLLOWS_MS = 50;

/** Shift CM change offsets past `block` ("" leaves them untouched). Used to map
 *  body-Y.Text coordinates to the editor's coordinates when a frontmatter block
 *  starts the CM document (Source mode). */
function shiftChanges(changes: CmChangeSpec[], block: string): CmChangeSpec[] {
	const n = block.length;
	if (n === 0) return changes;
	const shifted = changes.map((c) => ({ from: c.from + n, to: c.to + n, insert: c.insert }));
	// A block with no line break at its end is the whole text: the first insert follows it.
	const first = shifted.find((c) => c.insert !== "");
	if (first) first.insert = fenceGap(block, first.insert) + first.insert;
	return shifted;
}

/** Editor (LF view) forward edits mapped onto a doc that may hold a CR. */
function toRawEdits(
	text: Y.Text,
	changes: Array<{ fromA: number; toA: number; insert: string }>,
): Array<{ fromA: number; toA: number; insert: string }> {
	const view = changes.map((c) => ({ from: c.fromA, to: c.toA, insert: c.insert }));
	return lfEditsToRaw(text.toJSON(), view).map((c) => ({
		fromA: c.from,
		toA: c.to,
		insert: c.insert,
	}));
}

/** Lift a fence an old plugin left in the body before the doc is compared
 *  with the editor, which holds that block as frontmatter: otherwise the
 *  reconcile paints the fence in a second time below the real one. One
 *  transaction (`liftBodyFence`); the body's CRs are the room's to remove. */
function healOnOpen(text: Y.Text, origin: unknown): void {
	if (text.doc) liftBodyFence(text.doc, origin);
}

/** Marks editor dispatches that ORIGINATE from a Y.Text delta (or the initial
 *  reconcile) so update() does not echo them back into the Y.Text. Value = the
 *  EditorView the sync targeted (mirrors y-codemirror's ySyncAnnotation). */
const ySyncAnnotation = Annotation.define<EditorView>();

/** Dispatch doc-originated changes into `view`. Ported from Relay's
 *  `syncDispatchAnnotations` (single-user history): the echo guard, plus
 *  `addToHistory: false` so the user's undo stack holds only their own edits
 *  (CM6 maps those through this change instead), plus `remote` to mark it as
 *  another actor's. Every paint of doc content uses it. */
function syncDispatch(view: EditorView, changes: ChangeSpec): void {
	view.dispatch({
		changes,
		annotations: [
			ySyncAnnotation.of(view),
			Transaction.addToHistory.of(false),
			Transaction.remote.of(true),
		],
	});
}

export interface LiveBindingCoordinator {
	/** Resolve (minting if new) the note_id that keys the resident doc for a path. */
	resolveId(path: string): string;
	/** Where the note with this id is now (`NoteIdMap.pathForId`). */
	pathForId?(noteId: string): string | null;
	/** Sync handle to the resident Y.Text + a ready promise (IndexedDB hydration). */
	residentText(noteId: string): { text: Y.Text; ready: Promise<void> };
	/** Lineage generation of the resident doc (`ProviderRegistry.generationSync`).
	 *  A change means the doc was replaced: re-attach. Optional for doubles. */
	generation?(noteId: string): number;
	/** Open the note's CRDT room (syncStep1) so edits reach the server. */
	enroll(noteId: string): void;
	/** The load gate holds this doc (`ProviderRegistry.awaitsServerState`). */
	awaitsServer(noteId: string): boolean;
	/** It does because the note changed type (`ProviderRegistry.awaitsRetype`). */
	awaitsRetype?(noteId: string): boolean;
	/** This note's first load is not settled (`SyncEngine.isLoadUndecided`): the
	 *  editor and the doc hold two texts. */
	isLoadUndecided?(noteId: string): boolean;
	/** `SyncEngine.holdsUnrecorded`: the doc's text would replace one no sync has
	 *  recorded, so it goes through `loadMergeBase` first. */
	holdsUnrecorded?(noteId: string, shown: string): boolean;
	/** `SyncEngine.openUndecided`: `editor.show` binds it once both are stored. */
	openUndecided?(noteId: string, editor: UndecidedEditor): () => void;
	/** `SyncEngine.keepFileEdit`: asked before the doc's text may replace the
	 *  editor's, and so the file's. */
	keepFileEdit?(noteId: string, viewId: string): Promise<string | null | false>;
	/** `SyncEngine.editorSettled`: an editor that asked is live now, or gone. */
	editorSettled?(noteId: string, viewId: string, left?: boolean): void;
	/** `SyncEngine.editorWaits`: a live editor no longer sends what is typed. */
	editorWaits?(noteId: string, viewId: string): void;
	/** `ProviderRegistry.editorShows`: the editor has this text now. `before`: the
	 *  one that a merge of the file replaced. */
	editorShows?(noteId: string, text: string, before?: string): void;
	/** `ProviderRegistry.editorTypes`: the user edits what the editor showed. */
	editorTypes?(noteId: string, shown: () => string): void;
	/** `SyncEngine.holdText`: keep trying until `text` is in a copy. */
	holdText?(path: string, text: string): void;
	/** Run `cb` once if the load gate opens on an empty server state
	 *  (`ProviderRegistry.onLoadGateOpen`); returns the unsubscribe. */
	onLoadGateOpen(noteId: string, cb: () => void): () => void;
	/** Base for the load gate's reconcile (`SyncEngine.loadMergeBase`). */
	loadMergeBase(path: string, noteId: string): Promise<string | null>;
	/** Write `text` to a conflict copy beside `path`; false on failure. `own`: the
	 *  one this editor has, to be brought up to date. */
	keepConflictCopy(path: string, text: string, own?: OwnCopy): Promise<boolean>;
	/** Viewer refcount: while bound, remote merges paint the editor instead of
	 *  writing disk directly (the editor owns the file). */
	onBind(path: string, viewId: string): void;
	onRelease(path: string, viewId: string): void;
}

let coordinator: LiveBindingCoordinator | null = null;
export function setLiveBindingCoordinator(c: LiveBindingCoordinator | null): void {
	coordinator = c;
}

let viewSeq = 0;

function editorOwner(editor: EditorView): EditorOwnerInfo | undefined {
	return editor.state.field(editorInfoField, false) as EditorOwnerInfo | undefined;
}

/** Has the id map this note at `path`? Yes too when it has it nowhere: what the
 *  path answers then is all there is to know. */
function idIsAt(noteId: string, path: string | null): boolean {
	const at = coordinator?.pathForId ? coordinator.pathForId(noteId) : null;
	return at === null || at === path;
}

/** The markdown file path this editor currently shows, or null when it is not the
 *  leaf's own markdown editor (non-md, no file, or a nested editor such as the
 *  Live Preview table cell — see ownedMarkdownPath). */
function editorPath(editor: EditorView): string | null {
	return ownedMarkdownPath(editor, editorOwner(editor));
}

/** Obsidian has no loaded text for this note: the unload save of a note with
 *  unsaved typing sets `data` to null, empties the editor and rebuilds this
 *  plugin on it (Engram#3239). Anything in the editor then was typed after. */
function editorIsBlanked(editor: EditorView): boolean {
	return editorOwner(editor)?.data === null;
}

/** This update put the note's loaded text in the editor. Obsidian sets `data`
 *  first and tags an in-place load "set", so an undo, a line move or another
 *  plugin's edit on the previous file's text is not a load. An owner without
 *  `data` (not a TextFileView) only has the event to go by. */
function isFileLoad(u: ViewUpdate): boolean {
	if (!u.docChanged) return false;
	const byUser = u.transactions.some((tr) => {
		const event = tr.annotation(Transaction.userEvent);
		return event !== undefined && event !== "set";
	});
	if (byUser) return false;
	const data = editorOwner(u.view)?.data;
	return data === undefined || (data !== null && toLf(data) === u.state.doc.toString());
}

function hasUserEdit(u: ViewUpdate): boolean {
	return u.transactions.some((tr) => tr.isUserEvent("input") || tr.isUserEvent("delete"));
}

export class LiveBindingValue implements PluginValue, Pane {
	private readonly viewId = `lb-${viewSeq++}`;
	private editor: EditorView;
	private path: string | null = null;
	private noteId: string | null = null;
	private ytext: Y.Text | null = null;
	/** The coordinator this binding attached against. A stack rebuild (real
	 *  account/backend/vault switch) swaps the module coordinator AND destroys the
	 *  old doc; path + noteId stay the same, so this is the only signal that the
	 *  editor must re-attach off the now-dead doc. */
	private boundCoordinator: LiveBindingCoordinator | null = null;
	/** Lineage generation of the doc this editor is bound to. */
	private gen = 0;
	/** Forwarding local edits + painting deltas is active (post-reconcile). */
	private ready = false;
	/** The user typed into the editor during the async hydration/defer window
	 *  (edits are in the CM buffer but NOT yet in the doc). Drives the reconcile:
	 *  such edits must be FORWARDED into the doc, never reverted. */
	private dirtySinceAttach = false;
	/** The editor's FULL text as it stood right before the user's first keystroke
	 *  this attach — i.e. the plain on-disk content Obsidian loaded. It is the LCA
	 *  the reconcile needs to forward ONLY the typed hunks into a doc that hydrated
	 *  with remote content the editor never saw, instead of a whole-text diff that
	 *  would delete it. Tracked here rather than read from the SyncEngine's
	 *  BaseStore because that store is only refreshed on the REST push/pull paths
	 *  (CRDT delivery advances the syncState hash alone), so it goes stale for
	 *  live-synced notes. Null = unknown -> two-way fallback. */
	private preEditText: string | null = null;
	/** The editor's text is not the note's yet, so nothing may be read from it or
	 *  painted into it: what we paint, Obsidian mirrors to the note's other panes
	 *  and can save. Either the editor is blanked (`editorIsBlanked`), or it was
	 *  reused and still holds the previous file's text while the new one is read.
	 *  Obsidian ends both by rebuilding the plugin on the loaded text; an in-place
	 *  load (`isFileLoad`) ends them too. */
	private awaitingFile = false;
	/** The file whose text the editor is known to hold (a rename keeps the same
	 *  object). Outlives a re-attach: it is how a reused editor is told apart. */
	private loadedFile: object | null = null;
	/** The note this editor had when its file was renamed, while the id map does
	 *  not have it at the new path. Bound to nothing until then: that path may
	 *  still answer with the note that had the name before, or mint an id (#894). */
	private movedId: string | null = null;
	private movedTimer: number | null = null;
	/** The note whose text this editor shows. Another one than `noteId` until it is
	 *  live there: a create was answered with the note another device made at this
	 *  path, and the text here was not made from that one (#923). */
	private textOf: string | null = null;
	/** `ready` of the resident doc has resolved for this attach. */
	private hydrated = false;
	private destroyed = false;
	/** Counts attaches (`currentAttach`). */
	private attachSeq = 0;
	/** The permanent delta->editor observer, once live. */
	private observer: ((event: Y.YTextEvent, tr: Y.Transaction) => void) | null = null;
	/** Stops the wait of an unseeded doc for its server seed (`deferSeed`). */
	private seedWaitStop: (() => void) | null = null;
	/** Withdraws this editor from an undecided note (`waitUndecided`). */
	private undecidedUnsub: (() => void) | null = null;
	/** The coordinator's `keepFileEdit`, asked at attach: a save of what is typed
	 *  here would hide the file's own edit from it. */
	private fileEdit: Promise<string | null | false> | null = null;
	private keepFileTimer: number | null = null;
	/** Ready to bind, but another pane of the note waits for its copy (`NoteHold`). */
	private standsBy = false;
	/** Stops the wait for a conflict copy (`keepBoth`); null when there is none. */
	private copyStop: (() => void) | null = null;
	/** Periodic drift-check timer (self-heal backstop); null when not scheduled. */
	private driftTimer: number | null = null;
	/** The bound doc may hold a CR (see the header): paint and forward through
	 *  its LF view. Set on go-live and by a remote CR insert; re-read on each
	 *  remote update while set, so it clears once the room's heal lands. */
	private docMayHoldCr = false;

	constructor(editor: EditorView) {
		this.editor = editor;
		this.attach();
	}

	update(u: ViewUpdate): void {
		if (this.destroyed) return;
		// Re-resolve on every update (cheap map lookup). Catches BOTH: Obsidian
		// reusing this editor for a different file (path changes), AND a genesis
		// ADOPT remapping path -> serverId under a live editor (path unchanged, id
		// changes) — which the old EditorController needed an external rebindPath()
		// call to handle. Re-attaching to the new resident Y.Text covers both.
		const path = editorPath(this.editor);
		// A rename keeps the file object, and the editor's text with it.
		const sameFile =
			path === this.path ||
			(this.loadedFile !== null && this.loadedFile === editorOwner(this.editor)?.file);
		const was = this.movedId ?? (path !== this.path ? this.noteId : null);
		const movedId = sameFile && was !== null && !idIsAt(was, path) ? was : null;
		const noteId = path && coordinator && movedId === null ? coordinator.resolveId(path) : null;
		const bound = {
			path: this.path,
			noteId: this.noteId,
			coordinator: this.boundCoordinator,
			gen: this.gen,
		};
		const gen = noteId && coordinator ? (coordinator.generation?.(noteId) ?? 0) : 0;
		// The bound doc was dropped under the editor (a lineage reset destroys it
		// before the new doc exists, with the generation not yet changed): any
		// edit forwarded into it is lost, so this is a re-attach too.
		const docDropped = this.ytext !== null && (this.ytext.doc?.isDestroyed ?? true);
		if (docDropped || needsReattach(bound, path, noteId, coordinator, gen)) {
			// If this very update carried a user keystroke, it is in the editor but NOT
			// in the new doc yet (e.g. a genesis ADOPT remap: the key landed in the mint
			// doc after its content was transferred to serverId). Carry the dirty flag
			// so the reconcile FORWARDS the editor into the new doc instead of reverting
			// that keystroke. A programmatic file-load re-attach is not a user event.
			const carriedUserEdit = u.docChanged && hasUserEdit(u);
			// Typing already held from an earlier unbound stretch on this same file
			// (a re-attach that found the doc mid-reset left the binding unbound, or
			// a rename before the doc loaded): keep it and its base, or this attach
			// adopts the doc over it.
			const held = sameFile && !this.ready && this.dirtySinceAttach;
			const heldBase = this.preEditText;
			this.detach();
			if (!sameFile) this.textOf = null;
			this.movedId = movedId;
			this.attach();
			if (this.awaitingFile) {
				// The update that showed us the new file can be its load.
				if (isFileLoad(u)) this.onFileLoaded();
				return;
			}
			if (carriedUserEdit || held) {
				this.dirtySinceAttach = true;
				// attach() snapshotted the base AFTER that keystroke, which would make
				// the merge see "nothing typed" and adopt the doc over it. Rewind to the
				// pre-update text. Only valid when the FILE is the same (a genesis-adopt
				// remap, a lineage reset); across a real file switch the old text is not
				// this note's base, so drop it and let the two-way fallback handle it.
				if (!sameFile) this.preEditText = null;
				else this.preEditText = held ? heldBase : u.startState.doc.toString();
			}
			return;
		}
		if (this.awaitingFile) {
			// Typing here is not in the note: Obsidian's load replaces it.
			if (isFileLoad(u)) this.onFileLoaded();
			return;
		}
		if (!u.docChanged) return;
		// Obsidian's load, or its merge of the file into unsaved typing. We paint
		// the body only.
		const painted = (tr: Transaction) => tr.annotation(ySyncAnnotation) === this.editor;
		if (hasUserEdit(u)) {
			if (this.noteId !== null)
				this.boundCoordinator?.editorTypes?.(this.noteId, () =>
					u.startState.doc.toString(),
				);
		} else if (!u.transactions.every(painted)) this.tellShown(u.startState.doc.toString());
		if (!this.ready || !this.ytext) {
			// Typed before the doc finished hydrating: remember it so the reconcile
			// FORWARDS these edits into the doc instead of reverting them. Only real
			// user edits count — Obsidian's programmatic file load is not a user event.
			if (hasUserEdit(u)) {
				this.dirtySinceAttach = true;
			} else if (this.ytext && this.dirtySinceAttach && NoteHold.of(this.ytext).held) {
				this.onTypingReplaced(u.startState.doc.toString(), u.state.doc.toString());
			} else if (!this.dirtySinceAttach) {
				// Obsidian's programmatic file load lands here (it is not a user event),
				// often AFTER the ViewPlugin was constructed against an empty editor.
				// Keep the base tracking it until the user's first keystroke, so the
				// merge diffs against what they actually saw.
				this.preEditText = u.state.doc.toString();
			}
			return;
		}
		const doc = this.ytext.doc;
		if (!doc) return;
		const ytext = this.ytext;
		// Forward local editor edits into the Y.Text, PER TRANSACTION, skipping only
		// the transactions we ourselves dispatched from a Y.Text delta / reconcile
		// (the echo). Per-transaction (not an all-or-nothing `.some()` over the whole
		// update) so a real user edit coalesced into the same ViewUpdate as an echo is
		// still forwarded and never dropped. origin === this so our observer suppresses
		// re-painting and the provider broadcasts it (never re-flushed to disk).
		for (const tr of u.transactions) {
			if (!tr.docChanged) continue;
			if (tr.annotation(ySyncAnnotation) === this.editor) continue;
			// Map editor (full-doc) offsets to body-Y.Text offsets. In Source mode the
			// frontmatter block occupies the first `prefix` chars of the CM document,
			// which the body-only Y.Text does not have. Offsets are against the
			// PRE-change doc, so compute the prefix from the transaction's start state.
			const beforeDoc = tr.startState.doc.toString();
			const prefix = frontmatterPrefixLen(beforeDoc);
			// A transaction that CREATES frontmatter (prefix 0 -> N) invalidates
			// per-change classification (the same chars flip from body to FM);
			// forward the body->body diff instead — empty for a pure FM paste.
			const creation = fmCreationBodyDiff(prefix, beforeDoc, tr.state.doc.toString());
			if (creation !== null) {
				try {
					this.writeYText(ytext, creation);
				} catch (err) {
					rlog().error(
						"crdt-live-binding",
						`fm-creation forward failed for ${noteRef(this.path)}: ${String(err)}`,
					);
					this.scheduleDriftCheck();
				}
				continue;
			}
			const changes: Array<{ fromA: number; toA: number; insert: string }> = [];
			let spansFrontmatter = false;
			tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
				const span = classifyEditSpan(fromA, toA, prefix);
				switch (span) {
					case "frontmatter":
						return; // entirely inside frontmatter — the FM hook owns it
					case "spans":
						spansFrontmatter = true; // straddles the boundary — repair via drift, not a guess
						return;
					case "body": {
						const edit = wholeCharEdit(
							tr.startState.doc,
							fromA,
							toA,
							inserted.sliceString(0, inserted.length, "\n"),
						);
						changes.push({
							fromA: edit.from - prefix,
							toA: edit.to - prefix,
							insert: edit.insert,
						});
						return;
					}
					default: {
						// Compile-time exhaustiveness: a new variant must not silently
						// drop edits (the bug class this file exists to kill).
						const exhaustive: never = span;
						return exhaustive;
					}
				}
			});
			if (spansFrontmatter) this.scheduleDriftCheck();
			if (changes.length === 0) continue;
			try {
				const raw = this.docMayHoldCr ? toRawEdits(ytext, changes) : changes;
				doc.transact(() => applyCmChangesToYText(ytext, raw), this);
			} catch (err) {
				// A malformed offset / concurrent-transaction error must not throw out of
				// update() and wedge the editor. Log and let the drift check reconcile.
				rlog().error(
					"crdt-live-binding",
					`forward failed for ${noteRef(this.path)}: ${String(err)}`,
				);
				this.scheduleDriftCheck();
			}
		}
	}

	destroy(): void {
		this.destroyed = true;
		this.detach();
		this.editor = null as unknown as EditorView;
	}

	/** Is the attach that asks now still the current one? For every step that ends
	 *  later: switching away and back attaches the SAME note and Y.Text again, so
	 *  comparing those lets both attaches go live, and each remote edit is then
	 *  painted twice (#561). */
	private currentAttach(): () => boolean {
		const seq = this.attachSeq;
		return () => !this.destroyed && this.attachSeq === seq;
	}

	private attach(): void {
		this.attachSeq++;
		const path = editorPath(this.editor);
		this.path = path;
		this.noteId = null;
		this.ytext = null;
		this.ready = false;
		this.dirtySinceAttach = false;
		this.preEditText = this.editor.state.doc.toString();
		this.boundCoordinator = coordinator;
		this.hydrated = false;
		if (!path) return;
		const file = editorOwner(this.editor)?.file ?? null;
		// A re-attach (an id change, a new doc) does not load the file: a wait goes
		// on, or text typed into it would pass for the note's and replace the doc.
		this.awaitingFile ||=
			this.loadedFile === null ? editorIsBlanked(this.editor) : this.loadedFile !== file;
		if (!this.awaitingFile) this.loadedFile = file;
		if (!coordinator) return;
		if (this.movedId !== null) {
			this.waitForId(this.movedId, path);
			return;
		}
		const noteId = coordinator.resolveId(path);
		let resident: { text: Y.Text; ready: Promise<void> };
		try {
			resident = coordinator.residentText(noteId);
		} catch (e) {
			// The doc is mid-reset (lineage recovery) or deleted: stay unbound.
			// The recovery's rebind re-attaches once the new doc exists.
			if (isDestroyedError(e)) return;
			throw e;
		}
		const { text, ready } = resident;
		this.noteId = noteId;
		this.textOf ??= noteId;
		this.gen = coordinator.generation?.(noteId) ?? 0;
		this.ytext = text;
		NoteHold.of(text).join(this);
		coordinator.enroll(noteId);
		coordinator.onBind(path, this.viewId);
		this.tellShown();
		this.fileEdit = coordinator.keepFileEdit?.(noteId, this.viewId) ?? null;
		const current = this.currentAttach();
		void ready.then(() => {
			if (current()) this.onReady(noteId, text);
		});
	}

	/** Which properties this editor shows decides what a save of it changed. */
	private tellShown(before?: string): void {
		if (this.noteId === null || this.awaitingFile) return;
		const now = this.editor.state.doc.toString();
		this.boundCoordinator?.editorShows?.(this.noteId, now, before);
	}

	/** The update this sends finds the id at `path`, and attaches. */
	private waitForId(noteId: string, path: string): void {
		this.gen = 0;
		this.movedTimer = window.setTimeout(() => {
			if (idIsAt(noteId, path)) this.editor.dispatch({});
			else this.waitForId(noteId, path);
		}, ID_FOLLOWS_MS);
	}

	private onReady(noteId: string, text: Y.Text): void {
		if (this.fileEdit) this.keepFileEdit(noteId, text, this.fileEdit);
		else this.hydrate(noteId, text);
	}

	private hydrate(noteId: string, text: Y.Text): void {
		this.hydrated = true;
		if (!this.awaitingFile) this.bindLoaded(noteId, text);
	}

	/** The file may hold an edit the doc lacks (made by another program, or while
	 *  Obsidian was closed). Bind only when that is in the doc or in a copy; what
	 *  is typed meanwhile stays in the editor and its file. */
	private keepFileEdit(
		noteId: string,
		text: Y.Text,
		asked: Promise<string | null | false>,
	): void {
		const current = this.currentAttach();
		void asked.then((file) => {
			if (!current()) return;
			if (file === false) {
				this.keepFileTimer = window.setTimeout(() => {
					const again = this.boundCoordinator?.keepFileEdit?.(noteId, this.viewId);
					if (again) this.keepFileEdit(noteId, text, again);
				}, DRIFT_CHECK_MS);
				return;
			}
			if (file !== null && !this.awaitingFile) {
				// The doc has all of that text, saved typing too: only what was
				// typed after it is still to be forwarded.
				this.preEditText = toLf(file);
				this.dirtySinceAttach &&= this.editor.state.doc.toString() !== this.preEditText;
			}
			this.hydrate(noteId, text);
		});
	}

	/** Doc and editor both hold this note's text now: bind them, or wait while
	 *  the engine has two texts of it to store first. */
	private bindLoaded(noteId: string, text: Y.Text): void {
		if (this.mustStandBy(text)) return;
		const shown = this.editor.state.doc.toString();
		// What was typed since is not the file's: `reconcileAndGoLive` forwards that.
		const opened = this.dirtySinceAttach ? (this.preEditText ?? shown) : shown;
		if (this.boundCoordinator?.isLoadUndecided?.(noteId)) this.waitUndecided(noteId, text);
		else if (this.boundCoordinator?.holdsUnrecorded?.(noteId, opened)) this.resolveLoaded(text);
		else this.reconcileAndGoLive(text);
	}

	/** While this note is held, another pane's save was loaded over what was typed
	 *  here. This editor was the only place that had it. */
	private onTypingReplaced(typed: string, now: string): void {
		this.holdUnlessIn(now, typed);
		this.dirtySinceAttach = false;
		this.preEditText = now;
	}

	/** `now` takes the place of `typed` in this editor, the only place that had it:
	 *  keep what `now` lacks in a copy. `whole`: the text of that copy. */
	private holdUnlessIn(now: string, typed: string, whole = typed): void {
		if (this.path && !holdsAllOf(now, typed))
			this.boundCoordinator?.holdText?.(this.path, whole);
	}

	/** `NoteHold`: what is typed from here on is merged from the text there is now,
	 *  which the doc has. */
	standBack(): void {
		if (!this.ready || !this.ytext || !this.noteId) return;
		if (this.observer) this.ytext.unobserve(this.observer);
		this.observer = null;
		if (this.driftTimer !== null) window.clearTimeout(this.driftTimer);
		this.driftTimer = null;
		this.ready = false;
		this.standsBy = true;
		this.dirtySinceAttach = false;
		this.preEditText = this.editor.state.doc.toString();
		this.boundCoordinator?.editorWaits?.(this.noteId, this.viewId);
	}

	resume(): void {
		const text = this.ytext;
		const noteId = this.noteId;
		if (!text || !noteId || !this.standsBy) return;
		const current = this.currentAttach();
		// Not here: this can run inside an update of the other pane.
		queueMicrotask(() => {
			if (!current() || !this.standsBy) return;
			if (NoteHold.of(text).held) return; // resumed again after that
			this.standsBy = false;
			this.bindLoaded(noteId, text);
		});
	}

	/** Must this editor stand by while another pane's text is being copied? */
	private mustStandBy(text: Y.Text): boolean {
		this.standsBy = NoteHold.of(text).held;
		return this.standsBy;
	}

	/** Not live until the engine has stored both texts, however long that takes. */
	private waitUndecided(noteId: string, text: Y.Text): void {
		const read = () =>
			this.destroyed || this.ytext !== text ? null : this.editor.state.doc.toString();
		const show = (now: string) => {
			this.undecidedUnsub = null;
			this.paintEditor(textDiffToChangeSpec(this.editor.state.doc.toString(), now), 0);
			this.goLive(text);
		};
		this.undecidedUnsub =
			this.boundCoordinator?.openUndecided?.(noteId, { read, show }) ?? null;
	}

	/** The note's text just replaced whatever the editor held, typing included:
	 *  that text is the merge base now, and nothing is typed on top of it. */
	private onFileLoaded(): void {
		this.awaitingFile = false;
		this.loadedFile = editorOwner(this.editor)?.file ?? null;
		this.dirtySinceAttach = false;
		this.preEditText = this.editor.state.doc.toString();
		this.tellShown();
		const text = this.ytext;
		const noteId = this.noteId;
		if (!text || !noteId || !this.hydrated) return; // onReady binds
		const current = this.currentAttach();
		// Not here: CM6 refuses a dispatch from inside an update.
		queueMicrotask(() => {
			// A re-attach since then binds from its own `onReady`.
			if (!current() || this.ready) return;
			this.bindLoaded(noteId, text);
		});
	}

	/** Initial reconcile then activate. Delegates the decision to decideReconcile
	 *  (pure, unit-tested): adopt the doc into the editor when it is authoritative,
	 *  FORWARD the editor's edits into the doc when the user typed during hydration
	 *  (never revert them — the cold-open loss bug), or defer an unseeded doc. */
	private reconcileAndGoLive(text: Y.Text): void {
		healOnOpen(text, this);
		const fullText = this.editor.state.doc.toString();
		// Compare/reconcile against the BODY only: in Source mode the CM document
		// carries the raw frontmatter block, which the body-only Y.Text does not.
		const prefix = frontmatterPrefixLen(fullText);
		const editorText = prefix > 0 ? fullText.slice(prefix) : fullText;
		const docText = toLf(text.toJSON());
		// Body-align the base the same way (Source mode carries the frontmatter block).
		const base =
			this.preEditText === null
				? null
				: this.preEditText.slice(frontmatterPrefixLen(this.preEditText));
		const decide = this.showsOtherNote() ? decideOtherNote : decideReconcile;
		const action = decide(editorText, docText, this.dirtySinceAttach, base);
		if (action.kind === "defer") {
			// Not unseeded: the text was deleted, and the file did not follow (#265).
			// No seed will come. What only this editor has is kept by the gate's merge,
			// or in a copy when it shows another note: that text has no base here, and
			// `resolveLoaded` would send it straight back.
			if (bodyWasEmptied(text)) {
				if (this.showsOtherNote()) this.keepBoth(text);
				else this.resolveLoaded(text);
				return;
			}
			// The load gate: a server-known note waits for the server's state like
			// any empty doc, but resolves it with the gate's own merge on arrival.
			const gated =
				this.noteId !== null && this.boundCoordinator?.awaitsServer(this.noteId) === true;
			this.deferSeed(text, gated);
			return;
		}
		if (action.kind === "conflict") this.keepBoth(text);
		else this.applyAndGoLive(text, action, prefix);
	}

	/** Run a reconcile action, then go live. */
	private applyAndGoLive(
		text: Y.Text,
		action: Exclude<ReconcileAction, { kind: "defer" | "conflict" }>,
		prefix: number,
	): void {
		if (this.mustStandBy(text)) return;
		// NOTE: everything below runs BEFORE goLive(), so neither echo guard is live
		// yet — the observer is unregistered and `ready` is still false, which is what
		// actually stops these writes from being re-forwarded or re-painted. Keep
		// goLive() last; moving observer registration earlier would silently turn
		// these into double-applies.
		try {
			switch (action.kind) {
				case "adopt":
					this.paintEditor(action.changes, prefix);
					break;
				case "forward":
					this.writeYText(text, action.changes);
					break;
				case "merge":
					// Both sides diverged and merged cleanly: converge each onto the merge
					// result. The doc write comes first so the editor paint is never the
					// state that briefly wins if the second step throws.
					this.writeYText(text, action.toDoc);
					this.paintEditor(action.toEditor, prefix);
					break;
				case "noop":
					break;
			}
		} catch (err) {
			// A throw here must NOT skip goLive(): that would leave `ready` false
			// forever, so the note silently stops syncing until the next attach. Log
			// and go live anyway — the drift check goLive schedules re-converges it.
			rlog().error(
				"crdt-live-binding",
				`reconcile ${action.kind} failed for ${noteRef(this.path)}: ${String(err)}`,
			);
		}
		this.goLive(text);
	}

	/** Dispatch BODY-coordinate changes into the editor, shifted past any
	 *  frontmatter block, annotated so update() does not echo them back. */
	private paintEditor(changes: CmChangeSpec[], prefix: number): void {
		if (changes.length === 0) return;
		const block = this.editor.state.doc.toString().slice(0, prefix);
		syncDispatch(this.editor, shiftChanges(changes, block));
	}

	/** Apply BODY-coordinate changes into the Y.Text under our own origin (so the
	 *  observer suppresses a repaint and the provider broadcasts them). */
	private writeYText(text: Y.Text, changes: CmChangeSpec[]): void {
		const doc = text.doc;
		if (!doc || changes.length === 0) return;
		const mapped = lfEditsToRaw(text.toJSON(), changes).map((c) => ({
			fromA: c.from,
			toA: c.to,
			insert: c.insert,
		}));
		doc.transact(() => applyCmChangesToYText(text, mapped), this);
	}

	/** Wait for the server seed, then reconcile. The seed can also be a note that
	 *  was emptied: tombstones only, which no text observer reports, so this
	 *  listens to the doc. Reconciling on the FIRST such update cannot catch a
	 *  half-applied doc: a seed arrives as one syncStep2, which `readSyncMessage`
	 *  applies as a single Y.applyUpdate, and Yjs reports it once at transaction
	 *  cleanup with everything already applied. A partial seed would need the
	 *  server to split one document across separate transactions, which the sync
	 *  protocol never does. */
	private deferSeed(text: Y.Text, gated = false): void {
		const doc = text.doc;
		if (!doc) return;
		// Yjs and the gate each call a copy of their listeners, so one that is
		// already removed can still run: another pane's seed ends this wait midway.
		let waiting = true;
		const onUpdate = () => {
			if (!waiting) return;
			if (text.length === 0 && !bodyWasEmptied(text)) return; // still unseeded
			// The note changed type: this can be its text from long before.
			if (this.noteId && this.boundCoordinator?.awaitsRetype?.(this.noteId)) return;
			this.stopSeedWait();
			if (gated) this.resolveLoaded(text);
			else this.reconcileAndGoLive(text); // seeded now, so it does not defer again
		};
		doc.on("update", onUpdate);
		// The server state may hold no structs (a row with no CRDT state yet):
		// no seed will come, and the gate opens instead. Seed from the editor.
		const gateUnsub =
			gated && this.noteId
				? this.boundCoordinator?.onLoadGateOpen(this.noteId, () => {
						if (!waiting) return;
						if (text.length > 0) return onUpdate();
						this.stopSeedWait();
						const fullText = this.editor.state.doc.toString();
						const prefix = frontmatterPrefixLen(fullText);
						const changes = textDiffToChangeSpec(
							toLf(text.toJSON()),
							fullText.slice(prefix),
						);
						this.applyAndGoLive(text, { kind: "forward", changes }, prefix);
					})
				: undefined;
		this.seedWaitStop = () => {
			waiting = false;
			doc.off("update", onUpdate);
			gateUnsub?.();
		};
	}

	/** Seeded, or detached. */
	private stopSeedWait(): void {
		this.seedWaitStop?.();
		this.seedWaitStop = null;
	}

	/** The load gate's reconcile (`decideLoadedReconcile`). Still not live while
	 *  the base loads, so keystrokes keep queuing in the editor; the decision
	 *  reads the editor afresh after the await. */
	private resolveLoaded(text: Y.Text): void {
		const c = this.boundCoordinator;
		const path = this.path;
		const noteId = this.noteId;
		// The file has the other note's text too, so it is no base either.
		if (!c || !path || !noteId || this.showsOtherNote()) {
			this.reconcileAndGoLive(text);
			return;
		}
		const current = this.currentAttach();
		void c
			.loadMergeBase(path, noteId)
			.catch(() => null)
			.then((base) => {
				if (!current()) return;
				// The file's older text could not be saved: the editor waits with it.
				if (c.isLoadUndecided?.(noteId)) return this.waitUndecided(noteId, text);
				healOnOpen(text, this);
				const fullText = this.editor.state.doc.toString();
				const prefix = frontmatterPrefixLen(fullText);
				const editorText = fullText.slice(prefix);
				const docText = toLf(text.toJSON());
				// The base is disk text or a projection: in LF, the doc's form, or a
				// CRLF base reads every line as changed and merges to a conflict.
				const lfBase = base === null ? null : toLf(base);
				const baseBody =
					lfBase === null ? null : lfBase.slice(frontmatterPrefixLen(lfBase));
				const action = decideLoadedReconcile(editorText, docText, baseBody);
				if (action.kind === "conflict") this.keepBoth(text);
				else this.applyAndGoLive(text, action, prefix);
			});
	}

	/** One conflict: the editor's text goes to a copy, then the note takes the
	 *  doc's. Not live until the copy is written, however long that takes (#895):
	 *  until then the doc and the editor each hold the one copy of their text. */
	private keepBoth(text: Y.Text): void {
		const c = this.boundCoordinator;
		const path = this.path;
		if (!c || !path) return; // set for as long as a doc is bound
		const own: OwnCopy = { path: null, text: "" };
		const body = (shown: string) => shown.slice(frontmatterPrefixLen(shown));
		let waits = true;
		const editor: WaitingEditor = {
			read: () => (waits ? this.editor.state.doc.toString() : null),
			same: (shown) => body(shown) === toLf(text.toJSON()),
			keep: (shown) => c.keepConflictCopy(path, shown, own),
			show: (shown) => {
				this.copyStop = null;
				NoteHold.of(text).done(this);
				const changes = textDiffToChangeSpec(body(shown), toLf(text.toJSON()));
				const prefix = frontmatterPrefixLen(shown);
				this.applyAndGoLive(text, { kind: "adopt", changes }, prefix);
			},
		};
		NoteHold.of(text).wait(this);
		const stop = retryUntilKept(async () => {
			const kept = await keepShownText(editor);
			return kept === "typing" ? "soon" : kept !== "failed";
		});
		this.copyStop = () => {
			waits = false; // detached, or attached anew
			stop();
		};
	}

	private showsOtherNote(): boolean {
		return this.textOf !== null && this.textOf !== this.noteId;
	}

	private goLive(text: Y.Text): void {
		if (this.mustStandBy(text)) return;
		this.textOf = this.noteId;
		this.observer = (event, tr) => {
			if (this.destroyed || tr.origin === this) return;
			// Y.Text (not Y.XmlText) deltas only ever carry string inserts; the shared
			// yjs delta type widens `insert` to object, so narrow it here.
			const delta = event.delta as YDeltaEntry[];
			// A delta's offsets are raw: they match the editor only while the doc
			// holds no CR. Otherwise diff the editor against the doc's LF view, so a
			// transient CR is never painted as a line break and the room's heal that
			// removes it paints nothing. O(delta) to decide; O(note) only then.
			if (delta.some((d) => typeof d.insert === "string" && hasCr(d.insert))) {
				this.docMayHoldCr = true;
			}
			try {
				const fullText = this.editor.state.doc.toString();
				// Body-coordinate changes -> editor coordinates (offset past any frontmatter).
				const prefix = frontmatterPrefixLen(fullText);
				let changes: CmChangeSpec[];
				if (this.docMayHoldCr) {
					const raw = text.toJSON();
					this.docMayHoldCr = hasCr(raw);
					changes = textDiffToChangeSpec(fullText.slice(prefix), toLf(raw));
				} else {
					changes = yDeltaToChangeSpec(delta);
				}
				this.paintEditor(changes, prefix);
			} catch (err) {
				// A dispatch mid-update / offset disagreement throws here (inside a Y.Text
				// observe callback, which would otherwise break painting for this
				// transaction). Swallow and let the drift check re-adopt the doc.
				rlog().error(
					"crdt-live-binding",
					`paint failed for ${noteRef(this.path)}: ${String(err)}`,
				);
				this.scheduleDriftCheck();
			}
		};
		this.docMayHoldCr = hasCr(text.toJSON());
		text.observe(this.observer);
		this.ready = true;
		if (this.fileEdit && this.noteId)
			this.boundCoordinator?.editorSettled?.(this.noteId, this.viewId);
		this.scheduleDriftCheck();
	}

	/** Periodic drift backstop: while bound, compare the
	 *  editor text to the Y.Text every DRIFT_CHECK_MS. If a delta/forward was silently
	 *  dropped (a swallowed dispatch/transact error, a filtered transaction) they
	 *  diverge; re-adopt the doc into the editor so the two never stay out of sync.
	 *  The doc is authoritative for a live-bound synced note, so adopting toward it is
	 *  the safe restore. Typing the doc never got goes into a copy first: there is no
	 *  common base to merge it from. Skipped during IME composition (a diff mid-composition would
	 *  corrupt the input). Reschedules itself; cleared on detach. */
	private scheduleDriftCheck(): void {
		if (this.driftTimer !== null) window.clearTimeout(this.driftTimer);
		this.driftTimer = window.setTimeout(() => {
			this.driftTimer = null;
			this.runDriftCheck();
		}, DRIFT_CHECK_MS);
	}

	private runDriftCheck(): void {
		if (this.destroyed || !this.ready || !this.ytext) return;
		if (this.editor.composing) {
			// Mid-IME: a diff dispatch now would corrupt the composition. Retry later.
			this.scheduleDriftCheck();
			return;
		}
		const fullText = this.editor.state.doc.toString();
		const prefix = frontmatterPrefixLen(fullText);
		const editorText = prefix > 0 ? fullText.slice(prefix) : fullText;
		const docText = toLf(this.ytext.toJSON());
		if (editorText !== docText) {
			// A tripwire, not routine: every delta and forward is supposed to keep these
			// in lockstep, so drift means one was silently dropped. warn (not info) so it
			// actually reaches Loki.
			rlog().warn(
				"crdt-live-binding",
				`drift on ${noteRef(this.path)} (editor ${editorText.length} vs doc ${docText.length}) - re-adopting`,
			);
			this.holdUnlessIn(docText, editorText, fullText);
			try {
				const changes = textDiffToChangeSpec(editorText, docText);
				syncDispatch(this.editor, shiftChanges(changes, fullText.slice(0, prefix)));
			} catch (err) {
				rlog().error(
					"crdt-live-binding",
					`drift re-adopt failed for ${noteRef(this.path)}: ${String(err)}`,
				);
			}
		}
		this.scheduleDriftCheck();
	}

	private detach(): void {
		if (this.driftTimer !== null) {
			window.clearTimeout(this.driftTimer);
			this.driftTimer = null;
		}
		if (this.observer && this.ytext) this.ytext.unobserve(this.observer);
		this.stopSeedWait();
		if (this.keepFileTimer !== null) window.clearTimeout(this.keepFileTimer);
		this.keepFileTimer = null;
		this.copyStop?.();
		this.copyStop = null;
		if (this.movedTimer !== null) window.clearTimeout(this.movedTimer);
		this.movedTimer = null;
		this.movedId = null;
		const asked = this.fileEdit !== null && !this.ready;
		this.fileEdit = null;
		this.undecidedUnsub?.();
		this.undecidedUnsub = null;
		this.observer = null;
		// Release against the coordinator we BOUND to, not the current module one:
		// after a stack swap they differ, and releasing on the new coordinator would
		// leave the old one's refcount stuck (path forever "bound" -> flush skipped).
		if (this.path && this.boundCoordinator)
			this.boundCoordinator.onRelease(this.path, this.viewId);
		if (asked && this.noteId)
			this.boundCoordinator?.editorSettled?.(this.noteId, this.viewId, true);
		// After the engine was told: a pane that resumes may save over the file.
		if (this.ytext) NoteHold.of(this.ytext).leave(this);
		this.standsBy = false;
		this.ytext = null;
		this.noteId = null;
		this.ready = false;
		this.dirtySinceAttach = false;
		this.preEditText = null;
		this.boundCoordinator = null;
		this.path = null;
	}
}

export const liveBindingPlugin = ViewPlugin.fromClass(LiveBindingValue);
