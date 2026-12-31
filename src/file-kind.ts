/**
 * File-kind predicates shared across the sync engine, CRDT wiring, live views
 * and search. Free functions (no Obsidian imports) so every layer can use the
 * same definition — a new CRDT-eligible extension previously had to be added
 * at 3+ inline sites.
 */

export function isMarkdownPath(path: string): boolean {
	return path.endsWith(".md");
}

export function isCanvasPath(path: string): boolean {
	return path.endsWith(".canvas");
}

/** CRDT-eligible = markdown OR canvas: both sync over the Yjs transport (the
 *  manager's docKind picks the per-type schema). Binary/attachment types are
 *  NOT eligible and stay on the REST/attachment path. */
export function isCrdtEligiblePath(path: string): boolean {
	return isMarkdownPath(path) || isCanvasPath(path);
}

export type DocKind = "note" | "canvas";

/** The Y.Doc schema for a CRDT-eligible path. */
export function docKindFor(path: string): DocKind {
	return isCanvasPath(path) ? "canvas" : "note";
}

/** Binary file extensions that sync as attachments. */
export const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
	"png",
	"jpg",
	"jpeg",
	"gif",
	"bmp",
	"svg",
	"webp",
	"pdf",
	"mp3",
	"wav",
	"ogg",
	"m4a",
	"webm",
	"flac",
	"mp4",
	"mov",
	"zip",
]);

/** Text extensions that sync as notes. Canvas files are text (JSON). */
export const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(["md", "canvas"]);

/** A path that belongs to the note sync, in any letter case. */
export function isNotePath(path: string): boolean {
	return TEXT_EXTENSIONS.has(path.slice(path.lastIndexOf(".") + 1).toLowerCase());
}
