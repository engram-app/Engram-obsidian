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
import { RETRY_CAP } from "../src/issue-store";
import { CRDT_HEAD_CREATED, fnv1a, MAX_CRDT_NOTE_BYTES, SyncEngine } from "../src/sync";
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

/** What the server and the file last had in common, for `synced`. */
const SYNCED = "synced text\n";

function setup(opts: SetupOpts = {}) {
	const paths = opts.paths ?? ["Notes/a.md"];
	const path = paths[0]!;
	const files = new Map(paths.map((p) => [p, new TFile(p, 1000)]));
	const file = files.get(path)!;
	const state = { live: opts.live ?? true, body: opts.body ?? "edited offline" };
	const pushNote = mock(
		async (..._args: unknown[]): Promise<any> => ({
			note: { id: "n1", path, version: 2, content_hash: "h" },
		}),
	);
	const getNote = mock(
		async (): Promise<any> => ({
			id: "n1",
			content: SYNCED,
			content_hash: "asked",
			version: 1,
		}),
	);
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
			process: mock(async (_f: TFile, change: (now: string) => string) => {
				state.body = change(state.body);
				return state.body;
			}),
		},
		fileManager: { trashFile: mock(async (f: TFile) => void files.delete(f.path)) },
		workspace: { getActiveViewOfType: () => null },
	} as any;
	const time = new ManualTimeProvider(0);
	const engine = new SyncEngine(
		app,
		{
			pushNote,
			getNote,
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
		getNote,
		file,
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
		synced(h, "h1");
		await h.queue();
		await h.engine.flushQueue();
		expect(h.pushNote).toHaveBeenCalledTimes(1);
		expect(h.engine.queue.size).toBe(0);
	});
});

/** The note's row as a sync of `SYNCED` leaves it. */
function synced(h: ReturnType<typeof setup>, serverHash?: string): void {
	(h.engine as any).stampSyncedRow(h.path, {
		hash: fnv1a(SYNCED),
		version: 1,
		serverHash,
		crdtHead: CRDT_HEAD_CREATED,
	});
}

const HUGE = `${"x".repeat(MAX_CRDT_NOTE_BYTES)}\nmine\n`;
const refusal = (status: number) => Object.assign(new Error(`status ${status}`), { status });
const conflict = (content: string, content_hash: string) => ({
	conflict: true,
	server_note: { id: "n1", content, content_hash, version: 9 },
});

