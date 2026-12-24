/** The engine must not upload machine-made folder trees (prod 2026-12-23: one
 *  import left 64k folders for 2,000 notes), and must keep syncing whatever it
 *  already synced inside one. */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { TFile, TFolder } from "obsidian";
import type { EngramApi } from "../src/api";
import { NotesCapGate } from "../src/crdt-op-dispatch";
import { ExplicitFolders } from "../src/explicit-folders";
import { fnv1a, SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { __noticeCapture } from "./__mocks__/obsidian";

let nodes: Map<string, TFile | TFolder>;
let sent: string[];
let engine: SyncEngine;
let pushed: string[];
let trashed: string[];
let saved: unknown[];
/** What the disk lists in a folder beyond what Obsidian indexes. */
let hidden: Record<string, string[]>;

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

/** Take a node off the disk, and out of its parent. */
function remove(path: string): void {
	const node = nodes.get(path);
	nodes.delete(path);
	const parent = nodes.get(path.slice(0, path.lastIndexOf("/")));
	if (parent instanceof TFolder) parent.children = parent.children.filter((c) => c !== node);
}

const settings = { ...DEFAULT_SETTINGS, vaultId: "v1", debounceMs: 10 };
const internals = () =>
	engine as unknown as {
		pushCandidates(since: number): TFile[];
		moveAttachmentRow(): Promise<string>;
		pushFile(f: TFile): Promise<boolean>;
		syncExplicitFolders(): Promise<void>;
		leaveMovedFolder(from: string, seq: number | null): Promise<void>;
		removeEmptyFolders(path: string): Promise<void>;
		replayGateJournal(): Promise<void>;
		failedFolderCreates: Set<string>;
		explicitMoves: Map<string, string>;
		reconcile(): Promise<{ missing: string[]; extraOnServer: string[] } | null>;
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
	saved = [];
	hidden = {};
	__noticeCapture.notices = [];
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
			adapter: {
				list: async (p: string) => ({ files: hidden[p] ?? [], folders: [] }),
			},
		},
		fileManager: {
			trashFile: mock(async (f: TFile | TFolder) => {
				trashed.push(f.path);
				remove(f.path);
			}),
		},
		workspace: { getActiveViewOfType: () => null },
	} as any;
	engine = new SyncEngine(app, api, settings, async () => {
		saved.push(engine.exportGateJournal());
	});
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

	test("at the note limit, a new folder whose notes wait is not uploaded", async () => {
		const gate = new NotesCapGate(() => 0);
		engine.setCrdtPorts({ capGate: gate });
		gate.trip("notes_cap_reached");
		const done = Promise.all(["Trip", "Pics", "Ideas"].map(create));
		add("Trip/plan.md");
		add("Pics/a.png");
		await done;
		expect(sent.sort()).toEqual(["Ideas", "Pics"]);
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

describe("a folder that only looks empty is never trashed", () => {
	test("Sync anyway does not let a dropped folder be trashed", async () => {
		add("app/node_modules/pkg/");
		await engine.explicitFolders?.add("app/node_modules/pkg");
		engine.updateSettings({ ...settings, syncAnywayFolders: ["app/node_modules"] });
		await internals().syncExplicitFolders();
		expect(trashed).toEqual([]);
	});

	test("a server folder move leaves a machine folder on disk", async () => {
		add("app/node_modules/pkg/");
		await internals().leaveMovedFolder("app", 5);
		expect(trashed).toEqual([]);
	});

	test("the walk up from a deleted file stops at a machine folder", async () => {
		add("app/node_modules/pkg/");
		await internals().removeEmptyFolders("app/node_modules/pkg/README.md");
		expect(trashed).toEqual([]);
	});

	test("files Obsidian does not index keep a folder whose proof file is gone", async () => {
		for (const p of ["app/target/debug", "Ideas"]) {
			add(`${p}/`);
			await engine.explicitFolders?.add(p);
		}
		hidden["app/target/debug"] = ["app/target/debug/.fingerprint"];
		hidden.Ideas = ["Ideas/.DS_Store"];
		await internals().syncExplicitFolders();
		expect(trashed).toEqual(["Ideas"]);
	});
});

describe("folder creates the server did not take", () => {
	// A listing that takes long enough for something else to happen.
	const slowDisk = () => {
		(engine as any).app.vault.adapter.list = async () => {
			await wait(5);
			return { files: [], folders: [] };
		};
	};

	test("a note that lands while the disk is listed is not trashed", async () => {
		add("Ideas/");
		await engine.explicitFolders?.add("Ideas");
		slowDisk();
		const run = internals().syncExplicitFolders();
		await wait(2);
		add("Ideas/new.md");
		await run;
		expect(trashed).toEqual([]);
	});

	test("a folder renamed while the disk is listed is not trashed", async () => {
		const ideas = add("Ideas/");
		await engine.explicitFolders?.add("Ideas");
		slowDisk();
		const run = internals().syncExplicitFolders();
		await wait(2);
		nodes.delete("Ideas");
		ideas.path = "Plans";
		nodes.set("Plans", ideas);
		await run;
		expect(trashed).toEqual([]);
	});

	test("a folder kept for hidden files is not posted back, nor its parent", async () => {
		add("Old/Ideas/");
		add("Fresh/Sub/");
		hidden["Old/Ideas"] = ["Old/Ideas/.gitkeep"];
		await internals().removeEmptyFolders("Old/Ideas/a.md");
		expect(trashed).toEqual([]);
		await engine.seedEmptyFolders();
		expect(sent.sort()).toEqual(["Fresh", "Fresh/Sub"]);
	});

	test("a folder deleted while the disk is listed is not posted", async () => {
		add("Ideas/");
		slowDisk();
		const run = engine.seedEmptyFolders();
		await wait(2);
		remove("Ideas");
		await run;
		expect(sent).toEqual([]);
	});

	test("a create owed since an outage is judged again", async () => {
		add("deps/a/index.js");
		add("app/node_modules/x/");
		add("app/node_modules/Old/");
		add("Ideas/");
		for (const p of ["deps", "app/node_modules/x", "app/node_modules/Old", "Ideas"])
			internals().failedFolderCreates.add(p);
		internals().explicitMoves.set("Old", "app/node_modules/Old");
		await internals().syncExplicitFolders();
		expect(sent.sort()).toEqual(["Ideas", "app/node_modules/Old"]);
	});

	test("a refused folder is not sent again on the next catch-up", async () => {
		add("One/");
		add("Two/");
		(engine as any).api.createFolders = async (fs: string[]) => {
			sent.push(...fs);
			return { folders: [], rejected: ["Two"] };
		};
		await engine.seedEmptyFolders();
		await engine.seedEmptyFolders();
		expect(sent.sort()).toEqual(["One", "Two"]);
	});
});

test("an upload owed for a moved attachment survives a restart", async () => {
	track("pic.png");
	internals().moveAttachmentRow = async () => "failed";
	let savedBeforeDelete: unknown;
	(engine as any).api.deleteAttachment = async () => {
		savedBeforeDelete = saved.at(-1);
		return { deleted: true, path: "" };
	};
	internals().pushFile = async () => new Promise<boolean>(() => undefined); // closed mid-upload
	void engine.handleRename(add("app/node_modules/pic.png"), "pic.png");
	await wait(5);
	expect(savedBeforeDelete).toEqual([{ op: "push", path: "app/node_modules/pic.png" }]);

	const { app, api } = engine as any;
	const next = new SyncEngine(app, api, settings, async () => undefined);
	next.setReady();
	(next as any).pushFile = async (f: TFile) => {
		pushed.push(f.path);
		return true;
	};
	next.importGateJournal(savedBeforeDelete);
	await (next as any).replayGateJournal();
	next.destroy();
	expect(pushed).toEqual(["app/node_modules/pic.png"]);
});

test("two journaled renames still upload the attachment", async () => {
	track("pic.png");
	internals().moveAttachmentRow = async () => "failed";
	(engine as any).pushFileBulk = async (f: TFile) => {
		pushed.push(f.path);
		return true;
	};
	engine.setSyncBlocked(true);
	await engine.handleRename(add("app/node_modules/pic.png"), "pic.png");
	remove("app/node_modules/pic.png");
	await engine.handleRename(add("app/node_modules/logo.png"), "app/node_modules/pic.png");
	engine.setSyncBlocked(false);
	await internals().replayGateJournal();
	expect(pushed).toEqual(["app/node_modules/logo.png"]);
});

test("an owed upload that failed follows a second rename, and is saved", async () => {
	track("pic.png");
	internals().moveAttachmentRow = async () => "failed";
	internals().pushFile = async () => false;
	await engine.handleRename(add("app/node_modules/pic.png"), "pic.png");
	await wait(30);
	remove("app/node_modules/pic.png");
	saved = [];
	await engine.handleRename(add("app/node_modules/logo.png"), "app/node_modules/pic.png");
	expect(JSON.stringify(saved)).toContain("app/node_modules/logo.png");
	expect(
		internals()
			.pushCandidates(0)
			.map((f) => f.path),
	).toEqual(["app/node_modules/logo.png"]);
});

test("a note held back by a nearby file is announced once per folder", async () => {
	add("app/package.json");
	engine.handleModify(add("app/build/one.md"));
	engine.handleModify(add("app/build/two.md"));
	engine.handleModify(add("app/node_modules/pkg/README.md"));
	await wait(30);
	expect(pushed).toEqual([]);
	expect(__noticeCapture.notices.map((n) => n.message)).toEqual([
		expect.stringContaining("app/build"),
	]);
});

test("reconcile does not call a held file on both sides server-only", async () => {
	add("app/node_modules/pkg/README.md");
	(engine as any).api.getManifest = async () => ({
		notes: [{ path: "app/node_modules/pkg/README.md", content_hash: "h" }],
		attachments: [],
	});
	const result = await internals().reconcile();
	expect(result?.extraOnServer).toEqual([]);
});

describe("a folder kept on disk is not posted back", () => {
	afterEach(() => {
		settings.syncAnywayFolders = []; // shared between tests
	});
	const dropIdeas = async () => {
		add("Old/Ideas/");
		hidden["Old/Ideas"] = ["Old/Ideas/.gitkeep"];
		await engine.explicitFolders?.add("Old/Ideas");
		await internals().syncExplicitFolders();
		await engine.seedEmptyFolders();
	};

	test("A: nor the folder around a dropped one", async () => {
		await dropIdeas();
		expect(trashed).toEqual([]);
		expect(sent).toEqual([]);
	});

	test("B: nor a Sync anyway folder", async () => {
		settings.syncAnywayFolders = ["app/node_modules"];
		(engine as any).parseIgnorePatterns();
		add("app/node_modules/");
		await internals().removeEmptyFolders("app/node_modules/a.md");
		await engine.seedEmptyFolders();
		expect(trashed).toEqual([]);
		expect(sent).toEqual([]);
	});

	test("C: nor the folder around a tool folder", async () => {
		add("app/node_modules/");
		await internals().removeEmptyFolders("app/node_modules/a.md");
		await engine.seedEmptyFolders();
		expect(sent).toEqual([]);
	});

	test("D: its parent goes once the kept folder is gone", async () => {
		await dropIdeas();
		remove("Old/Ideas");
		await engine.seedEmptyFolders();
		expect(sent).toEqual(["Old"]);
	});
});

test("an empty folder refused at the limit goes after an upgrade", async () => {
	const plan = (tier: string, t: number) =>
		({
			tier,
			attachmentsTextOnly: false,
			maxFileBytes: 1,
			attachmentBytesCap: null,
			updatedAt: t,
		}) as any;
	engine.setCrdtPorts({ capGate: new NotesCapGate(() => 0) });
	engine.applyPlanState(plan("free", 0));
	(engine as any).api.createFolder = async (f: string) => {
		sent.push(f);
		throw { status: 422, json: { error: "x", code: "folder_limit" } };
	};
	await create("Ideas");
	engine.applyPlanState(plan("pro", 1));
	await engine.waitForCapResync();
	await engine.seedEmptyFolders();
	expect(sent).toEqual(["Ideas", "Ideas"]);
});

test("a vault change found by the backstop drops the folder hold", async () => {
	const gate = new NotesCapGate(() => 0);
	engine.setCrdtPorts({ capGate: gate });
	engine.setSyncStateVaultId("old");
	(engine as any).settings.vaultId = "new";
	gate.trip("folders_cap_reached");
	await (engine as any).invalidateIfVaultChanged();
	expect(gate.holdsFolder("X")).toBe(false);
});

test("a batch rejected at the limit asks why once, and waits for a freed folder", async () => {
	const gate = new NotesCapGate(() => 0);
	engine.setCrdtPorts({ capGate: gate });
	const batches: string[][] = [];
	(engine as any).api.createFolders = async (folders: string[]) => {
		batches.push(folders);
		return { folders: [], rejected: folders.slice(1) };
	};
	(engine as any).api.createFolder = async (f: string) => {
		sent.push(f);
		throw { status: 422, json: { error: "x", code: "folder_limit" } };
	};
	const make = () =>
		(engine as any).sendFolderCreates(
			(engine as any).explicitFolders,
			["A", "B", "C"],
			new Map(["A", "B", "C"].map((f) => [f, f])),
			false,
		);
	expect((await make()).landed).toEqual(["A"]);
	expect(sent).toEqual(["C"]);
	expect((engine as any).refusedFolderCreates.size).toBe(0);
	expect(["A", "B"].map((f) => gate.holdsEmptyFolder(f))).toEqual([false, true]);
	gate.folderFreed();
	expect(gate.holdsEmptyFolder("B")).toBe(false);
});
