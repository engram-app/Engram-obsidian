/**
 * Tests: applying a vault-channel-pushed `note_yjs_update` event to an IDLE
 * note (P1 of the vault-channel CRDT fan-out plan). Mirrors the coldReceive
 * mock-engine harness in tests/sync-cold-receive.test.ts, minus the REST
 * getUpdates fetch — the update bytes arrive directly in the event.
 */
import { describe, expect, mock, spyOn, test } from "bun:test";
import "fake-indexeddb/auto";
import type { EngramApi } from "../../src/api";
import { NoteIdMap } from "../../src/crdt/note-id-map";
import type { ProviderRegistry as CrdtManager } from "../../src/crdt/provider-registry";
import { rlog } from "../../src/remote-log";
import { CRDT_HEAD_UNVERIFIED, SyncEngine } from "../../src/sync";
import { DEFAULT_SETTINGS } from "../../src/types";

/** Mark a note_id as server-confirmed — same pattern as tests/sync-cold-receive.test.ts. */
function markConfirmed(engine: SyncEngine, noteId: string): void {
	(engine as unknown as { confirmedNoteIds: Set<string> }).confirmedNoteIds.add(noteId);
	// CRDT-sole oracle: hasServerNote(noteId) = getCrdtHead(pathForId(noteId)) != null.
	// Record a server head under the note's path so a "server-known" note routes
	// through the CRDT path (the confirmed-set no longer gates CRDT routing).
	const e = engine as unknown as {
		noteIdMap?: { pathForId(id: string): string | null };
		setCrdtHead(path: string, head: string): void;
	};
	const p = e.noteIdMap?.pathForId(noteId);
	if (p) e.setCrdtHead(p, "server-head");
}

const mockApi = {} as unknown as EngramApi;

const mockApp = {
	vault: {
		configDir: ".obsidian",
		getFileByPath: mock().mockReturnValue(null),
		// captureDiskDriftBeforeRemote (BUG 2) probes disk for un-pushed drift.
		// These tests carry no on-disk file, so there is no drift to merge.
		getAbstractFileByPath: mock().mockReturnValue(null),
		cachedRead: mock().mockResolvedValue(""),
	},
	fileManager: { trashFile: mock().mockResolvedValue(undefined) },
	workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
} as any;

