/**
 * Tests: connectChannel's reconnect catch-up (main.ts). Plan B1 Task 6 +
 * the deaf-note reconnect-race fix (PR #251).
 *
 * Root cause the race fix addresses: catch-up was triggered from the sync-topic
 * onStatusChange(true), which acks BEFORE the crdt: topic join sets
 * crdtJoined=true. catchupViaSeqReplay → crdt_catchup_since → channel.sendRequest
 * is refused with "crdt topic not joined" until the crdt join lands, so the sole
 * convergence path was silently skipped and never retried (idle notes and
 * cross-device changes never converged until a later reconnect / manual sync).
 * The fix moves the reconcile + re-enroll + catch-up onto channel.onCrdtJoined,
 * which fires only AFTER the crdt join is server-acked.
 *
 * This exercises the REAL connectChannel() (not a reimplementation) via an
 * `Object.create(EngramSyncPlugin.prototype)` fake `this`: real prototype
 * methods (connectChannel, onCrdtTopicJoined, reEnrollOpenCrdtNotes) run with
 * fake data fields, so the actual wiring is under test. The crdt: block wires
 * channel.onCrdtJoined; the heavy CRDT-room objects
 * (createCrdtWiring, CrdtLiveViews) construct against light fakes and are never
 * exercised (syncEngine is stubbed). connectChannel is `private` (genuinely
 * internal), so the cast bypasses the compile-time visibility check without
 * loosening it for production callers.
 */
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	mock,
	spyOn,
	test,
} from "bun:test";
import { TFile } from "obsidian";
import { emitFrontmatter } from "../src/crdt/frontmatter-codec";
import { LiveBindingValue } from "../src/crdt/live/live-binding";
import { ProviderRegistry } from "../src/crdt/provider-registry";
import EngramSyncPlugin from "../src/main";
import * as remoteLog from "../src/remote-log";
import { loadWasmCore, wasmCore, whenWasmCore } from "../src/wasm-core";
import { slowWasm } from "./helpers/slow-wasm";

// An esbuild define that onunload's logger teardown reads.
(globalThis as unknown as { DEV_MODE?: boolean }).DEV_MODE ??= false;

// connectChannel waits for a cold wasm core before it wires the CRDT stack.
beforeAll(() => loadWasmCore());

