/**
 * First sync must self-heal: no local note is ever silently left unsynced.
 *
 * Prod 2026-10-09: a ~680-note vault connected from Android over mobile data.
 * The server got 77 notes, then nothing. The CRDT op queue dropped the rest
 * (overflow at 500, attempts burned while disconnected, TTL), nothing ever
 * re-pushed a dropped create, and no client log said so.
 *
 * These drive the REAL SyncEngine push path and the REAL CrdtOpQueue +
 * makeCrdtOpSend against a fake server that flaps, and assert the property
 * (every note is created server-side, without user action), not the route.
 */
import { afterEach, describe, expect, mock, setDefaultTimeout, spyOn, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import type { GenesisOutcome } from "../src/channel";
import { NoteIdMap } from "../src/crdt/note-id-map";
import type { ProviderRegistry as CrdtManager } from "../src/crdt/provider-registry";
import { makeCrdtOpSend, NOTES_CAP_HOLD_MS, NotesCapGate } from "../src/crdt-op-dispatch";
import { type CrdtOp, CrdtOpQueue, type DropReason } from "../src/crdt-op-queue";
import { ExplicitFolders } from "../src/explicit-folders";
import { LimitExceededError } from "../src/limit-error";
import { destroyRemoteLog, initRemoteLog } from "../src/remote-log";
import { SyncEngine } from "../src/sync";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS } from "../src/types";
import { fakeProcess } from "./helpers/fake-process";

setDefaultTimeout(30_000); // a slow CI runner

const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

/** A fake server behind a flapping socket. */
function fakeServer(initialCap = Number.POSITIVE_INFINITY, foldersCap = Number.POSITIVE_INFINITY) {
	let notesCap = initialCap;
	const created = new Map<string, string>(); // docId -> path
	const state = { up: false, createCalls: 0 };
	const channel = {
		crdtCreate: async (
			docId: string,
			path: string,
			_b64?: string,
		): Promise<{ docId: string; seeded: boolean; genesisOutcome: GenesisOutcome }> => {
			state.createCalls++;
			if (!state.up) throw new Error("crdt topic not joined");
			// A live id at a new path is a relocation: the backend moves the row
			// before any cap check (genesis_relocate_live), so no new row counts.
			if (created.has(docId)) {
				created.set(docId, path);
				return { docId, seeded: false, genesisOutcome: null };
			}
			if (created.size >= notesCap) {
				throw new Error(
					`request failed: ${JSON.stringify({ reason: "notes_cap_reached", limit: notesCap })}`,
				);
			}
			const folders = new Set([...created.values()].map(folderOf).filter(Boolean));
			const folder = folderOf(path);
			if (folder && !folders.has(folder) && folders.size >= foldersCap) {
				throw new Error(
					`request failed: ${JSON.stringify({ reason: "folders_cap_reached", limit: foldersCap })}`,
				);
			}
			created.set(docId, path);
			return { docId, seeded: false, genesisOutcome: null };
		},
		crdtDeleteAcked: async (docId: string) => ({ doc_id: docId }),
	};
	return {
		created,
		state,
		channel,
		paths: () => new Set(created.values()),
		raiseCap: (n: number) => {
			notesCap = n;
		},
	};
}

function makeVault(paths: string[], mtime = 1000) {
	const files = new Map(paths.map((p) => [p, new TFile(p, mtime)]));
	return {
		files,
		app: {
			vault: {
				configDir: ".obsidian",
				read: mock(async (f: TFile) => `body of ${f.path}`),
				cachedRead: mock(async (f: TFile) => `body of ${f.path}`),
				readBinary: mock(async () => new ArrayBuffer(3)),
				getMarkdownFiles: () => [...files.values()].filter((f) => f.extension === "md"),
				getFiles: () => [...files.values()],
				getAbstractFileByPath: (p: string) => files.get(p) ?? null,
				getFileByPath: (p: string) => files.get(p) ?? null,
				modify: mock(async () => {}),
				process: mock(fakeProcess(() => app.vault)),
				modifyBinary: mock(async () => {}),
				create: mock(async () => {}),
				createBinary: mock(async () => {}),
				createFolder: mock(async () => {}),
				trash: mock(async () => {}),
				rename: mock(async () => {}),
				getName: () => "Test Vault",
			},
			fileManager: { trashFile: mock(async () => {}) },
			workspace: { getActiveViewOfType: () => null },
		} as any,
	};
}

const makeApi = (over: Partial<Record<string, unknown>> = {}) =>
	({
		pushNote: mock().mockResolvedValue({ note: {}, chunks_indexed: 1 }),
		deleteNote: mock().mockResolvedValue({ deleted: true, path: "" }),
		health: mock().mockResolvedValue(true),
		ping: mock().mockResolvedValue({ ok: true }),
		pushAttachment: mock().mockResolvedValue({ attachment: {} }),
		deleteAttachment: mock().mockResolvedValue({ deleted: true, path: "" }),
		getRateLimit: mock().mockResolvedValue(0),
		getManifest: mock().mockResolvedValue({ unchanged: true }),
		...over,
	}) as unknown as EngramApi;

const crdtStub = (): Partial<CrdtManager> => ({
	hasHistory: () => Promise.resolve(false),
	applyLocalEdit: async (_id: string, content: string) => content,
	applyRemoteUpdate: () => Promise.resolve(),
	encodeStateVector: () => Promise.resolve(new Uint8Array([0])),
	encodeGenesisUpdate: () => new Uint8Array([1, 2]),
	projectedText: () => Promise.resolve(""),
	closeDoc: () => {},
	removeDoc: async () => {},
});

