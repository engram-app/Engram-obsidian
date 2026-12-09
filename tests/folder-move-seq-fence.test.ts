/**
 * #708 review (MEDIUM-2): after B follows a server folder move Proj -> Done,
 * a row from BEFORE the move that B never saw (A's offline edit, the e2e
 * test_107 shape) arrives naming Proj/a.md with a seq ABOVE the note's own
 * mark. The per-note seq fence does not catch it (a folder move leaves each
 * note's mark where it was), so it moved the note BACK into a re-made Proj,
 * and nothing moved it forward again. The folder move's own seq fences it:
 * the row lands where the note lives now, content and all.
 */
import { expect, mock, test } from "bun:test";
import { TFile } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { fnv1a } from "../src/content-hash";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { OP_TTL_MS } from "../src/crdt-op-queue";
import { SyncEngine } from "../src/sync";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS, type SyncOp } from "../src/types";

const ID = "01a011f9-3b85-79b3-af2f-de167b256949";

const api = {
	getManifest: mock().mockResolvedValue(null),
	pushNote: mock().mockResolvedValue({ note: { id: ID }, chunks_indexed: 1 }),
	deleteNote: mock().mockResolvedValue({ deleted: true, path: "" }),
	getRateLimit: mock().mockResolvedValue(0),
} as unknown as EngramApi;

/** A vault that actually behaves like one: renames move bytes, creates add
 *  files, trash removes them, and a rename onto an occupied path rejects.
 *  A double that silently no-ops makes every assertion below vacuous. */
function makeVault(initial: Record<string, string>) {
	const present = new Map<string, TFile>();
	const bodies = new Map<string, string>();
	for (const [p, b] of Object.entries(initial)) {
		present.set(p, new TFile(p));
		bodies.set(p, b);
	}
	const folders = new Set<string>();
	const look = (p: string) => present.get(p) ?? null;
	const vault = {
		configDir: ".obsidian",
		read: mock(async (f: TFile) => bodies.get(f.path) ?? ""),
		cachedRead: mock(async (f: TFile) => bodies.get(f.path) ?? ""),
		getMarkdownFiles: mock(() => [...present.values()]),
		getFiles: mock(() => [...present.values()]),
		getFileByPath: mock(look),
		getAbstractFileByPath: mock(look),
		create: mock(async (p: string, b: string) => {
			if (present.has(p)) throw new Error(`File already exists: ${p}`);
			present.set(p, new TFile(p));
			bodies.set(p, b);
		}),
		createFolder: mock(async (p: string) => void folders.add(p)),
		modify: mock(async (f: TFile, b: string) => void bodies.set(f.path, b)),
		process: mock(async (f: TFile, fn: (d: string) => string) => {
			const next = fn(bodies.get(f.path) ?? "");
			bodies.set(f.path, next);
			return next;
		}),
		rename: mock(async (f: TFile, to: string) => {
			if (present.has(to)) throw new Error(`File already exists: ${to}`);
			present.delete(f.path);
			const b = bodies.get(f.path) ?? "";
			bodies.delete(f.path);
			f.path = to;
			present.set(to, f);
			bodies.set(to, b);
		}),
		trash: mock().mockResolvedValue(undefined),
		getName: mock(() => "V"),
	};
	const app = {
		vault,
		fileManager: {
			trashFile: mock(async (f: TFile) => {
				present.delete(f.path);
				bodies.delete(f.path);
				await engine.handleDelete(f);
			}),
		},
		workspace: {
			getActiveViewOfType: mock(() => null),
			getLeavesOfType: mock(() => []),
		},
	} as any;
	let engine: SyncEngine;
	const attach = (e: SyncEngine) => {
		engine = e;
	};
	return { app, vault, present, bodies, folders, attach };
}