// connectChannel() unconditionally calls channel.connect() (real NoteChannel),
// which opens a real WebSocket, install an inert mock, mirroring channel.test.ts.
class MockWebSocket {
	static OPEN = 1;
	readyState = MockWebSocket.OPEN;
	onopen: (() => void) | null = null;
	onclose: ((evt: unknown) => void) | null = null;
	onmessage: ((evt: { data: string }) => void) | null = null;
	onerror: ((e: unknown) => void) | null = null;
	constructor(_url: string) {}
	send(_data: string): void {}
	close(): void {}
}
(globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWebSocket;

// The CRDT wiring block probes indexedDB.databases; a bare object makes the probe
// read "not a function" and take the skip-schema-wipe branch (no IDB / localStorage
// needed). Force it per-test: a prior test file in the same run may have set
// indexedDB.databases to a real function, which would otherwise route into
// ensureDocSchema and touch window.localStorage (absent here). Restore after so we
// leave the global as we found it.
const gIdb = globalThis as unknown as { indexedDB?: unknown };
const savedIndexedDB = gIdb.indexedDB;
beforeEach(() => {
	gIdb.indexedDB = {};
});
afterAll(() => {
	gIdb.indexedDB = savedIndexedDB;
});

function flushMicrotasks(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

type FakeOpts = {
	reconcile?: () => Promise<number>;
	lastMapReconcileAt?: number;
	flushQueue?: () => Promise<number>;
	/** The engine's readiness (setReady); ready from the start by default. */
	ready?: { isReady: () => boolean; whenReady: () => Promise<void> };
};

function makeFakeThis(catchup: () => Promise<void>, pull: () => Promise<number>, opts?: FakeOpts) {
	const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
		// Object.create(prototype) gives us the prototype METHODS but none of the
		// class FIELDS, so every field a prototype method touches has to be
		// restated here. onCrdtTopicJoined clears this one (#455).
		planJoinNoticeShown: new Set<string>(),
		// Bumped per crdt: join; a join parked until setReady runs only if latest.
		crdtJoinGen: 0,
		settings: {
			apiUrl: "https://api.example.com",
			apiKey: "key",
			refreshToken: "",
			vaultId: "vault-1",
			userEmail: "a@example.com",
		},
		deviceId: "device-1",
		channelEpoch: 0,
		authProvider: null,
		liveConnected: false,
		everConnected: false,
		// Recently reconciled (now) by default: throttle window closed, so the
		// manifest-reconcile branch is skipped unless a test opens it explicitly.
		lastMapReconcileAt: opts?.lastMapReconcileAt ?? Date.now(),
		crdtManager: null,
		crdtEnrollment: undefined,
		crdtWiring: undefined,
		crdtLiveViews: null,
		noteIdMap: {
			getOrMint: (p: string) => p,
			pathForId: () => null,
			set: () => {},
			toJSON: () => ({}),
		},
		// connectChannel re-points the index room at each new socket (#362). The
		// real field is always initialised, so the double models it rather than
		// the production path defending against its absence.
		indexRoom: {
			setConnected: () => {},
			connect: () => {},
			receive: () => {},
		},
		app: {
			workspace: { getLeavesOfType: () => [] },
			// The resend list's vault-scoped store (#658).
			loadLocalStorage: () => null,
			saveLocalStorage: () => {},
		},
		api: {
			getMe: () => Promise.resolve({ id: "user-1", email: "a@example.com" }),
			failWedgedRequests: () => Promise.resolve(),
		},
		syncEngine: {
			getStatus: () => "idle",
			flushQueue: opts?.flushQueue ?? (() => Promise.resolve(0)),
			clearConfirmedNoteIds: () => {},
			setCrdtJoinRejected: () => {},
			reconcileNoteIdMapFromManifest: opts?.reconcile ?? (() => Promise.resolve(0)),
			// Reconnect convergence replays the seq-ordered op-log over the socket
			// (catchupViaSeqReplay, crdt_catchup_since) — the sole catch-up path.
			catchupViaSeqReplay: catchup,
			isReady: opts?.ready?.isReady ?? (() => true),
			whenReady: opts?.ready?.whenReady ?? (() => Promise.resolve()),
			retryHeldLocalEdits: () => {},
			pull,
			handleStreamEvent: () => Promise.resolve(),
			isUnchangedSynced: () => false,
			isSyncBlocked: () => false,
			// Wired unconditionally by connectChannel; the fake must accept it to
			// reach a clean, error-free assignment. One port patch per lifecycle
			// stage now, so this stub no longer tracks a setter-per-port list.
			setCrdtPorts: () => {},
			// The crdt join settles which rooms survive before reconnecting (#658).
			reopenRoomsOnRejoin: () => {},
			// Engram#2523 S4: the crdt join re-sends unanswered folder ops, and the
			// join reply's features switch them on.
			folderOps: { onReconnect: () => Promise.resolve(), onSyncStatus: () => {} },
			setFolderOpsEnabled: () => Promise.resolve(),
		},
		updateStatusBar: () => {},
	});
	return fake as typeof fake & {
		noteStream?: {
			onStatusChange?: (connected: boolean) => void;
			onCrdtJoined?: () => void;
		};
	};
}

function runConnectChannel(fakeThis: unknown): void {
	(
		EngramSyncPlugin.prototype as unknown as {
			connectChannel: (a: number, e: number) => void;
		}
	).connectChannel.call(fakeThis as never, 0, 0);
}

describe("a device without IndexedDB (#799)", () => {
	// iOS Lockdown Mode removes the global. The ReferenceError used to be logged
	// as "getMe() failed" and retried for as long as the app ran.
	test("is reported once as blocked storage, not retried as a failed getMe()", async () => {
		const fake = makeFakeThis(
			() => Promise.resolve(),
			() => Promise.resolve(0),
		) as any;
		let missing = 0;
		fake.syncEngine.setLocalStoreMissing = () => {
			missing += 1;
		};
		const logged = { error: [] as unknown[][], anomaly: [] as unknown[][] };
		const log = spyOn(remoteLog, "rlog").mockReturnValue({
			info: () => {},
			warn: () => {},
			error: (...a: unknown[]) => logged.error.push(a),
			anomaly: (...a: unknown[]) => logged.anomaly.push(a),
		} as any);
		delete gIdb.indexedDB;
		try {
			runConnectChannel(fake);
			await flushMicrotasks();
			await flushMicrotasks();
			runConnectChannel(fake);
			await flushMicrotasks();
			await flushMicrotasks();
		} finally {
			log.mockRestore();
		}
		// The spy is global, so a timer another test file left behind logs here too.
		expect(logged.error.filter(([category]) => category === "channel")).toEqual([]);
		expect(missing).toBe(2);
		expect(logged.anomaly).toEqual([["crdt", "indexeddb_missing"]]);
	});
});

