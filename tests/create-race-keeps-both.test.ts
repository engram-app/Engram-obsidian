/**
 * #804 (backend e2e test_84): the API and this device create one path at once.
 * The server answers `occupied` under its own id while the API's text is still
 * being written to this device's file.
 *
 * Before: the write was not waited for, so it could land after the device's
 * text entered the doc (server and doc hold one text, the file and its baseline
 * the other, and no sync looks again), or before it, and then the device's own
 * text was gone from disk, doc and server with no copy.
 */
import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { isUpdateFrame, toB64 } from "../src/crdt/wire";
import { type CrdtOp, CrdtOpQueue } from "../src/crdt-op-queue";
import { fmDevice, fmVault } from "./helpers/first-sync-fm";

const API = "# Raced\n\napi-content\n";
const MINE = "# Raced\n\nplugin-content\n";
const LONG_AGO = 1_000;
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const signal = () => {
	let fire!: () => void;
	const done = new Promise<void>((r) => {
		fire = r;
	});
	return { fire, done };
};
const inSession = () => Date.now() + 60_000;
const stateOf = (text: string) => {
	const doc = new Y.Doc();
	doc.getText("content").insert(0, text);
	return Y.encodeStateAsUpdate(doc);
};

/** The race on one path; the server's write lands only once released. */
async function race(ctime: number, server = API, mine = MINE) {
	const PATH = "Race/Raced.md";
	const d = fmVault({ [PATH]: mine }, ctime);
	const SERVER_ID = `${d.ids.get(PATH)}-server`;
	const state = stateOf(server);
	const started = signal();
	const land = signal();
	const writes: string[] = [];
	d.engine.app.vault.modify = async (f: { path: string }, text: string) => {
		writes.push(text);
		started.fire();
		await land.done;
		d.disk.set(f.path, text);
	};
	d.engine.noteIdMap.delete(PATH);
	d.engine.setCrdtPorts({
		create: async () => {
			d.engine.noteIdMap.set(PATH, SERVER_ID);
			void d.engine.applyPushedNoteUpdate(SERVER_ID, state, "h", 0);
			await Promise.race([started.done, settle()]);
			return { docId: SERVER_ID, seeded: false, genesisOutcome: "occupied" };
		},
		docState: async () => ({ b64: toB64(state), head: "h", gen: 0 }),
	});
	const push = d.engine.pushFile(d.files.get(PATH), true);
	await Promise.race([started.done, settle(200)]);
	await settle();
	land.fire();
	await push;
	await settle();
	return { ...d, PATH, SERVER_ID, writes, docText: () => d.reg.projectedText(SERVER_ID) };
}

describe("create race", () => {
	test("disk, doc and baseline agree, and this device's text is kept once", async () => {
		const r = await race(inSession());
		expect(r.disk.get(r.PATH)).toBe(await r.docText());
		expect(r.diskSynced(r.PATH).synced).toBe(true);
		expect(r.copies).toEqual([MINE]);
	});

	test("a repeated sync makes no second copy, no write and no send", async () => {
		const r = await race(inSession());
		const before = { writes: r.writes.length, sent: r.sent.filter(isUpdateFrame).length };
		for (let i = 0; i < 3; i++) {
			await r.engine.pushFile(r.files.get(r.PATH), true);
			await r.reg.applyRemoteUpdate(r.SERVER_ID, stateOf(""), 0);
			await settle();
		}
		expect(r.copies).toEqual([MINE]);
		expect(r.writes.length).toBe(before.writes);
		expect(r.sent.filter(isUpdateFrame).length).toBe(before.sent);
	});

	test("the pull feed brings the server's note first: one copy", async () => {
		const PATH = "Race/Pulled.md";
		const d = fmVault({ [PATH]: MINE }, inSession());
		d.engine.noteIdMap.delete(PATH);
		await d.engine.applyChange({
			path: PATH,
			title: "Pulled",
			content: API,
			folder: "Race",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
			version: 1,
			seq: 5,
			content_hash: "h",
		});
		expect(d.disk.get(PATH)).toBe(API);
		expect(d.copies).toEqual([MINE]);
	});

	test("two writers at once share one copy", async () => {
		const PATH = "Race/Twice.md";
		const d = fmVault({ [PATH]: MINE }, inSession());
		await Promise.all([1, 2].map(() => d.engine.flushFromCrdt(PATH, API, "server-id")));
		expect(d.disk.get(PATH)).toBe(API);
		expect(d.copies).toEqual([MINE]);
	});

	test.each([
		["CRLF", API, API.replace(/\n/g, "\r\n")],
		["trailing newline", API, API.trimEnd()],
		[
			"properties formatting",
			`---\ntags: [a, b]\n---\n${API}`,
			`---\ntags:\n  - a\n  - b\n---\n${API}`,
		],
	])("no copy when only formatting differs: %s", async (_name, server, mine) => {
		const r = await race(inSession(), server, mine);
		expect(r.copies).toEqual([]);
	});
});