/** Engine + queue wired exactly the way main.ts wires them. */
function harness(
	paths: string[],
	opts: {
		mtime?: number;
		api?: EngramApi;
		notesCap?: number;
		foldersCap?: number;
		capGate?: NotesCapGate;
	} = {},
) {
	const server = fakeServer(opts.notesCap, opts.foldersCap);
	const { app, files } = makeVault(paths, opts.mtime);
	const time = new ManualTimeProvider(5000);
	const engine = new SyncEngine(
		app,
		opts.api ?? makeApi(),
		{ ...DEFAULT_SETTINGS, debounceMs: 1, vaultId: "v1" },
		mock().mockResolvedValue(undefined),
		time,
	);
	engine.setCrdtManager(crdtStub() as unknown as CrdtManager);
	engine.setReady();
	engine.setNoteIdMap(new NoteIdMap());
	engine.setCrdtEnrollment({ enroll: () => {}, reset: () => {} });

	let clock = 0;
	const drops: Array<{ op: CrdtOp; reason: DropReason }> = [];
	const queue = new CrdtOpQueue({
		send: makeCrdtOpSend({
			channel: () => (server.state.up ? server.channel : null),
			onCreated: (localId, serverId, path, seeded, genesis, outcome) =>
				engine.applyCrdtCreateAck(localId, serverId, path, seeded, genesis, outcome),
			onTerminal: () => {},
			capGate: opts.capGate,
			capBlocksCreate: opts.capGate ? (path) => engine.capBlocksCreate(path) : undefined,
		}),
		now: () => clock,
		currentVaultId: () => "v1",
		onDrop: (op, reason) => drops.push({ op, reason }),
	});
	engine.setCrdtHasPendingOp((docId) =>
		queue.all().some((op) => op.docId === docId && op.kind === "create"),
	);
	let joined = false;
	engine.setCrdtPorts({
		create: (id, path, b64) => server.channel.crdtCreate(id, path, b64),
		capGate: opts.capGate,
		live: () => joined && server.state.up,
		enqueue: (op) =>
			queue.enqueue({
				id: crypto.randomUUID(),
				kind: op.kind,
				docId: op.docId,
				payload: { path: op.path },
				enqueuedAt: clock,
				attempts: 0,
				vaultId: "v1",
			}),
	});
	return {
		engine,
		queue,
		server,
		app,
		files,
		drops,
		time,
		advance: (ms: number) => {
			clock += ms;
		},
		/** The socket comes up and the crdt: topic joins (main.ts order:
		 *  queue flush first, then the join handler's sweep). */
		join: async () => {
			server.state.up = true;
			joined = true;
			await queue.onJoined();
		},
		leave: () => {
			server.state.up = false;
			joined = false;
			queue.onLeft();
		},
	};
}

const notes = (n: number) => Array.from({ length: n }, (_, i) => `Notes/n${i}.md`);

afterEach(async () => {
	await destroyRemoteLog();
});

describe("first sync over a flapping channel", () => {
	test("(a) 650 new notes, channel flaps past 8 ticks and the TTL: every note is created", async () => {
		const paths = notes(650);
		const h = harness(paths);

		// Startup while the socket is still down: every create is HELD.
		await h.engine.pushModifiedFiles();
		// 650 > MAX_QUEUE (500): the overflow is real, and recoverable.
		expect(h.drops.filter((d) => d.reason === "overflow").length).toBe(150);

		// The channel joins, delivers a few, then drops mid-flush.
		let sent = 0;
		const realCreate = h.server.channel.crdtCreate;
		h.server.channel.crdtCreate = async (...args) => {
			if (++sent === 40) h.leave();
			return realCreate(...args);
		};
		await h.join();
		h.server.channel.crdtCreate = realCreate;
		expect(h.server.created.size).toBeLessThan(paths.length);

		// Twenty ticks of outage (> MAX_ATTEMPTS) over twenty minutes (> TTL).
		for (let i = 0; i < 20; i++) {
			h.advance(60_000);
			await h.queue.tick();
		}
		expect(h.drops.filter((d) => d.reason !== "overflow")).toEqual([]);

		// Reconnect: the queue flushes, then the join's self-heal sweep runs.
		await h.join();
		await h.engine.selfHealSweep();

		expect(h.server.paths()).toEqual(new Set(paths));
		expect(h.queue.size()).toBe(0);
	});

	test("(b) a dropped create is re-pushed by the sweep", async () => {
		const h = harness(["Notes/a.md", "Notes/b.md"]);
		await h.engine.pushModifiedFiles(); // both held
		// Force a drop the way overflow / max-attempts would.
		const victim = h.queue.all()[0];
		(h.queue as unknown as { entries: Map<string, unknown> }).entries.delete(victim.docId);

		await h.join();
		expect(h.server.paths()).toEqual(new Set(["Notes/b.md"]));

		await h.engine.selfHealSweep();
		expect(h.server.paths()).toEqual(new Set(["Notes/a.md", "Notes/b.md"]));
		// Same id: the sweep reuses the minted id, it does not mint a second one.
		expect(h.server.created.has(victim.docId)).toBe(true);
	});

	test("a create still pending in the queue is left to the queue, not double-sent", async () => {
		const h = harness(["Notes/a.md"]);
		await h.engine.pushModifiedFiles(); // held
		h.server.state.up = true; // socket up, but the queue has not flushed yet
		const res = await h.engine.selfHealSweep();
		expect(res.pushed).toBe(0);
		expect(h.server.state.createCalls).toBe(0);
	});
});

describe("self-heal sweep guards", () => {
	test("(d) does nothing while the sync gate is closed", async () => {
		const h = harness(["Notes/a.md"]);
		await h.join();
		h.engine.setSyncBlocked(true);
		const res = await h.engine.selfHealSweep();
		expect(res.ran).toBe(false);
		expect(h.server.state.createCalls).toBe(0);
	});

	test("(d) does nothing while a push sweep is already running", async () => {
		const h = harness(["Notes/a.md"]);
		await h.join();
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		const inner = spyOn(h.engine as any, "pushModifiedFilesInner").mockImplementation(
			async () => {
				await gate;
				return { pushed: 0, failed: 0 };
			},
		);
		const running = h.engine.pushModifiedFiles();
		const res = await h.engine.selfHealSweep();
		expect(res.ran).toBe(false);
		release();
		await running;
		// The sweep did not join the running push and schedule a rerun either.
		expect(inner).toHaveBeenCalledTimes(1);
	});

	test("(d) does nothing while a full sync is running", async () => {
		const h = harness(["Notes/a.md"]);
		await h.join();
		const spy = spyOn(h.engine, "pushModifiedFiles");
		await (h.engine as any).inBulkSweep(async () => {
			const res = await h.engine.selfHealSweep();
			expect(res.ran).toBe(false);
		});
		expect(spy).not.toHaveBeenCalled();
	});

	test("empty vault: no-op", async () => {
		const h = harness([]);
		await h.join();
		const spy = spyOn(h.engine, "pushModifiedFiles");
		const res = await h.engine.selfHealSweep();
		expect(res).toMatchObject({ ran: true, candidates: 0, pushed: 0 });
		expect(spy).not.toHaveBeenCalled();
	});

	test("already-synced vault: no push, no file reads", async () => {
		const h = harness(notes(5));
		await h.join();
		await h.engine.pushModifiedFiles(); // creates all five live
		expect(h.server.created.size).toBe(5);
		h.server.state.createCalls = 0;
		const spy = spyOn(h.engine, "pushModifiedFiles");

		const res = await h.engine.selfHealSweep();
		expect(res).toMatchObject({ ran: true, candidates: 0, pushed: 0 });
		expect(spy).not.toHaveBeenCalled();
		expect(h.server.state.createCalls).toBe(0);
	});

	test("offline the whole time: nothing sent, nothing dropped, nothing lost", async () => {
		const h = harness(notes(3));
		await h.engine.pushModifiedFiles();
		for (let i = 0; i < 20; i++) {
			h.advance(60_000);
			await h.queue.tick();
			await h.engine.selfHealSweep();
		}
		expect(h.server.created.size).toBe(0);
		expect(h.drops).toEqual([]);
		expect(h.queue.size()).toBe(3);
		// And it all lands the moment the channel comes up.
		await h.join();
		await h.engine.selfHealSweep();
		expect(h.server.created.size).toBe(3);
	});
});