// The server refuses a save made from another text than the one it holds (409).
describe("a save over HTTP of a note the server holds (#955)", () => {
	const bases = (h: ReturnType<typeof setup>) => h.pushNote.mock.calls.map((c) => c[5]);

	test("refused, but the server's text is the last synced one: sent once more on its hash", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		h.pushNote.mockImplementationOnce(async () => conflict(SYNCED, "now"));
		expect(await h.liveSave()).toBe(true);
		expect(bases(h)).toEqual(["old", "now"]);
		expect(h.copies).toEqual([]);
		expect(h.engine.queue.size).toBe(0);
	});

	test("refused for text this device never saw: both texts are kept, nothing is sent over it", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		h.pushNote.mockImplementationOnce(async () => conflict("another device's text\n", "now"));
		await h.liveSave();
		expect(bases(h)).toEqual(["old"]);
		expect(h.copies).toEqual([HUGE]);
		expect(h.state.body).toBe("another device's text\n");
		// The file is at the server's text: no other upload.
		await h.liveSave();
		expect(h.pushNote).toHaveBeenCalledTimes(1);
	});

	test("the edits do not meet: merged, sent once more, no copy", async () => {
		const h = setup({ body: `${HUGE}a\nb\nc\nd\nmy end\n` });
		(h.engine as any).baseStore = {
			get: () => ({ content: `${HUGE}a\nb\nc\nd\n` }),
			set: () => undefined,
		};
		synced(h, "old");
		(h.engine as any).patchSyncedRow(h.path, { hash: fnv1a(`${HUGE}a\nb\nc\nd\n`) });
		h.pushNote.mockImplementationOnce(async () =>
			conflict(`their top\n${HUGE}a\nb\nc\nd\n`, "now"),
		);
		expect(await h.liveSave()).toBe(true);
		expect(bases(h)).toEqual(["old", "now"]);
		const merged = `their top\n${HUGE}a\nb\nc\nd\nmy end\n`;
		expect(h.pushNote.mock.calls[1]?.[1] === merged).toBe(true);
		expect(h.state.body === merged).toBe(true);
		expect(h.copies).toEqual([]);
	});

	test("no base known: the server's text is asked for, never written over blind", async () => {
		const h = setup({ body: HUGE });
		synced(h);
		expect(await h.liveSave()).toBe(true);
		expect(h.getNote).toHaveBeenCalledTimes(1);
		expect(bases(h)).toEqual(["asked"]);
	});

	// Saves go by path, and another device can have given the name to another note.
	const other = { content: "# Y\na\nb\nc\nd\n", content_hash: "y" };
	for (const [what, held] of [
		["another note", { id: "another-note", ...other }],
		["no id", other],
	] as const) {
		test(`the conflict names ${what}: nothing is merged, copied or sent`, async () => {
			const base = "# X\na\nb\nc\nd\n";
			const h = setup({ body: base + HUGE });
			(h.engine as any).baseStore = { get: () => ({ content: base }), set: () => undefined };
			synced(h, "old");
			(h.engine as any).patchSyncedRow(h.path, { hash: fnv1a(base) });
			h.pushNote.mockImplementationOnce(async () => ({ conflict: true, server_note: held }));
			expect(await h.liveSave()).toBe(false);
			expect(bases(h)).toEqual(["old"]);
			expect(h.state.body === base + HUGE).toBe(true);
			expect(h.copies).toEqual([]);
			expect(h.engine.queue.all().map((e) => e.noteId)).toEqual(["n1"]);
		});

		test(`no base known and the path answers with ${what}: nothing is sent`, async () => {
			const h = setup({ body: HUGE });
			synced(h);
			h.getNote.mockImplementationOnce(async () => held);
			expect(await h.liveSave()).toBe(false);
			expect(h.pushNote).not.toHaveBeenCalled();
			expect(h.copies).toEqual([]);
			expect(h.engine.queue.size).toBe(1);
		});
	}

	test("another note with the same text took it: not counted as this note's save", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		h.pushNote.mockImplementationOnce(async () => ({
			note: { id: "another-note", path: h.path, version: 2, content_hash: "y2" },
		}));
		expect(await h.liveSave()).toBe(false);
		const row = (h.engine as any).syncState.get(h.path);
		expect([row.hash, row.serverHash, row.docBehind]).toEqual([
			fnv1a(SYNCED),
			"old",
			undefined,
		]);
		expect(h.ids.get(h.path)).toBe("n1");
		expect(h.engine.queue.all().map((e) => e.noteId)).toEqual(["n1"]);
	});

	test("a queued one follows its note when another note has its old name", async () => {
		const h = setup({ body: HUGE, paths: ["Notes/a.md", "Notes/moved.md"] });
		synced(h, "old");
		h.ids.set("Notes/moved.md", "n1");
		h.ids.set(h.path, "n2");
		await h.queue({ noteId: "n1" });
		await h.engine.flushQueue();
		expect(h.pushNote).not.toHaveBeenCalled();
		expect(h.engine.queue.all().map((e) => [e.path, e.noteId])).toEqual([
			["Notes/moved.md", "n1"],
		]);
	});

	test("the server had nothing to change: the doc that has the text is not behind", async () => {
		for (const [doc, behind] of [
			[HUGE, undefined],
			["older\n", true],
		] as const) {
			const h = setup({ body: HUGE });
			synced(h, "old");
			Object.assign((h.engine as any).crdt, {
				hasDoc: () => true,
				hasHistory: async () => true,
				projectedText: async () => doc,
			});
			expect(await h.liveSave()).toBe(true);
			expect((h.engine as any).syncState.get(h.path).docBehind).toBe(behind);
		}
	});

	test("the doc's first load during the save does not count as having it", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		let during: unknown[] = [];
		h.pushNote.mockImplementationOnce(async () => {
			await (h.engine as any).writeCrdtNote(h.path, SYNCED, "n1");
			during = [
				(h.engine as any).syncState.get(h.path).docBehind,
				h.state.body === HUGE,
				h.copies.length,
			];
			return { note: { id: "n1", path: h.path, version: 2, content_hash: "h" } };
		});
		expect(await h.liveSave()).toBe(true);
		expect(during).toEqual([true, true, 0]);
		expect((h.engine as any).syncState.get(h.path).docBehind).toBe(true);
	});

	test("refused every time: two requests a try, then it is parked and shown", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		h.pushNote.mockImplementation(async () => conflict(SYNCED, "never right"));
		expect(await h.liveSave()).toBe(false);
		expect(h.pushNote).toHaveBeenCalledTimes(2);
		expect(h.engine.queue.size).toBe(1);
		for (let i = 0; i < 20; i++) {
			h.time.advance(3_600_000);
			await h.engine.flushQueue();
		}
		expect(h.pushNote.mock.calls.length).toBeLessThanOrEqual(2 * RETRY_CAP);
		expect(h.engine.issues.get(h.path)).toBeDefined();
	});

	test("a queued one that is refused stays queued", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		h.pushNote.mockImplementation(async () => conflict(SYNCED, "never right"));
		await h.queue();
		await h.engine.flushQueue();
		expect(h.engine.queue.size).toBe(1);
	});

	test("so does one of a note the server is not known to hold", async () => {
		const h = setup({ body: HUGE, known: false });
		h.create.mockImplementation(
			async () => ({ docId: "n1", seeded: false, genesisOutcome: "occupied" }) as never,
		);
		h.getNote.mockImplementation(async () => ({ id: "n1", content: HUGE, content_hash: "h1" }));
		h.pushNote.mockImplementation(async () => conflict("theirs\n", "x"));
		await h.queue();
		await h.engine.flushQueue();
		expect(h.pushNote).toHaveBeenCalled();
		expect(h.engine.queue.size).toBe(1);
	});

	test("its first upload may be there: a create asks first, and the op queue keeps it", async () => {
		const h = setup({ body: HUGE, known: false });
		await h.queue();
		await h.engine.flushQueue();
		expect(h.create.mock.calls[0] as unknown).toEqual(["n1", h.path, undefined, true]);
		expect(h.pushNote).not.toHaveBeenCalled();
		expect([...h.pending]).toEqual(["n1"]);
	});

	test("too large for the server: shown, and not sent again until it changes", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		h.pushNote.mockImplementation(async () => {
			throw refusal(413);
		});
		expect(await h.liveSave()).toBe(false);
		expect(h.engine.issues.get(h.path)?.category).toBe("too_large");
		expect(h.engine.queue.size).toBe(0);
		await h.liveSave();
		await h.queue();
		await h.flushes(3);
		expect(h.pushNote).toHaveBeenCalledTimes(1);
		h.file.stat.mtime += 5000;
		h.file.stat.size += 1;
		await h.liveSave();
		expect(h.pushNote).toHaveBeenCalledTimes(2);
	});

	test("the reply is lost: a restart still knows the doc may be older than the file", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		h.pushNote.mockImplementationOnce(async () => {
			throw new Error("net::ERR_FAILED");
		});
		expect(await h.liveSave()).toBe(false);
		expect(h.engine.queue.size).toBe(1);

		const next = setup({ body: "small again\n" });
		next.engine.importSyncState(JSON.parse(JSON.stringify(h.engine.exportSyncState())));
		expect(await next.liveSave()).toBe(true);
		// Not into the older doc: whole, over HTTP.
		expect(next.applyLocalEdit).not.toHaveBeenCalled();
		expect(bases(next)).toEqual(["old"]);
	});

	test("an open editor whose doc lacks the text: queued, never sent beside its frames", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		(h.engine as any).isLiveBound = () => true;
		(h.engine as any).crdt.holdsEditorSave = () => false;
		expect(await h.liveSave()).toBe(false);
		expect(h.pushNote).not.toHaveBeenCalled();
		expect(h.engine.queue.size).toBe(1);
	});

	test("an open editor whose doc has the text: its frames carry it, the queued one is done", async () => {
		const h = setup({ body: HUGE });
		synced(h, "old");
		(h.engine as any).isLiveBound = () => true;
		(h.engine as any).crdt.holdsEditorSave = () => true;
		await h.queue();
		await h.engine.flushQueue();
		expect(h.pushNote).not.toHaveBeenCalled();
		expect(h.engine.queue.size).toBe(0);
	});

	test("under the limit, a doc that takes nothing yet still waits: no HTTP", async () => {
		const h = setup();
		synced(h, "old");
		h.applyLocalEdit.mockImplementation(async () => null);
		expect(await h.liveSave()).toBe(true);
		expect(h.pushNote).not.toHaveBeenCalled();
	});
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("a large note whose rename the server has not heard (#960)", () => {
	/** `Notes/a.md` is where the note went; the server has `text` elsewhere. */
	function renamed(text: string, over: SetupOpts = {}) {
		const h = setup({ body: HUGE, known: false, ...over });
		(h.engine as any).patchSyncedRow(h.path, {
			hash: fnv1a(text),
			serverHash: "old",
			version: 1,
			relocating: true,
		});
		const steps: string[] = [];
		const create = h.create as any;
		const answers = (docId: string, genesisOutcome: string) =>
			create.mockImplementation(async (...args: unknown[]) => {
				steps.push(`move ${args[0]} ${args[1]}${args[2] === undefined ? "" : " +text"}`);
				return { docId, seeded: false, genesisOutcome };
			});
		if (!over.createError) answers("n1", "occupied");
		const push = h.pushNote.getMockImplementation() as any;
		h.pushNote.mockImplementation(async (...args: unknown[]) => {
			steps.push(`save ${args[0]} on ${args[5]}`);
			return push(...args);
		});
		const row = () => (h.engine as any).syncState.get(h.path);
		return { ...h, steps, answers, row };
	}

	test("only renamed: moved without its text, and nothing is saved", async () => {
		const h = renamed(HUGE);
		expect(await h.liveSave()).toBe(true);
		expect(h.steps).toEqual(["move n1 Notes/a.md"]);
		expect(h.row().relocating).toBeUndefined();
	});

	test("edited too: moved first, then saved on the text it had", async () => {
		const h = renamed(SYNCED);
		expect(await h.liveSave()).toBe(true);
		expect(h.steps).toEqual(["move n1 Notes/a.md", "save Notes/a.md on old"]);
	});

	test("queued: the replay moves it first too", async () => {
		const h = renamed(SYNCED);
		await h.queue();
		await h.engine.flushQueue();
		expect(h.steps).toEqual(["move n1 Notes/a.md", "save Notes/a.md on old"]);
		expect(h.engine.queue.size).toBe(0);
	});

	test("the channel is down: the move waits in the op queue, nothing is saved", async () => {
		const h = renamed(SYNCED, { live: false });
		expect(await h.liveSave()).toBe(false);
		expect(h.steps).toEqual([]);
		expect([...h.pending]).toEqual(["n1"]);
		// The op carries no text: its doc may be behind the server's.
		expect(await h.engine.buildGenesisFrame(h.path, "n1")).toBeUndefined();
	});

	test("the op queue's move is acked: the changed text is saved then", async () => {
		const h = renamed(SYNCED);
		await h.engine.applyCrdtCreateAck("n1", "n1", h.path, false, undefined, "occupied" as any);
		await h.engine.flushQueue();
		expect(h.steps).toEqual(["save Notes/a.md on old"]);
		expect(h.row().relocating).toBeUndefined();
	});

	test("another note has the name: parked for the user, nothing is saved", async () => {
		const h = renamed(SYNCED, { createError: 'request failed: {"reason":"id_conflict"}' });
		expect(await h.liveSave()).toBe(false);
		expect(h.steps).toEqual([]);
		expect(h.engine.issues.get(h.path)?.category).toBe("name_taken");
		expect(h.pending.size).toBe(0);
		expect(h.row().relocating).toBe(true);
	});

	test("the server refuses: the move is kept for later, nothing is saved", async () => {
		const h = renamed(SYNCED, { createError: "create_failed" });
		expect(await h.liveSave()).toBe(false);
		expect(h.steps).toEqual([]);
		expect([...h.pending]).toEqual(["n1"]);
		expect(h.row().relocating).toBe(true);
	});

	test("the server had purged the note while it is open: not synced, saved after the close", async () => {
		const h = renamed(HUGE);
		h.answers("n1", "absent");
		(h.engine as any).crdt.removeDoc = async () => {};
		h.getNote.mockResolvedValue({ id: "n1", content: "", content_hash: "asked", version: 1 });
		(h.engine as any).isLiveBound = () => true;
		expect(await h.liveSave()).toBe(false);
		expect(h.row().relocating).toBe(true);
		(h.engine as any).isLiveBound = () => false;
		await h.liveSave();
		expect(h.steps.at(-1)).toBe("save Notes/a.md on asked");
	});

	test("the server had purged the note: the file keeps its text and it is saved", async () => {
		const h = renamed(HUGE);
		h.answers("n1", "absent");
		(h.engine as any).crdt.removeDoc = async () => {};
		h.getNote.mockResolvedValue({ id: "n1", content: "", content_hash: "asked", version: 1 });
		await h.liveSave();
		expect(h.state.body === HUGE).toBe(true);
		expect(h.steps).toEqual(["move n1 Notes/a.md", "save Notes/a.md on asked"]);
	});
});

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
