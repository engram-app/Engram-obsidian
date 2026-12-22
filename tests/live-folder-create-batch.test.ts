/**
 * Engram#2161: copying a folder tree into the vault fires one `create` event
 * per folder, and each sent its own `POST /folders`. ~220 at once emptied a
 * web node's DB pool. Live creates now share one request in flight.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { TFolder } from "obsidian";
import type { EngramApi } from "../src/api";
import { ExplicitFolders } from "../src/explicit-folders";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

/** Every create request in order: the folders it carried. */
let sent: string[][];
/** Holds each request open until released; null = answer at once. */
let release: (() => void)[] | null;
let fail: ((folders: string[]) => unknown) | null;
let engine: SyncEngine;
let explicit: ExplicitFolders;
let children: TFolder[];

async function post(folders: string[]): Promise<void> {
	sent.push(folders);
	if (release) await new Promise<void>((r) => release?.push(r));
	const e = fail?.(folders);
	if (e) throw e;
}

const flush = async () => {
	for (let i = 0; i < 50; i++) await Promise.resolve();
};
const create = (path: string) => engine.handleFolderCreate(new TFolder(path, []));

beforeEach(async () => {
	sent = [];
	release = null;
	fail = null;
	children = [];
	const api = {
		createFolder: mock(async (f: string) => {
			await post([f]);
			return { folder: { name: f, count: 0 } };
		}),
		createFolders: mock(async (fs: string[]) => {
			await post([...fs]);
			return { folders: [], rejected: [] };
		}),
		deleteFolder: mock(async () => undefined),
		listExplicitFolders: mock(async () => explicit.all()),
		getRateLimit: mock(async () => 0),
		getManifest: mock(async () => null),
	} as unknown as EngramApi;
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: mock(() => null),
			getAllLoadedFiles: mock(() => children),
			createFolder: mock(async () => undefined),
		},
		fileManager: { trashFile: mock(async () => undefined) },
	} as any;
	engine = new SyncEngine(
		app,
		api,
		{ ...DEFAULT_SETTINGS, debounceMs: 10 },
		mock(async () => undefined),
	);
	engine.setReady();
	const disk = new Map<string, string>();
	explicit = new ExplicitFolders(
		{
			read: async (p: string) => {
				const v = disk.get(p);
				if (v === undefined) throw new Error("ENOENT");
				return v;
			},
			write: async (p: string, d: string) => void disk.set(p, d),
		},
		"f.json",
	);
	await explicit.load();
	engine.explicitFolders = explicit;
});
afterEach(() => engine.destroy());

