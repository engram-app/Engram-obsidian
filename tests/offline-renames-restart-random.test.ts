/**
 * Several notes renamed and edited offline, then the app restarts and
 * reconnects while the startup check still runs.
 *
 * Unlike the one-note devices, the parts run at once here, as in main.ts: the
 * startup check of every note is not waited for, the join may land in the middle
 * of it, and each server answer takes its own random time. Docs, rows, queues and
 * ids come back from what the app saves.
 *
 * SEED=<n> sets the first run, RUNS=<n> how many. A seed fixes what is done, not
 * how the timers fall, so run a failing one a few times.
 */
import { describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import * as encoding from "lib0/encoding";
import { TFile } from "obsidian";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { CONTENT_KEY } from "../src/crdt/frontmatter-codec";
import { FILEMETA_MAP, IndexRoom } from "../src/crdt/index-room";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { seedContentInto } from "../src/crdt/note-seed";
import type { ProviderRegistry } from "../src/crdt/provider-registry";
import { toB64 } from "../src/crdt/wire";
import { createCrdtWiring } from "../src/crdt/wiring";
import { makeCrdtOpSend } from "../src/crdt-op-dispatch";
import { type CrdtOp, CrdtOpQueue } from "../src/crdt-op-queue";
import { fnv1a, reconcileColdStart, SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { roomReplies } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";
import { mulberry32 } from "./sim/prng";

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Row {
	path: string;
	doc: Y.Doc;
	seq: number;
}

/** The server: note rows, their docs and the index doc. It outlives the app. */
class Server {
	readonly rows = new Map<string, Row>();
	readonly index = new Y.Doc();
	seq = 0;
	/** An index frame made by the server itself goes to the device. */
	onIndex: (b64: string) => void = () => {};

	constructor() {
		this.index.on("update", (u: Uint8Array, origin: unknown) => {
			if (origin === "client") return;
			const e = encoding.createEncoder();
			encoding.writeVarUint(e, 0);
			syncProtocol.writeUpdate(e, u);
			this.onIndex(toB64(encoding.toUint8Array(e)));
		});
	}
	text = (id: string) => this.rows.get(id)?.doc.getText(CONTENT_KEY).toString() ?? "";
	put(id: string, path: string, text: string): Row {
		const doc = new Y.Doc();
		if (text) seedContentInto(doc, doc.getText(CONTENT_KEY), text, false);
		const row = { path, doc, seq: ++this.seq };
		doc.on("update", () => {
			row.seq = ++this.seq;
		});
		this.rows.set(id, row);
		this.index.getMap(FILEMETA_MAP).set(path, { note_id: id });
		return row;
	}
	/** `crdt_create`. A live id at another path moves; its body is not replaced. */
	create(id: string, path: string, b64?: string) {
		const row = this.rows.get(id);
		if (!row) {
			const made = this.put(id, path, "");
			if (b64) roomReplies(made.doc, b64);
			return { docId: id, seeded: true, genesisOutcome: "stored" as const };
		}
		if (row.path !== path) {
			this.index.transact(() => {
				const claims = this.index.getMap(FILEMETA_MAP);
				claims.delete(row.path);
				claims.set(path, { note_id: id });
			});
			row.path = path;
			row.seq = ++this.seq;
		}
		const before = Y.encodeStateAsUpdate(row.doc);
		const copy = new Y.Doc();
		Y.applyUpdate(copy, before);
		if (b64) roomReplies(copy, b64);
		const same =
			b64 !== undefined &&
			Buffer.from(Y.encodeStateAsUpdate(copy)).equals(Buffer.from(before));
		return {
			docId: id,
			seeded: same,
			genesisOutcome: same ? ("stored" as const) : ("occupied" as const),
		};
	}
	hash = (id: string) => `s${fnv1a(this.text(id))}`;
	change = (id: string) => {
		const row = this.rows.get(id) as Row;
		return {
			kind: "upsert",
			id,
			path: row.path,
			title: row.path,
			content: this.text(id),
			content_hash: this.hash(id),
			version: row.seq,
			seq: row.seq,
			folder: "",
			tags: [],
		};
	};
}

/** What outlives an app restart. */
interface Kept {
	disk: Map<string, string>;
	marks: Map<string, unknown>;
	rows?: any;
	queue: any[];
	ops: CrdtOp[];
	ids: Record<string, string>;
	cursor?: unknown;
}

/** Wait until the server has the text and the name. They come in two messages. */
async function reaches(server: Server, id: string, text: string, path: string) {
	const there = () => server.text(id) === text && server.rows.get(id)?.path === path;
	await waitFor(there, `server has ${id} at ${path}`, 3_000);
}

function start(server: Server, kept: Kept, prefix: string, wait: () => number, up: boolean) {
	const { disk, marks } = kept;
	const life = { over: false, up };
	const alive = () => {
		if (life.over) throw new Error("the app is closed");
	};
	/** A request: it leaves, is answered, and either half may meet a lost line. */
	const ask = async <T>(run: () => T): Promise<T> => {
		alive();
		if (!life.up) throw new Error("not joined");
		await tick(wait());
		if (life.over || !life.up) throw new Error("connection lost");
		const got = run();
		await tick(wait());
		if (life.over) return new Promise<T>(() => {});
		return got;
	};
	const files = new Map<string, TFile>();
	const find = (p: string): TFile | null => {
		if (!disk.has(p)) return null;
		const f = files.get(p) ?? new TFile(p);
		files.set(p, f);
		return f;
	};
	let engine!: SyncEngine;
	const write = async (p: string, text: string) => {
		alive();
		disk.set(p, text);
		engine.handleModify(find(p) as TFile);
	};
	const move = async (from: string, to: string) => {
		const f = find(from) as TFile;
		if (disk.has(to)) throw new Error("Destination file already exists!");
		disk.set(to, disk.get(from) as string);
		disk.delete(from);
		files.delete(from);
		files.set(to, f);
		f.path = to;
		await engine.handleRename(f, from);
	};
	const read = async (f: TFile) => {
		alive();
		const text = disk.get(f.path);
		await tick(wait());
		if (text === undefined) throw new Error("no such file");
		return text;
	};
	const all = () => [...disk.keys()].map((p) => find(p) as TFile);
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: find,
			getFileByPath: find,
			getFolderByPath: () => ({}),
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
			getMarkdownFiles: all,
			getFiles: all,
			getName: () => "Test Vault",
			rename: async (f: TFile, to: string) => {
				alive();
				await move(f.path, to);
			},
			adapter: { exists: async (p: string) => disk.has(p) },
		},
		fileManager: {
			trashFile: async (f: TFile) => {
				alive();
				disk.delete(f.path);
			},
		},
		workspace: { getActiveViewOfType: () => null },
	} as any;
	const manifest = () => ({
		notes: [...server.rows].map(([id, r]) => ({
			id,
			path: r.path,
			content_hash: server.hash(id),
			seq: r.seq,
		})),
		attachments: [],
		total_notes: server.rows.size,
		total_attachments: 0,
		change_seq: server.seq,
	});
	engine = new SyncEngine(
		app,
		{ getManifest: () => ask(manifest) } as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 4 },
		mock().mockResolvedValue(undefined),
	);
	// Frames of one topic keep their order, both ways.
	let inbound = Promise.resolve();
	const deliver = (run: () => void) => {
		const ms = wait();
		inbound = inbound.then(async () => {
			await tick(ms);
			if (!life.over && life.up) run();
		});
	};
	const index = new IndexRoom({
		send: (b64) => {
			if (!life.up || life.over) return false;
			for (const back of roomReplies(server.index, b64)) deliver(() => index.receive(back));
			return true;
		},
		// As `makeIndexRoom` in main.ts: the renames made here are claimed again (#995).
		onSynced: () => void engine.onIndexRoomSynced(),
	});
	server.onIndex = (b64) => deliver(() => index.receive(b64));
	const map = new NoteIdMap(index.store);
	const wiring = createCrdtWiring({
		ackScope: () => "s",
		dbPrefix: prefix,
		noteIdMap: map,
		syncEngine: engine,
		canSendLive: (id: string) => engine.hasServerNote(id),
		isBound: () => false,
		resendStore: {
			load: (key: string) => marks.get(key),
			save: (key: string, value: unknown) => void marks.set(key, value),
		},
		sendCrdt: (id: string, b64: string, _gen: number, onStored: () => void) => {
			if (!life.up || life.over) return false;
			const row = server.rows.get(id);
			if (!row) return true;
			for (const back of roomReplies(row.doc, b64))
				deliver(() => wiring.onCrdtMessage(id, back, 0));
			if (onStored) deliver(onStored); // not on trees from before #818
			return true;
		},
	} as any);
	const reg = wiring.manager as ProviderRegistry;
	const create = (id: string, path: string, b64?: string) =>
		ask(() => server.create(id, path, b64));
	const ops = new CrdtOpQueue({
		send: makeCrdtOpSend({
			channel: () => (life.up ? ({ crdtCreate: create } as any) : null),
			buildGenesisFrame: (path, id) => engine.buildGenesisFrame(path, id),
			onCreated: (...args) => engine.applyCrdtCreateAck(...args),
			beginCreate: (path) => engine.beginCreate(path),
			endCreate: (path) => engine.endCreate(path),
			onTerminal: () => {},
		}),
		now: () => Date.now(),
	});
	engine.setCrdtManager(reg);
	engine.setNoteIdMap(map);
	engine.setLiveBoundCheck(() => false);
	engine.setCrdtLiveCheck(() => life.up);
	engine.setCrdtEnrollment(wiring.enrollment);
	engine.setCrdtHasPendingOp((id) => ops.hasPending(id, "create", null));
	engine.setCrdtPorts({
		create,
		enqueue: (op: any) =>
			void ops.enqueue({ kind: op.kind, docId: op.docId, payload: { path: op.path } }),
		catchupSince: (cursor: any) =>
			ask(() => ({
				changes: [...server.rows.keys()]
					.map(server.change)
					.filter((c) => c.seq > Number(cursor?.seq ?? cursor ?? 0))
					.sort((a, b) => a.seq - b.seq),
				has_more: false,
				next_seq: null,
			})),
		docState: (id: string) =>
			ask(() => {
				const row = server.rows.get(id);
				if (!row) throw new Error("not_found");
				return {
					b64: toB64(Y.encodeStateAsUpdate(row.doc)),
					head: server.hash(id),
					gen: 0,
				};
			}),
		docUpdate: (id: string, b64: string) =>
			ask(() => {
				const row = server.rows.get(id);
				if (!row) throw new Error("not_found");
				roomReplies(row.doc, b64);
				return { head: server.hash(id) };
			}),
	} as any);
	map.seed(kept.ids);
	if (kept.rows) engine.importSyncState(kept.rows);
	engine.loadQueue(kept.queue);
	ops.load(kept.ops);
	/** The crdt topic is joined: the order of main.ts. */
	const join = async () => {
		life.up = true;
		index.connect();
		engine.reopenRoomsOnRejoin([]);
		reg.setConnected(true);
		await engine.whenReady();
		await ops.onJoined();
		await engine.reconcileNoteIdMapFromManifest().catch(() => 0);
		await engine.catchupViaSeqReplay().catch(() => {});
		engine.retryHeldLocalEdits();
		void engine.flushQueue();
		await engine.runSelfHealSweep("join");
	};
	/** The start of main.ts: the ids from the manifest, then the startup check of
	 *  every note at once, waited for by nobody, then the push of changed files. */
	const startup = async () => {
		await engine.reconcileNoteIdMapFromManifest().catch(() => 0);
		if (life.over) return;
		for (const file of all()) {
			const id = map.getOrMint(file.path);
			const reread = () => read(file);
			void read(file)
				.then((diskContent) => {
					if (!engine.needsColdReconcile(file.path, diskContent)) return;
					if ((engine as any).awaitsUpload?.(file.path)) return;
					if ((engine as any).isLoadUndecided?.(id))
						return (engine as any).settleUndecided(id);
					// Before #818 the registry took the edit in directly.
					const fold = (engine as any).foldColdEdit?.bind(engine);
					return reconcileColdStart(
						{ path: file.path, noteId: id, diskContent, reread },
						{
							getText: (i) => reg.getText(i),
							projectedText: (i) => reg.projectedText(i),
							applyLocalEdit: (i, text, _h, again) =>
								fold
									? fold(file, i, text)
									: reg.applyLocalEdit(i, text, undefined, again),
						},
						() => {},
					);
				})
				.catch(() => {});
		}
		if (life.up) await engine.catchupViaSeqReplay().catch(() => {});
		await engine.pushModifiedFiles().catch(() => {});
	};
	return {
		/** The shared path list comes in before anything else ran. */
		listFirst: () => {
			life.up = true;
			index.connect();
		},
		engine,
		reg,
		map,
		disk,
		write,
		move,
		join,
		startup,
		ready: () => engine.setReady(),
		offline: () => {
			life.up = false;
			ops.onLeft();
			index.setConnected(false);
			reg.setConnected(false);
		},
		stop: async (): Promise<Kept> => {
			await (reg as any).flushAcked?.();
			const next: Kept = {
				disk,
				marks,
				rows: structuredClone(engine.exportSyncState()),
				queue: structuredClone((engine as any).queue.persistable()),
				ops: structuredClone(ops.all()),
				ids: map.toJSON(),
			};
			life.over = true;
			server.onIndex = () => {};
			// Or its timers open rooms in whichever test file runs next.
			engine.destroy();
			await reg.destroyAll();
			return next;
		},
	};
}

