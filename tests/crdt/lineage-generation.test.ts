/**
 * Lineage generation, client side (docs/context/crdt-lineage-generation.md;
 * backend spec 2026-12-10-crdt-compaction-epoch, "Client recovery").
 *
 * The server can rebuild a note's doc from its text as a FRESH lineage and
 * bump the note's `gen`. A device doc of the old lineage must never meet a
 * byte of the new one: Yjs unions the same text twice (#958). These tests pin
 * the wire (`gen` on every frame, lineage_stale routing), the registry fences
 * (bytes of another gen never applied, gen persisted beside the doc) and the
 * recovery (rebase, conflict copy, reset without tombstone, adopt) against a
 * small server model that does what CrdtCompaction.rebase does.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import "fake-indexeddb/auto";
import * as Y from "yjs";
import type { EngramApi } from "../../src/api";
import { NoteChannel } from "../../src/channel";
import { CONTENT_KEY } from "../../src/crdt/frontmatter-codec";
import { merge3 } from "../../src/crdt/lca-merge";
import { LineageRecovery, type LineageRecoveryDeps } from "../../src/crdt/lineage-recovery";
import { LiveBindingValue, setLiveBindingCoordinator } from "../../src/crdt/live/live-binding";
import { needsReattach } from "../../src/crdt/live/live-binding-decisions";
import { NoteIdMap } from "../../src/crdt/note-id-map";
import { ProviderRegistry } from "../../src/crdt/provider-registry";
import { fromB64, toB64 } from "../../src/crdt/wire";
import { SyncEngine } from "../../src/sync";
import { DEFAULT_SETTINGS } from "../../src/types";

// --- channel harness (same shape as tests/channel-crdt.test.ts) -------------

let lastWs: MockWebSocket | null = null;
class MockWebSocket {
	static OPEN = 1;
	readyState = MockWebSocket.OPEN;
	onopen: (() => void) | null = null;
	onclose: (() => void) | null = null;
	onmessage: ((evt: { data: string }) => void) | null = null;
	onerror: ((e: unknown) => void) | null = null;
	sent: string[] = [];
	constructor(_url: string) {
		lastWs = this;
	}
	send(data: string): void {
		this.sent.push(data);
	}
	close(): void {
		this.onclose = null;
	}
}
(globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWebSocket;

function push(ws: MockWebSocket, msg: unknown[]): void {
	ws.onmessage?.({ data: JSON.stringify(msg) });
}

async function joinedChannel(): Promise<{ channel: NoteChannel; ws: MockWebSocket }> {
	const channel = new NoteChannel("http://localhost:4000", "key", "u1", "v1");
	await channel.connect();
	const ws = lastWs as MockWebSocket;
	ws.onopen?.();
	push(ws, [null, "1", "sync:u1:v1", "phx_reply", { status: "ok", response: {} }]);
	push(ws, [null, "2", "user:u1", "phx_reply", { status: "ok", response: {} }]);
	push(ws, [null, "3", "crdt:u1:v1", "phx_reply", { status: "ok", response: {} }]);
	return { channel, ws };
}

function lastFrame(ws: MockWebSocket): unknown[] {
	return JSON.parse(ws.sent[ws.sent.length - 1] as string) as unknown[];
}

beforeEach(() => {
	lastWs = null;
});

describe("wire: gen rides every byte frame", () => {
	test("crdt_msg, crdt_doc_update and crdt_doc_state carry the doc's gen", async () => {
		const { channel, ws } = await joinedChannel();

		expect(channel.sendCrdt("n1", "AAAA", 2)).toBe(true);
		const msg = lastFrame(ws);
		expect(msg[3]).toBe("crdt_msg");
		expect((msg[4] as { gen: number }).gen).toBe(2);

		void channel.crdtDocUpdate("n1", "AAAA", "uid", 3).catch(() => {});
		const upd = lastFrame(ws);
		expect(upd[3]).toBe("crdt_doc_update");
		expect((upd[4] as { gen: number }).gen).toBe(3);

		void channel.crdtDocState("n1", 4).catch(() => {});
		const st = lastFrame(ws);
		expect(st[3]).toBe("crdt_doc_state");
		expect(st[4]).toEqual({ doc_id: "n1", gen: 4 });

		void channel.crdtDocState("n1", 4, true).catch(() => {});
		expect(lastFrame(ws)[4]).toEqual({ doc_id: "n1", gen: 4, adopt: true });
	});

	test("gen 0 is sent explicitly, never omitted", async () => {
		const { channel, ws } = await joinedChannel();
		channel.sendCrdt("n1", "AAAA");
		expect((lastFrame(ws)[4] as { gen: number }).gen).toBe(0);
	});

	test("crdt_rebase sends {doc_id, gen, b64} and resolves the reply", async () => {
		const { channel, ws } = await joinedChannel();
		const p = channel.crdtRebase("n1", 0, "QUJD");
		const frame = lastFrame(ws);
		expect(frame[3]).toBe("crdt_rebase");
		expect(frame[4]).toEqual({ doc_id: "n1", gen: 0, b64: "QUJD" });
		push(ws, [
			frame[0],
			frame[1],
			"crdt:u1:v1",
			"phx_reply",
			{ status: "ok", response: { doc_id: "n1", gen: 1, outcome: "rebased" } },
		]);
		expect(await p).toEqual({ doc_id: "n1", gen: 1, outcome: "rebased" });
	});

	test("a pushed crdt_msg hands its gen (absent = 0, malformed = dropped)", async () => {
		const { channel, ws } = await joinedChannel();
		const got: unknown[] = [];
		channel.onCrdtMessage = (d, b, g) => got.push([d, b, g]);
		push(ws, [null, null, "crdt:u1:v1", "crdt_msg", { doc_id: "n1", b64: "AA", gen: 3 }]);
		push(ws, [null, null, "crdt:u1:v1", "crdt_msg", { doc_id: "n1", b64: "AA" }]);
		push(ws, [null, null, "crdt:u1:v1", "crdt_msg", { doc_id: "n1", b64: "AA", gen: "x" }]);
		expect(got).toEqual([
			["n1", "AA", 3],
			["n1", "AA", 0],
		]);
	});

	test("note_yjs_update is gen 0; note_yjs_update_gen carries its gen", async () => {
		const { channel, ws } = await joinedChannel();
		const got: unknown[] = [];
		channel.onNoteYjsUpdate = (n, _b, _h, _s, g) => got.push([n, g]);
		const base = { note_id: "n1", b64: "AA", head: "h", seq: 5 };
		push(ws, [null, null, "sync:u1:v1", "note_yjs_update", { ...base, gen: 9 }]);
		push(ws, [null, null, "sync:u1:v1", "note_yjs_update_gen", { ...base, gen: 2 }]);
		push(ws, [null, null, "sync:u1:v1", "note_yjs_update_gen", { ...base }]);
		expect(got).toEqual([
			["n1", 0],
			["n1", 2],
		]);
	});

	test("lineage_stale on a crdt_msg or a request reaches onLineageStale", async () => {
		const { channel, ws } = await joinedChannel();
		const stale: unknown[] = [];
		channel.onLineageStale = (d, g) => stale.push([d, g]);
		channel.sendCrdt("n1", "AAAA", 0);
		const msg = lastFrame(ws);
		const reply = { reason: "lineage_stale", gen: 1, doc_id: "n1" };
		push(ws, [msg[0], msg[1], "crdt:u1:v1", "phx_reply", { status: "error", response: reply }]);

		const req = channel.crdtDocState("n2", 0);
		const rf = lastFrame(ws);
		push(ws, [
			rf[0],
			rf[1],
			"crdt:u1:v1",
			"phx_reply",
			{ status: "error", response: { ...reply, doc_id: "n2", gen: 4 } },
		]);
		await expect(req).rejects.toThrow("lineage_stale");
		expect(stale).toEqual([
			["n1", 1],
			["n2", 4],
		]);
	});
});

// --- registry fences --------------------------------------------------------

let dbSeq = 0;
function device(opts: { onAhead?: (id: string, gen: number) => void } = {}) {
	const sent: Array<{ id: string; gen: number }> = [];
	const prefix = `lg-${++dbSeq}`;
	const make = () =>
		new ProviderRegistry({
			dbPrefix: prefix,
			send: (id, _frame, _kind, gen) => {
				sent.push({ id, gen });
				return false;
			},
			onFlushToDisk: () => undefined,
			onLineageMismatch: opts.onAhead,
		});
	return { reg: make(), make, sent };
}

/** A "server" doc with a fixed client id holding `text`. */
function serverDoc(text: string, clientID: number): Y.Doc {
	const d = new Y.Doc();
	d.clientID = clientID;
	d.getText(CONTENT_KEY).insert(0, text);
	return d;
}

