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

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { TFile } from "obsidian";
import * as Y from "yjs";
import { fnv1a } from "../src/content-hash";
import { sameCanvas, seedCanvasInto } from "../src/crdt/canvas-codec";
import { seedContentInto } from "../src/crdt/note-seed";
import { isUpdateFrame, toB64 } from "../src/crdt/wire";
import { MAX_CRDT_NOTE_BYTES } from "../src/sync";
import { FM_SHAPES, fmDevice, fmVault } from "./helpers/first-sync-fm";
import { openEditors } from "./helpers/open-editor";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(30_000); // a slow CI runner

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
	/** Offline session: the push is queued, and the sync rows are saved with it. */
	async function offlineSession(ctime: number, renamedTo?: string): Promise<string> {
		const d = fmVault({ [PATH]: MINE }, ctime);
		const queued: string[] = [];
		d.engine.setCrdtPorts({ enqueue: (op: any) => queued.push(`${op.kind} ${op.path}`) });
		await d.engine.pushFile(d.files.get(PATH), true);
		await settle();
		expect(queued).toEqual([`create ${PATH}`]);
		if (renamedTo) d.engine.renamePath(PATH, renamedTo);
		return JSON.stringify(d.engine.exportSyncState());
	}
	/** Next session, with files older than it: the server's note arrives twice. */
	async function restart(saved: string, server: string, path = PATH) {
		const d = fmVault({ [path]: MINE }, LONG_AGO);
		d.engine.importSyncState(JSON.parse(saved));
		const id = d.ids.get(path) as string;
		for (let i = 0; i < 2; i++) await d.reg.applyRemoteUpdate(id, stateOf(server), 0);
		return d;
	}
	test("the server has other text there: exactly one copy", async () => {
		const d = await restart(await offlineSession(inSession()), API);
		expect(d.copies).toEqual([MINE]);
	});
	test("renamed before the restart: still exactly one copy", async () => {
		const NEW = "Phone/Renamed.md";
		const d = await restart(await offlineSession(inSession(), NEW), API, NEW);
		expect(d.copies).toEqual([MINE]);
	});
	test("the server has the same text: no copy", async () => {
		expect((await restart(await offlineSession(inSession()), MINE)).copies).toEqual([]);
	});
	test("an old file queued by an interrupted first sync: no copy", async () => {
		expect((await restart(await offlineSession(LONG_AGO), API)).copies).toEqual([]);
	});
});

describe("another device's note takes the path just before our upload (review of #802)", () => {
	const PATH = "Race/Taken.md";
	let n = 0;
	/** A real create, answered with the other device's note. `reads`: does the
	 *  read of that note work? */
	async function upload(reads: boolean, row?: object) {
		const SERVER_ID = `taken-by-another-device-${++n}`; // the saved docs outlive a test
		const d = fmVault({ [PATH]: MINE }, LONG_AGO);
		if (row) d.engine.importSyncState({ [PATH]: row });
		const b64 = toB64(stateOf(API));
		d.engine.setCrdtPorts({
			live: () => true,
			create: async () => ({ docId: SERVER_ID, seeded: false, genesisOutcome: "occupied" }),
			docState: async () => {
				if (!reads) throw new Error("rate_limited");
				return { b64, gen: 0, head: "h1" };
			},
		});
		await d.engine.pushFile(d.files.get(PATH), true);
		if (!reads) await d.reg.applyRemoteUpdate(SERVER_ID, stateOf(API), 0); // arrives later
		await settle();
		return { ...d, SERVER_ID };
	}
	const never = { hash: 0, unbanked: "never_sent" };
	test.each([
		["a plain older note, the read works", true, undefined],
		["a plain older note, the read fails", false, undefined],
		["a note waiting for its upload, the read works", true, never],
		["a note waiting for its upload, the read fails", false, never],
	])("%s: one copy", async (_name, reads, row) => {
		const d = await upload(reads, row);
		expect(d.disk.get(PATH)).toBe(API);
		expect(await d.reg.projectedText(d.SERVER_ID)).toBe(API);
		expect(d.copies).toEqual([MINE]);
		await d.reg.destroyAll();
	});
});

describe("a new note typed in the editor and closed before its upload", () => {
	const PATH = "Race/Typed.md";
	let n = 0;
	/** `at`: when the editor closes, relative to the other device's note landing. */
	test.each(["before the create", "while the create is answered"])(
		"closed %s: one copy",
		async (at) => {
			const SERVER_ID = `typed-then-closed-${++n}`;
			const d = fmVault({ [PATH]: "" }, inSession());
			d.map.delete(PATH); // the editor mints the id
			const { open, end } = openEditors(d);
			const pane = open(PATH);
			await settle();
			pane.type(0, MINE);
			pane.save();
			await settle();
			const early = at === "before the create";
			if (early) {
				pane.close();
				await settle();
			}
			const b64 = toB64(stateOf(API));
			d.engine.setCrdtPorts({
				live: () => true,
				create: async () => ({
					docId: SERVER_ID,
					seeded: false,
					genesisOutcome: "occupied",
				}),
				docState: async () => {
					if (!early) pane.close(); // its last flush meets the server's text
					return { b64, gen: 0, head: "h1" };
				},
			});
			await d.engine.pushFile(d.files.get(PATH), true);
			await settle();
			expect(d.copies).toEqual([MINE]);
			expect(d.disk.get(PATH)).toBe(API);
			expect(await d.reg.projectedText(SERVER_ID)).toBe(API);
			end();
			await d.reg.destroyAll();
		},
	);
});

