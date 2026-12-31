/**
 * Regression: live CRDT pull strands inbound content with "no known path"
 * because the plugin never learns the server's note_id -> path mapping for
 * notes it already holds locally.
 *
 * The `/sync/manifest` response ALREADY carries `{ id, path }` for every note
 * (backend render_manifest), but the plugin discarded `id` and only rebuilt
 * `noteIdMap` during a no-cursor bootstrap. After the id-keying cutover a
 * device with an existing cursor never re-runs bootstrap, so its map stays
 * stale, `pathForId` returns null, and `onFlushToDisk` drops every inbound
 * CRDT update ("no known path ... awaiting a sync pull"). Only a manual full
 * sync repopulated the map.
 *
 * Fix under test: `SyncEngine.reconcileNoteIdMapFromManifest()` populates the
 * map authoritatively from the manifest so inbound CRDT always resolves a path.
 */
import { describe, expect, mock, test } from "bun:test";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { fnv1a, SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const mockApp = {
	vault: {
		getFiles: () => [],
		getAbstractFileByPath: () => null,
	},
} as any;

function makeEngine(notes: Array<{ id: string; path: string; content_hash: string }>) {
	const getManifest = mock(async () => ({
		notes,
		attachments: [],
		total_notes: notes.length,
		total_attachments: 0,
		change_seq: 1,
	}));
	const saveData = mock(async () => {});
	const engine = new SyncEngine(
		mockApp,
		{ getManifest } as any,
		{ ...DEFAULT_SETTINGS },
		saveData,
	);
	engine.setReady();
	const map = new NoteIdMap();
	engine.setNoteIdMap(map);
	return { engine, map, getManifest, saveData };
}

describe("SyncEngine.reconcileNoteIdMapFromManifest", () => {
	test("populates id->path from the manifest so inbound CRDT resolves a path", async () => {
		const { engine, map } = makeEngine([
			{ id: "srv-1", path: "A.md", content_hash: "h1" },
			{ id: "srv-2", path: "B/C.md", content_hash: "h2" },
		]);

		// Before: empty map — this is the "no known path" strand condition.
		expect(map.pathForId("srv-1")).toBeNull();

		await engine.reconcileNoteIdMapFromManifest();

		// After: the map resolves the server ids to their paths.
		expect(map.pathForId("srv-1")).toBe("A.md");
		expect(map.pathForId("srv-2")).toBe("B/C.md");
	});

	test("overwrites a stale/wrong id for a path (manifest is authoritative)", async () => {
		const { engine, map } = makeEngine([{ id: "srv-real", path: "A.md", content_hash: "h" }]);
		// Simulate a locally-minted (wrong) id from getOrMint before the server id was learned.
		map.set("A.md", "local-mint-wrong");
		expect(map.pathForId("local-mint-wrong")).toBe("A.md");

		await engine.reconcileNoteIdMapFromManifest();

		expect(map.pathForId("srv-real")).toBe("A.md");
		// The stale reverse entry is gone — pathForId(wrong) no longer resolves.
		expect(map.pathForId("local-mint-wrong")).toBeNull();
	});

	test("does NOT clobber a known id with a stale manifest path (in-flight rename)", async () => {
		// Manifest snapshot is stale: it still lists the note at its OLD path while
		// the device has already renamed it locally (a reconnect landing mid-rename).
		const { engine, map } = makeEngine([{ id: "X", path: "Old.md", content_hash: "h" }]);
		// Local already renamed Old.md -> New.md for the same id (handleRename).
		map.set("New.md", "X");
		expect(map.pathForId("X")).toBe("New.md");

		await engine.reconcileNoteIdMapFromManifest();

		// The reconcile must NOT resurrect the old path from the stale manifest —
		// doing so clobbers the reverse index and re-creates Old.md on disk/server
		// (the test_10 rename-propagation regression).
		expect(map.pathForId("X")).toBe("New.md");
		expect(map.get("Old.md")).toBeNull();
	});

	test("corrects a cross-wired id: id mapped to a path the manifest assigns to a DIFFERENT id", async () => {
		// The data-loss incident (2026-07-07): a stale map + getOrMint left an id
		// X pointing at path B.md, while the manifest authoritatively assigns
		// X -> A.md and B.md -> Y. The old fill-unknown guard skipped X (pathForId
		// was non-null) so the cross-wire persisted, and onFlushToDisk(X) wrote
		// A.md's CRDT content onto B.md — overwriting an unrelated note.
		const { engine, map } = makeEngine([
			{ id: "X", path: "A.md", content_hash: "h1" },
			{ id: "Y", path: "B.md", content_hash: "h2" },
		]);
		// Corrupted local state: X cross-wired onto B.md (B.md's real id is Y).
		map.set("B.md", "X");
		expect(map.pathForId("X")).toBe("B.md");

		await engine.reconcileNoteIdMapFromManifest();

		// The manifest is authoritative: X belongs to A.md, Y to B.md.
		expect(map.pathForId("X")).toBe("A.md");
		expect(map.pathForId("Y")).toBe("B.md");
		expect(map.get("A.md")).toBe("X");
		expect(map.get("B.md")).toBe("Y");
	});

	test("persists the map so it survives a reload", async () => {
		const { engine, saveData } = makeEngine([{ id: "srv-1", path: "A.md", content_hash: "h" }]);

		await engine.reconcileNoteIdMapFromManifest();

		expect(saveData).toHaveBeenCalled();
		const savedWithIds = saveData.mock.calls.some(
			(c: unknown[]) => c[0] && typeof c[0] === "object" && "noteIds" in (c[0] as object),
		);
		expect(savedWithIds).toBe(true);
	});
});

// Prod 2026-11-29: a device switched vault A -> B. The manifest reconcile that
// runs on every crdt: join read vault A's manifest and `set` all 1,338 of A's
// ids into vault B's freshly reset map, which publishes them to B's index
// room. A manifest read for one vault must never be applied to another.
describe("a manifest never crosses a vault switch", () => {
	test("a switch while the manifest is in flight applies nothing", async () => {
		const settings = { ...DEFAULT_SETTINGS, vaultId: "vault-A" };
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const getManifest = mock(async () => {
			await gate;
			return {
				notes: [{ id: "a-1", path: "a.md", content_hash: "h" }],
				attachments: [],
				total_notes: 1,
				total_attachments: 0,
				change_seq: 1,
			};
		});
		const saveData = mock(async () => {});
		const engine = new SyncEngine(mockApp, { getManifest } as any, settings, saveData);
		engine.setReady();
		const map = new NoteIdMap();
		engine.setNoteIdMap(map);

		const run = engine.reconcileNoteIdMapFromManifest();
		// The switch lands mid-fetch: settings move to B, the map is reset.
		engine.updateSettings({ ...settings, vaultId: "vault-B" });
		const fresh = new NoteIdMap();
		engine.setNoteIdMap(fresh);
		release();

		expect(await run).toBe(0);
		expect(fresh.pathForId("a-1")).toBeNull();
		expect(map.pathForId("a-1")).toBeNull();
		expect(saveData).not.toHaveBeenCalled();
	});

	// The real switch clears the SAME map in place (`resetForVaultChange`), and
	// it can land during the folder pass, after the manifest has arrived.
	test("a switch during the folder pass, map cleared in place, applies nothing", async () => {
		const settings = { ...DEFAULT_SETTINGS, vaultId: "vault-A" };
		const getManifest = mock(async (_since?: number, _vault?: string) => ({
			notes: [{ id: "a-1", path: "a.md", content_hash: "h" }],
			attachments: [],
			total_notes: 1,
			total_attachments: 0,
			change_seq: 1,
		}));
		const saveData = mock(async () => {});
		const engine = new SyncEngine(mockApp, { getManifest } as any, settings, saveData);
		engine.setReady();
		const map = new NoteIdMap();
		engine.setNoteIdMap(map);
		(engine as any).syncManifestFolders = async () => {
			engine.updateSettings({ ...settings, vaultId: "vault-B" });
			await engine.resetForVaultChange();
		};

		expect(await engine.reconcileNoteIdMapFromManifest()).toBe(0);
		expect(map.pathForId("a-1")).toBeNull();
		expect(saveData).not.toHaveBeenCalledWith({ noteIds: expect.anything() });
	});

	test("the manifest is read for the engine's own vault, never the api's default", async () => {
		const settings = { ...DEFAULT_SETTINGS, vaultId: "vault-B" };
		const getManifest = mock(async (_since?: number, _vault?: string) => ({
			notes: [],
			attachments: [],
			total_notes: 0,
			total_attachments: 0,
			change_seq: 1,
		}));
		const engine = new SyncEngine(
			mockApp,
			{ getManifest } as any,
			settings,
			mock(async () => {}),
		);
		engine.setReady();
		engine.setNoteIdMap(new NoteIdMap());

		await engine.reconcileNoteIdMapFromManifest();

		expect(getManifest).toHaveBeenCalledWith(undefined, "vault-B");
	});
});

describe("the orphan sweep stops at a vault switch", () => {
	test("a switch during one trash leaves the next vault's files alone", async () => {
		const app = {
			vault: {
				getFiles: () => [],
				getAbstractFileByPath: () => null,
				getFileByPath: (p: string) => ({ path: p }),
				cachedRead: async () => "",
				read: async () => "",
			},
		} as any;
		const engine = new SyncEngine(
			app,
			{} as any,
			{ ...DEFAULT_SETTINGS, vaultId: "vault-A" },
			mock(async () => {}),
		);
		engine.setReady();
		engine.setNoteIdMap(new NoteIdMap());
		const e = engine as any;
		e.pendingOrphanSweep.add("one.md");
		e.pendingOrphanSweep.add("two.md");
		const trashed: string[] = [];
		e.trashRemotelyDeleted = async (f: { path: string }) => {
			trashed.push(f.path);
			await engine.resetForVaultChange();
		};

		await e.sweepPendingOrphans();

		expect(trashed).toEqual(["one.md"]);
	});
});

describe("the orphan sweep keeps unsynced text (#838)", () => {
	const SYNCED = "synced text\n";
	const EDITED = "synced text\nedit the server never got\n";

	/** One queued orphan `old.md`; its last synced text was SYNCED. */
	function setup(
		disk: string,
		opts: {
			failCopy?: boolean;
			onRead?: () => void;
			onCreate?: (files: Map<string, string>) => void;
			cached?: string;
		} = {},
	) {
		const files = new Map([["old.md", disk]]);
		const app = {
			vault: {
				configDir: ".obsidian",
				getFiles: () => [],
				getAbstractFileByPath: () => null,
				getFileByPath: (p: string) => (files.has(p) ? { path: p } : null),
				cachedRead: async (f: { path: string }) => {
					opts.onRead?.();
					return opts.cached ?? files.get(f.path)!;
				},
				read: async (f: { path: string }) => files.get(f.path)!,
				modify: async (f: { path: string }, text: string) => {
					files.set(f.path, text);
				},
				create: async (p: string, text: string) => {
					if (opts.failCopy) throw new Error("ENOSPC: no space left on device");
					files.set(p, text);
					opts.onCreate?.(files);
					return { path: p };
				},
			},
			fileManager: {
				trashFile: async (f: { path: string }) => {
					files.delete(f.path);
				},
			},
		} as any;
		const engine = new SyncEngine(
			app,
			{} as any,
			{ ...DEFAULT_SETTINGS, vaultId: "vault-A" },
			mock(async () => {}),
		);
		engine.setReady();
		engine.setNoteIdMap(new NoteIdMap());
		engine.importSyncState({ "old.md": { hash: fnv1a(SYNCED) } });
		const e = engine as any;
		e.pendingOrphanSweep.add("old.md");
		return { engine, e, files };
	}

	test("a file with an unsynced edit goes to a conflict copy before the trash", async () => {
		const { e, files } = setup(EDITED);
		await e.sweepPendingOrphans();
		expect(files.has("old.md")).toBe(false);
		expect([...files.values()]).toEqual([EDITED]);
	});

	test("a file with the synced text is trashed, with no copy", async () => {
		const { e, files } = setup(SYNCED);
		await e.sweepPendingOrphans();
		expect(files.size).toBe(0);
	});

	test("the file stays when its copy cannot be written", async () => {
		const { e, files } = setup(EDITED, { failCopy: true });
		await e.sweepPendingOrphans();
		expect(files.get("old.md")).toBe(EDITED);
	});

	test("an edit saved while the copy is written is kept too", async () => {
		const LATER = `${EDITED}typed during the copy\n`;
		let saved = false;
		const { e, files } = setup(EDITED, {
			onCreate: (all) => {
				if (saved) return;
				saved = true;
				all.set("old.md", LATER);
			},
		});
		await e.sweepPendingOrphans();
		expect(files.has("old.md")).toBe(false);
		expect([...files.values()]).toContain(LATER);
	});

	test("text a stale cached read misses is kept", async () => {
		const { e, files } = setup(EDITED, { cached: "" });
		await e.sweepPendingOrphans();
		expect([...files.values()]).toEqual([EDITED]);
	});

	test("a CRDT-written note leaves no copy, its baseline is the text on disk", async () => {
		const { engine, e, files } = setup(SYNCED);
		const text = "---\ntags: [a,   b]\n---\nbody\n";
		await engine.flushFromCrdt("note.md", text);
		e.pendingOrphanSweep.add("note.md");
		await e.sweepPendingOrphans();
		expect(files.size).toBe(0);
	});

	test("a vault switch while the file is read touches nothing", async () => {
		let engine: SyncEngine | null = null;
		const s = setup(SYNCED, { onRead: () => void engine?.resetForVaultChange() });
		engine = s.engine;
		await s.e.sweepPendingOrphans();
		// No conflict copy either: the new vault would upload it.
		expect([...s.files.keys()]).toEqual(["old.md"]);
	});
});
