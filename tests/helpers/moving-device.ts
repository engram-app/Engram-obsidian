/** A device whose notes, and the folders above them, are renamed, moved and
 *  deleted while it syncs: the real engine and wiring over a vault that behaves
 *  as Obsidian's does (every disk call takes a while, `create` and `rename`
 *  refuse a taken path, a file object keeps its identity when it moves, each
 *  change fires its event), and a server with rows, folders, a feed and rooms. */
import "fake-indexeddb/auto";
import * as decoding from "lib0/decoding";
import { TFile, TFolder } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../../src/api";
import { canvasIsEmpty, projectCanvas, seedCanvasInto } from "../../src/crdt/canvas-codec";
import { CONTENT_KEY } from "../../src/crdt/frontmatter-codec";
import { NoteIdMap } from "../../src/crdt/note-id-map";
import { seedContentInto } from "../../src/crdt/note-seed";
import type { ProviderRegistry } from "../../src/crdt/provider-registry";
import { fromB64, toB64 } from "../../src/crdt/wire";
import { createCrdtWiring } from "../../src/crdt/wiring";
import { svCovers } from "../../src/crdt/yjs-covers";
import { makeCrdtOpSend } from "../../src/crdt-op-dispatch";
import { type CrdtOp, CrdtOpQueue } from "../../src/crdt-op-queue";
import { docKindFor, isCanvasPath } from "../../src/file-kind";
import { type FolderOp, type FolderOpResult, parentFolder } from "../../src/folder-ops";
import { fnv1a, reconcileColdStart, SyncEngine } from "../../src/sync";
import { DEFAULT_SETTINGS } from "../../src/types";
import { genesisOf, roomReplies, tick } from "./room-device";

interface Note {
	id: string;
	path: string;
	doc: Y.Doc;
	seq: number;
	deleted: boolean;
	/** The stored text, while the doc has none in the shape of the note's type. */
	body?: string;
}
type Folder = { id: string; parent_id: string | null; name: string };

/** What the server sends one device, in order. */
interface Listener {
	event: (e: Record<string, unknown>) => void;
	folder: (change: Folder & { seq: number }) => void;
	update: (id: string, update: Uint8Array) => void;
}

export type Server = ReturnType<typeof makeServer>;

/** The state a server holds for a canvas created with `json`. */
function canvasGenesisOf(json: string): Uint8Array {
	const doc = new Y.Doc();
	seedCanvasInto(doc, json);
	return Y.encodeStateAsUpdate(doc);
}

/** The root map in which the server says which half of a doc is the note's
 *  (Engram#3500, `CrdtBridge.convert_doc/4`). */
const RETYPED = "engram_retyped";