describe("the pull and the create's answer both write the first load", () => {
	const P = "Race/Twice.md";
	const LINE = "typed right after\n";
	/** On a slow disk: the second write starts `gap` ms after the first, and the
	 *  user types `ms` after the first one is recorded. */
	async function round(gap: number, ms: number) {
		const d = fmVault({ [P]: MINE }, inSession());
		const id = d.ids.get(P) as string;
		const { modify, process } = d.app.vault;
		d.app.vault.cachedRead = async (f: { path: string }) => {
			const text = d.disk.get(f.path) ?? "";
			await settle(10);
			return text;
		};
		d.app.vault.modify = (f: unknown, t: string) => settle(10).then(() => modify(f, t));
		if (process)
			d.app.vault.process = (f: unknown, fn: unknown) =>
				settle(10).then(() => process(f, fn));
		const record = d.engine.recordCrdtBaseline.bind(d.engine);
		let typed = false;
		d.engine.recordCrdtBaseline = (...args: any[]) => {
			record(...args);
			if (typed) return;
			typed = true;
			setTimeout(() => d.disk.set(P, `${d.disk.get(P)}${LINE}`), ms);
		};
		const one = d.engine.flushFromCrdt(P, API, ""); // the pull knows no id yet
		await settle(gap);
		await Promise.all([one, d.engine.applyPushedNoteUpdate(id, stateOf(API), "h1", 0)]);
		await settle(120);
		return { gap, ms, typed, stays: d.disk.get(P)?.includes(LINE), copies: d.copies };
	}
	test("a line typed right after the first write stays, one copy", async () => {
		const gaps = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50];
		const out = await Promise.all(
			gaps.flatMap((gap) => [0, 4, 8, 12, 16, 20].map((ms) => round(gap, ms))),
		);
		expect(out.filter((r) => !r.typed || !r.stays || r.copies.join() !== MINE)).toEqual([]);
	});
});

