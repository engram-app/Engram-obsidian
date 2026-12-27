/** A note's text is being written to a new file when another device deletes the
 *  note. The delete finds no file, or trashes the old one: the write must not
 *  leave one behind (#902). */
import { expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const PATH = "dir/a.md";
const TEXT = "# Trip\n\nBook the train.\n";
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

/** The feed writes the note's file, which stops `when` the vault creates it. The
 *  note is deleted there, then the write goes on. */
async function run(when: "before" | "after", then?: (d: any) => void) {
	const server = makeServer(`del-write${++runs}`, { "old.md": TEXT });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const old = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	await d.connect(false); // only the feed below brings the new note
	server.create("new-note", PATH);
	const note = server.notes.get("new-note") as typeof old;
	Y.applyUpdate(note.doc, Y.encodeStateAsUpdate(old.doc));
	const row = server.row(note);

	let go!: () => void;
	const held = new Promise<void>((done) => (go = done));
	let reached = false;
	const stop = async () => {
		if (reached) return;
		reached = true;
		await held;
	};
	if (when === "before") {
		const text = d.engine.textForWrite.bind(d.engine);
		d.engine.textForWrite = async (...a: unknown[]) => {
			const out = await text(...a);
			await stop();
			return out;
		};
	} else {
		const { create } = d.app.vault;
		d.app.vault.create = async (...a: unknown[]) => {
			await stop();
			const made = await create(...a);
			then?.(d);
			return made;
		};
	}
	const wrote = d.engine.applyOp(row);
	await waitFor(() => reached, "the write is on its way", 5000);
	server.remove(note, false);
	await d.engine.handleStreamEvent({
		event_type: "delete",
		kind: "note",
		id: note.id,
		path: PATH,
		seq: note.seq,
		timestamp: Date.now(),
	});
	go();
	await wrote;
	await tick(60);
	d.disk.delete("old.md");
	const out = { files: Object.fromEntries(d.disk), row: d.engine.syncState.has(PATH) };
	await d.end();
	return out;
}

for (const when of ["before", "after"] as const)
	test(`deleted ${when === "before" ? "right before" : "while"} the file is created: no file, no row`, async () => {
		expect(await run(when)).toEqual({ files: {}, row: false });
	});

test("typed into the new file before it is taken away: in a copy", async () => {
	const { files } = await run("after", (d) => d.disk.set(PATH, `${TEXT}MINE\n`));
	expect(files[PATH]).toBeUndefined();
	expect(Object.values(files)).toEqual([`${TEXT}MINE\n`]);
});

test("deleted while its file is being updated: no file and no copy of the old text", async () => {
	const server = makeServer(`del-write${++runs}`, { [PATH]: TEXT });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];

	let go!: () => void;
	const held = new Promise<void>((done) => (go = done));
	let reached = false;
	const takeIn = d.engine.takeInUnseen.bind(d.engine);
	d.engine.takeInUnseen = async (...a: unknown[]) => {
		const next = await takeIn(...a); // the file's old text is read and judged
		reached = true;
		await held;
		return next;
	};
	server.edit(note, 2, " THEIRS"); // live: this device writes it to the file
	await waitFor(() => reached, "the write is on its way", 5000);
	server.remove(note, false); // the event below is the only one
	await d.engine.handleStreamEvent({
		event_type: "delete",
		kind: "note",
		id: note.id,
		path: PATH,
		seq: note.seq,
		timestamp: Date.now(),
	});
	go();
	await tick(200);
	expect([...d.disk.keys()]).toEqual([]);
	await d.end();
});

/** The delete reads the file's old text. Before it judges that, `lands` changes
 *  the file. */
async function deleteReadsOldText(lands: (d: any, theirs: () => Promise<void>) => Promise<void>) {
	const server = makeServer(`del-write${++runs}`, { [PATH]: TEXT });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	let go!: () => void;
	const held = new Promise<void>((done) => (go = done));
	let reached = false;
	const takeIn = d.engine.takeInUnseen.bind(d.engine);
	d.engine.takeInUnseen = async (...a: unknown[]) => {
		const next = await takeIn(...a);
		reached = true;
		await held;
		return next;
	};
	server.edit(note, 2, " THEIRS");
	await waitFor(() => reached, "the write is on its way", 5000);

	const judge = d.engine.shouldKeepDriftCopy.bind(d.engine);
	let first = true;
	d.engine.shouldKeepDriftCopy = async (...a: unknown[]) => {
		if (first) {
			first = false;
			await lands(d, async () => {
				go();
				await waitFor(() => d.disk.get(PATH)?.includes("THEIRS"), "the write lands", 5000);
				await tick(40); // and its record
			});
		}
		return judge(...a);
	};
	server.remove(note, false);
	await d.engine.handleStreamEvent({
		event_type: "delete",
		kind: "note",
		id: note.id,
		path: PATH,
		seq: note.seq,
		timestamp: Date.now(),
	});
	go();
	await tick(200);
	const files = Object.fromEntries(d.disk) as Record<string, string>;
	await d.end();
	return files;
}

test("the server's own text lands while the delete judges the older text: no copy", async () => {
	expect(await deleteReadsOldText((_d, theirs) => theirs())).toEqual({});
});

test("the server's text lands, then the user types: the typing is in a copy", async () => {
	const files = await deleteReadsOldText(async (d, theirs) => {
		await theirs();
		d.disk.set(PATH, `${d.disk.get(PATH)}MINE\n`);
	});
	expect(files[PATH]).toBeUndefined();
	expect(Object.values(files).filter((text) => text.includes("MINE"))).toHaveLength(1);
});
