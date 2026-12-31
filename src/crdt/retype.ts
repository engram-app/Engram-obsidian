/** A doc whose note changed type by a rename (#974): `.md` to `.canvas` or back.
 *
 *  A doc has a half per type, the note text and the board. The server puts the text
 *  in the half of the new type when it renames the note, leaves the other half as it
 *  is, and marks which one counts (Engram#3500, `CrdtBridge.convert_doc/4`). An older
 *  server does neither. */
import type * as Y from "yjs";
import type { DocKind } from "../file-kind";
import {
	canvasIsEmpty,
	canvasWasEmptied,
	parseCanvas,
	projectCanvas,
	sameCanvas,
} from "./canvas-codec";
import { CONTENT_KEY, projectNoteDoc, sameNoteMeaning } from "./frontmatter-codec";
import { bodyWasEmptied, docHasAnyHistory } from "./note-seed";

const RETYPED_KEY = "engram_retyped";

/** The text of the half that shows a note of type `kind`. */
export function projectKind(doc: Y.Doc, kind: DocKind): string {
	return kind === "canvas" ? projectCanvas(doc) : projectNoteDoc(doc);
}

const otherKind = (kind: DocKind): DocKind => (kind === "canvas" ? "note" : "canvas");

/** The server's mark, when it says the half of type `kind` is the note's. */
function markFor(doc: Y.Doc, kind: DocKind): Y.Item | null {
	const item = doc.getMap(RETYPED_KEY)._map.get("now");
	if (!item || item.deleted) return null;
	const { shape } = (item.content.getContent()[0] ?? {}) as { shape?: unknown };
	return shape === (kind === "canvas" ? "canvas" : "text") ? item : null;
}

export const markedAs = (doc: Y.Doc, kind: DocKind): boolean => markFor(doc, kind) !== null;

/** Which conversion the mark is of: another rename makes another one. */
export function markId(doc: Y.Doc): string | undefined {
	const id = doc.getMap(RETYPED_KEY)._map.get("now")?.id;
	return id && `${id.client}:${id.clock}`;
}

/** Only the half of the other type holds something: opened for the first time since
 *  the rename. */
export function onlyOtherHalf(doc: Y.Doc, kind: DocKind): boolean {
	return !docHasAnyHistory(doc, kind) && docHasAnyHistory(doc, otherKind(kind));
}

/** As `onlyOtherHalf`, and the empty half of type `kind` was never filled: that it is
 *  empty says nothing about the file's text. */
export function neverFilled(doc: Y.Doc, kind: DocKind): boolean {
	if (!onlyOtherHalf(doc, kind)) return false;
	return kind === "canvas" ? !canvasWasEmptied(doc) : !bodyWasEmptied(doc.getText(CONTENT_KEY));
}

/** A board's doc that has the note's text, which is no board. */
export function boardIsText(doc: Y.Doc): boolean {
	if (!canvasIsEmpty(doc)) return false;
	const text = projectNoteDoc(doc);
	return text.trim() !== "" && parseCanvas(text) === null;
}

export const sameEither = (a: string, b: string): boolean =>
	sameNoteMeaning(a, b) || sameCanvas(a, b);

/** The half of the old type, when it says something else than the one of `kind`. */
export function differingOldHalf(doc: Y.Doc, kind: DocKind): string | null {
	const old = otherKind(kind);
	if (!docHasAnyHistory(doc, old)) return null;
	const left = projectKind(doc, old);
	return sameEither(left, projectKind(doc, kind)) ? null : left;
}
