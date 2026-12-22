/**
 * Engram-obsidian#817: edits written to a closed note about once a second
 * ended in "(conflict <stamp>)" copies although no one else wrote the note.
 *
 * The server sends a device its own update back. When that echo lands after
 * the NEXT disk edit, the drift capture folds that edit into the doc, and the
 * echo itself changes nothing, so no flush runs and the baseline and merge
 * base stay one edit behind the doc. The edit's own push normally repairs
 * that. When a catch-up row stops the push (held behind a staged convergence,
 * or skipped as an echo), the next edit meets the stale base. Three writers
 * then make a copy; there is one test for each.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import * as decoding from "lib0/decoding";
import { TFile } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { NoteIdMap } from "../src/crdt/note-id-map";
import type { ProviderRegistry } from "../src/crdt/provider-registry";
import { fromB64 } from "../src/crdt/wire";
import { createCrdtWiring } from "../src/crdt/wiring";
import { fnv1a, SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const PATH = "ticks.md";
const START = "ticks start";
let runs = 0;
const settle = () => new Promise((r) => setTimeout(r, 50));
let reg: ProviderRegistry | null = null;

afterEach(async () => {
	await reg?.destroyAll();
	reg = null;
});

/** The Yjs update inside a sync frame. */
function updateOf(b64: string): Uint8Array {
	const dec = decoding.createDecoder(fromB64(b64));
	decoding.readVarUint(dec); // message kind
	decoding.readVarUint(dec); // sync step
	return decoding.readVarUint8Array(dec);
}

/** What outlives an app restart: disk, IndexedDB, the resend marks, sync
 *  state, the durable queue. */
interface Kept {
	ID: string;
	disk: Map<string, string>;
	server: Y.Doc;
	marks: Map<string, unknown>;
	syncState: any;
	queue: any[];
}

