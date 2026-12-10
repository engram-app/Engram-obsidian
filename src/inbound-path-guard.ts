/**
 * The one gate for vault paths the server hands us. Every place that puts
 * server data on disk (create, modify, rename, folder create) checks here, and
 * `SyncEngine.shouldIgnore` uses the same rule so a refused path is simply
 * "ignored" everywhere else (plans, deletes, pushes).
 *
 * Folder names are compared the way case-insensitive and normalizing
 * filesystems (Windows, macOS) would: NFKC, lowercased, with default-ignorable
 * code points removed. A name that only differs by case or Unicode form from
 * the vault config dir or a VCS dir is the same folder on those systems.
 *
 * Pure string logic with no Obsidian imports, so tests and every layer share it.
 */
import { BINARY_EXTENSIONS, TEXT_EXTENSIONS } from "./file-kind";

/** Folders that sync never writes into, in folded form. The vault config dir
 *  is added per call (`app.vault.configDir`, customizable). */
const RESERVED_DIRS = [".git", ".hg", ".svn", ".trash"];
/** Obsidian's default, for a host that reports no config dir. */
const DEFAULT_CONFIG_DIR = ".obsidian";

const DRIVE_LETTER = /^[a-z]:/i;
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const PRINTABLE_ASCII = /^[ -~]*$/;
/** Windows 8.3 short name (`OBSIDI~1`), which can alias a reserved folder. */
const SHORT_NAME = /^[^.~]{1,6}~\d{1,6}(\.[^.]{0,3})?$/;

/** C0 control characters and DEL (NUL included): never valid in a vault path. */
function hasControlChar(s: string): boolean {
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c < 0x20 || c === 0x7f) return true;
	}
	return false;
}

function fold(s: string): string {
	if (PRINTABLE_ASCII.test(s)) return s.toLowerCase();
	return s.normalize("NFKC").replace(DEFAULT_IGNORABLE, "").toLowerCase();
}

function foldedSegments(path: string): string[] {
	return fold(path)
		.split(/[/\\]/)
		.filter((s) => s.length > 0);
}

/** True when `segs` contains `needle` as a consecutive run. */
function containsRun(segs: string[], needle: string[]): boolean {
	if (needle.length === 0) return false;
	for (let i = 0; i + needle.length <= segs.length; i++) {
		if (needle.every((n, j) => segs[i + j] === n)) return true;
	}
	return false;
}

/** Why `path` must not be written from server data, or null when it is fine.
 *  `path` is vault-relative. Empty segments (`a//b`, a trailing `/`) are
 *  allowed: `normalizePath` collapses them before any write. */
export function inboundPathProblem(path: string, configDir?: string): string | null {
	if (path.length === 0) return "empty path";
	if (hasControlChar(path)) return "control character";
	if (path.includes("\\")) return "backslash";
	if (path.startsWith("/")) return "absolute path";
	if (DRIVE_LETTER.test(path)) return "drive letter";
	const raw = path.split("/").filter((s) => s.length > 0);
	if (raw.length === 0) return "empty path";
	for (let i = 0; i < raw.length; i++) {
		const seg = raw[i] as string;
		if (seg === "." || seg === "..") return "dot segment";
		if (seg.endsWith(".") || seg.endsWith(" ")) return "trailing dot or space";
		if (i < raw.length - 1 && SHORT_NAME.test(seg)) return "short name";
	}
	const segs = foldedSegments(path);
	if (segs.some((s) => RESERVED_DIRS.includes(s))) return "reserved folder";
	if (containsRun(segs, foldedSegments(configDir || DEFAULT_CONFIG_DIR))) return "config folder";
	return null;
}

/** `inboundPathProblem` plus the file rule: only the extensions the plugin
 *  itself syncs (notes, canvas, attachments) may be written as files. */
export function inboundFileProblem(path: string, configDir?: string): string | null {
	const problem = inboundPathProblem(path, configDir);
	if (problem) return problem;
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
	if (!TEXT_EXTENSIONS.has(ext) && !BINARY_EXTENSIONS.has(ext)) return "file type not synced";
	return null;
}

/** Thrown by the disk-write backstops when a refused path reaches them. */
export class UnsafeInboundPathError extends Error {
	constructor(reason: string) {
		super(`Refused an inbound path (${reason})`);
		this.name = "UnsafeInboundPathError";
	}
}
