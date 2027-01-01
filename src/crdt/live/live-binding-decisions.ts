// Pure decision helpers for the live-binding ViewPlugin, split out so the tricky
// reconcile + re-attach logic is unit-testable without mounting a real CodeMirror
// editor. The ViewPlugin (live-binding.ts) executes whatever these return.
import { diff_match_patch } from "diff-match-patch";
import { isMarkdownPath } from "../../file-kind";
import { isVaultPath } from "../../vault-path";
import { splitFrontmatter } from "../frontmatter-codec";
import { mergeSure } from "../lca-merge";
import { toLf } from "../line-endings";
import { hasHalfChar } from "../text-diff";
import { type CmChangeSpec, textDiffToChangeSpec } from "./cm-yjs-bridge";

/** The shape of Obsidian's `editorInfoField` that the binding actually reads. */
export interface EditorOwnerInfo {
	file?: { path?: string } | null;
	editor?: { cm?: unknown };
	/** `TextFileView.data`: the loaded text, null until the file is loaded. */
	data?: string | null;
}

/** The markdown path `view` is the note editor FOR, or null when it must not bind.
 *
 *  The identity check is the whole point. Obsidian registers plugin editor
 *  extensions into EVERY CM6 EditorView it builds, and it builds the Live Preview
 *  table-cell editor with the PARENT editor's `owner` — so `editorInfoField`
 *  inside a cell resolves to the very same MarkdownView, with the very same file.
 *  Keying off the path alone bound the cell's tiny EditorView to the whole note's
 *  Y.Text; the initial reconcile then saw "editor is stale disk, doc is
 *  authoritative", adopted the ENTIRE document into that one cell, and the table
 *  round-tripped it into the file and out to the server. Only the view that IS the
 *  owner's own editor is the note.
 *
 *  Null while `owner.editor.cm` is still unassigned: the ViewPlugin constructor
 *  runs inside `new EditorView(...)`, before Obsidian stores the reference. The
 *  binding re-resolves on every update, so it attaches on the first ViewUpdate. */
export function ownedMarkdownPath(
	view: unknown,
	info: EditorOwnerInfo | null | undefined,
): string | null {
	if (!info || info.editor?.cm !== view) return null;
	const path = info.file?.path ?? null;
	return path && isMarkdownPath(path) && isVaultPath(path) ? path : null;
}

/** A dedicated dmp instance for `mergeTypedEdits`, tuned MUCH stricter than the
 *  defaults (Match_Threshold 0.5 / Patch_DeleteThreshold 0.5). Fuzzy patching
 *  trades "reject the hunk" against "apply it in the wrong place"; in a note-sync
 *  path a misplaced hunk is silent corruption while a rejected hunk is undone in
 *  view. So: reject early, never guess. */
const merger = new diff_match_patch();
merger.Match_Threshold = 0.2;
merger.Patch_DeleteThreshold = 0.2;

/** The number of leading characters of the EDITOR's CM document occupied by a
 *  frontmatter block, or 0 if none. The bound Y.Text is body-only; in Live Preview
 *  the CM document is body-only too (prefix 0, everything below is a no-op), but in
 *  Source mode (and Properties-in-document) the raw `---` block is IN the CM text,
 *  so the editor offsets are shifted by this prefix relative to the body Y.Text.
 *  Callers slice/offset by this to keep body edits mapping to the right Y.Text
 *  position instead of corrupting at prefix-length offsets.
 *
 *  Derived from splitFrontmatter (which mirrors the backend byte-for-byte) so
 *  the editor prefix can never disagree with what the codec put in the Y.Text.
 *  A private regex here once diverged on CRLF opening fences and on trailing
 *  spaces before the closing fence — each disagreement IS the offset-corruption
 *  class the doc above warns about. */

export function frontmatterPrefixLen(editorText: string): number {
	const { fmBlock, body } = splitFrontmatter(editorText);
	return fmBlock === null ? 0 : editorText.length - body.length;
}

/** Classify a CM edit (PRE-change offsets) against the frontmatter block that
 *  occupies [0, prefix) of the editor document.
 *   - "body": forward to the Y.Text, mapped by -prefix.
 *   - "frontmatter": drop — the FM hook owns frontmatter sync.
 *   - "spans": straddles the boundary — repair via drift check, not a guess.
 *  The END boundary belongs to the BODY: a pure insert at fromA === toA === prefix
 *  is typing at the start of the first body line (offset 0 of the Y.Text, and
 *  with no frontmatter at all that is position 0 of the document). The START
 *  boundary belongs to FRONTMATTER: a pure insert at 0 before an existing
 *  opening fence is frontmatter-owned. Classifying
 *  it as frontmatter silently drops the keystroke, shifts every following edit
 *  by the dropped length, and the drift check then "repairs" the editor to the
 *  mangled doc — the type-at-start-of-note corruption bug. */
export function classifyEditSpan(
	fromA: number,
	toA: number,
	prefix: number,
): "body" | "frontmatter" | "spans" {
	if (fromA >= prefix) return "body";
	if (toA <= prefix) return "frontmatter";
	return "spans";
}

