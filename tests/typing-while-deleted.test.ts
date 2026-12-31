/** Another device deletes a note that is open here. What was typed since Obsidian's
 *  last save (it saves 2 s after a change) is only in the editor, and goes with it:
 *  Obsidian does not save a deleted file. So it has to be in a copy first (#977). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { saveUnsaved } from "../src/crdt/live/obsidian-internals";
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
	return { server, d, note, pane, type, live, left };
}

/** The feed and the live event are both at the delete, and the typing comes then. */
async function twoDeletes(o: Awaited<ReturnType<typeof openNote>>) {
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
	await waitFor(() => asked === 2, "both came", 5000);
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
	await twoDeletes(o);
	expect(await o.left()).toEqual([`${TEXT}MINE\n`]);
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

/** Obsidian's save steps (read in its 1.12.7 app code), with a write that takes `ms`:
 *  `dirty` is cleared first, and a second save while one runs only asks for one more. */
function slowSave(d: any, pane: any, ms: number) {
	let last = pane.text();
	const view: any = { file: pane.view.file, dirty: false, saving: false };
	let again = false;
	view.save = async () => {
		view.dirty = false;
		const { path } = view.file;
		if (!d.disk.has(path)) return;
		if (view.saving) {
			again = true;
			return;
		}
		again = false;
		const text = pane.text();
		if (last === text) return;
		last = text;
		view.saving = true;
		try {
			await tick(ms);
			if (!d.disk.has(path)) throw new Error("ENOENT");
			d.disk.set(path, text);
			d.engine.handleModify(d.app.vault.getFileByPath(path));
		} finally {
			view.saving = false;
			if (again) void view.save().catch(() => {});
		}
	};
	const type = pane.type.bind(pane);
	pane.type = (...a: any[]) => {
		type(...a);
		view.dirty = true;
	};
	pane.view = view;
	return view;
}

for (const ms of [4, 15]) {
	test(`the editor is being saved when the file goes (${ms} ms): the typing is in a copy`, async () => {
		const o = await openNote();
		await o.live();
		const view = slowSave(o.d, o.pane, ms);
		const remove = o.d.engine.applyRemoteRemoval.bind(o.d.engine);
		o.d.engine.applyRemoteRemoval = async (...a: unknown[]) => {
			o.type("MINE\n");
			void view.save().catch(() => {}); // Obsidian's own, 2 s after a change
			return remove(...a);
		};
		o.server.remove(o.note, true);
		expect(await o.left()).toEqual([`${TEXT}MINE\n`]);
	});

	test(`two messages of the delete, and a save that takes ${ms} ms: one copy`, async () => {
		const o = await openNote();
		await o.live();
		slowSave(o.d, o.pane, ms);
		await twoDeletes(o);
		expect(await o.left()).toEqual([`${TEXT}MINE\n`]);
	});
}

test("a view that stays unsaved does not hold up the delete for long, or the app", async () => {
	const view = { dirty: true, saves: 0, save: async () => void view.saves++ };
	const start = Date.now();
	setTimeout(() => (view.dirty = false), 40);
	await saveUnsaved(view); // the timer runs: the thread is free
	expect(Date.now() - start).toBeLessThan(2000);
	expect(view.saves).toBeLessThan(30);
});

test("a renamed open note whose file cannot be renamed: no copy of what the note has", async () => {
	const o = await openNote();
	await o.live();
	o.type("MINE\n");
	await waitFor(() => o.server.text(o.note).includes("MINE"), "the server has it", 5000);
	await tick(60);
	o.d.app.vault.rename = async () => {
		throw new Error("EBUSY");
	};
	o.server.renameNote(o.note, "moved/b.md", true);
	await waitFor(() => o.d.disk.has("moved/b.md") && !o.d.disk.has(PATH), "moved", 5000);
	expect(await o.left()).toEqual([`${TEXT}MINE\n`]);
});