describe("a note created offline, then a restart", () => {
	const PATH = "Phone/Note.md";
	/** Offline session: the push is queued, and the queue is saved as JSON. */
	async function offlineSession(ctime: number): Promise<CrdtOp[]> {
		const d = fmVault({ [PATH]: MINE }, ctime);
		let saved = "[]";
		const queue = new CrdtOpQueue({
			send: async () => {
				throw new Error("offline");
			},
			now: () => Date.now(),
			persistDelayMs: 1,
		});
		queue.setPersist((ops) => {
			saved = JSON.stringify(ops);
		});
		d.engine.setCrdtPorts({
			enqueue: (op: any) =>
				queue.enqueue({
					id: "op",
					kind: op.kind,
					docId: op.docId,
					payload: { path: op.path, newHere: op.newHere },
					enqueuedAt: Date.now(),
					attempts: 0,
				}),
		});
		await d.engine.pushFile(d.files.get(PATH), true);
		await settle();
		queue.dispose();
		return JSON.parse(saved);
	}
	/** Next session, with files older than it: the server's note arrives twice. */
	async function restart(ops: CrdtOp[], server: string) {
		const d = fmVault({ [PATH]: MINE }, LONG_AGO);
		// As main.ts does at startup.
		const queue = new CrdtOpQueue({
			send: async () => ({ ok: true }) as any,
			now: () => Date.now(),
		});
		queue.load(ops);
		d.engine.restoreNewFiles?.(queue.all());
		const id = d.ids.get(PATH) as string;
		for (let i = 0; i < 2; i++) await d.reg.applyRemoteUpdate(id, stateOf(server), 0);
		return d;
	}
	test("the server has other text there: exactly one copy", async () => {
		const ops = await offlineSession(inSession());
		expect(ops.map((o) => (o.payload as any).path)).toEqual([PATH]);
		const d = await restart(ops, API);
		expect(d.copies).toEqual([MINE]);
	});
	test("the server has the same text: no copy", async () => {
		expect((await restart(await offlineSession(inSession()), MINE)).copies).toEqual([]);
	});
	test("an old file queued by an interrupted first sync: no copy", async () => {
		const ops = await offlineSession(LONG_AGO);
		expect(ops.length).toBe(1);
		expect((await restart(ops, API)).copies).toEqual([]);
	});
});

describe("first sync of an existing vault, no baselines", () => {
	const N = 1000;
	async function firstSync(
		mine: (i: number) => string,
		server: (i: number) => string,
		ctime: number,
	) {
		const notes: Record<string, string> = {};
		for (let i = 0; i < N; i++) notes[`Old/n${i}.md`] = mine(i);
		const d = fmVault(notes, ctime);
		const load = async () => {
			for (let i = 0; i < N; i++) {
				const p = `Old/n${i}.md`;
				await d.reg.applyRemoteUpdate(d.ids.get(p) as string, stateOf(server(i)), 0);
			}
		};
		await load();
		return d;
	}
	// `inSession` is the worst case: only the text comparison protects then.
	test("1,000 identical files make no copy", async () => {
		const same = (i: number) => `# n${i}\n\nbody\n`;
		expect((await firstSync(same, same, inSession())).copies).toEqual([]);
	}, 60_000);
	test("1,000 files that differ only in formatting make no copy", async () => {
		const d = await firstSync(
			(i) => `---\r\ntags: [a, b]\r\n---\r\n# n${i}\r\n\r\nbody`,
			(i) => `# n${i}\n\nbody\n`.replace(/^/, "---\ntags:\n  - a\n  - b\n---\n"),
			inSession(),
		);
		expect(d.copies).toEqual([]);
	}, 60_000);
	test("1,000 older files with other text take the server's, as before, no copy", async () => {
		const d = await firstSync(
			(i) => `# old ${i}\n`,
			(i) => `# new ${i}\n`,
			LONG_AGO,
		);
		expect(d.copies).toEqual([]);
		expect(d.disk.get("Old/n7.md")).toBe("# new 7\n");
	}, 60_000);
});

