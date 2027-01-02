/** The user types in a loaded note and renames it before the engine is ready,
 *  so the rename waits in the gate journal (#897). Until it is applied the id
 *  map has the note at a path its file has left: nothing may be written there,
 *  and the typing is kept. */
import { expect, setDefaultTimeout, test } from "bun:test";
import { encodeStateAsUpdate } from "yjs";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Day\n\nfirst line here\n\nlast line here\n";
const OTHER = `${TEXT}\nOnly in the other note.\n`;
const typedIn = (text: string) => text.replace("first line here", "first line here MINE");
const MINE = typedIn(TEXT);
const [A, B, OLD] = ["dir/a.md", "dir/b.md", "dir/old.md"];
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

async function run(o: {
	/** The renames, in order, while the engine is not ready. */
	moves: [string, string][];
	theirs?: boolean;
	/** The editor is closed before the engine gets ready. */
	closed?: boolean;
	typed?: boolean;
	/** The join is done before the journal is replayed: main.ts starts both. */
	joinFirst?: boolean;
	/** The edits are in the other note. */
	inOther?: boolean;
}) {
	const server = makeServer(`waits${++runs}`, { [A]: TEXT, [B]: OTHER });
	const first = await movingDevice(server, () => 1);
	await tick(60);
	const d = await first.restart(false);
	const editors = openEditors(d as any);
	d.editors.moved = editors.moved;
	const [a, b] = [...server.notes.values()] as [any, any];
	d.engine.ready = false;
	const [note, path, text] = o.inOther ? [b, B, OTHER] : [a, A, TEXT];
	const pane = editors.open(path);
	await waitFor(() => pane.isLive(), "the note is loaded", 5000);
	if (o.typed !== false) pane.type(TEXT.indexOf("first line here") + 15, " MINE");
	for (const [from, to] of o.moves) {
		expect(d.rename(from, to)).toBe(true);
		await tick(5);
	}
	if (o.theirs) server.edit(note, 4, " THEIRS");
	if (o.closed) pane.close();
	await tick(20);
	d.engine.setReady();
	if (o.joinFirst) await d.connect(true);
	await d.engine.replayGateJournal();
	await d.connect(true); // nothing when it is
	const mine = o.typed === false ? text : typedIn(text);
	const want = o.theirs ? mine.replace("last line here", "last line here THEIRS") : mine;
	const at = () => d.disk.get(d.map.pathForId(note.id) ?? "");
	await waitFor(() => server.text(note) === want && at() === want, "settled", 8000).catch(
		() => {},
	);
	await tick(100);
	if (!o.closed) pane.close();
	await tick(100);
	const out = { a: server.text(a), b: server.text(b), files: Object.fromEntries(d.disk) };
	editors.end();
	await d.end();
	return { out, want };
}

const ORDERS: Record<string, { moves: [string, string][]; mine: string; other: string }> = {
	"renamed once": { moves: [[A, "dir/c.md"]], mine: "dir/c.md", other: B },
	"renamed twice": {
		moves: [
			[A, OLD],
			[OLD, "dir/c.md"],
		],
		mine: "dir/c.md",
		other: B,
	},
	"onto a name another note had": {
		moves: [
			[B, OLD],
			[A, B],
		],
		mine: B,
		other: OLD,
	},
	"two notes trade names": {
		moves: [
			[A, OLD],
			[B, A],
			[OLD, B],
		],
		mine: B,
		other: A,
	},
};

for (const [what, { moves, mine, other }] of Object.entries(ORDERS))
	for (const theirs of [false, true])
		for (const closed of [false, true])
			for (const typed of [true, false])
				for (const joinFirst of [true, false])
					test(`${what}: their edit ${theirs}, closed first ${closed}, typed ${typed}, join first ${joinFirst}`, async () => {
						const { out, want } = await run({
							moves,
							theirs,
							closed,
							typed,
							joinFirst,
						});
						const files = { [mine]: want, [other]: OTHER };
						expect(out).toEqual({ a: want, b: OTHER, files });
					});

for (const closed of [false, true])
	for (const joinFirst of [true, false])
		test(`two notes trade names, the edits are in the other one: closed first ${closed}, join first ${joinFirst}`, async () => {
			const { moves } = ORDERS["two notes trade names"] as (typeof ORDERS)[string];
			const { out, want } = await run({
				moves,
				theirs: true,
				closed,
				joinFirst,
				inOther: true,
			});
			expect(out).toEqual({ a: TEXT, b: want, files: { [A]: want, [B]: TEXT } });
		});

/** The note at B is typed in, the two notes trade names, and it is closed, all
 *  before the engine is ready. */
async function typedAndClosed(words: [string, string][]) {
	const { server, d, notes } = await gated({ [A]: TEXT, [B]: OTHER });
	const editors = openEditors(d as any);
	d.editors.moved = editors.moved;
	const pane = editors.open(B);
	await waitFor(() => pane.isLive(), "the note is loaded", 5000);
	for (const [after, word] of words) pane.type(pane.text().indexOf(after) + after.length, word);
	const typed = pane.text();
	for (const [from, to] of ORDERS["two notes trade names"]?.moves ?? []) {
		expect(d.rename(from, to)).toBe(true);
		await tick(5);
	}
	pane.close();
	await tick(20);
	const end = async () => {
		editors.end();
		await d.end();
	};
	return { server, d, note: notes[1], typed, end };
}

