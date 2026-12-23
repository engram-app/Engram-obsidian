/**
 * A note edited and renamed while the socket is down (#825).
 *
 * The rename leaves as a `crdt_create` for the same id at the new path. Its
 * reply never carries the edit: the server holds a body already (`occupied`),
 * so the edit has to come from this device's disk, and the write of the
 * server's old text must not get there first.
 *
 * The note is one this device only caught up on: its body is on disk and its
 * Y.Doc holds no history, so the edit waits on disk until the server's state
 * is loaded.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import * as decoding from "lib0/decoding";
import { TFile } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { FILEMETA_MAP } from "../src/crdt/index-room";
import { NoteIdMap } from "../src/crdt/note-id-map";
import type { ProviderRegistry } from "../src/crdt/provider-registry";
import { fromB64, toB64 } from "../src/crdt/wire";
import { createCrdtWiring } from "../src/crdt/wiring";
import { makeCrdtOpSend } from "../src/crdt-op-dispatch";
import { type CrdtOp, CrdtOpQueue } from "../src/crdt-op-queue";
import { fnv1a, reconcileColdStart, SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const OLD = "old.md";
const NEW = "new.md";
const BASE = "server text";
const EDIT = " and my edit";
const PEER = "peer edit, ";

const settle = async (rounds = 60) => {
	for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 1));
};

let live: ProviderRegistry | null = null;
afterEach(async () => {
	await live?.destroyAll();
	live = null;
});

/** The Yjs update inside a sync frame. */
function updateOf(b64: string): { step: number; update: Uint8Array } {
	const dec = decoding.createDecoder(fromB64(b64));
	decoding.readVarUint(dec); // message kind
	return { step: decoding.readVarUint(dec), update: decoding.readVarUint8Array(dec) };
}

/** The server's row for the note. */
interface Row {
	path: string;
	doc: Y.Doc;
}

/** What outlives an app restart. */
interface Kept {
	id: string;
	disk: Map<string, string>;
	row: Row;
	marks: Map<string, unknown>;
	syncState: any;
	queue: any[];
	ops: CrdtOp[];
	noteIds: Record<string, string>;
}

let runs = 0;

