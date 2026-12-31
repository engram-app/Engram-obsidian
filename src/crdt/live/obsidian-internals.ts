// src/crdt/live/obsidian-internals.ts
// Isolated, feature-detected access to Obsidian internals. Every function here
// returns null/false when the internal shape is absent so callers fall back to
// the existing disk path (degraded to bursty, never broken).
//
// Derived from No-Instructions/Relay (MIT); see THIRD-PARTY-NOTICES.md.
import type { EditorView } from "@codemirror/view";
import type { App } from "obsidian";
import { DISK_LIMIT_MS } from "../disk-limit";
import { fenceGap } from "../frontmatter-codec";
import { frontmatterPrefixLen } from "./live-binding-decisions";

export function getEditorViewForLeaf(view: unknown): EditorView | null {
	const cm = (view as { editor?: { cm?: unknown } })?.editor?.cm;
	return cm && typeof (cm as EditorView).dispatch === "function" ? (cm as EditorView) : null;
}

export function getMarkdownFilePath(view: unknown): string | null {
	const path = (view as { file?: { path?: string } })?.file?.path;
	return typeof path === "string" ? path : null;
}

/** How often a running save is looked at: Obsidian has no event for its end. */
const SAVE_POLL_MS = 5;

/** The open views of the file at `path`. */
export function viewsOf(app: App, path: string, type: "markdown" | "canvas"): unknown[] {
	return (app.workspace?.getLeavesOfType?.(type) ?? [])
		.map((leaf): unknown => leaf.view)
		.filter((view) => getMarkdownFilePath(view) === path);
}

/** Save now what the view would save within 2 s of the last change, and wait until
 *  it is in the file. Nothing when it has nothing unsaved: Obsidian then would not
 *  write either. `save` clears `dirty` before it writes, and does nothing while
 *  another save runs (`saving`) but ask for one more after it (1.12.7). */
export async function saveUnsaved(view: unknown): Promise<void> {
	const v = view as { dirty?: boolean; saving?: boolean; save?: () => Promise<void> };
	const unsaved = () => v.dirty === true || v.saving === true;
	const end = Date.now() + DISK_LIMIT_MS;
	while (typeof v.save === "function" && unsaved() && Date.now() < end) {
		if (v.saving !== true) await v.save();
		if (unsaved()) await new Promise<void>((done) => window.setTimeout(done, SAVE_POLL_MS));
	}
}

/** Render the note BODY in the reading view, keeping the frontmatter block it
 *  shows now. The renderer's text is what Obsidian saves while the view is in
 *  reading mode, so a body-only paint writes the file without its properties. */
export function setPreviewRendered(view: unknown, body: string): boolean {
	const pm = (
		view as { previewMode?: { renderer?: { text?: string; set?: (t: string) => void } } }
	)?.previewMode;
	if (!pm?.renderer || typeof pm.renderer.set !== "function") return false;
	try {
		const shown = pm.renderer.text ?? "";
		const block = shown.slice(0, frontmatterPrefixLen(shown));
		pm.renderer.set(block + fenceGap(block, body) + body);
		// Only trigger onInternalDataChange when the CM6 editor is absent (preview-only
		// mode). In live-preview mode editor.cm is present and Obsidian's own pipeline
		// handles the refresh; calling onInternalDataChange there causes a double-update.
		// Guarded by !view.editor?.cm.
		const hasCm = !!(view as { editor?: { cm?: unknown } })?.editor?.cm;
		if (!hasCm) {
			(view as { onInternalDataChange?: () => void }).onInternalDataChange?.();
		}
		return true;
	} catch {
		return false;
	}
}

/** Obsidian's READING view applies in-preview edits — a checkbox toggle, an edited
 *  embedded task — by calling `previewMode.edit(fullText)`, which writes the file
 *  directly. For a note that is ALSO open in an editor pane the disk write is then
 *  skipped as binding-owned, so the toggle never reaches the Y.Text and the next
 *  paint reverts it.
 *
 *  `consume` receives the view's full new text and returns true when it took the
 *  edit (Obsidian's own write is then skipped) or false to fall through — which is
 *  what a note with no live binding must do, since its ordinary disk-modify path
 *  already routes the change correctly. Returns null when the internals are not the
 *  expected shape, so an Obsidian change degrades to "no hook", never a crash. */
export function patchPreviewEdit(
	view: unknown,
	consume: (fullText: string) => boolean,
): (() => void) | null {
	const v = view as { getMode?: () => string; previewMode?: { edit?: (data: string) => void } };
	const preview = v.previewMode;
	const original = preview?.edit;
	if (!preview || typeof original !== "function" || typeof v.getMode !== "function") return null;
	preview.edit = (data: string) => {
		try {
			if (v.getMode?.() === "preview" && consume(data)) return;
		} catch {
			// swallow: a hook failure must not break Obsidian's own edit path.
		}
		original.call(preview, data);
	};
	return () => {
		preview.edit = original;
	};
}
