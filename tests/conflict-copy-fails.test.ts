/** An open note conflicts with its loaded doc, and the conflict copy cannot be
 *  written for a while (#895). No text leaves the note until the copy is there. */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const PATH = "dir/a.md";
const MOVED = "dir/b.md";
const TEXT = "# Plan\n\nThe meeting is on Monday at the office.\n";
let runs = 0;

/** The other device's edit is in this device's doc. Loaded before that, the editor
 *  sends its text and the two merge: no conflict, and no copy to write. */
const theirsIsHere = (d: any, id: string) =>
	waitFor(async () => (await d.reg.projectedText(id)).includes("THEIRS"), "their edit", SOON_MS);
setDefaultTimeout(60_000); // a try comes every 3 s, and CI is slow
/** Longer than the wait between two tries: on a busy machine the first can miss. */
const SOON_MS = 12_000;

/** `saved`: Obsidian saves the typing while the copy fails. `closed`: the note is
 *  closed while it fails. `also`: what else happens to it in that time. */
async function run(o: {
	saved: boolean;
	closed: boolean;
	typeOn?: boolean;
	/** The note is open in a second pane, which closes or opens meanwhile. */
	split?: "closes" | "opens";
	also?: "renamed" | "deleted";
}) {
	const server = makeServer(`copy-fails${++runs}`, { [PATH]: TEXT });
	const first = await movingDevice(server, () => 1);
	await tick(60);
	const d = await first.restart(false);
	const editors = openEditors(d as any);
	d.editors.moved = editors.moved;
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];

	const trashed: unknown[] = [];
	const { trashFile } = d.app.fileManager;
	d.app.fileManager.trashFile = async (f: any) => {
		trashed.push(d.disk.get(f.path));
		return trashFile(f);
	};

	let failing = true;
	let failed = 0;
	const { create } = d.app.vault;
	d.app.vault.create = async (path: string, text: string) => {
		if (failing && path !== PATH && path !== MOVED) {
			failed++;
			throw new Error("ENOSPC: no space left on device");
		}
		return create(path, text);
	};

	let load!: () => void;
	const held = new Promise<void>((done) => (load = done));
	const real = d.reg.residentText.bind(d.reg);
	d.reg.residentText = (id: string) => {
		const { text, ready } = real(id);
		return { text, ready: held.then(() => ready) };
	};
	const pane = editors.open(PATH);
	const second = o.split === "closes" ? editors.open(PATH) : null;
	pane.type(TEXT.indexOf("The meeting"), "MINE", TEXT.length - 1); // typed over the line
	server.edit(note, 2, " THEIRS");
	await d.connect(true);
	await theirsIsHere(d, note.id);
	load();
	await waitFor(() => failed > 0, "the copy fails", SOON_MS);
	await tick(60);
	second?.close();
	const late = o.split === "opens" ? editors.open(PATH) : null;
	await tick(60);
	if (o.typeOn) pane.type(pane.text().length, "More.\n");
	if (o.saved) pane.save();
	if (o.closed) pane.close();
	if (o.also === "renamed") expect(d.rename(PATH, MOVED)).toBe(true);
	if (o.also === "deleted") {
		// Obsidian closes the editor of a file that goes.
		d.editors.gone = () => pane.close();
		server.remove(note, true, "other");
	}
	await tick(100);
	const during = { note: server.text(note), files: [...d.disk.values()].join("\n---\n") };

	failing = false;
	if (o.closed) await d.connect(true);
	const all = () => [...d.disk.values()].join("\n---\n");
	const done = () => all().includes("THEIRS") && all().includes("MINE");
	await waitFor(done, "both texts on disk", 15000).catch(() => {});
	await tick(200);
	if (!o.closed) pane.close();
	late?.close();
	await tick(100);
	const out = {
		during,
		note: server.text(note),
		files: all(),
		trash: JSON.stringify(trashed),
		count: d.disk.size,
		live: pane.text(),
	};
	editors.end();
	await d.end();
	return out;
}

for (const saved of [false, true])
	for (const closed of [false, true])
		for (const typeOn of [false, true])
			test(`saved ${saved}, closed ${closed}, typed on ${typeOn}`, async () => {
				const out = await run({ saved, closed, typeOn });
				expect(out.during.note).toContain("THEIRS");
				if (closed) expect(out.during.files).toContain("MINE");
				expect(out.note).toContain("THEIRS");
				expect(out.files).toContain("THEIRS");
				expect(out.files).toContain("MINE");
				if (typeOn) expect(out.files).toContain("More.");
				expect(out.count).toBeLessThanOrEqual(2);
			});

for (const saved of [false, true]) {
	test(`renamed while the copy fails, saved ${saved}`, async () => {
		const out = await run({ saved, closed: false, also: "renamed" });
		expect(out.note).toContain("THEIRS");
		expect(out.files).toContain("THEIRS");
		expect(out.files).toContain("MINE");
		expect(out.count).toBeLessThanOrEqual(2);
	});
}

test("saved, then deleted by another device while the copy fails: the typing is kept", async () => {
	const out = await run({ saved: true, closed: false, also: "deleted" });
	expect(out.files + out.trash).toContain("MINE");
});

for (const split of ["closes", "opens"] as const)
	for (const closed of [false, true])
		test(`split, the other pane ${split} while the copy fails, closed ${closed}`, async () => {
			const out = await run({ saved: true, closed, typeOn: true, split });
			expect(out.note).toContain("THEIRS");
			expect(out.files).toContain("THEIRS");
			expect(out.files).toContain("MINE");
			expect(out.files).toContain("More.");
		});