describe("the engine's document manager", () => {
	// Without one the engine cannot see an edit that is only in a note's file, and
	// an editor opened after an offline start wrote its old text over it (#869).
	test("is there before the first join and through a drop, not while a join is refused", async () => {
		const fake = makeFakeThis(
			() => Promise.resolve(),
			() => Promise.resolve(0),
		);
		const ports: { manager?: unknown } = {};
		fake.syncEngine.setCrdtPorts = ((patch: object) => void Object.assign(ports, patch)) as any;
		runConnectChannel(fake);
		await flushMicrotasks();
		await flushMicrotasks();
		const manager = (fake as any).crdtManager;
		expect(manager).toBeTruthy();
		const views = (fake as any).crdtLiveViews;
		const poke = spyOn(views, "pokeEditors");
		// What an editor opened now would bind through.
		const editor = { state: { doc: "", field: () => undefined } };
		const coordinator = () => (new LiveBindingValue(editor as any) as any).boundCoordinator;
		expect(coordinator() === views).toBe(true);
		expect(ports.manager === manager).toBe(true);

		fake.noteStream?.onStatusChange?.(false);
		expect(ports.manager === manager).toBe(true);
		(fake.noteStream as any).onCrdtJoinError("read_only_vault");
		expect(ports.manager).toBeNull();
		// The editors let go as well: the coordinator is what they bind through.
		expect(coordinator()).toBeNull();
		expect(poke).toHaveBeenCalledTimes(1);
		// The socket drops and comes back: still refused, until a join works.
		fake.noteStream?.onStatusChange?.(false);
		fake.noteStream?.onStatusChange?.(true);
		expect(ports.manager).toBeNull();
		expect(coordinator()).toBeNull();
		fake.noteStream?.onCrdtJoined?.();
		expect(ports.manager === manager).toBe(true);
		expect(coordinator() === views).toBe(true);
		expect(poke).toHaveBeenCalledTimes(2);
	});
});

