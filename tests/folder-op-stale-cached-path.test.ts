// Engram#3216: in prod, notes were moved out of a folder one by one, and a later
// move of that folder left each of them claimed at two paths in the shared
// index. The id map's data.json cache still names a note at the path it left, so
// the folder move took that path along and claimed the note there too.
import { afterEach, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile, TFolder } from "obsidian";
import type { EngramApi } from "../src/api";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const engines: SyncEngine[] = [];
afterEach(() => {
	for (const e of engines) e.destroy();
	engines.length = 0;
});

/** Folder P (now moved to R on disk) holding `inFolder`; `cache` is data.json's
 *  id map and `claims` the shared index once the room has synced. */
function setup(
	cache: Record<string, string>,
	claims: Record<string, string>,
	inFolder: string[] = [],
) {
	const folder = new TFolder(
		"R",
		inFolder.map((name) => new TFile(`R/${name}`)),
	);
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: (p: string) => (p === "R" ? folder : null),
			getFileByPath: () => null,
			getName: () => "Vault",
		},
		workspace: { getActiveViewOfType: () => null },
	} as any;
	const engine = new SyncEngine(
		app,
		{} as EngramApi,
		{ ...DEFAULT_SETTINGS, vaultId: "v1" },
		mock().mockResolvedValue(undefined),
	);
	engines.push(engine);
	const ids = new NoteIdMap();
	const map = ids.store.doc!.getMap<any>("filemeta_v0");
	for (const [path, id] of Object.entries(claims)) map.set(path, { note_id: id });
	ids.seed(cache);
	engine.setCrdtPorts({ noteIdMap: ids });
	const moveFolder = () => {
		const moved = (engine as any).descendantMoves("P", "R");
		(engine as any).rekeyMoved(moved);
		// Any later create ack for a note publishes what was held for it.
		for (const id of new Set(Object.values({ ...cache, ...claims }))) ids.confirmUpload(id);
		ids.flushNow();
		return Object.fromEntries(
			Object.entries(map.toJSON()).map(([p, v]: any) => [p, v.note_id]),
		);
	};
	return { ids, moveFolder };
}

test("a note moved out of a folder stays put when the folder moves", () => {
	const { ids, moveFolder } = setup(
		{ "P/gone.md": "g", "P/stays.md": "s" },
		{ "P/gone.md": "g", "P/stays.md": "s" },
		["stays.md"],
	);
	ids.batch(() => ids.rename("P/gone.md", "Q/gone.md"));
	expect(moveFolder()).toEqual({ "Q/gone.md": "g", "R/stays.md": "s" });
	expect(ids.pathForId("g")).toBe("Q/gone.md");
});

test("the same after a reload, with both paths saved in data.json", () => {
	const { ids, moveFolder } = setup({ "P/gone.md": "g", "Q/gone.md": "g" }, { "Q/gone.md": "g" });
	expect(moveFolder()).toEqual({ "Q/gone.md": "g" });
	expect(ids.pathForId("g")).toBe("Q/gone.md");
});

test("a known note with no file on disk yet still moves with its folder", () => {
	const { moveFolder } = setup({}, { "P/undownloaded.md": "u" });
	expect(moveFolder()).toEqual({ "R/undownloaded.md": "u" });
});

test("a note moved WITHIN the folder keeps its subfolder when the folder moves", () => {
	const { ids, moveFolder } = setup({ "P/a.md": "n" }, { "P/a.md": "n" });
	ids.batch(() => ids.rename("P/a.md", "P/sub/a.md"));
	expect(moveFolder()).toEqual({ "R/sub/a.md": "n" });
	expect(ids.pathForId("n")).toBe("R/sub/a.md");
});
