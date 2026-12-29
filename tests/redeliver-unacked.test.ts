/**
 * A live `crdt_msg` has no ack. One sent on a socket that was already dead (an
 * iOS resume runs the debounced push before the channel's probe finds the
 * socket dead) went nowhere, while the echo baseline said disk was synced: the
 * sweep skipped it, catch-up saw nothing newer on the server, and the edit
 * never left the device (fuzz seed 21). Delivery is proven by an ACK, so every
 * crdt join re-sends, room-free, what the server never acked.
 *
 * Real ProviderRegistry over fake-indexeddb; the engine's ports stand in for
 * the server.
 */
import { describe, expect, mock, setDefaultTimeout, test } from "bun:test";
import "fake-indexeddb/auto";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { sha256Hex } from "../src/content-hash";
import { CONTENT_KEY } from "../src/crdt/frontmatter-codec";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { ProviderRegistry } from "../src/crdt/provider-registry";
import { fromB64 } from "../src/crdt/wire";
import { SyncEngine } from "../src/sync";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS } from "../src/types";

setDefaultTimeout(30_000); // a slow CI runner

const ID = "id-0";
const PATH = "Notes/n0.md";

const mockApp = {
	vault: {
		configDir: ".obsidian",
		read: mock().mockResolvedValue("body"),
		cachedRead: mock().mockResolvedValue("body"),
		getMarkdownFiles: mock().mockReturnValue([]),
		getFiles: mock().mockReturnValue([]),
		getAbstractFileByPath: mock().mockReturnValue(null),
		getFileByPath: mock().mockReturnValue(null),
		getName: mock().mockReturnValue("Test Vault"),
	},
	workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
} as any;

function updateOf(b64: string): Uint8Array {
	const dec = decoding.createDecoder(fromB64(b64));
	decoding.readVarUint(dec);
	decoding.readVarUint(dec);
	return decoding.readVarUint8Array(dec);
}

let prefixSeq = 0;

/** A device holding a server-synced note, with every send "succeeding" (the
 *  half-dead socket takes the frame and drops it). */
async function device(
	opts: { docUpdateFails?: boolean; failWith?: string; clock?: ManualTimeProvider } = {},
) {
	const server = new Y.Doc();
	server.getText(CONTENT_KEY).insert(0, "hello");
	const reg = new ProviderRegistry({
		ackScope: () => "https://api|vault-1",
		dbPrefix: `redeliver-${++prefixSeq}`,
		send: () => true,
		onFlushToDisk: async () => true,
	});
	await reg.applyRemoteUpdate(ID, Y.encodeStateAsUpdate(server));
	const engine = new SyncEngine(
		mockApp,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
		opts.clock,
	);
	engine.setCrdtManager(reg);
	engine.setReady();
	const map = new NoteIdMap();
	map.set(PATH, ID);
	engine.setNoteIdMap(map);
	engine.importSyncState({ [PATH]: { hash: 1, crdtHead: "h1" } });
	const enroll = mock();
	const reset = mock();
	engine.setCrdtEnrollment({ enroll, reset } as any);
	const docUpdate = mock(async (_id: string, b64: string, _updateId?: string) => {
		if (opts.docUpdateFails) throw new Error(opts.failWith ?? "doc_update_failed");
		Y.applyUpdate(server, updateOf(b64));
		return { head: "h2" };
	});
	engine.setCrdtPorts({ docUpdate });
	reg.setConnected(true);
	return { engine, reg, server, docUpdate, enroll };
}