describe("the app closes before the copy is written", () => {
	const P = "Race/Cut.md";
	/** The next session, over the saved rows and docs. */
	async function nextStart() {
		const d = fmVault({ [P]: MINE }, inSession());
		const id = d.ids.get(P) as string;
		d.engine.writeDriftConflictCopy = () => new Promise(() => {}); // cut off here
		void d.engine.applyPushedNoteUpdate(id, stateOf(API), "h", 0);
		for (let i = 0; i < 100 && !d.engine.heldCopies.has(P); i++) await settle(20); // being copied
		const saved = JSON.stringify(d.engine.exportSyncState());
		const next = fmVault({ [P]: MINE }, LONG_AGO, d.ids);
		next.engine.importSyncState(JSON.parse(saved));
		return { ...next, id };
	}
	test.each([[""], ["typed "]])(
		"opened first, with %j typed: one copy with it",
		async (typed) => {
			const d = await nextStart();
			const { open, end } = openEditors(d);
			const pane = open(P);
			if (typed) pane.type(0, typed);
			await settle();
			pane.save();
			await settle();
			await d.engine.settleUndecided(d.id); // cold start gets to it late
			await settle();
			expect(d.copies).toEqual([typed + MINE]);
			expect([pane.text(), d.disk.get(P)]).toEqual([API, API]);
			expect(await d.reg.projectedText(d.id)).toBe(API);
			expect(d.engine.isLoadUndecided(d.id)).toBe(false);
			pane.close();
			end();
		},
	);
	test("typed until it is the server's text, not saved yet: no copy", async () => {
		const d = notLoaded();
		const editor = { read: () => `${MINE}more\n`, show: () => {} };
		d.engine.undecidedEditors.set(d.id, new Map([[editor, { path: null, text: "" }]]));
		await d.reg.applyRemoteUpdate(d.id, stateOf(`${MINE}more\n`), 0);
		expect(await d.engine.settleUndecided(d.id)).toBe(true);
		expect(d.copies).toEqual([]);
		expect(d.disk.get(P)).toBe(`${MINE}more\n`);
	});
	test("deleted by another device: its text is kept in a copy", async () => {
		const d = await nextStart();
		d.engine.crdt.hasUndeliveredOps = () => false;
		expect(await d.engine.shouldKeepDriftCopy(P, MINE, d.id)).toBe(true);
	});
	test.each([["the event"], ["the feed"]])(
		"deleted by another device (%s): not before its text is copied",
		async (how) => {
			const d = await nextStart();
			const gone = {
				id: d.id,
				path: P,
				content: "",
				content_hash: null,
				seq: 5,
				version: 5,
				deleted: true,
			};
			const remove = () =>
				how === "the feed"
					? d.engine.applyChange(gone)
					: d.engine.applyStreamEvent({ ...gone, event_type: "delete", kind: "note" });
			const keep = d.engine.writeDriftConflictCopy;
			d.engine.writeDriftConflictCopy = async () => {
				throw new Error("disk full");
			};
			await remove();
			await settle();
			expect(d.app.fileManager.trashFile).not.toHaveBeenCalled();
			expect(d.engine.issues.get(P)?.category).toBe("copy_failed");
			d.engine.writeDriftConflictCopy = keep;
			await remove();
			await settle();
			expect(d.app.fileManager.trashFile).toHaveBeenCalledTimes(1);
			expect(d.copies).toEqual([MINE]);
		},
	);
	test.each([[0], [5], [20]])("opened %d ms into the cold start: one copy", async (gap) => {
		const d = await nextStart();
		const keep = d.engine.writeDriftConflictCopy;
		d.engine.writeDriftConflictCopy = async (p: string, text: string) => {
			await settle(15);
			return keep(p, text);
		};
		const { open, end } = openEditors(d);
		const cold = d.engine.settleUndecided(d.id);
		await settle(gap);
		const pane = open(P);
		await cold;
		await settle(80);
		expect(d.copies).toEqual([MINE]);
		expect([pane.text(), d.disk.get(P)]).toEqual([API, API]);
		pane.close();
		end();
	});
	/** Undecided, and the server's text is not on this device yet. */
	function notLoaded(mine = MINE) {
		const d = fmVault({ [P]: mine }, LONG_AGO);
		d.engine.syncState.set(P, { hash: 0, unbanked: "undecided" });
		return { ...d, id: d.ids.get(P) as string };
	}
	test("opened before the server's text is here: live as soon as it is", async () => {
		const d = notLoaded();
		const { open, end } = openEditors(d);
		const pane = open(P);
		await settle();
		expect(pane.isLive()).toBe(false);
		await d.engine.applyPushedNoteUpdate(d.id, stateOf(API), "h", 0);
		await settle();
		expect([pane.isLive(), pane.text(), d.disk.get(P)]).toEqual([true, API, API]);
		expect(d.copies).toEqual([MINE]);
		pane.close();
		end();
	});
	test("the other device emptied the note: one copy, and it is settled", async () => {
		const d = notLoaded();
		const doc = new Y.Doc();
		doc.getText("content").insert(0, API);
		doc.getText("content").delete(0, API.length);
		await d.engine.applyPushedNoteUpdate(d.id, Y.encodeStateAsUpdate(doc), "h", 0);
		await settle();
		await d.engine.settleUndecided(d.id);
		expect(d.engine.isLoadUndecided(d.id)).toBe(false);
		expect(d.copies).toEqual([MINE]);
		expect(d.disk.get(P)).toBe("");
	});
	test("a file over the note size limit is copied before it is replaced", async () => {
		const big = "x".repeat(MAX_CRDT_NOTE_BYTES + 1);
		const d = notLoaded(big);
		await d.engine.applyPushedNoteUpdate(d.id, stateOf(API), "h", 0);
		await settle();
		await d.engine.settleUndecided(d.id);
		const kept = d.disk.get(P) === big || d.copies.includes(big);
		expect(kept).toBe(true);
	});
	test("another app changes the file between the copy and the write: its text is copied too", async () => {
		const d = await nextStart();
		const keep = d.engine.writeDriftConflictCopy;
		let copied = false;
		d.engine.writeDriftConflictCopy = (p: string, text: string) => {
			copied = true;
			return keep(p, text);
		};
		d.app.vault.process = async (f: any, fn: (now: string) => string) => {
			if (copied) d.disk.set(P, "# Other app\n");
			copied = false;
			d.disk.set(f.path, fn(d.disk.get(f.path) as string));
		};
		expect(await d.engine.settleUndecided(d.id)).toBe(true);
		expect(d.disk.get(P)).toBe(API);
		expect(d.copies).toEqual([MINE, "# Other app\n"]);
	});
	test("six catch-up rows with nothing new: one copy", async () => {
		const d = await nextStart();
		d.engine.stageAndConverge = () => {}; // offline: nothing settles it in between
		for (let seq = 2; seq < 8; seq++) {
			const row = { id: d.id, path: P, content: API, content_hash: `h${seq}`, seq };
			await d.engine.applyChange({ ...row, version: seq, deleted: false });
		}
		expect(d.copies).toEqual([MINE]);
	});
	test("a catch-up row settles the note before anything else is done with it", async () => {
		const d = await nextStart();
		const staged: boolean[] = [];
		d.engine.stageAndConverge = () => staged.push(d.engine.isLoadUndecided(d.id));
		const row = { id: d.id, path: P, content: API, content_hash: "h2", seq: 2 };
		await d.engine.applyChange({ ...row, version: 2, deleted: false });
		expect(staged).not.toContain(true);
		expect(d.engine.isLoadUndecided(d.id)).toBe(false);
		expect(d.disk.get(P)).toBe(API);
		expect(d.copies).toEqual([MINE]);
	});
	test("the copy cannot be written: a push takes nothing into the doc and sends nothing", async () => {
		const d = await nextStart();
		const used: string[] = [];
		d.engine.writeDriftConflictCopy = async () => {
			throw new Error("disk full");
		};
		d.engine.crdt.applyLocalEdit = async () => used.push("edit");
		d.engine.setCrdtPorts({
			live: () => true,
			create: async () => {
				used.push("create");
				return { docId: d.id, seeded: false, genesisOutcome: "occupied" };
			},
		});
		expect(await d.engine.pushFile(d.files.get(P), true)).toBe(false);
		await settle();
		expect(used).toEqual([]);
		expect(d.engine.isLoadUndecided(d.id)).toBe(true);
	});
	test("the copy cannot be written: a converged note is not recorded as synced", async () => {
		const d = await nextStart();
		d.engine.writeDriftConflictCopy = async () => {
			throw new Error("disk full");
		};
		const staged = { serverHash: "h2", content: API, version: 2, seq: 2 };
		d.engine.pendingConvergence.set(d.id, staged);
		await d.engine.commitCrdtConvergence(d.id);
		const { serverHash, seq } = d.engine.syncState.get(P);
		expect([serverHash, seq]).toEqual([undefined, undefined]);
		expect(d.engine.isLoadUndecided(d.id)).toBe(true);
	});
	test("settled: the next edit goes out as an edit, not as a new note", async () => {
		const d = await nextStart();
		let creates = 0;
		d.engine.setCrdtPorts({
			live: () => true,
			create: async () => {
				creates++;
				return { docId: d.id, seeded: false, genesisOutcome: "occupied" };
			},
		});
		expect(await d.engine.settleUndecided(d.id)).toBe(true);
		d.disk.set(P, `${API}later\n`);
		await d.engine.pushFile(d.files.get(P), true);
		await settle();
		expect(creates).toBe(0);
		expect(await d.reg.projectedText(d.id)).toBe(`${API}later\n`);
		expect(d.disk.get(P)).toBe(`${API}later\n`);
	});
	test("only the settle step ends an undecided note, no other record does", async () => {
		const d = await nextStart();
		d.engine.recordCrdtBaseline(P, MINE); // a push that thinks it was taken in
		d.engine.patchSyncedRow(P, { hash: 0, serverHash: "h2" }); // a row's own hash
		expect(d.engine.isLoadUndecided(d.id)).toBe(true);
		expect(d.engine.syncState.get(P).hash).toBe(0);
	});
	test("two callers settle one after the other, not at once", async () => {
		const d = await nextStart();
		const settleNow = d.engine.settleNow.bind(d.engine);
		let running = 0;
		let most = 0;
		d.engine.settleNow = async (id: string) => {
			most = Math.max(most, ++running);
			await settle(10);
			const ok = await settleNow(id);
			running--;
			return ok;
		};
		const both = [d.engine.settleUndecided(d.id), d.engine.settleUndecided(d.id)];
		expect(await Promise.all(both)).toEqual([true, true]);
		expect(most).toBe(1);
		expect(d.copies).toEqual([MINE]);
	});
	test.each([
		[
			"the next write to the file",
			"",
			async (d: any) => d.engine.flushFromCrdt(P, await d.reg.projectedText(d.id)),
		],
		["a save", "typed ", (_d: any, pane: any) => pane.save()],
	])("open while no copy can be made: %s makes it live", async (_name, typed, act) => {
		const d = await nextStart();
		const keep = d.engine.writeDriftConflictCopy;
		d.engine.writeDriftConflictCopy = async () => {
			throw new Error("disk full");
		};
		const { open, end } = openEditors(d);
		const pane = open(P);
		await settle();
		expect([pane.isLive(), pane.text(), d.disk.get(P)]).toEqual([false, MINE, MINE]);
		if (typed) pane.type(0, typed);
		d.engine.writeDriftConflictCopy = keep;
		await act(d, pane);
		await waitFor(() => pane.isLive() && d.disk.get(P) === API, "the note to go live");
		await settle();
		expect([pane.isLive(), pane.text(), d.disk.get(P)]).toEqual([true, API, API]);
		expect(d.engine.isLoadUndecided(d.id)).toBe(false);
		expect(d.copies).toEqual([typed + MINE]);
		pane.close();
		end();
	});
	test("a write that does not know the note is undecided keeps both texts too", async () => {
		const d = await nextStart();
		await d.engine.writeCrdtNote(P, API);
		expect(d.copies).toEqual([MINE]);
		expect(d.disk.get(P)).toBe(API);
		expect(d.engine.isLoadUndecided(d.id)).toBe(false);
	});
	test("the copy cannot be written: catch-up does not count the note as brought in line", async () => {
		const d = await nextStart();
		d.engine.writeDriftConflictCopy = async () => {
			throw new Error("disk full");
		};
		await expect(d.engine.writeIfDiskBehind(d.id, P)).rejects.toThrow("not settled");
		expect(d.disk.get(P)).toBe(MINE);
		expect(d.engine.isLoadUndecided(d.id)).toBe(true);
	});
	test("typed while the editor's text is being copied: the copy has it too", async () => {
		const d = await nextStart();
		const keep = d.engine.writeDriftConflictCopy;
		const { open, end } = openEditors(d);
		let first = true;
		d.engine.writeDriftConflictCopy = async (...a: any[]) => {
			if (first) pane.type(0, "typed ");
			first = false;
			return keep(...a);
		};
		const pane = open(P);
		for (let i = 0; i < 100 && !pane.isLive(); i++) await settle(10);
		expect(d.copies).toEqual([`typed ${MINE}`]);
		expect([pane.isLive(), pane.text()]).toEqual([true, API]);
		pane.close();
		end();
	});
	test("a row for a note never sent: after its copy it is undecided, not synced", async () => {
		const d = fmVault({ [P]: MINE }, inSession());
		const id = d.ids.get(P) as string;
		d.engine.stageAndConverge = () => {}; // the server's text is not here yet
		d.engine.syncState.set(P, { hash: 0, unbanked: "never_sent" });
		const row = { id, path: P, content: API, content_hash: "h2", seq: 2 };
		await d.engine.applyChange({ ...row, version: 2, deleted: false });
		expect(d.copies).toEqual([MINE]);
		expect(d.engine.isLoadUndecided(id)).toBe(true);
		expect(d.engine.syncState.get(P).hash).toBe(0);
	});
	test("the copy cannot be written: the Sync Center says so until it can", async () => {
		const d = await nextStart();
		const keep = d.engine.writeDriftConflictCopy;
		d.engine.writeDriftConflictCopy = async () => {
			throw new Error("disk full");
		};
		await d.engine.settleUndecided(d.id);
		await d.engine.pushFile(d.files.get(P), true);
		await settle();
		expect(d.engine.issues.get(P)?.category).toBe("copy_failed");
		expect(d.disk.get(P)).toBe(MINE);
		d.engine.writeDriftConflictCopy = keep;
		await d.engine.settleUndecided(d.id);
		await settle();
		expect(d.copies).toEqual([MINE]);
		expect(d.engine.issues.get(P)).toBeUndefined();
	});
	test("an ending longer than a whole name does not hang", async () => {
		const made: string[] = [];
		const d = fmVault({ [P]: MINE });
		delete d.engine.writeDriftConflictCopy;
		d.engine.createFileWithFolders = async (p: string) => void made.push(p);
		await d.engine.writeDriftConflictCopy(`Dir/a.${"x".repeat(230)}`, MINE);
		expect(made).toHaveLength(1);
	});
	test("a name too long for the conflict suffix is cut to fit", async () => {
		const made: string[] = [];
		const d = fmVault({ [P]: MINE });
		delete d.engine.writeDriftConflictCopy; // the real one
		d.engine.createFileWithFolders = async (p: string) => void made.push(p);
		for (const name of ["n".repeat(250), "\u{1F600}".repeat(62)]) {
			await d.engine.writeDriftConflictCopy(`Dir/${name}.md`, MINE);
			const file = made.pop()?.slice("Dir/".length) as string;
			expect(new TextEncoder().encode(file).length).toBeLessThanOrEqual(255);
			expect(file).toMatch(/ \(conflict [^)]+\)\.md$/);
			expect(file.isWellFormed()).toBe(true);
		}
	});
	test.each([
		["cold start", (d: any) => d.engine.settleUndecided(d.id)],
		[
			"the next write",
			async (d: any) => d.engine.flushFromCrdt(P, await d.reg.projectedText(d.id)),
		],
		[
			"a push first",
			(d: any) =>
				d.engine.pushFile(d.files.get(P)).then(() => d.engine.settleUndecided(d.id)),
		],
	])("%s keeps both texts, one copy", async (_name, act) => {
		const d = await nextStart();
		expect(d.engine.isLoadUndecided(d.id)).toBe(true);
		await act(d);
		await settle();
		expect(d.copies).toEqual([MINE]);
		expect(d.disk.get(P)).toBe(API);
		expect(await d.reg.projectedText(d.id)).toBe(API);
		expect(d.engine.isLoadUndecided(d.id)).toBe(false);
	});
});