async function setup(serverHash?: string, kept?: Kept) {
	const ID = kept?.ID ?? `id-self-echo-${++runs}`;
	const disk = kept?.disk ?? new Map<string, string>([[PATH, START]]);
	const marks = kept?.marks ?? new Map<string, unknown>();
	/** The live socket: `up` delivers, `refused` is a topic that is not joined,
	 *  `lost` takes the frame and the server never applies it. */
	const net = { mode: "up" as "up" | "refused" | "lost" };
	const files = new Map<string, TFile>();
	const fileFor = (p: string) => {
		const f = files.get(p) ?? new TFile(p);
		files.set(p, f);
		return f;
	};
	const find = (p: string) => (disk.has(p) ? fileFor(p) : null);
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: find,
			getFileByPath: find,
			getFolderByPath: () => ({}),
			createFolder: async () => undefined,
			cachedRead: async (f: TFile) => disk.get(f.path) ?? "",
			read: async (f: TFile) => disk.get(f.path) ?? "",
			modify: async (f: TFile, c: string) => void disk.set(f.path, c),
			process: async (f: TFile, fn: (s: string) => string) =>
				void disk.set(f.path, fn(disk.get(f.path) ?? "")),
			create: async (p: string, c: string) => {
				disk.set(p, c);
				return fileFor(p);
			},
			getMarkdownFiles: () => [...disk.keys()].map(fileFor),
			getFiles: () => [...disk.keys()].map(fileFor),
			getName: () => "Test Vault",
			adapter: { exists: async (p: string) => disk.has(p) },
		},
		fileManager: { trashFile: async (f: TFile) => void disk.delete(f.path) },
		workspace: { getActiveViewOfType: () => null },
	} as any;

	const server = kept?.server ?? new Y.Doc();
	const map = new NoteIdMap();
	const engine = new SyncEngine(
		app,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS },
		mock().mockResolvedValue(undefined),
	);
	const wiring = createCrdtWiring({
		ackScope: () => "s",
		noteIdMap: map,
		syncEngine: engine,
		canSendLive: () => true,
		isBound: () => false,
		resendStore: {
			load: (key: string) => marks.get(key),
			save: (key: string, value: unknown) => void marks.set(key, value),
		},
		sendCrdt: (_id: string, b64: string) => {
			if (net.mode === "refused") return false;
			const dec = decoding.createDecoder(fromB64(b64));
			decoding.readVarUint(dec);
			if (net.mode === "up" && decoding.readVarUint(dec) === 2) {
				Y.applyUpdate(server, updateOf(b64));
			}
			return true;
		},
	} as any);
	reg = wiring.manager as ProviderRegistry;
	engine.setCrdtManager(reg);
	engine.setNoteIdMap(map);
	engine.setLiveBoundCheck(() => false);
	engine.setCrdtLiveCheck(() => net.mode !== "refused");
	engine.setCrdtEnrollment(wiring.enrollment);
	engine.setCrdtPorts({
		docUpdate: async (_id: string, b64: string) => {
			if (net.mode !== "up") throw new Error("not joined");
			Y.applyUpdate(server, updateOf(b64));
			return { head: "h" };
		},
	} as any);
	engine.setReady();
	map.set(PATH, ID);
	engine.importSyncState(
		kept?.syncState ?? { [PATH]: { hash: fnv1a(START), crdtHead: "h", serverHash } },
	);
	if (kept) engine.loadQueue(kept.queue);
	reg.setConnected(true);
	if (!kept) {
		server.getText("content").insert(0, START);
		await reg.applyRemoteUpdate(ID, Y.encodeStateAsUpdate(server));
	}
	const registry = reg;
	return {
		disk,
		/** A catch-up row: the server's copy of the note. */
		row: (content: string, hash: string, version: number) =>
			engine.applyChange({
				path: PATH,
				id: ID,
				title: "ticks",
				content,
				content_hash: hash,
				version,
				seq: version,
				folder: "",
				tags: [],
				mtime: 0,
				updated_at: "",
				deleted: false,
			} as any),
		/** The staged convergence's handshake finished. */
		converged: () => engine.commitCrdtConvergence(ID),
		append: (s: string) => disk.set(PATH, disk.get(PATH) + s),
		push: () => engine.pushFile(fileFor(PATH)),
		/** The server sends back ops this device already holds. */
		selfEcho: (update: Uint8Array) => engine.applyPushedNoteUpdate(ID, update, "h"),
		/** Another device types at the top of the note. */
		remoteEdit: async (s: string) => {
			const before = Y.encodeStateVector(server);
			server.getText("content").insert(0, s);
			await engine.applyPushedNoteUpdate(ID, Y.encodeStateAsUpdate(server, before), "h2");
			await settle();
		},
		net,
		serverText: () => server.getText("content").toString(),
		/** An edit made while the app was closed, found at startup. */
		coldEdit: () =>
			engine.foldColdEdit(
				fileFor(PATH),
				ID,
				disk.get(PATH) ?? "",
				async () => disk.get(PATH) ?? "",
			),
		/** The crdt topic joined again. */
		rejoin: async () => {
			net.mode = "up";
			registry.setConnected(false);
			engine.reopenRoomsOnRejoin([]);
			registry.setConnected(true);
			await engine.flushQueue();
			await settle();
		},
		sweep: () => engine.selfHealSweep(),
		/** Quit now, start again with what survives. */
		restart: async () => {
			const syncState = structuredClone(engine.exportSyncState());
			const queue = structuredClone((engine as any).queue.persistable());
			await registry.destroyAll();
			return setup(undefined, { ID, disk, server, marks, syncState, queue });
		},
		docState: () => registry.encodeStateAsUpdate(ID),
		docText: () => registry.projectedText(ID),
		copies: () => [...disk.keys()].filter((p) => p.includes("(conflict")),
		/** Another device deleted the note: as a catch-up row, or live. */
		remoteDelete: (route: "row" | "live") =>
			route === "row"
				? engine.applyChange({
						path: PATH,
						note_id: ID,
						title: "ticks",
						folder: "",
						tags: [],
						mtime: 0,
						updated_at: "",
						deleted: true,
						seq: 9,
					} as any)
				: engine.handleStreamEvent({
						event_type: "delete",
						kind: "note",
						path: PATH,
						id: ID,
						seq: 9,
					} as any),
	};
}

const all = `${START} T1. T2. T3.`;

test("the edit's push is held behind a convergence: the next edit merges, no copy", async () => {
	const n = await setup("h0");
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();
	await n.row(`${START} T1.`, "h1", 1); // our own edit, back from the server

	n.append(" T2.");
	expect(await n.push()).toBe(false); // held
	await n.selfEcho(echoOfT1); // the capture takes T2 into the doc
	expect(await n.docText()).toBe(`${START} T1. T2.`);
	n.append(" T3.");
	await n.converged();
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH), doc: await n.docText() }).toEqual({
		copies: [],
		disk: all,
		doc: all,
	});
});

test("a row equal to disk is recorded after the capture: the next edit merges, no copy", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	await n.row(`${START} T1. T2.`, "h2", 2);
	await n.push(); // skipped as an echo
	n.append(" T3.");
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH), doc: await n.docText() }).toEqual({
		copies: [],
		disk: all,
		doc: all,
	});
});

test("a row holding the captured edit is not a remote change: no drift copy", async () => {
	const n = await setup("h0");
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	n.append(" T3.");
	await n.row(`${START} T1. T2.`, "h2", 2);

	expect(n.copies()).toEqual([]);
});

test("control: the same edits with T2's push in between stay clean", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	await n.push();
	n.append(" T3.");
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH) }).toEqual({ copies: [], disk: all });
});