function makeEngine(app: any, time?: ManualTimeProvider) {
	const e = new SyncEngine(
		app,
		api,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
		time,
	);
	e.setReady();
	e.setCrdtManager({
		isSynced: mock(() => true),
		projectedText: mock().mockResolvedValue(""),
		removeDoc: mock().mockResolvedValue(undefined),
		hasUndeliveredOps: mock(() => false),
		hasCurrentDeliveryReceipt: mock(() => false),
	} as any);
	e.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);
	return e;
}

const row = (path: string, seq: number, content: string): SyncOp =>
	({
		kind: "upsert",
		id: ID,
		path,
		seq,
		title: "a",
		content,
		content_hash: "h",
		folder: "",
		tags: [],
		updated_at: "2026-01-01T00:00:01Z",
	}) as SyncOp;

const settle = () => new Promise((r) => setTimeout(r, 60));

/** B has followed the server's move Proj -> Done (folder move seq 6); the
 *  note's own row mark is 3. */
async function followedMove() {
	const h = makeVault({ "Done/a.md": "original" });
	const engine = makeEngine(h.app);
	h.attach(engine);
	const map = new NoteIdMap();
	map.seed({ "Done/a.md": ID });
	engine.setNoteIdMap(map);
	(engine as any).syncState.set("Done/a.md", { hash: fnv1a("original"), seq: 3 });
	engine.learnFolders([{ id: "f1", parent_id: null, name: "Proj" }]);
	await (engine as any).applyFolderChange({ id: "f1", parent_id: null, name: "Done", seq: 6 });
	h.vault.rename.mockClear();
	h.vault.create.mockClear();
	h.vault.createFolder.mockClear();
	return { ...h, engine, map };
}

test("a pre-move row naming the old folder lands at the new path, and its edit converges there", async () => {
	const h = await followedMove();
	try {
		// A's edit converges into the note by id (the row is a CRDT note on disk).
		const converge = mock();
		(h.engine as any).stageConvergence = converge;
		await h.engine.applyOp(row("Proj/a.md", 5, "A's offline edit"));
		await settle();
		expect([...h.present.keys()]).toEqual(["Done/a.md"]);
		expect(h.map.pathForId(ID)).toBe("Done/a.md");
		expect(converge).toHaveBeenCalled();
		expect(converge.mock.calls[0].slice(0, 2)).toEqual([ID, "Done/a.md"]);
		expect(h.vault.rename).not.toHaveBeenCalled();
		expect(h.vault.createFolder).not.toHaveBeenCalled(); // no re-made Proj
		expect(h.folders.has("Proj")).toBe(false);
	} finally {
		h.engine.destroy();
	}
});

test("control: a row AFTER the folder move naming the old folder is a real move back", async () => {
	const h = await followedMove();
	try {
		await h.engine.applyOp(row("Proj/a.md", 7, "original"));
		await settle();
		expect(h.map.pathForId(ID)).toBe("Proj/a.md");
		expect(h.present.has("Proj/a.md")).toBe(true);
	} finally {
		h.engine.destroy();
	}
});

test("several recorded moves: each ancestor's own move seq fences, at any depth", () => {
	const h = makeVault({});
	const engine = makeEngine(h.app);
	try {
		const fence = engine as any;
		fence.recordFolderMove("A/B", 4); // A/B moved away at seq 4
		fence.recordFolderMove("A", 10); // later, A itself moved away at seq 10
		fence.recordFolderMove("Z", 20); // unrelated
		// Under A/B, written after A/B moved but before A did: the deeper
		// record alone would let it through; A's move still makes it stale.
		expect(fence.predatesFolderMove("A/B/x.md", 6)).toBe(true);
		expect(fence.predatesFolderMove("A/B/x.md", 3)).toBe(true);
		expect(fence.predatesFolderMove("A/B/x.md", 11)).toBe(false); // after both
		expect(fence.predatesFolderMove("A/C/deep/y.md", 9)).toBe(true); // via A
		expect(fence.predatesFolderMove("A/x.md", 10)).toBe(false); // equal: the move itself
		expect(fence.predatesFolderMove("AB/x.md", 1)).toBe(false); // prefix, not ancestor
		expect(fence.predatesFolderMove("x.md", 1)).toBe(false); // root: no ancestor
	} finally {
		engine.destroy();
	}
});