async function device(kept?: Kept) {
	const id = kept?.id ?? `id-rename-loss-${++runs}`;
	const disk = kept?.disk ?? new Map([[OLD, BASE]]);
	const marks = kept?.marks ?? new Map<string, unknown>();
	const row: Row = kept?.row ?? { path: OLD, doc: new Y.Doc() };
	if (!kept) row.doc.getText("content").insert(0, BASE);
	const net = { up: !kept, failReads: 0 };
	/** The server's docs of other notes (a conflict copy). */
	const others = new Map<string, Y.Doc>();
	const docOf = (docId: string): Y.Doc => {
		if (docId === id) return row.doc;
		const doc = others.get(docId) ?? new Y.Doc();
		others.set(docId, doc);
		return doc;
	};
	const files = new Map<string, TFile>();
	const fileFor = (p: string) => {
		const f = files.get(p) ?? new TFile(p);
		files.set(p, f);
		return f;
	};
	const find = (p: string) => (disk.has(p) ? fileFor(p) : null);
	const move = (from: string, to: string): TFile => {
		const file = fileFor(from);
		files.delete(from);
		files.set(to, file);
		disk.set(to, disk.get(from) ?? "");
		disk.delete(from);
		file.path = to;
		return file;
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
			rename: async (f: TFile, to: string) => {
				if (disk.has(to)) throw new Error("Destination file already exists!");
				move(f.path, to);
			},
			adapter: { exists: async (p: string) => disk.has(p) },
		},
		fileManager: { trashFile: async (f: TFile) => void disk.delete(f.path) },
		workspace: { getActiveViewOfType: () => null },
	} as any;

	const map = new NoteIdMap();
	const engine = new SyncEngine(
		app,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	const refuse = () => {
		if (!net.up) throw new Error("not joined");
	};
	const wiring = createCrdtWiring({
		ackScope: () => "s",
		noteIdMap: map,
		syncEngine: engine,
		canSendLive: (noteId: string) => engine.hasServerNote(noteId),
		isBound: () => false,
		resendStore: {
			load: (key: string) => marks.get(key),
			save: (key: string, value: unknown) => void marks.set(key, value),
		},
		sendCrdt: (docId: string, b64: string, _gen: number, onStored: () => void) => {
			if (!net.up) return false;
			const { step, update } = updateOf(b64);
			if (step === 2) {
				Y.applyUpdate(docOf(docId), update);
				void Promise.resolve().then(onStored);
			}
			return true;
		},
	} as any);
	const registry = wiring.manager as ProviderRegistry;
	live = registry;
	const ops = new CrdtOpQueue({
		send: makeCrdtOpSend({
			channel: () => (net.up ? ({ crdtCreate: create } as any) : null),
			buildGenesisFrame: (path, noteId) => engine.buildGenesisFrame(path, noteId),
			onCreated: (...args) => engine.applyCrdtCreateAck(...args),
			beginCreate: (path) => engine.beginCreate(path),
			endCreate: (path) => engine.endCreate(path),
			onTerminal: (_op, reason) => {
				throw new Error(`terminal: ${reason}`);
			},
		}),
		now: () => Date.now(),
	});
	/** `crdt_create` for a live id at another path moves the row. The body in
	 *  the frame is stored only when the row already holds exactly it. */
	async function create(docId: string, path: string, b64?: string) {
		refuse();
		if (docId !== id) return { docId, seeded: false, genesisOutcome: "absent" as const };
		row.path = path;
		const held = b64 !== undefined && sameState(row.doc, updateOf(b64).update);
		return {
			docId: id,
			seeded: held,
			genesisOutcome: held ? ("stored" as const) : ("occupied" as const),
		};
	}
	engine.setCrdtManager(registry);
	engine.setNoteIdMap(map);
	engine.setLiveBoundCheck(() => false);
	engine.setCrdtLiveCheck(() => net.up);
	engine.setCrdtEnrollment(wiring.enrollment);
	engine.setCrdtHasPendingOp((docId) => ops.hasPending(docId, "create", null));
	engine.setCrdtPorts({
		create,
		enqueue: (op: any) =>
			void ops.enqueue({ kind: op.kind, docId: op.docId, payload: { path: op.path } }),
		catchupSince: async () => ({
			changes: [
				{
					kind: "upsert",
					id,
					path: OLD,
					title: "old",
					content: BASE,
					content_hash: "s",
					version: 1,
					seq: 7,
					folder: "",
					tags: [],
				},
			],
			has_more: false,
			next_seq: null,
		}),
		docState: async (docId: string) => {
			refuse();
			if (net.failReads-- > 0) throw new Error("timeout");
			return { b64: toB64(Y.encodeStateAsUpdate(docOf(docId))), head: "h", gen: 0 };
		},
		docUpdate: async (docId: string, b64: string) => {
			refuse();
			Y.applyUpdate(docOf(docId), updateOf(b64).update);
			return { head: "h2" };
		},
	} as any);
	// After a restart the index room is empty: the ids are data.json's cache.
	if (kept) map.seed(kept.noteIds);
	else map.set(OLD, id);
	engine.importSyncState(
		kept?.syncState ?? { [OLD]: { hash: fnv1a(BASE), crdtHead: "h", serverHash: "s" } },
	);
	if (kept) {
		engine.loadQueue(kept.queue);
		ops.load(kept.ops);
	}
	engine.setReady();
	registry.setConnected(net.up);
	const indexNames = async (path: string) => {
		const mine = (map.store as any).map.doc as Y.Doc;
		const theirs = new Y.Doc();
		Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
		const claims = theirs.getMap(FILEMETA_MAP);
		theirs.transact(() => {
			claims.delete(NEW);
			claims.set(path, { note_id: id });
		});
		Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs), "server");
	};
	return {
		engine,
		registry,
		/** The next `n` reads of the server's text fail. */
		failReads: (n: number) => {
			net.failReads = n;
		},
		/** Another device's edit, stored by the server. */
		peerEdit: () => row.doc.getText("content").insert(0, PEER),
		/** A row of the catch-up feed. */
		feedRow: async (path: string, seq: number, noteId = id) => {
			const content = docOf(noteId).getText("content").toString();
			await (engine as any).applySyncChange({
				kind: "upsert",
				id: noteId,
				path,
				title: path,
				content,
				content_hash: `s${seq}`,
				version: seq,
				seq,
				folder: "",
				tags: [],
			});
			await settle();
		},
		/** Another device's new note, `text`, on the server. */
		peerNote: (noteId: string, text: string) =>
			docOf(noteId).getText("content").insert(0, text),
		/** The live broadcast of the note at `path` (it carries no seq). */
		broadcast: (path: string) =>
			engine.handleStreamEvent({
				event_type: "upsert",
				kind: "note",
				id,
				path,
				content_hash: "live",
				version: 2,
			} as any),
		/** The catch-up's delete pass, while the server has the old path. */
		deletePass: (listed = true) =>
			(engine as any).reconcileFromManifest({
				notes: listed ? [{ id, path: row.path, content_hash: "s", seq: 7 }] : [],
				attachments: [],
			}),
		/** The server refuses the queued rename for good. */
		refuseRename: () => {
			const [op] = ops.all();
			engine.onCrdtOpTerminal(op, "path_taken");
			ops.load([]);
		},
		offline: () => {
			net.up = false;
			ops.onLeft();
			registry.setConnected(false);
		},
		/** A save, as the vault event delivers it. */
		edit: async (path: string) => {
			disk.set(path, disk.get(path) + EDIT);
			engine.handleModify(fileFor(path));
			await settle();
		},
		rename: async (from: string, to: string) => {
			await engine.handleRename(move(from, to), from);
			await settle();
		},
		/** The crdt topic joined again: the order main.ts runs. */
		rejoin: async () => {
			net.up = true;
			engine.reopenRoomsOnRejoin([]);
			registry.setConnected(true);
			await ops.onJoined();
			engine.retryHeldLocalEdits();
			await engine.flushQueue();
			await engine.runSelfHealSweep("join");
			await settle();
		},
		/** Quit and start again, still offline: the startup pass looks for edits
		 *  before the socket is up. `indexFirst`: the shared index was faster, and
		 *  names the server's path. */
		restart: async (indexFirst = false) => {
			await (registry as any).flushAcked?.();
			const next: Kept = {
				id,
				disk,
				row,
				marks,
				syncState: structuredClone(engine.exportSyncState()),
				queue: structuredClone((engine as any).queue.persistable()),
				ops: structuredClone(ops.all()),
				noteIds: map.toJSON(),
			};
			await registry.destroyAll();
			const again = await device(next);
			if (indexFirst) await again.indexNames(row.path);
			for (const [path, diskContent] of [...disk]) {
				if (!again.engine.needsColdReconcile(path, diskContent)) continue;
				const reread = async () => disk.get(path) ?? "";
				await reconcileColdStart(
					{ path, noteId: id, diskContent, reread },
					again.registry,
					() => {
						throw new Error("corrupt");
					},
				);
			}
			await settle();
			return again;
		},
		/** The id `path` has here, and where the note is. */
		idAt: (path: string) => map.get(path),
		mintAt: (path: string) => map.getOrMint(path),
		notePath: () => map.pathForId(id),
		nameTaken: (otherId: string) => map.set(NEW, otherId),
		isHeld: () => map.store.isPendingUpload(id),
		published: () => (map.store as any).map.toJSON(),
		id,
		/** The queued rename is gone: lost with the app, never answered. */
		dropQueuedRename: () => ops.load([]),
		/** The server's index answers the rejoin and has the note at `path`. */
		indexNames,
		/** The index room's first load, still from before the rename. */
		staleIndex: async () => {
			const theirs = new Y.Doc();
			theirs.getMap(FILEMETA_MAP).set(OLD, { note_id: id });
			Y.applyUpdate((map.store as any).map.doc, Y.encodeStateAsUpdate(theirs), "server");
			await engine.onIndexRoomSynced();
		},
		/** The same, while its row still has the old path: it takes the note's
		 *  claim back there. */
		indexNamesOldPath: () => indexNames(OLD),
		/** Where a server row naming the note at `path` is applied. */
		claimedAt: (path: string, seq: number): string =>
			(engine as any).resolvePathClaim(id, path, seq),
		/** The catch-up feed's row from before the rename. */
		catchUpRow: () => engine.catchupViaSeqReplay(),
		/** The server's text reaches the note (a room's first answer). */
		serverState: async () => {
			await engine.applyPushedNoteUpdate(id, Y.encodeStateAsUpdate(row.doc), "h");
			await settle();
		},
		/** The server's text is written at the path the id map holds now. */
		writeServerText: () => engine.flushFromCrdt(map.pathForId(id) ?? "", BASE),
		connect: () => {
			net.up = true;
			registry.setConnected(true);
		},
		state: () => ({
			disk: Object.fromEntries(disk),
			server: { path: row.path, text: row.doc.getText("content").toString() },
		}),
	};
}

