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
import { NotesCapGate } from "../src/crdt-op-dispatch";
import { CRDT_HEAD_CREATED, MAX_CRDT_NOTE_BYTES, SyncEngine } from "../src/sync";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS } from "../src/types";

interface SetupOpts {
	paths?: string[];
	body?: string;
	known?: boolean;
	live?: boolean;
	/** What the server refuses a create with. */
	createError?: string;
	/** Wire the shared create backoff. */
	gate?: boolean;
}

function setup(opts: SetupOpts = {}) {
	const paths = opts.paths ?? ["Notes/a.md"];
	const path = paths[0]!;
	const files = new Map(paths.map((p) => [p, new TFile(p, 1000)]));
	const file = files.get(path)!;
	const state = { live: opts.live ?? true, body: opts.body ?? "edited offline" };
	const pushNote = mock(async () => ({
		note: { id: "n1", path, version: 2, content_hash: "h" },
	}));
	const applyLocalEdit = mock(async (_id: string, content: string) => content as string | null);
	// The server refuses the create; the op queue then owns the retry.
	const create = mock(async () => {
		throw new Error(opts.createError ?? "timeout");
	});
	const pending = new Set<string>();
	/** Text of each file the engine made: the conflict copies. */
	const copies: string[] = [];
	const enqueue = mock((op: { docId: string }) => void pending.add(op.docId));
	const app = {
		vault: {
			configDir: ".obsidian",
			cachedRead: mock(async () => state.body),
			getFiles: () => [...files.values()],
			getFileByPath: (p: string) => files.get(p) ?? null,
			getAbstractFileByPath: (p: string) => files.get(p) ?? null,
			getName: () => "Test Vault",
			create: mock(async (p: string, text: string) => {
				const made = new TFile(p, 1000);
				files.set(p, made);
				copies.push(text);
				return made;
			}),
			createFolder: mock(async () => undefined),
		},
		fileManager: { trashFile: mock(async (f: TFile) => void files.delete(f.path)) },
		workspace: { getActiveViewOfType: () => null },
	} as any;
	const time = new ManualTimeProvider(0);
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
		time,
	);
	const ids = new NoteIdMap();
	for (const [i, p] of paths.entries()) ids.set(p, `n${i + 1}`);
	engine.setCrdtPorts({
		noteIdMap: ids,
		manager: { applyLocalEdit } as any,
		create: create as any,
		enqueue: enqueue as any,
		live: () => state.live,
		...(opts.gate ? { capGate: new NotesCapGate(() => 0) } : {}),
	} as any);
	(engine as any).crdtHasPendingOp = (id: string) => pending.has(id);
	if (opts.known ?? true) for (const p of paths) engine.setCrdtHead(p, CRDT_HEAD_CREATED);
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
	/** A live save of the same note. */
	const liveSave = (): Promise<boolean> => (engine as any).pushFile(file);
	const flushes = async (n: number) => {
		for (let i = 0; i < n; i++) await engine.flushQueue();
	};
	return {
		engine,
		ids,
		state,
		time,
		path,
		paths,
		queue,
		liveSave,
		flushes,
		pushNote,
		applyLocalEdit,
		create,
		pending,
		copies,
	};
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

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("a queued note edit leaves the queue exactly when it is safe", () => {
	test("its text already went live", async () => {
		const h = setup();
		await h.queue();
		expect(await h.liveSave()).toBe(true);
		await h.flushes(2);
		expect(h.applyLocalEdit).toHaveBeenCalledTimes(1); // identical text is not sent twice
		expect(h.engine.queue.size).toBe(0);
	});

	test("a live save was still running when the drain reached it", async () => {
		const h = setup();
		let finish!: () => void;
		const held = new Promise<void>((r) => {
			finish = r;
		});
		h.applyLocalEdit.mockImplementationOnce(async (_id, content) => {
			await held;
			return content;
		});
		await h.queue();
		const save = h.liveSave();
		await tick(5);
		await h.engine.flushQueue();
		expect(h.engine.queue.size).toBe(1);
		finish();
		await save;
		await h.flushes(2);
		expect(h.engine.queue.size).toBe(0);
	});

	test("so a later undelivered edit gets its own record", async () => {
		const h = setup();
		await h.queue();
		await h.liveSave();
		await h.engine.flushQueue();
		h.engine.recordUndeliveredCrdtEdit("n1");
		await tick(5);
		expect(h.engine.queue.all().some((e) => e.crdt)).toBe(true);
	});

	test("not while the load gate holds the edit", async () => {
		const h = setup();
		h.applyLocalEdit.mockImplementation(async () => null);
		await h.queue();
		await h.engine.flushQueue();
		expect(h.engine.queue.size).toBe(1);

		h.applyLocalEdit.mockImplementation(async (_id, content) => content);
		await h.engine.flushQueue();
		expect(h.engine.queue.size).toBe(0);
	});

	test("not when a forced push was held, though the text is the synced one", async () => {
		const h = setup();
		await h.liveSave();
		h.applyLocalEdit.mockClear();
		(h.engine as any).pushing.add(h.path); // another push of this file runs
		await h.queue({ forced: true });
		await h.engine.flushQueue();
		expect(h.engine.queue.size).toBe(1);

		(h.engine as any).pushing.delete(h.path);
		await h.engine.flushQueue();
		expect(h.applyLocalEdit).toHaveBeenCalledTimes(1);
		expect(h.engine.queue.size).toBe(0);
	});

	test("its name is taken: parked for the user, not queued", async () => {
		const h = setup({ known: false, createError: 'request failed: {"reason":"id_conflict"}' });
		await h.queue();
		await h.flushes(3);
		expect(h.create).toHaveBeenCalledTimes(1);
		expect(h.engine.issues.get(h.path)?.category).toBe("name_taken");
		expect(h.engine.queue.size).toBe(0);
	});

	test("the note was deleted on another device", async () => {
		const h = setup({
			known: false,
			createError: 'request failed: {"reason":"recently_deleted"}',
		});
		h.ids.release(h.path);
		await h.queue();
		await h.flushes(3);
		expect(h.engine.queue.size).toBe(0);
		// The server never had this edit, so the trash is not its only place.
		expect(h.copies).toEqual(["edited offline"]);
		expect(h.engine.issues.get(h.path)).toBeUndefined();
	});

	test("its push keeps throwing: given up after the retry cap", async () => {
		const h = setup();
		h.applyLocalEdit.mockImplementation(async () => {
			throw new Error("IndexedDB is gone");
		});
		await h.queue();
		await h.engine.flushQueue();
		for (let i = 0; i < 600; i++) {
			h.time.advance(1000);
			await tick();
		}
		expect(h.applyLocalEdit.mock.calls.length).toBeLessThanOrEqual(6);
		expect(h.engine.issues.get(h.path)).toBeDefined();
	});

	test("a failing server is asked for one create, not one per queued note", async () => {
		const paths = Array.from({ length: 30 }, (_, i) => `N/n${i}.md`);
		const h = setup({ known: false, gate: true, paths });
		for (const p of paths) await h.queue({ path: p });
		await h.engine.flushQueue();
		expect(h.create.mock.calls.length).toBeLessThanOrEqual(2);
	});

	test("retry-all clears the issue of a note that is in sync", async () => {
		const h = setup();
		await h.liveSave();
		h.engine.issues.record({
			path: h.path,
			kind: "note",
			category: "server",
			message: "x",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 5,
		});
		await h.engine.retryFailedNow();
		expect(h.engine.issues.get(h.path)).toBeUndefined();
	});

	test("a vault switch during the send stamps nothing in the new vault", async () => {
		const h = setup();
		h.applyLocalEdit.mockImplementation(async (_id, content) => {
			(h.engine as any).settings.vaultId = "v2";
			await h.engine.resetForVaultChange();
			return content;
		});
		await h.queue();
		await h.engine.flushQueue();
		expect((h.engine as any).syncState.get(h.path)).toBeUndefined();
	});
});