describe("a crdt join re-sends what the server never acked", () => {
	test("an edit sent on a dead socket reaches the server, once", async () => {
		const { engine, reg, server, docUpdate } = await device();
		await reg.applyLocalEdit(ID, "hello world"); // the push that went nowhere

		await engine.selfHealSweep();

		expect(docUpdate).toHaveBeenCalledTimes(1);
		expect(server.getText(CONTENT_KEY).toString()).toBe("hello world");
		// Acked now: the next join has nothing to re-send.
		await engine.selfHealSweep();
		expect(docUpdate).toHaveBeenCalledTimes(1);
		await reg.destroyAll();
	});

	test("a doc holding only server state is not re-sent", async () => {
		const { engine, reg, docUpdate } = await device();

		await engine.selfHealSweep();

		expect(docUpdate).not.toHaveBeenCalled();
		await reg.destroyAll();
	});

	test("a failed room-free write falls back to the pooled re-handshake", async () => {
		const { engine, reg, docUpdate, enroll } = await device({ docUpdateFails: true });
		await reg.applyLocalEdit(ID, "hello world");

		await engine.selfHealSweep();

		expect(docUpdate).toHaveBeenCalledTimes(1);
		expect(enroll).toHaveBeenCalledWith(ID);
		await reg.destroyAll();
	});

	test("a note whose create is unacked is left to its create", async () => {
		const { engine, reg, docUpdate } = await device();
		(engine as any).syncState.set(PATH, { hash: 1 }); // no crdtHead: not server-known
		await reg.applyLocalEdit(ID, "hello world");

		await engine.selfHealSweep();

		expect(docUpdate).not.toHaveBeenCalled();
		await reg.destroyAll();
	});

	test("an offline engine re-sends nothing (the periodic poll calls this too)", async () => {
		const { engine, reg, docUpdate, enroll } = await device();
		await reg.applyLocalEdit(ID, "hello world");
		(engine as any).offline = true;

		await engine.selfHealSweep();

		expect(docUpdate).not.toHaveBeenCalled();
		expect(enroll).not.toHaveBeenCalled();
		await reg.destroyAll();
	});

	test("a latched crdt_doc_update opens no heal room: it is not a failed write", async () => {
		const { engine, reg, docUpdate, enroll } = await device();
		await reg.applyLocalEdit(ID, "hello world");
		(engine as any).unsupportedFrames.set("crdt_doc_update", {
			until: Date.now() + 60_000,
			latches: 1,
		});

		await engine.selfHealSweep();

		expect(docUpdate).not.toHaveBeenCalled();
		expect(enroll).not.toHaveBeenCalled();
		await reg.destroyAll();
	});

	test("a sweep re-sends at most REDELIVER_PER_SWEEP docs; the next one drains the rest", async () => {
		const { engine, reg, docUpdate } = await device();
		const map = (engine as any).noteIdMap as NoteIdMap;
		const rows: Record<string, { hash: number; crdtHead: string }> = {};
		for (let i = 1; i <= 60; i++) {
			const id = `id-${i}`;
			const path = `Notes/n${i}.md`;
			const doc = new Y.Doc();
			doc.getText(CONTENT_KEY).insert(0, "hello");
			await reg.applyRemoteUpdate(id, Y.encodeStateAsUpdate(doc));
			await reg.applyLocalEdit(id, "hello world");
			map.set(path, id);
			rows[path] = { hash: 1, crdtHead: "h1" };
		}
		engine.importSyncState({ [PATH]: { hash: 1, crdtHead: "h1" }, ...rows });

		await engine.selfHealSweep();
		expect(docUpdate).toHaveBeenCalledTimes(50);

		await engine.selfHealSweep();
		expect(docUpdate).toHaveBeenCalledTimes(60);
		await reg.destroyAll();
	});

	test("docs the sweep skips do not starve the ones after them", async () => {
		const { engine, reg, docUpdate } = await device();
		const map = (engine as any).noteIdMap as NoteIdMap;
		const rows: Record<string, { hash: number; crdtHead?: string }> = {};
		// 50 docs with unacked state but no server note (create unacked): always
		// skipped. They come first, then 10 deliverable ones.
		for (let i = 1; i <= 60; i++) {
			const id = `id-${i}`;
			const path = `Notes/n${i}.md`;
			const doc = new Y.Doc();
			doc.getText(CONTENT_KEY).insert(0, "hello");
			await reg.applyRemoteUpdate(id, Y.encodeStateAsUpdate(doc));
			await reg.applyLocalEdit(id, "hello world");
			map.set(path, id);
			rows[path] = i <= 50 ? { hash: 1 } : { hash: 1, crdtHead: "h1" };
		}
		engine.importSyncState({ [PATH]: { hash: 1, crdtHead: "h1" }, ...rows });

		await engine.selfHealSweep();

		expect(docUpdate).toHaveBeenCalledTimes(10);
		await reg.destroyAll();
	});

	test("failed writes open at most 5 heal rooms per sweep", async () => {
		const { engine, reg } = await device({ docUpdateFails: true });
		const converge = mock();
		(engine as any).socketConverge = converge;
		const map = (engine as any).noteIdMap as NoteIdMap;
		const rows: Record<string, { hash: number; crdtHead: string }> = {};
		for (let i = 1; i <= 20; i++) {
			const id = `id-${i}`;
			const path = `Notes/n${i}.md`;
			const doc = new Y.Doc();
			doc.getText(CONTENT_KEY).insert(0, "hello");
			await reg.applyRemoteUpdate(id, Y.encodeStateAsUpdate(doc));
			await reg.applyLocalEdit(id, "hello world");
			map.set(path, id);
			rows[path] = { hash: 1, crdtHead: "h1" };
		}
		engine.importSyncState({ [PATH]: { hash: 1, crdtHead: "h1" }, ...rows });

		await engine.selfHealSweep();

		expect(converge).toHaveBeenCalledTimes(5);
		for (const call of converge.mock.calls) expect(call[2]).toBe("redeliver");
		await reg.destroyAll();
	});

	test("docs that send but are never acked do not pin the head of the list", async () => {
		const { engine, reg, docUpdate } = await device();
		(reg as any).markDelivered = () => {}; // the ack never sticks
		const map = (engine as any).noteIdMap as NoteIdMap;
		const rows: Record<string, { hash: number; crdtHead: string }> = {};
		for (let i = 1; i <= 60; i++) {
			const id = `id-${i}`;
			const path = `Notes/n${i}.md`;
			const doc = new Y.Doc();
			doc.getText(CONTENT_KEY).insert(0, "hello");
			await reg.applyRemoteUpdate(id, Y.encodeStateAsUpdate(doc));
			await reg.applyLocalEdit(id, "hello world");
			map.set(path, id);
			rows[path] = { hash: 1, crdtHead: "h1" };
		}
		engine.importSyncState({ [PATH]: { hash: 1, crdtHead: "h1" }, ...rows });

		await engine.selfHealSweep();
		await engine.selfHealSweep();

		const sent = new Set(docUpdate.mock.calls.map((c) => c[0]));
		expect(sent.size).toBe(60);
		await reg.destroyAll();
	});
});