/** Does `doc` already hold everything in `update`? */
function sameState(doc: Y.Doc, update: Uint8Array): boolean {
	const before = Y.encodeStateAsUpdate(doc);
	const copy = new Y.Doc();
	Y.applyUpdate(copy, before);
	Y.applyUpdate(copy, update);
	return Buffer.from(Y.encodeStateAsUpdate(copy)).equals(Buffer.from(before));
}

const WANT = { disk: { [NEW]: BASE + EDIT }, server: { path: NEW, text: BASE + EDIT } };

describe("a note edited and renamed offline keeps its edit", () => {
	test("edited, then renamed, then back online", async () => {
		const d = await device();
		d.offline();
		await d.edit(OLD);
		await d.rename(OLD, NEW);
		await d.rejoin();
		expect(d.state()).toEqual(WANT);
	});

	test("renamed, then edited, then back online", async () => {
		const d = await device();
		d.offline();
		await d.rename(OLD, NEW);
		await d.edit(NEW);
		await d.rejoin();
		expect(d.state()).toEqual(WANT);
	});

	test("the server's index and an old catch-up row name the old path first", async () => {
		const d = await device();
		d.offline();
		await d.edit(OLD);
		await d.rename(OLD, NEW);
		d.connect();
		await d.indexNamesOldPath();
		await d.catchUpRow();
		await d.serverState();
		await d.rejoin();
		expect(d.state()).toEqual(WANT);
	});

	test("a file moved along with its unsent edit does not record the edit as synced", async () => {
		const d = await device();
		d.offline();
		await d.edit(OLD);
		await d.rename(OLD, NEW);
		d.connect();
		await d.indexNamesOldPath();
		await d.writeServerText();
		await d.serverState();
		await d.rejoin();
		expect(d.state().server.text).toBe(BASE + EDIT);
		expect(Object.values(d.state().disk)).toEqual([BASE + EDIT]);
	});
});

