// e2e test_108 on plugin 1.40.0 (backend runs 44474537599, 44485920547,
// 44490135527): a folder created over REST never reached this device's folder
// index (only crdt_create replies and a manifest `folders` list teach ids).
// When the server moved it, `folder_changed` named an id the index did not
// know, so followFolderMoveOnDisk learned the row at its new place and moved
// nothing. The 1.40.0 plugin gets no moved-folder feed, so the note stayed at
// its old path for good. The folder's local path must be resolved from the
// manifest (a known note id listed at the new path) and the folder moved.
import { afterEach, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile, TFolder } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { emptyDisk } from "./helpers/empty-disk";

const engines: SyncEngine[] = [];
afterEach(() => {
	for (const e of engines) e.destroy();
	engines.length = 0;
});

const ROOT = "E2E/Att108";

async function setup(getManifest: () => Promise<unknown>, wire: "test" | "prod" = "test") {
	const tree = new Map<string, TFolder | TFile>();
	const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
	const attach = (f: TFolder | TFile) => {
		tree.set(f.path, f);
		(tree.get(parentOf(f.path)) as TFolder | undefined)?.children.push(f);
	};
	const detach = (f: TFolder | TFile) => {
		const up = tree.get(parentOf(f.path)) as TFolder | undefined;
		if (up) up.children = up.children.filter((c) => c !== f);
	};
	for (const p of ["E2E", ROOT, `${ROOT}/src`]) attach(new TFolder(p, []));
	attach(new TFile(`${ROOT}/src/n.md`));
	attach(new TFile(`${ROOT}/src/img.png`));
	const renames: [string, string][] = [];
	const app = {
		vault: {
			configDir: ".obsidian",
			adapter: emptyDisk,
			getAbstractFileByPath: (p: string) => tree.get(p) ?? null,
			getFileByPath: (p: string) => {
				const f = tree.get(p);
				return f instanceof TFile ? f : null;
			},
			getName: () => "Vault",
			rename: async (f: TFolder, to: string) => {
				const from = f.path;
				renames.push([from, to]);
				detach(f);
				(tree.get(parentOf(to)) as TFolder | undefined)?.children.push(f);
				for (const [p, node] of [...tree]) {
					if (p === from || p.startsWith(`${from}/`)) {
						tree.delete(p);
						const np = to + p.slice(from.length);
						(node as { path: string }).path = np;
						tree.set(np, node);
					}
				}
			},
			createFolder: async (p: string) => attach(new TFolder(p, [])),
		},
		fileManager: {
			trashFile: async (f: TFolder | TFile) => {
				detach(f);
				tree.delete(f.path);
			},
		},
		workspace: { getActiveViewOfType: () => null },
	} as any;
	const api = { getManifest: mock(getManifest) };
	const engine = new SyncEngine(
		app,
		api as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, vaultId: "v1", debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	engines.push(engine);
	engine.setReady();
	const ids = new NoteIdMap();
	ids.set(`${ROOT}/src/n.md`, "n1");
	// "prod": the way main.ts hands the map over (setCrdtPorts), not the
	// test-only setNoteIdMap.
	if (wire === "prod") engine.setCrdtPorts({ noteIdMap: ids });
	else engine.setNoteIdMap(ids);
	await engine.setFolderOpsEnabled(true);
	return { engine, renames, api, tree };
}

const FOLDERS = [
	{ id: "fE", parent_id: null, name: "E2E" },
	{ id: "fR", parent_id: "fE", name: "Att108" },
	{ id: "fD", parent_id: "fR", name: "dst" },
];

test("folder_changed for a folder the index never learned moves it on disk", async () => {
	const { engine, renames, tree } = await setup(async () => ({
		notes: [{ id: "n1", path: `${ROOT}/dst/n.md`, content_hash: "h" }],
		attachments: [{ path: `${ROOT}/dst/img.png`, content_hash: "a" }],
		total_notes: 1,
		total_attachments: 1,
		folders: FOLDERS,
	}));
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	expect(renames).toEqual([[`${ROOT}/src`, `${ROOT}/dst`]]);
	expect(tree.has(`${ROOT}/dst/n.md`)).toBe(true);
	expect(tree.has(`${ROOT}/dst/img.png`)).toBe(true);
	expect(engine.folderOps.index.pathFor("fD")).toBe(`${ROOT}/dst`);
});

test("the manifest pass moves a folder the index never learned", async () => {
	const { engine, renames } = await setup(async () => null);
	await (engine as any).syncManifestFolders({
		notes: [{ id: "n1", path: `${ROOT}/dst/n.md`, content_hash: "h" }],
		attachments: [],
		total_notes: 1,
		total_attachments: 0,
		folders: FOLDERS,
	});
	expect(renames).toEqual([[`${ROOT}/src`, `${ROOT}/dst`]]);
	expect(engine.folderOps.index.pathFor("fD")).toBe(`${ROOT}/dst`);
});

test("a failed manifest fetch keeps today's behaviour: the row is learned, nothing moves", async () => {
	const { engine, renames } = await setup(async () => {
		throw new Error("offline");
	});
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	expect(renames).toEqual([]);
});

test("a known folder still moves from the index without a manifest fetch", async () => {
	const { engine, renames, api } = await setup(async () => null);
	engine.learnFolders([...FOLDERS.slice(0, 2), { id: "fD", parent_id: "fR", name: "src" }]);
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	expect(renames).toEqual([[`${ROOT}/src`, `${ROOT}/dst`]]);
	expect(api.getManifest).not.toHaveBeenCalled();
});

test("an unknown folder already where the server puts it needs no manifest fetch", async () => {
	const { engine, renames, api } = await setup(async () => null);
	await engine.onFolderChanged({ id: "fE", parent_id: null, name: "E2E", seq: 9 });
	expect(api.getManifest).not.toHaveBeenCalled();
	expect(renames).toEqual([]);
	expect(engine.folderOps.index.pathFor("fE")).toBe("E2E");
});

test("the followed move fences a stale row naming the old path", async () => {
	const { engine } = await setup(async () => ({
		notes: [{ id: "n1", path: `${ROOT}/dst/n.md`, content_hash: "h" }],
		attachments: [],
		total_notes: 1,
		total_attachments: 0,
		change_seq: 12,
		folders: FOLDERS,
	}));
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	const e = engine as any;
	expect(e.predatesFolderMove(`${ROOT}/src/n.md`, 8)).toBe(true);
	expect(e.predatesFolderMove(`${ROOT}/src/n.md`, 10)).toBe(false);
});

// Map/disk split (e2e run 44516034894): an inbound row claimed the moved
// note's id at its new path while the file stayed at the old one. The hook that
// moves the file when a claim moves (SyncStore.onRelocate) was wired only by the
// test-only setNoteIdMap; main.ts hands the map over through setCrdtPorts. Every
// claim goes through the store, so the claim itself stands in for whichever
// caller made it (pull row, announce, manifest reconcile).
test("an id claim moving to the moved folder moves the file with it (production wiring)", async () => {
	const { engine, tree } = await setup(async () => null, "prod");
	const ids = (engine as any).noteIdMap as NoteIdMap;
	ids.set(`${ROOT}/dst/n.md`, "n1");
	for (let i = 0; i < 20; i++) await Promise.resolve();
	expect(tree.has(`${ROOT}/dst/n.md`)).toBe(true);
	expect(tree.has(`${ROOT}/src/n.md`)).toBe(false);
	expect(ids.pathForId("n1")).toBe(`${ROOT}/dst/n.md`);
});

// e2e run 44533055015: the REST folder move re-keys the server's index, and
// that claim reaches this device as a REMOTE index update before
// `folder_changed`. The map then answers the new path while the file is still
// at the old one, so the resolver (reading only the map) could not place the
// folder and nothing moved. The folder must follow as ONE rename, carrying the
// attachment, and the re-key alone must not move files one by one (e2e
// test_107: a per-file move made the folder's own move find its target taken).
test("a remote re-key before folder_changed still moves the folder as one rename", async () => {
	const { engine, renames, tree } = await setup(
		async () => ({
			notes: [{ id: "n1", path: `${ROOT}/dst/n.md`, content_hash: "h" }],
			attachments: [{ path: `${ROOT}/dst/img.png`, content_hash: "a" }],
			total_notes: 1,
			total_attachments: 1,
			folders: FOLDERS,
		}),
		"prod",
	);
	const ids = (engine as any).noteIdMap as NoteIdMap;
	ids.flushNow();
	const doc = ids.store.doc!;
	const server = new Y.Doc();
	Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
	const sm = server.getMap<any>("filemeta_v0");
	server.transact(() => {
		sm.delete(`${ROOT}/src/n.md`);
		sm.set(`${ROOT}/dst/n.md`, { note_id: "n1" });
	});
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(doc)), "remote");
	for (let i = 0; i < 20; i++) await Promise.resolve();
	expect(renames).toEqual([]);
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	expect(renames).toEqual([[`${ROOT}/src`, `${ROOT}/dst`]]);
	expect(tree.has(`${ROOT}/dst/n.md`)).toBe(true);
	expect(tree.has(`${ROOT}/dst/img.png`)).toBe(true);
	expect(tree.has(`${ROOT}/src/n.md`)).toBe(false);
});

