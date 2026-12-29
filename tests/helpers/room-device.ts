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
import EngramSyncPlugin from "../../src/main";
import { fnv1a, SyncEngine } from "../../src/sync";
import { DEFAULT_SETTINGS } from "../../src/types";
import { deleteDocStores } from "./doc-stores";

export const PATH = "a.md";
export const BASE = "folder note plain LOCAL";
export const OFF = " OFF";
export const REMOTE = "R2 REMOTE ";
/** The same word changed on each side: no merge, so catch-up makes a copy. */
export const MINE = "folder note mine LOCAL";
export const THEIRS = "folder note theirs LOCAL";
export const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

const open: { reg: ProviderRegistry; engine: SyncEngine }[] = [];
// The engine too, or its timers open rooms in whichever test file runs next.
afterEach(async () => {
	for (const { reg, engine } of open.splice(0)) {
		engine.destroy();
		await reg.destroyAll();
	}
});

let runs = 0;

/** A feed row for a note that exists, with `content` as of `seq`. */
export const upsertChange = (
	id: string,
	path: string,
	content: string,
	hash: string,
	seq: number,
) => ({
	kind: "upsert" as const,
	id,
	path,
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
});

/** The state a server holds for a note created with `text`. */
export function genesisOf(text: string): Uint8Array {
	const doc = new Y.Doc();
	seedContentInto(doc, doc.getText(CONTENT_KEY), text, false);
	return Y.encodeStateAsUpdate(doc);
}

/** The server's room: `server` applies a frame, and answers a syncStep1 with its
 *  own syncStep2 and syncStep1, as y_ex does. */
export function roomReplies(server: Y.Doc, b64: string): string[] {
	const dec = decoding.createDecoder(fromB64(b64));
	decoding.readVarUint(dec);
	const reply = encoding.createEncoder();
	encoding.writeVarUint(reply, 0);
	const step = syncProtocol.readSyncMessage(dec, reply, server, "client");
	if (step !== syncProtocol.messageYjsSyncStep1) return [];
	const step1 = encoding.createEncoder();
	encoding.writeVarUint(step1, 0);
	syncProtocol.writeSyncStep1(step1, server);
	return [reply, step1].map((frame) => toB64(encoding.toUint8Array(frame)));
}

/** A device with one synced, closed note, and the server that holds it.
 *  `discovered`: the note only came in through the feed, so its file is on disk
 *  and its doc is still empty. `peer`: another device of the same note, on the
 *  same server. `readMs`: how long each file read takes.
 *  `path`: where the note is, `PATH` by default. */