describe("an unconfirmed rename against the server's older view", () => {
	test("the delete pass keeps a file whose id the index took back", async () => {
		const d = await device();
		d.offline();
		await d.edit(OLD);
		await d.rename(OLD, NEW);
		d.connect();
		await d.indexNamesOldPath();
		await d.deletePass();
		expect(d.state().disk).toEqual({ [NEW]: BASE + EDIT });
		await d.rejoin();
		await d.feedRow(NEW, 9);
		expect(d.state()).toEqual(WANT);
	});

	test("the delete pass keeps it after a refused rename too", async () => {
		const d = await device();
		d.offline();
		await d.edit(OLD);
		await d.rename(OLD, NEW);
		d.refuseRename();
		d.connect();
		await d.indexNamesOldPath();
		await d.deletePass();
		expect(d.state().disk).toEqual({ [NEW]: BASE + EDIT });
	});

	test("a row from before the rename, after its echo, does not undo it", async () => {
		const d = await device();
		d.offline();
		await d.edit(OLD);
		await d.rename(OLD, NEW);
		await d.rejoin();
		await d.broadcast(NEW);
		await d.feedRow(OLD, 8);
		expect(d.state()).toEqual(WANT);
	});

	test("an old row does not undo another device's later rename", async () => {
		const d = await device();
		await d.rename(OLD, NEW);
		await d.broadcast(NEW);
		await d.broadcast("third.md");
		await d.feedRow(OLD, 8);
		expect(d.state().disk).toEqual({ "third.md": BASE });
	});

	test("an old row follows the index to a path the note never left", async () => {
		const d = await device();
		d.offline();
		await d.rename(OLD, NEW);
		d.connect();
		await d.indexNames("third.md");
		expect(d.claimedAt(OLD, 8)).toBe("third.md");
	});

	test("an old row is not aimed at another note that took the new name", async () => {
		const d = await device();
		d.offline();
		await d.rename(OLD, NEW);
		d.connect();
		await d.indexNamesOldPath();
		expect(d.claimedAt(OLD, 8)).toBe(NEW);
		const other = "0199aaaa-0000-7000-8000-000000000001";
		d.peerNote(other, "another note");
		await d.feedRow(NEW, 21, other);
		expect(d.claimedAt(OLD, 8)).toBe(OLD);
	});
});