/** e2e test_107 test_restart_with_folder_op_pending (backend run
 *  45712364296): A renamed Proj -> Done and reloaded with the op unanswered.
 *  After the reload the in-memory per-note fence is gone, the op is replayed
 *  and acked at seq 6, and the persisted op (the last fence) leaves the queue.
 *  A catch-up row fetched before the ack still names Proj/a.md. The ack's
 *  seq must fence it, as an inbound folder move's seq does. */
async function restartedOpAcked() {
	const h = makeVault({ "Done/a.md": "original" });
	const engine = makeEngine(h.app);
	h.attach(engine);
	const map = new NoteIdMap();
	map.seed({ "Done/a.md": ID });
	engine.setNoteIdMap(map);
	(engine as any).syncState.set("Done/a.md", { hash: fnv1a("original"), seq: 3 });
	// The persisted index already says Done (the local rename moved it).
	engine.learnFolders([{ id: "f1", parent_id: null, name: "Done" }]);
	await engine.setFolderOpsEnabled(true);
	engine.setCrdtPorts({ folderOp: async () => ({ kind: "ok", seq: 6 }) });
	engine.restoreFolderOps([
		{
			op: "move",
			op_id: "op1",
			folder_id: "f1",
			parent_id: null,
			name: "Done",
			from: "Proj",
			to: "Done",
			vaultId: null,
		},
	]);
	await engine.onIndexRoomSynced(); // the room's state lands: the op is sent
	expect(engine.folderOps.hasPending("f1")).toBe(false); // acked: the persisted fence is gone
	h.vault.rename.mockClear();
	h.vault.create.mockClear();
	h.vault.createFolder.mockClear();
	return { ...h, engine, map };
}

test("restart: a catch-up row older than our acked folder op lands at the new path", async () => {
	const h = await restartedOpAcked();
	try {
		const converge = mock();
		(h.engine as any).stageConvergence = converge;
		await h.engine.applyOp(row("Proj/a.md", 5, "B's edit"));
		await settle();
		expect([...h.present.keys()]).toEqual(["Done/a.md"]);
		expect(h.map.pathForId(ID)).toBe("Done/a.md");
		expect(h.vault.create).not.toHaveBeenCalled();
		expect(h.vault.rename).not.toHaveBeenCalled();
		expect(h.folders.has("Proj")).toBe(false);
	} finally {
		h.engine.destroy();
	}
});

test("restart control: a row AFTER our acked folder op naming the old folder is a real move back", async () => {
	const h = await restartedOpAcked();
	try {
		await h.engine.applyOp(row("Proj/a.md", 7, "original"));
		await settle();
		expect(h.map.pathForId(ID)).toBe("Proj/a.md");
		expect(h.present.has("Proj/a.md")).toBe(true);
	} finally {
		h.engine.destroy();
	}
});