const NOTES = 6;

/** `peer`: another device edits the same notes. `peer renames`: it moves some of
 *  them. `no head`: some rows came from a live broadcast without text (#846). */
type Mode = "alone" | "peer" | "peer renames" | "no head";

async function run(seed: number, mode: Mode) {
	const peer = mode === "peer";
	const rnd = mulberry32(seed);
	const upTo = (n: number) => Math.floor(rnd() * n);
	const slow = [0, 3, 12][upTo(3)] as number;
	// Its own numbers: the delays are drawn in the order the timers fall, and out of
	// `rnd` they changed what the next run of the same seed did (#995).
	const delay = mulberry32(~seed);
	const wait = () => Math.floor(delay() * (slow + 1));
	const server = new Server();
	const prefix = `offline-renames-${seed}-${Math.floor(performance.now())}`;
	const disk = new Map<string, string>();
	const ids: Record<string, string> = {};
	const rows: Record<string, any> = {};
	const base = (n: number) => `base${n} first\nbase${n} second\nbase${n} third\n`;
	for (let n = 0; n < NOTES; n++) {
		const path = `note${n}.md`;
		ids[path] = `id-${seed}-${n}`;
		server.put(ids[path], path, base(n));
		disk.set(path, base(n));
		rows[path] = {
			hash: fnv1a(base(n)),
			crdtHead: server.hash(ids[path]),
			serverHash: server.hash(ids[path]),
			version: n + 1,
			seq: n + 1,
		};
	}
	let d = start(
		server,
		{ disk, marks: new Map(), rows, queue: [], ops: [], ids },
		prefix,
		wait,
		true,
	);
	d.ready();
	await d.join();
	const log: string[] = [];
	const names = Object.keys(ids);
	const made = new Map<string, string[]>(); // id -> the edits made to it
	const edit = async (n: number, tag: string) => {
		const path = names[n] as string;
		const id = `id-${seed}-${n}`;
		const mark = `<${tag}${n}>`;
		made.set(id, [...(made.get(id) ?? []), mark]);
		log.push(`${tag} ${path}`);
		const lines = (disk.get(path) as string).split("\n");
		const at = upTo(3);
		lines[at] = `${lines[at]} ${mark}`;
		await d.write(path, lines.join("\n"));
	};
	// Some notes have a doc here already, some only came in through the feed.
	for (let n = 0; n < NOTES; n++)
		if (rnd() < 0.5) {
			await d.reg.applyRemoteUpdate(
				`id-${seed}-${n}`,
				Y.encodeStateAsUpdate(server.rows.get(`id-${seed}-${n}`)?.doc as Y.Doc),
			);
			log.push(`doc ${n}`);
			if (rnd() < 0.5) await edit(n, "online");
		}
	await tick(60);

	d.offline();
	const rename = async (n: number) => {
		const from = names[n] as string;
		const to = `${rnd() < 0.5 ? "moved/" : ""}new${n}-${log.length}.md`;
		names[n] = to;
		log.push(`rename ${from} ${to}`);
		await d.move(from, to);
	};
	const steps: (() => Promise<void>)[] = [];
	const theirs = new Map<number, string>();
	for (let n = 0; n < NOTES; n++) {
		const kind = upTo(4);
		if (mode === "peer renames" && n % 2) {
			steps.push(() => edit(n, "off"));
			steps.push(async () => {
				theirs.set(n, `their${n}.md`);
				log.push(`peer renames ${n}`);
				server.create(`id-${seed}-${n}`, `their${n}.md`);
			});
			continue;
		}
		if (mode === "no head") {
			if (kind < 2) steps.push(() => edit(n, "off"));
			if (kind === 0) steps.push(() => rename(n));
			continue;
		}
		if (kind !== 1) steps.push(() => rename(n));
		steps.push(() => edit(n, "off"));
		if (kind === 1) steps.push(() => rename(n));
		if (kind === 2) steps.push(() => edit(n, "again"));
	}
	// Another device edits some of the same notes while this one is away.
	for (let n = 0; peer && n < NOTES; n++) {
		if (rnd() < 0.4) continue;
		const id = `id-${seed}-${n}`;
		const mark = `<peer${n}>`;
		steps.splice(upTo(steps.length), 0, async () => {
			made.set(id, [...(made.get(id) ?? []), mark]);
			log.push(`peer ${n}`);
			const text = server.rows.get(id)?.doc.getText(CONTENT_KEY) as Y.Text;
			const line = `base${n} ${["first", "second", "third"][upTo(3)]}`;
			text.insert(text.toString().indexOf(line), `${mark} `);
		});
	}
	const together = rnd() < 0.5;
	for (const s of steps) {
		const done = s();
		if (!together) await done;
		if (rnd() < 0.5) await tick(upTo(8));
	}
	await tick(upTo(3) * 10);

	for (let n = 0, restarts = 1 + upTo(2); n < restarts; n++) {
		const kept = await d.stop();
		// Another program changes a file while Obsidian is closed.
		if (rnd() < 0.3) {
			const at = upTo(NOTES);
			const path = names[at] as string;
			if (!disk.has(path)) continue; // moved by the other device
			const mark = `<closed${n}${at}>`;
			made.get(`id-${seed}-${at}`)?.push(mark);
			disk.set(path, `${disk.get(path)}${mark}\n`);
			log.push(`closed ${path}`);
		}
		if (mode === "no head" && n === 0)
			for (const path of names.slice(0, 4))
				if (kept.rows[path]) kept.rows[path].crdtHead = undefined;
		d = start(server, kept, prefix, wait, false);
		log.push("restart");
		if (mode === "peer renames" && rnd() < 0.7) {
			log.push("list first");
			d.listFirst();
			await tick(30);
			d.offline();
		}
		const last = n === restarts - 1;
		const order = last ? upTo(4) : 0;
		log.push(`order ${order}`);
		// The join lands long after the startup check, during it, or before it.
		if (order === 3) {
			const joined = d.join();
			await tick(upTo(6));
			d.ready();
			void d.startup();
			await joined;
		} else {
			d.ready();
			void d.startup();
			if (order === 0) await tick(40);
			if (order === 2) await tick(upTo(6));
			if (last) await d.join();
		}
	}
	await tick(80);
	// A second connection, for what only waits to be sent.
	d.offline();
	await tick(5);
	await d.join();
	await tick(80);
	const check = () => {
		const bad: string[] = [];
		const files = [...disk.values()].join("\n");
		for (let n = 0; n < NOTES; n++) {
			const id = `id-${seed}-${n}`;
			const text = server.text(id);
			for (const mark of made.get(id) ?? []) {
				if (!files.includes(mark) && !text.includes(mark))
					bad.push(`LOST ${mark} of ${id}`);
				else if (
					!text.includes(mark) &&
					![...server.rows.keys()].some((r) => server.text(r).includes(mark))
				)
					bad.push(`UNSENT ${mark} of ${id}`);
				if (text.split(mark).length > 2) bad.push(`TWICE ${mark} of ${id}`);
			}
			if (text.split(`base${n} first`).length !== 2)
				bad.push(`BASE x${text.split(`base${n} first`).length - 1} ${id}`);
			const at = theirs.get(n) ?? (names[n] as string);
			if (!disk.has(at)) bad.push(`NOT AT ${at}: ${id}, server ${server.rows.get(id)?.path}`);
			else if (disk.get(at) !== text) bad.push(`DIFFERS ${id}`);
		}
		// Two devices may have changed the same line. One device alone needs no copy,
		// with one exception, on main too: the app quit after the doc took an edit and
		// before that was recorded, and another program then changed the same place.
		const mayCopy = peer || log.some((l) => l.startsWith("closed"));
		for (const [path, text] of disk)
			if (!mayCopy && path.includes("(conflict")) bad.push(`COPY ${path}: ${text}`);
		return bad;
	};
	// A busy machine sends later, never not at all. Then it has to stay right.
	for (let ms = 0; ms < 5_000 && check().length > 0; ms += 50) await tick(50);
	await tick(20);
	const bad = check();
	await d.stop();
	return { bad, log };
}