describe("(e) self-heal telemetry carries counts, never paths", () => {
	test("the sweep reports what it healed without naming a file", async () => {
		const sent: Array<{ level: string; category: string; message: string }> = [];
		const logger = initRemoteLog();
		logger.configure(
			async (batch: any[]) => {
				sent.push(...batch);
			},
			"test",
			"test",
		);
		logger.setEnabled(false); // the default: diagnostics OFF

		const h = harness(["Secret/Divorce settlement draft.md"]);
		await h.engine.pushModifiedFiles();
		(h.queue as unknown as { entries: Map<string, unknown> }).entries.clear();
		await h.join();
		await h.engine.selfHealSweep();
		await logger.flush();

		const line = sent.find((e) => e.message.startsWith("self_heal_sweep"));
		expect(line?.level).toBe("warn");
		expect(line?.message).toContain("pushed=1");
		for (const e of sent) {
			expect(e.message).not.toContain("Secret");
			expect(e.message).not.toContain("Divorce");
		}
	});
});

describe("vault at the plan folder cap", () => {
	const spread = (folders: number) =>
		Array.from({ length: folders }, (_, i) => [`F${i}/a.md`, `F${i}/b.md`]).flat();

	test("notes in folders the server has still go; the rest wait without a retry each", async () => {
		const told: string[] = [];
		const gate = new NotesCapGate(
			() => 0,
			(reason) => told.push(reason),
		);
		const h = harness([...spread(100), "root.md"], { foldersCap: 3, capGate: gate });
		await h.join();
		await h.engine.pushModifiedFiles();
		for (let i = 0; i < 10; i++) {
			h.advance(30_000);
			await h.queue.tick();
		}
		await h.engine.pushModifiedFiles();
		await h.engine.pushModifiedFiles();

		const paths = [...h.server.paths()];
		expect(new Set(paths.map(folderOf).filter(Boolean)).size).toBe(3);
		expect(paths).toHaveLength(7); // both notes of each folder, and the root one
		// 7 accepted + at most maxConcurrentPushes (5) refusals in flight.
		expect(h.server.state.createCalls).toBeLessThanOrEqual(12);
		expect(told).toEqual(["folders_cap_reached"]);
		expect(gate.isCapClosed()).toBe(false);
	});

	test("a hold ends by itself, on a freed folder, and on a plan change, not on a freed note", () => {
		let now = 0;
		const gate = new NotesCapGate(() => now);
		gate.hasFolder = (folder) => folder === "Known";
		const trip = () => gate.trip("folders_cap_reached");
		trip();
		expect(["New", "Known", ""].map((f) => gate.holdsFolder(f))).toEqual([true, false, false]);
		now = NOTES_CAP_HOLD_MS;
		expect(gate.holdsFolder("New")).toBe(false);
		for (const reopen of [() => gate.folderFreed(), () => gate.reset()]) {
			trip();
			gate.open();
			expect(gate.holdsFolder("New")).toBe(true);
			reopen();
			expect(gate.holdsFolder("New")).toBe(false);
		}
	});

	test("a refused empty folder holds empty folders alone", () => {
		// A server from before the limit covered every folder says this too, and
		// still takes notes in new folders.
		const told: string[] = [];
		const gate = new NotesCapGate(
			() => 0,
			(reason) => told.push(reason),
		);
		gate.trip("folder_limit", "Ideas");
		gate.trip("folder_limit", "Plans");
		expect(gate.holdsEmptyFolder("New")).toBe(true);
		expect(gate.holdsFolder("New")).toBe(false);
		expect(told).toEqual(["folder_limit"]);
	});
});