test.each([
	["undecided", "undecided", true],
	["with a plain row", undefined, true],
	["already waiting for its upload", "never_sent", false],
])("the server lost a note that is %s: the next catch-up checks it", (_name, unbanked, checks) => {
	const PATH = "Race/Lost.md";
	const d = fmVault({ [PATH]: MINE }, LONG_AGO);
	d.engine.importSyncState({ [PATH]: { hash: 0, unbanked } });
	d.engine.proofChecked = true;
	d.engine.clearPushedBaselineForId(d.ids.get(PATH)); // note_not_found
	expect(d.engine.proofChecked).toBe(!checks);
	expect(d.engine.syncState.get(PATH).unbanked).toBe(unbanked ?? true);
});

test("the copy fails: later edits of the undecided file do not delete the server's text", async () => {
	const PATH = "Race/Undecided.md";
	const d = fmVault({ [PATH]: MINE }, inSession());
	const ID = d.ids.get(PATH) as string;
	const keep = d.engine.writeDriftConflictCopy;
	d.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	await d.engine.applyPushedNoteUpdate(ID, stateOf(API), "h", 0).catch(() => {});
	await settle();
	d.engine.writeDriftConflictCopy = keep;
	expect(d.engine.isLoadUndecided(ID)).toBe(true);
	d.engine.setCrdtHead(PATH, "h"); // the server's record is known: edits may go out
	for (const line of ["one\n", "two\n"]) {
		d.disk.set(PATH, `${d.disk.get(PATH)}${line}`);
		await d.engine.pushFile(d.files.get(PATH), true);
		await settle();
	}
	expect(await d.reg.projectedText(ID)).toContain("api-content");
	const mine = [d.disk.get(PATH), ...d.copies].join("");
	for (const text of ["plugin-content", "one", "two"]) expect(mine).toContain(text);
	await d.reg.destroyAll();
});