// Review @ 44b05509 HIGH: a folder rename that fails puts every descendant's
// bookkeeping back at the old path. An id the server's index had already
// re-keyed to the new path was "put back" too, and the next commit published
// the old path as a claim, undoing the server's move.
test("a failed folder rename does not undo an id the server already re-keyed", async () => {
	const { engine, tree } = await setup(async () => null, "prod");
	const ids = (engine as any).noteIdMap as NoteIdMap;
	ids.flushNow();
	const doc = ids.store.doc!;
	const server = new Y.Doc();
	Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
	const sm = server.getMap<any>("filemeta_v0");
	const app = (engine as any).app;
	// Neither move lands: the target never appears, so the folder rename runs
	// and fails (the race where a concurrent create takes it mid-await).
	app.vault.createFolder = async () => {};
	const tried: string[] = [];
	app.vault.rename = async (f: { path: string }) => {
		tried.push(f.path);
		throw new Error("Destination file already exists!");
	};
	server.transact(() => {
		sm.delete(`${ROOT}/src/n.md`);
		sm.set(`${ROOT}/dst/n.md`, { note_id: "n1" });
	});
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(doc)), "remote");
	engine.learnFolders([...FOLDERS.slice(0, 2), { id: "fD", parent_id: "fR", name: "src" }]);
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	ids.flushNow();
	expect(tried).toContain(`${ROOT}/src`);
	expect(tree.has(`${ROOT}/src/n.md`)).toBe(true);
	expect(ids.pathForId("n1")).toBe(`${ROOT}/dst/n.md`);
	expect(doc.getMap<any>("filemeta_v0").get(`${ROOT}/src/n.md`)).toBeUndefined();
});