const textOf = (d: Y.Doc) => d.getText(CONTENT_KEY).toString();

describe("registry: bytes of another generation never meet the doc", () => {
	test("a pushed frame of another gen is dropped; a newer one asks for recovery", async () => {
		const ahead: unknown[] = [];
		const { reg } = device({ onAhead: (id, g) => ahead.push([id, g]) });
		const s0 = serverDoc("alpha\n", 7);
		expect(await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(s0), 0)).toBe(true);

		const s1 = serverDoc("alpha\n", 8); // a rebuilt lineage, same text
		expect(await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(s1), 1)).toBe(false);
		await reg.receive("n1", "AAA=", 1); // never decoded: dropped on gen
		expect(await reg.projectedText("n1")).toBe("alpha\n"); // not doubled
		expect(ahead).toEqual([
			["n1", 1],
			["n1", 1],
		]);
		await reg.destroyAll();
	});

	test("an older gen is dropped and handed to recovery, which asks the row", async () => {
		const ahead: unknown[] = [];
		const { reg } = device({ onAhead: (id, g) => ahead.push([id, g]) });
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(serverDoc("x\n", 7)), 0);
		const snap = (await reg.encodeLineage("n1")).snapshot;
		expect(await reg.resetLineage("n1", 2, snap)).toBe(true);
		expect(
			await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(serverDoc("y\n", 9)), 1),
		).toBe(false);
		expect(ahead).toEqual([["n1", 1]]);
		expect(await reg.generation("n1")).toBe(2);
		await reg.destroyAll();
	});

	test("the provider's frames carry the doc's gen", async () => {
		const { reg, sent } = device();
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(serverDoc("a\n", 7)), 0);
		const snap = (await reg.encodeLineage("n1")).snapshot;
		await reg.resetLineage("n1", 3, snap);
		reg.setConnected(true);
		const doc = await reg.getDoc("n1");
		doc.getText(CONTENT_KEY).insert(0, "local "); // a local edit sends an op
		expect(sent.at(-1)).toEqual({ id: "n1", gen: 3 });
		await reg.destroyAll();
	});

	test("resetLineage: no tombstone, old bytes gone, gen survives a restart", async () => {
		const { reg, make } = device();
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(serverDoc("old\n", 7)), 0);
		const snap = (await reg.encodeLineage("n1")).snapshot;
		expect(await reg.resetLineage("n1", 1, snap)).toBe(true);
		expect(reg.removedIds.has("n1")).toBe(false);
		expect(await reg.projectedText("n1")).toBe("");
		expect(await reg.generation("n1")).toBe(1);
		await reg.destroyAll();

		const again = make(); // same IndexedDB, a new session
		expect(await again.generation("n1")).toBe(1);
		await again.destroyAll();
	});

	test("resetLineage refuses when the doc moved past the merged snapshot", async () => {
		const { reg } = device();
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(serverDoc("abc\n", 7)), 0);
		const snap = (await reg.encodeLineage("n1")).snapshot;
		(await reg.getDoc("n1")).getText(CONTENT_KEY).delete(0, 1); // a delete-only edit
		expect(await reg.resetLineage("n1", 1, snap)).toBe(false);
		expect(await reg.projectedText("n1")).toBe("bc\n");
		expect(await reg.generation("n1")).toBe(0);
		await reg.destroyAll();
	});
});

