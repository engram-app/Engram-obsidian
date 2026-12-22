/**
 * Engram-obsidian#817: edits written to a closed note about once a second
 * ended in "(conflict <stamp>)" copies although no one else wrote the note.
 *
 * The server sends a device its own update back. When that echo lands after
 * the NEXT disk edit, the drift capture folds that edit into the doc, and the
 * echo itself changes nothing, so no flush runs and the baseline and merge
 * base stay one edit behind the doc. The edit's own push normally repairs
 * that. When a catch-up row stops the push (held behind a staged convergence,
 * or skipped as an echo), the next edit meets the stale base. Three writers
 * then make a copy; there is one test for each.
 */
import { afterEach, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { NoteIdMap } from "../src/crdt/note-id-map";
import type { ProviderRegistry } from "../src/crdt/provider-registry";
import { createCrdtWiring } from "../src/crdt/wiring";
import { fnv1a, SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const PATH = "ticks.md";
const START = "ticks start";
let runs = 0;
let reg: ProviderRegistry | null = null;

afterEach(async () => {
	await reg?.destroyAll();
	reg = null;
});

async function setup(serverHash?: string) {
	const ID = `id-self-echo-${++runs}`;
	const disk = new Map<string, string>([[PATH, START]]);
	const files = new Map<string, TFile>();
	const fileFor = (p: string) => {
		const f = files.get(p) ?? new TFile(p);
		files.set(p, f);
		return f;
	};
	const find = (p: string) => (disk.has(p) ? fileFor(p) : null);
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
			adapter: { exists: async (p: string) => disk.has(p) },
		},
		fileManager: { trashFile: mock().mockResolvedValue(undefined) },
		workspace: { getActiveViewOfType: () => null },
	} as any;

	const map = new NoteIdMap();
	const engine = new SyncEngine(
		app,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS },
		mock().mockResolvedValue(undefined),
	);
	const wiring = createCrdtWiring({
		ackScope: () => "s",
		noteIdMap: map,
		syncEngine: engine,
		canSendLive: () => true,
		isBound: () => false,
		sendCrdt: () => true,
	} as any);
	reg = wiring.manager as ProviderRegistry;
	engine.setCrdtManager(reg);
	engine.setNoteIdMap(map);
	engine.setLiveBoundCheck(() => false);
	engine.setCrdtLiveCheck(() => true);
	engine.setReady();
	map.set(PATH, ID);
	engine.importSyncState({ [PATH]: { hash: fnv1a(START), crdtHead: "h", serverHash } } as any);

	const server = new Y.Doc();
	server.getText("content").insert(0, START);
	await reg.applyRemoteUpdate(ID, Y.encodeStateAsUpdate(server));
	const registry = reg;
	return {
		disk,
		/** A catch-up row: the server's copy of the note. */
		row: (content: string, hash: string, version: number) =>
			engine.applyChange({
				path: PATH,
				id: ID,
				title: "ticks",
				content,
				content_hash: hash,
				version,
				seq: version,
				folder: "",
				tags: [],
				mtime: 0,
				updated_at: "",
				deleted: false,
			} as any),
		/** The staged convergence's handshake finished. */
		converged: () => engine.commitCrdtConvergence(ID),
		append: (s: string) => disk.set(PATH, disk.get(PATH) + s),
		push: () => engine.pushFile(fileFor(PATH)),
		/** The server sends back ops this device already holds. */
		selfEcho: (update: Uint8Array) => engine.applyPushedNoteUpdate(ID, update, "h"),
		docState: () => registry.encodeStateAsUpdate(ID),
		docText: () => registry.projectedText(ID),
		copies: () => [...disk.keys()].filter((p) => p.includes("(conflict")),
	};
}

const all = `${START} T1. T2. T3.`;

test("the edit's push is held behind a convergence: the next edit merges, no copy", async () => {
	const n = await setup("h0");
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();
	await n.row(`${START} T1.`, "h1", 1); // our own edit, back from the server

	n.append(" T2.");
	expect(await n.push()).toBe(false); // held
	await n.selfEcho(echoOfT1); // the capture takes T2 into the doc
	expect(await n.docText()).toBe(`${START} T1. T2.`);
	n.append(" T3.");
	await n.converged();
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH), doc: await n.docText() }).toEqual({
		copies: [],
		disk: all,
		doc: all,
	});
});

test("a row equal to disk is recorded after the capture: the next edit merges, no copy", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	await n.row(`${START} T1. T2.`, "h2", 2);
	await n.push(); // skipped as an echo
	n.append(" T3.");
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH), doc: await n.docText() }).toEqual({
		copies: [],
		disk: all,
		doc: all,
	});
});

test("a row holding the captured edit is not a remote change: no drift copy", async () => {
	const n = await setup("h0");
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	n.append(" T3.");
	await n.row(`${START} T1. T2.`, "h2", 2);

	expect(n.copies()).toEqual([]);
});

test("control: the same edits with T2's push in between stay clean", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	await n.push();
	n.append(" T3.");
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH) }).toEqual({ copies: [], disk: all });
});
