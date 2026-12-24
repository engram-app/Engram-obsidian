/** The one owner of "a tool made this folder, do not upload it": which folders
 *  count as machine-made (dependency trees, build output, caches), and whether
 *  a folder is really empty.
 *
 *  These rules only stop NEW uploads from this device. They are not part of
 *  `SyncEngine.shouldIgnore`: what the server already holds keeps syncing both
 *  ways, so no list comparison can read a skipped file as deleted. A wrong
 *  match hides someone's notes, which is worse than a missed folder, so a name
 *  people also use for notes needs evidence. */
import { TFile, TFolder } from "obsidian";

/** Names only tools use. Obsidian hides dot folders, so those mostly matter
 *  where another tool makes them visible. */
const TOOL_ONLY_NAMES: ReadonlySet<string> = new Set([
	"node_modules",
	"bower_components",
	"jspm_packages",
	"__pycache__",
	"__pypackages__",
	".venv",
	".tox",
	".nox",
	".mypy_cache",
	".pytest_cache",
	".ruff_cache",
	".ipynb_checkpoints",
	".gradle",
	".cargo",
	".terraform",
	".next",
	".nuxt",
	".svelte-kit",
	".turbo",
	".parcel-cache",
	".angular",
	".dart_tool",
	".nyc_output",
	".pnpm-store",
	".cache",
]);

/** Files that prove a tool made the folder: `inside` it, or `beside` it in the
 *  parent. Paths may have segments. */
interface Evidence {
	inside?: readonly string[];
	beside?: readonly string[];
	/** What the folder usually is. Set when the settings page should offer to
	 *  ignore one at the vault root on its name alone. */
	hint?: FolderHint;
}

export type FolderHint = "build" | "dependencies" | "python";

const CACHE_TAG = "CACHEDIR.TAG"; // https://bford.info/cachedir/

/** Names that can also be a real notes folder. `packages` is absent on purpose:
 *  a monorepo keeps hand-written docs there and no file proves otherwise. */
const AMBIGUOUS_NAMES: ReadonlyMap<string, Evidence> = new Map([
	["target", { beside: ["Cargo.toml", "pom.xml"], hint: "build" }],
	["dist", { beside: ["package.json", "pyproject.toml", "setup.py"], hint: "build" }],
	[
		"build",
		{
			beside: [
				"package.json",
				"build.gradle",
				"build.gradle.kts",
				"pyproject.toml",
				"setup.py",
			],
			hint: "build",
		},
	],
	["out", { beside: ["next.config.js", "next.config.mjs", "next.config.ts"] }],
	["vendor", { inside: ["autoload.php", "modules.txt"], hint: "dependencies" }],
	["Pods", { inside: ["Manifest.lock"], beside: ["Podfile"], hint: "dependencies" }],
	["obj", { inside: ["project.assets.json"] }],
	["bin", { beside: ["obj/project.assets.json"] }],
	["venv", { inside: ["pyvenv.cfg"], hint: "python" }],
	["env", { inside: ["pyvenv.cfg"] }],
]);

/** Names that sync without evidence but are often machine-made. */
export function hintedFolderNames(): { name: string; hint: FolderHint }[] {
	return [...AMBIGUOUS_NAMES].flatMap(([name, { hint }]) => (hint ? [{ name, hint }] : []));
}

export interface MachineFolder {
	/** Topmost machine-made folder on the path. */
	root: string;
	/** Path of the file that gave it away, or null when the name alone does. */
	evidence: string | null;
}

/** The machine-made folder `path` is, or is in, else null. `hasFile` answers
 *  from the vault index; it is only asked about ambiguous names. `allowed` are
 *  folders the user chose to sync anyway, with everything below them. */
export function machineFolderOf(
	path: string,
	hasFile: (path: string) => boolean,
	allowed: readonly string[] = [],
): MachineFolder | null {
	if (allowed.some((a) => path === a || path.startsWith(`${a}/`))) return null;
	for (let start = 0; start < path.length; ) {
		const slash = path.indexOf("/", start);
		const end = slash < 0 ? path.length : slash;
		const name = path.slice(start, end);
		const root = path.slice(0, end);
		if (TOOL_ONLY_NAMES.has(name)) return { root, evidence: null };
		const rule = AMBIGUOUS_NAMES.get(name);
		if (rule) {
			const inside = [CACHE_TAG, ...(rule.inside ?? [])].map((f) => `${root}/${f}`);
			// Not at the vault root: a vault that is itself a project (a plugin or
			// a published site) has package.json there next to ordinary notes.
			const parent = path.slice(0, start);
			const beside = parent ? (rule.beside ?? []).map((f) => parent + f) : [];
			const evidence = [...inside, ...beside].find(hasFile);
			if (evidence) return { root, evidence };
		}
		start = end + 1;
	}
	return null;
}

/** What a folder's whole subtree holds: no file at all, only files that do not
 *  sync, or at least one that does. */
export type FolderContents = "empty" | "unsynced" | "syncable";

/** A `FolderContents` lookup that visits each folder once however many are
 *  asked about. Valid for one synchronous pass: it remembers its answers. */
export function folderContents(syncs: (file: TFile) => boolean): (f: TFolder) => FolderContents {
	const known = new Map<TFolder, FolderContents>();
	const visit = (folder: TFolder): FolderContents => {
		const seen = known.get(folder);
		if (seen) return seen;
		let result: FolderContents = "empty";
		for (const child of folder.children) {
			const c =
				child instanceof TFolder
					? visit(child)
					: child instanceof TFile && syncs(child)
						? "syncable"
						: "unsynced";
			if (c === "syncable") {
				result = c;
				break;
			}
			if (c === "unsynced") result = c;
		}
		known.set(folder, result);
		return result;
	};
	return visit;
}

/** Files at any depth below `folder`. */
export function countFiles(folder: TFolder): number {
	let n = 0;
	for (const child of folder.children) n += child instanceof TFolder ? countFiles(child) : 1;
	return n;
}

/** Every topmost machine-made folder below `from`, biggest first. */
export function findMachineFolders(
	from: TFolder,
	matchOf: (path: string) => MachineFolder | null,
): (MachineFolder & { files: number })[] {
	const found: (MachineFolder & { files: number })[] = [];
	const visit = (folder: TFolder) => {
		for (const child of folder.children) {
			if (!(child instanceof TFolder)) continue;
			const match = matchOf(child.path);
			if (match) found.push({ ...match, files: countFiles(child) });
			else visit(child);
		}
	};
	visit(from);
	return found.sort((a, b) => b.files - a.files);
}