// --- recovery against a server model ----------------------------------------

/** What CrdtCompaction does: generation 0 lineage `s0` is archived, generation
 *  1 is a fresh doc of the same text. `rebase` merges the client's whole doc
 *  into the archive (exact: same lineage) and three-way merges the unsynced
 *  difference onto the current text. */
function compactedServer(s0: Y.Doc) {
	const archive = new Y.Doc();
	Y.applyUpdate(archive, Y.encodeStateAsUpdate(s0));
	const current = serverDoc(textOf(s0), 4242);
	const state = { gen: 1, rebases: 0 };
	const writeText = (to: string) => {
		const t = current.getText(CONTENT_KEY);
		current.transact(() => {
			t.delete(0, t.length);
			t.insert(0, to);
		});
	};
	return {
		state,
		current,
		archive,
		rebase: async (_id: string, gen: number, b64: string) => {
			state.rebases++;
			if (gen >= state.gen)
				throw new Error(`request failed: {"reason":"lineage_current","gen":${state.gen}}`);
			const scratch = new Y.Doc();
			Y.applyUpdate(scratch, Y.encodeStateAsUpdate(archive));
			const base = textOf(scratch);
			Y.applyUpdate(scratch, fromB64(b64));
			const ours = textOf(scratch);
			if (ours === base) return { gen: state.gen, outcome: "unchanged" };
			const merged = merge3(base, ours, textOf(current));
			writeText(merged.text);
			Y.applyUpdate(archive, fromB64(b64));
			return { gen: state.gen, outcome: "rebased" };
		},
		adoptState: async () => ({ b64: toB64(Y.encodeStateAsUpdate(current)), gen: state.gen }),
		writeText,
	};
}

