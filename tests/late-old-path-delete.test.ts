/** A rename arrives as the note at its new path, then a delete at the old one.
 *  When the note is back at the old path before that delete is handled, the file
 *  there is the note's own and stays (#865). The same for a row that waited
 *  while the note was being created: older than what came since, it is dropped. */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const PATH = "dir/a.md";
const TEXT = "# Trip\n\nBook the train.\n";
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

async function device(files: Record<string, string> = { [PATH]: TEXT }) {
	const server = makeServer(`late${++runs}`, files);
	const d = await movingDevice(server, () => 1);
	await tick(60);
	const notes = [...server.notes.values()] as Parameters<typeof server.edit>[0][];
	const note = notes[0] as (typeof notes)[number];
	/** The server's row, as the feed brings it. */
	const feed = (n = note) => d.engine.applyOp(server.row(n));
	const gone = (path: string, seq: number, n = note) =>
		d.engine.handleStreamEvent({
			event_type: "delete",
			kind: "note",
			id: n.id,
			path,
			seq,
			timestamp: Date.now(),
		});
	return { server, d, notes, note, feed, gone };
}

for (const edited of [false, true])
	test(`renamed away and back, then the first delete comes: the file stays, edited ${edited}`, async () => {
		const { server, d, note, feed, gone } = await device();
		server.renameNote(note, "moved/a.md", false);
		const away = note.seq;
		await feed();
		expect([...d.disk.keys()]).toEqual(["moved/a.md"]);
		server.renameNote(note, PATH, false);
		if (edited) server.edit(note, 2, " THEIRS");
		await feed();
		expect([...d.disk.keys()]).toEqual([PATH]);

		await gone(PATH, away);
		await tick(60);
		const out = { files: Object.fromEntries(d.disk), at: d.map.pathForId(note.id) };
		await d.end();
		expect(out).toEqual({ files: { [PATH]: server.text(note) }, at: PATH });
	});

test("the delete comes while the note's newer row is still being applied: the file stays", async () => {
	const { server, d, note, feed, gone } = await device();
	server.renameNote(note, "moved/a.md", false);
	const away = note.seq;
	await feed();
	server.renameNote(note, PATH, false);
	server.edit(note, 2, " THEIRS");
	const { process } = d.app.vault;
	let go!: () => void;
	const held = new Promise<void>((done) => (go = done));
	let writing = false;
	d.app.vault.process = async (f: unknown, fn: unknown) => {
		writing = true;
		await held;
		return process(f, fn);
	};
	const applied = feed();
	await waitFor(() => writing || d.disk.has(PATH), "the row is being applied", 5000);
	await waitFor(() => d.disk.has(PATH), "the file is back", 5000);
	const late = gone(PATH, away);
	await tick(20);
	go();
	await Promise.all([applied, late]);
	await tick(60);
	const files = Object.fromEntries(d.disk);
	await d.end();
	expect(files).toEqual({ [PATH]: server.text(note) });
});

for (const real of [false, true])
	test(`moved away live, back with its folder, then ${real ? "deleted: it goes" : "the first delete comes: the file stays"}`, async () => {
		const { server, d, note, gone } = await device();
		server.renameNote(note, "moved/a.md", false);
		const away = note.seq;
		await d.engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: note.id,
			path: note.path,
			seq: away,
			content_hash: server.row(note).content_hash,
			updated_at: server.row(note).updated_at,
			timestamp: Date.now(),
		});
		expect([...d.disk.keys()]).toEqual(["moved/a.md"]);
		// The list of folders names no seq for the notes in them.
		expect(server.renameFolder("moved", "dir", false)).toBe(true);
		await d.engine.reconcileNoteIdMapFromManifest();
		expect([...d.disk.keys()]).toEqual([PATH]);

		if (real) server.remove(note, false);
		await gone(PATH, real ? note.seq : away);
		await d.settled();
		await tick(60);
		const out = { files: [...d.disk.keys()], at: d.map.pathForId(note.id) };
		await d.end();
		expect(out).toEqual(real ? { files: [], at: null } : { files: [PATH], at: PATH });
	});

test("the note comes back to the old path while the delete moves its file on: the file stays", async () => {
	const { server, d, note, feed, gone } = await device();
	server.renameNote(note, "moved/a.md", false);
	await feed();
	// Its folder goes back: the file first, its id after it.
	await d.app.vault.createFolder("dir");
	await d.engine.renameInVault(d.file("moved/a.md"), "moved/a.md", PATH);
	d.app.vault.rename = async () => {
		d.map.rename("moved/a.md", PATH);
		throw new Error("ENOENT: moved/a.md");
	};
	await gone(PATH, note.seq);
	await tick(60);
	const out = { files: Object.fromEntries(d.disk), at: d.map.pathForId(note.id) };
	await d.end();
	expect(out).toEqual({ files: { [PATH]: TEXT }, at: PATH });
});

test("the file at the old path is another note's, on its way: each note keeps its own", async () => {
	const other = "# Other\n\nKeep me.\n";
	const { server, d, notes, gone } = await device({ [PATH]: TEXT, "dir/b.md": other });
	const [a, b] = notes as [(typeof notes)[number], (typeof notes)[number]];
	// Both ids are ahead of their files. The first note was at dir/b.md in between.
	server.renameNote(b, "up/b.md", false);
	server.renameNote(a, "dir/b.md", false);
	const between = a.seq;
	server.renameNote(a, "dir2/a.md", false);
	for (const n of notes) {
		const from = n === a ? PATH : "dir/b.md";
		d.engine.followingFiles.set(n.id, d.file(from));
		d.map.rename(from, n.path);
		d.engine.renamePath(from, n.path, "remote");
	}
	await gone("dir/b.md", between, a);
	d.engine.settleFilesSoon();
	await waitFor(() => d.disk.has("dir2/a.md") && d.disk.has("up/b.md"), "both files in place");
	await tick(60);
	const files = Object.fromEntries(d.disk);
	await d.end();
	expect(files).toEqual({ "dir2/a.md": TEXT, "up/b.md": other });
});