/** Handle a transaction that CREATES a frontmatter block (prefix 0 -> N in one
 *  transaction: a pasted `---` block at position 0, a select-all paste of a
 *  full note, a typed fence completion). Per-change classification against the
 *  PRE-change prefix of 0 is meaningless here — the same characters flip from
 *  body to frontmatter mid-transaction, and classifyEditSpan would forward the
 *  FM block into the body-only Y.Text (duplicated after the next drift
 *  re-adopt). Returns the body(before) -> body(after) diff to forward instead
 *  (empty when the body is unchanged, e.g. a pure FM paste), or null when the
 *  transaction did not create frontmatter and the normal per-change path owns
 *  it. */
export function fmCreationBodyDiff(
	prefixBefore: number,
	beforeDoc: string,
	afterDoc: string,
): CmChangeSpec[] | null {
	if (prefixBefore !== 0) return null;
	const prefixAfter = frontmatterPrefixLen(afterDoc);
	if (prefixAfter === 0) return null;
	// prefixBefore === 0 -> the whole pre-change doc IS the body.
	return textDiffToChangeSpec(beforeDoc, afterDoc.slice(prefixAfter));
}

/** True when the editor must detach from its current doc and re-attach. Catches
 *  FOUR cases (the fourth: `gen` changed -> lineage recovery replaced the doc
 *  with a newer generation's under the same path and id, and the old Y.Text
 *  belongs to a destroyed doc):
 *   - path changed  -> Obsidian reused this editor for a different file.
 *   - noteId changed -> a genesis ADOPT remapped path -> serverId under the editor.
 *   - coordinator changed -> the whole CRDT stack was torn down + rebuilt (a real
 *     account/backend/vault switch). path + noteId are unchanged in this case, so
 *     without the coordinator check the editor keeps writing into the DESTROYED
 *     doc of the old stack (silent edit loss). */
export function needsReattach(
	bound: { path: string | null; noteId: string | null; coordinator: unknown; gen?: number },
	path: string | null,
	noteId: string | null,
	coordinator: unknown,
	gen = 0,
): boolean {
	return (
		path !== bound.path ||
		noteId !== bound.noteId ||
		coordinator !== bound.coordinator ||
		gen !== (bound.gen ?? 0)
	);
}

/** What to do on the one-shot initial reconcile once the resident doc has
 *  hydrated. The editor text and doc text are body-aligned (Live Preview), so
 *  they are directly comparable. `dirty` = the user typed into the editor during
 *  the async hydration/defer window (those keystrokes are in the editor buffer
 *  but NOT yet in the doc). */
export type ReconcileAction =
	| { kind: "noop" }
	| { kind: "defer" }
	/** Dispatch `changes` into the EDITOR (turn editor into docText): the doc is
	 *  authoritative and the editor is stale disk. */
	| { kind: "adopt"; changes: CmChangeSpec[] }
	/** Apply `changes` into the Y.TEXT (turn docText into editorText): the user's
	 *  local edits must be forwarded, never reverted. */
	| { kind: "forward"; changes: CmChangeSpec[] }
	/** BOTH sides diverged and merged cleanly: apply `toDoc` into the Y.Text and
	 *  `toEditor` into the editor. Either may be empty. */
	| { kind: "merge"; toDoc: CmChangeSpec[]; toEditor: CmChangeSpec[] }
	/** Both sides changed the same place: the note takes the doc's text, and the
	 *  editor's goes to a conflict copy. */
	| { kind: "conflict" };

/** Replays a SMALL edit (`base` -> `editorText`, a checkbox toggle) onto a doc that
 *  moved on independently (`base` -> `docText`). Returns the merged text, or null
 *  when any hunk fails to apply. Not for typing: a long deletion "applies" where the
 *  text differs a little, and takes the differing text with it (#806). Use
 *  `decideLoadedReconcile` there.
 *
 *  Patch-and-apply is the whole trick: `patch_make` captures ONLY what the user
 *  typed plus surrounding context, so every region of `docText` the editor never
 *  saw is left untouched, and the context match re-locates the hunk when remote
 *  text shifted the offsets. A whole-text diff(docText -> editorText) cannot do
 *  either — it deletes anything the editor lacks. */
export function mergeTypedEdits(base: string, editorText: string, docText: string): string | null {
	const patches = merger.patch_make(base, editorText);
	if (patches.length === 0) return docText; // nothing typed
	const [merged, applied] = merger.patch_apply(patches, docText);
	return applied.every(Boolean) && !hasHalfChar(merged) ? merged : null;
}