// Delta review @ 57002bcf MED: on a restart or offline catch-up the index room
// starts empty, so the server's re-key lands as adds only and no move is
// recorded. The folder must still be placed from where this engine last put
// the note's file.
test("a re-key seen only as a catch-up add still moves the unknown folder", async () => {
	const { engine, renames } = await setup(
		async () => ({
			notes: [{ id: "n1", path: `${ROOT}/dst/n.md`, content_hash: "h" }],
			attachments: [],
			total_notes: 1,
			total_attachments: 0,
			folders: FOLDERS,
		}),
		"prod",
	);
	const e = engine as any;
	const ids = new NoteIdMap();
	ids.seed({ [`${ROOT}/src/n.md`]: "n1" });
	e.setCrdtPorts({ noteIdMap: ids });
	e.syncState.set(`${ROOT}/src/n.md`, { hash: 1 });
	const server = new Y.Doc();
	server.getMap<any>("filemeta_v0").set(`${ROOT}/dst/n.md`, { note_id: "n1" });
	Y.applyUpdate(ids.store.doc!, Y.encodeStateAsUpdate(server), "remote");
	expect(ids.pathForId("n1")).toBe(`${ROOT}/dst/n.md`);
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	expect(renames).toEqual([[`${ROOT}/src`, `${ROOT}/dst`]]);
});

test("the resolver never takes a path another note claims", async () => {
	const { engine, renames } = await setup(
		async () => ({
			notes: [{ id: "n1", path: `${ROOT}/dst/n.md`, content_hash: "h" }],
			attachments: [],
			total_notes: 1,
			total_attachments: 0,
			folders: FOLDERS,
		}),
		"prod",
	);
	const e = engine as any;
	const ids = new NoteIdMap();
	ids.set(`${ROOT}/src/n.md`, "other");
	ids.set(`${ROOT}/dst/n.md`, "n1");
	ids.flushNow();
	e.setCrdtPorts({ noteIdMap: ids });
	e.rememberRelocation(`${ROOT}/src/n.md`, `${ROOT}/dst/n.md`);
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	expect(renames).toEqual([]);
});

