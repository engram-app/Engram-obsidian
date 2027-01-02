/**
 * Wiring tests for the durable CRDT op queue (create/delete):
 *  - the `makeCrdtOpSend` dispatch + error taxonomy (ok / retryable / terminal),
 *  - the queue integration: an op issued while NOT joined is HELD, flushed on
 *    join, removed on server ok; a terminal reply removes-and-surfaces (no
 *    infinite retry); persistence load restores a pending create/delete.
 *
 * Uses a fake channel whose acked calls resolve/reject scripted outcomes. no
 * real socket, deterministic under the injected clock.
 */
import { describe, expect, jest, mock, test } from "bun:test";
import {
	type CrdtOpChannel,
	crdtOpFailureReason,
	crdtOpRetryAfterMs,
	makeCrdtOpSend,
	NotesCapGate,
} from "../src/crdt-op-dispatch";
import { type CrdtOp, CrdtOpQueue, type DropReason } from "../src/crdt-op-queue";
import { RETRY_AFTER_MAX_MS } from "../src/error-util";

/** A sendRequest-style rejection carrying a structured server reason. */
function serverError(reason: string): Error {
	return new Error(`request failed: ${JSON.stringify({ reason })}`);
}

function op(kind: "create" | "delete", docId: string, path = `${docId}.md`): CrdtOp {
	return { id: `op-${docId}`, kind, docId, payload: { path }, enqueuedAt: 0, attempts: 0 };
}

describe("crdtOpFailureReason", () => {
	test("extracts the server reason from a sendRequest rejection", () => {
		expect(crdtOpFailureReason(serverError("id_conflict"))).toBe("id_conflict");
	});
	test("returns null for a non-structured error (timeout / not joined)", () => {
		expect(crdtOpFailureReason(new Error("sendRequest timeout: crdt_create"))).toBeNull();
		expect(crdtOpFailureReason(new Error("channel disconnected"))).toBeNull();
	});
});

