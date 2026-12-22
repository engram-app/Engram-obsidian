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
import { BINARY_EXTENSIONS, isNotePath, TEXT_EXTENSIONS } from "./file-kind";
import { isReplacedNotesPath } from "./replaced-notes-path";
import { isVaultPath } from "./vault-path";

/** Folders that sync never writes into, in folded form. The vault's own
 *  config dir is added per call (`app.vault.configDir`). Another device's
 *  config dir is covered by its own guard plus the extension allowlist. */
const RESERVED_DIRS: ReadonlySet<string> = new Set([".git", ".hg", ".svn", ".trash"]);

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

/** A segment ending in "." or " " can fold to a different (or empty) name. */
const SEGMENT_ENDS_DOT_OR_SPACE = /[. ](\/|$)/;
/** A segment Windows trims to nothing (`...`, `. `), once normalized. */
const DOT_SPACE_ONLY = /^[. ]*$/;

/** NFKC with default-ignorable code points removed; ASCII is already final. */
function normalizeSegment(s: string): string {
	return PRINTABLE_ASCII.test(s) ? s : s.normalize("NFKC").replace(DEFAULT_IGNORABLE, "");
}

/** The name a case-insensitive, normalizing filesystem (Windows, macOS) sees
 *  for one segment. Windows also drops an NTFS stream suffix
 *  (`x::$INDEX_ALLOCATION` is folder `x`), then trailing dots and spaces. */
function foldSegment(s: string): string {
	return foldNormalized(normalizeSegment(s));
}

/** `foldSegment` for a segment already through `normalizeSegment`. */
function foldNormalized(normalized: string): string {
	let n = normalized;
	const colon = n.indexOf(":");
	if (colon >= 0) n = n.slice(0, colon);
	let end = n.length;
	while (end > 0 && (n[end - 1] === "." || n[end - 1] === " ")) end--;
	return n.slice(0, end).toLowerCase();
}

function foldedSegments(path: string): string[] {
	return path
		.split(/[/\\]/)
		.filter((s) => s.length > 0)
		.map(foldSegment);
}

/** Folded config-dir segments, cached: `shouldIgnore` runs this per path in
 *  whole-vault scans, always with the same config dir. */
let configKey: string | undefined;
let configSegs: string[] = [];
/** Every config-dir segment starts with "." (true for any normal config dir). */
let cfgDotted = false;
function configSegments(configDir: string): string[] {
	if (configDir !== configKey) {
		configKey = configDir;
		configSegs = foldedSegments(configDir);
		cfgDotted = configSegs.every((s) => s.startsWith("."));
	}
	return configSegs;
}

/** True when `segs` contains `needle` as a consecutive run. */
function containsRun(segs: string[], needle: string[]): boolean {
	if (needle.length === 0) return false;
	for (let i = 0; i + needle.length <= segs.length; i++) {
		if (needle.every((n, j) => segs[i + j] === n)) return true;
	}
	return false;
}

/** Why `path` is never synced either way (local ignore and inbound write), or null when it is fine.
 *  `path` is vault-relative. Empty segments (`a//b`, a trailing `/`) are
 *  allowed: `normalizePath` collapses them before any write. A folder name
 *  ending in a dot or space is allowed (legal outside Windows, kept by the
 *  server); it only counts as reserved when Windows would read it as one. */
export function ignoredPathProblem(path: string, configDir?: string): string | null {
	if (path.length === 0) return "empty path";
	if (hasControlChar(path)) return "control character";
	if (path.includes("\\")) return "backslash";
	// Absolute, drive, URL-scheme and ".." paths: the one vault-path rule, so
	// the ignore and the outside-vault guard never disagree ("Q:A.md" syncs).
	if (!isVaultPath(path)) return "not a vault path";
	// No config dir means we cannot tell what to protect: refuse every write.
	if (!configDir) return "no config dir";
	if (isReplacedNotesPath(path)) return "replaced note copy";
	const cfg = configSegments(configDir);
	// Fast path for the common vault path: plain ASCII with no segment starting
	// with "." and no "~" cannot be a dot segment, a short name or a dot-named
	// reserved folder, so skip the per-segment split and fold.
	if (
		cfgDotted &&
		!path.startsWith(".") &&
		!path.includes("/.") &&
		!path.includes("~") &&
		!SEGMENT_ENDS_DOT_OR_SPACE.test(path) &&
		PRINTABLE_ASCII.test(path)
	) {
		return null;
	}
	const raw = path.split("/").filter((s) => s.length > 0);
	if (raw.length === 0) return "empty path";
	const segs: string[] = [];
	for (let i = 0; i < raw.length; i++) {
		const seg = raw[i] as string;
		if (seg === "." || seg === "..") return "dot segment";
		if (i < raw.length - 1 && seg.includes("~") && SHORT_NAME.test(seg)) return "short name";
		// `...` or `. ` trims to nothing: Windows has no name to give it.
		const normalized = normalizeSegment(seg);
		if (DOT_SPACE_ONLY.test(normalized)) return "dot segment";
		const folded = foldNormalized(normalized);
		if (RESERVED_DIRS.has(folded)) return "reserved folder";
		// Every device's config dir is a dot-led root folder, and Obsidian
		// never shows dot paths, so no root dot folder is a user's to sync.
		if (i === 0 && raw.length > 1 && folded.startsWith(".")) return "hidden root folder";
		segs.push(folded);
	}
	if (containsRun(segs, cfg)) return "config folder";
	return null;
}

/** Why server data must not be written at `path`: `ignoredPathProblem` plus
 *  ":", which Obsidian forbids and Windows reads as an NTFS stream. Not part
 *  of the local ignore: a local file with ":" is renamed on push instead.
 *  Fullwidth U+FF1A is an ordinary name character (users type it in place of
 *  ":") and stays allowed; reserved folders spelled with it fold above. */
export function inboundPathProblem(path: string, configDir?: string): string | null {
	if (path.includes(":")) return "colon";
	return ignoredPathProblem(path, configDir);
}

/** `inboundPathProblem` plus the file rule: only the extensions the plugin
 *  itself syncs (notes, canvas, attachments) may be written as files. */
export function inboundFileProblem(path: string, configDir?: string): string | null {
	const problem = inboundPathProblem(path, configDir);
	if (problem) return problem;
	const name = path.slice(path.lastIndexOf("/") + 1);
	// Windows drops a trailing dot or space, so `x.exe.` lands as `x.exe`.
	if (name.endsWith(".") || name.endsWith(" ")) return "trailing dot or space";
	const dot = name.lastIndexOf(".");
	const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
	if (!TEXT_EXTENSIONS.has(ext) && !BINARY_EXTENSIONS.has(ext)) return "file type not synced";
	return null;
}

/** `inboundFileProblem` for an attachment row: also refuses a note's path. A
 *  note there belongs to the note sync, so attachment bytes would overwrite it
 *  and an attachment delete would trash it. */
export function inboundAttachmentProblem(path: string, configDir?: string): string | null {
	const problem = inboundFileProblem(path, configDir);
	if (problem) return problem;
	return isNotePath(path) ? "attachment at a note path" : null;
}

/** Thrown by the disk-write backstops when a refused path reaches them. */
export class UnsafeInboundPathError extends Error {
	constructor(reason: string) {
		super(`Refused an inbound path (${reason})`);
		this.name = "UnsafeInboundPathError";
	}
}
