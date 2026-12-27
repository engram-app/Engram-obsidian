/** The app starts, the user types in a note whose saved doc has not loaded, and
 *  renames it before Obsidian saved the typing (#894). The typing is kept. */
import { expect, test } from "bun:test";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";

const BASE = "# Trip\n\nBook the train.\n\nPack the tent.\n";
const PATH = "dir/a.md";
const NEW = "dir/b.md";
let runs = 0;

/** `theirs`: another device edits the note too, at the title or where the user
 *  types. `closeAfter`: ms from the rename to the close; the load may still run. */
async function run(theirs: "none" | "title" | "same", online: boolean, closeAfter: number) {
	const server = makeServer(`rename-load${++runs}`, { [PATH]: BASE });
	const first = await movingDevice(server, () => 1);
	await tick(60);
	if (!online) await first.connect(false);
	const d = await first.restart(false);
	const editors = openEditors(d as any);
	d.editors.moved = editors.moved;
	const pane = editors.open(PATH);
	pane.type(BASE.indexOf("train.") + 6, " MINE");
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	if (theirs !== "none") server.edit(note, theirs === "title" ? 0 : 2, " THEIRS");
	expect(pane.isLive()).toBe(false); // else this is not typing before the load
	expect(d.rename(PATH, NEW)).toBe(true);
	await tick(closeAfter);
	pane.close();
	await tick(60);
	await d.connect(true);
	await tick(200);
	const files = [...d.disk];
	const text = server.text(note);
	editors.end();
	await d.end();
	return { files, text, path: note.path };
}

for (const theirs of ["none", "title", "same"] as const)
	for (const online of [true, false])
		for (const closeAfter of [0, 15, 80])
			test(`their edit: ${theirs}, online ${online}, closed after ${closeAfter} ms`, async () => {
				const { files, text, path } = await run(theirs, online, closeAfter);
				expect(path).toBe(NEW);
				expect(files.map(([, t]) => t).join()).toContain("MINE");
				expect(text).toContain("MINE");
				if (theirs !== "none") expect(text).toContain("THEIRS");
				expect(files).toEqual([[NEW, text]]);
			});

test("a rename onto a path that got a fresh id reports the change", () => {
	const map = new NoteIdMap();
	map.set(PATH, "id-real");
	map.getOrMint(NEW); // an open editor asked before the rename was handled
	const changed: string[] = [];
	map.onIdChanged = (path) => changed.push(path);
	map.rename(PATH, NEW);
	expect(map.get(NEW)).toBe("id-real");
	expect(changed).toEqual([NEW]);
	map.rename(NEW, "dir/c.md"); // nothing was there
	expect(changed).toEqual([NEW]);
});