describe("a file that moves along with a note", () => {
	test("another note took the old name: its text is not sent as this note's edit", async () => {
		const d = await device();
		await d.feedRow("third.md", 9);
		const other = "0199aaaa-0000-7000-8000-000000000001";
		d.peerNote(other, "another note");
		await d.feedRow(OLD, 10, other);
		await d.rename("third.md", NEW);
		await d.rejoin();
		await d.feedRow("third.md", 11);
		await d.serverState();
		expect(d.state().server.text).toBe(BASE);
	});
});

describe("an offline edit whose server text loads late, or with another device's edit", () => {
	for (const reads of [1, 1000]) {
		test(`the rename lands and ${reads} read(s) of the server's text fail`, async () => {
			const d = await device();
			d.offline();
			await d.edit(OLD);
			await d.rename(OLD, NEW);
			d.failReads(reads);
			await d.rejoin();
			expect(d.state().disk).toEqual({ [NEW]: BASE + EDIT });
			// The next join sends what is still held.
			d.failReads(0);
			await d.rejoin();
			expect(d.state()).toEqual(WANT);
		});
	}

	for (const renamed of [false, true]) {
		test(`${renamed ? "renamed, a failed read" : "not renamed"}: both edits are kept`, async () => {
			const d = await device();
			d.offline();
			await d.edit(OLD);
			if (renamed) {
				await d.rename(OLD, NEW);
				d.failReads(1);
			}
			d.peerEdit();
			await d.rejoin();
			const { disk, server } = d.state();
			expect(server.text).toBe(PEER + BASE);
			expect(Object.values(disk).sort()).toEqual([PEER + BASE, BASE + EDIT].sort());
		});
	}
});

/** #833: the server has the note at its old path while the rename waits. A
 *  restart forgets everything but the row, the queues and the files. */