describe("the startup check of files edited while the app was closed (#845)", () => {
	const settle = () => new Promise((r) => setTimeout(r, 60));
	const setup = () => {
		const fake = makeFakeThis(
			() => Promise.resolve(),
			() => Promise.resolve(0),
		) as any;
		fake.app.vault = {
			getMarkdownFiles: () => [new TFile("a.md")],
			cachedRead: () => Promise.resolve("edited"),
		};
		const fold = mock((_f: unknown, _id: string, text: string) => Promise.resolve(text));
		const mint = mock((p: string) => p);
		fake.noteIdMap.getOrMint = mint;
		Object.assign(fake.syncEngine, {
			startupNoteOf: (f: TFile) => mint(f.path),
			needsColdReconcile: () => true,
			awaitsUpload: () => false,
			isLoadUndecided: () => false,
			foldColdEdit: fold,
			resetForVaultChange: () => Promise.resolve(),
		});
		fake.api = { ...fake.api, setVaultId: () => {} };
		return { fake, fold, mint };
	};
	let doc: { mockRestore: () => void };
	beforeEach(() => {
		doc = spyOn(ProviderRegistry.prototype, "projectedText").mockResolvedValue("old");
	});
	afterEach(() => doc.mockRestore());

	for (const docsFirst of [true, false])
		test(`runs once, the docs ${docsFirst ? "first" : "after it was asked for"}`, async () => {
			const { fake, fold } = setup();
			if (!docsFirst) void fake.reconcileColdNotes();
			runConnectChannel(fake);
			await settle();
			if (docsFirst) void fake.reconcileColdNotes();
			await settle();
			expect(fold.mock.calls.map((c) => c.slice(1))).toEqual([["a.md", "edited"]]);
		});

	test("does not run while the user still has to pick a direction", async () => {
		const { fake, fold, mint } = setup();
		void fake.reconcileColdNotes();
		fake.syncEngine.isSyncBlocked = () => true;
		runConnectChannel(fake);
		await settle();
		expect(fold).not.toHaveBeenCalled();
		expect(mint).not.toHaveBeenCalled();
	});

	for (const blockedFirst of [false, true])
		test(`a check that waited is not run for another vault (gate shut before: ${blockedFirst})`, async () => {
			const { fake, mint } = setup();
			void fake.reconcileColdNotes();
			if (blockedFirst) {
				fake.syncEngine.isSyncBlocked = () => true;
				runConnectChannel(fake);
				await settle();
				fake.crdtManager = null;
				fake.crdtWiring = null;
				fake.syncEngine.isSyncBlocked = () => false;
			}
			await fake.discardVaultScopedState("vault-2");
			runConnectChannel(fake);
			await settle();
			expect(mint).not.toHaveBeenCalled();
		});

	test("reads few files at once, and stops at a vault change", async () => {
		const { fake, mint } = setup();
		const reads: (() => void)[] = [];
		fake.app.vault.getMarkdownFiles = () =>
			Array.from({ length: 50 }, (_, i) => new TFile(`${i}.md`));
		fake.app.vault.cachedRead = () => new Promise<string>((r) => reads.push(() => r("edited")));
		fake.crdtManager = { getText: () => {}, projectedText: () => Promise.resolve("old") };
		const pass = fake.reconcileColdNotes();
		await settle();
		expect(reads.length).toBe(4);
		fake.crdtManager = null;
		for (const done of reads) done();
		await pass;
		expect(reads.length).toBe(4);
		expect(mint).not.toHaveBeenCalled();
	});
});

describe("connectChannel reconnect catch-up", () => {
	test("catch-up is deferred to onCrdtJoined, not fired on the sync-topic ack", async () => {
		// Reproduces the deaf-note race: the sync topic acks (onStatusChange true)
		// BEFORE the crdt: topic join. Catch-up must NOT run yet: its sendRequest
		// would be refused as "crdt topic not joined" and silently dropped.
		const catchup = mock(() => Promise.resolve());
		const pull = mock(() => Promise.resolve(0));
		const fakeThis = makeFakeThis(catchup, pull);

		runConnectChannel(fakeThis);
		await flushMicrotasks();
		await flushMicrotasks();

		// Sync topic acked, crdt topic NOT joined yet.
		fakeThis.noteStream?.onStatusChange?.(true);
		await flushMicrotasks();
		await flushMicrotasks();
		expect(catchup).not.toHaveBeenCalled();

		// crdt: topic join acked, NOW catch-up runs, exactly once.
		fakeThis.noteStream?.onCrdtJoined?.();
		await flushMicrotasks();
		await flushMicrotasks();
		await flushMicrotasks();
		expect(catchup).toHaveBeenCalledTimes(1);
	});

	test("on crdt join the engine runs socket seq-replay, not REST pull", async () => {
		const catchup = mock(() => Promise.resolve());
		const pull = mock(() => Promise.resolve(0));
		const fakeThis = makeFakeThis(catchup, pull);

		runConnectChannel(fakeThis);
		await flushMicrotasks();
		await flushMicrotasks();

		fakeThis.noteStream?.onCrdtJoined?.();
		await flushMicrotasks();
		await flushMicrotasks();
		await flushMicrotasks();

		expect(catchup).toHaveBeenCalled();
		expect(pull).not.toHaveBeenCalled();
	});

	test("crdt join drains the durable queue AFTER catch-up (Phase E3 — socket is the only delivery path)", async () => {
		// A crdt edit captured while the topic was down (e.g. held behind its
		// create-ack) sits in the durable queue; the drain deliberately skips
		// it until the topic is LIVE. Without this kick it waits for the next
		// periodic flush (~20s+) — e2e test_82's push stalled past the assert
		// window (CI 29945060029). The deleted REST /updates fallback used to
		// deliver regardless of topic state, masking the missing kick.
		const order: string[] = [];
		const catchup = mock(() => {
			order.push("catchup");
			return Promise.resolve();
		});
		const pull = mock(() => Promise.resolve(0));
		const flushQueue = mock(() => {
			order.push("flush");
			return Promise.resolve(0);
		});
		const fakeThis = makeFakeThis(catchup, pull, { flushQueue });

		runConnectChannel(fakeThis);
		await flushMicrotasks();
		await flushMicrotasks();

		fakeThis.noteStream?.onCrdtJoined?.();
		await flushMicrotasks();
		await flushMicrotasks();
		await flushMicrotasks();

		expect(flushQueue).toHaveBeenCalled();
		expect(order).toEqual(["catchup", "flush"]);
	});

	test("a crdt join after the throttle window reconciles the noteIdMap before catchup", async () => {
		const order: string[] = [];
		const catchup = mock(() => {
			order.push("catchup");
			return Promise.resolve();
		});
		const pull = mock(() => Promise.resolve(0));
		const reconcile = mock(() => {
			order.push("reconcile");
			return Promise.resolve(1); // discovers 1 new id
		});
		// Never reconciled (map is stale/empty) — throttle window is open.
		const fakeThis = makeFakeThis(catchup, pull, { reconcile, lastMapReconcileAt: 0 });

		runConnectChannel(fakeThis);
		await flushMicrotasks();
		await flushMicrotasks();

		fakeThis.noteStream?.onCrdtJoined?.();
		await flushMicrotasks();
		await flushMicrotasks();
		await flushMicrotasks();

		expect(reconcile).toHaveBeenCalledTimes(1);
		expect(catchup).toHaveBeenCalled();
		expect(order).toEqual(["reconcile", "catchup"]);
	});

	test("two crdt joins within the throttle window run the reconcile once", async () => {
		const catchup = mock(() => Promise.resolve());
		const pull = mock(() => Promise.resolve(0));
		const reconcile = mock(() => Promise.resolve(0));
		const fakeThis = makeFakeThis(catchup, pull, { reconcile, lastMapReconcileAt: 0 });

		runConnectChannel(fakeThis);
		await flushMicrotasks();
		await flushMicrotasks();

		// A reconnect storm: two crdt joins back-to-back, well inside the window.
		fakeThis.noteStream?.onCrdtJoined?.();
		fakeThis.noteStream?.onCrdtJoined?.();
		await flushMicrotasks();
		await flushMicrotasks();
		await flushMicrotasks();

		expect(reconcile).toHaveBeenCalledTimes(1);
	});
});

