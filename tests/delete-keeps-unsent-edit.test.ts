/** A note is deleted on another device while its file here holds an edit the
 *  server never got. The edit must be in a copy, whatever the row says. */
import { expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

const BASE = "# Trip\n\nBook the train.\n";
const EDITED = "# Trip\n\nBook the train. MINE\n";

test("saved offline while Obsidian runs: the edit is in a copy", async () => {
	const path = "dir/a.md";
	const server = makeServer("del", { [path]: BASE });
	const d = await movingDevice(server, () => 3);
	await d.connect(false);
	d.save(path, EDITED);
	await tick(120); // the push takes it into the doc and records it
	server.remove([...server.notes.values()][0]!, false);
	await d.connect(true);
	await tick(100);
	const texts = [...d.disk.values()].join();
	await d.end();
	expect(texts).toContain("MINE");
});

/** Renames that crossed: the row went to the new path, and a late feed row then
 *  put the id back on the old one, where the file still is. */
async function crossed(edit: string | null) {
	const path = "dir/a.md";
	const later = "dir/b.md";
	const server = makeServer("cross", { [path]: BASE });
	const d = await movingDevice(server, () => 3);
	const note = [...server.notes.values()][0]!;
	if (edit) d.save(path, edit, false); // Obsidian has not told the plugin yet
	d.engine.renamePath(path, later, "remote");
	d.map.set(path, note.id);
	expect(d.engine.syncState.has(path)).toBe(false);
	server.remove(note, true);
	await tick(100);
	const left = [...d.disk.entries()];
	await d.end();
	return { left, path };
}

test("the row is at another path after crossing renames: the edit is in a copy", async () => {
	const { left, path } = await crossed(EDITED);
	expect(left.map(([, text]) => text)).toEqual([EDITED]);
	expect(left[0]?.[0]).not.toBe(path);
});

test("the same without an edit: no copy", async () => {
	expect((await crossed(null)).left).toEqual([]);
});

test("a row saved with the older mark `unsent` reads as unconfirmed", async () => {
	const server = makeServer("old", { "dir/a.md": BASE });
	const d = await movingDevice(server, () => 3);
	d.engine.importSyncState({ "x.md": { hash: 7, unsent: true }, "y.md": { hash: 8 } });
	const rows = d.engine.exportSyncState();
	await d.end();
	expect(rows["x.md"]).toEqual({ hash: 7, unconfirmed: true });
	expect(rows["y.md"]).toEqual({ hash: 8 });
});

test("a rename moved the row first: an edit of the file is recorded on that row", async () => {
	const [path, later] = ["dir/a.md", "dir/b.md"];
	const server = makeServer("ahead", { [path]: BASE });
	const d = await movingDevice(server, () => 3);
	const note = [...server.notes.values()][0]!;
	const file = d.file(path)!;
	await d.connect(false);
	d.save(path, EDITED, false);
	d.map.rename(path, later);
	d.engine.renamePath(path, later, "remote");
	await d.engine.foldColdEdit(file, note.id, EDITED, d.reg);
	const { syncState } = d.engine;
	const drifted = d.engine.needsColdReconcile(later, EDITED);
	const old = syncState.has(path);
	// Asked by the old path, with only the row's mark to go by.
	d.reg.confirmed = () => undefined;
	const unconfirmed = d.engine.isUnconfirmed(path, note.id);
	await d.end();
	expect({ old, drifted, unconfirmed }).toEqual({
		old: false,
		drifted: false,
		unconfirmed: true,
	});
});

test("a restart with no connection: the startup check takes the edit in, and the row does not read as synced", async () => {
	const path = "dir/a.md";
	const server = makeServer("cold", { [path]: BASE });
	const d = await movingDevice(server, () => 3);
	const note = [...server.notes.values()][0]!;
	await d.connect(false);
	d.engine.setCrdtPorts({ manager: null }); // main.ts hands it over at the first join
	d.save(path, EDITED, false);
	await d.startupCheck();
	const taken = await d.reg.projectedText(note.id);
	const edited = d.engine.needsColdReconcile(path, EDITED);
	await d.connect(true);
	await tick(100);
	const after = server.text(note);
	await d.end();
	expect({ taken, edited, after }).toEqual({ taken: EDITED, edited: true, after: EDITED });
});
