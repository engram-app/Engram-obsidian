/** The engine must not upload machine-made folder trees (prod 2026-12-23: one
 *  import left 64k folders for 2,000 notes), and must keep syncing whatever it
 *  already synced inside one. */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { TFile, TFolder } from "obsidian";
import type { EngramApi } from "../src/api";
import { ExplicitFolders } from "../src/explicit-folders";
import { fnv1a, SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

let nodes: Map<string, TFile | TFolder>;
let sent: string[];
let engine: SyncEngine;
let pushed: string[];
let trashed: string[];

/** Put a file (or, with a trailing slash, a folder) in the vault, parents too. */
function add(path: string): TFile | TFolder {
	const isFolder = path.endsWith("/");
	const p = isFolder ? path.slice(0, -1) : path;
	const have = nodes.get(p);
	if (have) return have;
	const node = isFolder ? new TFolder(p, []) : new TFile(p);
	nodes.set(p, node);
	const cut = p.lastIndexOf("/");
	if (cut > 0) (add(`${p.slice(0, cut)}/`) as TFolder).children.push(node);
	return node;
}

const settings = { ...DEFAULT_SETTINGS, vaultId: "v1", debounceMs: 10 };
const internals = () =>
	engine as unknown as {
		pushCandidates(since: number): TFile[];
		moveAttachmentRow(): Promise<string>;
		pushFile(f: TFile): Promise<boolean>;
	};
const track = (path: string) =>
	engine.importSyncState({ [path]: { hash: fnv1a("x"), serverHash: "h" } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const create = (path: string) => engine.handleFolderCreate(add(`${path}/`));

beforeEach(async () => {
	nodes = new Map();
	sent = [];
	pushed = [];
	trashed = [];
	const api = {
		createFolder: mock(async (f: string) => {
			sent.push(f);
			return { folder: { name: f, count: 0 } };
		}),
		createFolders: mock(async (fs: string[]) => {
			sent.push(...fs);
			return { folders: [], rejected: [] };
		}),
		deleteFolder: mock(async () => undefined),
		deleteAttachment: mock(async () => ({ deleted: true, path: "" })),
		listExplicitFolders: mock(async () => []),
		getRateLimit: mock(async () => 0),
		getManifest: mock(async () => null),
	} as unknown as EngramApi;
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: (p: string) => nodes.get(p) ?? null,
			getFileByPath: (p: string) => nodes.get(p) ?? null,
			getAllLoadedFiles: () => [...nodes.values()],
			getFiles: () => [...nodes.values()].filter((n) => n instanceof TFile),
			cachedRead: async () => "x",
			read: async () => "x",
		},
		fileManager: {
			trashFile: mock(async (f: TFile | TFolder) => {
				trashed.push(f.path);
			}),
		},
		workspace: { getActiveViewOfType: () => null },
	} as any;
	engine = new SyncEngine(app, api, settings, async () => undefined);
	engine.setReady();
	const explicit = new ExplicitFolders(
		{
			read: () => Promise.reject(new Error("ENOENT")),
			write: async () => undefined,
		},
		"f.json",
	);
	await explicit.load();
	engine.explicitFolders = explicit;
	internals().pushFile = async (f) => {
		pushed.push(f.path);
		return true;
	};
});
afterEach(() => engine.destroy());

describe("seeding folders", () => {
	test("an unlisted dependency tree is not seeded, an empty folder is", async () => {
		for (let i = 0; i < 50; i++) add(`app/weird_deps/p${i}/lib/index.js`);
		add("Ideas/");
		await engine.seedEmptyFolders();
		expect(sent).toEqual(["Ideas"]);
	});

	test("an empty folder inside node_modules is not seeded", async () => {
		add("app/node_modules/pkg/empty/");
		add("Ideas/");
		await engine.seedEmptyFolders();
		expect(sent).not.toContain("app/node_modules/pkg/empty");
		expect(sent).toContain("Ideas");
	});
});

describe("live folder creates", () => {
	test("a new folder that fills with files that do not sync is not uploaded", async () => {
		const done = Promise.all(["deps", "deps/a", "deps/a/lib"].map(create));
		add("deps/a/lib/index.js");
		await done;
		expect(sent).toEqual([]);
	});

	test("a new folder left empty is uploaded after the debounce", async () => {
		await create("Ideas");
		expect(sent).toEqual(["Ideas"]);
	});

	test("a new folder that gets a note is uploaded", async () => {
		const done = create("Trip");
		add("Trip/plan.md");
		await done;
		expect(sent).toEqual(["Trip"]);
	});

	test("a folder created in node_modules is not uploaded, even empty", async () => {
		await create("app/node_modules/pkg");
		expect(sent).toEqual([]);
	});

	test("creates that keep arriving do not hold back an earlier one", async () => {
		const first = create("Ideas");
		for (let i = 0; i < 10; i++) {
			await wait(4);
			void create(`More${i}`);
		}
		expect(sent).toContain("Ideas");
		await first;
	});
});

describe("files in a machine-made folder", () => {
	test("new notes and attachments are not uploaded", async () => {
		for (const p of ["app/node_modules/x/README.md", "app/node_modules/x/logo.png"]) {
			engine.handleModify(add(p));
		}
		engine.handleModify(add("app/notes.md"));
		await wait(40);
		expect(pushed).toEqual(["app/notes.md"]);
		expect(
			internals()
				.pushCandidates(0)
				.map((f) => f.path),
		).toEqual(["app/notes.md"]);
	});

	test("the file that proves the folder can land after the note", async () => {
		engine.handleModify(add("app/target/doc/README.md"));
		add("app/Cargo.toml");
		await wait(40);
		expect(pushed).toEqual([]);
	});

	test("the same holds for an edit deferred to the end of a pull", async () => {
		add("app/target/doc/README.md");
		add("app/Cargo.toml");
		const inner = engine as unknown as {
			pendingPostPullPushes: Set<string>;
			pushFileBulk(f: TFile): Promise<boolean>;
			flushPostPullPushes(): Promise<void>;
		};
		inner.pushFileBulk = internals().pushFile;
		inner.pendingPostPullPushes.add("app/target/doc/README.md");
		await inner.flushPostPullPushes();
		expect(pushed).toEqual([]);
	});

	test("a build folder without evidence still uploads", async () => {
		engine.handleModify(add("House/build/plan.md"));
		await wait(40);
		expect(pushed).toEqual(["House/build/plan.md"]);
	});

	test("a file synced before keeps uploading its edits", async () => {
		const path = "app/node_modules/x/README.md";
		const file = add(path);
		track(path);
		expect(engine.skipsUpload(path)).toBe(false);
		engine.handleModify(file);
		await wait(40);
		expect(pushed).toEqual([path]);
	});

	test("inbound rules do not change: the folder is not ignored", () => {
		expect(engine.shouldIgnore("app/node_modules/x/README.md")).toBe(false);
	});

	test("a folder the user allowed uploads, and skips again when taken back", () => {
		const path = "app/node_modules/x/README.md";
		add(path);
		expect(engine.skipsUpload(path)).toBe(true);
		engine.updateSettings({ ...settings, syncAnywayFolders: ["app/node_modules"] });
		expect(engine.skipsUpload(path)).toBe(false);
		engine.updateSettings({ ...settings, syncAnywayFolders: [] });
		expect(engine.skipsUpload(path)).toBe(true);
	});

	test("a synced attachment moved in is re-uploaded when the server move fails", async () => {
		// The fallback deletes the old path: without the upload that is a delete.
		track("pic.png");
		internals().moveAttachmentRow = async () => "failed";
		const file = add("app/node_modules/pic.png");
		await engine.handleRename(file, "pic.png");
		expect(pushed).toEqual(["app/node_modules/pic.png"]);
	});

	test("an unsynced file moved in is not uploaded", async () => {
		await engine.handleRename(add("app/node_modules/pic.png"), "pic.png");
		expect(pushed).toEqual([]);
	});
});

describe("gate replay", () => {
	test("journaled creates are judged by content, moved markers always go", async () => {
		await engine.explicitFolders?.add("Old");
		engine.setSyncBlocked(true);
		await create("deps");
		add("deps/index.js");
		await create("Ideas");
		add("app/node_modules/Old/");
		await (
			engine as unknown as { renameExplicitFolders(a: string, b: string): Promise<void> }
		).renameExplicitFolders("Old", "app/node_modules/Old");
		engine.setSyncBlocked(false);
		await (engine as unknown as { replayGateJournal(): Promise<void> }).replayGateJournal();
		expect(sent.sort()).toEqual(["Ideas", "app/node_modules/Old"]);
	});
});

describe("folders the server dropped", () => {
	test("an empty folder is trashed, one in node_modules stays on disk", async () => {
		// Obsidian lists neither hidden files nor what it cannot index, so a
		// package folder can look empty here and still hold files.
		for (const p of ["Ideas", "app/node_modules/pkg"]) {
			add(`${p}/`);
			await engine.explicitFolders?.add(p);
		}
		await (engine as unknown as { syncExplicitFolders(): Promise<void> }).syncExplicitFolders();
		expect(trashed).toEqual(["Ideas"]);
		expect(engine.explicitFolders?.has("app/node_modules/pkg")).toBe(false);
	});
});