describe("live folder creates (Engram#2161)", () => {
	test("220 creates at once are 2 requests and all land", async () => {
		const paths = Array.from({ length: 220 }, (_, i) => `T/${i}`);
		await Promise.all(paths.map(create));

		expect(sent.length).toBe(2);
		expect(sent.flat().sort()).toEqual([...paths].sort());
		expect(explicit.all().sort()).toEqual([...paths].sort());
	});

	test("a lone create goes out at once, singly", async () => {
		release = [];
		void create("A");
		await flush();
		expect(sent).toEqual([["A"]]);
	});

	test("never more than one request in flight, and at most 500 folders each", async () => {
		release = [];
		const all = Promise.all(Array.from({ length: 700 }, (_, i) => create(`T/${i}`)));
		const sizes: number[] = [];
		for (let i = 0; i < 3; i++) {
			await flush();
			expect(sent.length).toBe(i + 1);
			sizes.push(sent[i]?.length ?? 0);
			release[i]?.();
		}
		await all;
		expect(sizes).toEqual([1, 500, 199]);
	});

	test("a waiting create follows a rename and is dropped by a delete", async () => {
		release = [];
		const all = [create("First"), create("Old"), create("Old/sub"), create("Gone")];
		await flush();
		await engine.handleRename(new TFolder("New", []), "Old");
		await engine.handleFolderDelete({ path: "Gone" });
		release[0]?.();
		await flush();
		release[1]?.();
		await Promise.all(all);
		expect(sent).toEqual([["First"], ["New", "New/sub"]]);
	});

	test("a waiting create follows a rename with folder ops on", async () => {
		(engine as any).folderOps.enabled = () => true;
		release = [];
		const all = [create("First"), create("Old"), create("Old/sub")];
		await flush();
		await engine.handleRename(new TFolder("New", []), "Old");
		release[0]?.();
		await flush();
		release[1]?.();
		await Promise.all(all);
		expect(sent).toEqual([["First"], ["New", "New/sub"]]);
	});

	test("the seed pass leaves waiting creates alone", async () => {
		release = [];
		const all = [create("First"), create("B")];
		await flush();
		children = [new TFolder("B", [])];
		await engine.seedEmptyFolders();
		expect(sent).toEqual([["First"]]);
		release[0]?.();
		await flush();
		release[1]?.();
		await Promise.all(all);
	});

	test("a 429 stops the queue; the next poll resends the rest as one batch", async () => {
		fail = () => ({ status: 429 });
		await Promise.all(Array.from({ length: 700 }, (_, i) => create(`T/${i}`)));
		expect(sent.length).toBe(1);

		const app = (engine as any).app;
		app.vault.getAbstractFileByPath = (p: string) => new TFolder(p, []);
		fail = null;
		sent = [];
		await engine.resyncFolders();
		expect(sent.map((s) => s.length)).toEqual([500, 200]);
	});

	test("a vault switch drops waiting creates", async () => {
		release = [];
		const all = [create("First"), create("B")];
		await flush();
		(engine as any).sweep("vault");
		release[0]?.();
		await Promise.all(all);
		expect(sent).toEqual([["First"]]);
	});

	test("folders journaled behind the sync gate replay as one batch", async () => {
		const journal = (engine as any).gateJournal;
		for (const path of ["A", "B", "C"]) journal.add({ op: "folder-create", path });
		journal.add({ op: "folder-delete", path: "A" });
		journal.add({ op: "folder-create", path: "D" });
		await (engine as any).drainGateJournal();
		expect(sent).toEqual([["A", "B", "C"], ["D"]]);
	});

	/** A server that stores what it is sent and lists what it stores. */
	const realServer = () => {
		const stored = new Set<string>();
		const { api } = engine as any;
		const { createFolder, createFolders } = api;
		api.createFolder = async (f: string) => {
			const resp = await createFolder(f);
			stored.add(f);
			return resp;
		};
		api.createFolders = async (fs: string[]) => {
			const resp = await createFolders(fs);
			for (const f of fs) stored.add(f);
			return resp;
		};
		api.deleteFolder = mock(async (f: string) => void stored.delete(f));
		api.listExplicitFolders = mock(async () => [...stored]);
		return stored;
	};

	test("a gate that closes with creates waiting sends none; the next poll does", async () => {
		release = [];
		const all = [create("First"), create("B"), create("C")];
		await flush();
		engine.setSyncBlocked(true, "signed_out");
		release[0]?.();
		release = null;
		await Promise.all(all);
		expect(sent).toEqual([["First"]]);

		engine.setSyncBlocked(false);
		(engine as any).app.vault.getAbstractFileByPath = (p: string) => new TFolder(p, []);
		await engine.resyncFolders();
		expect(sent).toEqual([["First"], ["B", "C"]]);
	});

	test("a gate that closes during a replayed run stops it between requests", async () => {
		release = [];
		const paths = Array.from({ length: 700 }, (_, i) => `T/${i}`);
		for (const path of paths) (engine as any).gateJournal.add({ op: "folder-create", path });
		const drained = (engine as any).drainGateJournal();
		await flush();
		engine.setSyncBlocked(true, "signed_out");
		release[0]?.();
		release = null;
		await drained;
		expect(sent.map((s) => s.length)).toEqual([500]);
		expect((engine as any).failedFolderCreates.size).toBe(200);
	});

	test("a folder deleted while its create is in flight is deleted on the server, not re-made", async () => {
		const stored = realServer();
		release = [];
		const all = [create("First"), create("Gone"), create("Keep")];
		await flush();
		release[0]?.();
		await flush();
		expect(sent[1]).toEqual(["Gone", "Keep"]);
		await engine.handleFolderDelete({ path: "Gone" });
		release[1]?.();
		await Promise.all(all);
		await engine.resyncFolders();
		const { api, app } = engine as any;
		expect([...stored]).toEqual(["First", "Keep"]);
		expect(api.deleteFolder.mock.calls).toEqual([["Gone"]]);
		expect(app.vault.createFolder.mock.calls.flat()).not.toContain("Gone");
		expect(explicit.has("Gone")).toBe(false);
	});

	test("a folder deleted and made again while its create is in flight stays", async () => {
		const stored = realServer();
		release = [];
		const all = [create("A")];
		await flush();
		await engine.handleFolderDelete({ path: "A" });
		all.push(create("A"));
		release[0]?.();
		release = null;
		await Promise.all(all);
		await engine.resyncFolders();
		expect([...stored]).toEqual(["A"]);
		expect(explicit.has("A")).toBe(true);
		expect((engine as any).api.deleteFolder).not.toHaveBeenCalled();
	});

	test("a folder renamed while its create is in flight ends at the new name only", async () => {
		const stored = realServer();
		release = [];
		const all = [create("Old")];
		await flush();
		await engine.handleRename(new TFolder("New", []), "Old");
		release[0]?.();
		release = null;
		await Promise.all(all);
		await flush();
		await engine.resyncFolders();
		expect(sent).toEqual([["Old"], ["New"]]);
		expect([...stored]).toEqual(["New"]);
		const { app } = engine as any;
		expect(app.vault.createFolder.mock.calls.flat()).not.toContain("Old");
		expect(explicit.has("Old")).toBe(false);
		expect(explicit.has("New")).toBe(true);
	});

	test("old backend: a delete or rename still reaches the creates sent one by one", async () => {
		(engine as any).folderBatchMissing = true;
		release = [];
		const all = ["First", "A", "Gone", "Old"].map(create);
		await flush();
		release[0]?.();
		await flush();
		expect(sent).toEqual([["First"], ["A"]]);
		await engine.handleFolderDelete({ path: "Gone" });
		await engine.handleRename(new TFolder("New", []), "Old");
		release[1]?.();
		release = null;
		await Promise.all(all);
		await flush();
		expect(sent).toEqual([["First"], ["A"], ["New"]]);
	});

	test("folder ops on: a failed create follows a rename", async () => {
		(engine as any).folderOps.enabled = () => true;
		fail = () => ({ status: 500 });
		await create("Old");
		await engine.handleRename(new TFolder("New", []), "Old");
		expect([...(engine as any).failedFolderCreates]).toEqual(["New"]);
	});
});