/** One open note in conflict, its copy written by `create`. */
async function conflicted(
	create: (real: () => Promise<unknown>) => Promise<unknown>,
	otherFirst = false,
) {
	const server = makeServer(`copy-slow${++runs}`, { [PATH]: TEXT });
	const first = await movingDevice(server, () => 1);
	await tick(60);
	const d = await first.restart(false);
	const editors = openEditors(d as any);
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	const { create: write } = d.app.vault;
	d.app.vault.create = (path: string, text: string) =>
		path === PATH ? write(path, text) : create(() => write(path, text));
	d.engine.copyLimitMs = 1000;
	let load!: () => void;
	const held = new Promise<void>((done) => (load = done));
	const real = d.reg.residentText.bind(d.reg);
	d.reg.residentText = (id: string) => {
		const { text, ready } = real(id);
		return { text, ready: held.then(() => ready) };
	};
	const other = otherFirst ? editors.open(PATH) : null;
	const pane = editors.open(PATH);
	pane.type(TEXT.indexOf("The meeting"), "MINE", TEXT.length - 1);
	server.edit(note, 2, " THEIRS");
	await d.connect(true);
	await theirsIsHere(d, note.id);
	load();
	const copies = () => [...d.disk].filter(([p]) => p !== PATH).map(([, text]) => text);
	const end = async () => {
		editors.end();
		await d.end();
	};
	return { server, d, editors, note, pane, other, copies, end };
}

test("a copy write that never ends: tried again, and the note goes live", async () => {
	let calls = 0;
	const w = await conflicted((real) => (++calls === 1 ? new Promise(() => {}) : real()));
	await waitFor(() => calls > 0, "the write that hangs", SOON_MS);
	w.pane.close();
	const again = w.editors.open(PATH);
	await waitFor(() => again.isLive(), "the reopened note is live", 15000);
	const files = () => [...w.d.disk.values()].join("\n");
	await waitFor(() => files().includes("THEIRS"), "their text in the file", 5000);
	const now = files();
	again.close();
	await w.end();
	expect(now).toContain("MINE");
});

test("typed over and over while the copy is written: one copy, with the last text", async () => {
	const w = await conflicted(async (real) => {
		await tick(80);
		return real();
	});
	const { process } = w.d.app.vault;
	w.d.app.vault.process = async (f: any, fn: any) => {
		if (f.path !== PATH) await tick(80);
		return process(f, fn);
	};
	const from = w.pane.text().length;
	for (let i = 0; i < 25; i++) {
		w.pane.type(from, i === 24 ? "Last." : `word${i}`, w.pane.text().length);
		await tick(20);
	}
	await waitFor(() => w.pane.isLive(), "live", 15000);
	const copies = w.copies();
	await w.end();
	expect(copies).toHaveLength(1);
	expect(copies[0]).toContain("MINE");
	expect(copies[0]).toContain("Last.");
});

test("the texts are the same again at the next try: no copy", async () => {
	let failing = true;
	let failed = 0;
	const w = await conflicted(async (real) => {
		if (!failing) return real();
		failed++;
		throw new Error("ENOSPC: no space left on device");
	});
	await waitFor(() => failed > 0, "the copy fails", SOON_MS);
	w.pane.type(0, w.server.text(w.note), w.pane.text().length);
	failing = false;
	await waitFor(() => w.pane.isLive(), "live", 15000);
	const copies = w.copies();
	await w.end();
	expect(copies).toEqual([]);
});

/** Two panes stay open while the copy fails, and Obsidian saves both. `first`: the
 *  pane opened first; `saves`: the one whose save comes first. */
for (const first of ["typed", "other"] as const)
	for (const saves of ["typed", "other"] as const)
		for (const typeOn of [false, true])
			test(`both panes open: ${first} opened first, ${saves} saves first, typed on ${typeOn}`, async () => {
				let failing = true;
				let failed = 0;
				const w = await conflicted(async (real) => {
					if (!failing) return real();
					failed++;
					throw new Error("ENOSPC: no space left on device");
				}, first === "other");
				const other = w.other ?? w.editors.open(PATH);
				await waitFor(() => failed > 0, "the copy fails", SOON_MS);
				await tick(60);
				const order = saves === "typed" ? [w.pane, other] : [other, w.pane];
				for (const p of order) {
					p.save();
					await tick(100);
				}
				if (typeOn) {
					other.type(other.text().length, "More.\n");
					other.save();
					await tick(100);
				}
				await tick(200);
				expect(w.server.text(w.note)).toContain("THEIRS");
				failing = false;
				await waitFor(() => w.pane.isLive() && other.isLive(), "both live", 15000);
				await waitFor(() => w.copies().length > 0, "the copy", 15000);
				await tick(200);
				w.pane.close();
				other.close();
				await tick(100);
				const files = [...w.d.disk.values()].join("\n");
				const count = w.d.disk.size;
				await w.end();
				expect(w.server.text(w.note)).toContain("THEIRS");
				expect(files).toContain("THEIRS");
				expect(files).toContain("MINE");
				if (typeOn) expect(files).toContain("More.");
				expect(count).toBeLessThanOrEqual(typeOn ? 3 : 2);
			});
