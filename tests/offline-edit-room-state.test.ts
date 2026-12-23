/**
 * A closed note's file is edited while offline and another device edits the
 * same note. Back online, the server's state arrives through the note's ROOM
 * (a syncStep2), not as a fan-out.
 *
 * The edit is only on disk then: a catch-up row had staged a convergence just
 * before the socket dropped, and a push waits for a staged convergence (#666).
 * The server's text was written over it, recorded as synced, and the held push
 * then skipped itself as an echo: gone everywhere, with no conflict copy.
 *
 * Real ProviderRegistry wired to the engine the way wiring.ts wires it, and a
 * server doc that answers the sync protocol.
 */
import { afterEach, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { TFile } from "obsidian";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { CONTENT_KEY } from "../src/crdt/frontmatter-codec";
import { NoteIdMap } from "../src/crdt/note-id-map";
import type { ProviderRegistry } from "../src/crdt/provider-registry";
import { fromB64, toB64 } from "../src/crdt/wire";
import { createCrdtWiring } from "../src/crdt/wiring";
import { fnv1a, SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { waitFor } from "./helpers/wait-for";

const PATH = "a.md";
const BASE = "folder note plain LOCAL";
const OFF = " OFF";
const REMOTE = "R2 REMOTE ";
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

let live: ProviderRegistry | null = null;
afterEach(async () => {
	await live?.destroyAll();
	live = null;
});

let runs = 0;

/** A device with one synced, closed note, and the server that holds it. */
async function device() {
	const id = `id-room-state-${++runs}`;
	const server = new Y.Doc();
	const serverText = server.getText(CONTENT_KEY);
	serverText.insert(0, BASE);
	const disk = new Map([[PATH, BASE]]);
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
		[PATH]: { hash: fnv1a(BASE), crdtHead: "h0", serverHash: "s1", version: 1, seq: 1 },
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
		text: () => serverText.toString(),
		remote: () => serverText.insert(0, REMOTE),
	};
}

test("an offline edit held back by a staged convergence survives the room's state", async () => {
	const d = await device();
	d.connect(false);
	// A row with the synced text and a newer hash (a lagged echo) stages a
	// convergence; its handshake can only be answered after the reconnect.
	await d.row(BASE, "s2", 2);
	await d.save(PATH, BASE + OFF);
	await tick(40);
	d.remote();

	d.connect(true);
	await waitFor(() => (d.disk.get(PATH) ?? "").includes(REMOTE), "the remote edit lands");
	await tick(60);

	expect(d.disk.get(PATH)).toBe(REMOTE + BASE + OFF);
	expect(d.text()).toBe(REMOTE + BASE + OFF);
	expect([...d.disk.keys()]).toEqual([PATH]); // merged, so no copy
});

test("an edit saved while the room's answer is on its way survives it", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.reg.enroll(d.id, "test");
	d.disk.set(PATH, BASE + OFF); // on disk, its modify event not handled yet
	await waitFor(() => (d.disk.get(PATH) ?? "").includes(REMOTE), "the remote edit lands");
	await tick(60);

	expect(d.disk.get(PATH)).toBe(REMOTE + BASE + OFF);
	expect(d.text()).toBe(REMOTE + BASE + OFF);
});

test("an edit saved during the room-free state read survives it", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.engine.setCrdtPorts({
		docState: async () => {
			await d.save(PATH, BASE + OFF);
			await tick(20); // past the debounce: the push is held by the stage
			return { b64: toB64(Y.encodeStateAsUpdate(d.server)), gen: 0 };
		},
	});
	d.reg.markSynced(d.id);
	await d.row(REMOTE + BASE, "s2", 2);
	await tick(60);

	expect(d.disk.get(PATH)).toBe(REMOTE + BASE + OFF);
	expect(d.text()).toBe(REMOTE + BASE + OFF);
	expect([...d.disk.keys()]).toEqual([PATH]);
});

test("a local edit already kept as a conflict copy is not merged in as well", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.disk.set(PATH, BASE + OFF);
	await d.row(REMOTE + BASE, "s2", 2);
	await waitFor(() => d.disk.get(PATH) !== BASE + OFF, "the server's text lands");
	await tick(60);

	expect(d.disk.get(PATH)).toBe(REMOTE + BASE);
	expect([...d.disk.values()].sort()).toEqual([REMOTE + BASE, BASE + OFF].sort());
	expect(d.text()).toBe(REMOTE + BASE);
});

test("a local edit the doc refuses is kept as a conflict copy", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.disk.set(PATH, BASE + OFF);
	d.reg.applyLocalEdit = async () => {
		throw new Error("ingest failed");
	};
	d.reg.enroll(d.id, "test");
	await waitFor(() => (d.disk.get(PATH) ?? "").includes(REMOTE), "the remote edit lands");

	expect([...d.disk.values()].sort()).toEqual([REMOTE + BASE, BASE + OFF].sort());
});

test("nothing is written over an edit that can be neither merged nor copied", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.disk.set(PATH, BASE + OFF);
	d.reg.applyLocalEdit = async () => {
		throw new Error("ingest failed");
	};
	d.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	d.reg.enroll(d.id, "test");
	await tick(60);

	expect(d.disk.get(PATH)).toBe(BASE + OFF);
});