describe("makeCrdtOpSend dispatch + taxonomy", () => {
	function fakeChannel(overrides: Partial<CrdtOpChannel> = {}): CrdtOpChannel {
		return {
			crdtCreate: mock(async (docId: string) => ({
				docId,
				seeded: false,
				genesisOutcome: "absent" as const,
			})),
			crdtDeleteAcked: mock(async (docId: string) => ({ doc_id: docId })),
			...overrides,
		};
	}

	test("create resolve → ok, and onCreated gets the server's id", async () => {
		const onCreated = mock(() => {});
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel({
					crdtCreate: async () => ({
						docId: "server-id",
						seeded: false,
						genesisOutcome: "absent" as const,
					}),
				}),
			onCreated,
			onTerminal: () => {},
		});
		await expect(send(op("create", "local-id", "N.md"))).resolves.toBe("ok");
		// #1409: onCreated also carries seeded + the (here-unwired) genesis frame.
		// #476: and the server's genesis OUTCOME, which is what actually decides
		// whether the body may be transmitted — `seeded` alone could not.
		expect(onCreated).toHaveBeenCalledWith(
			"local-id",
			"server-id",
			"N.md",
			false,
			undefined,
			"absent",
		);
	});

	// H4 (adversarial review): a replayed create must still carry the genesis
	// body, or every note that ever failed its FIRST create attempt (rate
	// limit, offline, pre-join) opens a room on delivery — the exact case
	// #1409 exists to avoid. Proves buildGenesisFrame's return value reaches
	// BOTH crdtCreate's b64 argument and onCreated's genesis argument.
	test("H4: buildGenesisFrame's frame is sent as b64 and forwarded to onCreated", async () => {
		const crdtCreate = mock(async (_docId: string, _path: string, b64?: string) => ({
			docId: "server-id",
			seeded: b64 !== undefined,
			genesisOutcome: b64 === undefined ? ("absent" as const) : ("stored" as const),
		}));
		const onCreated = mock(() => {});
		const genesis = {
			b64: "BASE64FRAME",
			update: new Uint8Array([1, 2, 3]),
			content: "note body",
		};
		const send = makeCrdtOpSend({
			channel: () => fakeChannel({ crdtCreate }),
			buildGenesisFrame: async () => genesis,
			onCreated,
			onTerminal: () => {},
		});

		await expect(send(op("create", "local-id", "N.md"))).resolves.toBe("ok");

		expect(crdtCreate).toHaveBeenCalledWith("local-id", "N.md", "BASE64FRAME");
		expect(onCreated).toHaveBeenCalledWith(
			"local-id",
			"server-id",
			"N.md",
			true,
			genesis,
			"stored",
		);
	});

	test("H4: a note that doesn't qualify (buildGenesisFrame returns undefined) sends a bodyless create as before", async () => {
		const crdtCreate = mock(async (docId: string, _path: string, b64?: string) => ({
			docId,
			seeded: b64 !== undefined,
			genesisOutcome: b64 === undefined ? ("absent" as const) : ("stored" as const),
		}));
		const onCreated = mock(() => {});
		const send = makeCrdtOpSend({
			channel: () => fakeChannel({ crdtCreate }),
			buildGenesisFrame: async () => undefined,
			onCreated,
			onTerminal: () => {},
		});

		await expect(send(op("create", "local-id", "N.md"))).resolves.toBe("ok");

		expect(crdtCreate).toHaveBeenCalledWith("local-id", "N.md");
		// No frame was sent, so the server has nothing to hold: `absent` is what
		// permits the caller to transmit the body (#476).
		expect(onCreated).toHaveBeenCalledWith(
			"local-id",
			"local-id",
			"N.md",
			false,
			undefined,
			"absent",
		);
	});

	test("delete resolve → ok", async () => {
		const send = makeCrdtOpSend({
			channel: () => fakeChannel(),
			onCreated: () => {},
			onTerminal: () => {},
		});
		await expect(send(op("delete", "d1"))).resolves.toBe("ok");
	});

	test("no channel → error (hold and retry)", async () => {
		const send = makeCrdtOpSend({
			channel: () => null,
			onCreated: () => {},
			onTerminal: () => {},
		});
		await expect(send(op("create", "d1"))).resolves.toBe("error");
	});

	test("rate_limited reason → rate_limited (uncharged by the queue), not surfaced", async () => {
		const onTerminal = mock(() => {});
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel({
					crdtCreate: async () => Promise.reject(serverError("rate_limited")),
				}),
			onCreated: () => {},
			onTerminal,
		});
		await expect(send(op("create", "d1"))).resolves.toBe("rate_limited");
		expect(onTerminal).not.toHaveBeenCalled();
	});

	// The per-vault bulk-create cap (Engram first-sync shaping) replies
	// {reason: "rate_limited", retry_after_ms}; the queue must wait that long.
	test("rate_limited with retry_after_ms carries the server's wait", async () => {
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel({
					crdtCreate: async () =>
						Promise.reject(
							new Error(
								`request failed: ${JSON.stringify({ reason: "rate_limited", retry_after_ms: 30_000 })}`,
							),
						),
				}),
			onCreated: () => {},
			onTerminal: () => {},
		});
		await expect(send(op("create", "d1"))).resolves.toEqual({
			kind: "rate_limited",
			retryAfterMs: 30_000,
		});
	});

	// Delta check on PR 735: a hostile or malformed retry_after_ms must neither
	// hot-loop nor park the queue past the 5 min clamp.
	test("retry_after_ms: malformed is ignored, huge is clamped", () => {
		const rej = (raw: string) =>
			new Error(`request failed: {"reason":"rate_limited","retry_after_ms":${raw}}`);
		expect(crdtOpRetryAfterMs(rej("-1"))).toBeUndefined();
		expect(crdtOpRetryAfterMs(rej('"5000"'))).toBeUndefined();
		expect(crdtOpRetryAfterMs(rej("null"))).toBeUndefined();
		expect(crdtOpRetryAfterMs(rej("1e12"))).toBe(RETRY_AFTER_MAX_MS);
		expect(crdtOpRetryAfterMs(rej("1e999"))).toBe(RETRY_AFTER_MAX_MS); // JSON reads Infinity
		expect(crdtOpRetryAfterMs(rej("0"))).toBe(0);
		expect(crdtOpRetryAfterMs(new Error("request failed: not json"))).toBeUndefined();
	});

	test("timeout → timeout", async () => {
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel({
					crdtDeleteAcked: async () =>
						Promise.reject(new Error("sendRequest timeout: crdt_delete")),
				}),
			onCreated: () => {},
			onTerminal: () => {},
		});
		await expect(send(op("delete", "d1"))).resolves.toBe("timeout");
	});

	test("terminal reason (id_conflict) → ok (removed) AND surfaced", async () => {
		const onTerminal = mock(() => {});
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel({ crdtCreate: async () => Promise.reject(serverError("id_conflict")) }),
			onCreated: () => {},
			onTerminal,
		});
		await expect(send(op("create", "d1"))).resolves.toBe("ok");
		expect(onTerminal).toHaveBeenCalledTimes(1);
		expect(onTerminal.mock.calls[0]?.[1]).toBe("id_conflict");
	});

	test("a create refused under the name the note has by now is reported with that name", async () => {
		const refused: unknown[] = [];
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel({ crdtCreate: async () => Promise.reject(serverError("id_conflict")) }),
			onCreated: () => {},
			pathNow: () => "new.md",
			onTerminal: ({ docId, payload }) => void refused.push({ docId, payload }),
		});
		await send({ ...op("create", "d1"), payload: { path: "old.md", onlyNew: true } });
		expect(refused).toEqual([{ docId: "d1", payload: { path: "new.md", onlyNew: true } }]);
	});

	// #745: a delete carries the state this device last saw; a server that
	// finds a later edit refuses it with the live row, and the op is dropped
	// (no retry storm) with the row handed on so the note can be restored.
	test("a delete sends its baseSv; stale_base → ok (removed) with the row surfaced", async () => {
		const row = { type: "note", id: "d1", seq: 9, path: "d1.md", content: "edited elsewhere" };
		const crdtDeleteAcked = mock(async (_docId: string, _baseSv?: string) =>
			Promise.reject(
				new Error(
					`request failed: ${JSON.stringify({ reason: "stale_base", change: row })}`,
				),
			),
		);
		const onTerminal = mock(
			(_op: CrdtOp, _reason: string, _reply?: Record<string, unknown>) => {},
		);
		const send = makeCrdtOpSend({
			channel: () => fakeChannel({ crdtDeleteAcked }),
			onCreated: () => {},
			onTerminal,
		});
		const del: CrdtOp = { ...op("delete", "d1"), payload: { path: "d1.md", baseSv: "AQID" } };

		await expect(send(del)).resolves.toBe("ok");
		expect(crdtDeleteAcked).toHaveBeenCalledWith("d1", "AQID");
		expect(onTerminal).toHaveBeenCalledTimes(1);
		expect(onTerminal.mock.calls[0]?.[1]).toBe("stale_base");
		expect(onTerminal.mock.calls[0]?.[2]?.change).toEqual(row);
	});

	// A refusal that lands after a vault switch is about the OLD vault: its
	// row must not be restored (nor a file parked) in the new one, as a create
	// acked after a switch is not bound in it.
	test("a stale_base reply landing after a vault switch is not handed on", async () => {
		const row = { type: "note", id: "d1", seq: 9, path: "d1.md", content: "vault A text" };
		let vault = "vault-a";
		const crdtDeleteAcked = mock(async (_docId: string, _baseSv?: string) => {
			vault = "vault-b"; // the user switches vaults while the delete is in flight
			throw new Error(
				`request failed: ${JSON.stringify({ reason: "stale_base", change: row })}`,
			);
		});
		const onTerminal = mock(
			(_op: CrdtOp, _reason: string, _reply?: Record<string, unknown>) => {},
		);
		const send = makeCrdtOpSend({
			channel: () => fakeChannel({ crdtDeleteAcked }),
			currentVaultId: () => vault,
			onCreated: () => {},
			onTerminal,
		});
		const del: CrdtOp = { ...op("delete", "d1"), payload: { path: "d1.md", baseSv: "AQID" } };

		await expect(send(del)).resolves.toBe("ok");
		expect(onTerminal).not.toHaveBeenCalled();
	});

	test("notes_cap_reached → error (retryable), routed to onLimit not onTerminal", async () => {
		const onTerminal = mock(() => {});
		const onLimit = mock(() => {});
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel({
					crdtCreate: async () => Promise.reject(serverError("notes_cap_reached")),
				}),
			onCreated: () => {},
			onTerminal,
			onLimit,
		});
		// The plan note-cap is TRANSIENT (freeing a note / upgrading clears it): the
		// op must be RETRIED (→ "error", kept in the queue), never dropped as terminal.
		await expect(send(op("create", "d1"))).resolves.toBe("error");
		expect(onTerminal).not.toHaveBeenCalled();
		expect(onLimit).toHaveBeenCalledTimes(1);
		expect(onLimit.mock.calls[0]?.[1]).toBe("notes_cap_reached");
	});

	test("notes_cap_reached surfaces to the user ONCE across retries (no toast spam)", async () => {
		const onLimit = mock(() => {});
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel({
					crdtCreate: async () => Promise.reject(serverError("notes_cap_reached")),
				}),
			onCreated: () => {},
			onTerminal: () => {},
			onLimit,
		});
		const capOp = op("create", "d1");
		await expect(send(capOp)).resolves.toBe("error");
		await expect(send(capOp)).resolves.toBe("error"); // retried on the next tick
		expect(onLimit).toHaveBeenCalledTimes(1);
	});
});