export async function device(
	base = BASE,
	opts: {
		discovered?: boolean;
		peer?: { id: string; server: Y.Doc };
		readMs?: number;
		path?: string;
		/** Nothing came in yet: no file, row or id. Whether the server holds the
		 *  note is the engine's own answer then, as in main.ts. */
		unseen?: boolean;
	} = {},
) {
	const run = ++runs;
	const at = opts.path ?? PATH;
	const id = opts.peer?.id ?? `id-room-state-${run}`;
	const server = opts.peer?.server ?? new Y.Doc();
	const serverText = server.getText(CONTENT_KEY);
	if (!opts.peer) Y.applyUpdate(server, genesisOf(base));
	/** The server's notes by id. A test adds those the device makes itself. */
	const rooms = new Map([[id, server]]);
	const disk = new Map(opts.discovered || opts.unseen ? [] : [[at, base]]);
	const files = new Map<string, TFile>();
	const find = (p: string) => {
		if (!disk.has(p)) return null;
		const f = files.get(p) ?? new TFile(p);
		files.set(p, f);
		(f as any).parent = root;
		return f;
	};
	const root = {
		get children() {
			return [...disk.keys()].map(find);
		},
	};
	let engine!: SyncEngine;
	const write = async (p: string, text: string) => {
		disk.set(p, text);
		engine.handleModify(find(p) as TFile);
	};
	/** A file moved by the user or the engine; Obsidian keeps the file object. */
	const carry = (from: string, to: string) => {
		const f = find(from) as TFile;
		disk.set(to, disk.get(from) as string);
		disk.delete(from);
		files.delete(from);
		files.set(to, f);
		f.path = to;
		return f;
	};
	const move = async (from: string, to: string) =>
		void (await engine.handleRename(carry(from, to), from));
	const reads = { n: 0 };
	const read = async (f: TFile) => {
		reads.n++;
		const text = disk.get(f.path) ?? "";
		if (opts.readMs) await tick(opts.readMs);
		return text;
	};
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: find,
			getFileByPath: find,
			getFolderByPath: () => ({}),
			getRoot: () => ({ children: [] }),
			createFolder: async () => undefined,
			cachedRead: read,
			read,
			modify: (f: TFile, text: string) => write(f.path, text),
			process: async (f: TFile, fn: (s: string) => string) => {
				const now = disk.get(f.path) ?? "";
				const next = fn(now);
				if (next !== now) await write(f.path, next);
				return next;
			},
			create: async (p: string, text: string) => {
				await write(p, text);
				return find(p);
			},
			getMarkdownFiles: () => [...disk.keys()].map(find),
			getFiles: () => [...disk.keys()].map(find),
			getName: () => "Test Vault",
			rename: async (f: TFile, to: string) => move(f.path, to),
			adapter: { exists: async (p: string) => disk.has(p) },
		},
		fileManager: { trashFile: async (f: TFile) => void disk.delete(f.path) },
		workspace: { getActiveViewOfType: () => null },
	} as any;

	const net = { up: true };
	/** An open editor takes this over (./open-editor.ts). */
	const live = { isBound: (_path: string) => false };
	const map = new NoteIdMap();
	if (!opts.unseen) map.set(at, id);
	engine = new SyncEngine(
		app,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 5 },
		mock().mockResolvedValue(undefined),
	);
	const wiring = createCrdtWiring({
		ackScope: () => "s",
		dbPrefix: `room-device-${run}-`,
		noteIdMap: map,
		syncEngine: engine,
		canSendLive: (n: string) => !opts.unseen || engine.hasServerNote(n),
		isBound: (p: string) => live.isBound(p),
		onBoundUpdate: () => {},
		sendCrdt: (docId: string, b64: string, _gen: number, onStored: () => void) => {
			if (!net.up) return false;
			setTimeout(() => net.up && onStored(), 1); // the reply to the frame itself
			const room = rooms.get(docId);
			if (!room) return true;
			for (const out of roomReplies(room, b64))
				setTimeout(() => net.up && wiring.onCrdtMessage(docId, out, 0), 1);
			return true;
		},
	} as any);
	const reg = wiring.manager as ProviderRegistry;
	open.push({ reg, engine });
	engine.setCrdtManager(reg);
	engine.setCrdtEnrollment(wiring.enrollment);
	engine.setNoteIdMap(map);
	engine.setLiveBoundCheck((p: string) => live.isBound(p));
	engine.setCrdtLiveCheck(() => net.up);
	engine.setReady();
	const row = (content: string, hash: string, seq: number) =>
		engine.applyChange(upsertChange(id, at, content, hash, seq) as any);
	if (opts.discovered) await row(base, "s1", 1);
	else if (!opts.unseen) {
		await reg.applyRemoteUpdate(id, Y.encodeStateAsUpdate(server));
		await tick(10);
		engine.importSyncState({
			[at]: { hash: fnv1a(base), crdtHead: "h0", serverHash: "s1", version: 1, seq: 1 },
		});
	}
	return {
		id,
		app,
		map,
		live,
		engine: engine as any,
		reg,
		disk,
		reads,
		server,
		rooms,
		connect: (up: boolean) => {
			net.up = up;
			reg.setConnected(up);
		},
		/** A user's save of the closed note. */
		save: write,
		move,
		/** The file part of a folder's move: the caller tells the engine. */
		carry,
		row,
		/** Obsidian closed: what is only in memory is gone, the stores and rows stay.
		 *  `rows`: other rows than now, as after a crash before they were saved.
		 *  `docs`: "gone" when the browser storage was cleared. */
		restart: async (left: { rows?: Record<string, any>; docs?: "gone" } = {}) => {
			const rows = left.rows ?? structuredClone(engine.exportSyncState());
			await reg.destroyAll();
			if (left.docs === "gone") await deleteDocStores(`room-device-${run}-`);
			(engine as any).syncState.clear();
			engine.importSyncState(rows);
			(engine as any).pendingConvergence.clear();
			(engine as any).copiedDisk.clear();
		},
		/** Obsidian's startup check of the files, main.ts's own. */
		startup: (): Promise<void> =>
			(EngramSyncPlugin.prototype as any).reconcileColdNotes.call(
				Object.assign(Object.create(EngramSyncPlugin.prototype), {
					app,
					crdtManager: reg,
					noteIdMap: map,
					syncEngine: engine,
				}),
			),
		updateFrame: encodeUpdateFrame,
		text: () => serverText.toString(),
		remote: () => serverText.insert(0, REMOTE),
		/** The other device's edit that overlaps `MINE`. */
		remoteOverlap: () => {
			const from = BASE.indexOf("plain");
			serverText.delete(from, "plain".length);
			serverText.insert(from, "theirs");
		},
	};
}
