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
});