// Incident 2026-12-04: a phone reconnecting ~9 times in 10 minutes re-ran the
// re-send on every join. A sweep whose sends all died with the socket must not
// re-send the same docs on the next join seconds later; the server also gets an
// id per update so it can drop an exact repeat without opening the doc.
/** Let a timer-started (unawaited) sweep run its async sends to the end. */
async function settle(): Promise<void> {
	for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

describe("re-send under reconnect churn", () => {
	test("each re-sent update carries a content id; an identical re-send repeats it", async () => {
		const { engine, reg, docUpdate } = await device();
		await reg.applyLocalEdit(ID, "hello world");

		await engine.selfHealSweep();

		expect(docUpdate).toHaveBeenCalledTimes(1);
		const [, b64, updateId] = docUpdate.mock.calls[0];
		expect(updateId).toBe(await sha256Hex(b64));
		await reg.destroyAll();
	});

	test("a sweep that delivered nothing is not repeated by a join seconds later", async () => {
		const clock = new ManualTimeProvider(1_000_000);
		const { engine, reg, docUpdate } = await device({
			docUpdateFails: true,
			failWith: "socket closed",
			clock,
		});
		await reg.applyLocalEdit(ID, "hello world");

		await engine.selfHealSweep();
		expect(docUpdate).toHaveBeenCalledTimes(1);

		clock.advance(10_000); // the next rejoin, same unacked set
		await engine.selfHealSweep();
		expect(docUpdate).toHaveBeenCalledTimes(1);

		clock.advance(60_000); // past the cooldown: the deferred re-send runs
		await settle();
		expect(docUpdate).toHaveBeenCalledTimes(2);
		await reg.destroyAll();
	});

	// Review of PR 735: the cooldown only skipped. Sweeps run on a crdt join,
	// so when the join that hit the cooldown was the one that then stayed up,
	// nothing ever re-sent the edit: it sat on this device until the next
	// drop, hours or days on a desktop. The skip must defer, not drop.
	test("a skipped re-send runs once the cooldown ends, with no further join", async () => {
		const clock = new ManualTimeProvider(1_000_000);
		const opts = { docUpdateFails: true, failWith: "socket closed", clock };
		const { engine, reg, docUpdate } = await device(opts);
		await reg.applyLocalEdit(ID, "hello world");

		await engine.selfHealSweep(); // dies with the socket
		expect(docUpdate).toHaveBeenCalledTimes(1);

		clock.advance(10_000);
		opts.docUpdateFails = false; // this join stays up
		await engine.selfHealSweep(); // inside the cooldown: skipped
		expect(docUpdate).toHaveBeenCalledTimes(1);

		clock.advance(60_000); // no join, no other trigger
		await settle();
		expect(docUpdate).toHaveBeenCalledTimes(2);
		await reg.destroyAll();
	});

	test("a newly unacked doc is not held back by the cooldown", async () => {
		const clock = new ManualTimeProvider(1_000_000);
		const { engine, reg, docUpdate } = await device({
			docUpdateFails: true,
			failWith: "socket closed",
			clock,
		});
		await reg.applyLocalEdit(ID, "hello world");
		await engine.selfHealSweep();
		expect(docUpdate).toHaveBeenCalledTimes(1);

		const doc = new Y.Doc();
		doc.getText(CONTENT_KEY).insert(0, "hello");
		await reg.applyRemoteUpdate("id-new", Y.encodeStateAsUpdate(doc));
		await reg.applyLocalEdit("id-new", "hello there");
		((engine as any).noteIdMap as NoteIdMap).set("Notes/new.md", "id-new");
		engine.importSyncState({
			[PATH]: { hash: 1, crdtHead: "h1" },
			"Notes/new.md": { hash: 1, crdtHead: "h1" },
		});

		clock.advance(10_000);
		await engine.selfHealSweep();
		expect(docUpdate.mock.calls.map((c) => c[0])).toContain("id-new");
		await reg.destroyAll();
	});
});