test("an edit made while the app was closed is a merge base too", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.coldEdit();
	n.append(" T2.");
	await n.push();
	expect({ copies: n.copies(), disk: n.disk.get(PATH), server: n.serverText() }).toEqual({
		copies: [],
		disk: `${START} T1. T2.`,
		server: `${START} T1. T2.`,
	});
});

// The capture records the baseline, so the edit's own push skips as an echo.
// Nothing but the capture's delivery carries it from there.
describe("a captured edit reaches the server although its push skips", () => {
	const want = `${START} T1. T2.`;

	/** T1 synced, then T2 captured by T1's echo with the socket in `mode`. */
	async function captured(mode: "up" | "refused" | "lost") {
		const n = await setup();
		n.append(" T1.");
		await n.push();
		const echoOfT1 = await n.docState();
		expect(n.serverText()).toBe(`${START} T1.`);
		n.net.mode = mode;
		n.append(" T2.");
		await n.selfEcho(echoOfT1);
		expect(await n.push()).toBe(false); // the echo skip
		return n;
	}

	test("channel up", async () => {
		const n = await captured("up");
		expect(n.serverText()).toBe(want);
	});

	test("channel down: delivered after the reconnect", async () => {
		const n = await captured("refused");
		expect(n.serverText()).toBe(`${START} T1.`);
		await n.rejoin();
		expect(n.serverText()).toBe(want);
	});

	test("the server drops the frame, the socket stays up: the periodic sweep re-sends", async () => {
		const n = await captured("lost");
		expect(n.serverText()).toBe(`${START} T1.`);
		n.net.mode = "up";
		await n.sweep();
		expect(n.serverText()).toBe(want);
	});

	test("the server drops the frame, then the socket rejoins", async () => {
		const n = await captured("lost");
		await n.rejoin();
		expect(n.serverText()).toBe(want);
	});

	for (const mode of ["refused", "lost"] as const) {
		test(`the app restarts before the ack (frame ${mode})`, async () => {
			const n = await (await captured(mode)).restart();
			expect(n.serverText()).toBe(`${START} T1.`);
			await n.rejoin();
			expect({ server: n.serverText(), disk: n.disk.get(PATH), copies: n.copies() }).toEqual({
				server: want,
				disk: want,
				copies: [],
			});
		});
	}
});

// A recorded baseline says "disk is synced", so a remote delete would trash an
// edit that never reached the server without the copy that protects it.
describe("a remote delete keeps a copy of a folded edit the server may lack", () => {
	const want = `${START} T1. T2.`;

	/** T1 synced, T2 folded outside a push with the socket in `mode`. */
	async function folded(by: "capture" | "startup", mode: "up" | "refused") {
		const n = await setup();
		n.append(" T1.");
		await n.push();
		const echoOfT1 = await n.docState();
		n.net.mode = mode;
		n.append(" T2.");
		if (by === "capture") await n.selfEcho(echoOfT1);
		else await n.coldEdit();
		return n;
	}

	for (const route of ["row", "live"] as const) {
		for (const by of ["capture", "startup"] as const) {
			for (const mode of ["up", "refused"] as const) {
				test(`${by} fold, socket ${mode}, ${route} delete before the push`, async () => {
					const n = await folded(by, mode);
					await n.remoteDelete(route);
					expect(n.disk.has(PATH)).toBe(false);
					expect(n.copies().map((p) => n.disk.get(p))).toEqual([want]);
				});
			}
		}

		test(`socket down, ${route} delete after the push skipped`, async () => {
			const n = await folded("startup", "refused");
			expect(await n.push()).toBe(false);
			await n.remoteDelete(route);
			expect(n.copies().map((p) => n.disk.get(p))).toEqual([want]);
		});

		test(`socket down, ${route} delete after a restart`, async () => {
			const n = await (await folded("startup", "refused")).restart();
			await n.remoteDelete(route);
			expect(n.copies().map((p) => n.disk.get(p))).toEqual([want]);
		});

		test(`control: socket up and the push ran, ${route} delete leaves no copy`, async () => {
			const n = await folded("startup", "up");
			await n.push();
			await n.remoteDelete(route);
			expect(n.disk.has(PATH)).toBe(false);
			expect(n.copies()).toEqual([]);
		});
	}
});

test("a remote edit racing the fold merges with it, and the next disk edit keeps both", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	n.append(" T2.");
	await n.remoteEdit("REMOTE ");
	expect(n.disk.get(PATH)).toBe(`REMOTE ${START} T1. T2.`);
	n.append(" T3.");
	await n.push();
	expect({ copies: n.copies(), disk: n.disk.get(PATH), server: n.serverText() }).toEqual({
		copies: [],
		disk: `REMOTE ${all}`,
		server: `REMOTE ${all}`,
	});
});