describe("notes renamed and edited offline, then a restart", () => {
	const runs = Number(process.env.RUNS ?? 15);
	const first = Number(process.env.SEED ?? 1);
	for (const mode of ["alone", "peer", "peer renames", "no head"] as const)
		test(`${runs} random runs from seed ${first}, ${mode}`, async () => {
			const failed: string[] = [];
			for (let seed = first; seed < first + runs; seed++) {
				const r = await run(seed, mode);
				if (r.bad.length)
					failed.push(`seed ${seed}: ${r.bad.join("; ")}\n${r.log.join(", ")}`);
			}
			expect(failed).toEqual([]);
		}, 500_000);
});

test("an edit of a note without a head is sent at once", async () => {
	const T = "one\ntwo\nthree\n";
	const server = new Server();
	const disk = new Map([["a.md", T]]);
	server.put("id-a", "a.md", T);
	const rows = {
		"a.md": { hash: fnv1a(T), version: 1, seq: 1, serverHash: server.hash("id-a") },
	};
	const kept = { disk, marks: new Map(), rows, queue: [], ops: [], ids: { "a.md": "id-a" } };
	const d = start(server, kept, `headless-${Math.random()}`, () => 1, true);
	d.ready();
	await d.join();
	await d.reg.applyRemoteUpdate(
		"id-a",
		Y.encodeStateAsUpdate(server.rows.get("id-a")?.doc as Y.Doc),
	);
	await tick(40);
	const engine = d.engine as any;
	engine.syncState.set("a.md", { ...engine.syncState.get("a.md"), crdtHead: undefined });
	disk.set("a.md", `${T}MINE\n`);
	const file = engine.app.vault.getFileByPath("a.md");
	await engine.foldColdEdit(file, "id-a", `${T}MINE\n`);
	d.engine.handleModify(file);
	await tick(400);
	expect(server.text("id-a")).toBe(`${T}MINE\n`);
	await d.stop();
});

