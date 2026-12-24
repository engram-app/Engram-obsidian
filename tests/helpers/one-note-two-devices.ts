/** One note on this device (engine, registry and disk) and the server's copy of
 *  it, with a live socket that can deliver, refuse or lose a frame. */
import { afterEach, mock } from "bun:test";
import "fake-indexeddb/auto";
import * as decoding from "lib0/decoding";
import { TFile } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../../src/api";
import { NoteIdMap } from "../../src/crdt/note-id-map";
import type { ProviderRegistry } from "../../src/crdt/provider-registry";
import { fromB64, toB64 } from "../../src/crdt/wire";
import { createCrdtWiring } from "../../src/crdt/wiring";
import { fnv1a, SyncEngine } from "../../src/sync";
import { DEFAULT_SETTINGS } from "../../src/types";
import { fakeProcess } from "./fake-process";

export const PATH = "ticks.md";
export const START = "ticks start";
let runs = 0;
/** Let background work finish. Counts event-loop rounds, not time: on a busy
 *  machine the rounds slow down with the work they wait for. */
export const settle = async (rounds = 50) => {
	for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 1));
};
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

/** The browser evicted every note's IndexedDB store. */
async function deleteDocStores(): Promise<void> {
	for (const { name } of await indexedDB.databases()) {
		if (!name) continue;
		await new Promise<void>((resolve) => {
			const req = indexedDB.deleteDatabase(name);
			req.onsuccess = req.onerror = req.onblocked = () => resolve();
		});
	}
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

export async function setup(serverHash?: string, kept?: Kept) {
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
			process: fakeProcess(() => app.vault),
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
		sendCrdt: (_id: string, b64: string, _gen: number, onStored: () => void) => {
			if (net.mode === "refused") return false;
			const dec = decoding.createDecoder(fromB64(b64));
			decoding.readVarUint(dec);
			if (net.mode === "up") {
				// 0 is a state vector: no content, answered all the same.
				if (decoding.readVarUint(dec) !== 0) Y.applyUpdate(server, updateOf(b64));
				void Promise.resolve().then(onStored); // the server's reply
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
		docState: async () => {
			if (net.mode !== "up") throw new Error("not joined");
			return { b64: toB64(Y.encodeStateAsUpdate(server)), head: "h", gen: 0 };
		},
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
		engine,
		registry,
		map,
		app,
		files,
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
		/** The file's edit goes into the doc because server text is about to be
		 *  written (the merge guard's own call), before the edit's push runs. */
		capture: () => engine.captureDiskDrift(ID),
		/** The server sends back ops this device already holds. */
		selfEcho: (update: Uint8Array) => engine.applyPushedNoteUpdate(ID, update, "h"),
		/** Another device replaced the whole text while this one was away. */
		srvReplace: async (text: string) => {
			const t = server.getText("content");
			server.transact(() => {
				t.delete(0, t.length);
				t.insert(0, text);
			});
		},
		/** Another device types at the top of the note. */
		remoteEdit: async (s: string) => {
			const before = Y.encodeStateVector(server);
			server.getText("content").insert(0, s);
			await engine.applyPushedNoteUpdate(ID, Y.encodeStateAsUpdate(server, before), "h2");
			await settle();
		},
		net,
		/** The whole doc is sent and acked; frames refused before that stay buffered. */
		fullStateAck: async () => {
			const receipt = await registry.encodeDeliveryReceipt(ID);
			Y.applyUpdate(server, await registry.encodeStateAsUpdate(ID));
			registry.markDelivered(ID, receipt);
			await settle();
		},
		/** Offer the buffered frames again (the create gate opened). */
		flushHeld: async () => {
			await registry.flushHeldState(ID);
			await settle();
		},
		/** From now on the note's IndexedDB store takes no write (quota): the doc's
		 *  own only, or its bookkeeping too. */
		stopSaving: async (what: "doc" | "all") => {
			await settle();
			await (registry as any).flushAcked();
			const e: any = (registry as any).entries.get(ID);
			e.doc.off("update", e.persistence._storeUpdate);
			if (what === "all") {
				e.persistence.set = async () => {
					throw new Error("quota");
				};
				e.persistence.del = e.persistence.set;
			}
		},
		/** The server's whole doc arrives (a fan-out or a room's first answer). */
		serverSync: async () => {
			await engine.applyPushedNoteUpdate(ID, Y.encodeStateAsUpdate(server), "h9");
			await settle();
		},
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
			engine.retryHeldLocalEdits();
			await engine.flushQueue();
			await settle();
		},
		sweep: () => engine.selfHealSweep(),
		/** Quit now, start again with what survives. */
		restart: async (
			opts: {
				forgetMarks?: boolean;
				dropField?: boolean;
				savedState?: any;
				loseStore?: boolean;
			} = {},
		) => {
			await (registry as any).flushAcked();
			const syncState = structuredClone(opts.savedState ?? engine.exportSyncState());
			if (opts.dropField) for (const r of Object.values(syncState)) delete r.unconfirmed;
			if (opts.forgetMarks) marks.clear();
			const queue = structuredClone((engine as any).queue.persistable());
			await registry.destroyAll();
			if (opts.loseStore) await deleteDocStores();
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