// #738 review: on a restart the crdt: join can land while Obsidian is still
// indexing the vault (before setReady). Every rejoin step reads the vault
// (folder moves, the manifest reconcile's orphan sweep, the catch-up, the queue
// flush), so the whole handler waits for setReady instead of each callee
// gating itself.
describe("a crdt join before the vault is indexed", () => {
	function restarting() {
		const calls: string[] = [];
		let ready = false;
		let markReady = () => {};
		const readyP = new Promise<void>((r) => {
			markReady = () => {
				ready = true;
				r();
			};
		});
		const fakeThis = makeFakeThis(
			async () => {
				calls.push("catch-up");
			},
			() => Promise.resolve(0),
			{
				lastMapReconcileAt: 0,
				reconcile: async () => {
					calls.push("reconcile");
					return 0;
				},
				flushQueue: async () => {
					calls.push("flush");
					return 0;
				},
				ready: { isReady: () => ready, whenReady: () => readyP },
			},
		);
		fakeThis.syncEngine.folderOps.onReconnect = async () => {
			calls.push("folder ops");
		};
		Object.assign(fakeThis, {
			crdtOpQueue: {
				onJoined: async () => {
					calls.push("note ops");
				},
			},
		});
		return { fakeThis, calls, markReady };
	}

	async function settle(): Promise<void> {
		for (let i = 0; i < 4; i++) await flushMicrotasks();
	}

	function setJoined(fakeThis: { noteStream?: unknown }, joined: boolean): void {
		(fakeThis.noteStream as { crdtJoined: boolean }).crdtJoined = joined;
	}

	test("waits for setReady, then runs every step once, in order", async () => {
		const { fakeThis, calls, markReady } = restarting();
		runConnectChannel(fakeThis);
		await settle();

		// Two joins land during indexing (a reconnect flap).
		setJoined(fakeThis, true);
		fakeThis.noteStream?.onCrdtJoined?.();
		fakeThis.noteStream?.onCrdtJoined?.();
		await settle();
		expect(calls).toEqual([]);

		markReady();
		await settle();
		expect(calls).toEqual(["folder ops", "note ops", "reconcile", "catch-up", "flush"]);
	});

	test("a socket that dropped while waiting runs nothing; the next join does", async () => {
		const { fakeThis, calls, markReady } = restarting();
		runConnectChannel(fakeThis);
		await settle();

		setJoined(fakeThis, true);
		fakeThis.noteStream?.onCrdtJoined?.();
		setJoined(fakeThis, false);
		markReady();
		await settle();
		expect(calls).toEqual([]);

		// The rejoin after ready runs straight away, nothing left waiting.
		setJoined(fakeThis, true);
		fakeThis.noteStream?.onCrdtJoined?.();
		await settle();
		expect(calls).toEqual(["folder ops", "note ops", "reconcile", "catch-up", "flush"]);
	});
});