function engine(opts?: { crdt?: Partial<CrdtManager> }): SyncEngine {
	const e = new SyncEngine(
		mockApp,
		mockApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	if (opts?.crdt) e.setCrdtManager(opts.crdt as unknown as CrdtManager);
	e.setReady();
	return e;
}

function noteEngine(opts: { live?: (path: string) => boolean; applyThrows?: boolean }) {
	const applied: Array<{ id: string; update: Uint8Array }> = [];
	const closed: string[] = [];
	const crdt = {
		applyRemoteUpdate: async (id: string, update: Uint8Array) => {
			if (opts.applyThrows) throw new Error("apply failed");
			applied.push({ id, update });
		},
		closeDoc: (id: string) => closed.push(id),
	};
	const e = engine({ crdt });
	const map = new NoteIdMap();
	map.set("a.md", "id-a");
	e.setNoteIdMap(map);
	e.setLiveBoundCheck(opts.live ?? (() => false));
	return { e, applied, closed };
}

describe("applyPushedNoteUpdate (note_yjs_update)", () => {
	test("a confirmed, not-live-bound note applies the update, persists the head, and hibernates the doc (P3)", async () => {
		const { e, applied, closed } = noteEngine({});
		markConfirmed(e, "id-a");
		const update = new Uint8Array([1, 2, 3]);

		await (e as any).applyPushedNoteUpdate("id-a", update, "SRV");

		expect(applied).toEqual([{ id: "id-a", update }]);
		expect((e as any).getCrdtHead("a.md")).toBe(CRDT_HEAD_UNVERIFIED);
		expect(closed).toEqual(["id-a"]); // idle doc freed after the head is durably set
	});

	test("a live-bound note APPLIES the fan-out update (the room is not a guaranteed delivery path)", async () => {
		// Engram-obsidian#256/#224. This used to SKIP, delegating open notes to the
		// per-note room — which made the room the sole delivery path for exactly the
		// notes the user is watching. A lost or slow room broadcast left the note
		// deaf until a REST heal (#242, the 2026-07-14 incident), and REST is being
		// removed. Yjs updates are idempotent and commutative, so applying here is a
		// no-op when the room already delivered and the ONLY delivery when it did
		// not. ySync paints the editor from the Y.Doc.
		const { e, applied, closed } = noteEngine({ live: () => true });
		markConfirmed(e, "id-a");
		const update = new Uint8Array([1]);

		await (e as any).applyPushedNoteUpdate("id-a", update, "SRV");

		expect(applied).toEqual([{ id: "id-a", update }]);
		expect((e as any).getCrdtHead("a.md")).toBe(CRDT_HEAD_UNVERIFIED); // server-known, head unproven
		// STILL never hibernated: the editor owns an open note's doc lifecycle.
		expect(closed).toEqual([]);
	});

	test("a live-bound note records a non-null crdtHead after applying (write-routing)", async () => {
		// A fan-out is authoritative proof the server holds the row, so hasServerNote
		// must see a non-null head. Never the broadcast head: the live-bound heal
		// skips a note whose head equals the manifest's, and one delta does not
		// prove the doc has it (tests/crdt/fanout-head-unproven.test.ts).
		const { e, applied } = noteEngine({ live: () => true });
		markConfirmed(e, "id-a");

		await (e as any).applyPushedNoteUpdate("id-a", new Uint8Array([1]), "SRV");

		expect(applied).toEqual([{ id: "id-a", update: new Uint8Array([1]) }]);
		expect((e as any).getCrdtHead("a.md")).toBe(CRDT_HEAD_UNVERIFIED);
	});

	test("a note that becomes live-bound DURING the apply is NOT hibernated (re-checked after the await)", async () => {
		// isLiveBound is checked once at entry (false — not yet open) and again
		// after the apply resolves (true — the user opened it mid-apply). The
		// second check must win: the editor now owns this doc's lifecycle.
		let liveCalls = 0;
		const live = () => {
			liveCalls++;
			return liveCalls > 1;
		};
		const { e, applied, closed } = noteEngine({ live });
		markConfirmed(e, "id-a");

		await (e as any).applyPushedNoteUpdate("id-a", new Uint8Array([1]), "SRV");

		expect(applied).toEqual([{ id: "id-a", update: new Uint8Array([1]) }]);
		expect((e as any).getCrdtHead("a.md")).toBe(CRDT_HEAD_UNVERIFIED); // server-known still recorded
		expect(closed).toEqual([]); // but the doc stays resident for the editor
	});

	test("an unconfirmed-but-mapped note is confirmed and applied (the fan-out IS proof of a server row)", async () => {
		// A fan-out arriving for a note this device has mapped but not confirmed
		// is the server authoritatively pushing that note's bytes — proof it has a
		// row. Dropping it opens the reconnect window where clearConfirmedNoteIds()
		// un-confirms every note and fanned-out appends are silently skipped until
		// a slow re-confirmation (>30s missed-open convergence,
		// test_web_edit_reaches_obsidian_that_missed_room_open). Confirm and apply.
		const { e, applied } = noteEngine({});
		// Note deliberately NOT marked confirmed.

		await (e as any).applyPushedNoteUpdate("id-a", new Uint8Array([1]), "SRV");

		expect(applied).toEqual([{ id: "id-a", update: new Uint8Array([1]) }]);
		expect((e as any).getCrdtHead("a.md")).toBe(CRDT_HEAD_UNVERIFIED);
		expect((e as any).isNoteConfirmed("id-a")).toBe(true);
	});

	test("a note_id with no locally known path is skipped", async () => {
		const { e, applied } = noteEngine({});
		markConfirmed(e, "id-unknown");

		await (e as any).applyPushedNoteUpdate("id-unknown", new Uint8Array([1]), "SRV");

		expect(applied).toEqual([]);
	});

	test("an unknown note_id heals the id map from the manifest and applies (test_82 deaf class)", async () => {
		// A resumed device with a wiped/stale noteIdMap whose replay cursor is
		// already PAST the note's row seq (live tail appends don't bump seq —
		// checkpoint owns it) has exactly ONE delivery vehicle for another
		// device's edit: this fan-out. The feed never re-serves a row behind the
		// cursor and an unchanged change_seq short-circuits the manifest steps,
		// so a silent defer here is deaf-forever. Heal the map (single-flight
		// manifest reconcile) and retry the lookup once.
		const { e, applied } = noteEngine({});
		(e as any).api = {
			getManifest: mock().mockResolvedValue({
				notes: [{ id: "id-x", path: "x.md" }],
				attachments: [],
				total_notes: 1,
				total_attachments: 0,
			}),
		};

		const r = await (e as any).applyPushedNoteUpdate("id-x", new Uint8Array([7]), "SRV");

		expect(r).toBe("applied");
		expect(applied).toEqual([{ id: "id-x", update: new Uint8Array([7]) }]);
		expect((e as any).noteIdMap.pathForId("id-x")).toBe("x.md");
		expect((e as any).getCrdtHead("x.md")).toBe(CRDT_HEAD_UNVERIFIED);
	});

	test("applyRemoteUpdate failure leaves the head unadvanced and the doc NOT hibernated (isolated, no throw, retry-safe)", async () => {
		const { e, applied, closed } = noteEngine({ applyThrows: true });
		markConfirmed(e, "id-a");

		await expect(
			(e as any).applyPushedNoteUpdate("id-a", new Uint8Array([1]), "SRV"),
		).resolves.toBe("deferred");

		expect(applied).toEqual([]);
		// Unadvanced past the seeded server-known baseline — the failed apply
		// never stamped the broadcast head, so the next poll retries.
		expect((e as any).getCrdtHead("a.md")).toBe("server-head");
		expect(closed).toEqual([]); // a failed apply is left for retry, not freed
	});
});

describe("applyPushedNoteUpdate — gap heal (missed-open reconnect)", () => {
	// A device that was offline while another device edited a note misses that
	// edit's fan-out. A LATER fan-out delta then references the missed update:
	// Yjs PENDS it (doc stays behind, hasPendingGap true). Advancing crdtHead to
	// the broadcast head over that unconverged doc would make coldReceive's cost
	// gate skip the note forever — the gap never heals. Phase E3: the REST
	// full-delta pull is DELETED — the apply fires the room re-handshake
	// (reset+enroll, cooldown-gated); STEP2 delivers the missing ops. crdtHead
	// stays unadvanced until the doc actually reaches a head.
	function gapEngine(opts: { hasPendingGap: () => Promise<boolean> }) {
		const applied: Array<{ id: string; update: Uint8Array }> = [];
		const crdt = {
			applyRemoteUpdate: async (id: string, update: Uint8Array) => {
				applied.push({ id, update });
			},
			closeDoc: () => {},
			encodeStateVector: async () => new Uint8Array([9, 9]),
			hasPendingGap: opts.hasPendingGap,
		};
		const e = new SyncEngine(
			mockApp,
			mockApi,
			{ ...DEFAULT_SETTINGS, debounceMs: 1 },
			mock().mockResolvedValue(undefined),
		);
		e.setCrdtManager(crdt as unknown as CrdtManager);
		e.setReady();
		const map = new NoteIdMap();
		map.set("a.md", "id-a");
		e.setNoteIdMap(map);
		e.setLiveBoundCheck(() => false);
		const enroll = mock();
		const reset = mock();
		e.setCrdtEnrollment({ enroll, reset });
		markConfirmed(e, "id-a");
		return { e, applied, enroll, reset };
	}

	test("a gapped delta fires the socket re-handshake — no REST pull, crdtHead stays unadvanced", async () => {
		const { e, applied, enroll, reset } = gapEngine({
			hasPendingGap: async () => true,
		});

		await (e as any).applyPushedNoteUpdate("id-a", new Uint8Array([1]), "SRV");

		// The gapped delta itself was applied (Yjs pends it) …
		expect(applied).toEqual([{ id: "id-a", update: new Uint8Array([1]) }]);
		// … and the heal is the room re-handshake, never a REST delta pull.
		expect(reset).toHaveBeenCalledWith("id-a");
		expect(enroll).toHaveBeenCalledWith("id-a");
		// Unadvanced so coldReceive's cost gate keeps retrying — never stamped
		// converged over a doc that has not reached the head. Stays at the
		// seeded server-known baseline, never advanced to the broadcast "SRV".
		expect((e as any).getCrdtHead("a.md")).toBe("server-head");
	});

	test.each([
		["gap", true],
		["no_history", false],
	])("the heal room is counted as %s", async (reason, hasHistory) => {
		const { e } = gapEngine({ hasPendingGap: async () => true });
		(e as any).crdt.hasHistory = async () => hasHistory;
		const anomaly = spyOn(rlog(), "anomaly");

		await (e as any).applyPushedNoteUpdate("id-a", new Uint8Array([1]), "SRV");
		e.flushHealRoomCounts();

		const counts = anomaly.mock.calls.filter((c) => c[1] === "heal_room_fallback");
		anomaly.mockRestore();
		expect(counts.map((c) => c[2])).toEqual([{ [reason]: 1, queued: 0 }]);
	});

	test("no gap → server-known (head unverified) without any re-handshake", async () => {
		const { e, applied, enroll } = gapEngine({
			hasPendingGap: async () => false,
		});

		await (e as any).applyPushedNoteUpdate("id-a", new Uint8Array([1]), "SRV");

		expect(applied).toEqual([{ id: "id-a", update: new Uint8Array([1]) }]);
		expect(enroll).not.toHaveBeenCalled();
		expect((e as any).getCrdtHead("a.md")).toBe(CRDT_HEAD_UNVERIFIED);
	});
});

describe("applyPushedNoteUpdate ordering (b#3)", () => {
	test("the idle doc is freed only AFTER setCrdtHead durably records the head", async () => {
		// Mirrors the coldReceive ordering test: hibernateIfIdle -> closeDoc must
		// run AFTER the head is persisted, so a half-recorded note is never freed.
		const order: string[] = [];
		const crdt = {
			applyRemoteUpdate: async () => {},
			closeDoc: (id: string) => order.push(`close:${id}`),
		};
		const e = engine({ crdt });
		const map = new NoteIdMap();
		map.set("a.md", "id-a");
		e.setNoteIdMap(map);
		e.setLiveBoundCheck(() => false);
		markConfirmed(e, "id-a");
		const originalSetCrdtHead = (e as any).setCrdtHead.bind(e);
		(e as any).setCrdtHead = (path: string, head: string) => {
			order.push(`head:${path}`);
			return originalSetCrdtHead(path, head);
		};

		await (e as any).applyPushedNoteUpdate("id-a", new Uint8Array([1]), "SRV");

		expect(order).toEqual(["head:a.md", "close:id-a"]);
	});
});
