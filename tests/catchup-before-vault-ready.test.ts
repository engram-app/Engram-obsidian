/**
 * #738: a device that was closed while its notes were deleted elsewhere must
 * apply those deletes when it starts again, and must never re-push them.
 *
 * On a restart the plugin opens the socket in `onload`, but Obsidian is still
 * indexing the vault until layout-ready (that is when `setReady()` runs). The
 * crdt: join can land in that window, and its seq replay used to run against
 * a vault that answered `null` for every path: each tombstone found "no local
 * file", the id map forgot the note, and the persisted cursor moved past the
 * delete. Once the vault finished indexing the files were back on disk with
 * no id and nothing left in the feed to delete them, and the self-heal sweep
 * pushed them as new notes (staging, 2 of 4 runs).
 */
import { describe, expect, mock, spyOn, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { NoteIdMap } from "../src/crdt/note-id-map";
import type { ProviderRegistry as CrdtManager } from "../src/crdt/provider-registry";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS, type SyncNoteChange } from "../src/types";

const PATH = "Notes/gone.md";
const ID = "id-gone";

function tombstone(seq: number): SyncNoteChange {
	return {
		type: "note",
		id: ID,
		seq,
		path: PATH,
		title: "gone",
		content: "",
		folder: "Notes",
		tags: [],
		mtime: seq,
		updated_at: "2026-12-04T23:05:48Z",
		deleted: true,
	};
}

/** An engine at the moment a restart's crdt: join lands: persisted cursor and
 *  id map loaded, socket live, but the vault index still empty. */
function restartingDevice() {
	const file = new TFile(PATH);
	(file as unknown as { stat: { mtime: number } }).stat = { mtime: 1 };
	const vault = { indexed: false };
	const app = {
		vault: {
			configDir: ".obsidian",
			cachedRead: mock().mockResolvedValue("body"),
			read: mock().mockResolvedValue("body"),
			getFiles: mock(() => (vault.indexed ? [file] : [])),
			getMarkdownFiles: mock(() => (vault.indexed ? [file] : [])),
			getFileByPath: mock((p: string) => (vault.indexed && p === PATH ? file : null)),
			getAbstractFileByPath: mock((p: string) => (vault.indexed && p === PATH ? file : null)),
			getFolderByPath: mock(() => null),
			getName: mock().mockReturnValue("Test Vault"),
		},
		fileManager: { trashFile: mock().mockResolvedValue(undefined) },
		workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
	};
	const api = {
		getManifest: mock().mockResolvedValue(null),
		pushNote: mock().mockResolvedValue({ note: {}, chunks_indexed: 1 }),
	} as unknown as EngramApi;
	const engine = new SyncEngine(
		app as never,
		api,
		{ ...DEFAULT_SETTINGS, vaultId: "v1", debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	engine.setCrdtManager({
		hasUndeliveredOps: () => false,
		removeDoc: async () => {},
		closeDoc: () => {},
	} as unknown as CrdtManager);
	const map = new NoteIdMap();
	map.set(PATH, ID);
	engine.setNoteIdMap(map);
	(engine as unknown as { syncStateVaultId: string }).syncStateVaultId = "v1";
	engine.setCatchupSeq(80);
	const fetched: number[] = [];
	engine.setCrdtCatchupSince(async (cursor: number) => {
		fetched.push(cursor);
		return {
			changes: cursor < 81 ? [tombstone(81)] : [],
			has_more: false,
			next_seq: null,
		};
	});
	return { engine, app, map, vault, file, fetched };
}

describe("#738 replay before the vault is indexed", () => {
	test("a replay before setReady consumes nothing; the delete lands after it", async () => {
		const d = restartingDevice();

		// The crdt: join lands while Obsidian is still indexing the vault.
		await d.engine.catchupViaSeqReplay();

		expect(d.engine.getCatchupSeq()).toBe(80);
		expect(d.map.get(PATH)).toBe(ID);

		// Layout-ready: the vault is indexed, then the engine is marked ready and
		// the startup catch-up runs.
		d.vault.indexed = true;
		d.engine.setReady();
		await d.engine.catchupViaSeqReplay();

		expect(d.app.fileManager.trashFile).toHaveBeenCalledWith(d.file);
		expect(d.engine.getCatchupSeq()).toBe(81);
	});

	test("the self-heal sweep does not push from a half-indexed vault", async () => {
		const d = restartingDevice();
		d.vault.indexed = true; // even a file Obsidian already listed
		const push = spyOn(d.engine, "pushModifiedFiles");

		const res = await d.engine.selfHealSweep();

		expect(res.ran).toBe(false);
		expect(push).not.toHaveBeenCalled();
	});
});

describe("#738 live delete before the vault is indexed", () => {
	test("a socket delete before setReady leaves the note for the startup replay", async () => {
		const d = restartingDevice();

		// Another device deletes the note while this one is still indexing: the
		// live broadcast reaches a vault that answers null for every path.
		await d.engine.handleStreamEvent({
			event_type: "delete",
			path: PATH,
			id: ID,
			seq: 81,
			timestamp: Date.now(),
			kind: "note",
		} as never);

		expect(d.map.get(PATH)).toBe(ID);

		d.vault.indexed = true;
		d.engine.setReady();
		await d.engine.catchupViaSeqReplay();

		expect(d.app.fileManager.trashFile).toHaveBeenCalledWith(d.file);
		expect(d.engine.getCatchupSeq()).toBe(81);
	});
});
