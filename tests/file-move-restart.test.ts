import { expect, setDefaultTimeout, test } from "bun:test";
import { encodeUpdateFrame } from "../src/crdt/wire";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { genesisOf, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(60_000);

/** Another device renames a note, and the app closes when the id is at the new path
 *  and the file is not yet. After the restart nothing said whose file it is: the note
 *  had none, and the file was sent as a new note (#978). */
const A = "# A\n\nBook the train.\n";
const B = "# B\n\nWater the plants.\n";
const OTHER = "# Other\n\nFeed the cat.\n";
const EDITED = `${A}MINE\n`;
let nr = 0;

/** The device stopped with the ids moved and no file. `move` renames on the server. */
async function stopped(
	texts: Record<string, string>,
	move: (server: any) => void,
	ahead: (n: any) => boolean = () => true,
) {
	const server = makeServer(`file-restart${++nr}-`, texts);
	const first: any = await movingDevice(server, () => 1);
	await tick(60);
	const notes = [...server.notes.values()] as any[];
	const olds = notes.map((n) => n.path);
	const { vault } = first.app;
	vault.rename = () => new Promise(() => undefined); // closed before the disk gets to it
	move(server);
	void first.engine.reconcileNoteIdMapFromManifest().catch(() => undefined);
	await waitFor(
		() => notes.filter(ahead).every((n) => first.map.pathForId(n.id) === n.path),
		"the ids at the new paths",
		5000,
	);
	await tick(30);
	expect([...first.disk.keys()].sort()).toEqual([...olds].sort());
	return { server, first, notes };
}

const one = (to = "dir/x.md") =>
	stopped({ "dir/a.md": A }, (server) =>
		server.renameNote([...server.notes.values()][0], to, true),
	);

async function startAgain(d: any) {
	await d.startupCheck();
	await d.connect(true);
	for (let i = 0; i < 4; i++) {
		await d.catchUp();
		await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
		await tick(80);
	}
}

/** The device has these files, and the server these notes, no other. */
async function ends(server: any, d: any, want: Record<string, string>) {
	const rows = d.engine.exportSyncState();
	await d.end();
	const live = [...server.notes.values()].filter((n: any) => !n.deleted);
	expect(Object.fromEntries(live.map((n: any) => [n.path, server.text(n)]))).toEqual(want);
	expect(live.length).toBe(Object.keys(want).length);
	expect(Object.fromEntries(d.disk)).toEqual(want);
	expect(Object.values(rows).filter((row: any) => "owner" in row)).toEqual([]);
}

test("the same file goes to its note's path, on the first check of all names", async () => {
	const { server, first } = await one();
	const d: any = await first.restart(false);
	const file = d.file("dir/a.md");
	await d.startupCheck();
	d.net.up = true;
	await d.engine.reconcileNoteIdMapFromManifest();
	expect(d.file("dir/x.md")).toBe(file);
	expect(d.disk.has("dir/a.md")).toBe(false);
	d.net.up = false;
	await startAgain(d);
	await ends(server, d, { "dir/x.md": A });
});

test("into a folder that is not here yet", async () => {
	const { server, first } = await one("new/deep/x.md");
	const d: any = await first.restart(false);
	await startAgain(d);
	await ends(server, d, { "new/deep/x.md": A });
});

for (const when of ["just before the close", "while the app is closed"])
	test(`edited ${when}: the edit reaches the note`, async () => {
		const { server, first } = await one();
		if (when.startsWith("just")) first.save("dir/a.md", EDITED);
		const d: any = await first.restart(false);
		if (!when.startsWith("just")) d.save("dir/a.md", EDITED, false);
		await startAgain(d);
		await ends(server, d, { "dir/x.md": EDITED });
	});

test("edited here while closed and on another device: both edits are kept", async () => {
	const { server, first, notes } = await one();
	const d: any = await first.restart(false);
	d.save("dir/a.md", EDITED, false);
	server.edit(notes[0], 0, " THEIRS");
	await startAgain(d);
	await ends(server, d, { "dir/x.md": EDITED.replace("# A", "# A THEIRS") });
});

test("deleted here while closed: no file comes back at the old path", async () => {
	const { server, first, notes } = await one();
	first.disk.delete("dir/a.md");
	const d: any = await first.restart(false);
	await startAgain(d);
	expect(d.disk.has("dir/a.md")).toBe(false);
	expect(server.text(notes[0])).toBe(A);
	expect(server.notes.size).toBe(1);
	await d.end();
});

test("renamed again meanwhile: the file goes to the last name", async () => {
	const { server, first, notes } = await one();
	const d: any = await first.restart(false);
	server.renameNote(notes[0], "dir/y.md", false);
	d.save("dir/a.md", EDITED, false);
	await startAgain(d);
	await ends(server, d, { "dir/y.md": EDITED });
});

test("renamed back meanwhile: the file stays", async () => {
	const { server, first, notes } = await one();
	const d: any = await first.restart(false);
	server.renameNote(notes[0], "dir/a.md", false);
	await startAgain(d);
	await ends(server, d, { "dir/a.md": A });
});

for (const edited of [false, true])
	test(`deleted on another device meanwhile, ${edited ? "with" : "without"} an edit here`, async () => {
		const { server, first, notes } = await one();
		const d: any = await first.restart(false);
		if (edited) d.save("dir/a.md", EDITED, false);
		server.remove(notes[0], false);
		await startAgain(d);
		await d.end();
		if (edited) expect([...d.disk.values()].join("")).toContain("MINE");
		else expect([...d.disk]).toEqual([]);
	});

test("another file at the new path meanwhile: both texts are kept", async () => {
	const { server, first, notes } = await one();
	first.disk.set("dir/x.md", OTHER);
	const d: any = await first.restart(false);
	await startAgain(d);
	await d.end();
	const all = [...d.disk.values()].join("");
	expect(all).toContain("Feed the cat.");
	expect(all).toContain("Book the train.");
	expect(server.text(notes[0])).toContain("Book the train.");
});

for (const save of ["before the move", "after it"])
	test(`another note at the old path meanwhile, last save ${save}`, async () => {
		const { server, first, notes } = await one();
		server.create("the-other-note", "dir/a.md", encodeUpdateFrame(genesisOf(OTHER)));
		const d: any = await first.restart(save === "before the move" ? "last save" : false);
		d.save("dir/a.md", EDITED, false);
		await startAgain(d);
		await d.end();
		expect(server.text(notes[0])).toBe(EDITED);
		expect(server.text(server.notes.get("the-other-note") as any)).toBe(OTHER);
		expect(Object.fromEntries(d.disk)).toEqual({ "dir/x.md": EDITED, "dir/a.md": OTHER });
	});

test("the file had moved, but that was not saved: the note keeps it", async () => {
	const { server, first } = await one();
	const rows = first.engine.exportSyncState();
	first.disk.set("dir/x.md", first.disk.get("dir/a.md"));
	first.disk.delete("dir/a.md");
	first.engine.exportSyncState = () => rows;
	const d: any = await first.restart(true);
	d.save("dir/x.md", EDITED, false);
	await startAgain(d);
	await ends(server, d, { "dir/x.md": EDITED });
});

test("moved but not saved, and the user made a new file at the old name", async () => {
	const { server, first, notes } = await one();
	const rows = first.engine.exportSyncState();
	first.disk.set("dir/x.md", A);
	first.disk.set("dir/a.md", OTHER);
	first.engine.exportSyncState = () => rows;
	const d: any = await first.restart(true);
	await startAgain(d);
	d.save("dir/a.md", `${OTHER}MORE\n`);
	await tick(80);
	await startAgain(d);
	expect(server.text(notes[0])).toBe(A);
	await ends(server, d, { "dir/x.md": A, "dir/a.md": `${OTHER}MORE\n` });
});

test("another file at the new path, and closed again before the device is online", async () => {
	const { server, first, notes } = await one();
	first.disk.set("dir/x.md", OTHER);
	const second: any = await first.restart(false);
	await second.startupCheck();
	const d: any = await second.restart(false);
	await startAgain(d);
	await d.end();
	expect(server.text(notes[0])).toBe(A);
	expect(d.disk.get("dir/x.md")).toBe(A);
	expect(d.disk.has("dir/a.md")).toBe(false);
	expect([...d.disk.values()].join("")).toContain("Feed the cat.");
});

test("two notes trade names", async () => {
	const { server, first } = await stopped({ "dir/a.md": A, "dir/b.md": B }, (s) => {
		const [a, b] = [...s.notes.values()];
		s.renameNote(a, "dir/t.md", false);
		s.renameNote(b, "dir/a.md", false);
		s.renameNote(a, "dir/b.md", false);
	});
	const d: any = await first.restart(false);
	d.save("dir/a.md", EDITED, false);
	await startAgain(d);
	await ends(server, d, { "dir/b.md": EDITED, "dir/a.md": B });
});

test("a chain: the second note's file is where the first one's goes", async () => {
	const { server, first } = await stopped(
		{ "dir/a.md": A, "dir/b.md": B },
		(s) => {
			const [a, b] = [...s.notes.values()];
			s.renameNote(b, "dir/c.md", false);
			s.renameNote(a, "dir/b.md", false);
		},
		(n) => n.path === "dir/c.md", // the other one waits until its new path is free
	);
	const d: any = await first.restart(false);
	d.save("dir/a.md", EDITED, false);
	await startAgain(d);
	await ends(server, d, { "dir/b.md": EDITED, "dir/c.md": B });
});

test("records read by a version that knows no owner: no text is lost or sent twice", async () => {
	const { server, first, notes } = await one();
	const now = first.engine.exportSyncState.bind(first.engine);
	first.engine.exportSyncState = () =>
		Object.fromEntries(Object.entries(now()).map(([p, { owner: _, ...row }]: any) => [p, row]));
	const d: any = await first.restart(false);
	await startAgain(d);
	expect(server.text(notes[0])).toBe(A);
	expect(server.notes.size).toBe(1);
	await d.end();
});

const names = Array.from({ length: 20 }, (_, i) => `n${i}.md`);
const inFolder = (dir: string, text: string) =>
	Object.fromEntries(names.map((n) => [`${dir}/${n}`, `# ${n}\n\n${text}.\n`]));

/** How often the device saves while it does `work`. */
async function savesDuring(d: any, work: () => Promise<void>): Promise<number> {
	let saves = 0;
	const { saveData } = d.engine;
	d.engine.saveData = (x: any) => {
		saves++;
		return saveData(x);
	};
	await work();
	d.engine.saveData = saveData;
	return saves;
}

for (const next of ["nothing", "another folder"])
	test(`a folder rename of many notes, ${next} takes the old name: few saves`, async () => {
		const other = next === "nothing" ? {} : inFolder("src", "Other");
		const { server, first } = await stopped({ ...inFolder("dir", "Text"), ...other }, (s) =>
			s.renameFolder("dir", "moved", true),
		);
		const d: any = await first.restart(false);
		if (next !== "nothing")
			for (const n of [...server.notes.values()] as any[])
				if (n.path.startsWith("src/"))
					server.renameNote(n, n.path.replace("src/", "dir/"), false);
		const saves = await savesDuring(d, () => startAgain(d));
		await ends(server, d, {
			...inFolder("moved", "Text"),
			...(next === "nothing" ? {} : inFolder("dir", "Other")),
		});
		expect(saves).toBeLessThan(names.length);
	});

/** The real full sync, with the pass that trashes what the server deleted. */
async function fullSyncs(d: any, open: string[] = []) {
	d.engine.checkAuthBeforeSync = async () => undefined;
	await d.connect(true, open);
	for (let i = 0; i < 4; i++) {
		await d.engine.fullSync();
		await tick(80);
		await d.engine.reconcileNoteIdMapFromManifest();
	}
	await d.end();
}

test("a file made at the new path while still offline: the note's text is not trashed", async () => {
	for (let i = 0; i < 12; i++) {
		const { server, first } = await one();
		const d: any = await first.restart(false);
		await d.startupCheck();
		await d.app.vault.create("dir/x.md", OTHER);
		await tick(40);
		await fullSyncs(d);
		const sent = [...server.notes.values()]
			.filter((n: any) => !n.deleted)
			.map((n: any) => server.text(n));
		expect([...d.disk.values()].join("")).toContain("Book the train.");
		expect(sent.join("")).toContain("Book the train.");
	}
});

test("files at both paths, the old one open in a tab: the note keeps its text", async () => {
	const { server, first, notes } = await one();
	first.disk.set("dir/x.md", OTHER);
	const d: any = await first.restart(false);
	const id = d.engine.noteShownAt("dir/a.md") ?? d.map.getOrMint("dir/a.md"); // main.ts noteIdToOpen
	await d.startupCheck();
	await fullSyncs(d, [id]);
	expect(server.text(notes[0])).toBe(A);
});

test("moved but not saved, the note rewritten and a new file at the old name: both stay", async () => {
	const { server, first } = await one();
	const rows = first.engine.exportSyncState();
	first.disk.set("dir/x.md", "# A\n\nRewritten.\n");
	first.disk.set("dir/a.md", OTHER);
	first.engine.exportSyncState = () => rows;
	const d: any = await first.restart(true);
	await startAgain(d);
	await ends(server, d, { "dir/x.md": "# A\n\nRewritten.\n", "dir/a.md": OTHER });
});

test("closed again while the two files are compared: the note keeps its text", async () => {
	const { server, first, notes } = await one();
	first.disk.set("dir/x.md", OTHER);
	const second: any = await first.restart(false);
	second.net.up = true;
	second.app.vault.read = () => new Promise(() => undefined);
	void second.engine.reconcileNoteIdMapFromManifest().catch(() => undefined);
	await tick(60);
	const d: any = await second.restart(true);
	await startAgain(d);
	await d.end();
	expect(server.text(notes[0])).toBe(A);
});

for (const two of [false, true])
	for (const why of ["the first check of all names fails", "a file cannot be read or moved yet"])
		test(`${two ? "files at both paths" : "one file"}, ${why}: a full sync trashes no text`, async () => {
			const { server, first } = await one();
			if (two) first.disk.set("dir/x.md", OTHER);
			const d: any = await first.restart(false);
			await d.startupCheck();
			const { engine, app } = d;
			const check = engine.reconcileNoteIdMapFromManifest.bind(engine);
			const once = (real: any) => {
				let n = 0;
				return async (...args: any[]) => {
					if (n++ === 0) throw new Error("EBUSY");
					return real(...args);
				};
			};
			if (why.startsWith("the first")) engine.reconcileNoteIdMapFromManifest = once(check);
			else if (two) app.vault.read = once(app.vault.read);
			else app.vault.rename = once(app.vault.rename);
			const trashed: string[] = [];
			const { trashFile } = app.fileManager;
			app.fileManager.trashFile = (f: any) => {
				trashed.push(f.path);
				return trashFile(f);
			};
			await fullSyncs(d);
			const live = [...server.notes.values()].filter((n: any) => !n.deleted);
			expect(live.map((n: any) => server.text(n)).join("")).toContain("Book the train.");
			expect([...d.disk.values()].join("")).toContain("Book the train.");
			if (!two) expect(trashed).toEqual([]);
		});
