/**
 * A `note_yjs_update` fan-out carries ONE update plus the head of the server's
 * WHOLE doc after applying it (backend crdt_persistence.ex). A delta that
 * integrates without a causal gap proves nothing about the rest of that head:
 * if B's fan-out was lost and C's independent delta lands, A's doc lacks B's
 * ops while the head says otherwise. Storing that head made the live-bound
 * heal's head-equality skip (`stored.crdtHead === entry.crdt_head`) skip the
 * note, so A never received B's edit while the note stayed open.
 *
 * Real Yjs docs, so "no gap" is genuine integration, not a mocked boolean.
 */
import { describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import * as Y from "yjs";
import type { EngramApi } from "../../src/api";
import { NoteIdMap } from "../../src/crdt/note-id-map";
import type { ProviderRegistry as CrdtManager } from "../../src/crdt/provider-registry";
import { CRDT_HEAD_CREATED, SyncEngine } from "../../src/sync";
import type { ManifestResponse } from "../../src/types";
import { DEFAULT_SETTINGS } from "../../src/types";

const mockApp = {
	vault: {
		configDir: ".obsidian",
		getFileByPath: mock().mockReturnValue(null),
		getAbstractFileByPath: mock().mockReturnValue(null),
		cachedRead: mock().mockResolvedValue(""),
	},
	fileManager: { trashFile: mock().mockResolvedValue(undefined) },
	workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
} as any;

/** The server's head for a doc: what the manifest and fan-out carry. */
const SERVER_HEAD_WITH_B = "srv-head-includes-B-and-C";

function docWith(client: number, base?: Y.Doc): Y.Doc {
	const d = new Y.Doc();
	d.clientID = client;
	if (base) Y.applyUpdate(d, Y.encodeStateAsUpdate(base));
	return d;
}

/** A shared base, B's edit (A will miss it) and C's independent edit. */
function scenario() {
	const base = docWith(1);
	base.getText("content").insert(0, "base\n");
	const a = docWith(10, base);
	const b = docWith(20, base);
	b.getText("content").insert(0, "from B\n");
	const c = docWith(30, base);
	c.getText("content").insert(5, "from C\n");
	const cDelta = Y.encodeStateAsUpdate(c, Y.encodeStateVector(base));
	const bDelta = Y.encodeStateAsUpdate(b, Y.encodeStateVector(base));
	return { a, cDelta, bDelta };
}

function engineFor(doc: Y.Doc, live: boolean) {
	const crdt = {
		applyRemoteUpdate: async (_id: string, update: Uint8Array) => {
			Y.applyUpdate(doc, update);
			return true;
		},
		hasHistory: async () => true,
		hasPendingGap: async () => doc.store.pendingStructs != null,
		encodeStateVector: async () => Y.encodeStateVector(doc),
		closeDoc: () => {},
	};
	const e = new SyncEngine(
		mockApp,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	e.setCrdtManager(crdt as unknown as CrdtManager);
	e.setReady();
	const map = new NoteIdMap();
	map.set("a.md", "id-a");
	e.setNoteIdMap(map);
	e.setLiveBoundCheck(() => live);
	e.setCrdtEnrollment({ enroll: mock(), reset: mock() });
	(e as any).setCrdtHead("a.md", "older-real-head");
	return e;
}

function manifest(head: string): ManifestResponse {
	return {
		notes: [{ id: "id-a", path: "a.md", content_hash: "srv-hash", crdt_head: head, seq: 9 }],
	} as unknown as ManifestResponse;
}

describe("fan-out head is never stored unless the doc provably has it", () => {
	for (const live of [true, false]) {
		const where = live ? "open in editor" : "closed (history-full)";

		test(`${where}: C's gap-free delta does not record a head that includes B's missed edit`, async () => {
			const { a, cDelta } = scenario();
			const e = engineFor(a, live);

			const r = await e.applyPushedNoteUpdate("id-a", cDelta, SERVER_HEAD_WITH_B);

			// Precondition: C's delta integrated with no gap, yet B's edit is absent.
			expect(r).toBe("applied");
			expect(a.store.pendingStructs).toBeNull();
			expect(a.getText("content").toString()).not.toContain("from B");
			const head = (e as any).getCrdtHead("a.md");
			// Server-known (write routing reads `!= null`) but not claimed converged.
			expect(head).not.toBeUndefined();
			expect(head).not.toBe(SERVER_HEAD_WITH_B);
		});
	}

	test("open note: the catch-up heal does not skip it after C's delta, so B's edit is re-pulled", async () => {
		const { a, cDelta } = scenario();
		const e = engineFor(a, true);
		const converge = mock();
		(e as any).stageAndConverge = converge;

		await e.applyPushedNoteUpdate("id-a", cDelta, SERVER_HEAD_WITH_B);
		const poked = await (e as any).healDivergedLiveBoundNotes(manifest(SERVER_HEAD_WITH_B));

		expect(poked).toBe(1);
		expect(converge).toHaveBeenCalledWith(
			"manifest",
			"id-a",
			"a.md",
			"srv-hash",
			null,
			undefined,
			9,
		);
	});

	test("open note: a delta that pends on missing deps does not record the server head", async () => {
		const { a, bDelta } = scenario();
		// B edits again on top of its first edit; A has neither. The second
		// delta depends on the first, so Yjs pends it.
		const b2 = docWith(20);
		Y.applyUpdate(b2, Y.encodeStateAsUpdate(a));
		Y.applyUpdate(b2, bDelta);
		const svBefore = Y.encodeStateVector(b2);
		b2.getText("content").insert(0, "B again\n");
		const pendingDelta = Y.encodeStateAsUpdate(b2, svBefore);
		const e = engineFor(a, true);

		await e.applyPushedNoteUpdate("id-a", pendingDelta, SERVER_HEAD_WITH_B);

		expect(a.store.pendingStructs).not.toBeNull();
		expect((e as any).getCrdtHead("a.md")).not.toBe(SERVER_HEAD_WITH_B);
		expect((e as any).getCrdtHead("a.md")).not.toBeUndefined();
	});

	test("a head persisted by an older build is not trusted: the heal still re-pulls the open note", async () => {
		// A device that already hit the bug saved the server head to data.json.
		// If nothing else edits the note, the manifest head never moves, so a
		// trusted saved head would skip the heal forever and B's edit stays lost.
		const { a } = scenario();
		const e = engineFor(a, true);
		const converge = mock();
		(e as any).stageAndConverge = converge;
		e.importSyncState({
			"a.md": { hash: 1, crdtHead: SERVER_HEAD_WITH_B },
			"b.md": { hash: 2, crdtHead: CRDT_HEAD_CREATED },
		});

		const poked = await (e as any).healDivergedLiveBoundNotes(manifest(SERVER_HEAD_WITH_B));

		expect(poked).toBe(1);
		expect(converge).toHaveBeenCalledWith(
			"manifest",
			"id-a",
			"a.md",
			"srv-hash",
			null,
			undefined,
			9,
		);
		// Server-known stays server-known, and the create placeholder keeps its meaning.
		expect((e as any).getCrdtHead("a.md")).not.toBeUndefined();
		expect((e as any).getCrdtHead("b.md")).toBe(CRDT_HEAD_CREATED);
	});
});