// Review @ 3031691ba MEDIUM-1: Proj -> X -> Proj while queued coalesces into
// one op with from === to. The server no-ops it and acks with the vault's
// current seq. Nothing moved away from Proj, so no fence: another device's
// earlier-seq move of a note INTO Proj is real and must apply.
test("a no-op folder op ack (renamed away and back) does not fence a real move into the folder", async () => {
	const h = makeVault({ "Other/b.md": "original" });
	const engine = makeEngine(h.app);
	h.attach(engine);
	try {
		const map = new NoteIdMap();
		map.seed({ "Other/b.md": ID });
		engine.setNoteIdMap(map);
		(engine as any).syncState.set("Other/b.md", { hash: fnv1a("original"), seq: 3 });
		engine.learnFolders([{ id: "f1", parent_id: null, name: "Proj" }]);
		await engine.setFolderOpsEnabled(true);
		engine.setCrdtPorts({ folderOp: async () => ({ kind: "ok", seq: 9 }) });
		engine.restoreFolderOps([
			{
				op: "move",
				op_id: "op1",
				folder_id: "f1",
				parent_id: null,
				name: "Proj",
				from: "Proj",
				to: "Proj",
				vaultId: null,
			},
		]);
		await engine.onIndexRoomSynced();
		expect(engine.folderOps.hasPending("f1")).toBe(false);
		await engine.applyOp(row("Proj/b.md", 7, "original"));
		await settle();
		expect(map.pathForId(ID)).toBe("Proj/b.md");
		expect(h.present.has("Proj/b.md")).toBe(true);
	} finally {
		engine.destroy();
	}
});

/** e2e test_107 restart case, third failure (backend run 48183325145,
 *  Engram-obsidian#756). The index room is in memory only, so after a reload
 *  it is empty until the server's state lands. The restored op was replayed
 *  and acked first: its held claims (the new paths) were published, then the
 *  room's state arrived still naming the OLD paths, and with two committed
 *  keys for one id the later one (OLD) won. A's map put every moved note back
 *  at the old path, and the next inbound row for the note B had edited
 *  re-created it there. The restored op must wait for the room, and its move
 *  must then be staged against the room's old claims, as a live move is. */
test("restart: the room's old claims landing after the replayed op cannot move notes back", async () => {
	const B = "01a011f9-3b85-79b3-af2f-de167b25694b";
	const h = makeVault({ "Done/a.md": "original", "Done/b.md": "b" });
	const engine = makeEngine(h.app);
	h.attach(engine);
	try {
		const ids = new NoteIdMap();
		ids.seed({ "Done/a.md": ID, "Done/b.md": B }); // data.json, saved before the reload
		engine.setNoteIdMap(ids);
		engine.learnFolders([{ id: "f1", parent_id: null, name: "Done" }]);
		await engine.setFolderOpsEnabled(true);
		const send = mock(async () => ({ kind: "ok", seq: 6 }) as const);
		engine.setCrdtPorts({ noteIdMap: ids, folderOp: send });
		engine.restoreFolderOps([
			{
				op: "move",
				op_id: "op1",
				folder_id: "f1",
				parent_id: null,
				name: "Done",
				from: "Proj",
				to: "Done",
				vaultId: null,
			},
		]);
		// The socket is up and the queue flushes before the room has synced.
		await engine.folderOps.flush();
		// The room's state lands: the server still names the old paths, and
		// a.md carries B's edit.
		const server = new Y.Doc();
		const sm = server.getMap<any>("filemeta_v0");
		sm.set("Proj/a.md", { note_id: ID, hash: "h2" });
		sm.set("Proj/b.md", { note_id: B });
		Y.applyUpdate(ids.store.doc!, Y.encodeStateAsUpdate(server), "remote");
		await engine.onIndexRoomSynced();
		await engine.folderOps.flush();
		expect(send).toHaveBeenCalledTimes(1);
		expect(engine.folderOps.hasPending("f1")).toBe(false);
		expect(ids.pathForId(ID)).toBe("Done/a.md");
		expect(ids.pathForId(B)).toBe("Done/b.md");
		// Our commit removed the old claims, as a live move's does.
		const local = ids.store.doc!.getMap<any>("filemeta_v0");
		expect(local.has("Proj/a.md")).toBe(false);
		expect(local.get("Done/a.md")?.note_id).toBe(ID);
		// The server's re-key, crossing our commit, changes nothing.
		Y.applyUpdate(server, Y.encodeStateAsUpdate(ids.store.doc!), "remote");
		server.transact(() => {
			sm.delete("Proj/a.md");
			sm.delete("Proj/b.md");
			sm.set("Done/a.md", { note_id: ID, hash: "h2" });
			sm.set("Done/b.md", { note_id: B });
		});
		Y.applyUpdate(ids.store.doc!, Y.encodeStateAsUpdate(server), "remote");
		expect(ids.pathForId(ID)).toBe("Done/a.md");
		// B's edit arrives through the pull lane: it lands at the new path.
		(engine as any).stageConvergence = mock();
		await engine.applyOp(row("Proj/a.md", 5, "B's edit"));
		await settle();
		expect(h.present.has("Proj/a.md")).toBe(false);
		expect(ids.pathForId(ID)).toBe("Done/a.md");
	} finally {
		engine.destroy();
	}
});