// Re-review @ a64a6430 MED: the same guard for a note known only from
// data.json. The store still answers the cached id at the old path, so "the
// old path is empty" never held and the failed rename put the note back.
test("a failed folder rename does not undo a server re-key of a data.json note", async () => {
	const { engine, tree } = await setup(async () => null, "prod");
	const e = engine as any;
	const ids = new NoteIdMap();
	ids.seed({ [`${ROOT}/src/n.md`]: "n1" });
	e.setCrdtPorts({ noteIdMap: ids });
	const server = new Y.Doc();
	server.getMap<any>("filemeta_v0").set(`${ROOT}/dst/n.md`, { note_id: "n1" });
	Y.applyUpdate(ids.store.doc!, Y.encodeStateAsUpdate(server), "remote");
	e.app.vault.createFolder = async () => {};
	e.app.vault.rename = async () => {
		throw new Error("Destination file already exists!");
	};
	engine.learnFolders([...FOLDERS.slice(0, 2), { id: "fD", parent_id: "fR", name: "src" }]);
	await engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "dst", seq: 9 });
	ids.flushNow();
	expect(tree.has(`${ROOT}/src/n.md`)).toBe(true);
	expect(ids.pathForId("n1")).toBe(`${ROOT}/dst/n.md`);
	expect(ids.store.doc!.getMap<any>("filemeta_v0").get(`${ROOT}/src/n.md`)).toBeUndefined();
});

// 0.106.0 staging matrix part B, control row (plugin 097848ee): a REST move of
// a KNOWN folder into parents that do not exist yet (`Ctl106/Src ->
// Ctl106/NP/Inner/Src`) writes the two new parents and the moved row. The
// unknown parent sends the change through the manifest pass, which followed
// the known folder by its index paths: its new parent was not learned yet, so
// it read no target, learned the row and moved nothing on disk. The notes then
// followed one by one and the emptied old folder stayed for good. Plugin
// 1.40.0 learned the parents first and renamed the folder.
const NEW_PARENTS = [
	...FOLDERS.slice(0, 2),
	{ id: "fN", parent_id: "fR", name: "NP" },
	{ id: "fI", parent_id: "fN", name: "Inner" },
	{ id: "fD", parent_id: "fI", name: "src" },
];
const NEW_PARENTS_MANIFEST = {
	notes: [{ id: "n1", path: `${ROOT}/NP/Inner/src/n.md`, content_hash: "h" }],
	attachments: [{ path: `${ROOT}/NP/Inner/src/img.png`, content_hash: "a" }],
	total_notes: 1,
	total_attachments: 1,
	folders: NEW_PARENTS,
};

for (const order of [
	["fN", "fI", "fD"],
	["fD", "fN", "fI"],
]) {
	test(`a known folder moved into parents not made yet leaves no old folder (${order.join(",")})`, async () => {
		const { engine, renames, tree } = await setup(async () => NEW_PARENTS_MANIFEST);
		engine.learnFolders([...FOLDERS.slice(0, 2), { id: "fD", parent_id: "fR", name: "src" }]);
		const rows = new Map(NEW_PARENTS.map((r) => [r.id, r]));
		for (const id of order) await engine.onFolderChanged({ ...rows.get(id)!, seq: 9 });
		expect(renames).toEqual([[`${ROOT}/src`, `${ROOT}/NP/Inner/src`]]);
		expect(tree.has(`${ROOT}/src`)).toBe(false);
		expect(tree.has(`${ROOT}/NP/Inner/src/n.md`)).toBe(true);
		expect(tree.has(`${ROOT}/NP/Inner/src/img.png`)).toBe(true);
		expect(engine.folderOps.index.pathFor("fD")).toBe(`${ROOT}/NP/Inner/src`);
	});
}

test("the manifest pass moves a known folder into parents not made yet", async () => {
	const { engine, renames, tree } = await setup(async () => null);
	engine.learnFolders([...FOLDERS.slice(0, 2), { id: "fD", parent_id: "fR", name: "src" }]);
	await (engine as any).syncManifestFolders(NEW_PARENTS_MANIFEST);
	expect(renames).toEqual([[`${ROOT}/src`, `${ROOT}/NP/Inner/src`]]);
	expect(tree.has(`${ROOT}/src`)).toBe(false);
	expect(engine.folderOps.index.pathFor("fD")).toBe(`${ROOT}/NP/Inner/src`);
});