test("a real delete, newer than the note's row, still removes the file", async () => {
	const { server, d, note, feed, gone } = await device();
	server.edit(note, 2, " THEIRS");
	await feed();
	server.remove(note, false);
	await gone(PATH, note.seq);
	await tick(60);
	const files = [...d.disk.keys()];
	await d.end();
	expect(files).toEqual([]);
});

test("moved into the old folder name after the folder's rename: it goes there", async () => {
	const { server, d, notes } = await device({ "dir/a.md": TEXT, "dir/b.md": TEXT });
	const [a, b] = notes as [(typeof notes)[number], (typeof notes)[number]];
	expect(server.renameFolder("dir", "moved", false)).toBe(true);
	server.renameNote(b, "dir/b.md", false);
	server.edit(a, 2, " THEIRS"); // the manifest is newer than both moves
	await d.catchUp();
	await tick(100);
	const at = [a, b].map((n) => d.map.pathForId(n.id));
	const files = [...d.disk.keys()].sort();
	await d.end();
	expect({ at, files }).toEqual({
		at: ["moved/a.md", "dir/b.md"],
		files: ["dir/b.md", "moved/a.md"],
	});
});

for (const newer of [true, false])
	test(`a row waits for the note's create, the note moves on: ${newer ? "dropped" : "applied where the note is"}`, async () => {
		const { server, d, note, feed } = await device();
		d.engine.beginCreate(PATH);
		d.disk.set(PATH, `${TEXT}MINE\n`); // what the create sends
		server.edit(note, 2, " THEIRS");
		await feed();
		expect(d.disk.get(PATH)).toContain("MINE"); // parked
		if (newer) {
			server.renameNote(note, "moved/a.md", false);
			await feed();
			await tick(60);
			d.disk.set("moved/a.md", "the newest text\n");
		} else expect(d.rename(PATH, "moved/a.md")).toBe(true);
		await d.engine.endCreate(PATH);
		await tick(60);
		const files = Object.fromEntries(d.disk);
		await d.end();
		expect(files[PATH]).toBeUndefined();
		if (newer) expect(files["moved/a.md"]).toBe("the newest text\n");
		else expect(files["moved/a.md"]).toContain("THEIRS");
	});

/** The feed's delete row can name a path the note has left (#630). */
const B = "dir/b.md";
const deletedAt = (server: Awaited<ReturnType<typeof device>>["server"], n: any, path: string) => {
	server.remove(n, false);
	return { ...server.row(n), path };
};

for (const how of ["here", "there"] as const)
	test(`deleted at the old path in the feed, renamed ${how}: the file goes where it is`, async () => {
		const { server, d, note, feed } = await device();
		if (how === "here") {
			await d.connect(false);
			expect(d.rename(PATH, B)).toBe(true);
		} else {
			server.renameNote(note, B, false);
			await feed();
		}
		await tick(60);
		expect([...d.disk.keys()]).toEqual([B]);
		const applied = await d.engine.applyOp(deletedAt(server, note, PATH));
		await tick(60);
		const out = { applied, files: [...d.disk.keys()], at: d.map.pathForId(note.id) };
		const fenced = d.reg.deletedAtSeq(note.id);
		await d.end();
		expect(out).toEqual({ applied: true, files: [], at: null });
		expect(fenced).toBe(note.seq);
	});

test("deleted at the old path in the feed, with an unsent edit: a copy has the edit", async () => {
	const { server, d, note } = await device();
	await d.connect(false);
	expect(d.rename(PATH, B)).toBe(true);
	await tick(60);
	d.save(B, `${TEXT}MINE\n`);
	await tick(60);
	await d.engine.applyOp(deletedAt(server, note, PATH));
	await tick(60);
	const files = Object.fromEntries(d.disk);
	await d.end();
	expect(files[B]).toBeUndefined();
	expect(Object.values(files)).toEqual([`${TEXT}MINE\n`]);
});

for (const known of [true, false])
	test(`another note took the deleted note's name: its file stays, deleted one known here ${known}`, async () => {
		const other = "# Other\n\nKeep me.\n";
		const { server, d, notes, note, feed } = await device({ [PATH]: TEXT, "dir/c.md": other });
		const second = notes[1] as (typeof notes)[number];
		if (known) {
			server.renameNote(note, B, false);
			await feed();
		} else {
			server.remove(note, false);
			await feed();
		}
		server.renameNote(second, PATH, false);
		await feed(second);
		await tick(60);
		expect(d.disk.get(PATH)).toBe(other);
		await d.engine.applyOp(deletedAt(server, note, PATH));
		await tick(60);
		const out = { files: Object.fromEntries(d.disk), at: d.map.pathForId(second.id) };
		await d.end();
		expect(out).toEqual({ files: { [PATH]: other }, at: PATH });
	});

test("a delete row older than the note's own row: the file stays", async () => {
	const { server, d, note, feed } = await device();
	const row = deletedAt(server, note, PATH);
	note.deleted = false; // restored
	server.renameNote(note, B, false);
	await feed();
	await d.engine.applyOp(row);
	await tick(60);
	const files = Object.fromEntries(d.disk);
	await d.end();
	expect(files).toEqual({ [B]: TEXT });
});