export function decideReconcile(
	editorText: string,
	docText: string,
	dirty: boolean,
	/** The editor's text immediately BEFORE the user's first keystroke this attach
	 *  — the LCA for the merge below. Null when unknown (no base -> old behavior).
	 *  NOTE: deliberately NOT the SyncEngine's BaseStore: that content is only
	 *  refreshed on the REST push/pull paths (CRDT delivery updates the syncState
	 *  hash alone), so for a live-synced note it can be arbitrarily stale, and
	 *  patching a stale base onto the doc re-creates the content-doubling class. */
	base: string | null = null,
): ReconcileAction {
	// Unseeded doc + a disk body: NEVER seed locally (the server owns this doc and
	// a local seed forks a second lineage -> #846 doubling / base loss). Wait for
	// the server / sync-engine to seed it, then reconcile. Holds even if the user
	// typed: a brand-new note is seeded through the sync-engine push path.
	if (docText.length === 0 && editorText.length > 0) return { kind: "defer" };
	if (editorText === docText) return { kind: "noop" };
	if (dirty) {
		// The editor diverges because the user typed during hydration. Those edits
		// must be preserved and broadcast — reverting the editor to docText is the
		// cold-open edit-loss bug.
		//
		// When the doc ALSO moved away from the base (server-newer content hydrated
		// out of IndexedDB that the editor never saw), a whole-text forward would
		// DELETE that remote content (#806). The load gate's rule decides instead.
		if (base !== null && base !== docText)
			return decideLoadedReconcile(editorText, docText, base);
		// The doc is what the user typed on, or no base is known.
		return { kind: "forward", changes: textDiffToChangeSpec(docText, editorText) };
	}
	// The user did NOT type; the editor is just stale disk while the doc holds
	// authoritative (e.g. server-newer) content. Snap the editor to the doc.
	return { kind: "adopt", changes: textDiffToChangeSpec(editorText, docText) };
}

/** The initial reconcile for text typed before the doc loaded (`decideReconcile`),
 *  and for a doc the load gate held (server-known, no local
 *  history; see `ProviderRegistry.awaitsServerState`): the server's state just
 *  landed in `docText`, and `editorText` is everything local (the file as
 *  opened plus any keystrokes queued since). `base` is the text both descend
 *  from (`SyncEngine.loadMergeBase`), or null when none is provable.
 *
 *  Same outcomes as the idle adopt: identical is synced, a sure merge (`mergeSure`) from
 *  the base converges both sides, anything else is ONE conflict (the caller
 *  keeps the editor's text in a copy and the note takes the server's). */
export function decideLoadedReconcile(
	editorText: string,
	docText: string,
	base: string | null,
): Exclude<ReconcileAction, { kind: "defer" }> {
	if (editorText === docText) return { kind: "noop" };
	if (base === null) return { kind: "conflict" };
	const merged = mergeSure(base, editorText, docText);
	if (merged === null) return { kind: "conflict" };
	return {
		kind: "merge",
		toDoc: textDiffToChangeSpec(docText, merged),
		toEditor: textDiffToChangeSpec(editorText, merged),
	};
}

/** `decideReconcile` for an editor that shows another note's text: this device made
 *  a note, and the server answered with the one another device made at that path.
 *  Neither text comes from the other, so none replaces the other unless it has all
 *  of it. `base` counts only when the doc has all of that too (the text made here
 *  was taken over into it). */
export function decideOtherNote(
	editorText: string,
	docText: string,
	dirty: boolean,
	base: string | null,
): ReconcileAction {
	if (docText.length === 0 && editorText.length > 0) return { kind: "defer" };
	if (dirty && base !== null && holdsAllOf(docText, base)) {
		const merged = decideLoadedReconcile(editorText, docText, base);
		if (merged.kind !== "conflict") return merged;
	}
	if (editorText === docText) return { kind: "noop" };
	if (holdsAllOf(docText, editorText))
		return { kind: "adopt", changes: textDiffToChangeSpec(editorText, docText) };
	if (holdsAllOf(editorText, docText))
		return { kind: "forward", changes: textDiffToChangeSpec(docText, editorText) };
	return { kind: "conflict" };
}

/** What `holdsAllOf` may spend on a diff, on the main thread. */
const HOLDS_DIFF_LIMIT_MS = 100;

/** Is `text` the text `part` with typing added, so that keeping `text` keeps
 *  `part`? Only insertions, and few for its length: a very short text is found
 *  in pieces inside any long one. */
export function holdsAllOf(text: string, part: string): boolean {
	// A diff stopped at its time limit reads as "no", the safe answer: the text
	// gets a copy of its own.
	// Insertions only means every character of `part` comes in order: one cheap
	// pass that spares two different texts a diff of up to a second.
	let found = 0;
	for (let i = 0; i < text.length && found < part.length; i++)
		if (text.charCodeAt(i) === part.charCodeAt(found)) found++;
	if (found < part.length) return false;
	const changes = textDiffToChangeSpec(part, text, HOLDS_DIFF_LIMIT_MS);
	return changes.every((c) => c.from === c.to) && changes.length * 8 <= part.length + 8;
}

/** Is all of `text` in `file`, unbroken? Whatever was added before or after it
 *  does not matter, one changed character does. In LF, the doc's form: a sync
 *  or an editor may change line ends. A blank text is in every file, so that
 *  one must match exactly. `wholeLines`: not as a part of a longer line. */
export function holdsInOnePiece(file: string, text: string, wholeLines = false): boolean {
	const [f, t] = [toLf(file), toLf(text)];
	if (f === t) return true;
	if (t.trim() === "") return false;
	if (!wholeLines) return f.includes(t);
	return `\n${f}\n`.includes(`\n${t.endsWith("\n") ? t : `${t}\n`}`);
}
