/** The app starts, the user types in a note whose saved doc has not loaded, and
 *  renames it before Obsidian saved the typing (#894). The typing is kept. */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const BASE = "# Trip\n\nBook the train.\n\nPack the tent.\n";
const PATH = "dir/a.md";
const NEW = "dir/b.md";
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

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
	if (closeAfter === 200) await waitFor(() => pane.isLive(), "the editor is live", 5000);
	pane.close();
	await tick(60);
	await d.connect(true);
	await waitFor(() => server.text(note).includes("MINE"), "the typing", 3000).catch(() => {});
	await tick(100);
	const files = [...d.disk];
	const text = server.text(note);
	editors.end();
	await d.end();
	return { files, text, path: note.path };
}

for (const theirs of ["none", "title", "same"] as const)
	for (const online of [true, false])
		for (const closeAfter of [0, 15, 200])
			test(`their edit: ${theirs}, online ${online}, closed after ${closeAfter} ms`, async () => {
				const { files, text, path } = await run(theirs, online, closeAfter);
				expect(path).toBe(NEW);
				expect(files.map(([, t]) => t).join()).toContain("MINE");
				expect(text).toContain("MINE");
				if (theirs !== "none") expect(text).toContain("THEIRS");
				expect(files).toEqual([[NEW, text]]);
			});

const DAY = "# Day\n\n## Notes\n\nfirst line here\n\n## Tasks\n\nlast line here\n";
const OTHER = `${DAY}\nOnly in the other note.\n`;

/** Editors opened from now on have their doc once the returned call is made. */
function holdLoad(reg: { residentText(id: string): { text: unknown; ready: Promise<void> } }) {
	let load!: () => void;
	const held = new Promise<void>((done) => (load = done));
	const real = reg.residentText.bind(reg);
	reg.residentText = (id) => {
		const { text, ready } = real(id);
		return { text, ready: held.then(() => ready) };
	};
	return load;
}

/** b.md is renamed away and a.md takes its name, before the plugin has handled
 *  either. `early`: the renames wait in the gate journal, `heldMs` long. */
for (const typed of [true, false])
	for (const [early, heldMs] of [
		[false, 0],
		[true, 1],
		[true, 120],
	] as const)
		test(`nothing gets into the note that had the name before: typed ${typed}, early ${early}, held ${heldMs} ms`, async () => {
			const server = makeServer(`swap${++runs}`, { "dir/a.md": DAY, "dir/b.md": OTHER });
			const first = await movingDevice(server, () => 1);
			await tick(60);
			const d = await first.restart(false);
			const editors = openEditors(d as any);
			d.editors.moved = editors.moved;
			const [a, b] = [...server.notes.values()] as Parameters<typeof server.edit>[0][];
			if (early) d.engine.ready = false;
			const load = holdLoad(d.reg);
			const pane = editors.open("dir/a.md");
			if (typed) pane.type(DAY.indexOf("first line here") + 15, " MINE");
			expect(d.rename("dir/b.md", "dir/old.md")).toBe(true);
			if (early) await tick(1);
			expect(d.rename("dir/a.md", "dir/b.md")).toBe(true);
			load();
			await tick(heldMs);
			if (early) d.engine.setReady();
			await tick(60);
			await d.connect(true);
			await waitFor(() => pane.isLive(), "the editor is live", 5000);
			await tick(100);
			pane.close();
			const sent = () =>
				(!typed || server.text(a).includes("MINE")) &&
				pathsOf(server) === "dir/b.md,dir/old.md";
			await waitFor(sent, "the typing and the names are sent", 8000).catch(() => {});
			await tick(150);
			const texts = [server.text(a as never), server.text(b as never)];
			const files = Object.fromEntries(d.disk);
			editors.end();
			await d.end();
			const mine = typed ? DAY.replace("first line here", "first line here MINE") : DAY;
			expect(texts).toEqual([mine, OTHER]);
			expect(files).toEqual({ "dir/b.md": mine, "dir/old.md": OTHER });
		});

const pathsOf = (server: ReturnType<typeof makeServer>) =>
	[...server.notes.values()].map((n) => n.path).join();

/** The first of two renames waits for its push. A push of the second file in that
 *  time found no id at the new name: the typing went into a second note (#900). */