describe("vault over the plan note cap (prod 2026-10-17 retry storm)", () => {
	test("creates past the cap stop after the first refusal instead of retrying per note", async () => {
		const gate = new NotesCapGate(() => 0);
		const h = harness(notes(300), { notesCap: 10, capGate: gate });
		await h.join();

		// First sync, then the queue's retry ticks and two more self-heal sweeps:
		// the shape that kept a real 10k+ vault hammering the server.
		await h.engine.pushModifiedFiles();
		for (let i = 0; i < 10; i++) {
			h.advance(30_000);
			await h.queue.tick();
		}
		await h.engine.pushModifiedFiles();
		await h.engine.pushModifiedFiles();

		expect(h.server.created.size).toBe(10);
		expect(gate.isClosed()).toBe(true);
		// 10 accepted + the one refusal that closed the gate. Anything near 290
		// means each note is rediscovering the cap on its own.
		// 10 accepted + at most maxConcurrentPushes (5) in-flight refusals.
		expect(h.server.state.createCalls).toBeLessThanOrEqual(15);
	});

	test("renaming an already-synced note still syncs while the gate is closed (relocation, not a new row)", async () => {
		const gate = new NotesCapGate(() => 0);
		const h = harness(["Notes/a.md", "Notes/b.md"], { notesCap: 1, capGate: gate });
		await h.join();
		await h.engine.pushModifiedFiles();
		expect(gate.isClosed()).toBe(true);
		const [aId] = [...h.server.created.keys()];
		const synced = h.server.created.get(aId as string) as string;
		const renamedFrom = synced;
		const renamedTo = synced.replace(/\.md$/, "-renamed.md");
		const file = h.files.get(renamedFrom) as TFile;
		h.files.delete(renamedFrom);
		file.path = renamedTo;
		h.files.set(renamedTo, file);

		await h.engine.handleRename(file, renamedFrom);

		expect(h.server.created.get(aId as string)).toBe(renamedTo);
	});

	describe("with the server's note count to ask", () => {
		const DAY = 24 * 3600_000;
		/** A vault of `n` notes over a cap of 2, on a clock the test moves. */
		const capped = async (usage: () => Promise<unknown>, n = 5) => {
			const clock = { now: 0 };
			const getBillingUsage = mock(usage);
			const gate = new NotesCapGate(() => clock.now);
			const h = harness(notes(n), {
				notesCap: 2,
				capGate: gate,
				api: makeApi({
					getBillingUsage,
					getManifest: mock(async () => ({ notes: [], attachments: [] })),
				}),
			});
			await h.join();
			return { ...h, gate, clock, getBillingUsage };
		};
		const usage = (used: number, limit: number | null) => ({
			tier: "free",
			usage: { notes: { used, limit } },
		});

		test("a full account gets no upload at all, however long it stays full", async () => {
			let used = 0;
			const h = await capped(async () => usage(used, 2));
			await h.engine.pushModifiedFiles();
			used = 2;
			const sent = h.server.state.createCalls;
			for (let i = 0; i < 50; i++) {
				h.clock.now += NOTES_CAP_HOLD_MS;
				await h.engine.selfHealSweep();
			}
			expect(h.server.state.createCalls).toBe(sent);
			expect(h.gate.isCapClosed()).toBe(true);
			// Asked each time, so it is the count that kept it quiet.
			expect(h.getBillingUsage.mock.calls.length).toBeGreaterThanOrEqual(50);
		});

		test("the count is asked for once per hold, not per sweep", async () => {
			const h = await capped(async () => usage(2, 2));
			for (let i = 0; i < 20; i++) await h.engine.selfHealSweep();
			expect(h.getBillingUsage).toHaveBeenCalledTimes(1);
		});

		test("the check asks for the note count alone", async () => {
			const h = await capped(async () => usage(2, 2));
			await h.engine.selfHealSweep();
			expect(h.getBillingUsage).toHaveBeenCalledWith("notes");
		});

		// A server older than `?fields=notes` ignores it and sends everything.
		test("an old server's full answer holds a full account too", async () => {
			const h = await capped(async () => ({
				tier: "free",
				usage: {
					notes: { used: 2, limit: 2 },
					vaults: { used: 1, limit: 1 },
					attachment_bytes: { used: 0, limit: 100 },
					floor_notes: 0,
				},
			}));
			await h.engine.pushModifiedFiles();
			expect(h.server.state.createCalls).toBe(0);
			expect(h.gate.isCapClosed()).toBe(true);
		});

		test("a restart while full sends nothing", async () => {
			const h = await capped(async () => usage(2, 2));
			await h.engine.pushModifiedFiles();
			expect(h.server.state.createCalls).toBe(0);
		});

		test("room made on another device sends the waiting notes", async () => {
			let used = 2;
			const h = await capped(async () => usage(used, 2));
			await h.engine.pushModifiedFiles();
			used = 0;
			h.clock.now += NOTES_CAP_HOLD_MS;
			await h.engine.selfHealSweep();
			expect(h.server.created.size).toBe(2);
		});

		test("a failed check keeps the hold; it is no reason to upload", async () => {
			let down = false;
			const h = await capped(async () => {
				if (down) throw new Error("offline");
				return usage(2, 2);
			});
			await h.engine.pushModifiedFiles();
			down = true;
			h.clock.now += DAY;
			await h.engine.selfHealSweep();
			expect(h.server.state.createCalls).toBe(0);
		});

		test("a server without the count is probed on the clock, as before", async () => {
			const h = await capped(async () => {
				throw Object.assign(new Error("not found"), { status: 404 });
			});
			await h.engine.pushModifiedFiles();
			const sent = h.server.state.createCalls;
			h.server.raiseCap(10);
			h.clock.now += NOTES_CAP_HOLD_MS;
			await h.engine.selfHealSweep();
			expect(h.server.state.createCalls).toBeGreaterThan(sent);
			expect(h.server.created.size).toBe(5);
		});

		/** 5 waiting notes and a first count request that stays open until
		 *  `answer`; later requests reply at once. */
		const asking = async () => {
			let answer: (v: unknown) => void = () => {};
			let asks = 0;
			const h = await capped(() =>
				++asks > 1
					? Promise.resolve(usage(0, 100))
					: new Promise((r) => {
							answer = r;
						}),
			);
			h.gate.reset();
			h.server.raiseCap(100);
			return { ...h, answer: () => answer(usage(0, 100)) };
		};
		type Asking = Awaited<ReturnType<typeof asking>>;
		const bulkPushes: [string, (h: Asking) => Promise<unknown>][] = [
			["the sweep", (h) => h.engine.selfHealSweep()],
			["the modified-files push", (h) => h.engine.pushModifiedFiles()],
			["push all", (h) => h.engine.pushAll()],
		];

		for (const [name, start] of bulkPushes) {
			test(`a vault switch while the count is asked stops ${name}`, async () => {
				const h = await asking();
				const run = start(h);
				await new Promise((r) => setTimeout(r, 20));
				h.engine.setSyncBlocked(true, "vault_switch");
				await h.engine.resetForVaultChange();
				h.answer();
				await run;
				expect(h.server.state.createCalls).toBe(0);
			});

			test(`sign-out while the count is asked stops ${name}`, async () => {
				const h = await asking();
				const run = start(h);
				await new Promise((r) => setTimeout(r, 20));
				h.engine.setSyncBlocked(true, "signed_out");
				h.answer();
				await run;
				expect(h.server.state.createCalls).toBe(0);
			});
		}

		test("a pull that starts while the count is asked stops the sweep", async () => {
			const h = await asking();
			const run = h.engine.selfHealSweep();
			await new Promise((r) => setTimeout(r, 20));
			(h.engine as unknown as { pulling: boolean }).pulling = true;
			h.answer();
			await run;
			expect(h.server.state.createCalls).toBe(0);
		});

		// 200 is a reply without `usage` (`getBillingUsage` marks it so).
		for (const status of [500, 403, 200]) {
			test(`a count that keeps failing on the server (${status}) falls back to the clock`, async () => {
				const h = await capped(async () => {
					throw Object.assign(new Error("x"), { status });
				});
				await h.engine.pushModifiedFiles();
				h.server.raiseCap(100);
				h.clock.now += NOTES_CAP_HOLD_MS;
				await h.engine.selfHealSweep();
				expect(h.server.created.size).toBe(5);
			});
		}

		for (const status of [401, 429]) {
			test(`a count answered ${status} keeps a running hold`, async () => {
				let failing = false;
				const h = await capped(async () => {
					if (failing) throw Object.assign(new Error("x"), { status });
					return usage(2, 2);
				});
				await h.engine.pushModifiedFiles();
				failing = true;
				h.clock.now += DAY;
				await h.engine.selfHealSweep();
				expect(h.server.state.createCalls).toBe(0);
			});
		}

		test("one lost request does not close the gate on a server without the count", async () => {
			let status: number | undefined = 404;
			const h = await capped(async () => {
				throw Object.assign(new Error("x"), { status });
			});
			await h.engine.pushModifiedFiles();
			h.server.raiseCap(100);
			h.clock.now += NOTES_CAP_HOLD_MS;
			await h.engine.selfHealSweep();
			h.files.set("Notes/new.md", new TFile("Notes/new.md", 1000));
			status = undefined;
			await h.engine.selfHealSweep();
			expect(h.server.created.size).toBe(6);
		});

		test("with nothing waiting, a note made after the hold goes at once", async () => {
			let used = 0;
			const h = await capped(async () => usage(used, 2), 3);
			await h.engine.pushModifiedFiles();
			used = 2;
			for (const f of [...h.files.keys()]) if (!h.server.paths().has(f)) h.files.delete(f);
			h.server.raiseCap(100);
			h.clock.now += NOTES_CAP_HOLD_MS;
			await h.engine.selfHealSweep();
			const f = new TFile("Notes/new.md", 1000);
			h.files.set(f.path, f);
			await h.engine.pushFile(f);
			expect(h.server.paths().has("Notes/new.md")).toBe(true);
		});

		for (const status of [500, 429, undefined]) {
			test(`a full account uploads nothing while the note list fails (${status})`, async () => {
				const h = await capped(async () => usage(2, 2));
				(h.engine as any).api.getManifest = mock(async () => {
					throw Object.assign(new Error("x"), { status });
				});
				await h.engine.pushModifiedFiles();
				for (let i = 0; i < 20; i++) {
					h.clock.now += NOTES_CAP_HOLD_MS;
					await h.engine.selfHealSweep();
				}
				expect(h.server.state.createCalls).toBe(0);
			});
		}

		test("a known note that starts waiting after the list was read is sent", async () => {
			const h = await capped(async () => usage(2, 2), 1);
			const offered: string[] = [];
			h.server.channel.crdtCreate = async (_id, path) => {
				offered.push(path);
				return { docId: "srv-0", seeded: false, genesisOutcome: null };
			};
			(h.engine as any).api.getManifest = mock(async () => ({
				notes: [{ id: "srv-0", path: "Old/a.md" }],
				attachments: [],
			}));
			await h.engine.pushModifiedFiles();
			h.files.set("Old/a.md", new TFile("Old/a.md", 1000));
			h.clock.now += NOTES_CAP_HOLD_MS;
			await h.engine.selfHealSweep();
			expect(offered).toEqual(["Old/a.md"]);
		});

		test("a count that starts failing after it said full falls back to the clock", async () => {
			let failing = false;
			const h = await capped(async () => {
				if (failing) throw Object.assign(new Error("x"), { status: 500 });
				return usage(2, 2);
			});
			await h.engine.pushModifiedFiles();
			failing = true;
			h.server.raiseCap(100);
			h.clock.now += NOTES_CAP_HOLD_MS;
			await h.engine.selfHealSweep();
			expect(h.server.created.size).toBe(5);
		});

		describe("notes the full server already has", () => {
			/** Both of `onServer` are listed; `gone` ones were deleted since. */
			const reinstalled = async (gone = new Set<string>()) => {
				const clock = { now: 0 };
				const onServer = ["Notes/n0.md", "Notes/n1.md"];
				const getManifest = mock(async () => ({
					notes: onServer.map((path, i) => ({ id: `srv-${i}`, path })),
					attachments: [],
				}));
				const h = harness(notes(4), {
					notesCap: 0,
					capGate: new NotesCapGate(() => clock.now),
					api: makeApi({ getBillingUsage: mock(async () => usage(2, 2)), getManifest }),
				});
				const refuse = h.server.channel.crdtCreate;
				const offered: string[] = [];
				h.server.channel.crdtCreate = async (id, path, b64) => {
					offered.push(path);
					const i = onServer.indexOf(path);
					if (i < 0 || gone.has(path)) return refuse(id, path, b64);
					return { docId: `srv-${i}`, seeded: false, genesisOutcome: null };
				};
				await h.join();
				return { ...h, clock, onServer, offered, getManifest };
			};

			test("are still sent, and the new ones are not", async () => {
				const h = await reinstalled();
				await h.engine.pushAll();
				expect(h.offered.sort()).toEqual(h.onServer);
			});

			test("are offered once more at most when the server lost them", async () => {
				const h = await reinstalled(new Set(["Notes/n0.md", "Notes/n1.md"]));
				await h.engine.pushModifiedFiles();
				const sent = h.offered.length;
				h.onServer.length = 0; // the next list no longer has them
				for (let i = 0; i < 20; i++) {
					h.clock.now += NOTES_CAP_HOLD_MS;
					await h.engine.selfHealSweep();
				}
				expect(h.offered.length).toBe(sent);
			});

			test("the list is read again after a refusal", async () => {
				const h = await reinstalled(new Set(["Notes/n0.md"]));
				h.onServer.splice(0, 2, "Notes/n0.md");
				await h.engine.pushModifiedFiles();
				expect(new Set(h.offered)).toEqual(new Set(["Notes/n0.md"]));
				h.onServer.splice(0, 1, "Notes/n1.md");
				h.clock.now += NOTES_CAP_HOLD_MS;
				await h.engine.selfHealSweep();
				expect(h.offered).toContain("Notes/n1.md");
			});

			test("the list is read once, not on every count", async () => {
				const h = await reinstalled();
				for (let i = 0; i < 20; i++) {
					await h.engine.selfHealSweep();
					h.clock.now += NOTES_CAP_HOLD_MS;
				}
				expect(h.getManifest).toHaveBeenCalledTimes(1);
			});
		});

		test("an answer from before a vault or account switch is ignored", async () => {
			let answer: (v: unknown) => void = () => {};
			const gate = new NotesCapGate(() => 0);
			const check = gate.checkNotesRoom(
				() => new Promise((r) => (answer = r as (v: unknown) => void)) as Promise<"full">,
			);
			gate.reset();
			answer("full");
			await check;
			expect(gate.isCapClosed()).toBe(false);
		});
	});

	test("an upgrade (tier change) reopens the gate and uploads what was held", async () => {
		const gate = new NotesCapGate(() => 0);
		const h = harness(notes(5), { notesCap: 2, capGate: gate });
		await h.join();
		h.engine.hydratePlanState({
			tier: "free",
			attachmentsTextOnly: false,
			maxFileBytes: 1,
			attachmentBytesCap: null,
			updatedAt: 0,
		});
		await h.engine.pushModifiedFiles();
		expect(h.server.created.size).toBe(2);
		expect(gate.isClosed()).toBe(true);

		h.server.raiseCap(Number.POSITIVE_INFINITY);
		h.engine.applyPlanState({
			tier: "pro",
			attachmentsTextOnly: false,
			maxFileBytes: 1,
			attachmentBytesCap: null,
			updatedAt: 1,
		});
		await h.engine.waitForCapResync();

		expect(gate.isClosed()).toBe(false);
		expect(h.server.created.size).toBe(5);
	});
});

