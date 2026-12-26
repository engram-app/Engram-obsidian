/**
 * Which paths belong to the folder for replaced older notes
 * (replaced-notes.ts). Pure string logic: inbound-path-guard.ts makes these
 * paths a built-in ignore, so they are never synced in either direction.
 *
 * No state is needed: a path is ours when it lies under the root folder and is
 * a folder, or a file with the stamp. A user's own files in a folder of that
 * name still sync, and a copy dragged out of it is an ordinary new note.
 */
import { BINARY_EXTENSIONS, TEXT_EXTENSIONS } from "./file-kind";

/** The one place that names the folder: at the vault root, visible. A folder
 *  of that name that is not ours gets a number behind it. */
export const REPLACED_NOTES_FOLDER = "Engram replaced notes";

const ROOT = new RegExp(`^${REPLACED_NOTES_FOLDER}( \\d+)?(/|$)`, "i");
const STAMPED = /\(replaced \d{4}-\d\d-\d\dT[\d-]+Z\)(\.[^.]*)?$/;

export const isReplacedNoteFile = (name: string) => STAMPED.test(name);

/** A saved copy, or a folder it lies in. */
export function isReplacedNotesPath(path: string): boolean {
	if (!ROOT.test(path)) return false;
	const name = path.slice(path.lastIndexOf("/") + 1);
	const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
	const isFile = name.includes(".") && (TEXT_EXTENSIONS.has(ext) || BINARY_EXTENSIONS.has(ext));
	return !isFile || isReplacedNoteFile(name);
}
