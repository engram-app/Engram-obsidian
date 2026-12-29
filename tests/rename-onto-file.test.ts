/** Another device renames a note, and on this one a file already has that name,
 *  put there by another program (#862). The note keeps its synced text, there and
 *  after a restart; the text that stood there is kept in a copy. */
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { holdsAllOf } from "../src/crdt/live/live-binding-decisions";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const OLD = "# Trip\n\nBook the train.\n\nPack the tent.\n";
const NOW = "# Trip\n\nBook the train. Done\n\nPack the tent.\n";
const PATH = "dir/a.md";
const NEW = "dir/b.md";
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

type Device = Awaited<ReturnType<typeof movingDevice>>;

/** Another program makes a file; the plugin gets to the rename before the event. */
async function put(d: Device, path: string, text: string) {
	const told = d.engine.handleModify;
	d.engine.handleModify = () => {};
	await d.app.vault.create(path, text);
	d.engine.handleModify = told;
}

/** `there`: the text of the file that has the name. `edit`: typed here before the
 *  rename came, and not sent yet. `cut`: the app is closed once the note has its new
 *  name, before its file does. */
async function run(
	there: string,
	how: "live" | "offline",
	opts: { edit?: true; open?: true; cut?: true },
) {
	const server = makeServer(`onto${++runs}`, { [PATH]: OLD });
	const d = await movingDevice(server, () => 1);
	await tick(40);
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	server.edit(note, 2, " Done");
	await waitFor(() => d.disk.get(PATH) === NOW, "the edit is synced", 3000);
	await tick(60);
	const editors = openEditors(d as any);
	d.editors.moved = editors.moved;
	const pane = opts.open ? editors.open(PATH) : null;
	if (pane) await waitFor(() => pane.isLive(), "the editor is live", 3000);
	if (how === "offline") await d.connect(false);
	if (opts.edit) d.save(PATH, NOW.replace("tent.", "tent. MINE"));
	await put(d, NEW, there);
	server.renameNote(note, NEW, how === "live");
	if (how === "offline") await d.connect(true);
	const settled = (x: Device) => () =>
		(opts.cut || !x.disk.has(PATH)) && (there === NOW || x.disk.get(NEW) !== there);
	if (opts.cut)
		await waitFor(() => d.map.pathForId(note.id) === NEW, "the note has its new name", 8000);
	else {
		await waitFor(settled(d), "the rename is done", 8000).catch(() => {});
		await tick(100);
	}
	const moved = new Map(d.disk);
	pane?.close();
	editors.end();
	const again = await d.restart(false);
	await again.startupCheck();
	await again.connect(true);
	await waitFor(settled(again), "the rename is done there too", 8000).catch(() => {});
	await tick(100);
	const out = { moved, disk: again.disk, text: server.text(note), notes: server.notes };
	await again.end();
	return out;
}

const all = (disk: Map<string, string>) => [...disk.values()].join("\n");

for (const how of ["live", "offline"] as const)
	for (const [name, there] of [
		["older text", OLD],
		["other text", "# Other\n\nNot the note.\n"],
	] as const) {
		test(`${how}, ${name}: the synced edit stays, that text is in one copy`, async () => {
			const { moved, disk, text } = await run(there, how, {});
			expect(moved.get(NEW)).toBe(NOW);
			expect(text).toBe(NOW);
			expect(disk.get(NEW)).toBe(NOW);
			expect(disk.has(PATH)).toBe(false);
			expect([...disk.values()].filter((t) => t === there)).toHaveLength(1);
		});

		test(`${how}, ${name}, with an edit not sent yet: nothing is lost`, async () => {
			const { disk, text } = await run(there, how, { edit: true });
			expect(text).toContain(" Done");
			expect(disk.get(NEW)).toBe(text);
			expect(all(disk)).toContain("tent. MINE");
			// One copy may hold both: the older text plus what was typed since.
			expect([...disk.values()].some((t) => holdsAllOf(t, there))).toBe(true);
		});

		test(`${how}, ${name}, the note open here: the same`, async () => {
			const { disk, text } = await run(there, how, { open: true });
			expect(text).toBe(NOW);
			expect(disk.get(NEW)).toBe(NOW);
			expect([...disk.values()].filter((t) => t === there)).toHaveLength(1);
		});
	}

test("the same text there: no copy", async () => {
	const { disk, text } = await run(NOW, "live", {});
	expect(text).toBe(NOW);
	expect([...disk]).toEqual([[NEW, NOW]]);
});