test("restart: a restored op waits for the index room, then is sent once", async () => {
	const h = makeVault({ "Done/a.md": "original" });
	const engine = makeEngine(h.app);
	h.attach(engine);
	try {
		const ids = new NoteIdMap();
		ids.seed({ "Done/a.md": ID });
		engine.learnFolders([{ id: "f1", parent_id: null, name: "Done" }]);
		await engine.setFolderOpsEnabled(true);
		const send = mock(async () => ({ kind: "ok", seq: 6 }) as const);
		engine.setCrdtPorts({ noteIdMap: ids, folderOp: send });
		engine.restoreFolderOps([
			{
				op: "move",
				op_id: "op1",
				folder_id: "f1",
				parent_id: null,
				name: "Done",
				from: "Proj",
				to: "Done",
				vaultId: null,
			},
		]);
		await engine.folderOps.flush();
		expect(send).not.toHaveBeenCalled();
		expect(engine.folderOps.hasPending("f1")).toBe(true);
		await engine.onIndexRoomSynced();
		await engine.onIndexRoomSynced(); // idempotent
		expect(send).toHaveBeenCalledTimes(1);
		expect(engine.folderOps.hasPending("f1")).toBe(false);
	} finally {
		engine.destroy();
	}
});

/** The index room never syncs (its start fails server-side while the crdt
 *  topic stays joined): the restored op ends in the TTL give-up, per file.
 *  Its folder must not stay marked as waiting for the room, or every later
 *  rename of that folder this session is held too, along with every op
 *  queued behind it (runFlush stops at a held op), each for another
 *  OP_TTL_MS before going per file. */
test("restart: a restored op that gives up does not hold later moves of its folder", async () => {
	const time = new ManualTimeProvider(1_000_000);
	const h = makeVault({ "Done/a.md": "original" });
	const engine = makeEngine(h.app, time);
	h.attach(engine);
	try {
		const ids = new NoteIdMap();
		ids.seed({ "Done/a.md": ID });
		engine.setNoteIdMap(ids);
		engine.learnFolders([{ id: "f1", parent_id: null, name: "Done" }]);
		await engine.setFolderOpsEnabled(true);
		const send = mock(async () => ({ kind: "ok", seq: 6 }) as const);
		engine.setCrdtPorts({ noteIdMap: ids, folderOp: send });
		engine.restoreFolderOps([
			{
				op: "move",
				op_id: "op1",
				folder_id: "f1",
				parent_id: null,
				name: "Done",
				from: "Proj",
				to: "Done",
				vaultId: null,
			},
		]);
		engine.folderOps.onSyncStatus(true);
		time.advance(OP_TTL_MS + 1);
		await engine.folderOps.tick(); // never synced: per-file give-up
		expect(engine.folderOps.hasPending("f1")).toBe(false);
		expect(send).not.toHaveBeenCalled();
		// Later this session the user renames the same folder again.
		engine.folderOps.move("f1", null, "Later", "Done", "Later");
		await engine.folderOps.flush();
		expect(send).toHaveBeenCalledTimes(1);
		expect(engine.folderOps.hasPending("f1")).toBe(false);
	} finally {
		engine.destroy();
	}
});