/** `notes`: path -> text. One folder row per folder in the paths. */
export function makeServer(tag: string, texts: Record<string, string>) {
	const notes = new Map<string, Note>();
	const folders = new Map<string, Folder>();
	let seq = 1;
	let made = 0;
	let listener: Listener | null = null;
	const half = (n: Note, kind: "note" | "canvas"): string =>
		kind === "note"
			? n.doc.getText(CONTENT_KEY).toString()
			: canvasIsEmpty(n.doc)
				? ""
				: projectCanvas(n.doc);
	const text = (n: Note) => half(n, docKindFor(n.path)) || (n.body ?? "");
	const markOf = (n: Note) =>
		n.doc.getMap<{ shape: string; hash: number | null }>(RETYPED).get("now");
	/** A rename to a path of the other type, told to the devices as the backend tells
	 *  it: the new path, the whole doc, then the old path. With `convertsDocs` the doc
	 *  gets the text in the new shape first, and keeps the old half. */
	const retype = (n: Note, from: string, live: boolean, device_id?: string) => {
		const [was, now] = [docKindFor(from), docKindFor(n.path)];
		const before = half(n, was) || (n.body ?? "");
		const agree = half(n, was) === before;
		n.body = before;
		if (server.convertsDocs) {
			quiet = true;
			const mark = markOf(n);
			const shapeOf = (kind: "note" | "canvas") => (kind === "canvas" ? "canvas" : "text");
			if (mark?.shape !== shapeOf(was) || mark.hash !== fnv1a(before)) {
				if (now === "note")
					n.doc.transact(() =>
						seedContentInto(n.doc, n.doc.getText(CONTENT_KEY), before, true),
					);
				else if (!seedCanvasInto(n.doc, before)) seedCanvasInto(n.doc, "{}");
			}
			const hash = agree ? fnv1a(text(n)) : null;
			n.doc.getMap(RETYPED).set("now", { shape: shapeOf(now), hash });
			quiet = false;
		}
		if (!live) return;
		listener?.event({ ...at(n), event_type: "upsert", content_hash: hash(n), device_id });
		listener?.update(n.id, Y.encodeStateAsUpdate(n.doc));
		listener?.event({ ...at(n), event_type: "delete", path: from, seq: n.seq, device_id });
	};
	let quiet = false;
	const hash = (n: Note) => `s${fnv1a(text(n))}`;
	const pathOf = (id: string | null): string => {
		const f = id === null ? undefined : folders.get(id);
		if (!f) return "";
		const above = pathOf(f.parent_id);
		return above ? `${above}/${f.name}` : f.name;
	};
	const folderAt = (path: string): Folder | null => {
		if (!path) return null;
		const known = [...folders.values()].find((f) => pathOf(f.id) === path);
		if (known) return known;
		const row = {
			id: `${tag}-f${++made}`,
			parent_id: folderAt(parentFolder(path))?.id ?? null,
			name: path.slice(path.lastIndexOf("/") + 1),
		};
		folders.set(row.id, row);
		return row;
	};
	const add = (id: string, path: string, state?: Uint8Array) => {
		const note = { id, path, doc: new Y.Doc(), seq: ++seq, deleted: false };
		if (state) Y.applyUpdate(note.doc, state);
		folderAt(parentFolder(path));
		notes.set(id, note);
		note.doc.on("update", (u: Uint8Array) => {
			if (quiet) return;
			note.seq = ++seq;
			listener?.update(id, u);
		});
		return note;
	};
	for (const [path, body] of Object.entries(texts))
		add(
			`${tag}-n${notes.size}`,
			path,
			isCanvasPath(path) ? canvasGenesisOf(body) : genesisOf(body),
		);
	const at = (n: Note, extra: object = {}) => ({
		kind: "note",
		id: n.id,
		path: n.path,
		timestamp: Date.now(),
		updated_at: new Date(1_800_000_000_000 + n.seq * 1000).toISOString(),
		seq: n.seq,
		...extra,
	});
	/** A rename's two legs, the new path first, as the backend sends them. */
	const announceMove = (n: Note, from: string, device_id?: string) => {
		if (docKindFor(from) !== docKindFor(n.path)) return retype(n, from, true, device_id);
		listener?.event({ ...at(n), event_type: "upsert", content_hash: hash(n), device_id });
		listener?.event({ ...at(n), event_type: "delete", path: from, seq: n.seq, device_id });
	};
	/** A folder and all in it. The device that did it hears of its notes only. */
	const moveRow = (
		row: Folder,
		parent_id: string | null,
		name: string,
		live: boolean,
		device_id?: string,
	) => {
		const from = pathOf(row.id);
		Object.assign(row, { parent_id, name });
		const to = pathOf(row.id);
		const s = ++seq;
		if (live && !device_id) listener?.folder({ ...row, seq: s });
		if (from === to) return;
		for (const n of notes.values()) {
			if (!n.path.startsWith(`${from}/`)) continue;
			const old = n.path;
			n.path = to + old.slice(from.length);
			n.seq = s;
			if (live && !n.deleted) announceMove(n, old, device_id);
		}
	};
	const server = {
		notes,
		text,
		/** Does a rename to the other type convert the doc (Engram#3500)? */
		convertsDocs: false,
		listen: (l: Listener | null) => {
			listener = l;
		},
		/** `crdt_create` (`Notes.genesis_crdt_note`): makes a note, or moves a known one.
		 *  A name another note has gives that note, and refuses a known one. `onlyNew`
		 *  neither moves nor revives. */
		create: (id: string, path: string, b64?: string, onlyNew?: boolean) => {
			const known = notes.get(id);
			const refuse = (reason: string) => {
				throw new Error(`request failed: ${JSON.stringify({ reason })}`);
			};
			if (known && onlyNew) {
				if (known.deleted) refuse("recently_deleted");
				return { docId: id, seeded: false, genesisOutcome: "occupied" as const };
			}
			const holder = [...notes.values()].find(
				(n) => !n.deleted && n.path === path && n.id !== id,
			);
			if (holder) {
				if (known && !known.deleted) refuse("id_conflict");
				return { docId: holder.id, seeded: false, genesisOutcome: "occupied" as const };
			}
			const update = b64 === undefined ? undefined : updateOf(b64);
			if (known) {
				const from = known.path;
				if (from !== path && !known.deleted) {
					known.path = path;
					known.seq = ++seq;
					folderAt(parentFolder(path));
					announceMove(known, from, "me");
				}
				return { docId: id, seeded: false, genesisOutcome: "occupied" as const };
			}
			const note = add(id, path, update);
			const outcome = update ? ("stored" as const) : ("absent" as const);
			listener?.event({ ...at(note), event_type: "upsert", content_hash: hash(note) });
			return { docId: id, seeded: !!update, genesisOutcome: outcome };
		},
		/** Another device's edit: `word` at the end of a line. */
		edit: (n: Note, line: number, word: string) => {
			const lines = text(n).split("\n");
			const i = Math.min(line, lines.length - 1);
			const pos = lines.slice(0, i + 1).join("\n").length;
			n.doc.getText(CONTENT_KEY).insert(pos, word);
		},
		renameNote: (n: Note, to: string, live: boolean) => {
			const from = n.path;
			n.path = to;
			n.seq = ++seq;
			folderAt(parentFolder(to));
			if (live) announceMove(n, from);
			else if (docKindFor(from) !== docKindFor(to)) retype(n, from, false);
		},
		/** Another device's save of a whole canvas. */
		saveCanvas: (n: Note, json: string) => seedCanvasInto(n.doc, json),
		/** False: another folder there still holds something, or it is in `from`. */
		renameFolder: (from: string, to: string, live: boolean) => {
			const row = folderAt(from) as Folder;
			const taken = [...folders.values()].find((f) => pathOf(f.id) === to);
			const used =
				[...folders.values()].some((f) => f.parent_id === taken?.id) ||
				[...notes.values()].some((n) => !n.deleted && parentFolder(n.path) === to);
			if (`${to}/`.startsWith(`${from}/`) || (taken && used)) return false;
			if (taken) folders.delete(taken.id);
			const parent = folderAt(parentFolder(to))?.id ?? null;
			moveRow(row, parent, to.slice(to.lastIndexOf("/") + 1), live);
			return true;
		},
		/** Set before the device starts: does it answer the device's own folder moves?
		 *  Else such a move stays queued. */
		answersFolderOps: false,
		/** The device's own folder move, refused as the backend refuses it. */
		folderOp: (op: FolderOp): FolderOpResult => {
			const row = folders.get(op.folder_id);
			if (!row || (op.parent_id !== null && !folders.has(op.parent_id)))
				return { kind: "refused", reason: "not_found" };
			for (let at = op.parent_id; at; at = folders.get(at)?.parent_id ?? null)
				if (at === row.id) return { kind: "refused", reason: "cycle" };
			const twin = [...folders.values()].some(
				(f) => f !== row && f.parent_id === op.parent_id && f.name === op.name,
			);
			if (twin) return { kind: "refused", reason: "conflict" };
			moveRow(row, op.parent_id, op.name, true, "me");
			return { kind: "ok", seq };
		},
		remove: (n: Note, live: boolean, device_id?: string) => {
			n.deleted = true;
			n.seq = ++seq;
			if (live) listener?.event({ ...at(n), event_type: "delete", seq: n.seq, device_id });
		},
		row: (n: Note) => ({
			kind: n.deleted ? "delete" : "upsert",
			id: n.id,
			path: n.path,
			title: "t",
			content: n.deleted ? "" : text(n),
			content_hash: hash(n),
			version: n.seq,
			seq: n.seq,
			folder: parentFolder(n.path),
			tags: [],
			deleted: n.deleted,
			updated_at: at(n).updated_at,
		}),
		manifest: () => ({
			notes: [...notes.values()]
				.filter((n) => !n.deleted)
				.map((n) => ({ id: n.id, path: n.path, content_hash: hash(n), seq: n.seq })),
			attachments: [],
			folders: [...folders.values()].map((f) => ({ ...f })),
			change_seq: seq,
		}),
	};
	return server;
}