describe("catch-up during an upload (prod 2026-10-17: 15 just-uploaded notes trashed)", () => {
	test("a note uploaded while the manifest is in flight is NOT trashed as server-deleted", async () => {
		let h!: ReturnType<typeof harness>;
		let duringFetch: (() => Promise<void>) | null = null;
		const api = makeApi({
			getManifest: mock(async () => {
				const snapshot = [...h.server.paths()];
				// The upload acks AFTER the server built this snapshot.
				await duringFetch?.();
				return {
					notes: snapshot.map((path) => ({ path, content_hash: "h" })),
					attachments: [],
					total_notes: snapshot.length,
					total_attachments: 0,
				};
			}),
		});
		h = harness(["Notes/old.md", "Notes/new.md"], { api });
		await h.join();
		const late = h.files.get("Notes/new.md") as TFile;
		h.files.delete("Notes/new.md");
		await h.engine.pushModifiedFiles(); // old.md synced first
		h.files.set("Notes/new.md", late);
		duringFetch = async () => {
			await h.engine.pushModifiedFiles();
		};

		await h.engine.catchUp();

		expect(h.server.paths().has("Notes/new.md")).toBe(true);
		expect(h.app.fileManager.trashFile).not.toHaveBeenCalled();
	});

	test("a note genuinely deleted on the server is still trashed (the backstop keeps working)", async () => {
		let h!: ReturnType<typeof harness>;
		const api = makeApi({
			getManifest: mock(async () => ({
				notes: [...h.server.paths()]
					.filter((p) => p !== "Notes/gone.md")
					.map((path) => ({ path, content_hash: "h" })),
				attachments: [],
				total_notes: 1,
				total_attachments: 0,
			})),
		});
		h = harness(["Notes/kept.md", "Notes/gone.md"], { api });
		await h.join();
		await h.engine.pushModifiedFiles();

		await h.engine.catchUp();

		expect(h.app.fileManager.trashFile).toHaveBeenCalledTimes(1);
	});
});

