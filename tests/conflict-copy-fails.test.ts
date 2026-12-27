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
setDefaultTimeout(30_000); // a try comes every 3 s, and CI is slow

/** `saved`: Obsidian saves the typing while the copy fails. `closed`: the note is
 *  closed while it fails. `also`: what else happens to it in that time. */
async function run(o: {
	saved: boolean;
	closed: boolean;
	typeOn?: boolean;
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
	pane.type(TEXT.indexOf("The meeting"), "MINE", TEXT.length - 1); // typed over the line
	server.edit(note, 2, " THEIRS");
	await d.connect(true);
	await waitFor(() => server.text(note).includes("THEIRS"), "their edit", 3000);
	await tick(60);
	load();
	await waitFor(() => failed > 0, "the copy fails", 3000);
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
