/**
 * Older files no sync has recorded, whose text really differs from the
 * server's: the server's text wins, and the old one is saved first in a visible
 * folder that never syncs (src/replaced-notes.ts, Engram-obsidian#804).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { TFile, TFolder } from "obsidian";
import * as Y from "yjs";
import { seedCanvasInto } from "../src/crdt/canvas-codec";
import { seedContentInto } from "../src/crdt/note-seed";
import { isReplacedNotesPath, REPLACED_NOTES_FOLDER } from "../src/replaced-notes-path";
import { __noticeCapture } from "./__mocks__/obsidian";
import { fmVault as vaultOf } from "./helpers/first-sync-fm";
import { openEditors } from "./helpers/open-editor";

const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const LONG_AGO = 1_000;
const stateOf = (text: string) => {
	const doc = new Y.Doc();
	seedContentInto(doc, doc.getText("content"), text, false);
	return Y.encodeStateAsUpdate(doc);
};
type Device = ReturnType<typeof vaultOf>;
const devices: Device[] = [];
const fmVault = (...args: Parameters<typeof vaultOf>): Device => {
	const d = vaultOf(...args);
	devices.push(d);
	return d;
};
const saved = (d: Device) =>
	[...d.disk]
		.filter(([p]) => p.startsWith(REPLACED_NOTES_FOLDER))
		.map(([p, text]) => ({ p, text }));
const arrives = (d: Device, path: string, text: string) =>
	d.engine.applyPushedNoteUpdate(d.ids.get(path), stateOf(text), "h", 0);
// The capture is shared: a device of an earlier test file may still send its own.
const notices = (count: string) =>
	__noticeCapture.notices
		.map((n: { message: string }) => n.message)
		.filter((m: string) => m.includes(` ${count} notes`));
afterEach(() => {
	for (const d of devices.splice(0)) d.engine.destroy(); // no late notice
	__noticeCapture.notices.length = 0;
});

const PATH = "Work/Plan.md";
const OLD = "# Plan\n\nold local text\n";
const NEW = "# Plan\n\nnew server text\n";

test("the server's text wins, the old text is saved in the same folder structure", async () => {
	const d = fmVault({ [PATH]: OLD }, LONG_AGO);
	await arrives(d, PATH, NEW);
	await settle();
	expect(d.disk.get(PATH)).toBe(NEW);
	expect(d.copies).toEqual([]); // nothing beside the note
	const [copy, ...more] = saved(d);
	expect(more).toEqual([]);
	expect(copy?.text).toBe(OLD);
	expect(copy?.p).toMatch(/^Engram replaced notes\/Work\/Plan \(replaced \d{4}-.*Z\)\.md$/);
	expect(d.diskSynced(PATH).synced).toBe(true);
	// The same state again, and a later edit from the server: nothing more.
	await arrives(d, PATH, NEW);
	await d.engine.flushFromCrdt(PATH, NEW);
	await settle();
	expect(saved(d).length).toBe(1);
});

test("a canvas keeps its extension", async () => {
	const at = "Boards/Map.canvas";
	const card = (text: string) =>
		JSON.stringify({
			nodes: [{ id: "a", type: "text", text, x: 0, y: 0, width: 9, height: 9 }],
			edges: [],
		});
	const d = fmVault({ [at]: card("old") }, LONG_AGO);
	const server = new Y.Doc();
	seedCanvasInto(server, card("new"));
	await d.engine.applyPushedNoteUpdate(d.ids.get(at), Y.encodeStateAsUpdate(server), "h", 0);
	await settle();
	expect(d.disk.get(at)).toContain('"new"');
	expect(saved(d).map((c) => c.text)).toEqual([card("old")]);
	expect(saved(d)[0]?.p.endsWith("Z).canvas")).toBe(true);
	// The same board, only formatted differently.
	const same = fmVault({ [at]: JSON.stringify(JSON.parse(card("new")), null, 2) }, LONG_AGO);
	await same.engine.applyPushedNoteUpdate(
		same.ids.get(at),
		Y.encodeStateAsUpdate(server),
		"h",
		0,
	);
	await settle();
	expect(saved(same)).toEqual([]);
});

test("an older note open in the editor: its text is saved too", async () => {
	const d = fmVault({ [PATH]: OLD }, LONG_AGO);
	const { open, end } = openEditors(d);
	const pane = open(PATH);
	await settle();
	await arrives(d, PATH, NEW);
	await settle(80);
	expect(pane.text()).toBe(NEW);
	pane.close();
	await settle();
	end();
	expect(d.disk.get(PATH)).toBe(NEW);
	expect([...saved(d).map((c) => c.text), ...d.copies]).toEqual([OLD]);
});

describe("many notes", () => {
	const READS = 5_000;
	const paths = Array.from({ length: 1_000 }, (_, i) => `Bulk/${i % 20}/Note ${i}.md`);
	const sync = async (d: Device, text: (i: number) => string) => {
		await Promise.all(paths.map((p, i) => arrives(d, p, text(i))));
		await settle(100);
	};
	const body = (i: number, who: string) => `# Note ${i}\n\n${who} text\n`;

	test("equal texts: nothing written, nothing saved, no notice", async () => {
		const d = fmVault(Object.fromEntries(paths.map((p, i) => [p, body(i, "same")])), LONG_AGO);
		await sync(d, (i) => body(i, "same"));
		expect(d.app.vault.create).not.toHaveBeenCalled();
		expect(d.app.vault.createFolder).not.toHaveBeenCalled();
		expect(d.app.vault.modify).not.toHaveBeenCalled();
		expect(d.engine.replacedNoticeTimer).toBeNull();
	}, 60_000);

	test("differing texts: one saved file each, no copy beside a note, one notice", async () => {
		const d = fmVault(Object.fromEntries(paths.map((p, i) => [p, body(i, "old")])), LONG_AGO);
		await sync(d, (i) => body(i, "new"));
		expect(d.copies).toEqual([]);
		expect(saved(d).length).toBe(1_000);
		expect(paths.every((p, i) => d.disk.get(p) === body(i, "new"))).toBe(true);
		expect(d.app.vault.create).toHaveBeenCalledTimes(1_000);
		expect(d.app.vault.createFolder).toHaveBeenCalledTimes(22); // the root, Bulk, its 20
		expect(d.app.vault.modify).toHaveBeenCalledTimes(1_000);
		// As without the folder: the save reuses the text the write compares with.
		expect(d.app.vault.cachedRead.mock.calls.length).toBeLessThanOrEqual(READS);
		await settle(3_200);
		expect(notices("1000").length + notices("1,000").length).toBe(1);
		await sync(d, (i) => body(i, "new"));
		expect(saved(d).length).toBe(1_000);
	}, 60_000);
});

test("three notes: one notice with the count and the folder", async () => {
	const names = ["A.md", "B.md", "C.md"];
	const d = fmVault(Object.fromEntries(names.map((n) => [n, OLD])), LONG_AGO);
	for (const n of names) await arrives(d, n, NEW);
	await settle(3_200);
	expect(notices("3").length).toBe(1);
	expect(notices("3")[0]).toContain(`"${REPLACED_NOTES_FOLDER}"`);
}, 10_000);

test("a conflict copy beside the note holds the text already: not saved again", async () => {
	for (const earlierSession of [false, true]) {
		const d = fmVault({ [PATH]: OLD }, LONG_AGO);
		expect(await d.engine.keepConflictCopy(PATH, OLD)).toBe(true);
		if (earlierSession) d.engine.heldCopies.clear();
		await arrives(d, PATH, NEW);
		await settle();
		expect(d.disk.get(PATH)).toBe(NEW);
		expect(d.copies).toEqual([OLD]);
		expect(saved(d)).toEqual([]);
	}
});

test("the old text cannot be saved: the file stays, the next sync does it once", async () => {
	const d = fmVault({ [PATH]: OLD }, LONG_AGO);
	const create = d.app.vault.create;
	d.app.vault.create = async () => {
		throw new Error("disk full");
	};
	await arrives(d, PATH, NEW).catch(() => {});
	await settle();
	expect(d.disk.get(PATH)).toBe(OLD);
	d.app.vault.create = create;
	expect(await d.engine.flushFromCrdt(PATH, NEW)).toBe(true);
	await settle();
	expect(d.disk.get(PATH)).toBe(NEW);
	expect(saved(d).map((c) => c.text)).toEqual([OLD]);
});

test("a blank text the write refuses: the file stays, nothing is saved", async () => {
	const d = fmVault({ [PATH]: OLD }, LONG_AGO);
	await d.engine.flushFromCrdt(PATH, "");
	await settle();
	expect(d.disk.get(PATH)).toBe(OLD);
	expect(saved(d)).toEqual([]);
});

test("the note's own write fails after the save: the text is not saved twice", async () => {
	const d = fmVault({ [PATH]: OLD }, LONG_AGO);
	const modify = d.app.vault.modify;
	d.app.vault.modify = async () => {
		throw new Error("locked");
	};
	await arrives(d, PATH, NEW).catch(() => {});
	await settle();
	d.app.vault.modify = modify;
	await d.engine.flushFromCrdt(PATH, NEW);
	expect(d.disk.get(PATH)).toBe(NEW);
	expect(saved(d).length).toBe(1);
});

describe("the folder never syncs", () => {
	const copy = `${REPLACED_NOTES_FOLDER}/Work/Plan (replaced 2026-12-22T08-06-26-264Z).md`;

	test("copies and their folders are ignored both ways, a user's own files are not", () => {
		const d = fmVault({});
		for (const p of [
			copy,
			copy.replace(".md", ".canvas"),
			copy.replace(".md", ".png"),
			copy.replace("notes/", "notes 2/"),
			REPLACED_NOTES_FOLDER,
			`${REPLACED_NOTES_FOLDER}/Work`,
		]) {
			expect(d.engine.shouldIgnore(p)).toBe(true);
			expect(d.engine.refusesInboundFile(p)).toBe(true);
		}
		for (const p of [
			`${REPLACED_NOTES_FOLDER}/My own.md`,
			"Work/Plan (replaced 2026-12-22T08-06-26-264Z).md",
			`Archive/${copy}`,
			"Engram replaced notes.md",
		])
			expect(isReplacedNotesPath(p)).toBe(false);
	});

	/** The device after a sync that saved one text; `sent`: paths created. */
	async function afterSave() {
		const d = fmVault({ [PATH]: OLD }, LONG_AGO);
		await arrives(d, PATH, NEW);
		await settle();
		const created: string[] = [];
		d.engine.setCrdtPorts({
			live: () => true,
			create: async (_id: string, path: string) => {
				created.push(path);
				return { docId: `srv-${created.length}`, seeded: false, genesisOutcome: "created" };
			},
		});
		const pushed: string[] = [];
		const push = d.engine.pushFile.bind(d.engine);
		d.engine.pushFile = (f: TFile, ...rest: unknown[]) => {
			pushed.push(f.path);
			return push(f, ...rest);
		};
		return { d, pushed, at: saved(d)[0]?.p as string };
	}

	test("creating, editing or deleting a copy, or deleting the folder, sends nothing", async () => {
		const { d, pushed, at } = await afterSave();
		const sent = d.sent.length;
		const file = d.files.get(at) as TFile;
		d.engine.handleModify(file);
		await settle();
		d.files.delete(at);
		d.disk.delete(at);
		await d.engine.handleDelete(file);
		await d.engine.handleDelete(new TFolder(REPLACED_NOTES_FOLDER, []));
		await d.engine.handleFolderCreate({ path: `${REPLACED_NOTES_FOLDER}/Work` });
		await settle();
		expect(pushed).toEqual([]);
		expect(d.sent.length).toBe(sent);
	});

	test("a copy dragged out syncs as a new note", async () => {
		const { d, pushed, at } = await afterSave();
		const to = "Work/Plan from before.md";
		const file = new TFile(to);
		d.files.delete(at);
		d.files.set(to, file);
		d.disk.set(to, d.disk.get(at) as string);
		d.disk.delete(at);
		await d.engine.handleRename(file, at);
		await settle(80);
		expect(pushed).toEqual([to]);
	});

	test("a user's folder of that name is left alone", async () => {
		const d = fmVault({ [PATH]: OLD }, LONG_AGO);
		await d.app.vault.createFolder(REPLACED_NOTES_FOLDER);
		await d.app.vault.create(`${REPLACED_NOTES_FOLDER}/Mine.md`, "mine\n");
		await arrives(d, PATH, NEW);
		await settle();
		expect(
			[...d.disk.keys()].filter((p) => p.startsWith(`${REPLACED_NOTES_FOLDER} 2/Work/`))
				.length,
		).toBe(1);
	});
});
