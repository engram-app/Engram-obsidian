/** News of a deleted or moved note that comes late, at a path another note has
 *  since taken, or before the note's file got there (#865, #902). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const PATH = "dir/a.md";
const TEXT = "# Trip\n\nBook the train.\n";
let runs = 0;
setDefaultTimeout(30_000);

async function device(files: Record<string, string>, ms = 1) {
	const server = makeServer(`review${++runs}`, files);
	const d: any = await movingDevice(server, () => ms);
	await tick(60);
	const gone = (id: string, path: string, seq: number) =>
		d.engine.handleStreamEvent({
			event_type: "delete",
			kind: "note",
			id,
			path,
			seq,
			timestamp: Date.now(),
		});
	return { server, d, gone, notes: [...server.notes.values()] as any[] };
}

// Finding 1. `hold`: where the first create waits.
for (const hold of ["before", "after"] as const)
	test(`deleted while its file is created (${hold}), another note made there: that note's file stays`, async () => {
		const { server, d, gone } = await device({ "old.md": TEXT }, 3);
		await d.connect(false);
		const make = (id: string, text: string) => {
			server.create(id, PATH);
			const n = server.notes.get(id) as any;
			server.edit(n, 0, text);
			return n;
		};
		const a = make("note-a", "first note");
		let go!: () => void;
		const held = new Promise<void>((r) => (go = r));
		let first = true;
		let reached = false;
		const { create } = d.app.vault;
		d.app.vault.create = async (...x: unknown[]) => {
			const mine = first;
			first = false;
			const wait = async () => {
				reached = true;
				await held;
			};
			if (mine && hold === "before") await wait();
			const made = await create(...x);
			if (mine && hold === "after") await wait();
			return made;
		};
		const wrote = d.engine.applyOp(server.row(a));
		await waitFor(() => reached, "the create is on its way", 5000);
		server.remove(a, false);
		await gone(a.id, PATH, a.seq);
		const b = make("note-b", "second note");
		if (hold === "before") {
			go();
			await tick(4);
		}
		await d.engine.applyOp(server.row(b));
		go();
		await wrote;
		await tick(100);
		const files = Object.fromEntries(d.disk) as Record<string, string>;
		const known = { id: d.map.get(PATH), row: !!d.engine.syncState.get(PATH)?.hash };
		await d.end();
		expect(files[PATH]).toBe("second note");
		expect(known).toEqual({ id: "note-b", row: true });
		if (hold === "before") expect(Object.keys(files).sort()).toEqual([PATH, "old.md"]);
	});

// Finding 2
test("a late delete of a note's old path, where another note lives now: that file stays", async () => {
	const { server, d, gone, notes } = await device({ [PATH]: TEXT, "x.md": "other note\n" });
	const [a, x] = notes;
	server.renameNote(a, "b.md", false);
	const away = a.seq;
	await d.engine.applyOp(server.row(a));
	server.renameNote(x, PATH, false);
	await d.engine.applyOp(server.row(x));
	await gone(a.id, PATH, away);
	await tick(60);
	const files = Object.fromEntries(d.disk);
	await d.end();
	expect(files).toEqual({ "b.md": TEXT, [PATH]: "other note\n" });
});

// Finding 3
test("a change waits for the create, the note is deleted: it does not come back", async () => {
	const { server, d, gone, notes } = await device({ [PATH]: TEXT });
	const [note] = notes;
	d.engine.beginCreate(PATH);
	d.disk.set(PATH, `${TEXT}MINE\n`);
	server.edit(note, 2, " THEIRS");
	await d.engine.applyOp(server.row(note)); // parked
	server.remove(note, false);
	await gone(note.id, PATH, note.seq);
	await d.engine.endCreate(PATH);
	await tick(60);
	const text = d.disk.get(PATH);
	await d.end();
	expect(text).toBeUndefined();
});

// Finding 4
for (const wait of [0, 1, 3, 6, 10, 15, 25])
	test(`deleted at its new path ${wait} ms into its file's move there: no file`, async () => {
		const { server, d, gone, notes } = await device({ [PATH]: TEXT }, 3);
		const [note] = notes;
		server.renameNote(note, "moved/b.md", false);
		const moved = d.engine.applyOp(server.row(note));
		await tick(wait);
		server.remove(note, false);
		await gone(note.id, "moved/b.md", note.seq);
		await moved;
		await tick(60);
		const files = [...d.disk.keys()];
		await d.end();
		expect(files).toEqual([]);
	});

test("the same, with an unsent edit in the file: the edit is in a copy", async () => {
	const { server, d, gone, notes } = await device({ [PATH]: TEXT }, 3);
	const [note] = notes;
	await d.connect(false);
	d.disk.set(PATH, `${TEXT}MINE\n`);
	server.renameNote(note, "moved/b.md", false);
	const moved = d.engine.applyOp(server.row(note));
	await tick(1);
	server.remove(note, false);
	await gone(note.id, "moved/b.md", note.seq);
	await moved;
	// A fixed wait was too short on a busy machine, about 1 run in 80.
	await waitFor(() => !d.disk.has("moved/b.md"), "the old file is gone");
	await tick(20);
	const files = Object.fromEntries(d.disk) as Record<string, string>;
	await d.end();
	expect(files["moved/b.md"]).toBeUndefined();
	expect(files[PATH]).toBeUndefined();
	expect(Object.values(files)).toEqual([`${TEXT}MINE\n`]);
});

for (const ms of [1, 2, 4, 7])
	for (const wait of [0, 2, 5, 9, 14, 20])
		test(`a new note comes ${wait} ms after the late create goes on (disk ${ms} ms): it is whole`, async () => {
			const { server, d, gone } = await device({ "old.md": TEXT }, ms);
			await d.connect(false);
			const make = (id: string, text: string) => {
				server.create(id, PATH);
				const n = server.notes.get(id) as any;
				server.edit(n, 0, text);
				return n;
			};
			const a = make("note-a", "first note");
			let go!: () => void;
			const held = new Promise<void>((r) => (go = r));
			let reached = false;
			const { create } = d.app.vault;
			d.app.vault.create = async (...x: unknown[]) => {
				if (!reached) {
					reached = true;
					await held;
				}
				return create(...x);
			};
			const wrote = d.engine.applyOp(server.row(a));
			await waitFor(() => reached, "the create is on its way", 5000);
			server.remove(a, false);
			await gone(a.id, PATH, a.seq);
			const b = make("note-b", "second note");
			go();
			if (wait) await tick(wait);
			await d.engine.applyOp(server.row(b));
			await wrote;
			await tick(80);
			const files = Object.fromEntries(d.disk) as Record<string, string>;
			const known = { id: d.map.get(PATH), row: !!d.engine.syncState.get(PATH)?.hash };
			await d.end();
			expect(files).toEqual({ [PATH]: "second note", "old.md": TEXT });
			expect(known).toEqual({ id: "note-b", row: true });
		});