/** The Yjs update inside a sync frame. */
export function updateOf(b64: string): Uint8Array {
	const dec = decoding.createDecoder(fromB64(b64));
	decoding.readVarUint(dec);
	decoding.readVarUint(dec);
	return decoding.readVarUint8Array(dec);
}

/** For calls Obsidian does not wait for either. */
const quiet = () => undefined;

/** What outlives a restart. */
interface Kept {
	disk: Map<string, string>;
	folders: string[];
	prefix: string;
	marks: Map<string, unknown>;
	data: {
		syncState: any;
		queue: any;
		ops: any;
		ids: Record<string, string>;
		index: any;
		cursor: [number, string | null];
	};
}

/** `delay`: how long the next disk call (`read`, or any other) or event takes. */
export async function movingDevice(
	server: Server,
	delay: (what: "read" | "write" | "event") => number,
	kept?: Kept,
	/** Before the engine starts: a disk put on later missed what it does then. */
	prepare?: (d: { app: any; engine: any }) => void,
) {
	const prefix = kept?.prefix ?? [...server.notes.keys()].join();
	const disk =
		kept?.disk ?? new Map([...server.notes.values()].map((n) => [n.path, server.text(n)]));
	const marks = kept?.marks ?? new Map<string, unknown>();
	const root = new TFolder("", []);
	const tree = new Map<string, TFile | TFolder>([["", root]]);
	const net = { up: !kept };
	/** Notes the server said it does not have, in answer to a frame. */
	const notFound: string[] = [];
	/** False once the app is gone: nothing it had started gets to the disk. */
	let alive = true;
	let engine!: SyncEngine;
	const live = { isBound: (_path: string) => false };
	const editors = { moved: (_from: string, _to: string) => {}, gone: (_path: string) => {} };

	const attach = (f: TFile | TFolder, path: string) => {
		f.path = path;
		if (f instanceof TFile) (f as any).name = path.slice(path.lastIndexOf("/") + 1);
		const parent = tree.get(parentFolder(path)) as TFolder;
		tree.set(path, f);
		(f as any).parent = parent;
		parent.children.push(f);
		return f;
	};
	const detach = (f: TFile | TFolder) => {
		const parent = (f as any).parent as TFolder;
		parent.children = parent.children.filter((c) => c !== f);
		tree.delete(f.path);
	};
	const folderOnDisk = (path: string) => {
		if (tree.has(path)) return;
		folderOnDisk(parentFolder(path));
		attach(new TFolder(path, []), path);
	};
	const find = (p: string) => tree.get(p) ?? null;
	const file = (p: string) => {
		const f = tree.get(p);
		return f instanceof TFile ? f : null;
	};
	for (const p of kept?.folders ?? []) folderOnDisk(p);
	for (const p of disk.keys()) {
		folderOnDisk(parentFolder(p));
		attach(new TFile(p), p);
	}
	/** A disk call takes a while, and never ends when the app is gone. */
	const takes = async (what: "read" | "write") => {
		await tick(delay(what));
		if (!alive) await new Promise(() => {});
	};
	const need = (f: TFile | TFolder) => {
		if (tree.get(f.path) !== f) throw new Error(`ENOENT: ${f.path}`);
	};
	const put = (f: TFile, text: string, seen = true) => {
		disk.set(f.path, text);
		f.stat = { ctime: f.stat.ctime, mtime: Date.now(), size: text.length };
		if (seen) engine.handleModify(f);
	};
	/** Move a file or a folder with all in it, then the events, the folder's first. */
	const move = (f: TFile | TFolder, to: string) => {
		if (tree.has(to)) throw new Error("Destination file already exists!");
		if (!(tree.get(parentFolder(to)) instanceof TFolder)) throw new Error(`ENOENT: ${to}`);
		const events: [TFile | TFolder, string][] = [];
		const carry = (x: TFile | TFolder, path: string) => {
			const from = x.path;
			detach(x);
			attach(x, path);
			events.push([x, from]);
			if (x instanceof TFile) {
				disk.set(path, disk.get(from) as string);
				disk.delete(from);
			} else
				for (const c of [...x.children])
					carry(c, `${path}/${from ? c.path.slice(from.length + 1) : c.path}`);
		};
		carry(f, to);
		for (const [x, from] of events) {
			void engine.handleRename(x, from).catch(quiet);
			if (x instanceof TFile) editors.moved(from, x.path);
		}
	};
	const read = async (f: TFile) => {
		// The text of the moment the disk gets to it.
		const early = delay("read") % 2 === 0;
		need(f);
		const before = disk.get(f.path) as string;
		await takes("read");
		if (early) return before;
		need(f);
		return disk.get(f.path) as string;
	};
	const app = {
		vault: {
			configDir: ".obsidian",
			adapter: {
				exists: async (p: string) => tree.has(p),
				list: async (p: string) => {
					const inside = (find(p) as TFolder | null)?.children ?? [];
					const paths = (folder: boolean) =>
						inside.filter((c) => c instanceof TFolder === folder).map((c) => c.path);
					return { files: paths(false), folders: paths(true) };
				},
			},
			getRoot: () => root,
			getName: () => "Test Vault",
			getAbstractFileByPath: find,
			getFileByPath: file,
			getFolderByPath: (p: string) => (find(p) instanceof TFolder ? find(p) : null),
			getFiles: () => [...tree.values()].filter((f) => f instanceof TFile),
			getMarkdownFiles: () => [...tree.values()].filter((f) => f instanceof TFile),
			getAllLoadedFiles: () => [...tree.values()],
			cachedRead: read,
			read,
			modify: async (f: TFile, text: string) => {
				await takes("write");
				need(f);
				put(f, text);
			},
			process: async (f: TFile, fn: (s: string) => string) => {
				await takes("write");
				need(f);
				const now = disk.get(f.path) as string;
				const next = fn(now);
				if (next !== now) put(f, next);
				return next;
			},
			create: async (p: string, text: string) => {
				if (tree.has(p)) throw new Error("File already exists.");
				await takes("write");
				if (tree.has(p)) throw new Error("File already exists.");
				if (!tree.has(parentFolder(p))) throw new Error(`ENOENT: ${p}`);
				const f = attach(new TFile(p), p) as TFile;
				put(f, text);
				return f;
			},
			createFolder: async (p: string) => {
				if (tree.has(p)) throw new Error("Folder already exists.");
				await takes("write");
				if (tree.has(p)) throw new Error("Folder already exists.");
				if (!tree.has(parentFolder(p))) throw new Error(`ENOENT: ${p}`);
				attach(new TFolder(p, []), p);
			},
			rename: async (f: TFile | TFolder, to: string) => {
				if (tree.has(to)) throw new Error("Destination file already exists!");
				// Obsidian moves what is at the path of this moment. Renamed by the
				// user before the disk gets to it, nothing is there.
				const from = f.path;
				await takes("write");
				if (f.path !== from) throw new Error(`ENOENT: ${from}`);
				need(f);
				move(f, to);
			},
		},
		fileManager: {
			trashFile: async (f: TFile | TFolder) => {
				await takes("write");
				need(f);
				detach(f);
				if (f instanceof TFolder) return;
				disk.delete(f.path);
				editors.gone(f.path);
				void engine.handleDelete(f).catch(quiet);
			},
		},
		workspace: { getActiveViewOfType: () => null, getLeavesOfType: () => [] },
	} as any;

	const map = new NoteIdMap();
	engine = new SyncEngine(
		app,
		{
			getManifest: async () => {
				refuse();
				await tick(delay("event"));
				return server.manifest();
			},
			createFolders: async () => ({ folders: [] }),
			deleteFolder: async () => ({}),
			getFolders: async () => ({ folders: [] }),
		} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, vaultId: "v1", debounceMs: 5 },
		async () => {
			if (alive && started) saved = data();
		},
	);
	/** What the plugin saves, and what it saved last. */
	const data = (): Kept["data"] =>
		structuredClone({
			syncState: engine.exportSyncState(),
			queue: (engine as any).queue.persistable(),
			ops: ops.all(),
			ids: map.toJSON(),
			index: engine.exportFolderIndex(),
			cursor: [engine.getCatchupSeq(), engine.getCatchupId()],
		}) as any;
	let started = false;
	let saved: Kept["data"] | undefined;
	const refuse = () => {
		if (!net.up || !alive) throw new Error("not joined");
	};
	const wiring = createCrdtWiring({
		ackScope: () => "s",
		dbPrefix: prefix,
		noteIdMap: map,
		syncEngine: engine,
		canSendLive: (id: string) => engine.hasServerNote(id),
		isBound: (p: string) => live.isBound(p),
		onBoundUpdate: () => {},
		resendStore: {
			load: (key: string) => marks.get(key),
			save: (key: string, value: unknown) => void marks.set(key, value),
		},
		sendCrdt: (id: string, b64: string, _gen: number, onStored?: () => void) => {
			const note = server.notes.get(id);
			if (!net.up || !alive) return false;
			if (!note || note.deleted) {
				inOrder(() => {
					wiring.onCrdtNoteNotFound(id);
					notFound.push(id);
				});
				return true;
			}
			for (const out of roomReplies(note.doc, b64))
				inOrder(() => wiring.onCrdtMessage(id, out, 0));
			if (onStored) queueMicrotask(onStored);
			return true;
		},
	} as any);
	/** Server messages arrive in the order they were sent, each after a while. */
	let last: Promise<void> = Promise.resolve();
	let line = 0;
	const inOrder = (fn: () => void) => {
		const mine = line;
		const ms = delay("event");
		last = last
			.then(() => tick(ms))
			.then(() => {
				if (alive && net.up && mine === line) fn();
			});
	};
	/** What the engine still does for messages that have arrived. */
	const handling = new Set<Promise<unknown>>();
	const handle = (work: Promise<unknown>) => {
		const done: Promise<unknown> = work.catch(quiet).finally(() => handling.delete(done));
		handling.add(done);
	};
	server.listen({
		event: (e) => inOrder(() => handle(engine.handleStreamEvent(e as any))),
		folder: (c) => inOrder(() => handle(engine.onFolderChanged(c))),
		update: (id, u) => inOrder(() => handle(engine.applyPushedNoteUpdate(id, u, "h"))),
	});
	/** Every message the server has sent is here and fully handled, disk calls
	 *  included. A fixed sleep is overrun on a busy machine. */
	const settled = async () => {
		let seen: Promise<void>;
		do {
			seen = last;
			await seen;
			await Promise.all(handling);
		} while (seen !== last || handling.size > 0);
	};
	const reg = wiring.manager as ProviderRegistry;
	const create = async (id: string, path: string, b64?: string, onlyNew?: boolean) => {
		refuse();
		await tick(delay("event"));
		refuse();
		return server.create(id, path, b64, onlyNew);
	};
	const remove = async (id: string, baseSv?: string) => {
		refuse();
		const note = server.notes.get(id);
		// The note has something the device had not seen when it deleted it.
		if (note && !note.deleted && baseSv !== undefined) {
			const now = Y.decodeStateVector(Y.encodeStateVector(note.doc));
			if (!svCovers(Y.decodeStateVector(fromB64(baseSv)), now)) {
				const reply = { reason: "stale_base", change: server.row(note) };
				throw new Error(`request failed: ${JSON.stringify(reply)}`);
			}
		}
		if (note && !note.deleted) server.remove(note, true, "me");
		return { doc_id: id };
	};
	const ops = new CrdtOpQueue({
		send: makeCrdtOpSend({
			channel: () =>
				net.up && alive ? ({ crdtCreate: create, crdtDeleteAcked: remove } as any) : null,
			buildGenesisFrame: (path, id) => engine.buildGenesisFrame(path, id),
			onCreated: (...args) => engine.applyCrdtCreateAck(...args),
			beginCreate: (path, id) => engine.beginCreate(path, id),
			endCreate: (path) => engine.endCreate(path),
			pathNow: (path, id) => engine.createPathNow(path, id),
			waitsForMove: (path) => engine.createWaitsForMove(path),
			onTerminal: (op, reason, reply) => engine.onCrdtOpTerminal(op, reason, reply),
		}),
		now: () => Date.now(),
	});
	prepare?.({ app, engine });
	engine.setDeviceId("me");
	engine.setCrdtManager(reg);
	engine.setCrdtEnrollment(wiring.enrollment);
	engine.setNoteIdMap(map);
	engine.setLiveBoundCheck((p: string) => live.isBound(p));
	engine.setCrdtLiveCheck(() => net.up);
	engine.setCrdtHasPendingOp((id) => ops.hasPending(id, "create", null));
	engine.setCrdtHasPendingDelete((id) => ops.hasPending(id, "delete", null));
	const folderOp = async (op: FolderOp): Promise<FolderOpResult> => {
		if (!net.up || !alive) return { kind: "held" };
		await tick(delay("event"));
		return net.up && alive ? server.folderOp(op) : { kind: "held" };
	};
	engine.setCrdtPorts({
		create,
		delete: (id: string) => remove(id),
		...(server.answersFolderOps && { folderOp }),
		enqueue: ({ kind, docId, path, baseSv, onlyNew, last }: any) =>
			void ops.enqueue({ kind, docId, payload: { path, baseSv, onlyNew } } as CrdtOp, last),
		stageDelete: ({ docId, path, seq }: any) =>
			void ops.enqueue({
				kind: "delete",
				docId,
				payload: { path, seq },
				staged: true,
			} as CrdtOp),
		dropStagedDelete: (docId: string) => ops.dropStaged(docId),
		catchupSince: async (since: number, limit = 100) => {
			refuse();
			const changes = [...server.notes.values()]
				.filter((n) => n.seq > since)
				.sort((a, b) => a.seq - b.seq)
				.map(server.row);
			await tick(delay("event"));
			refuse();
			return { changes: changes.slice(0, limit), has_more: false, next_seq: null };
		},
		docState: async (id: string) => {
			refuse();
			const b64 = toB64(Y.encodeStateAsUpdate((server.notes.get(id) as Note).doc));
			await tick(delay("event"));
			refuse();
			return { b64, head: "h", gen: 0 };
		},
		docUpdate: async (id: string, b64: string) => {
			refuse();
			const note = server.notes.get(id);
			if (!note || note.deleted) throw new Error("not_found");
			Y.applyUpdate(note.doc, updateOf(b64));
			await tick(delay("event"));
			return { head: "h2" };
		},
	} as any);
	if (kept) {
		const { data } = kept;
		map.seed(data.ids);
		engine.importSyncState(data.syncState);
		engine.restoreFolderIndex(data.index);
		engine.loadQueue(data.queue);
		ops.load(data.ops);
		engine.setCatchupSeq(data.cursor[0]);
		engine.setCatchupId(data.cursor[1]);
		(engine as any).syncStateVaultId = "v1";
	} else {
		const rows: Record<string, any> = {};
		for (const n of server.notes.values()) {
			map.set(n.path, n.id);
			rows[n.path] = {
				hash: fnv1a(server.text(n)),
				crdtHead: "h0",
				serverHash: server.row(n).content_hash,
				version: n.seq,
				seq: n.seq,
			};
			await reg.applyRemoteUpdate(n.id, Y.encodeStateAsUpdate(n.doc));
		}
		await tick(30);
		engine.importSyncState(rows);
		engine.setCatchupSeq(server.manifest().change_seq);
		(engine as any).syncStateVaultId = "v1";
		engine.learnFolders(server.manifest().folders);
	}
	engine.setReady();
	started = true;
	saved = data();
	reg.setConnected(net.up);
	await engine.setFolderOpsEnabled(true);

	const connect = async (up: boolean, open: string[] = []) => {
		if (net.up === up) return;
		net.up = up;
		line++;
		if (!up) {
			ops.onLeft();
			reg.setConnected(false);
			return;
		}
		// The order main.ts runs at a join.
		engine.reopenRoomsOnRejoin(open);
		reg.setConnected(true);
		await engine.folderOps.onReconnect();
		await engine.finishStagedDeletes(ops);
		await ops.onJoined();
		await catchUp();
	};
	const catchUp = async () => {
		await engine.reconcileNoteIdMapFromManifest().catch(quiet);
		await engine.catchupViaSeqReplay().catch(quiet);
		engine.retryHeldLocalEdits();
		void engine.flushQueue().catch(quiet);
		await engine.runSelfHealSweep("join").catch(quiet);
		await ops.tick(); // every 5 s in main.ts
	};
	return {
		app,
		disk,
		engine: engine as any,
		map,
		reg,
		live,
		editors,
		file,
		net,
		notFound,
		connect,
		catchUp,
		settled,
		/** Another program's save. `seen`: Obsidian tells the plugin. */
		save: (path: string, text: string, seen = true) => put(file(path) as TFile, text, seen),
		/** The user's rename in Obsidian. False: the target is taken. */
		rename: (path: string, to: string) => {
			const f = tree.get(path);
			if (!f || tree.has(to)) return false;
			folderOnDisk(parentFolder(to));
			move(f, to);
			return true;
		},
		/** Quit and start again, offline: Obsidian's startup check, then its push.
		 *  `crash`: what the plugin had saved is older than its documents. `"last save"`:
		 *  older than its files as well, nothing since then was saved. */
		restart: async (crash: boolean | "last save", prepareNext = prepare) => {
			const early = crash === "last save" ? (saved as Kept["data"]) : data();
			net.up = false;
			line++;
			if (crash) alive = false;
			await Promise.race([reg.destroyAll(), tick(100)]);
			alive = false;
			const next: Kept = {
				disk: new Map(disk),
				folders: [...tree.values()].filter((f) => f instanceof TFolder).map((f) => f.path),
				prefix,
				marks,
				data: crash ? early : data(),
			};
			engine.destroy();
			return movingDevice(server, delay, next, prepareNext);
		},
		startupCheck: async () => {
			for (const [path, text] of [...disk]) {
				const noteId = engine.startupNoteOf(file(path) as TFile);
				if (noteId === null) continue;
				if (!engine.needsColdReconcile(path, text) || engine.awaitsUpload(path)) continue;
				if (engine.isLoadUndecided(noteId)) await engine.settleUndecided(noteId);
				else
					await reconcileColdStart(
						{ path, noteId, diskContent: text },
						{
							getText: (id) => reg.getText(id),
							projectedText: (id) => reg.projectedText(id),
							applyLocalEdit: (id, disk) =>
								engine.foldColdEdit(file(path) as TFile, id, disk),
						},
						() => {},
					);
			}
		},
		end: async () => {
			alive = false;
			net.up = false;
			line++;
			server.listen(null);
			engine.destroy();
			await Promise.race([reg.destroyAll(), tick(100)]);
		},
	};
}
