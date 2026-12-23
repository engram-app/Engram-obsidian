/** One closed, synced note on a device wired as wiring.ts wires it (real
 *  ProviderRegistry and engine), and a server doc that answers the sync
 *  protocol the way y_ex does. */
import { afterEach, mock } from "bun:test";
import "fake-indexeddb/auto";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { TFile } from "obsidian";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { EngramApi } from "../../src/api";
import { CONTENT_KEY } from "../../src/crdt/frontmatter-codec";
import { NoteIdMap } from "../../src/crdt/note-id-map";
import { seedContentInto } from "../../src/crdt/note-seed";
import type { ProviderRegistry } from "../../src/crdt/provider-registry";
import { encodeUpdateFrame, fromB64, toB64 } from "../../src/crdt/wire";
import { createCrdtWiring } from "../../src/crdt/wiring";
import { fnv1a, SyncEngine } from "../../src/sync";
import { DEFAULT_SETTINGS } from "../../src/types";

export const PATH = "a.md";
export const BASE = "folder note plain LOCAL";
export const OFF = " OFF";
export const REMOTE = "R2 REMOTE ";
export const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

let live: ProviderRegistry | null = null;
afterEach(async () => {
	await live?.destroyAll();
	live = null;
});

let runs = 0;

/** The state a server holds for a note created with `text`. */
function genesisOf(text: string): Uint8Array {
	const doc = new Y.Doc();
	seedContentInto(doc, doc.getText(CONTENT_KEY), text, false);
	return Y.encodeStateAsUpdate(doc);
}

/** A device with one synced, closed note, and the server that holds it. */
export async function device(base = BASE) {
	const id = `id-room-state-${++runs}`;
	const server = new Y.Doc();
	const serverText = server.getText(CONTENT_KEY);
	Y.applyUpdate(server, genesisOf(base));
	const disk = new Map([[PATH, base]]);
	const files = new Map<string, TFile>();
	const find = (p: string) => {
		if (!disk.has(p)) return null;
		const f = files.get(p) ?? new TFile(p);
		files.set(p, f);
		return f;
	};
	let engine!: SyncEngine;
	const write = async (p: string, text: string) => {
		disk.set(p, text);
		engine.handleModify(find(p) as TFile);
	};
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: find,
			getFileByPath: find,
			getFolderByPath: () => ({}),
			createFolder: async () => undefined,
			cachedRead: async (f: TFile) => disk.get(f.path) ?? "",
			read: async (f: TFile) => disk.get(f.path) ?? "",
			modify: (f: TFile, text: string) => write(f.path, text),
			process: (f: TFile, fn: (s: string) => string) =>
				write(f.path, fn(disk.get(f.path) ?? "")),
			create: async (p: string, text: string) => {
				await write(p, text);
				return find(p);
			},
			getMarkdownFiles: () => [...disk.keys()].map(find),
			getFiles: () => [...disk.keys()].map(find),
			getName: () => "Test Vault",
			adapter: { exists: async (p: string) => disk.has(p) },
		},
		fileManager: { trashFile: mock().mockResolvedValue(undefined) },
		workspace: { getActiveViewOfType: () => null },
	} as any;

	const net = { up: true };
	const map = new NoteIdMap();
	map.set(PATH, id);
	engine = new SyncEngine(
		app,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 5 },
		mock().mockResolvedValue(undefined),
	);
	const wiring = createCrdtWiring({
		ackScope: () => "s",
		noteIdMap: map,
		syncEngine: engine,
		canSendLive: () => true,
		isBound: () => false,
		onBoundUpdate: () => {},
		// The server's room: applies what it gets, answers a syncStep1 with its
		// own syncStep2 and syncStep1, as y_ex does.
		sendCrdt: (docId: string, b64: string) => {
			if (!net.up) return false;
			if (docId !== id) return true;
			const dec = decoding.createDecoder(fromB64(b64));
			decoding.readVarUint(dec);
			const reply = encoding.createEncoder();
			encoding.writeVarUint(reply, 0);
			const step = syncProtocol.readSyncMessage(dec, reply, server, "client");
			if (step !== syncProtocol.messageYjsSyncStep1) return true;
			const step1 = encoding.createEncoder();
			encoding.writeVarUint(step1, 0);
			syncProtocol.writeSyncStep1(step1, server);
			for (const frame of [reply, step1]) {
				const out = toB64(encoding.toUint8Array(frame));
				setTimeout(() => net.up && wiring.onCrdtMessage(id, out, 0), 1);
			}
			return true;
		},
	} as any);
	const reg = wiring.manager as ProviderRegistry;
	live = reg;
	engine.setCrdtManager(reg);
	engine.setCrdtEnrollment(wiring.enrollment);
	engine.setNoteIdMap(map);
	engine.setLiveBoundCheck(() => false);
	engine.setCrdtLiveCheck(() => net.up);
	engine.setReady();
	await reg.applyRemoteUpdate(id, Y.encodeStateAsUpdate(server));
	await tick(10);
	engine.importSyncState({
		[PATH]: { hash: fnv1a(base), crdtHead: "h0", serverHash: "s1", version: 1, seq: 1 },
	});
	return {
		id,
		engine: engine as any,
		reg,
		disk,
		server,
		connect: (up: boolean) => {
			net.up = up;
			reg.setConnected(up);
		},
		/** A user's save of the closed note. */
		save: write,
		row: (content: string, hash: string, seq: number) =>
			engine.applyChange({
				kind: "upsert",
				id,
				path: PATH,
				title: "a",
				content,
				content_hash: hash,
				version: seq,
				seq,
				folder: "",
				tags: [],
				deleted: false,
				mtime: 0,
				updated_at: "",
			} as any),
		updateFrame: encodeUpdateFrame,
		text: () => serverText.toString(),
		remote: () => serverText.insert(0, REMOTE),
	};
}