// #959. The doc and its merge base are saved at once, the sync rows and the list of
// unsent notes a bit later. An app that closes in between comes back with a base newer
// than its row, as a vault folder restored from a backup does.
for (const [where, first, second] of [
	["other lines", "one A\ntwo\nthree\n", "one A\ntwo\nthree B\n"],
	["the same line", "one A\ntwo\nthree\n", "one A B\ntwo\nthree\n"],
] as const)
	test(`renamed offline, closed before the first edit's row is saved, then edited again, ${where}: no copy`, async () => {
		const T = "one\ntwo\nthree\n";
		const server = new Server();
		const disk = new Map([["a.md", T]]);
		server.put("id-a", "a.md", T);
		const head = server.hash("id-a");
		const rows = {
			"a.md": { hash: fnv1a(T), version: 1, seq: 1, crdtHead: head, serverHash: head },
		};
		const kept = { disk, marks: new Map(), rows, queue: [], ops: [], ids: { "a.md": "id-a" } };
		const prefix = `closed-early-${Math.random()}`;
		const a = start(server, kept, prefix, () => 1, true);
		a.ready();
		await a.join();
		await a.reg.applyRemoteUpdate(
			"id-a",
			Y.encodeStateAsUpdate(server.rows.get("id-a")?.doc as Y.Doc),
		);
		await tick(40);
		a.offline();
		await a.move("a.md", "b.md");
		await (a.reg as any).flushAcked();
		const saved = {
			rows: structuredClone(a.engine.exportSyncState()),
			marks: structuredClone(kept.marks),
		};
		disk.set("b.md", first);
		const file = (a.engine as any).app.vault.getFileByPath("b.md");
		expect(await a.engine.foldColdEdit(file, "id-a", first)).toBe(first);
		disk.set("b.md", second);
		const next = { ...(await a.stop()), ...saved };
		expect(saved.rows["b.md"]?.hash).toBe(fnv1a(T));

		const b = start(server, next, prefix, () => 1, false);
		b.ready();
		await b.startup();
		await tick(60);
		await b.join();
		await reaches(server, "id-a", second, "b.md");
		await tick(100);
		expect([...disk]).toEqual([["b.md", second]]);
		expect(server.text("id-a")).toBe(second);
		expect(server.rows.get("id-a")?.path).toBe("b.md");
		await b.stop();
	});

