/**
 * #745: a delete queued offline is delivered however old, so it carries what
 * this device last saw of the note (`baseSv`, its Yjs state vector). The
 * server refuses it (`stale_base`) when the note gained an edit elsewhere
 * since, and this device then restores the note instead of losing that edit.
 */
import { describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { toB64 } from "../src/crdt/wire";
import type { CrdtEnqueueOp } from "../src/crdt-op-dispatch";
import type { CrdtOp } from "../src/crdt-op-queue";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const ID = "01a011f9-3b85-79b3-af2f-de167b256949";

function makeEngine(sv: Uint8Array) {
	const app = {
		vault: {
			configDir: ".obsidian",
			read: mock().mockResolvedValue("body"),
			cachedRead: mock().mockResolvedValue("body"),
			getAbstractFileByPath: mock().mockReturnValue(null),
			getFileByPath: mock().mockReturnValue(null),
			getName: mock().mockReturnValue("Test Vault"),
		},
		fileManager: { trashFile: mock().mockResolvedValue(undefined) },
		workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
	} as any;
	const e = new SyncEngine(
		app,
		{} as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	e.setReady();
	const enqueued: CrdtEnqueueOp[] = [];
	e.setCrdtEnqueue((op) => void enqueued.push(op));
	const ids = new NoteIdMap();
	ids.set("n.md", ID);
	e.setNoteIdMap(ids);
	e.setCrdtManager({
		encodeStateVector: mock(async () => sv),
		removeDoc: mock(async () => {}),
	} as any);
	(e as any).syncState.set("n.md", { hash: 1, seq: 4 });
	return { e, enqueued };
}

describe("a queued delete carries its base", () => {
	test("the note's state vector rides the delete", async () => {
		const sv = new Uint8Array([1, 200, 1, 7]);
		const { e, enqueued } = makeEngine(sv);
		await e.handleDelete(new TFile("n.md"));
		expect(enqueued).toEqual([{ kind: "delete", docId: ID, path: "n.md", baseSv: toB64(sv) }]);
	});

	test("no doc state: no base, so the delete stays unconditional", async () => {
		const { e, enqueued } = makeEngine(new Uint8Array([0]));
		await e.handleDelete(new TFile("n.md"));
		expect(enqueued).toHaveLength(1);
		expect(enqueued[0]?.baseSv).toBeUndefined();
	});
});

describe("a delete refused as stale_base restores the note", () => {
	const op: CrdtOp = {
		id: "op-1",
		kind: "delete",
		docId: ID,
		payload: { path: "n.md", baseSv: "AQID" },
		enqueuedAt: 0,
		attempts: 0,
	};
	const row = { type: "note", id: ID, seq: 9, path: "n.md", content: "edited elsewhere" };

	test("the live row goes through the feed apply, after the op leaves the queue", async () => {
		const { e } = makeEngine(new Uint8Array([0]));
		await e.handleDelete(new TFile("n.md")); // tombstones the id locally
		const apply = mock(async () => true);
		(e as any).applySyncChange = apply;

		e.onCrdtOpTerminal(op, "stale_base", { reason: "stale_base", change: row });
		expect(apply).not.toHaveBeenCalled(); // the op is still queued this turn
		expect((e as any).recentlyDeleted.has(ID)).toBe(false);
		expect(e.issues.get("n.md")?.category).toBe("conflict");

		await new Promise((r) => setTimeout(r, 5));
		expect(apply).toHaveBeenCalledWith(row);
	});

	test("a vault switch inside the deferral restores nothing into the new vault", async () => {
		const { e } = makeEngine(new Uint8Array([0]));
		const apply = mock(async () => true);
		(e as any).applySyncChange = apply;

		e.onCrdtOpTerminal(op, "stale_base", { reason: "stale_base", change: row });
		(e as any).vaultGeneration++; // what wipePerVaultState does first on a switch
		await new Promise((r) => setTimeout(r, 5));
		expect(apply).not.toHaveBeenCalled();
	});

	test("a refusal without a row still tells the user, and applies nothing", async () => {
		const { e } = makeEngine(new Uint8Array([0]));
		const apply = mock(async () => true);
		(e as any).applySyncChange = apply;

		e.onCrdtOpTerminal(op, "stale_base", { reason: "stale_base" });
		await new Promise((r) => setTimeout(r, 5));
		expect(apply).not.toHaveBeenCalled();
		expect(e.issues.get("n.md")?.category).toBe("conflict");
	});
});