// The index room's connect/disconnect wiring (#362). Round 4 found this
// untested: the round-2 regression test called `setConnected(false)` itself and
// asserted on IndexRoom, which already had that capability — so it passed
// against the unfixed main.ts and the real fix could be deleted with a green
// suite. This drives the actual handlers.
describe("index room connect/disconnect wiring", () => {
	test("a disconnect marks the index room offline, so a rejoin re-handshakes", async () => {
		const calls: boolean[] = [];
		const fakeThis = makeFakeThis(
			() => Promise.resolve(),
			() => Promise.resolve(0),
		);
		fakeThis.indexRoom = {
			setConnected: (v: boolean) => calls.push(v),
			connect: () => {},
			receive: () => {},
		};

		await EngramSyncPlugin.prototype.connectChannel.call(fakeThis as never);
		fakeThis.noteStream?.onStatusChange?.(true);
		fakeThis.noteStream?.onStatusChange?.(false);

		// Without this the room stays marked connected across the drop, so
		// connect() finds no false->true edge on rejoin and never sends syncStep1.
		expect(calls).toContain(false);
	});

	test("the crdt join advertises the index room", async () => {
		let connected = 0;
		const fakeThis = makeFakeThis(
			() => Promise.resolve(),
			() => Promise.resolve(0),
		);
		fakeThis.indexRoom = {
			setConnected: () => {},
			connect: () => connected++,
			receive: () => {},
		};

		await EngramSyncPlugin.prototype.connectChannel.call(fakeThis as never);
		fakeThis.noteStream?.onCrdtJoined?.();

		expect(connected).toBe(1);
	});
});

describe("connectChannel and a wasm core that does not settle", () => {
	const joined = async (f: ReturnType<typeof makeFakeThis>, ms: number) => {
		for (let t = 0; t < ms && !f.noteStream?.onCrdtJoined; t += 5)
			await new Promise((r) => setTimeout(r, 5));
		return Boolean(f.noteStream?.onCrdtJoined);
	};
	const connect = () => {
		const f = makeFakeThis(
			() => Promise.resolve(),
			() => Promise.resolve(0),
		);
		runConnectChannel(f);
		return f;
	};

	test("sync starts at the deadline, and a reconnect does not wait again", async () => {
		const slow = slowWasm();
		try {
			const first = connect();
			expect(await joined(first, 40)).toBe(false);
			await slow.expire();
			expect(await joined(first, 3_000)).toBe(true);
			// A second wait would hang: nothing expires it.
			expect(await joined(connect(), 3_000)).toBe(true);
			expect(await slow.loads()).toBe(1);
		} finally {
			slow.restore();
			await loadWasmCore();
		}
	});

	test("a core that lands late does not change the render on a reconnect", async () => {
		const slow = slowWasm();
		try {
			const first = connect();
			await slow.expire();
			expect(await joined(first, 3_000)).toBe(true);
			slow.release();
			for (let i = 0; i < 200 && !wasmCore(); i++)
				await new Promise((r) => setTimeout(r, 10));
			expect(wasmCore()).toBeDefined();
			expect(await joined(connect(), 3_000)).toBe(true);
			expect(emitFrontmatter(["yes"], { yes: "1" })).toBe("yes: 1\n");
		} finally {
			slow.restore();
			await loadWasmCore();
		}
	});
});