describe("first sync of an existing vault, no baselines", () => {
	const N = 200; // no batch or cap to pass here: more only takes longer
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
	test("200 identical files make no copy", async () => {
		const same = (i: number) => `# n${i}\n\nbody\n`;
		expect((await firstSync(same, same, inSession())).copies).toEqual([]);
	}, 60_000);
	test("200 files that differ only in formatting make no copy", async () => {
		const d = await firstSync(
			(i) => `---\r\ntags: [a, b]\r\n---\r\n# n${i}\r\n\r\nbody`,
			(i) => `# n${i}\n\nbody\n`.replace(/^/, "---\ntags:\n  - a\n  - b\n---\n"),
			inSession(),
		);
		expect(d.copies).toEqual([]);
	}, 60_000);
	test("200 older files with other text take the server's, as before, no copy", async () => {
		const d = await firstSync(
			(i) => `# old ${i}\n`,
			(i) => `# new ${i}\n`,
			LONG_AGO,
		);
		expect(d.copies).toEqual([]);
		expect(d.disk.get("Old/n7.md")).toBe("# new 7\n");
	}, 60_000);
});

describe("a canvas made on two devices", () => {
	const C = "Race/Board.canvas";
	const card = (id: string) =>
		`${JSON.stringify({ nodes: [{ id, type: "text", text: id, x: 0, y: 0, width: 9, height: 9 }], edges: [] })}\n`;
	const canvasState = (json: string) => {
		const doc = new Y.Doc();
		seedCanvasInto(doc, json);
		return Y.encodeStateAsUpdate(doc);
	};
	async function arrives(json: string) {
		const d = fmVault({ [C]: card("mine") }, inSession());
		const id = d.ids.get(C) as string;
		await d.engine.applyPushedNoteUpdate(id, canvasState(json), "h", 0).catch(() => {});
		await settle();
		return { ...d, id };
	}
	test("other cards there: the same way as a note, one copy", async () => {
		const d = await arrives(card("theirs"));
		expect(sameCanvas(d.disk.get(C) as string, card("theirs"))).toBe(true);
		expect(d.copies).toEqual([card("mine")]);
		expect(d.engine.isLoadUndecided(d.id)).toBe(false);
	});
	test("an empty canvas is never the server's text: the file stays", async () => {
		const d = await arrives('{"nodes":[],"edges":[]}');
		expect(d.disk.get(C)).toBe(card("mine"));
		d.engine.syncState.set(C, { hash: 0, unbanked: "undecided" });
		expect(await d.engine.settleUndecided(d.id)).toBe(false);
		expect(d.disk.get(C)).toBe(card("mine"));
		expect(d.engine.isLoadUndecided(d.id)).toBe(true);
	});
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

describe("a note made here that the server accepted, edited while its create was in flight", () => {
	for (const [name, fm] of Object.entries(FM_SHAPES)) {
		const sentBody = `${fm}body\n`;
		const edited = `${sentBody}typed during the create\n`;
		const ack = (d: ReturnType<typeof fmDevice>) =>
			d.engine.seedBodyAfterCreate({
				effectiveId: d.ID,
				normalized: d.PATH,
				file: d.file,
				seeded: true,
				sameId: true,
				genesisOutcome: "stored",
				genesisUpdate: d.reg.encodeGenesisUpdate(sentBody),
				genesisContent: sentBody,
			});
		const settled = async (d: ReturnType<typeof fmDevice>) => {
			expect(d.copies).toEqual([]);
			const doc = await d.reg.projectedText(d.ID);
			for (const text of [doc, d.disk.get(d.PATH) as string])
				expect(text.split("typed during the create").length).toBe(2); // once
			expect(d.diskSynced().synced).toBe(true);
			await d.reg.destroyAll();
		};

		test(`${name}: the ack merges the edit, no copy`, async () => {
			const d = fmDevice(name, edited, inSession());
			await d.engine.adoptCreateAck(d.ID, d.PATH, await ack(d), { flushHeld: false });
			await settled(d);
		});

		test(`${name}: two edits during the create, no copy`, async () => {
			const d = fmDevice(name, edited, inSession());
			const read = d.engine.app.vault.cachedRead;
			let reads = 0;
			d.engine.app.vault.cachedRead = async (f: any) => {
				if (++reads === 2) d.disk.set(d.PATH, `${edited}second edit\n`);
				return read(f);
			};
			await d.engine.adoptCreateAck(d.ID, d.PATH, await ack(d), { flushHeld: false });
			await settle();
			expect(d.disk.get(d.PATH)).toContain("second edit");
			await d.engine.pushFile(d.file);
			expect(await d.reg.projectedText(d.ID)).toContain("second edit");
			await settled(d);
		});

		test(`${name}: our own text comes back before the ack, no copy`, async () => {
			const d = fmDevice(name, sentBody, inSession());
			d.engine.stampOwnGenesis(d.ID, d.PATH, sentBody);
			d.disk.set(d.PATH, edited);
			await d.reg.applyRemoteUpdate(d.ID, d.reg.encodeGenesisUpdate(sentBody), 0);
			await d.engine.adoptCreateAck(d.ID, d.PATH, await ack(d), { flushHeld: false });
			await settled(d);
		});
	}

	test("typing right after the merge: the next push brings both sides together", async () => {
		const sent = "one\n\ntwo\n";
		const d = fmDevice("typing", `${sent}typed\n`, inSession());
		d.engine.ownGenesis.set(d.ID, sent);
		const merge = d.reg.mergeLocalEditFromBase.bind(d.reg);
		let merges = 0;
		d.reg.mergeLocalEditFromBase = async (...a: any[]) => {
			const out = await (merge as any)(...a);
			if (++merges === 1) d.disk.set(d.PATH, `${sent}typed\nmore\n`);
			return out;
		};
		await d.reg.applyRemoteUpdate(d.ID, stateOf(`zero\n${sent}`), 0); // edited there since
		expect(d.disk.get(d.PATH)).toBe(`${sent}typed\nmore\n`); // not overwritten
		await d.engine.adoptCreateAck(d.ID, d.PATH, null, { flushHeld: false }); // acked
		await d.engine.pushFile(d.file);
		await settle();
		const both = `zero\n${sent}typed\nmore\n`;
		expect(await d.reg.projectedText(d.ID)).toBe(both);
		expect(d.disk.get(d.PATH)).toBe(both);
		expect(d.copies).toEqual([]);
		await d.reg.destroyAll();
	});

	test("a second first-load write with the text from before the merge: no copy", async () => {
		const sent = "one\n\ntwo\n";
		const d = fmDevice("queued", `${sent}typed\n`, inSession());
		d.engine.ownGenesis.set(d.ID, sent);
		const write = d.engine.writeCrdtNote.bind(d.engine);
		let second: Promise<boolean> | undefined;
		d.engine.writeCrdtNote = (...args: any[]) => {
			// Queued while the first is writing, so it carries the unmerged text.
			second ??= Promise.resolve().then(() => d.engine.flushFromCrdt(d.PATH, sent, d.ID));
			return (write as any)(...args);
		};
		await d.reg.applyRemoteUpdate(d.ID, stateOf(sent), 0);
		expect(second).toBeDefined();
		await second;
		await settle();
		expect(d.copies).toEqual([]);
		expect(d.disk.get(d.PATH)).toBe(`${sent}typed\n`);
		expect(await d.reg.projectedText(d.ID)).toBe(`${sent}typed\n`);
		await d.reg.destroyAll();
	});

	test("our create comes back with another device's line before the ack: the merged file counts as synced", async () => {
		const sent = "one\n\ntwo\n";
		const d = fmDevice("merged-before-ack", sent, inSession());
		d.engine.stampOwnGenesis(d.ID, d.PATH, sent);
		const genesisUpdate = d.reg.encodeGenesisUpdate(sent) as Uint8Array;
		d.disk.set(d.PATH, `${sent}typed\n`);
		const server = new Y.Doc();
		Y.applyUpdate(server, genesisUpdate);
		server.getText("content").insert(0, "zero\n");
		await d.reg.applyRemoteUpdate(d.ID, Y.encodeStateAsUpdate(server), 0);
		const acked = await d.engine.seedBodyAfterCreate({
			effectiveId: d.ID,
			normalized: d.PATH,
			file: d.file,
			seeded: true,
			sameId: true,
			genesisOutcome: "stored",
			genesisUpdate,
			genesisContent: sent,
		});
		await d.engine.adoptCreateAck(d.ID, d.PATH, acked, { flushHeld: false });
		expect(d.diskSynced()).toEqual({ now: `zero\n${sent}typed\n`, synced: true });
		expect(await d.reg.projectedText(d.ID)).toBe(`zero\n${sent}typed\n`);
		expect(d.copies).toEqual([]);
		await d.reg.destroyAll();
	});

	test("typed during a create whose answer cannot be read: only what was sent counts as synced", async () => {
		const d = fmDevice("unread-answer", `${MINE}typed\n`, inSession());
		const { ID, PATH, file } = d;
		await d.engine.deferToServerLineage(ID, PATH, file, MINE, "state unavailable");
		expect(d.engine.isUnchangedSynced(PATH, MINE)).toBe(true);
		expect(d.engine.needsColdReconcile(PATH, d.disk.get(PATH))).toBe(true);
	});

	test("another note's text under another id is still a race: one copy", async () => {
		const d = fmDevice("plain", MINE, inSession());
		d.engine.stampOwnGenesis("our-own-id", d.PATH, MINE); // our create, answered with d.ID
		await d.reg.applyRemoteUpdate(d.ID, stateOf(API), 0);
		expect(d.copies).toEqual([MINE]);
		expect(d.disk.get(d.PATH)).toBe(API);
		await d.reg.destroyAll();
	});
});

describe("review of the first version", () => {
	test("text that lands while the copy is being written goes into that copy", async () => {
		const P = "Race/Fill.md";
		const d = fmVault({ [P]: MINE }, inSession());
		const [copying, go] = [signal(), signal()];
		const keep = d.engine.writeDriftConflictCopy;
		d.engine.writeDriftConflictCopy = async (...a: any[]) => {
			const at = await keep(...a);
			copying.fire();
			await go.done;
			return at;
		};
		const write = d.engine.flushFromCrdt(P, API, d.ids.get(P));
		await copying.done;
		d.disk.set(P, `${MINE}template filled\n`);
		go.fire();
		await write;
		expect(d.disk.get(P)).toBe(API);
		expect(d.copies).toEqual([`${MINE}template filled\n`]);
	});

	test("the same on an Obsidian without vault.process", async () => {
		const P = "Race/LateOld.md";
		const d = fmVault({ [P]: "" }, inSession());
		const { vault } = d.engine.app;
		expect(vault.process).toBeUndefined();
		const settleText = d.engine.textForWrite.bind(d.engine);
		let first = true;
		d.engine.textForWrite = async (...a: any[]) => {
			if (first) d.disk.set(P, MINE);
			first = false;
			return settleText(...a);
		};
		await d.engine.flushFromCrdt(P, API, d.ids.get(P));
		expect(d.disk.get(P)).toBe(API);
		expect(d.copies).toEqual([MINE]);
	});

	test("text that lands between the last look and the write is kept too", async () => {
		const P = "Race/Late.md";
		const d = fmVault({ [P]: "" }, inSession()); // new and still blank: a template fills it
		let first = true;
		d.engine.app.vault.process = async (f: { path: string }, fn: (now: string) => string) => {
			if (first) d.disk.set(f.path, MINE);
			first = false;
			d.disk.set(f.path, fn(d.disk.get(f.path) as string));
		};
		await d.engine.flushFromCrdt(P, API, d.ids.get(P));
		expect(d.disk.get(P)).toBe(API);
		expect(d.copies).toEqual([MINE]);
	});

	test("a create sent under the server's own id does not make its text ours", async () => {
		const P = "Race/Announced.md";
		const d = fmVault({ [P]: MINE }, inSession());
		const id = d.ids.get(P) as string; // not minted here: the server announced it
		await d.engine.genesisUpdateFor(id, P, MINE);
		await d.reg.applyRemoteUpdate(id, stateOf(API), 0);
		expect(d.copies).toEqual([MINE]);
		await d.reg.destroyAll();
	});

	test("a file that never stops changing is left alone", async () => {
		const P = "Race/Busy.md";
		const d = fmVault({ [P]: MINE }, inSession());
		let n = 0;
		d.engine.writeDriftConflictCopy = async (p: string) => {
			d.disk.set(P, `${MINE}${++n}\n`);
			return `${p}.copy`;
		};
		expect(await d.engine.flushFromCrdt(P, API, d.ids.get(P))).toBe(false);
		expect(d.disk.get(P)).toBe(`${MINE}${n}\n`);
	});

	test("the plugin's own new file, not recorded yet, is not user text", async () => {
		const P = "Dl/New.md";
		const d = fmVault({ "x.md": "x" }, inSession());
		const made = signal();
		const v = d.engine.app.vault;
		v.createFolder = async () => {};
		v.create = async (p: string, text: string) => {
			d.disk.set(p, text);
			const f = new TFile(p) as any;
			f.stat = { ...f.stat, ctime: inSession() };
			d.files.set(p, f);
			await made.done;
			return f;
		};
		const one = d.engine.flushFromCrdt(P, "v1\n");
		await settle(10);
		const two = d.engine.flushFromCrdt(P, "v1\nv2\n", "id-new");
		await settle(10);
		made.fire();
		await Promise.all([one, two]);
		expect(d.copies).toEqual([]);
		expect(d.disk.get(P)).toBe("v1\nv2\n");
	});

	/** A synced note, its first write held back and a second one waiting. */
	async function waiting(name: string, limit?: number) {
		const d = fmDevice(name, "base\n");
		const server = new Y.Doc();
		const text = server.getText("content");
		const push = (t: string, cut = 0) => {
			const before = Y.encodeStateVector(server);
			text.delete(0, cut);
			text.insert(text.length, t);
			return d.reg.applyRemoteUpdate(d.ID, Y.encodeStateAsUpdate(server, before), 0);
		};
		await push("base\n");
		if (limit) (d.reg as any).opts.flushLimitMs = limit;
		const slow = signal();
		let writes = 0;
		const modify = async (f: { path: string }, t: string) => {
			if (++writes === 1) await slow.done;
			d.disk.set(f.path, t);
		};
		d.engine.app.vault.modify = modify;
		const one = push("one\n");
		await settle(10);
		return { ...d, server, push, slow, one, writes: () => writes };
	}

	test("many updates behind a slow write make one more write, with the last text", async () => {
		const d = await waiting("Many");
		const rest = Promise.all(Array.from({ length: 10 }, (_, i) => d.push(`${i}\n`)));
		await settle(10);
		d.slow.fire();
		await Promise.all([d.one, rest]);
		expect(d.writes()).toBe(2);
		expect(d.disk.get(d.PATH)).toBe(d.server.getText("content").toString());
		await d.reg.destroyAll();
	});

	test("a local edit waits at most two limits behind a hung disk", async () => {
		const d = await waiting("Hung", 150);
		d.one.catch(() => {});
		d.engine.app.vault.modify = () => d.slow.done; // every write hangs
		for (let i = 0; i < 10; i++) void d.push(`${i}\n`).catch(() => {});
		let done = false;
		void d.reg
			.applyLocalEdit(d.ID, "base\nmine\n", undefined, async () => "base\nmine\n")
			.then(() => {
				done = true;
			});
		await settle(700); // eleven writes in a row would take 1650
		expect(done).toBe(true);
		d.slow.fire();
		await settle();
		await d.reg.destroyAll();
	});

	test("an idle note with a write waiting is not closed under it", async () => {
		const d = await waiting("Idle");
		// Only a note the server has in full may be closed at all.
		const entry = (d.reg as any).entries.get(d.ID);
		entry.provider.isFullySynced = () => true;
		const two = d.push("two\n");
		for (let i = 0; i < 100 && !entry.flushWaiting; i++) await settle(5);
		expect(entry.flushWaiting).toBe(true);
		const closed = d.one.then(() => d.engine.hibernateIfIdle(d.PATH, d.ID));
		d.slow.fire();
		await Promise.all([closed, two]);
		await settle();
		expect(d.disk.get(d.PATH)).toBe("base\none\ntwo\n");
		expect(d.reg.hasDoc(d.ID)).toBe(true);
		d.engine.hibernateIfIdle(d.PATH, d.ID); // nothing waits any more
		expect(d.reg.hasDoc(d.ID)).toBe(false);
		await d.reg.destroyAll();
	});

	test.each([
		["unloaded, a line added", 0, "base\none\ntwo\n", []],
		// Closing drops the proof that the doc had the file's text: in doubt, a copy.
		["unloaded, lines replaced", 9, "two\n", ["base\none\n"]],
		["killed, lines replaced", 9, "two\n", []],
	])(
		"closed with a write waiting (%s): not counted as written, repaired at the next start",
		async (how, cut, want, copies) => {
			const d = await waiting(how);
			const two = d.push("two\n", cut).then(
				() => "written",
				() => "not written",
			);
			await settle(10);
			if (how.startsWith("killed")) {
				d.engine.app.vault.modify = () => new Promise(() => {}); // cut off here
				d.slow.fire();
			} else {
				const down = d.reg.destroyAll();
				d.slow.fire();
				await down;
				expect(await two).toBe("not written");
			}
			await settle();
			const left = d.disk.get(d.PATH) as string;
			expect(left).toBe("base\none\n");

			const next = fmVault({ [d.PATH]: left }, LONG_AGO, d.ids);
			next.engine.importSyncState({ [d.PATH]: { hash: fnv1a(left), crdtHead: "h1" } });
			const b64 = toB64(Y.encodeStateAsUpdate(d.server));
			next.engine.readServerDocState = async () => ({ b64, gen: 0, head: "h2" });
			next.engine.crdt.hasUndeliveredOps = () => false;
			await next.engine.convergeColdNoteRoomFree(
				d.ID,
				d.PATH,
				{ path: d.PATH, version: 2, seq: 2 },
				want,
				"server-hash",
			);
			expect(next.disk.get(d.PATH)).toBe(want);
			expect(next.copies).toEqual(copies);
			expect(next.diskSynced().synced).toBe(true);
			await next.reg.destroyAll();
		},
	);

	/** A note left open with properties that are not valid YAML yet, then the
	 *  app is killed. The autosave recorded the file; the doc never took the
	 *  block. `remote`: another device added a line meanwhile. */
	async function killedWhileTyping(name: string, remote: string | null, locked = false) {
		const d = fmDevice(name, "---\ntitle: a\n---\nbody\n");
		const server = new Y.Doc();
		seedContentInto(server, server.getText("content"), "---\ntitle: a\n---\nbody\n", false);
		await d.reg.applyRemoteUpdate(d.ID, Y.encodeStateAsUpdate(server), 0);
		await settle();
		const { open, end } = openEditors(d);
		const pane = open(d.PATH);
		await settle();
		pane.type(pane.text().indexOf("---\nbody"), "notes: [one, two\nimportant: keep me\n");
		pane.type(pane.text().length, "more\n");
		pane.save();
		await settle(80);
		const left = d.disk.get(d.PATH) as string;
		expect(left).toContain("important: keep me");
		expect(d.diskSynced().synced).toBe(true);
		const rows = JSON.stringify(d.engine.exportSyncState());
		end(); // killed: no close, no last flush
		Y.applyUpdate(server, Y.encodeStateAsUpdate((d.reg as any).entries.get(d.ID).doc));
		if (remote) {
			server.getText("content").insert(0, remote);
			d.live.isBound = () => false;
			d.engine.app.vault.modify = async () => {
				throw new Error("killed before the write");
			};
			await d.reg.applyRemoteUpdate(d.ID, Y.encodeStateAsUpdate(server), 0).catch(() => {});
		}
		await settle(); // the saved doc

		const next = fmVault({ [d.PATH]: left }, LONG_AGO, d.ids);
		next.engine.importSyncState(JSON.parse(rows));
		const b64 = toB64(Y.encodeStateAsUpdate(server));
		next.engine.readServerDocState = async () => ({ b64, gen: 0, head: "h2" });
		next.engine.crdt.hasUndeliveredOps = () => false;
		const row = { path: d.PATH, version: 2, seq: 2 };
		if (locked) {
			next.engine.app.vault.modify = async () => {
				throw new Error("EBUSY");
			};
			next.engine.socketConverge = () => {};
		}
		for (let pass = 0; pass < (locked ? 4 : 1); pass++)
			await next.engine.convergeColdNoteRoomFree(d.ID, d.PATH, row, "x", "server-hash");
		await settle();
		expect(await next.reg.projectedText(d.ID)).toContain("more");
		return { ...next, left, now: next.disk.get(d.PATH) as string };
	}

	test("the file is locked: catch-up makes one copy, not one per pass", async () => {
		const d = await killedWhileTyping("InvalidLocked", "theirs\n", true);
		expect(d.now).toBe(d.left);
		expect(d.copies).toEqual([d.left]);
		await d.reg.destroyAll();
	});

	test("killed with invalid properties, no other edit: the file stays as it is", async () => {
		const d = await killedWhileTyping("InvalidOwn", null);
		expect(d.now).toBe(d.left);
		expect(d.copies).toEqual([]);
		await d.reg.destroyAll();
	});

	test("killed with invalid properties and another device's line waiting: both are kept", async () => {
		const d = await killedWhileTyping("InvalidRemote", "theirs\n");
		expect(d.now).toContain("theirs");
		expect(d.copies).toEqual([d.left]);
		await d.reg.destroyAll();
	});
});