describe("note cap gate: lifecycle and every create path (round-3 review)", () => {
	test("a closed gate keeps over-cap untracked files out of sweeps entirely (no per-file reads)", async () => {
		const gate = new NotesCapGate(() => 0);
		const h = harness(notes(200), { notesCap: 5, capGate: gate });
		await h.join();
		await h.engine.pushModifiedFiles();
		expect(gate.isClosed()).toBe(true);
		// Reads of files the server does NOT hold (the over-cap ones). Synced
		// notes may still be re-checked; that is normal sweep work.
		const overCapReads = () =>
			[...h.app.vault.read.mock.calls, ...h.app.vault.cachedRead.mock.calls].filter(
				([f]: [TFile]) => !h.server.paths().has(f.path),
			).length;
		const readsBefore = overCapReads();

		await h.engine.pushModifiedFiles();
		await h.engine.selfHealSweep();

		expect(overCapReads()).toBe(readsBefore);
	});

	test("a vault change or an auth swap resets the gate (it belongs to the old account)", async () => {
		const gate = new NotesCapGate(() => 0);
		const h = harness(notes(3), { notesCap: 1, capGate: gate });
		await h.join();
		await h.engine.pushModifiedFiles();
		expect(gate.isClosed()).toBe(true);
		h.engine.bumpAuthGeneration();
		expect(gate.isClosed()).toBe(false);

		gate.trip("notes_cap_reached");
		await h.engine.resetForVaultChange();
		expect(gate.isClosed()).toBe(false);
	});

	test("a REST cap refusal (markdown over the CRDT size cap) trips the shared gate too", async () => {
		const gate = new NotesCapGate(() => 0);
		const pushNote = mock(async () => {
			throw new LimitExceededError("notes_cap_exceeded", null, "notes_cap", 1, 1);
		});
		const h = harness(["Big/a.md", "Big/b.md", "Big/c.md"], {
			api: makeApi({ pushNote }),
			capGate: gate,
		});
		// Over MAX_CRDT_NOTE_BYTES (4 MB): these take the REST pushNote path.
		const huge = "x".repeat(4 * 1024 * 1024 + 1);
		h.app.vault.read.mockImplementation(async () => huge);
		h.app.vault.cachedRead.mockImplementation(async () => huge);
		await h.join();

		await h.engine.pushModifiedFiles();
		const calls = pushNote.mock.calls.length;
		await h.engine.pushModifiedFiles();

		expect(gate.isClosed()).toBe(true);
		// At most the concurrent first wave; the second sweep sends nothing.
		expect(pushNote.mock.calls.length).toBe(calls);
		expect(calls).toBeLessThanOrEqual(3);
	});
});

