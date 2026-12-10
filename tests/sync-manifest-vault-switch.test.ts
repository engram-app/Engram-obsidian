/**
 * A manifest read for one vault must never be applied to another (the class
 * `reconcileNoteIdMapFromManifest` guards). The catch-up and unknown-folder
 * paths read the manifest too: a vault switch while that read is in flight
 * used to learn the OLD vault's folder rows into the new vault's folder index
 * and record the old vault's change_seq as the new vault's watermark.
 */
import { describe, expect, mock, test } from "bun:test";
import * as Y from "yjs";
import { FILEMETA_MAP } from "../src/crdt/index-room";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncStore } from "../src/crdt/sync-store";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const app = {
	vault: {
		configDir: ".obsidian",
		getFiles: () => [],
		getAbstractFileByPath: () => null,
		getFileByPath: () => null,
	},
} as any;

const OLD_VAULT_MANIFEST = {
	notes: [{ id: "a-1", path: "a.md", content_hash: "h" }],
	attachments: [],
	folders: [{ id: "fold-a", name: "A-only", parent_id: null }],
	total_notes: 1,
	total_attachments: 0,
	change_seq: 4242,
};

function gatedEngine() {
	let release!: () => void;
	const gate = new Promise<void>((r) => {
		release = r;
	});
	const getManifest = mock(async () => {
		await gate;
		return OLD_VAULT_MANIFEST;
	});
	const engine = new SyncEngine(
		app,
		{ getManifest } as any,
		{ ...DEFAULT_SETTINGS, vaultId: "vault-A" },
		mock(async () => {}),
	);
	engine.setReady();
	engine.setNoteIdMap(new NoteIdMap());
	const e = engine as any;
	const learned: unknown[] = [];
	e.learnFolders = (rows: unknown) => learned.push(rows);
	e.catchupViaSeqReplay = async () => ({ files: 0, failed: 0, deletes: 0 });
	e.healDivergedLiveBoundNotes = async () => 0;
	e.syncExplicitFolders = async () => {};
	e.seedEmptyFolders = async () => {};
	return { engine, e, release, learned };
}

describe("a manifest read never lands in the next vault", () => {
	test("catch-up across a switch learns no folders and records no watermark", async () => {
		const { engine, e, release, learned } = gatedEngine();
		const run = engine.catchUp();
		engine.updateSettings({ ...DEFAULT_SETTINGS, vaultId: "vault-B" });
		await engine.resetForVaultChange();
		release();
		await run;

		expect(learned).toEqual([]);
		expect(e.manifestSeq).toBe(0);
	});

	test("an unknown-folder lookup across a switch learns nothing", async () => {
		const { engine, e, release, learned } = gatedEngine();
		const run = e.followUnknownFolder({ id: "fold-a", name: "A-only", parent_id: null });
		engine.updateSettings({ ...DEFAULT_SETTINGS, vaultId: "vault-B" });
		await engine.resetForVaultChange();
		release();
		await run;

		expect(learned).toEqual([]);
	});

	test("an owners lookup across a switch caches nothing and answers unknown", async () => {
		const { engine, e, release } = gatedEngine();
		// "a.md" is owned by a-1 in vault A only: a cached A snapshot would
		// answer vault B's destructive-op guard for the whole owners TTL.
		const run = e.manifestOwnerOf("a.md");
		engine.updateSettings({ ...DEFAULT_SETTINGS, vaultId: "vault-B" });
		await engine.resetForVaultChange();
		release();

		expect(await run).toBeUndefined();
		expect(e.manifestOwners.owners).toBeNull();
	});
});

describe("a rename guard read across a switch never acts on the next vault", () => {
	test("the refused move queues no orphan sweep and binds no id in the new vault", async () => {
		const { engine, e, release } = gatedEngine();
		e.noteIdMap.set("a.md", "a-1");
		const run = e.moveIfIdRelocated("a-1", "b.md");
		engine.updateSettings({ ...DEFAULT_SETTINGS, vaultId: "vault-B" });
		await engine.resetForVaultChange();
		const mapAfterSwitch = e.noteIdMap;
		release();
		await run;

		// The local folder is the same across the switch: a queued "a.md" would
		// be trashed by vault B's next reconcile if B's manifest lacks it.
		expect([...e.pendingOrphanSweep]).toEqual([]);
		expect(mapAfterSwitch?.pathForId("a-1") ?? null).toBeNull();
	});
});

/** Switches the engine from vault-A to vault-B the way main.ts does,
 *  including the fresh index room its `onReset` hook binds. */
async function switchToB(engine: SyncEngine): Promise<void> {
	engine.updateSettings({ ...DEFAULT_SETTINGS, vaultId: "vault-B" });
	await engine.resetForVaultChange();
	(engine as any).noteIdMap?.rebind(new SyncStore(new Y.Doc().getMap(FILEMETA_MAP)));
}

