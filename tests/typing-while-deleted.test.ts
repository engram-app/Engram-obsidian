/** Another device deletes a note that is open here. What was typed since Obsidian's
 *  last save (it saves 2 s after a change) is only in the editor, and goes with it:
 *  Obsidian does not save a deleted file. So it has to be in a copy first (#977). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const PATH = "dir/a.md";
const TEXT = "# Trip\n\nBook the train.\n";
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

async function openNote() {
	const server = makeServer(`typed-del${++runs}`, { [PATH]: TEXT });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	const editors = openEditors(d);
	const pane = editors.open(PATH);
	d.editors.gone = () => pane.close();
	const type = (word: string) => pane.type(pane.text().length, word);
	const live = () => waitFor(() => pane.isLive(), "the editor is live", 5000);
	/** What is left once the note's file is gone. */
	const left = async () => {
		await waitFor(() => !d.disk.has(PATH), "the file is taken away", 5000);
		await tick(60);
		const files = [...d.disk.values()] as string[];
		editors.end();
		await d.end();
		return files;
	};
	return { server, d, note, type, live, left };
}

test("typed offline and not saved, then a delete comes: the typing is in a copy", async () => {
	const o = await openNote();
	await o.live();
	await o.d.connect(false);
	o.type("MINE\n");
	o.server.remove(o.note, false);
	await o.d.connect(true);
	expect(await o.left()).toEqual([`${TEXT}MINE\n`]);
});

test("the same, and the delete is found by comparing with the server's list", async () => {
	const o = await openNote();
	await o.live();
	await o.d.connect(false);
	o.type("MINE\n");
	o.server.remove(o.note, false);
	const { engine } = o.d;
	await engine.reconcileFromManifest(o.server.manifest(), engine.authGeneration);
	expect(await o.left()).toEqual([`${TEXT}MINE\n`]);
});

test("typed before the editor is live: the typing is in a copy", async () => {
	const o = await openNote();
	o.type("MINE\n");
	o.server.remove(o.note, true);
	expect((await o.left()).join()).toContain("MINE");
});

test("typed after the file was judged, before it is taken away: the typing is in a copy", async () => {
	const o = await openNote();
	await o.live();
	const remove = o.d.engine.applyRemoteRemoval.bind(o.d.engine);
	o.d.engine.applyRemoteRemoval = async (...a: unknown[]) => {
		o.type("MINE\n");
		return remove(...a);
	};
	o.server.remove(o.note, true);
	expect(await o.left()).toEqual([`${TEXT}MINE\n`]);
});

test("two messages of the delete, handled at once: one copy", async () => {
	const o = await openNote();
	await o.live();
	const { engine } = o.d;
	const remove = engine.applyRemoteRemoval.bind(engine);
	let both!: () => void;
	const here = new Promise<void>((done) => (both = done));
	let asked = 0;
	engine.applyRemoteRemoval = async (...a: unknown[]) => {
		if (++asked === 2) {
			o.type("MINE\n");
			both();
		}
		await here;
		return remove(...a);
	};
	o.server.remove(o.note, true);
	void engine.applyOp(o.server.row(o.note)).catch(() => {}); // the second finds no file
	expect(await o.left()).toEqual([`${TEXT}MINE\n`]);
	expect(asked).toBe(2);
});

test("the server has what was typed: no copy", async () => {
	const o = await openNote();
	await o.live();
	o.type("MINE\n");
	await waitFor(() => o.server.text(o.note).includes("MINE"), "the server has it", 5000);
	await tick(60);
	o.server.remove(o.note, true);
	expect(await o.left()).toEqual([]);
});

test("open and nothing typed: no copy", async () => {
	const o = await openNote();
	await o.live();
	o.server.remove(o.note, true);
	expect(await o.left()).toEqual([]);
});