// The file at the old name stays then, as a second note with the same text.
test("closed in the middle of the rename: the synced edit stays, that text is in a copy", async () => {
	const { disk, text } = await run(OLD, "live", { cut: true });
	expect(text).toBe(NOW);
	expect(disk.get(NEW)).toBe(NOW);
	expect([...disk.values()]).toContain(OLD);
});

// Moved by another sync tool, or the app was killed before its records were saved.
for (const when of ["before connecting", "while connecting"])
	test(`the note's file has the new name already and is typed in ${when}: an edit of the note`, async () => {
		const server = makeServer(`moved-first${++runs}`, { [PATH]: OLD });
		const first = await movingDevice(server, () => 4);
		await tick(240);
		const note = [...server.notes.values()][0] as any;
		server.renameNote(note, NEW, false);
		first.disk.delete(PATH);
		first.disk.set(NEW, OLD);
		const d = await first.restart(false);
		await d.startupCheck();
		const mine = OLD.replace("tent.", "tent. MINE");
		if (when === "before connecting") d.save(NEW, mine);
		const up = d.connect(true);
		if (when === "while connecting") d.save(NEW, mine);
		await up;
		await tick(300);
		await d.catchUp();
		await tick(200);
		await d.end();
		expect(server.text(note)).toBe(mine);
		expect(Object.fromEntries(d.disk)).toEqual({ [NEW]: mine });
		expect(server.notes.size).toBe(1);
	});

test("an old copy is put away: the note's text and more at the new name is an edit, other text is not", async () => {
	for (const [text, marked] of [
		[`${OLD}MINE\n`, 0],
		["# Other\n", 1],
	] as const) {
		const server = makeServer(`moved-first${++runs}`, { [PATH]: OLD });
		const d: any = await movingDevice(server, () => 1);
		await tick(60);
		const note = [...server.notes.values()][0] as any;
		await put(d, NEW, text);
		const old = d.app.vault.getFileByPath(PATH);
		const mark = spyOn(d.engine, "waitForSave");
		const at = { path: NEW, noteId: note.id };
		await d.engine.putAwayOldCopy(
			PATH,
			old,
			at,
			() => false,
			async () => {},
		);
		expect(mark).toHaveBeenCalledTimes(marked);
		await d.end();
	}
});

for (const how of ["live", "offline"] as const)
	test(`text deleted elsewhere stays deleted when an older copy has the new name, ${how}`, async () => {
		const cut = "Pack the tent.\n";
		const server = makeServer(`deleted${++runs}`, { [PATH]: OLD });
		const d: any = await movingDevice(server, () => 1);
		await tick(60);
		await d.connect(true);
		const note = [...server.notes.values()][0] as any;
		note.doc.getText("content").delete(OLD.indexOf(cut), cut.length);
		const now = OLD.replace(cut, "");
		await waitFor(() => d.disk.get(PATH) === now, "the deletion is synced", 3000);
		if (how === "offline") await d.connect(false);
		await put(d, NEW, OLD);
		server.renameNote(note, NEW, how === "live");
		if (how === "offline") await d.connect(true);
		await tick(300);
		await d.catchUp();
		await waitFor(() => d.disk.get(NEW) === now, "the note is at its new name", 8000).catch(
			() => {},
		);
		await d.end();
		expect(server.text(note)).toBe(now);
		expect(d.disk.get(NEW)).toBe(now);
	});

// A new file the plugin has not sent yet has the name: its text is no edit of the note.
for (const seen of [true, false])
	for (const gap of [0, 5, 40])
		test(`a rename lands on a file not sent yet (${seen ? "seen" : "not seen"}, ${gap} ms before)`, async () => {
			const fresh = "# New\n\nBuy a map.\n";
			const server = makeServer(`unsent${++runs}`, { [PATH]: OLD });
			const d: any = await movingDevice(server, () => 2);
			await tick(120);
			await d.connect(true);
			const note = [...server.notes.values()][0] as any;
			if (seen) await d.app.vault.create(NEW, fresh);
			else await put(d, NEW, fresh);
			await tick(gap);
			server.renameNote(note, NEW, true);
			await tick(300);
			for (let i = 0; i < 3; i++) {
				await d.catchUp();
				await tick(80);
			}
			const sent = [...server.notes.values()].map((x: any) => server.text(x));
			await d.end();
			expect(server.text(note)).toBe(OLD);
			expect([...d.disk.values(), ...sent].join("\n")).toContain("Buy a map.");
		});
