/**
 * The manifest delete pass trashes a note only when its sync row proves the
 * server had it as a note (`hasServerNoteProof`). Plugins up to 1.45.1 let an
 * attachment stored at a note's path record a row there, so once that bad
 * server row went away the pass trashed a note the server never had.
 *
 * Every case crosses a real restart (state and ids exported, a new engine
 * built from them) and drives the poll's own order: catch-up, then the sweep.
 */
import { describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { fnv1a, fnv1aBase64 } from "../src/content-hash";
import { projectCanvas, seedCanvasInto } from "../src/crdt/canvas-codec";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { NoteProvider } from "../src/crdt/note-provider";
import { seedContentInto } from "../src/crdt/note-seed";
import { ProviderRegistry } from "../src/crdt/provider-registry";

import { NotesCapGate } from "../src/crdt-op-dispatch";
import { destroyRemoteLog, initRemoteLog } from "../src/remote-log";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { waitFor } from "./helpers/wait-for";

const LONG_AGO = 1000;

/** One device's vault plus the server, both outliving an engine restart. */
function world() {
	const disk = new Map<string, { file: TFile; body: string }>();
	const notes = new Map<string, { id: string; body: string; seq: number }>();
	const attachments = new Set<string>();
	const tombstones = new Set<string>();
	/** The op-log's delete rows; a test clears it to model a collected one. */
	const deletes = new Map<string, { path: string; seq: number }>();
	const faults = { feed: false, write: false, refused: 0, noteCap: Number.POSITIVE_INFINITY };
	/** The server's CRDT docs, by note id: they outlive a device's restart. */
	const serverDocs = new Map<string, Y.Doc>();
	/** Room replies wait on this; a test swaps it to model a slow socket. */
	const socket = { ready: Promise.resolve() };
	const trashed: string[] = [];
	const uploads: string[] = [];
	let seq = 10;

	const write = (path: string, body: string, mtime = LONG_AGO) => {
		const file = new TFile(path, mtime, body.length);
		file.extension = file.extension.toLowerCase(); // as Obsidian does
		file.stat.ctime = disk.get(path)?.file.stat.ctime ?? mtime; // an edit keeps it
		disk.set(path, { file, body });
	};
	const store = (path: string, id: string, body: string) => {
		uploads.push(path);
		notes.set(path, { id, body, seq: ++seq });
	};
	const removeOnServer = (path: string) => {
		const note = notes.get(path);
		seq++;
		if (note) {
			tombstones.add(note.id);
			deletes.set(note.id, { path, seq });
		}
		notes.delete(path);
		attachments.delete(path);
	};
	const renameOnServer = (from: string, to: string) => {
		const note = notes.get(from);
		if (!note) throw new Error(`no note at ${from}`);
		notes.delete(from);
		notes.set(to, { ...note, seq: ++seq });
	};
	/** Another device's canvas save, merged into the server's doc. */
	const editCanvasOnServer = (path: string, body: string) => {
		const note = notes.get(path);
		const doc = note && serverDocs.get(note.id);
		if (!note || !doc) throw new Error(`no synced canvas at ${path}`);
		seedCanvasInto(doc, body);
		notes.set(path, { ...note, body, seq: ++seq });
	};
	/** `crdt_catchup_since`: the live rows and tombstones past the cursor. */
	const feed = async (since: number) => {
		if (faults.feed) throw new Error("socket dropped");
		const base = { type: "note" as const, title: "", folder: "", tags: [], mtime: 1 };
		const changes = [
			...[...notes].map(([path, n]) => ({
				...base,
				id: n.id,
				path,
				content: path.endsWith("canvas") ? "" : n.body, // vestigial for a canvas
				content_hash: `h${n.seq}`,
				version: 1,
				seq: n.seq,
				deleted: false,
			})),
			...[...deletes].map(([id, d]) => ({ ...base, id, ...d, version: 1, deleted: true })),
		]
			.map((c) => ({ ...c, updated_at: new Date(c.seq * 1000).toISOString() }))
			.filter((c) => c.seq > since)
			.sort((a, b) => a.seq - b.seq);
		return { changes, has_more: false, next_seq: seq } as any;
	};

	const app = {
		vault: {
			configDir: ".obsidian",
			getName: () => "Test Vault",
			getFiles: () => [...disk.values()].map((e) => e.file),
			getAbstractFileByPath: (p: string) => disk.get(p)?.file ?? null,
			getFileByPath: (p: string) => disk.get(p)?.file ?? null,
			cachedRead: async (f: TFile) => disk.get(f.path)?.body ?? "",
			read: async (f: TFile) => disk.get(f.path)?.body ?? "",
			getFolderByPath: () => null,
			readBinary: async (f: TFile) => new TextEncoder().encode(disk.get(f.path)?.body).buffer,
			getAllLoadedFiles: () => [],
			createFolder: async () => {},
			create: async (p: string, body: string) => {
				await new Promise((done) => setTimeout(done, 5));
				if (faults.write) {
					faults.refused++;
					throw new Error("disk full");
				}
				write(p, body, Date.now());
				return disk.get(p)?.file;
			},
			modify: async (f: TFile, body: string) => write(f.path, body, Date.now()),
			rename: async (f: TFile, to: string) => {
				const at = disk.get(f.path);
				disk.delete(f.path);
				write(to, at?.body ?? "");
			},
		},
		fileManager: {
			trashFile: async (f: TFile) => {
				trashed.push(f.path);
				disk.delete(f.path);
			},
		},
		workspace: { getActiveViewOfType: () => null, getLeavesOfType: () => [] },
	} as any;

	const api = {
		ping: async () => ({ ok: true }),
		health: async () => true,
		getRateLimit: async () => 0,
		getManifest: async (since?: number) => {
			if (since === seq) return { unchanged: true, change_seq: seq };
			return {
				notes: [...notes].map(([path, n]) => ({
					path,
					id: n.id,
					seq: n.seq,
					content_hash: `h${n.seq}`,
				})),
				attachments: [...attachments].map((path) => ({ path, content_hash: "h" })),
				total_notes: notes.size,
				total_attachments: attachments.size,
				change_seq: seq,
			};
		},
		pushAttachment: async (path: string) => {
			uploads.push(path);
			attachments.add(path);
			return { attachment: { content_hash: "h" } };
		},
		pushNote: async (path: string, body: string) => {
			store(path, `rest-${path}`, body);
			return { note: { id: `rest-${path}`, path, version: 1, content_hash: `h${seq}` } };
		},
	} as unknown as EngramApi;

	const dbPrefix = `proof-${crypto.randomUUID()}`;
	/** The device's REAL registry, handshaking with a server doc per note. */
	const connectRegistry = (engine: SyncEngine, ids: NoteIdMap) => {
		const rooms = new Map<string, NoteProvider>();
		const registry: ProviderRegistry = new ProviderRegistry({
			dbPrefix,
			docKind: (id) => (ids.pathForId(id)?.endsWith("canvas") ? "canvas" : "note"),
			send: (id, frame) => {
				const note = [...notes].find(([, n]) => n.id === id);
				if (!note) return true;
				let room = rooms.get(id);
				if (!room) {
					let doc = serverDocs.get(id);
					if (!doc) {
						doc = new Y.Doc();
						if (note[0].endsWith("canvas")) seedCanvasInto(doc, note[1].body);
						else seedContentInto(doc, doc.getText("content"), note[1].body, false);
						serverDocs.set(id, doc);
					}
					room = new NoteProvider(doc, {
						send: (reply) => {
							void socket.ready.then(() => registry.receive(id, reply));
							return true;
						},
					});
					rooms.set(id, room);
					room.connect();
				}
				room.receive(frame);
				return true;
			},
			// As createCrdtWiring does for a closed note.
			onFlushToDisk: async (id, body, _fmChanged, firstLoad) => {
				const path = ids.pathForId(id);
				if (!path) return undefined;
				const loaded = firstLoad ? id : undefined;
				return (await engine.flushFromCrdt(path, body, loaded)) === false
					? false
					: undefined;
			},
			onSynced: (id) => void engine.commitCrdtConvergence(id),
		});
		registry.setConnected(true);
		engine.setCrdtManager(registry);
		engine.setCrdtEnrollment({
			enroll: (id) => registry.enroll(id),
			reset: (id) => registry.reset(id),
		});
		return () => {
			for (const room of rooms.values()) room.destroy();
		};
	};

	const start = (
		rows: Record<string, unknown>,
		idJson: Record<string, string>,
		cursor = 0,
		real = false,
	) => {
		const engine = new SyncEngine(
			app,
			api,
			{ ...DEFAULT_SETTINGS, vaultId: "v1" },
			mock().mockResolvedValue(undefined),
		);
		const ids = NoteIdMap.fromJSON(idJson);
		const pending = new Map<string, string>();
		engine.setCrdtManager({
			hasHistory: async () => false,
			hasAnyHistoryTransient: async () => false,
			encodeGenesisUpdate: (body: string) => {
				pending.set("body", body);
				return new Uint8Array([1, 2]);
			},
			applyLocalEdit: async (id: string, body: string) => {
				for (const n of notes.values()) if (n.id === id) n.body = body;
				return body;
			},
			applyRemoteUpdate: async () => {},
			encodeStateVector: async () => new Uint8Array([0]),
			projectedText: async () => "",
			closeDoc: () => {},
			removeDoc: async () => {},
		} as unknown as ProviderRegistry);
		engine.setNoteIdMap(ids);
		engine.setCrdtEnrollment({ enroll: () => {}, reset: () => {} });
		const hangUp = real ? connectRegistry(engine, ids) : () => {};
		engine.setCatchupSeq(cursor);
		engine.setCrdtPorts({
			live: () => true,
			catchupSince: feed,
			create: async (docId, path, b64) => {
				// The server refuses a create under an id it just deleted, and the
				// plugin answers that by trashing the file.
				if (tombstones.has(docId)) {
					throw new Error(
						`request failed: ${JSON.stringify({ reason: "recently_deleted" })}`,
					);
				}
				if (notes.size >= faults.noteCap) {
					throw new Error(
						`request failed: ${JSON.stringify({ reason: "notes_cap_reached" })}`,
					);
				}
				store(path, docId, b64 ? (pending.get("body") ?? "") : "");
				return { docId, seeded: false, genesisOutcome: null };
			},
		});
		engine.setSyncStateVaultId("v1");
		engine.importSyncState(rows as any);
		engine.setReady();
		(engine as any).seedEmptyFolders = async () => {};
		(engine as any).syncExplicitFolders = async () => {};
		return {
			engine,
			ids,
			/** What the fallback poll runs. */
			poll: async () => {
				expect((await engine.catchUp()).failed).toBe(0);
				await engine.selfHealSweep();
			},
			/** Save, quit, load. */
			restart: () => {
				hangUp();
				return start(
					JSON.parse(JSON.stringify(engine.exportSyncState())),
					JSON.parse(JSON.stringify(ids.toJSON())),
					engine.getCatchupSeq(),
					real,
				);
			},
		};
	};
	return {
		disk,
		notes,
		attachments,
		deletes,
		faults,
		trashed,
		uploads,
		write,
		removeOnServer,
		renameOnServer,
		editCanvasOnServer,
		serverDocs,
		socket,
		start,
		seq: () => seq,
	};
}

const bytesHash = (body: string) => fnv1aBase64(new TextEncoder().encode(body).buffer);

describe("a note only an attachment row vouches for", () => {
	for (const path of ["Projects/Plan.md", "Projects/Plan.MD", "Boards/Map.canvas"]) {
		const body = path.endsWith("canvas") ? '{"nodes":[],"edges":[]}' : "my only copy";
		const attachmentRow = { hash: bytesHash(body), serverHash: "h" };

		for (const [name, row, minted] of [
			["{hash, serverHash} and a minted id", attachmentRow, true],
			["{hash, serverHash} and no id", attachmentRow, false],
			["an old {hash} row and a minted id", { hash: attachmentRow.hash }, true],
			["an old {hash} row and no id", { hash: attachmentRow.hash }, false],
		] as const) {
			test(`${path}, ${name}: kept, then pushed as a note, once`, async () => {
				const w = world();
				w.write(path, body);
				const first = w.start({ [path]: row }, {});
				if (minted) first.ids.getOrMint(path); // what every cold start does
				const s = first.restart();

				await s.poll();
				expect(w.trashed).toEqual([]);
				expect(w.uploads).toEqual([path]);
				expect(w.notes.get(path)?.body).toBe(body);

				await s.poll();
				const again = s.restart();
				await again.poll();
				expect(w.trashed).toEqual([]);
				expect(w.uploads).toEqual([path]);
				expect(w.disk.get(path)?.body).toBe(body);

				// It is an ordinary synced note now: a delete elsewhere applies.
				w.removeOnServer(path);
				await again.poll();
				expect(w.trashed).toEqual([path]);
				expect(w.uploads).toEqual([path]);
			});
		}

		test(`${path}, edited since the row was recorded: pushed with its current content`, async () => {
			const w = world();
			w.write(path, body);
			const first = w.start({ [path]: attachmentRow }, {});
			first.ids.getOrMint(path);
			const edited = path.endsWith("canvas") ? '{"nodes":[{"id":"n"}],"edges":[]}' : "edited";
			w.write(path, edited, LONG_AGO + 500);

			await first.restart().poll();
			expect(w.trashed).toEqual([]);
			expect(w.notes.get(path)?.body).toBe(edited);
		});
	}

	test("an id the server has tombstoned is never reused for the upload", async () => {
		const w = world();
		const path = "Projects/Plan.md";
		w.write(path, "body");
		w.notes.set(path, { id: "dead-id", body: "", seq: 1 });
		w.removeOnServer(path);
		w.deletes.clear();

		await w.start({ [path]: { hash: 7 } }, { [path]: "dead-id" }).poll();
		expect(w.trashed).toEqual([]);
		expect(w.notes.get(path)?.id).toBeDefined();
		expect(w.notes.get(path)?.id).not.toBe("dead-id");
	});

	test("an unacked mint of this session keeps its id", async () => {
		const w = world();
		const path = "Projects/Plan.md";
		w.write(path, "body");
		const s = w.start({ [path]: { hash: 7 } }, {});
		const id = s.ids.mint(path);

		await s.poll();
		expect(w.notes.get(path)?.id).toBe(id);
	});
});

describe("a genuine delete on another device", () => {
	test("a large one is trashed here after a restart, with nothing re-uploaded", async () => {
		const w = world();
		const paths = Array.from({ length: 40 }, (_, i) =>
			i % 4 === 0 ? `Boards/b${i}.canvas` : `Notes/n${i}.md`,
		);
		for (const p of paths) w.write(p, `body of ${p}`);
		const first = w.start({}, {});
		await first.poll(); // the real push and its acks write the rows
		expect(w.uploads.length).toBe(paths.length);

		const s = first.restart();
		for (const p of paths) w.removeOnServer(p);
		w.deletes.clear(); // collected: only the manifest can tell
		await s.poll();
		await s.poll();

		expect(new Set(w.trashed)).toEqual(new Set(paths));
		expect(w.uploads.length).toBe(paths.length);
		expect(w.notes.size).toBe(0);
	});

	for (const proof of [{ version: 2 }, { seq: 5 }, { crdtHead: "head" }]) {
		test(`${Object.keys(proof)[0]} alone is proof, after a restart`, async () => {
			const w = world();
			w.write("a.md", "x");
			const s = w.start({ "a.md": { hash: fnv1a("x"), ...proof } }, { "a.md": "id" });
			await s.restart().poll();
			expect(w.trashed).toEqual(["a.md"]);
			expect(w.uploads).toEqual([]);
		});
	}

	test("a live-bound heal from the manifest does not erase the row's proof", async () => {
		const w = world();
		w.write("a.md", "x");
		w.notes.set("a.md", { id: "id", body: "x", seq: 9 });
		const s = w.start(
			{ "a.md": { hash: fnv1a("x"), serverHash: "old", version: 1, seq: 9 } },
			{ "a.md": "id" },
		);
		s.engine.setCrdtPorts({ liveBound: () => true });
		const manifest = await (s.engine as any).api.getManifest();
		await (s.engine as any).healDivergedLiveBoundNotes(manifest);
		await s.engine.commitCrdtConvergence("id");

		expect(s.engine.exportSyncState()["a.md"]).toMatchObject({ serverHash: "h9", seq: 9 });
	});

	test("an ordinary attachment is still trashed", async () => {
		const w = world();
		w.write("pics/a.png", "bytes");
		const s = w.start({ "pics/a.png": { hash: bytesHash("bytes"), serverHash: "h" } }, {});
		await s.restart().poll();
		expect(w.trashed).toEqual(["pics/a.png"]);
		expect(w.uploads).toEqual([]);
	});
});

const CANVAS = '{"nodes":[{"id":"n","type":"text","text":"x"}],"edges":[]}';
const settle = () => new Promise((done) => setTimeout(done, 60));

/** The replay leg: a real registry, the op-log feed, and a real restart. */
describe("a note the server has, on a device whose row is hash-only", () => {
	for (const [path, moved, body] of [
		["Notes/a.md", "Notes/b.md", "body"],
		["Boards/a.canvas", "Boards/b.canvas", CANVAS],
	] as const) {
		const synced = () => {
			const w = world();
			w.write(path, body);
			w.notes.set(path, { id: "id-1", body, seq: 9 });
			const s = w.start({ [path]: { hash: fnv1a(body) } }, { [path]: "id-1" }, 9, true);
			return { w, s: s.restart() };
		};

		test(`${path}, renamed elsewhere: one file, one note, same id`, async () => {
			const { w, s } = synced();
			w.renameOnServer(path, moved);
			await s.poll();
			await settle();
			await s.poll();

			expect([...w.disk.keys()]).toEqual([moved]);
			expect([...w.notes.values()].map((n) => n.id)).toEqual(["id-1"]);
			expect(s.ids.get(moved)).toBe("id-1");
			expect(s.ids.pathForId("id-1")).toBe(moved);
			expect(w.uploads).toEqual([]);
			expect(w.trashed).toEqual([]);
		});

		test(`${path}, deleted elsewhere, tombstone replayed: trashed, not uploaded`, async () => {
			const { w, s } = synced();
			w.removeOnServer(path);
			await s.poll();
			await s.poll();
			expect(w.trashed).toEqual([path]);
			expect(w.uploads).toEqual([]);
		});

		test(`${path}: a manifest listing it is recorded as proof, so a later delete applies`, async () => {
			const { w, s } = synced();
			await s.poll();
			w.removeOnServer(path);
			w.deletes.clear();
			await s.restart().poll();
			expect(w.trashed).toEqual([path]);
			expect(w.uploads).toEqual([]);
		});

		test(`${path}: the proof comes even when the saved manifest mark is current`, async () => {
			const { w, s } = synced();
			s.engine.setManifestSeq(w.seq());
			await s.poll();
			expect(s.engine.exportSyncState()[path]?.serverNote).toBe(true);
		});

		for (const [name, change, files] of [
			["renamed", (w: ReturnType<typeof world>) => w.renameOnServer(path, moved), [moved]],
			["deleted", (w: ReturnType<typeof world>) => w.removeOnServer(path), []],
		] as const) {
			test(`${path}, first synced here, then ${name} elsewhere after a restart`, async () => {
				const w = world();
				w.notes.set(path, { id: "id-1", body, seq: 9 });
				const s = w.start({}, {}, 0, true);
				await s.poll();
				await waitFor(() => (s.engine as any).hasServerNoteProof(path), "first sync");
				expect([...w.disk.keys()]).toEqual([path]);

				change(w);
				const again = s.restart();
				await again.poll();
				await settle();
				await again.poll();
				expect([...w.disk.keys()]).toEqual([...files]);
				expect(w.uploads).toEqual([]);
				expect(w.notes.size).toBe(files.length);
			});
		}
	}

	for (const row of [{}, { version: 1 }]) {
		test(`renamed elsewhere, with no replay to say so yet: left alone ${JSON.stringify(row)}`, async () => {
			const w = world();
			w.write("a.md", "x");
			w.notes.set("b.md", { id: "id-1", body: "x", seq: 9 });
			const s = w.start({ "a.md": { hash: fnv1a("x"), ...row } }, { "a.md": "id-1" }, 9);
			const unproven: string[] = [];
			const manifest = await (s.engine as any).api.getManifest();
			await (s.engine as any).reconcileFromManifest(manifest, undefined, undefined, unproven);
			expect(unproven).toEqual([]);
			expect(w.trashed).toEqual([]);
			expect(s.ids.get("a.md")).toBe("id-1");
		});
	}

	test("a note the replay saw after the manifest was read is not re-uploaded", async () => {
		const w = world();
		w.write("a.md", "x");
		w.notes.set("a.md", { id: "id-1", body: "x", seq: 9 });
		const s = w.start({ "a.md": { hash: 7 } }, { "a.md": "id-1" }, 9);
		const sent = (s.engine as any).resendUnprovenNotes(["a.md"], new Set(["id-1"]));
		expect(sent).toBe(0);
		expect(s.ids.get("a.md")).toBe("id-1");
		expect(s.engine.exportSyncState()["a.md"]).toBeDefined();
	});

	test("another device's note at the path is no proof for an attachment's row", async () => {
		const w = world();
		w.write("a.md", "mine");
		w.notes.set("a.md", { id: "id-1", body: "theirs", seq: 9 });
		const s = w.start({ "a.md": { hash: bytesHash("mine") } }, { "a.md": "id-1" }, 9);
		await s.poll();
		expect(s.engine.exportSyncState()["a.md"]?.serverNote).toBeUndefined();
	});
});

describe("a canvas received through catch-up", () => {
	const path = "Boards/a.canvas";

	test("records version, seq and server hash once it is on disk", async () => {
		const w = world();
		w.notes.set(path, { id: "id-1", body: CANVAS, seq: 9 });
		const s = w.start({}, {}, 0, true);
		await s.poll();
		await waitFor(() => s.engine.exportSyncState()[path]?.seq !== undefined, "canvas recorded");
		expect(JSON.parse(w.disk.get(path)?.body ?? "null")).toEqual(JSON.parse(CANVAS));
		expect(s.engine.exportSyncState()[path]).toMatchObject({
			version: 1,
			seq: 9,
			serverHash: "h9",
		});
	});

	const withNodes = (...ids: string[]) =>
		JSON.stringify({ nodes: ids.map((id) => ({ id, type: "text", text: id })), edges: [] });
	const nodeIds = (json = "{}") =>
		((JSON.parse(json).nodes ?? []) as { id: string }[]).map((n) => n.id).sort();
	/** A device that just received the canvas, and what a user's save does. */
	const received = async () => {
		const w = world();
		w.notes.set(path, { id: "id-1", body: withNodes("base"), seq: 9 });
		const s = w.start({}, {}, 0, true);
		await s.poll();
		await waitFor(() => s.engine.exportSyncState()[path]?.seq === 9, "first sync");
		const save = async (engine: SyncEngine, ...ids: string[]) => {
			w.write(path, withNodes(...ids), Date.now());
			const file = w.disk.get(path)?.file;
			if (!file) throw new Error("canvas missing");
			await (engine as any).pushFile(file);
		};
		const onDisk = () => nodeIds(w.disk.get(path)?.body);
		const onServer = () => {
			const doc = w.serverDocs.get("id-1");
			return nodeIds(doc && projectCanvas(doc));
		};
		return { w, s, save, onDisk, onServer };
	};

	test("the first save, in the session that received it, is kept and sent", async () => {
		const { s, save, onDisk, onServer } = await received();
		await save(s.engine, "base", "mine");
		await settle();
		expect(onDisk()).toEqual(["base", "mine"]);
		expect(onServer()).toEqual(["base", "mine"]);
	});

	// Why a canvas push is not held for a staged convergence: the reply's flush
	// writes the doc over disk, so a save the doc has not taken yet is lost.
	test("a save made while the server's edit is in flight survives it", async () => {
		const { w, s: first, save, onDisk, onServer } = await received();
		const s = first.restart();
		let deliver = () => {};
		w.socket.ready = new Promise((done) => {
			deliver = done;
		});
		w.editCanvasOnServer(path, withNodes("base", "theirs"));
		await s.engine.catchUp();
		await save(s.engine, "base", "mine");
		deliver();

		await waitFor(() => onDisk().includes("theirs"), "server edit");
		await settle();
		expect(onDisk()).toEqual(["base", "mine", "theirs"]);
		expect(onServer()).toEqual(["base", "mine", "theirs"]);
	});

	test("records nothing when the write failed", async () => {
		const w = world();
		w.faults.write = true;
		w.notes.set(path, { id: "id-1", body: CANVAS, seq: 9 });
		const s = w.start({}, {}, 0, true);
		await s.poll();
		await waitFor(() => w.faults.refused > 0, "the write was tried");
		await settle();
		expect(w.disk.has(path)).toBe(false);
		expect(s.engine.exportSyncState()[path]?.seq).toBeUndefined();
	});
});

describe("when a kept note is uploaded", () => {
	const path = "Projects/Plan.md";
	const kept = (ids: Record<string, string>) => {
		const w = world();
		w.write(path, "body");
		return { w, s: w.start({ [path]: { hash: 7 } }, ids) };
	};

	test("not before the replay has finished", async () => {
		const { w, s } = kept({});
		w.faults.feed = true;
		await s.engine.catchUp();
		await s.engine.selfHealSweep();
		expect(w.uploads).toEqual([]);
		expect(w.trashed).toEqual([]);

		w.faults.feed = false;
		await s.poll();
		expect(w.uploads).toEqual([path]);
	});

	test("an open note keeps its id, and uploads once closed", async () => {
		const { w, s } = kept({ [path]: "old-id" });
		let open = true;
		s.engine.setCrdtPorts({ liveBound: () => open });
		await s.poll();
		expect(s.ids.get(path)).toBe("old-id");
		expect(w.uploads).toEqual([]);

		open = false;
		await s.poll();
		expect(w.uploads).toEqual([path]);
		expect(s.ids.get(path)).not.toBe("old-id");
	});

	test("a create still in the queue keeps its id and is left to the queue", async () => {
		const { w, s } = kept({ [path]: "queued-id" });
		s.engine.setCrdtHasPendingOp((id) => id === "queued-id");
		await s.poll();
		expect(s.ids.get(path)).toBe("queued-id");
		expect(w.uploads).toEqual([]);
		expect(w.trashed).toEqual([]);
	});
});

describe("two devices each kept their own note at the path", () => {
	for (const path of ["Projects/Plan.md", "Boards/Map.canvas"]) {
		const text = (id: string) =>
			path.endsWith("canvas") ? CANVAS.replaceAll('"x"', `"${id}"`) : `${id}\n`;
		/** Kept by this device, its upload still to come. */
		const kept = async (body = text("mine")) => {
			const w = world();
			w.write(path, body);
			const row = { hash: bytesHash(body), serverHash: "h" };
			const s = w.start({ [path]: row }, {}, 0, true);
			await s.engine.catchUp();
			expect(w.uploads).toEqual([]);
			return { w, s };
		};
		const theirs = (w: ReturnType<typeof world>, body = text("theirs")) =>
			w.notes.set(path, { id: "id-other", body, seq: w.seq() + 1 });
		const holding = (w: ReturnType<typeof world>, id: string) =>
			[...w.disk].filter(([, e]) => e.body.includes(id)).map(([p]) => p);

		for (const restarted of [false, true]) {
			const when = restarted ? ", after a restart" : "";
			test(`${path}: the other device's upload lands first${when}, ours is not lost`, async () => {
				const { w, s: first } = await kept();
				const s = restarted ? first.restart() : first;
				theirs(w);
				await s.engine.catchUp();
				await waitFor(() => holding(w, "theirs").includes(path), "their note");
				await settle();
				expect(holding(w, "theirs")).toEqual([path]);
				expect(holding(w, "mine").length).toBe(1);
			});
		}

		test(`${path}: the other device's upload is the same text, so no copy is made`, async () => {
			const { w, s } = await kept();
			theirs(w, text("mine"));
			await s.engine.catchUp();
			const recorded = () => s.engine.exportSyncState()[path]?.hash !== 0;
			await waitFor(recorded, "their note recorded");
			await s.poll();
			await settle();
			expect([...w.disk.keys()]).toEqual([path]);
			const row = s.engine.exportSyncState()[path];
			expect(row?.hash).toBe(fnv1a(w.disk.get(path)?.body ?? ""));
			expect(row?.unbanked).toBeUndefined();
		});

		test(`${path}: held at the note cap, uploaded once when it lifts`, async () => {
			const { w, s } = await kept();
			let open = false;
			const gate = { isClosed: () => !open, isCapClosed: () => !open };
			(s.engine as any).notesCapGate = { ...gate, namedWaitMs: () => null, createAcked() {} };
			expect(s.engine.capBlocksCreate(path)).toBe(true);
			await s.poll();
			await s.poll();
			expect(w.uploads).toEqual([]);

			open = true;
			await s.poll();
			await s.poll();
			expect(w.uploads).toEqual([path]);
			expect(s.engine.exportSyncState()[path]?.unbanked).toBeUndefined();
		});

		test(`${path}: waiting through later passes and a restart, uploaded once under one id`, async () => {
			const { w, s } = await kept();
			s.ids.getOrMint(path);
			const id = s.ids.get(path);
			w.removeOnServer("elsewhere.md"); // the manifest moves on
			const again = s.restart();
			await again.engine.catchUp();
			expect(again.ids.get(path)).toBe(id);
			await again.poll();
			await again.poll();
			expect(w.uploads).toEqual([path]);
			expect(w.trashed).toEqual([]);
		});

		test(`${path}: deleting ours before it uploads does not delete theirs`, async () => {
			const { w, s } = await kept();
			s.ids.getOrMint(path);
			theirs(w);
			const sent: unknown[] = [];
			s.engine.setCrdtEnqueue((op) => void sent.push(op));
			const file = w.disk.get(path)?.file;
			if (!file) throw new Error("note missing");
			w.disk.delete(path);
			await s.engine.handleDelete(file);
			expect(sent).toEqual([]);
		});

		test(`${path}: another device deleting its note there leaves ours readable`, async () => {
			const { w, s } = await kept();
			s.ids.getOrMint(path);
			w.deletes.set("id-other", { path, seq: w.seq() + 1 });
			await s.engine.catchUp();
			await settle();
			expect(holding(w, "mine").length).toBe(1);
		});

		test(`${path}: renamed before it uploads, it goes up once at the new path`, async () => {
			const { w, s } = await kept();
			const to = path.replace("/", "/Renamed ");
			const old = w.disk.get(path);
			if (!old) throw new Error("note missing");
			w.disk.delete(path);
			w.write(to, old.body);
			const file = w.disk.get(to)?.file;
			if (!file) throw new Error("note missing");
			await s.engine.handleRename(file, path);
			await s.poll();
			await s.poll();
			expect(w.uploads).toEqual([to]);
			expect(w.trashed).toEqual([]);
			expect([...w.disk.keys()]).toEqual([to]);
		});
	}
});

describe("a row whose frame the server dropped, under an id it has deleted", () => {
	const path = "Projects/Plan.md";
	for (const row of [undefined, { hash: 7, serverHash: "h" }]) {
		test(`${row ? "an attachment's row" : "no row"} before: kept and uploaded under a new id`, async () => {
			const w = world();
			w.write(path, "body");
			w.notes.set(path, { id: "dead-id", body: "", seq: 1 });
			w.removeOnServer(path);
			w.deletes.clear();
			const first = w.start(row ? { [path]: row } : {}, { [path]: "dead-id" });
			first.engine.clearPushedBaselineForId("dead-id"); // note_not_found
			await first.restart().poll();
			expect(w.trashed).toEqual([]);
			expect(w.notes.get(path)?.body).toBe("body");
			expect(w.notes.get(path)?.id).not.toBe("dead-id");
		});
	}

	test("a note waiting for its upload still waits after a dropped frame", async () => {
		const w = world();
		w.write(path, "body");
		const s = w.start({ [path]: { hash: 7 } }, {}, 0, true);
		await s.engine.catchUp();
		const id = s.ids.getOrMint(path);
		s.engine.clearPushedBaselineForId(id);
		expect(s.engine.awaitsUpload(path)).toBe(true);
	});
});

describe("a note refused at the plan's note cap", () => {
	const path = "Ideas/Only here.md";
	const badRow = { hash: 0, unbanked: true };
	const plan = (tier: string) => ({ tier }) as any;

	/** One note stored, the cap reached, and `path` waiting under `id`: minted
	 *  this session, or `saved` by an earlier one. */
	async function refused(rows: Record<string, unknown> = {}, saved = false, real = false) {
		const w = world();
		w.write("Stored.md", "stored");
		w.write(path, "my only copy");
		const gate = new NotesCapGate(() => Date.now());
		const wire = (s: ReturnType<typeof w.start>) => {
			s.engine.setCrdtPorts({ capGate: gate });
			s.engine.applyPlanState(plan("free"));
			return s;
		};
		w.notes.set("Stored.md", { id: "stored-id", body: "stored", seq: 1 });
		w.faults.noteCap = 1;
		const s = wire(
			w.start(
				{ "Stored.md": { hash: fnv1a("stored"), version: 1, seq: 1 }, ...rows },
				{ "Stored.md": "stored-id", ...(saved ? { [path]: "saved-id" } : {}) },
				0,
				real,
			),
		);
		const id = saved ? "saved-id" : s.ids.mint(path);
		return { w, s, gate, wire, id };
	}

	/** Another device writes a note, so the next manifest is a full one. */
	const serverMoves = (w: ReturnType<typeof world>) => {
		w.notes.set("Other.md", { id: "other-id", body: "other", seq: 1 });
		w.removeOnServer("nothing.md"); // only bumps change_seq
	};

	const upgrade = async (w: ReturnType<typeof world>, s: ReturnType<typeof w.start>) => {
		w.faults.noteCap = Number.POSITIVE_INFINITY;
		s.engine.applyPlanState(plan("starter"));
		await waitFor(() => w.uploads.includes(path));
	};

	test("a note_not_found records a note minted here as never sent, not as synced, and leaves a synced note's proof", async () => {
		const { s, id } = await refused();
		s.engine.clearPushedBaselineForId(id);
		s.engine.clearPushedBaselineForId("stored-id");
		const rows = s.engine.exportSyncState();
		expect(rows[path]).toEqual({ hash: 0, unbanked: "never_sent" });
		expect(rows["Stored.md"]).toMatchObject({ hash: 0, unbanked: true, version: 1 });
	});

	test("stays on disk through the server comparison, then uploads by itself after the upgrade", async () => {
		const { w, s, gate, id } = await refused();
		await s.poll();
		expect(gate.isCapClosed()).toBe(true);
		s.engine.clearPushedBaselineForId(id);
		serverMoves(w);
		await s.poll();
		expect(w.disk.get(path)?.body).toBe("my only copy");
		expect(s.engine.capBlocksCreate(path)).toBe(true);
		expect(w.uploads).toEqual([]);

		await upgrade(w, s);
		await s.poll();
		expect(w.trashed).toEqual([]);
		expect(w.uploads).toEqual([path]);
		expect(w.notes.get(path)).toMatchObject({ id, body: "my only copy" });
	});

	test("the same across a restart between the refusal and the upgrade", async () => {
		const { w, s, wire, id } = await refused();
		await s.poll();
		s.engine.clearPushedBaselineForId(id);
		serverMoves(w);
		const next = wire(s.restart());
		await next.poll();
		await upgrade(w, next);
		await next.poll();
		expect(w.trashed).toEqual([]);
		expect(w.uploads).toEqual([path]);
		expect(w.notes.get(path)?.body).toBe("my only copy");
	});

	test("an id from an earlier session: healed on the next poll of an idle server", async () => {
		const { w, s, id } = await refused({}, true);
		await s.poll(); // the session's one full proof check is spent
		s.engine.clearPushedBaselineForId(id);
		await s.poll();
		expect(s.engine.capBlocksCreate(path)).toBe(true);

		await upgrade(w, s);
		await s.poll();
		expect(w.trashed).toEqual([]);
		expect(w.uploads).toEqual([path]);
		expect(w.notes.get(path)?.body).toBe("my only copy");
	});

	test("a note_not_found landing while a catch-up reads the manifest is healed by the next", async () => {
		const { w, s, id } = await refused({}, true);
		await s.poll();
		const api = (s.engine as any).api;
		const read = api.getManifest;
		api.getManifest = async (since?: number) => {
			api.getManifest = read;
			const manifest = await read(since);
			s.engine.clearPushedBaselineForId(id);
			return manifest;
		};
		await s.poll();
		await s.poll();
		await upgrade(w, s);
		expect(w.trashed).toEqual([]);
		expect(w.uploads).toEqual([path]);
	});

	test("refused, then a restart: another device's note there leaves a copy of ours", async () => {
		const { w, s } = await refused({}, false, true);
		await s.poll();
		expect(s.engine.exportSyncState()[path]).toEqual({ hash: 0, unbanked: "never_sent" });
		const next = s.restart();
		w.notes.set(path, { id: "theirs-id", body: "theirs\n", seq: w.seq() + 1 });
		w.removeOnServer("nothing.md"); // only bumps change_seq
		await next.engine.catchUp();
		await waitFor(() => w.disk.get(path)?.body === "theirs\n");
		expect([...w.disk.values()].some((e) => e.body.includes("my only copy"))).toBe(true);
	});

	for (const restarts of [false, true]) {
		test(`another device's note takes the path first${restarts ? ", after a restart" : ""}: our text is kept as a copy`, async () => {
			const { w, s, id } = await refused({}, false, true);
			await s.poll();
			s.engine.clearPushedBaselineForId(id);
			const now = restarts ? s.restart() : s;
			w.notes.set(path, { id: "theirs-id", body: "theirs\n", seq: w.seq() + 1 });
			w.removeOnServer("nothing.md"); // only bumps change_seq
			await now.engine.catchUp();
			await waitFor(() => w.disk.get(path)?.body === "theirs\n");
			expect([...w.disk.values()].some((e) => e.body.includes("my only copy"))).toBe(true);
			expect(w.trashed).toEqual([]);
		});
	}

	for (const [why, hinder] of [
		["the note is open", (e: any, on: boolean) => (e.isViewed = () => on)],
		["the replay fails", (_e: any, on: boolean, w: any) => (w.faults.feed = on)],
	] as const) {
		test(`an id from an earlier session, ${why} at the first try: healed by a later poll of an idle server`, async () => {
			const { w, s, id } = await refused({}, true);
			await s.poll();
			s.engine.clearPushedBaselineForId(id);
			hinder(s.engine, true, w);
			await s.engine.catchUp();
			expect(s.engine.awaitsUpload(path)).toBe(false);
			hinder(s.engine, false, w);
			await s.engine.catchUp();
			expect(s.engine.awaitsUpload(path)).toBe(true);
		});
	}

	test("a bad row saved by an older version is no sync evidence: nothing is trashed, and it uploads", async () => {
		const { w, s } = await refused({ [path]: badRow }, true);
		serverMoves(w);
		await s.poll();
		expect(s.engine.capBlocksCreate(path)).toBe(true); // not read as synced
		expect(w.disk.get(path)?.body).toBe("my only copy");
		expect(w.uploads).toEqual([]);

		await upgrade(w, s);
		await s.poll();
		expect(w.trashed).toEqual([]);
		expect(w.uploads).toEqual([path]);
		expect(w.notes.get(path)?.body).toBe("my only copy");
	});

	test("a bad saved row, upgraded while the app was closed: uploads on the first pass", async () => {
		const { w, s } = await refused({ [path]: badRow }, true);
		w.faults.noteCap = Number.POSITIVE_INFINITY;
		await s.poll();
		expect(w.trashed).toEqual([]);
		expect(w.uploads).toEqual([path]);
	});

	test("a real delete on another device still applies, and is reported without its path", async () => {
		const { w, s } = await refused();
		const lines: string[] = [];
		const logger = initRemoteLog();
		logger.configure(
			async (entries) => {
				lines.push(...entries.map((e) => e.message));
			},
			"1.0.0",
			"test",
		);
		logger.setEnabled(true);
		await s.poll();
		s.engine.clearPushedBaselineForId("stored-id");
		w.removeOnServer("Stored.md");
		w.deletes.clear(); // tombstone collected: only the comparison can tell
		await s.poll();
		await destroyRemoteLog(); // sends what is buffered
		expect(w.trashed).toEqual(["Stored.md"]);
		expect(w.disk.has(path)).toBe(true);
		const report = lines.filter((l) => l.includes("manifest_trash"));
		expect(report).toHaveLength(1);
		expect(report[0]).toContain("notes=1");
		expect(lines.filter((l) => l.includes("note_ids=stored-id"))).toHaveLength(1);
		expect(lines.join("\n")).not.toContain("Stored");
	});
});