describe("a server row read for one vault never binds into the next", () => {
	test("an op whose relocation read straddles a switch binds no id and applies nothing", async () => {
		const { engine, e, release } = gatedEngine();
		e.noteIdMap.set("a.md", "a-1");
		const applyChange = mock(async () => true);
		e.applyChange = applyChange;
		const run = e.applyOp({ kind: "upsert", id: "a-1", path: "b.md", content: "x" });
		await switchToB(engine);
		const mapAfterSwitch = e.noteIdMap;
		release();
		await run;

		expect(mapAfterSwitch.get("b.md")).toBeNull();
		expect(applyChange).not.toHaveBeenCalled();
	});

	test("a stream upsert whose relocation read straddles a switch binds no id and stamps no row", async () => {
		const { engine, e, release } = gatedEngine();
		e.noteIdMap.set("a.md", "a-1");
		e.crdt = { isSynced: () => true };
		e.materializeRelocated = async () => {};
		const run = engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "a-1",
			path: "b.md",
			content: "x",
			content_hash: "h-a",
			timestamp: 0,
		} as any);
		// Let the event leave the serial lane and park on the relocation read.
		await new Promise((r) => setTimeout(r, 0));
		expect(e.manifestOwners.fetchedAt).toBeGreaterThan(0);
		await switchToB(engine);
		const mapAfterSwitch = e.noteIdMap;
		release();
		await run;

		expect(mapAfterSwitch.get("b.md")).toBeNull();
		// A stamped row is what vault B's reconcile later trashes as "server-deleted".
		expect(e.syncState.has("b.md")).toBe(false);
	});

	test("an op-log page read for one vault applies no row and records no cursor in the next", async () => {
		const { engine, e } = gatedEngine();
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		e.crdt = {};
		e.crdtCatchupSince = async () => {
			await gate;
			return {
				changes: [
					{
						type: "note",
						id: "a-2",
						path: "c.md",
						seq: 900,
						content: "x",
						deleted: false,
					},
				],
				has_more: false,
			};
		};
		const applySyncChange = mock(async () => true);
		e.applySyncChange = applySyncChange;
		const run = e.runSeqReplayOnce(false, new Set(), new Set(), new Set(), new Set());
		await switchToB(engine);
		release();
		const res = await run;

		expect(applySyncChange).not.toHaveBeenCalled();
		// Vault A's seq 900 as vault B's cursor would skip B's first 900 ops.
		expect(engine.getCatchupSeq()).toBe(0);
		// Partial sets: no delete decision may be built on them.
		expect(res.complete).toBe(false);
	});
});

describe("a server read for one vault never trashes in the next", () => {
	test("an attachment download that straddles a switch writes and stamps nothing", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const getAttachment = mock(async () => {
			await gate;
			return { content_base64: "eA==", content_hash: "h-a" };
		});
		const createBinary = mock(async () => {});
		const engine = new SyncEngine(
			{
				vault: {
					configDir: ".obsidian",
					getFileByPath: () => null,
					getAbstractFileByPath: () => null,
				},
			} as any,
			{ getAttachment } as any,
			{ ...DEFAULT_SETTINGS, vaultId: "vault-A" },
			mock(async () => {}),
		);
		engine.setReady();
		engine.setNoteIdMap(new NoteIdMap());
		const e = engine as any;
		e.createBinaryFileWithFolders = createBinary;
		const run = e.applyAttachmentChange({
			path: "img.png",
			mime_type: "",
			size_bytes: 0,
			mtime: 0,
			updated_at: "",
			deleted: false,
		});
		await switchToB(engine);
		release();
		await run;

		expect(createBinary).not.toHaveBeenCalled();
		expect(e.syncState.has("img.png")).toBe(false);
	});

	test("an explicit-folder list read for one vault is not adopted by the next", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const listExplicitFolders = mock(async () => {
			await gate;
			return ["A-only"];
		});
		const engine = new SyncEngine(
			{
				vault: {
					configDir: ".obsidian",
					getAbstractFileByPath: () => null,
					getFileByPath: () => null,
				},
				fileManager: { trashFile: mock(async () => {}) },
			} as any,
			{ listExplicitFolders } as any,
			{ ...DEFAULT_SETTINGS, vaultId: "vault-A" },
			mock(async () => {}),
		);
		engine.setReady();
		engine.setNoteIdMap(new NoteIdMap());
		const e = engine as any;
		let tracked: string[] = [];
		e.explicitFolders = {
			all: () => tracked,
			replaceAll: async (names: string[]) => {
				tracked = [...names];
			},
		};
		e.ensureFolder = mock(async () => {});
		const run = e.syncExplicitFolders();
		await switchToB(engine);
		release();
		await run;

		// Tracked as B's, "A-only" is trashed locally by B's next pass (absent there).
		expect(tracked).toEqual([]);
		expect(e.ensureFolder).not.toHaveBeenCalled();
	});
});