describe("renamed offline, then the app restarts", () => {
	const orders = ["edited, then renamed", "renamed, then edited"];
	const editAndRename = async (order: string) => {
		const d = await device();
		d.offline();
		if (order.startsWith("edited")) await d.edit(OLD);
		await d.rename(OLD, NEW);
		if (order.startsWith("renamed")) await d.edit(NEW);
		return d;
	};
	const times = (text: string, part: string) => text.split(part).length - 1;

	for (const order of orders) {
		test(`${order}: the text is there once`, async () => {
			const d = await (await editAndRename(order)).restart();
			await d.rejoin();
			expect(d.state()).toEqual(WANT);
		});

		test(`${order}, another device's edit: both kept, nothing twice`, async () => {
			const before = await editAndRename(order);
			before.peerEdit();
			const d = await before.restart();
			await d.rejoin();
			await d.rejoin();
			const { disk, server } = d.state();
			expect(server).toEqual({ path: NEW, text: PEER + BASE });
			expect(Object.values(disk).sort()).toEqual([PEER + BASE, BASE + EDIT].sort());
		});
	}

	test("the queued rename is lost: the text is still there once", async () => {
		const before = await editAndRename("renamed, then edited");
		before.dropQueuedRename();
		const d = await before.restart();
		await d.rejoin();
		await d.rejoin();
		expect(times(d.state().server.text, BASE)).toBe(1);
		expect(d.state().server.text).toContain(EDIT);
	});

	test("the rename lands but the server's text cannot be read: the edit waits", async () => {
		const d = await (await editAndRename("renamed, then edited")).restart();
		d.failReads(1000);
		await d.rejoin();
		expect(d.state().disk).toEqual({ [NEW]: BASE + EDIT });
		d.failReads(0);
		await d.rejoin();
		expect(d.state()).toEqual(WANT);
	});

	// The index room is in memory only: a start loads it afresh, and the server
	// names the old path until it has the rename.
	for (const when of ["before", "after"]) {
		for (const order of orders) {
			test(`${order}, the index names the old path ${when} the startup pass`, async () => {
				const d = await (await editAndRename(order)).restart(when === "before");
				if (when === "after") await d.indexNames(OLD);
				await d.rejoin();
				expect(d.state()).toEqual(WANT);
				expect(d.published()).toEqual({ [NEW]: { note_id: d.id } });
			});
		}
	}

	test("a row saved by 1.46.1 names no old path: the text is there once", async () => {
		const before = await editAndRename("renamed, then edited");
		for (const row of Object.values(before.engine.exportSyncState())) delete row.movedFrom;
		const d = await before.restart(true);
		await d.rejoin();
		expect(d.state()).toEqual(WANT);
	});

	test("renamed again after the restart: the text is there once", async () => {
		const once = await (await editAndRename("edited, then renamed")).restart(true);
		await once.rename(NEW, "third.md");
		const d = await once.restart(true);
		await d.rejoin();
		expect(d.state()).toEqual({
			disk: { "third.md": BASE + EDIT },
			server: { path: "third.md", text: BASE + EDIT },
		});
	});

	test("a catch-up row from before the rename leaves the file where it is", async () => {
		const d = await (await editAndRename("renamed, then edited")).restart(true);
		await d.feedRow(OLD, 8);
		expect(d.state().disk).toEqual({ [NEW]: BASE + EDIT });
	});

	test("deleted elsewhere meanwhile: the delete pass keeps the unsent edit", async () => {
		const d = await (await editAndRename("renamed, then edited")).restart();
		await d.deletePass(false);
		expect(d.state().disk).toEqual({ [NEW]: BASE + EDIT });
	});

	test("a new note at the old name does not get the renamed note's id", async () => {
		const d = await (await editAndRename("renamed, then edited")).restart(true);
		expect(d.idAt(OLD)).toBeNull();
		expect(d.mintAt(OLD)).not.toBe(d.id);
		expect(d.notePath()).toBe(NEW);
	});

	test("the new name went to another note before the restart: it keeps it", async () => {
		const before = await editAndRename("renamed, then edited");
		before.nameTaken("other-id");
		const d = await before.restart();
		expect(d.idAt(NEW)).toBe("other-id");
	});

	test("the rename expired and another device moves the note on: nothing stays held", async () => {
		const d = await (await editAndRename("renamed, then edited")).restart();
		(d.engine as any).pendingLocalMoves.clear();
		await d.feedRow("peer.md", 20);
		expect(d.notePath()).toBe("peer.md");
		expect(d.isHeld()).toBe(false);
	});

	test("the rename is confirmed before the index loads with the old path", async () => {
		const d = await (await editAndRename("renamed, then edited")).restart();
		await d.rejoin();
		await d.staleIndex();
		expect(d.notePath()).toBe(NEW);
		expect(d.published()).toEqual({ [NEW]: { note_id: d.id } });
	});

	test("renamed after an offline start: the gate knows the server has the text", async () => {
		const d = await (await device()).restart();
		await d.rename(OLD, NEW);
		await d.edit(NEW);
		expect(await d.registry.applyLocalEdit(d.id, BASE + EDIT)).toBeNull();
		await d.rejoin();
		expect(d.state()).toEqual(WANT);
	});

	test("no restart, the index names the old path again: the gate stays shut", async () => {
		const d = await editAndRename("renamed, then edited");
		await d.indexNames(OLD);
		expect(await d.registry.applyLocalEdit(d.id, BASE + EDIT)).toBeNull();
	});
});