test("typed, closed, and the two sides mix in the doc: the typed text gets a copy", async () => {
	const { server, d, note, typed, end } = await typedAndClosed([
		["first line here", " MINE"],
		["last line here", " FIXED"],
	]);
	server.edit(note, 4, " FIXED"); // the same words on the other device
	d.engine.setReady();
	await d.engine.replayGateJournal();
	await d.connect(true);
	const copies = () => [...d.disk].filter(([p]) => p.includes("(conflict")).map(([, t]) => t);
	await waitFor(() => copies().length > 0, "a copy", 5000).catch(() => {});
	await tick(100);
	const got = copies();
	await end();
	expect(got).toEqual([typed]);
});

test("typed and closed: a second row for the note still has a base to merge from", async () => {
	const { d, note, typed, end } = await typedAndClosed([["first line here", " MINE"]]);
	const got: unknown[] = [];
	for (let i = 0; i < 2; i++) {
		await d.reg.destroy(note.id, false); // freed, as after each question
		got.push(await d.reg.mergeBaseOf(note.id, typed));
	}
	await end();
	expect(got).toEqual([OTHER, OTHER]);
});

test("renamed and then deleted while it waits, with an edit of theirs: the file does not come back", async () => {
	const server = makeServer(`waits${++runs}`, { [A]: TEXT });
	const first = await movingDevice(server, () => 1);
	await tick(60);
	const d = await first.restart(false);
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	d.engine.ready = false;
	expect(d.rename(A, B)).toBe(true);
	await tick(5);
	await d.app.fileManager.trashFile(d.file(B) as never);
	await tick(20);
	expect([...d.disk.keys()]).toEqual([]);
	d.engine.setReady();
	server.edit(note, 4, " THEIRS");
	const wrote: string[] = [];
	const { create } = d.app.vault;
	d.app.vault.create = (path: string, text: string) => {
		wrote.push(path);
		return create(path, text);
	};
	// The edit arrives before the journal is replayed.
	await d.reg.applyRemoteUpdate(note.id, encodeStateAsUpdate(note.doc)).catch(() => {});
	await d.engine.replayGateJournal();
	await tick(60);
	const left = [...d.disk.keys()];
	await d.end();
	expect({ wrote, left }).toEqual({ wrote: [], left: [] });
});

/** One device, restarted, with the engine not ready. */
async function gated(files: Record<string, string>) {
	const server = makeServer(`waits${++runs}`, files);
	const first = await movingDevice(server, () => 1);
	await tick(60);
	const d = await first.restart(false);
	d.engine.ready = false;
	return { server, d, notes: [...server.notes.values()] as any[] };
}

test("the held write hangs: later events still apply", async () => {
	const { server, d, notes } = await gated({ [A]: TEXT, [B]: OTHER });
	const [a, b] = notes;
	d.engine.heldWriteLimitMs = 50;
	expect(d.rename(A, "dir/c.md")).toBe(true);
	await tick(5);
	server.edit(a, 4, " THEIRS");
	await d.reg.applyRemoteUpdate(a.id, encodeStateAsUpdate(a.doc)).catch(() => {});
	const { process } = d.app.vault;
	let hung = 0;
	d.app.vault.process = (f: { path: string }, fn: unknown) => {
		if (f.path !== "dir/c.md") return process(f, fn);
		hung++;
		return new Promise(() => {});
	};
	d.engine.setReady();
	void d.engine.replayGateJournal();
	await waitFor(() => hung > 0, "the write hangs", 5000);
	expect(d.rename(B, OLD)).toBe(true);
	await waitFor(() => d.map.pathForId(b.id) === OLD, "the later rename", 5000);
	await d.end();
});

for (const typed of [true, false])
	test(`onto the name of a note deleted while it waits, typed ${typed}`, async () => {
		const { server, d, notes } = await gated({ [A]: TEXT, [B]: OTHER });
		const editors = openEditors(d as any);
		d.editors.moved = editors.moved;
		const pane = editors.open(A);
		await waitFor(() => pane.isLive(), "the note is loaded", 5000);
		if (typed) pane.type(TEXT.indexOf("first line here") + 15, " MINE");
		expect(d.rename(A, OLD)).toBe(true);
		await tick(5);
		await d.app.fileManager.trashFile(d.file(B) as never);
		await tick(5);
		expect(d.rename(OLD, B)).toBe(true);
		await tick(20);
		d.engine.setReady();
		await d.engine.replayGateJournal();
		await d.connect(true);
		const want = typed ? MINE : TEXT;
		const done = () => server.text(notes[0]) === want && notes[0].path === B;
		await waitFor(done, "settled", 8000).catch(() => {});
		await tick(100);
		pane.close();
		await tick(100);
		const out = {
			path: notes[0].path,
			gone: notes[1].deleted,
			files: Object.fromEntries(d.disk),
		};
		editors.end();
		await d.end();
		expect(out).toEqual({ path: B, gone: true, files: { [B]: want } });
	});

test("deleted while it waits, with an edit of theirs: the file does not come back", async () => {
	const { server, d, notes } = await gated({ [A]: TEXT });
	await d.app.fileManager.trashFile(d.file(A) as never);
	await tick(20);
	server.edit(notes[0], 4, " THEIRS");
	await d.reg.applyRemoteUpdate(notes[0].id, encodeStateAsUpdate(notes[0].doc)).catch(() => {});
	const early = [...d.disk.keys()];
	d.engine.setReady();
	await d.engine.replayGateJournal();
	await d.connect(true);
	await tick(200);
	const left = [...d.disk.keys()];
	await d.end();
	expect({ early, left }).toEqual({ early: [], left: [] });
});
