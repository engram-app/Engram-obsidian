/** Canonical folder path: no empty segments (leading, trailing or doubled
 *  slashes). "" means "no folder" and callers must skip it; creating a folder
 *  with an empty name is what produced the phantom folders on Android. */
export function cleanFolderPath(path: string): string {
	return path.split("/").filter(Boolean).join("/");
}

/** `path` after folder `from` moved to `to`: re-keyed when it is `from` or
 *  under it, else null (the move does not touch it). */
export function movedPath(path: string, from: string, to: string): string | null {
	return path === from || path.startsWith(`${from}/`) ? to + path.slice(from.length) : null;
}

/** The folder part of `path`; "" at the vault root. */
export const parentOf = (path: string): string => path.split("/").slice(0, -1).join("/");
