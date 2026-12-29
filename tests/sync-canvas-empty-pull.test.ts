/**
 * A pulled row whose content is "" for a .canvas, with no CRDT channel wired
 * (not yet joined, or the join refused): the feed can send a board as "", so
 * the note is read again before a board here is emptied (Engram#3209).
 */
import { expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { fnv1a } from "../src/content-hash";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const PATH = "Board.canvas";
const BOARD = '{"nodes":[{"id":"n1","type":"text","text":"one","x":0,"y":0}],"edges":[]}';
const NEWER = '{"nodes":[{"id":"n2","type":"text","text":"two","x":0,"y":0}],"edges":[]}';
const EMPTY = '{"nodes":[],"edges":[]}';

/** What the server holds, or the error its read answers with. */
type Held = string | Error;
const failed = (status?: number) =>
	Object.assign(new Error(`Request failed, status ${status}`), { status });

async function pullEmpty(
	held: Held,
	opts: { synced?: boolean; path?: string; local?: string | null },
) {
	const { synced = true, path = PATH, local = BOARD } = opts;
	const disk = new Map<string, string>(local === null ? [] : [[path, local]]);
	const getNote = mock(async (p: string) => {
		if (held instanceof Error) throw held;
		return {
			id: "n",
			path: p,
			title: "Board",
			content: held,
			content_hash: "h-now",
			version: 3,
		};
	});
	const file = (p: string) => (disk.has(p) ? new TFile(p) : null);
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: file,
			getFileByPath: file,
			getFolderByPath: () => null,
			cachedRead: async (f: TFile) => disk.get(f.path) ?? "",
			read: async (f: TFile) => disk.get(f.path) ?? "",
			modify: async (f: TFile, c: string) => {
				disk.set(f.path, c);
			},
			process: async (f: TFile, fn: (s: string) => string) => {
				disk.set(f.path, fn(disk.get(f.path) ?? ""));
			},
			create: async (p: string, c: string) => {
				disk.set(p, c);
			},
			createFolder: async () => {},
			getName: () => "Test Vault",
		},
		fileManager: { trashFile: async () => {} },
		workspace: { getActiveViewOfType: () => null },
	} as any;
	const e = new SyncEngine(
		app,
		{ getNote } as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		async () => {},
	) as any;
	e.setReady();
	if (synced && local !== null)
		e.stampSyncedRow(path, { hash: fnv1a(local), version: 1, seq: 4 });
	await e.applyChange({
		path,
		title: "Board",
		content: "",
		content_hash: "hmac-of-empty",
		folder: "",
		tags: [],
		mtime: 0,
		updated_at: "",
		deleted: false,
		version: 2,
		seq: 9,
	});
	const out = {
		text: disk.get(path),
		row: e.syncState.get(path),
		reads: getNote.mock.calls.length,
		rewind: e.seqRewindFloor,
		provesEmpty: e.emptyContentHash,
	};
	e.destroy();
	return out;
}

for (const synced of [true, false]) {
	const what = synced ? "a synced board" : "a board with no sync record";
	test(`an empty row does not empty ${what} the server still has`, async () => {
		expect((await pullEmpty(BOARD, { synced })).text).toBe(BOARD);
	});

	test(`an empty row does not empty ${what} when the server cannot be asked`, async () => {
		const r = await pullEmpty(failed(), { synced });
		expect(r.text).toBe(BOARD);
		// Not recorded as applied, and the row comes again.
		expect(r.row?.version).toBe(synced ? 1 : undefined);
		expect(r.rewind).toBe(8);
	});
}

test("the board the server has now is written", async () => {
	const r = await pullEmpty(NEWER, {});
	// Nor does the row teach that its hash stands for an empty note.
	expect(r.provesEmpty).toBeNull();
	expect(r.text).toBe(NEWER);
	expect(r.row).toMatchObject({ hash: fnv1a(NEWER), version: 3, serverHash: "h-now", seq: 9 });
});

for (const emptied of ["", EMPTY])
	test(`a board emptied on another device arrives empty (${emptied || "no text"})`, async () => {
		const r = await pullEmpty(emptied, {});
		expect(r.text).toBe(emptied);
		expect(r.row?.version).toBe(3);
	});

test("a note deleted meanwhile is left for its delete", async () => {
	const r = await pullEmpty(failed(404), {});
	expect(r.text).toBe(BOARD);
	expect(r.rewind).toBeNull();
});

test("an empty markdown note or an empty board here needs no second read", async () => {
	const md = await pullEmpty(BOARD, { path: "Note.md", local: "old text" });
	expect([md.text, md.reads]).toEqual(["", 0]);
	expect(md.provesEmpty).toBe("hmac-of-empty");
	expect((await pullEmpty(BOARD, { local: EMPTY })).reads).toBe(0);
});

test("a canvas this device does not have yet is asked for before it is recorded", async () => {
	const board = await pullEmpty(NEWER, { local: null });
	expect([board.text, board.reads]).toEqual([NEWER, 1]);
	expect(board.row).toMatchObject({ hash: fnv1a(NEWER), serverHash: "h-now", seq: 9 });
	const emptied = await pullEmpty("", { local: null });
	expect([emptied.text, emptied.reads]).toEqual(["", 1]);
	// Unknown: nothing is written or recorded, and the row comes again.
	const unknown = await pullEmpty(failed(), { local: null });
	expect([unknown.text, unknown.row, unknown.rewind]).toEqual([undefined, undefined, 8]);
});