describe("remote writes to one note", () => {
	/** A note already in sync, and a server doc to edit it from. */
	async function synced() {
		const d = fmDevice("Ordered", "base\n");
		const server = new Y.Doc();
		server.getText("content").insert(0, "base\n");
		await d.reg.applyRemoteUpdate(d.ID, Y.encodeStateAsUpdate(server), 0);
		const append = (text: string) => {
			const before = Y.encodeStateVector(server);
			server.getText("content").insert(server.getText("content").length, text);
			return Y.encodeStateAsUpdate(server, before);
		};
		return { ...d, append };
	}

	test("two quick updates: the last text in the doc is the last on disk", async () => {
		const d = await synced();
		const slow = signal();
		let first = true;
		d.engine.app.vault.modify = async (f: { path: string }, text: string) => {
			if (first) {
				first = false;
				await slow.done;
			}
			d.disk.set(f.path, text);
		};
		const one = d.reg.applyRemoteUpdate(d.ID, d.append("one\n"), 0);
		await settle();
		const two = d.reg.applyRemoteUpdate(d.ID, d.append("two\n"), 0);
		await settle();
		slow.fire();
		await Promise.all([one, two]);
		expect(d.disk.get(d.PATH)).toBe("base\none\ntwo\n");
		expect(d.diskSynced().synced).toBe(true);
	});

	test("a failed write rejects once and blocks neither the next edit nor the next update", async () => {
		const d = await synced();
		const write = d.engine.app.vault.modify;
		d.engine.app.vault.modify = async () => {
			throw new Error("disk full");
		};
		await expect(d.reg.applyRemoteUpdate(d.ID, d.append("one\n"), 0)).rejects.toThrow();
		await settle(5);
		expect((d.reg as any).entries.get(d.ID).pendingFlush).toBeNull();
		d.engine.app.vault.modify = write;
		await d.reg.applyRemoteUpdate(d.ID, d.append("two\n"), 0);
		expect(d.disk.get(d.PATH)).toBe("base\none\ntwo\n");
		const mine = "base\none\ntwo\nmine\n";
		d.disk.set(d.PATH, mine);
		await d.reg.applyLocalEdit(d.ID, mine, undefined, async () => mine);
		expect(await d.reg.projectedText(d.ID)).toBe("base\none\ntwo\nmine\n");
	});

	test("a write that never finishes lets later ones go on, and cannot bring old text back", async () => {
		const d = await synced();
		(d.reg as any).opts.flushLimitMs = 60;
		const hung = signal();
		let first = true;
		d.engine.app.vault.modify = async (f: { path: string }, text: string) => {
			if (first) {
				first = false;
				await hung.done;
			}
			d.disk.set(f.path, text);
		};
		const one = d.reg.applyRemoteUpdate(d.ID, d.append("one\n"), 0).catch((e) => e);
		await settle(5);
		await d.reg.applyRemoteUpdate(d.ID, d.append("two\n"), 0);
		expect(await one).toBeInstanceOf(Error);
		expect(d.disk.get(d.PATH)).toBe("base\none\ntwo\n");
		hung.fire(); // the old write lands now, with the older text
		await settle(100);
		expect(d.disk.get(d.PATH)).toBe("base\none\ntwo\n");
		expect(d.diskSynced().synced).toBe(true);
	});

	test("a stuck write on one note never holds up another note", async () => {
		const d = fmVault({ "Old/a.md": "a\n", "Old/b.md": "b\n" }, 1000);
		const [idA, idB] = [...d.ids.values()] as [string, string];
		const hung = signal();
		d.engine.app.vault.modify = async (f: { path: string }, text: string) => {
			if (f.path === "Old/a.md") await hung.done;
			d.disk.set(f.path, text);
		};
		const stuck = d.reg.applyRemoteUpdate(idA, stateOf("new a\n"), 0);
		await settle(5);
		await d.reg.applyRemoteUpdate(idB, stateOf("new b\n"), 0);
		expect(d.disk.get("Old/b.md")).toBe("new b\n");
		expect(d.disk.get("Old/a.md")).toBe("a\n");
		hung.fire();
		await stuck;
		expect(d.disk.get("Old/a.md")).toBe("new a\n");
	});

	test("no save loop: a burst writes at most once per update, sends nothing, then stops", async () => {
		const d = await synced();
		let writes = 0;
		d.engine.app.vault.modify = async (f: { path: string }, text: string) => {
			writes += 1;
			d.disk.set(f.path, text);
			void d.engine.handleModify(d.file);
		};
		const sent = d.sent.filter(isUpdateFrame).length;
		await Promise.all(
			Array.from({ length: 20 }, (_, i) =>
				d.reg.applyRemoteUpdate(d.ID, d.append(`${i}\n`), 0),
			),
		);
		await settle(200);
		const after = writes;
		expect(after).toBeLessThanOrEqual(20);
		await settle(600);
		expect(writes).toBe(after);
		expect(d.sent.filter(isUpdateFrame).length).toBe(sent);
	});
});