function recoveryDeps(
	reg: ProviderRegistry,
	server: ReturnType<typeof compactedServer>,
	over: Partial<LineageRecoveryDeps> = {},
) {
	const events: string[] = [];
	const copies: string[] = [];
	const deps: LineageRecoveryDeps = {
		registry: reg,
		captureDrift: async () => {
			events.push("drift");
		},
		rebase: async (id, gen, b64) => {
			events.push(`rebase:${gen}`);
			return server.rebase(id, gen, b64);
		},
		readAdoptState: async () => server.adoptState(),
		keepConflictCopy: async (_id, text) => {
			events.push("copy");
			copies.push(text);
			return true;
		},
		prepareReset: async () => {
			events.push("prepare");
		},
		afterReset: async (id, gen) => {
			events.push(`adopt:${gen}`);
			const s = await server.adoptState();
			await reg.applyRemoteUpdate(id, fromB64(s.b64), s.gen);
		},
		rehandshake: () => {
			events.push("rehandshake");
		},
		sleep: async () => {
			events.push("sleep");
		},
		...over,
	};
	return { deps, events, copies };
}

/** A device that synced "alpha\n" on generation 0, then edited offline. */
async function offlineDevice() {
	const { reg } = device();
	const s0 = serverDoc("alpha\n", 7);
	await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(s0), 0);
	const t = (await reg.getDoc("n1")).getText(CONTENT_KEY);
	t.insert("alpha".length, " beta"); // offline edit, never delivered
	return { reg, s0 };
}