test("the first rename is slow, and the second file is pushed meanwhile: no second note", async () => {
	const server = makeServer(`slow${++runs}`, { "dir/a.md": DAY, "dir/b.md": OTHER });
	const first = await movingDevice(server, () => 1);
	await tick(60);
	const d = await first.restart(false);
	const [a, b] = [...server.notes.values()] as Parameters<typeof server.edit>[0][];
	const mine = DAY.replace("first line here", "first line here MINE");
	await d.connect(true);
	await tick(60);
	const { engine } = d as any;
	const push = engine.pushFile.bind(engine);
	let go!: () => void;
	const slow = new Promise<void>((done) => (go = done));
	engine.pushFile = async (file: { path: string }, ...rest: unknown[]) => {
		if (file.path === "dir/old.md") await slow;
		return push(file, ...rest);
	};
	d.save("dir/a.md", mine);
	d.rename("dir/b.md", "dir/old.md");
	d.rename("dir/a.md", "dir/b.md");
	await tick(5);
	await engine.pushFile(d.app.vault.getFileByPath("dir/b.md"));
	go();
	await waitFor(() => server.text(a) === mine && b.path === "dir/old.md", "sent", 8000).catch(
		() => {},
	);
	await tick(50);
	const paths = [...server.notes.values()].map((n) => n.path).sort();
	const texts = [server.text(a as never), server.text(b as never)];
	const files = Object.fromEntries(d.disk);
	await d.end();
	expect(paths).toEqual(["dir/b.md", "dir/old.md"]);
	expect(texts).toEqual([mine, OTHER]);
	expect(files).toEqual({ "dir/b.md": mine, "dir/old.md": OTHER });
});

/** The server's list still has both notes at their old names while the renames wait
 *  to be sent. b.md in it is the other note's: no reason to take the name back. */
test("the server's list is read before two renames are sent: the names stay", async () => {
	const server = makeServer(`list${++runs}`, { "dir/a.md": DAY, "dir/b.md": OTHER });
	const first = await movingDevice(server, () => 1);
	await tick(60);
	const d = await first.restart(false);
	await d.connect(true);
	await tick(60);
	const { engine } = d as any;
	const push = engine.pushFile.bind(engine);
	let go!: () => void;
	const slow = new Promise<void>((done) => (go = done));
	engine.pushFile = async (...args: unknown[]) => {
		await slow;
		return push(...args);
	};
	d.rename("dir/b.md", "dir/old.md");
	d.rename("dir/a.md", "dir/b.md");
	await tick(5);
	await engine.reconcileNoteIdMapFromManifest();
	await tick(50);
	const between = Object.fromEntries(d.disk);
	go();
	await waitFor(() => pathsOf(server) === "dir/b.md,dir/old.md", "sent", 8000).catch(() => {});
	await tick(50);
	const files = Object.fromEntries(d.disk);
	const paths = [...server.notes.values()].map((n) => n.path);
	await d.end();
	expect(between).toEqual({ "dir/b.md": DAY, "dir/old.md": OTHER });
	expect(files).toEqual(between);
	expect(paths).toEqual(["dir/b.md", "dir/old.md"]);
});

/** The server refuses a name another note still has, and the plugin parks the note. */
test("a file that took another's name is sent after that one left it", async () => {
	const server = makeServer(`order${++runs}`, { "dir/a.md": DAY, "dir/b.md": OTHER });
	const d = await movingDevice(server, () => 1);
	await tick(60);
	const create = server.create;
	const taken: string[] = [];
	server.create = (id, path, b64) => {
		const holder = [...server.notes.values()].find((n) => n.path === path && n.id !== id);
		if (holder) taken.push(path);
		return create(id, path, b64);
	};
	const { engine } = d as any;
	const push = engine.pushFile.bind(engine);
	engine.pushFile = async (file: { path: string }, ...rest: unknown[]) => {
		if (file.path === "dir/old.md") await tick(40);
		return push(file, ...rest);
	};
	d.rename("dir/b.md", "dir/old.md");
	d.rename("dir/a.md", "dir/b.md");
	await tick(5);
	// Any other push of it waits as well.
	expect(await engine.pushFile(d.app.vault.getFileByPath("dir/b.md"))).toBe(false);
	await waitFor(() => pathsOf(server) === "dir/b.md,dir/old.md", "sent", 8000).catch(() => {});
	await tick(50);
	const paths = [...server.notes.values()].map((n) => n.path);
	await d.end();
	expect(taken).toEqual([]);
	expect(paths).toEqual(["dir/b.md", "dir/old.md"]);
});

test("the note's id never follows the rename: the editor does not wait for good", async () => {
	const server = makeServer(`gone${++runs}`, { [PATH]: BASE });
	const d = await movingDevice(server, () => 1);
	await tick(60);
	const editors = openEditors(d as any);
	d.editors.moved = editors.moved;
	const pane = editors.open(PATH);
	await waitFor(() => pane.isLive(), "the note is loaded", 5000);
	let at: string | null = PATH;
	editors.views.pathForId = () => at; // for the editor alone
	expect(d.rename(PATH, NEW)).toBe(true);
	await tick(150);
	expect(pane.isLive()).toBe(false);
	at = null; // the note is gone from the map
	await waitFor(() => pane.isLive(), "the editor is live", 5000);
	pane.close();
	await tick(30);
	editors.end();
	await d.end();
});