describe("NotesCapGate — one cap reject pauses every create (prod 2026-10-17 retry storm)", () => {
	function fakeChannel(overrides: Partial<CrdtOpChannel> = {}): CrdtOpChannel {
		return {
			crdtCreate: mock(async () => Promise.reject(serverError("notes_cap_reached"))),
			crdtDeleteAcked: mock(async (docId: string) => ({ doc_id: docId })),
			...overrides,
		};
	}

	test("after one notes_cap_reached, a create for a DIFFERENT note never reaches the server", async () => {
		const now = 0;
		const gate = new NotesCapGate(() => now);
		const ch = fakeChannel();
		const send = makeCrdtOpSend({
			channel: () => ch,
			onCreated: () => {},
			onTerminal: () => {},
			capGate: gate,
			capBlocksCreate: () => gate.isClosed(),
		});
		await expect(send(op("create", "d1"))).resolves.toBe("error");
		await expect(send(op("create", "d2"))).resolves.toBe("held");
		await expect(send(op("create", "d3"))).resolves.toBe("held");
		expect(ch.crdtCreate).toHaveBeenCalledTimes(1);
		expect(gate.isClosed()).toBe(true);
	});

	test("deletes still flow while closed, and a delete ack reopens the gate (a note was freed)", async () => {
		const gate = new NotesCapGate(() => 0);
		const ch = fakeChannel();
		const send = makeCrdtOpSend({
			channel: () => ch,
			onCreated: () => {},
			onTerminal: () => {},
			capGate: gate,
			capBlocksCreate: () => gate.isClosed(),
		});
		await send(op("create", "d1"));
		await expect(send(op("delete", "x1"))).resolves.toBe("ok");
		expect(gate.isClosed()).toBe(false);
		await send(op("create", "d2"));
		expect(ch.crdtCreate).toHaveBeenCalledTimes(2);
	});

	test("the gate reopens on its own after the hold (upgrade / delete on another device)", () => {
		let now = 0;
		const gate = new NotesCapGate(() => now, undefined, 1000);
		gate.trip("notes_cap_reached");
		now = 999;
		expect(gate.isClosed()).toBe(true);
		now = 1000;
		expect(gate.isClosed()).toBe(false);
	});

	test("the periodic reopen probe does not re-nag", () => {
		let now = 0;
		const onTrip = mock(() => {});
		const gate = new NotesCapGate(() => now, onTrip, 1000);
		gate.trip("notes_cap_reached");
		gate.trip("notes_cap_reached");
		now = 2000; // reopened by time, the probe is refused again
		gate.trip("notes_cap_reached");
		expect(onTrip).toHaveBeenCalledTimes(1);
	});

	test("refilling the cap after freeing notes tells the user again", () => {
		const onTrip = mock(() => {});
		const gate = new NotesCapGate(() => 0, onTrip);
		gate.trip("notes_cap_reached");
		gate.open(); // a delete freed a slot
		gate.trip("notes_cap_reached"); // later the vault fills up again
		expect(onTrip).toHaveBeenCalledTimes(2);
	});

	test("reset() (plan change / vault switch) opens the gate and re-arms the notice", () => {
		const onTrip = mock(() => {});
		const gate = new NotesCapGate(() => 0, onTrip);
		gate.trip("notes_cap_reached");
		gate.reset();
		expect(gate.isClosed()).toBe(false);
		gate.trip("notes_cap_reached");
		expect(onTrip).toHaveBeenCalledTimes(2);
	});

	test("a queued RENAME (tracked path) is sent while the gate is closed: it adds no row", async () => {
		const gate = new NotesCapGate(() => 0);
		gate.trip("notes_cap_reached");
		const ch = fakeChannel({
			crdtCreate: mock(async (docId: string) => ({
				docId,
				seeded: false,
				genesisOutcome: "absent" as const,
			})),
		});
		const send = makeCrdtOpSend({
			channel: () => ch,
			onCreated: () => {},
			onTerminal: () => {},
			capGate: gate,
			capBlocksCreate: (path) => path !== "Notes/renamed.md",
		});
		await expect(send(op("create", "r1", "Notes/renamed.md"))).resolves.toBe("ok");
		await expect(send(op("create", "n1", "Notes/new.md"))).resolves.toBe("held");
		expect(ch.crdtCreate).toHaveBeenCalledTimes(1);
	});

	test("a create held by the closed gate is neither charged an attempt nor dropped", async () => {
		let now = 1000;
		const gate = new NotesCapGate(() => now, undefined, 60 * 60 * 1000);
		gate.trip("notes_cap_reached");
		const ch = fakeChannel();
		const dropped: DropReason[] = [];
		const queue = new CrdtOpQueue({
			send: makeCrdtOpSend({
				channel: () => ch,
				onCreated: () => {},
				onTerminal: () => {},
				capGate: gate,
				capBlocksCreate: () => gate.isClosed(),
			}),
			now: () => now,
			onDrop: (_o, reason) => dropped.push(reason),
		});
		queue.enqueue(op("create", "held-1"));
		await queue.onJoined();
		for (let i = 0; i < 40; i++) {
			now += 30_000; // 20 minutes: past MAX_ATTEMPTS and the 5 min TTL
			await queue.tick();
		}
		expect(dropped).toEqual([]);
		expect(queue.all().map((o) => o.docId)).toEqual(["held-1"]);
		expect(ch.crdtCreate).not.toHaveBeenCalled();
	});

	test("a held op's refreshed age is persisted, so a reload does not TTL-drop it", async () => {
		jest.useFakeTimers();
		try {
			let now = 1000;
			const gate = new NotesCapGate(() => now, undefined, 60 * 60 * 1000);
			gate.trip("notes_cap_reached");
			const persisted: CrdtOp[][] = [];
			const queue = new CrdtOpQueue({
				send: makeCrdtOpSend({
					channel: () => fakeChannel(),
					onCreated: () => {},
					onTerminal: () => {},
					capGate: gate,
					capBlocksCreate: () => gate.isClosed(),
				}),
				now: () => now,
				persistDelayMs: 10,
			});
			queue.setPersist(async (ops) => {
				persisted.push(ops.map((o) => ({ ...o })));
			});
			queue.enqueue(op("create", "held-1"));
			await queue.onJoined();
			jest.advanceTimersByTime(20);
			// 8 min held, ticking like the plugin's interval: past the 5 min TTL
			// by the op's ORIGINAL age.
			for (let i = 0; i < 96; i++) {
				now += 5_000;
				await queue.tick();
				jest.advanceTimersByTime(20);
			}
			const saved = persisted.at(-1)?.[0];
			expect(saved?.docId).toBe("held-1");
			// What a reload would read back is young, not 8 minutes old.
			expect(now - (saved?.enqueuedAt ?? 0)).toBeLessThanOrEqual(30_000);
		} finally {
			jest.useRealTimers();
		}
	});
});