const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe("LineageRecovery", () => {
	test("an offline edit made before compaction lands exactly once", async () => {
		const { reg, s0 } = await offlineDevice();
		const server = compactedServer(s0);
		server.writeText(`gamma\n${textOf(server.current)}`); // an MCP edit after compaction

		// Without the protocol: the old doc merged into the new lineage doubles.
		const naive = new Y.Doc();
		Y.applyUpdate(naive, Y.encodeStateAsUpdate(server.current));
		Y.applyUpdate(naive, await reg.encodeStateAsUpdate("n1"));
		expect(count(textOf(naive), "alpha")).toBe(2);

		const { deps, events } = recoveryDeps(reg, server);
		await new LineageRecovery(deps).recover("n1", 1);

		expect(events).toEqual(["drift", "rebase:0", "prepare", "adopt:1"]);
		expect(textOf(server.current)).toBe("gamma\nalpha beta\n");
		expect(await reg.projectedText("n1")).toBe("gamma\nalpha beta\n");
		expect(count(await reg.projectedText("n1"), "beta")).toBe(1);
		expect(await reg.generation("n1")).toBe(1);
		expect(reg.removedIds.has("n1")).toBe(false);

		// A retry (or a second device holding the same ops) changes nothing.
		const b64 = toB64(Y.encodeStateAsUpdate(s0));
		expect((await server.rebase("n1", 0, b64)).outcome).toBe("unchanged");
		await reg.destroyAll();
	});

	test("busy retries with backoff and never drops the doc meanwhile", async () => {
		const { reg, s0 } = await offlineDevice();
		const server = compactedServer(s0);
		let calls = 0;
		const seen: Array<{ gen: number; text: string }> = [];
		const { deps, events } = recoveryDeps(reg, server, {
			rebase: async (id, gen, b64) => {
				seen.push({ gen: await reg.generation(id), text: await reg.projectedText(id) });
				if (++calls <= 2) throw new Error('request failed: {"reason":"busy"}');
				return server.rebase(id, gen, b64);
			},
		});
		await new LineageRecovery(deps).recover("n1", 1);
		expect(events.filter((e) => e === "sleep")).toHaveLength(2);
		expect(seen.slice(0, 3)).toEqual(Array(3).fill({ gen: 0, text: "alpha beta\n" }));
		expect(await reg.projectedText("n1")).toBe("alpha beta\n");
		expect(await reg.generation("n1")).toBe(1);
		await reg.destroyAll();
	});

	test("rebase that keeps failing leaves the doc and its gen untouched", async () => {
		const { reg, s0 } = await offlineDevice();
		const server = compactedServer(s0);
		const { deps, events } = recoveryDeps(reg, server, {
			rebase: async () => {
				throw new Error('request failed: {"reason":"rate_limited"}');
			},
		});
		await new LineageRecovery(deps).recover("n1", 1);
		expect(events).not.toContain("prepare");
		expect(await reg.projectedText("n1")).toBe("alpha beta\n");
		expect(await reg.generation("n1")).toBe(0);
		await reg.destroyAll();
	});

	test("lineage_expired keeps a conflict copy when local text differs, then adopts", async () => {
		const { reg, s0 } = await offlineDevice();
		const server = compactedServer(s0);
		const { deps, events, copies } = recoveryDeps(reg, server, {
			rebase: async () => {
				throw new Error(
					'request failed: {"reason":"lineage_expired","gen":1,"doc_id":"n1"}',
				);
			},
		});
		await new LineageRecovery(deps).recover("n1", 1);
		expect(copies).toEqual(["alpha beta\n"]);
		expect(events.indexOf("copy")).toBeLessThan(events.indexOf("adopt:1"));
		expect(await reg.projectedText("n1")).toBe("alpha\n");
		expect(await reg.generation("n1")).toBe(1);
		await reg.destroyAll();
	});

	test("lineage_expired with the same text adopts without a copy", async () => {
		const { reg } = device();
		const s0 = serverDoc("alpha\n", 7);
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(s0), 0);
		const server = compactedServer(s0);
		const { deps, copies } = recoveryDeps(reg, server, {
			rebase: async () => {
				throw new Error('request failed: {"reason":"lineage_expired","gen":1}');
			},
		});
		await new LineageRecovery(deps).recover("n1", 1);
		expect(copies).toEqual([]);
		expect(await reg.projectedText("n1")).toBe("alpha\n");
		await reg.destroyAll();
	});

	test("a failed conflict copy keeps the doc (never a silent drop)", async () => {
		const { reg, s0 } = await offlineDevice();
		const server = compactedServer(s0);
		const { deps, events } = recoveryDeps(reg, server, {
			rebase: async () => {
				throw new Error('request failed: {"reason":"lineage_expired","gen":1}');
			},
			keepConflictCopy: async () => false,
		});
		await new LineageRecovery(deps).recover("n1", 1);
		expect(events).not.toContain("prepare");
		expect(await reg.projectedText("n1")).toBe("alpha beta\n");
		expect(await reg.generation("n1")).toBe(0);
		await reg.destroyAll();
	});

	test("lineage_current records the gen and keeps the doc, no copy", async () => {
		const { reg, s0 } = await offlineDevice();
		const server = compactedServer(s0);
		const { deps, events, copies } = recoveryDeps(reg, server, {
			rebase: async () => {
				throw new Error('request failed: {"reason":"lineage_current","gen":1}');
			},
		});
		await new LineageRecovery(deps).recover("n1", 1);
		expect(events).toEqual(["drift", "rehandshake"]);
		expect(copies).toEqual([]);
		expect(await reg.projectedText("n1")).toBe("alpha beta\n");
		expect(await reg.generation("n1")).toBe(1);
		await reg.destroyAll();
	});

	test("an edit after the rebase is rebased again before the doc is dropped", async () => {
		const { reg, s0 } = await offlineDevice();
		const server = compactedServer(s0);
		let first = true;
		const { deps } = recoveryDeps(reg, server, {
			prepareReset: async () => {
				if (!first) return;
				first = false;
				(await reg.getDoc("n1")).getText(CONTENT_KEY).insert(0, "late ");
			},
		});
		await new LineageRecovery(deps).recover("n1", 1);
		expect(server.state.rebases).toBe(2);
		expect(await reg.projectedText("n1")).toBe("late alpha beta\n");
		await reg.destroyAll();
	});

	test("single-flight per note", async () => {
		const { reg, s0 } = await offlineDevice();
		const server = compactedServer(s0);
		const { deps } = recoveryDeps(reg, server);
		const rec = new LineageRecovery(deps);
		await Promise.all([rec.recover("n1", 1), rec.recover("n1", 1)]);
		expect(server.state.rebases).toBe(1);
		await reg.destroyAll();
	});
});