describe("unloading while connectChannel waits", () => {
	const plugin = () => {
		const f = makeFakeThis(
			() => Promise.resolve(),
			() => Promise.resolve(0),
		);
		Object.assign(f, { legalNoticeToasts: new Map(), savePluginData: () => Promise.resolve() });
		Object.assign(f.api, { beacon: { flush: () => {} } });
		Object.assign(f.syncEngine, {
			stashPendingAttachmentDeletes: () => Promise.resolve(),
			getLastSync: () => 0,
			destroy: () => {},
		});
		Object.assign(f.noteIdMap, { flushNow: () => {} });
		Object.assign(f.indexRoom, { destroy: () => {} });
		return f;
	};
	const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
	let sockets = 0;
	class CountedWebSocket extends MockWebSocket {
		constructor(url: string) {
			super(url);
			sockets++;
		}
	}
	const g = globalThis as unknown as { WebSocket: unknown };
	beforeEach(() => {
		sockets = 0;
		g.WebSocket = CountedWebSocket;
	});
	afterAll(() => {
		g.WebSocket = MockWebSocket;
	});

	for (const unload of [false, true]) {
		test(`for the wasm core: ${unload ? "no socket opens afterwards" : "the socket opens if it stays loaded"}`, async () => {
			const slow = slowWasm();
			try {
				const f = plugin();
				runConnectChannel(f);
				await slow.loads();
				expect(sockets).toBe(0);
				if (unload) f.onunload();
				await slow.expire();
				await whenWasmCore();
				await wait(50);
				expect(sockets).toBe(unload ? 0 : 1);
				expect(Boolean(f.crdtWiring)).toBe(!unload);
			} finally {
				slow.restore();
				await loadWasmCore();
			}
		});

		test(`for getMe: ${unload ? "no socket opens afterwards" : "the socket opens if it stays loaded"}`, async () => {
			const f = plugin();
			let answer!: (me: { id: string; email: string }) => void;
			f.api.getMe = () => new Promise((r) => (answer = r));
			runConnectChannel(f);
			if (unload) f.onunload();
			answer({ id: "user-1", email: "a@example.com" });
			await wait(50);
			expect(sockets).toBe(unload ? 0 : 1);
		});
	}
});

describe("connectChannel server-features wiring", () => {
	test("join-reply features reach the api; a superseded channel's late reply does not", async () => {
		const fakeThis = makeFakeThis(
			() => Promise.resolve(),
			() => Promise.resolve(0),
		);
		const setRaw = mock((_on: boolean) => {});
		const setRawDown = mock((_on: boolean) => {});
		const setBatch = mock((_on: boolean) => {});
		const setHashMatch = mock((_on: boolean) => {});
		const setBase = mock((_on: boolean) => {});
		const setDirect = mock((_on: boolean) => {});
		const setChunked = mock((_on: boolean) => {});
		const setFormats = mock((_f: unknown) => {});
		const learnVersion = mock(async () => {});
		Object.assign(fakeThis.api as object, {
			setRawAttachmentUpload: setRaw,
			setRawAttachmentDownload: setRawDown,
			setAttachmentBatchDelete: setBatch,
			setAttachmentHashMatch: setHashMatch,
			setAttachmentBaseHash: setBase,
			setDirectAttachments: setDirect,
			setChunkedAttachmentUpload: setChunked,
			setAttachmentFormats: setFormats,
			learnServerVersion: learnVersion,
		});

		runConnectChannel(fakeThis);
		await flushMicrotasks();
		await flushMicrotasks();
		const stale = fakeThis.noteStream as unknown as {
			onServerFeatures: (f: {
				rawAttachmentUpload: boolean;
				rawAttachmentDownload: boolean;
				attachmentHashMatch?: boolean;
				attachmentBaseHash?: boolean;
				directAttachments?: boolean;
				attachmentFormats?: unknown;
				chunkedAttachmentUpload?: boolean;
			}) => void;
		};

		stale.onServerFeatures({
			rawAttachmentUpload: true,
			rawAttachmentDownload: false,
			attachmentHashMatch: true,
			attachmentBaseHash: true,
			directAttachments: true,
			attachmentFormats: [2, 3],
			chunkedAttachmentUpload: true,
		});
		expect(setRaw).toHaveBeenCalledWith(true);
		expect(setFormats).toHaveBeenCalledWith([2, 3]);
		expect(setDirect).toHaveBeenCalledWith(true);
		expect(setChunked).toHaveBeenCalledWith(true);
		expect(setHashMatch).toHaveBeenCalledWith(true);
		expect(setBase).toHaveBeenCalledWith(true);
		expect(setRawDown).toHaveBeenCalledWith(false);
		// The backend release (gates room-free diffs) is learned once per join.
		expect(learnVersion).toHaveBeenCalledTimes(1);

		// A backend switch bumps the epoch (and the api reset turns raw off);
		// the old channel's join reply landing afterwards must not re-enable it.
		setRaw.mockClear();
		setRawDown.mockClear();
		fakeThis.channelEpoch++;
		setBatch.mockClear();
		setHashMatch.mockClear();
		setBase.mockClear();
		setDirect.mockClear();
		setFormats.mockClear();
		stale.onServerFeatures({
			rawAttachmentUpload: true,
			rawAttachmentDownload: true,
			attachmentBatchDeleteOrigin: true,
			attachmentHashMatch: true,
			attachmentBaseHash: true,
			directAttachments: true,
		});
		expect(setRaw).not.toHaveBeenCalled();
		expect(setDirect).not.toHaveBeenCalled();
		expect(setFormats).not.toHaveBeenCalled();
		expect(setBatch).not.toHaveBeenCalled();
		expect(setHashMatch).not.toHaveBeenCalled();
		expect(setBase).not.toHaveBeenCalled();
		expect(setRawDown).not.toHaveBeenCalled();
		expect(learnVersion).toHaveBeenCalledTimes(1);
	});
});