describe("CrdtOpQueue integration (durable create/delete)", () => {
	function harness(sendImpl: (o: CrdtOp) => Promise<"ok" | "error" | "timeout">) {
		let now = 1000;
		const dropped: Array<{ op: CrdtOp; reason: DropReason }> = [];
		const queue = new CrdtOpQueue({
			send: sendImpl,
			now: () => now,
			onDrop: (o, reason) => dropped.push({ op: o, reason }),
			options: { baseBackoffMs: 10, maxBackoffMs: 10 },
		});
		const advance = (ms: number) => {
			now += ms;
		};
		return { queue, dropped, advance };
	}

	test("an op issued while NOT joined is HELD (nothing sent)", async () => {
		const sent: CrdtOp[] = [];
		const { queue } = harness(async (o) => {
			sent.push(o);
			return "ok";
		});
		queue.enqueue(op("delete", "d1"));
		// No onJoined yet → flush is a no-op.
		await queue.tick();
		expect(sent).toEqual([]);
		expect(queue.size()).toBe(1);
	});

	test("onJoined flushes held ops and a server ok removes them", async () => {
		const sent: CrdtOp[] = [];
		const { queue } = harness(async (o) => {
			sent.push(o);
			return "ok";
		});
		queue.enqueue(op("create", "c1"));
		queue.enqueue(op("delete", "d1"));
		await queue.onJoined();
		expect(sent.map((o) => o.docId).sort()).toEqual(["c1", "d1"]);
		expect(queue.size()).toBe(0);
	});

	test("a terminal reply removes the op (no infinite retry) and it never resends", async () => {
		let calls = 0;
		// send returns "ok" for a terminal error (the dispatch maps terminal→"ok"
		// to REMOVE it); count how many times it is actually dispatched.
		const { queue } = harness(async () => {
			calls += 1;
			return "ok"; // terminal-mapped
		});
		queue.enqueue(op("create", "c1"));
		await queue.onJoined();
		expect(queue.size()).toBe(0);
		// Further ticks must not resurrect/resend it.
		await queue.tick();
		await queue.tick();
		expect(calls).toBe(1);
	});

	test("a retryable failure is retried on the next due tick, then acked", async () => {
		let attempt = 0;
		const { queue, advance } = harness(async () => {
			attempt += 1;
			return attempt === 1 ? "error" : "ok";
		});
		queue.enqueue(op("delete", "d1"));
		await queue.onJoined(); // attempt 1 → error, backoff scheduled
		expect(queue.size()).toBe(1);
		advance(50); // past the 10ms backoff
		await queue.tick(); // attempt 2 → ok
		expect(attempt).toBe(2);
		expect(queue.size()).toBe(0);
	});

	test("persistence load restores a pending create and delete", async () => {
		const sent: CrdtOp[] = [];
		const { queue } = harness(async (o) => {
			sent.push(o);
			return "ok";
		});
		queue.load([op("create", "c1"), op("delete", "d1")]);
		expect(queue.size()).toBe(2);
		await queue.onJoined();
		expect(sent.map((o) => o.docId).sort()).toEqual(["c1", "d1"]);
		expect(queue.size()).toBe(0);
	});
});

