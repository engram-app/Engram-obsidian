/**
 * A file opened from OUTSIDE the vault is never synced, minted, moved or
 * trashed.
 *
 * Newer Obsidian opens an outside .md in place with a URL for TFile.path
 * (`file:///Users/a/n.md`, `file:/Users/a/n.md` after normalizePath). The
 * plugin minted an id for it and uploaded it; the backend sanitized `:` to
 * `/` and the note synced back as `file/Users/a/n.md`. Applying that note
 * then found the poisoned `file:/...` key as the note's prior path and
 * vault.rename'd the user's real outside file into the vault.
 */
import { describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { BaseStore } from "../src/base-store";
import { ownedMarkdownPath } from "../src/crdt/live/live-binding-decisions";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const OUTSIDE = "file:/Users/a/n.md";
const ECHO = "file/Users/a/n.md";

function engineWith(files: Record<string, string>) {
	const app = {
		vault: {
			configDir: ".obsidian",
			read: mock(async (f: { path: string }) => files[f.path]),
			cachedRead: mock(async (f: { path: string }) => files[f.path]),
			getFileByPath: mock((p: string) => (p in files ? new TFile(p) : null)),
			getAbstractFileByPath: mock((p: string) => (p in files ? new TFile(p) : null)),
			getMarkdownFiles: mock().mockReturnValue([]),
			getFiles: mock().mockReturnValue([]),
			rename: mock(async (f: { path: string }, to: string) => {
				files[to] = files[f.path];
				delete files[f.path];
			}),
			create: mock(async (p: string, text: string) => {
				files[p] = text;
				return new TFile(p);
			}),
			createFolder: mock(async () => {}),
			modify: mock(async () => {}),
			process: mock(async () => {}),
			adapter: { trashLocal: mock(async () => {}) },
			getName: mock().mockReturnValue("Test Vault"),
		},
		fileManager: { trashFile: mock(async () => {}) },
		workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
	} as any;
	const engine = new SyncEngine(
		app,
		{} as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	) as any;
	engine.setReady();
	return { engine, app };
}

describe("a file opened from outside the vault", () => {
	test("mints no id", () => {
		const map = new NoteIdMap();
		expect(() => map.getOrMint("file:///Users/a/n.md")).toThrow();
		expect(() => map.getOrMint(OUTSIDE)).toThrow();
		expect(map.get(OUTSIDE)).toBeNull();
	});

	test("the editor binding does not bind it", () => {
		const view = {};
		expect(
			ownedMarkdownPath(view, { file: { path: OUTSIDE }, editor: { cm: view } }),
		).toBeNull();
		expect(ownedMarkdownPath(view, { file: { path: "a.md" }, editor: { cm: view } })).toBe(
			"a.md",
		);
	});

	test("an edit to it queues no upload", async () => {
		const { engine } = engineWith({ [OUTSIDE]: "mine" });
		const push = mock(async () => true);
		engine.pushFile = push;
		const file = new TFile(OUTSIDE);

		expect(engine.isSyncable(file)).toBe(false);
		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 30));

		expect(push).not.toHaveBeenCalled();
		expect(engine.queue.all()).toEqual([]);
	});

	test("applying the server's sanitized echo never moves or trashes it", async () => {
		const files: Record<string, string> = { [OUTSIDE]: "mine" };
		const { engine, app } = engineWith(files);
		// The poisoned state an affected install already has on disk: the
		// outside path is a prior path of the note now named `file/...`.
		const map = new NoteIdMap();
		map.seed({ [OUTSIDE]: "id-1" });
		map.set(ECHO, "id-1");
		engine.setNoteIdMap(map);
		engine.syncState.set(OUTSIDE, { hash: 1 });

		await engine.createFileWithFolders(ECHO, "server body");

		expect(app.vault.rename).not.toHaveBeenCalled();
		expect(app.fileManager.trashFile).not.toHaveBeenCalled();
		expect(files[OUTSIDE]).toBe("mine");
		expect(files[ECHO]).toBe("server body");
	});

	test("the identity mover refuses an outside source", async () => {
		const { engine, app } = engineWith({ [OUTSIDE]: "mine" });

		await engine.renameFollowingIdentity(OUTSIDE, ECHO);

		expect(app.vault.rename).not.toHaveBeenCalled();
	});

	test("a stuck move from an outside path is dropped, not trashed", async () => {
		const { engine, app } = engineWith({ [OUTSIDE]: "mine", [ECHO]: "other" });
		const map = new NoteIdMap();
		map.set(ECHO, "id-1");
		engine.setNoteIdMap(map);

		const done = await engine.resolveStuckMove(OUTSIDE, {
			id: "id-1",
			tries: 0,
			since: Date.now(),
		});

		expect(done).toBe(true);
		expect(app.vault.rename).not.toHaveBeenCalled();
		expect(app.fileManager.trashFile).not.toHaveBeenCalled();
		expect(app.vault.adapter.trashLocal).not.toHaveBeenCalled();
	});

	test("the trash sink refuses an outside file", async () => {
		const { engine, app } = engineWith({ [OUTSIDE]: "mine" });

		await expect(engine.trashInVault(new TFile(OUTSIDE))).rejects.toThrow();
		expect(app.fileManager.trashFile).not.toHaveBeenCalled();
	});
});

describe("load cleanup drops non-vault keys and keeps vault files", () => {
	test("sync state", () => {
		const { engine } = engineWith({});
		engine.importSyncState({ [OUTSIDE]: { hash: 1 }, [ECHO]: { hash: 2 } });
		expect(Object.keys(engine.exportSyncState())).toEqual([ECHO]);
	});

	test("note-id cache", () => {
		const map = new NoteIdMap();
		map.seed({ [OUTSIDE]: "id-1", [ECHO]: "id-2" });
		expect(map.get(OUTSIDE)).toBeNull();
		expect(map.get(ECHO)).toBe("id-2");
		expect(map.priorPathsForId("id-1")).toEqual([]);
	});

	test("offline queue", () => {
		const { engine } = engineWith({});
		engine.loadQueue([
			{ path: OUTSIDE, action: "upsert", timestamp: 1 },
			{ path: ECHO, action: "upsert", timestamp: 1 },
		]);
		expect(engine.queue.all().map((e: { path: string }) => e.path)).toEqual([ECHO]);
	});

	test("merge-base store", async () => {
		const entry = { content: "x", version: 1, ts: 1 };
		const store = new BaseStore(
			{
				read: async () => JSON.stringify({ [OUTSIDE]: entry, [ECHO]: entry }),
				write: async () => {},
			} as any,
			"bases.json",
		);
		await store.load();
		expect(store.get(OUTSIDE)).toBeUndefined();
		expect(store.get(ECHO)).toEqual(entry);
	});
});