// #658 delta review: the rejoin keep set must hold every note the user can
// see, not only markdown leaves. A canvas file-node embed or a hover editor is
// a live CM binding with no MarkdownView leaf, and an open canvas leaf has no
// binding at all; dropping either left an open view without its room.
describe("openCrdtNoteIds: the notes the rejoin keeps", () => {
	test("markdown leaves, canvas leaves AND live bindings outside any leaf", async () => {
		const { MarkdownView, TFile } = await import("obsidian");
		const md = Object.assign(new MarkdownView(), { file: new TFile("Notes/a.md") });
		const canvas = { file: new TFile("Boards/b.canvas") };
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			app: {
				workspace: {
					getLeavesOfType: (type: string) =>
						type === "markdown"
							? [{ view: md }]
							: type === "canvas"
								? [{ view: canvas }]
								: [],
				},
			},
			crdtLiveViews: { boundPaths: () => ["Notes/a.md", "Notes/embedded.md"] },
			noteIdMap: { getOrMint: (p: string) => `id:${p}` },
		});

		const ids = (fake as { openCrdtNoteIds(): string[] }).openCrdtNoteIds();

		expect(ids.sort()).toEqual(["id:Boards/b.canvas", "id:Notes/a.md", "id:Notes/embedded.md"]);
	});
});

describe("periodic poll", () => {
	test("flushes the queue after the catch-up, so held REST replays get a trigger", async () => {
		const pollFlush = mock(() => Promise.resolve());
		const fakeThis = {
			syncInterval: null as unknown,
			hasAuthConfigured: () => true,
			registerInterval: () => {},
			syncEngine: {
				catchUp: () => Promise.resolve({ files: 0, deletes: 0 }),
				pollFlush,
				runSelfHealSweep: () => Promise.resolve(),
			},
		};
		let tick: (() => void) | undefined;
		const g = globalThis as unknown as { window?: Record<string, unknown> };
		const prev = g.window;
		g.window = {
			...(prev ?? {}),
			clearInterval: () => {},
			setInterval: (fn: () => void) => {
				tick = fn;
				return 1;
			},
		};
		try {
			(
				EngramSyncPlugin.prototype as unknown as { startSyncInterval: () => void }
			).startSyncInterval.call(fakeThis);
			tick?.();
			await flushMicrotasks();
			await flushMicrotasks();
			await flushMicrotasks();
			expect(pollFlush).toHaveBeenCalledTimes(1);
		} finally {
			g.window = prev;
		}
	});
});