// --- fan-out on the vault channel -------------------------------------------

describe("note_yjs_update_gen", () => {
	function engineWith(localGen: number) {
		const applied: number[] = [];
		const ahead: number[] = [];
		const crdt = {
			generation: async () => localGen,
			noteLineageMismatch: (_id: string, g: number) => ahead.push(g),
			applyRemoteUpdate: async (_id: string, _u: Uint8Array, g: number) => {
				applied.push(g);
				return true;
			},
			closeDoc: () => {},
		};
		const app = {
			vault: {
				configDir: ".obsidian",
				getFileByPath: mock().mockReturnValue(null),
				getAbstractFileByPath: mock().mockReturnValue(null),
				cachedRead: mock().mockResolvedValue(""),
			},
			fileManager: { trashFile: mock().mockResolvedValue(undefined) },
			workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
		} as never;
		const e = new SyncEngine(
			app,
			{} as unknown as EngramApi,
			{ ...DEFAULT_SETTINGS, debounceMs: 1 },
			mock().mockResolvedValue(undefined),
		);
		e.setCrdtManager(crdt as never);
		e.setReady();
		const map = new NoteIdMap();
		map.set("a.md", "id-a");
		e.setNoteIdMap(map);
		e.setLiveBoundCheck(() => false);
		return { e, applied, ahead };
	}

	test("applied only when the gen matches the local doc", async () => {
		const { e, applied, ahead } = engineWith(1);
		expect(await e.applyPushedNoteUpdate("id-a", new Uint8Array([1]), "h", 1)).toBe("applied");
		expect(await e.applyPushedNoteUpdate("id-a", new Uint8Array([1]), "h", 0)).toBe("deferred");
		expect(applied).toEqual([1]);
		expect(ahead).toEqual([0]);
	});

	test("a higher gen is dropped and starts recovery", async () => {
		const { e, applied, ahead } = engineWith(0);
		expect(await e.applyPushedNoteUpdate("id-a", new Uint8Array([1]), "h", 2)).toBe("deferred");
		expect(applied).toEqual([]);
		expect(ahead).toEqual([2]);
	});
});

describe("live binding", () => {
	test("re-attaches when the doc's generation changes under the same id", () => {
		const c = {};
		const bound = { path: "a.md", noteId: "n1", coordinator: c, gen: 0 };
		expect(needsReattach(bound, "a.md", "n1", c, 0)).toBe(false);
		expect(needsReattach(bound, "a.md", "n1", c, 1)).toBe(true);
	});
});

// --- the open editor across a lineage reset ----------------------------------

