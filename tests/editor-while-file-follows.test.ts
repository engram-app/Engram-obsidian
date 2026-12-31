/** Another device renamed a note: here the id is at the new path at once, and the
 *  file follows after some disk calls. An editor open on that file, or opened just
 *  then, is still the note's (#975): asked by the old path, it got an id of its own
 *  and an empty doc, and an edit in the file counted as kept while no doc had it. */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Day\n\nfirst line here\n\nlast line here\n";
const MINE = TEXT.replace("first line here", "first line here MINE");
const [A, B] = ["dir/a.md", "moved/b.md"];
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

/** Hold one vault call for file `A`, until `go`. */
function hold(d: any, name: "cachedRead" | "rename") {
	const call = d.app.vault[name];
	let go = () => {};
	const gate = new Promise<void>((done) => {
		go = done;
	});
	const held = { waiting: 0, go };
	d.app.vault[name] = async (f: { path: string }, ...rest: unknown[]) => {
		if (f.path === A) {
			held.waiting++;
			await gate;
		}
		return call(f, ...rest);
	};
	return held;
}

/** `offline`: the file got an edit that only it has. The rename of the file is held. */
async function start(offline: boolean) {
	const server = makeServer(`follow${++runs}`, { [A]: TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	const first = await movingDevice(server, () => 1);
	await tick(60);
	if (offline) {
		await first.connect(false);
		first.save(A, MINE, false);
	}
	const d = await first.restart(false);
	const editors = openEditors(d as any);
	d.editors.moved = editors.moved;
	const rename = hold(d, "rename");
	const idMoves = async () => {
		server.renameNote(note, B, true);
		await waitFor(() => rename.waiting > 0, "the file is about to move", 5000);
		expect({ id: d.map.get(B), file: d.disk.has(A) }).toEqual({ id: note.id, file: true });
	};
	const end = async (pane: ReturnType<typeof editors.open>) => {
		rename.go();
		await waitFor(() => d.disk.has(B), "the file moved", 5000);
		await waitFor(() => server.text(note) === MINE, "sent", 3000).catch(() => {});
		await tick(100);
		pane.close();
		await tick(100);
		const out = {
			server: server.text(note),
			files: Object.fromEntries(d.disk),
			ids: d.map.toJSON(),
			notes: server.notes.size,
		};
		editors.end();
		await d.end();
		expect(out).toEqual({
			server: MINE,
			files: { [B]: MINE },
			ids: { [B]: note.id },
			notes: 1,
		});
	};
	return { d, editors, idMoves, end };
}

test("the note is renamed while an opening editor reads the file's edit", async () => {
	const { d, editors, idMoves, end } = await start(true);
	const read = hold(d, "cachedRead");
	const pane = editors.open(A);
	await waitFor(() => read.waiting > 0, "the file is being read", 5000);
	void d.connect(true);
	await idMoves();
	read.go();
	await waitFor(() => pane.isLive(), "the editor is live", 5000);
	expect(pane.text()).toBe(MINE);
	await end(pane);
});

test("a note is opened while its file has not followed yet: the file's edit stays", async () => {
	const { d, editors, idMoves, end } = await start(true);
	void d.connect(true);
	await idMoves();
	const pane = editors.open(A);
	await waitFor(() => pane.isLive(), "the editor is live", 5000);
	expect(pane.text()).toBe(MINE);
	await end(pane);
});

test("typing while the file has not followed yet goes into the note", async () => {
	const { d, editors, idMoves, end } = await start(false);
	await d.connect(true);
	const pane = editors.open(A);
	await waitFor(() => pane.isLive(), "the editor is live", 5000);
	await idMoves();
	pane.type(TEXT.indexOf("first line here") + 15, " MINE");
	await tick(30);
	expect(pane.text()).toBe(MINE);
	await end(pane);
});