describe("vault at the plan folder cap: releasing the hold", () => {
	const refused402 = () =>
		new LimitExceededError("folders_cap_exceeded", "u", "folders_cap", 3, 3);
	const plan = (tier: string, t: number) =>
		({
			tier,
			attachmentsTextOnly: false,
			maxFileBytes: 1_000_000,
			attachmentBytesCap: null,
			updatedAt: t,
		}) as any;

	test("a file refused for its folder goes once there is room", async () => {
		let room = false;
		const pushAttachment = mock(async () => {
			if (!room) throw refused402();
			return { attachment: {} };
		});
		let now = 0;
		const gate = new NotesCapGate(() => now);
		const h = harness(["New/pic.png"], { api: makeApi({ pushAttachment }), capGate: gate });
		await h.join();
		h.engine.applyPlanState(plan("free", 0));
		await h.engine.pushModifiedFiles();
		room = true;
		now += 24 * 3600_000;
		gate.open();
		h.engine.applyPlanState(plan("pro", 1));
		await h.engine.waitForCapResync();
		await h.engine.pushModifiedFiles();
		await h.engine.selfHealSweep();
		expect(pushAttachment.mock.calls.length).toBe(2);
	});

	test.each([
		["an accepted folder delete", (e: any) => e.deleteFolderNow("Old")],
		[
			"a folder delete the server reports",
			(e: any) =>
				e.applyFolderChange({ id: "f1", parent_id: null, name: "Old", deleted: true }),
		],
	])("a refused file waits in the hold, and %s sends it", async (_, free) => {
		let room = false;
		const pushAttachment = mock(async () => {
			if (!room) throw refused402();
			return { attachment: {} };
		});
		const gate = new NotesCapGate(() => 0);
		const h = harness(["New/pic.png"], {
			api: makeApi({ pushAttachment, deleteFolder: mock(async () => ({})) }),
			capGate: gate,
		});
		await h.join();
		for (let i = 0; i < 3; i++) {
			await h.engine.pushModifiedFiles();
			await h.engine.flushQueue();
		}
		expect(pushAttachment.mock.calls.length).toBe(1);
		expect(h.engine.issues.get("New/pic.png")?.category).toBe("folder_limit");

		room = true;
		h.engine.explicitFolders = {
			has: (f: string) => f === "Old",
			covers: (f: string) => f === "Old",
			delete: async () => {},
		} as any;
		await free(h.engine);
		// The delete starts the sweep itself.
		while ((h.engine as any).pushModifiedInFlight) await (h.engine as any).pushModifiedInFlight;
		expect(pushAttachment.mock.calls.length).toBe(2);
		expect(h.engine.issues.get("New/pic.png")).toBeUndefined();
	});

	test("a REST note refused for its folder holds the others", async () => {
		const pushNote = mock(async () => {
			throw refused402();
		});
		const told: string[] = [];
		const gate = new NotesCapGate(
			() => 0,
			(r) => told.push(r),
		);
		const h = harness(["Big/a.md", "Big/b.md", "Big/c.md"], {
			api: makeApi({ pushNote }),
			capGate: gate,
		});
		const huge = "x".repeat(4 * 1024 * 1024 + 1);
		h.app.vault.read.mockImplementation(async () => huge);
		h.app.vault.cachedRead.mockImplementation(async () => huge);
		await h.join();
		for (let i = 0; i < 5; i++) await h.engine.pushModifiedFiles();
		expect(pushNote.mock.calls.length).toBeLessThanOrEqual(3);
		expect(told).toEqual(["folders_cap_exceeded"]);
	});

	test("an upgrade sends the held notes at once", async () => {
		const gate = new NotesCapGate(() => 0);
		const h = harness(["A/1.md", "B/1.md", "C/1.md"], { foldersCap: 1, capGate: gate });
		await h.join();
		h.engine.applyPlanState(plan("free", 0));
		await h.engine.pushModifiedFiles();
		h.server.channel.crdtCreate = async (id, path) => {
			h.server.created.set(id, path);
			return { docId: id, seeded: false, genesisOutcome: null };
		};
		h.engine.applyPlanState(plan("pro", 1));
		await h.engine.waitForCapResync();
		expect(h.server.created.size).toBe(3);
	});

	test("a note in a folder only the server's list knows is not starved", async () => {
		let now = 0;
		const gate = new NotesCapGate(() => now);
		const newOnes = Array.from({ length: 30 }, (_, i) => `N${i}/a.md`);
		const h = harness([...newOnes, "Daily/today.md"], { capGate: gate });
		// The server row for Daily outlives its last note; the manifest lists it.
		h.engine.learnFolders([{ id: "f1", parent_id: null, name: "Daily" }]);
		h.server.channel.crdtCreate = async (id, path) => {
			if (!path.startsWith("Daily/"))
				throw new Error(
					`request failed: ${JSON.stringify({ reason: "folders_cap_reached", limit: 1 })}`,
				);
			h.server.created.set(id, path);
			return { docId: id, seeded: false, genesisOutcome: null };
		};
		await h.join();
		for (let day = 0; day < 200; day++) {
			await h.engine.pushModifiedFiles();
			now += NOTES_CAP_HOLD_MS;
		}
		expect([...h.server.paths()]).toEqual(["Daily/today.md"]);
	});

	test("a folder the server gets after the refusal is not held", async () => {
		const gate = new NotesCapGate(() => 0);
		const h = harness(["A/1.md", "B/1.md"], { foldersCap: 1, capGate: gate });
		await h.join();
		await h.engine.pushModifiedFiles();
		expect(h.engine.capBlocksCreate("C/x.md")).toBe(true);
		// Another device's note lands in C.
		(h.engine as any).stampSyncedRow("C/remote.md", { hash: 1, version: 1, serverNote: true });
		expect(h.engine.capBlocksCreate("C/x.md")).toBe(false);
	});

	test("deleting notes neither ends the hold nor tells again", async () => {
		const told: string[] = [];
		const gate = new NotesCapGate(
			() => 0,
			(r) => told.push(r),
		);
		const h = harness(["A/1.md", "B/1.md", "C/1.md"], { foldersCap: 1, capGate: gate });
		await h.join();
		await h.engine.pushModifiedFiles();
		const send = makeCrdtOpSend({
			channel: () => h.server.channel as any,
			onCreated: () => {},
			onTerminal: () => {},
			capGate: gate,
		});
		for (let i = 0; i < 5; i++) {
			await send({
				id: `d${i}`,
				kind: "delete",
				docId: `x${i}`,
				payload: {},
				enqueuedAt: 0,
				attempts: 0,
			} as any);
			await h.engine.pushModifiedFiles();
		}
		expect(told.length).toBe(1);
	});

	test("a refusal from the old vault does not hold the new one", async () => {
		const told: string[] = [];
		const gate = new NotesCapGate(
			() => 0,
			(r) => told.push(r),
		);
		let vault = "v1";
		let fail!: (e: Error) => void;
		const send = makeCrdtOpSend({
			channel: () =>
				({
					crdtCreate: () =>
						new Promise((_, rej) => {
							fail = rej;
						}),
					crdtDeleteAcked: async () => ({ doc_id: "" }),
				}) as any,
			currentVaultId: () => vault,
			onCreated: () => {},
			onTerminal: () => {},
			capGate: gate,
		});
		const p = send({
			id: "a",
			kind: "create",
			docId: "a",
			payload: { path: "N/a.md" },
			enqueuedAt: 0,
			attempts: 0,
		} as any);
		await Promise.resolve();
		await Promise.resolve();
		vault = "v2";
		gate.reset();
		fail(new Error('request failed: {"reason":"folders_cap_reached","limit":3}'));
		await p;
		expect(gate.holdsFolder("Anything")).toBe(false);
	});

	test("folders that cannot fit do not starve one that can", async () => {
		let now = 0;
		const gate = new NotesCapGate(() => now);
		const deep = Array.from({ length: 6 }, (_, i) => `D${i}/x/y/a.md`);
		const h = harness([...deep, "One/a.md"], { capGate: gate });
		const rows = new Set<string>();
		h.server.channel.crdtCreate = async (id, path) => {
			const parts = path.split("/").slice(0, -1);
			const need = parts
				.map((_, i) => parts.slice(0, i + 1).join("/"))
				.filter((p) => !rows.has(p));
			if (rows.size + need.length > 2)
				throw new Error(
					`request failed: ${JSON.stringify({ reason: "folders_cap_reached", limit: 2 })}`,
				);
			for (const n of need) rows.add(n);
			h.server.created.set(id, path);
			return { docId: id, seeded: false, genesisOutcome: null };
		};
		await h.join();
		for (let i = 0; i < 200; i++) {
			await h.engine.pushModifiedFiles();
			now += NOTES_CAP_HOLD_MS;
		}
		expect([...h.server.paths()]).toEqual(["One/a.md"]);
	});
});