/** Enough of EditorView for the binding: a real CM6 state, dispatch -> update(). */
function boundEditor(path: string, initial: string) {
	let binding: LiveBindingValue | null = null;
	const ed: any = { composing: false };
	const info = { file: { path }, editor: { cm: ed } };
	let state = EditorState.create({ doc: initial });
	Object.defineProperty(ed, "state", {
		get: () =>
			new Proxy(state, {
				get: (t, k) => (k === "field" ? () => info : Reflect.get(t, k, t)),
			}),
	});
	ed.dispatch = (spec: TransactionSpec) => {
		const tr = state.update(spec);
		const startState = state;
		state = tr.state;
		binding?.update({
			docChanged: tr.docChanged,
			transactions: [tr],
			state,
			startState,
		} as any);
	};
	ed.type = (at: number, s: string) =>
		ed.dispatch({ changes: { from: at, insert: s }, userEvent: "input.type" });
	ed.text = () => state.doc.toString();
	return { ed, bind: (b: LiveBindingValue) => (binding = b) };
}

function coordinatorFor(reg: ProviderRegistry, path: string, id: string) {
	setLiveBindingCoordinator({
		resolveId: (p) => (p === path ? id : p),
		residentText: (n) => reg.residentText(n),
		generation: (n) => reg.generationSync(n),
		enroll: () => {},
		onBind: () => {},
		onRelease: () => {},
		awaitsServer: (n) => reg.awaitsServerState(n),
		onLoadGateOpen: (n, cb) => reg.onLoadGateOpen(n, cb),
		loadMergeBase: async () => null,
		keepConflictCopy: async () => true,
		restoreLocalText: async () => {},
	});
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("live binding across a lineage reset", () => {
	afterEach(() => setLiveBindingCoordinator(null));

	/** A device bound to gen-0 "alpha\n", recovering onto the compacted gen 1.
	 *  `typeAt` fires one keystroke at a point inside the reset. */
	async function recoverWhileTyping(typeAt: "doc-dropped" | "new-doc-before-rebind") {
		const { reg } = device();
		const s0 = serverDoc("alpha\n", 7);
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(s0), 0);
		coordinatorFor(reg, "a.md", "n1");
		const { ed, bind } = boundEditor("a.md", "alpha\n");
		const binding = new LiveBindingValue(ed);
		bind(binding);
		await settle(); // reconcile: noop, live

		const server = compactedServer(s0);
		const oldDoc = await reg.getDoc("n1");
		const registry = {
			generation: (n: string) => reg.generation(n),
			encodeLineage: (n: string) => reg.encodeLineage(n),
			previewUpdate: (n: string, u: Uint8Array) => reg.previewUpdate(n, u),
			setGeneration: (n: string, g: number) => reg.setGeneration(n, g),
			resetLineage: async (n: string, g: number, snap: Uint8Array) => {
				const reset = reg.resetLineage(n, g, snap);
				if (typeAt === "doc-dropped") {
					// The old doc is gone; the new one does not exist yet.
					for (let i = 0; i < 50 && !oldDoc.isDestroyed; i++) await Promise.resolve();
					expect(oldDoc.isDestroyed).toBe(true);
					ed.type(0, "X");
				}
				return reset;
			},
		};
		const { deps } = recoveryDeps(reg, server, {
			registry: registry as never,
			afterReset: async (id) => {
				if (typeAt === "new-doc-before-rebind") ed.type(0, "X");
				queueMicrotask(() => ed.dispatch({})); // CrdtLiveViews.rebindPath
				const s = await server.adoptState();
				await reg.applyRemoteUpdate(id, fromB64(s.b64), s.gen);
			},
		});
		await new LineageRecovery(deps).recover("n1", 1);
		await settle();
		expect(await reg.generation("n1")).toBe(1);
		expect(ed.text()).toBe("Xalpha\n");
		expect(await reg.projectedText("n1")).toBe("Xalpha\n");
		binding.destroy();
		await reg.destroyAll();
	}

	test("a keystroke while the old doc is dropped reaches the new doc", async () => {
		await recoverWhileTyping("doc-dropped");
	});

	test("a keystroke before the editor re-attaches reaches the new doc", async () => {
		await recoverWhileTyping("new-doc-before-rebind");
	});
});

