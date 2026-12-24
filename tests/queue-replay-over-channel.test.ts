/**
 * A queued note edit is replayed the way a live edit goes: over the channel.
 *
 * The drain used to POST the whole body over HTTP. An edit made offline could
 * then overwrite, or double, what other devices wrote meanwhile (Engram#2489).
 * HTTP stays for what the channel cannot carry: notes over 4 MB, attachments.
 */
import { describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { CRDT_HEAD_CREATED, MAX_CRDT_NOTE_BYTES, SyncEngine } from "../src/sync";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS } from "../src/types";

function setup(opts: { path?: string; body?: string; known?: boolean; live?: boolean } = {}) {
	const path = opts.path ?? "Notes/a.md";
	const file = new TFile(path, 1000);
	const state = { live: opts.live ?? true, body: opts.body ?? "edited offline" };
	const pushNote = mock(async () => ({
		note: { id: "n1", path, version: 2, content_hash: "h" },
	}));
	const applyLocalEdit = mock(async (_id: string, content: string) => content as string | null);
	// The server refuses the create; the op queue then owns the retry.
	const create = mock(async () => {
		throw new Error("timeout");
	});
	const pending = new Set<string>();
	const enqueue = mock((op: { docId: string }) => void pending.add(op.docId));
	const app = {
		vault: {
			configDir: ".obsidian",
			cachedRead: mock(async () => state.body),
			getFiles: () => [file],
			getFileByPath: (p: string) => (p === path ? file : null),
			getAbstractFileByPath: (p: string) => (p === path ? file : null),
			getName: () => "Test Vault",
		},
		fileManager: { trashFile: mock(async () => {}) },
		workspace: { getActiveViewOfType: () => null },
	} as any;
	const engine = new SyncEngine(
		app,
		{
			pushNote,
			health: mock().mockResolvedValue(true),
			ping: mock().mockResolvedValue({ ok: true }),
			getRateLimit: mock().mockResolvedValue(0),
		} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1, vaultId: "v1" } as any,
		mock().mockResolvedValue(undefined),
		new ManualTimeProvider(0),
	);
	const ids = new NoteIdMap();
	ids.set(path, "n1");
	engine.setCrdtPorts({
		noteIdMap: ids,
		manager: { applyLocalEdit } as any,
		create: create as any,
		enqueue: enqueue as any,
		live: () => state.live,
	} as any);
	(engine as any).crdtHasPendingOp = (id: string) => pending.has(id);
	if (opts.known ?? true) engine.setCrdtHead(path, CRDT_HEAD_CREATED);
	engine.setReady();
	const queue = (over = {}) =>
		engine.queue.enqueue({
			path,
			action: "upsert",
			kind: "note",
			mtime: 1,
			timestamp: 1,
			vaultId: "v1",
			...over,
		});
	return { engine, state, queue, pushNote, applyLocalEdit, create, pending };
}

describe("a queued note edit", () => {
	test("goes over the channel, never over HTTP", async () => {
		const h = setup();
		await h.queue();
		await h.engine.flushQueue();
		expect(h.applyLocalEdit.mock.calls[0]?.slice(0, 2)).toEqual(["n1", "edited offline"]);
		expect(h.pushNote).not.toHaveBeenCalled();
		expect(h.engine.queue.size).toBe(0);
	});

	test("sends what is on disk now, not an old saved copy", async () => {
		const h = setup();
		await h.queue({ content: "saved by an old version" });
		await h.engine.flushQueue();
		expect(h.applyLocalEdit.mock.calls[0]?.[1]).toBe("edited offline");
		expect(h.pushNote).not.toHaveBeenCalled();
	});

	test("waits in the queue while the channel is down, then goes", async () => {
		const h = setup({ live: false });
		await h.queue();
		await h.engine.flushQueue();
		expect(h.engine.queue.size).toBe(1);
		expect(h.pushNote).not.toHaveBeenCalled();

		h.state.live = true;
		await h.engine.flushQueue();
		expect(h.applyLocalEdit).toHaveBeenCalledTimes(1);
		expect(h.engine.queue.size).toBe(0);
	});

	test("an edit queued while it is being sent is kept", async () => {
		const h = setup();
		h.applyLocalEdit.mockImplementationOnce(async (_id, content) => {
			await h.queue({ timestamp: 2 });
			h.state.live = false;
			return content;
		});
		await h.queue();
		await h.engine.flushQueue();
		expect(h.engine.queue.size).toBe(1);
	});

	test("a new note whose create fails is left to the op queue, once", async () => {
		const h = setup({ known: false });
		await h.queue();
		await h.engine.flushQueue();
		await h.engine.flushQueue();
		expect(h.create).toHaveBeenCalledTimes(1);
		expect(h.pending.has("n1")).toBe(true);
		expect(h.pushNote).not.toHaveBeenCalled();
		expect(h.engine.queue.size).toBe(0);
	});

	test("a note too big for the channel still goes over HTTP", async () => {
		const h = setup({ body: "x".repeat(MAX_CRDT_NOTE_BYTES + 1) });
		await h.queue();
		await h.engine.flushQueue();
		expect(h.pushNote).toHaveBeenCalledTimes(1);
		expect(h.engine.queue.size).toBe(0);
	});
});
