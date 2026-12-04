/**
 * A manifest read for one vault must never be applied to another (the class
 * `reconcileNoteIdMapFromManifest` guards). The catch-up and unknown-folder
 * paths read the manifest too: a vault switch while that read is in flight
 * used to learn the OLD vault's folder rows into the new vault's folder index
 * and record the old vault's change_seq as the new vault's watermark.
 */
import { describe, expect, mock, test } from "bun:test";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const app = {
	vault: {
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