// --- a server restored from a backup taken before a compaction ---------------

describe("server generation goes down (database restore)", () => {
	/** A device that adopted gen 1 (lineage `s1`, rebuilt from `s0`), then
	 *  edited offline. */
	async function adoptedDevice() {
		const { reg } = device();
		const s0 = serverDoc("alpha\n", 7);
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(s0), 0);
		const snap = (await reg.encodeLineage("n1")).snapshot;
		expect(await reg.resetLineage("n1", 1, snap)).toBe(true);
		const s1 = serverDoc("alpha\n", 4242);
		expect(await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(s1), 1)).toBe(true);
		(await reg.getDoc("n1")).getText(CONTENT_KEY).insert("alpha".length, " beta");
		return { reg, s0 };
	}

	/** The restored server: the note is back at gen 0, lineage `s0`, and has
	 *  no record of gen 1. */
	function restoredServer(s0: Y.Doc) {
		const state = { rebases: 0, reads: 0 };
		return {
			state,
			rebase: async () => {
				state.rebases++;
				throw new Error('request failed: {"reason":"lineage_current","gen":0}');
			},
			adoptState: async () => {
				state.reads++;
				return { b64: toB64(Y.encodeStateAsUpdate(s0)), gen: 0 };
			},
		};
	}

	test("keeps the local text as a copy and adopts the server's lineage, unmerged", async () => {
		const { reg, s0 } = await adoptedDevice();
		const server = restoredServer(s0);
		const { deps, events, copies } = recoveryDeps(reg, server as never);
		// The hint: a gen-0 frame, or a room_unavailable naming gen 0.
		await new LineageRecovery(deps).recover("n1", 0);

		expect(server.state.rebases).toBe(0); // nothing to rebase onto
		expect(copies).toEqual(["alpha beta\n"]);
		expect(events).toEqual(["drift", "copy", "prepare", "adopt:0"]);
		expect(await reg.generation("n1")).toBe(0);
		// The server's lineage alone: no byte of the gen-1 doc met it.
		expect(await reg.projectedText("n1")).toBe("alpha\n");
		expect(reg.removedIds.has("n1")).toBe(false);
		await reg.destroyAll();
	});

	test("same text: adopts without a conflict copy", async () => {
		const { reg } = device();
		const s0 = serverDoc("alpha\n", 7);
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(s0), 0);
		const snap = (await reg.encodeLineage("n1")).snapshot;
		await reg.resetLineage("n1", 1, snap);
		await reg.applyRemoteUpdate("n1", Y.encodeStateAsUpdate(serverDoc("alpha\n", 4242)), 1);
		const { deps, copies } = recoveryDeps(reg, restoredServer(s0) as never);
		await new LineageRecovery(deps).recover("n1", 0);
		expect(copies).toEqual([]);
		expect(await reg.generation("n1")).toBe(0);
		expect(await reg.projectedText("n1")).toBe("alpha\n");
		await reg.destroyAll();
	});

	test("a late older frame on a current server touches nothing", async () => {
		const { reg, s0 } = await adoptedDevice();
		const server = compactedServer(s0); // the row is at gen 1, like this doc
		const { deps, events } = recoveryDeps(reg, server);
		await new LineageRecovery(deps).recover("n1", 0);
		expect(events).toEqual([]);
		expect(await reg.generation("n1")).toBe(1);
		expect(await reg.projectedText("n1")).toBe("alpha beta\n");
		await reg.destroyAll();
	});

	test("a room_unavailable naming a gen reaches recovery; one without does not", async () => {
		const { channel, ws } = await joinedChannel();
		const seen: unknown[] = [];
		channel.onLineageStale = (id, g) => seen.push([id, g]);
		for (const [id, extra] of [
			["n1", { gen: 0 }],
			["n2", {}],
		] as const) {
			channel.sendCrdt(id, "AAAA", 1);
			const msg = lastFrame(ws);
			const response = { reason: "room_unavailable", doc_id: id, ...extra };
			push(ws, [msg[0], msg[1], "crdt:u1:v1", "phx_reply", { status: "error", response }]);
		}
		expect(seen).toEqual([["n1", 0]]);
	});
});
