/**
 * The one rule for "is this a path inside the vault". Every sync entry point
 * (mint, push, bind) and every disk mutation (rename, trash, modify) asks it.
 *
 * Why it exists: newer Obsidian opens a .md file from OUTSIDE the vault in
 * place, and that TFile's path is a URL (`file:///Users/a/n.md`, which
 * normalizePath turns into `file:/Users/a/n.md`). The plugin minted an id for
 * it and uploaded it; the backend turned `:` into `/`, so it synced back into
 * the vault as `file/Users/a/n.md`, and the rename follower then MOVED the
 * user's real outside file into the vault under that name.
 *
 * Plain TS on purpose (not the Rust core): a few prefix checks, and the guard
 * must be synchronous and present before the optional WASM core loads.
 *
 * Deliberately narrow so real vault names keep syncing: a ':' inside a name
 * (`notes/a:b.md`, `todo:list.md`) is allowed. Rejected:
 * - empty
 * - a URL scheme followed by a slash (`file:/`, `obsidian://`, `app://`), or
 *   one of the schemes Obsidian/Capacitor use for files, with anything but a
 *   space after (`App: ideas.md` is a title and syncs)
 * - a Windows drive (`C:`, `C:\`, `C:/`)
 * - an absolute path (leading `/` or `\`)
 * - any `..` segment
 */
import { rlog } from "./remote-log";

const SCHEME_THEN_SLASH = /^[A-Za-z][A-Za-z0-9+.-]*:[\\/]/;
/** URL schemes Obsidian and Capacitor give files, lowercase. The one list:
 *  the guard below and the outside-vault import notice both read it. */
export const FILE_URL_SCHEMES = ["file", "obsidian", "app", "capacitor", "content"] as const;
// "App: ideas.md" is a title, not a URL: a space after the ':' never
// follows a scheme, so those names stay syncable.
const FILE_SCHEMES = new RegExp(`^(?:${FILE_URL_SCHEMES.join("|")}):(?!\\s)`, "i");
const DRIVE = /^[A-Za-z]:(?:[\\/]|$)/;

export function isVaultPath(path: string): boolean {
	if (!path) return false;
	if (path[0] === "/" || path[0] === "\\") return false;
	if (SCHEME_THEN_SLASH.test(path) || FILE_SCHEMES.test(path) || DRIVE.test(path)) return false;
	return !path.split(/[\\/]/).includes("..");
}

/** `isVaultPath`, plus the stringified-null literals a caller bug once minted
 *  and CRDT-enrolled as note keys (prod data.json, 2026-07-07). The rule for
 *  anything used as a note-id key. */
export function isNoteKey(path: string): boolean {
	return isVaultPath(path) && path !== "null" && path !== "undefined";
}

/** `obj` without its non-vault keys, and how many were dropped. Load-time
 *  cleanup of state an affected install already persisted. Only bookkeeping
 *  is dropped: vault FILES under `file/...` are never touched, they may be
 *  the user's only copy. */
export function withoutNonVaultKeys<T>(obj: Record<string, T>): {
	kept: Record<string, T>;
	dropped: number;
} {
	const kept: Record<string, T> = {};
	let dropped = 0;
	for (const [path, value] of Object.entries(obj)) {
		if (isVaultPath(path)) kept[path] = value;
		else dropped++;
	}
	return { kept, dropped };
}

/** One log line per store for the load cleanup above. */
export function logDroppedNonVault(store: string, dropped: number): void {
	if (dropped > 0) {
		rlog().warn("lifecycle", `Dropped ${dropped} non-vault path(s) from ${store} on load`);
	}
}

/** Last line of defence for disk mutations: throw rather than rename, trash
 *  or write anything that is not in the vault. */
export function assertVaultPath(path: string, action: string): void {
	if (!isVaultPath(path)) {
		throw new Error(`refusing to ${action} a path outside the vault`);
	}
}