describe("a folder freed by a broadcast (real sweep)", () => {
	const flush = async () => {
		for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
	};
	const setup = async () => {
		const gate = new NotesCapGate(() => 0);
		const api = makeApi({
			listExplicitFolders: async () => {
				await new Promise((r) => setTimeout(r, 5));
				return [];
			},
		});
		const h = harness(["New/a.md", "Old/slow.md"], { capGate: gate, api });
		// Without a list the engine skips the re-read, and nothing is awaited.
		h.engine.explicitFolders = new ExplicitFolders(
			{ read: async () => "[]", write: async () => {}, exists: async () => false } as any,
			"folders.json",
		);
		(h.engine as any).stampSyncedRow("Old/seed.md", { hash: 1, version: 1, serverNote: true });
		const s = { room: false, refused: 0, release: () => {} };
		const slow = new Promise<void>((r) => {
			s.release = r;
		});
		h.server.channel.crdtCreate = async (id, path) => {
			if (path === "Old/slow.md") await slow;
			else if (!s.room) {
				s.refused++;
				throw new Error('request failed: {"reason":"folders_cap_reached","limit":1}');
			}
			h.server.created.set(id, path);
			return { docId: id, seeded: false, genesisOutcome: null };
		};
		await h.join();
		return { h, gate, s };
	};

	test("sends the held note once a push that was running ends", async () => {
		const { h, gate, s } = await setup();
		const push = h.engine.pushModifiedFiles();
		await flush();
		expect(gate.holdsFolder("New")).toBe(true);
		s.room = true;
		await h.engine.resyncFolders({ op: "delete", folder: "Spare" });
		s.release();
		await push;
		h.time.advance(5_000);
		await flush();
		expect(h.server.paths().has("New/a.md")).toBe(true);
	});

	test("deletes that free nothing do not cost a sweep each", async () => {
		const { h, s } = await setup();
		s.release();
		await h.engine.pushModifiedFiles();
		s.refused = 0;
		for (let i = 0; i < 20; i++) {
			await h.engine.resyncFolders({ op: "delete", folder: `S${i}` });
			await flush();
		}
		expect(s.refused).toBeLessThanOrEqual(2);
	});

	test("a freed folder's sweep leaves the one a server-named wait armed", async () => {
		const { h, gate, s } = await setup();
		const push = h.engine.pushModifiedFiles();
		await flush();
		await h.engine.resyncFolders({ op: "delete", folder: "Spare" });
		(h.engine as any).sweepWhenNamedHoldEnds(60_000);
		s.release();
		await push;
		h.time.advance(5_000); // refused again: no room yet
		await flush();
		expect(gate.holdsFolder("New")).toBe(true);
		gate.resetFolders();
		s.room = true;
		h.time.advance(55_000);
		await flush();
		expect(h.server.paths().has("New/a.md")).toBe(true);
	});

	test("a broadcast for the old vault does not end the new vault's hold", async () => {
		const { h, gate } = await setup();
		const resync = h.engine.resyncFolders({ op: "delete", folder: "Spare" });
		await h.engine.resetForVaultChange();
		gate.trip("folders_cap_reached", "New");
		const freed = spyOn(gate, "folderFreed");
		await resync;
		expect(freed).not.toHaveBeenCalled();
	});
});
