/** Names of the dated copies the plugin makes of a note. */

type CopyWord = "conflict" | "replaced";

/** A dated `<name> (<word> <stamp>).<ext>` path beside `normalized`.
 *  Millisecond-precision stamp (not date-only): two copies of the SAME note
 *  within one day would otherwise collide, and a collision degrades to an
 *  in-place modify that silently clobbers the first copy. Keeps the file's own
 *  extension, whatever it is: a canvas copy stays a canvas, and an
 *  attachment copy stays an image (a `.md` suffix made Obsidian read the
 *  only copy of the bytes as a note). A name with no extension gets `.md`. A
 *  long name is cut to fit a file system's limit, or no copy could be made. */
export function stampedCopyPath(normalized: string, word: CopyWord, at = Date.now()): string {
	const { prefix, suffix } = stampedCopyName(
		normalized,
		word,
		new Date(at).toISOString().replace(/[:.]/g, "-"),
	);
	return prefix + suffix;
}

/** `stampedCopyPath`, moved on a millisecond at a time while `taken`: long names
 *  cut to the same start would otherwise share one path. */
export function freeCopyPath(
	normalized: string,
	word: CopyWord,
	taken: (path: string) => boolean,
): string {
	let at = Date.now();
	for (let tries = 0; tries < 1_000 && taken(stampedCopyPath(normalized, word, at)); tries++)
		at++;
	return stampedCopyPath(normalized, word, at);
}

/** The first part `stampedCopyName` gives every copy of one file, read back from
 *  a copy's path. Null: not such a copy. */
export function copyPrefixOf(path: string, word: CopyWord): string | null {
	const mark = ` (${word} `;
	const at = path.lastIndexOf(mark);
	return at > path.lastIndexOf("/") ? path.slice(0, at + mark.length) : null;
}

const STAMP_LENGTH = "2026-01-01T00-00-00-000Z".length;

/** A copy's path in two parts; every copy of one file shares the first. */
export function stampedCopyName(
	normalized: string,
	word: CopyWord,
	stamp: string,
): { prefix: string; suffix: string } {
	const dot = normalized.lastIndexOf(".");
	const hasExt = dot > normalized.lastIndexOf("/") + 1;
	const base = hasExt ? normalized.slice(0, dot) : normalized;
	const suffix = `${stamp}).${hasExt ? normalized.slice(dot + 1) : "md"}`;
	const slash = base.lastIndexOf("/") + 1;
	const mark = ` (${word} `;
	const taken = utf8Bytes(mark + suffix) + STAMP_LENGTH - stamp.length;
	let name = [...base.slice(slash)];
	while (name.length > 0 && utf8Bytes(name.join("")) > MAX_FILE_NAME_BYTES - taken)
		name = name.slice(0, -1);
	return { prefix: `${base.slice(0, slash)}${name.join("").trimEnd()}${mark}`, suffix };
}

/** What common file systems allow for one name. */
const MAX_FILE_NAME_BYTES = 255;
const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;