describe("queued create brackets its round trip for catch-up (test_101)", () => {
	const fakeChannel = (crdtCreate: CrdtOpChannel["crdtCreate"]): CrdtOpChannel => ({
		crdtCreate,
		crdtDeleteAcked: async (docId: string) => ({ doc_id: docId }),
	});

	test("beginCreate before the send, endCreate after the ack is adopted", async () => {
		const events: string[] = [];
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel(async () => {
					events.push("send");
					return { docId: "server-id", seeded: false, genesisOutcome: "absent" as const };
				}),
			onCreated: async () => {
				events.push("ack");
			},
			onTerminal: () => {},
			beginCreate: (p) => events.push(`begin ${p}`),
			endCreate: async (p) => {
				events.push(`end ${p}`);
			},
		});

		await expect(send(op("create", "local-id", "N.md"))).resolves.toBe("ok");

		expect(events).toEqual(["begin N.md", "send", "ack", "end N.md"]);
	});

	test("endCreate still runs when the create is rejected", async () => {
		const ended = mock(async () => {});
		const send = makeCrdtOpSend({
			channel: () =>
				fakeChannel(async () => {
					throw new Error("crdt topic not joined");
				}),
			onCreated: async () => {},
			onTerminal: () => {},
			beginCreate: () => {},
			endCreate: ended,
		});

		await send(op("create", "local-id", "N.md"));

		expect(ended).toHaveBeenCalledTimes(1);
	});
});