// #995. The app closed before the rename was queued, so only the saved row knows it.
// The catch-up row and then the shared path list still name the old path.
test("renamed and edited offline, then the old path list comes after the catch-up: the new name stays", async () => {
	const T = "one\ntwo\nthree\n";
	const mine = `${T}MINE\n`;
	const server = new Server();
	server.put("id-a", "a.md", T);
	const head = server.hash("id-a");
	const rows = {
		"b.md": {
			hash: fnv1a(T),
			version: 1,
			seq: 1,
			crdtHead: head,
			serverHash: head,
			relocating: true,
			movedFrom: { id: "id-a", paths: ["a.md"] },
		},
	};
	const disk = new Map([["b.md", mine]]);
	const kept = { disk, marks: new Map(), rows, queue: [], ops: [], ids: { "b.md": "id-a" } };
	const d = start(server, kept, `list-last-${Math.random()}`, () => 1, true);
	d.ready();
	await d.engine.catchupViaSeqReplay();
	d.listFirst();
	await tick(30);
	// The server's text comes in and is written where the note is now.
	await d.engine.loadServerState("id-a");
	await tick(30);
	void d.startup();
	await d.join();
	await reaches(server, "id-a", mine, "b.md");
	await tick(100);
	expect([...disk]).toEqual([["b.md", mine]]);
	expect(server.text("id-a")).toBe(mine);
	expect(server.rows.get("id-a")?.path).toBe("b.md");
	await d.stop();
});