// Review of the fix above: following by the server's path must not undo the
// user's own pending rename of a PARENT. The manifest predates that op, so it
// still names the old parent; only the parent's row is skipped as pending, and
// its child read the server path under the old parent name.
test("the manifest pass leaves a child of a folder with our pending rename in place", async () => {
	const { engine, renames, tree } = await setup(async () => null);
	engine.learnFolders([
		FOLDERS[0],
		{ id: "fR", parent_id: "fE", name: "Old" },
		{ id: "fD", parent_id: "fR", name: "src" },
	]);
	// The user renamed E2E/Old -> E2E/Att108 here; the op is not answered yet.
	engine.folderOps.move("fR", "fE", "Att108", "E2E/Old", ROOT);
	await (engine as any).syncManifestFolders({
		notes: [{ id: "n1", path: "E2E/Old/src/n.md", content_hash: "h" }],
		attachments: [],
		total_notes: 1,
		total_attachments: 0,
		folders: [
			FOLDERS[0],
			{ id: "fR", parent_id: "fE", name: "Old" },
			{ id: "fD", parent_id: "fR", name: "src" },
		],
	});
	expect(renames).toEqual([]);
	expect(tree.has(`${ROOT}/src/n.md`)).toBe(true);
	expect(engine.folderOps.index.pathFor("fD")).toBe(`${ROOT}/src`);
});

// 0.106.0 staging matrix B, 10/11 rerun on plugin main 5ab09b77 (#742): after
// the move into new parents above, the server moves the folder BACK. The disk
// follow is one vault.rename, which left the emptied new parents (`NP`,
// `NP/Inner`) on disk. The next catch-up's seedEmptyFolders then pushed them
// as explicit server folders (explicit f -> t at 01:37:46Z), so they spread
// to every device. Plugin 1.40.0 moved the notes one by one, whose
// removeEmptyFolders walk removed them.
async function moveIntoNewParentsAndBack(explicit: string[] = []) {
	const s = await setup(async () => NEW_PARENTS_MANIFEST);
	(s.engine as any).explicitFolders = {
		has: (p: string) => explicit.includes(p),
		add: async () => {},
		delete: async () => {},
		all: () => explicit,
	};
	s.engine.learnFolders([...FOLDERS.slice(0, 2), { id: "fD", parent_id: "fR", name: "src" }]);
	const rows = new Map(NEW_PARENTS.map((r) => [r.id, r]));
	for (const id of ["fN", "fI", "fD"])
		await s.engine.onFolderChanged({ ...rows.get(id)!, seq: 9 });
	await s.engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "src", seq: 10 });
	return s;
}

test("a folder moved into new parents and back leaves no empty new parents", async () => {
	const { renames, tree } = await moveIntoNewParentsAndBack();
	expect(renames).toEqual([
		[`${ROOT}/src`, `${ROOT}/NP/Inner/src`],
		[`${ROOT}/NP/Inner/src`, `${ROOT}/src`],
	]);
	expect(tree.has(`${ROOT}/src/n.md`)).toBe(true);
	expect(tree.has(`${ROOT}/NP/Inner`)).toBe(false);
	expect(tree.has(`${ROOT}/NP`)).toBe(false);
	expect(tree.has(ROOT)).toBe(true);
});

test("a folder moved back out keeps an explicit (user-made) empty parent", async () => {
	const { tree } = await moveIntoNewParentsAndBack([`${ROOT}/NP`]);
	expect(tree.has(`${ROOT}/src/n.md`)).toBe(true);
	expect(tree.has(`${ROOT}/NP/Inner`)).toBe(false);
	expect(tree.has(`${ROOT}/NP`)).toBe(true);
});

// Review @ c87a2efc: the cleanup ran inside the rename's try, so a trash that
// threw after a SUCCESSFUL rename was taken for a failed follow: it logged
// "could not follow on disk" and ran the per-file fallback, which recorded the
// gone source path as moved away.
test("a trash failure after a followed move is not a failed follow", async () => {
	const s = await setup(async () => NEW_PARENTS_MANIFEST);
	s.engine.learnFolders([...FOLDERS.slice(0, 2), { id: "fD", parent_id: "fR", name: "src" }]);
	const rows = new Map(NEW_PARENTS.map((r) => [r.id, r]));
	for (const id of ["fN", "fI", "fD"])
		await s.engine.onFolderChanged({ ...rows.get(id)!, seq: 9 });
	(s.engine as any).app.fileManager.trashFile = async () => {
		throw new Error("EACCES");
	};
	await s.engine.onFolderChanged({ id: "fD", parent_id: "fR", name: "src", seq: 10 });
	expect(s.tree.has(`${ROOT}/src/n.md`)).toBe(true);
	expect((s.engine as any).movedAwayFolders.has(`${ROOT}/NP/Inner/src`)).toBe(false);
});
