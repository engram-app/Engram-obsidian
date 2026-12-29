/**
 * #815: a note is made here while the server already has one at that path, and it
 * is open in an editor. The create is answered with the server's note, whose text
 * is then in the doc but not in the file. The push compared the two with no common
 * text and read the server's lines as deleted by the user, on every device.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { TFile } from "obsidian";
import * as Y from "yjs";
import { seedContentInto } from "../src/crdt/note-seed";
import { toB64 } from "../src/crdt/wire";
import { fmVault } from "./helpers/first-sync-fm";
import { openEditors } from "./helpers/open-editor";

const PATH = "Race/Open.md";
const THEIRS = "# Raced\n\napi-content\nshared\n";
const MINE = "# Raced\n\nplugin-content\nshared\n";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ends: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const end of ends.splice(0)) await end();
});

let n = 0;
/** What the server and this device hold after the note's first push. */
async function race(opts: {
	outcome: "occupied" | null;
	typedInEditor: boolean;
	theirs?: string;
	mine?: string;
}) {
	const { theirs = THEIRS, mine = MINE } = opts;
	const d = fmVault({ [PATH]: opts.typedInEditor ? "" : mine }, Date.now() + 60_000);
	const SERVER_ID = `create-race-open-${++n}`;
	const server = new Y.Doc();
	seedContentInto(server, server.getText("content"), theirs, false);
	d.engine.setCrdtPorts({
		live: () => true,
		create: async () => {
			await wait(20);
			return { docId: SERVER_ID, seeded: false, genesisOutcome: opts.outcome };
		},
		docState: async () => {
			await wait(5);
			return { b64: toB64(Y.encodeStateAsUpdate(server)), gen: 0, head: "h1" };
		},
	});
	const { open, end } = openEditors(d);
	ends.push(async () => {
		end();
		await d.reg.destroyAll();
		d.engine.destroy();
	});
	const pane = open(PATH);
	if (opts.typedInEditor) {
		pane.type(0, mine);
		pane.save();
	}
	await wait(5);
	await d.engine.pushFile(d.files.get(PATH) as TFile, true);
	await wait(100);
	pane.save();
	await wait(60);
	// What the next sync sends.
	Y.applyUpdate(server, Y.encodeStateAsUpdate(await d.reg.getDoc(SERVER_ID)));
	return {
		server: server.getText("content").toString(),
		file: d.disk.get(PATH),
		editor: pane.text(),
		copies: d.copies,
	};
}

describe("a new note open here, answered with the server's note", () => {
	test.each([
		["occupied", false],
		["occupied", true],
		[null, false],
		[null, true],
	] as const)(
		"outcome %p, typed in the editor %p: the server's text stays, ours is in one copy",
		async (outcome, typedInEditor) => {
			expect(await race({ outcome, typedInEditor })).toEqual({
				server: THEIRS,
				file: THEIRS,
				editor: THEIRS,
				copies: [MINE],
			});
		},
	);

	// The create reached the server and its reply was lost, then the user typed on.
	test.each([
		["occupied", false],
		["occupied", true],
		[null, false],
		[null, true],
	] as const)(
		"outcome %p, typed in the editor %p: a file that only adds to it needs no copy",
		async (outcome, typedInEditor) => {
			const mine = `${THEIRS}typed later\n`;
			expect(await race({ outcome, typedInEditor, mine })).toEqual({
				server: mine,
				file: mine,
				editor: mine,
				copies: [],
			});
		},
	);

	test("the same text on both sides: once, no copy", async () => {
		const same = { outcome: "occupied", typedInEditor: false, mine: THEIRS } as const;
		expect(await race(same)).toEqual({
			server: THEIRS,
			file: THEIRS,
			editor: THEIRS,
			copies: [],
		});
	});
});

/** A note open here whose create is answered with another device's note (#923). */
describe("typing around the answer", () => {
	async function typed(steps: { before?: string; after: string }) {
		const d = fmVault({ [PATH]: MINE }, Date.now() + 60_000);
		const id = `create-race-typed-${++n}`;
		const server = new Y.Doc();
		seedContentInto(server, server.getText("content"), THEIRS, false);
		const { open, end } = openEditors(d);
		ends.push(async () => {
			end();
			await d.reg.destroyAll();
			d.engine.destroy();
		});
		// The server's note is loaded when the editor moves to it.
		await d.reg.applyRemoteUpdate(id, Y.encodeStateAsUpdate(server), 0);
		const pane = open(PATH);
		await wait(20);
		if (steps.before) pane.type(MINE.length, steps.before);
		d.map.set(PATH, id);
		pane.poke();
		pane.type(pane.text().length, steps.after);
		await wait(100);
		return { editor: pane.text(), copies: d.copies };
	}

	test("typed after it: the text made here goes into the copy too", async () => {
		expect(await typed({ after: "after\n" })).toEqual({
			editor: THEIRS,
			copies: [`${MINE}after\n`],
		});
	});

	test("typed before it: in the copy, also after a second attach", async () => {
		expect(await typed({ before: "before\n", after: "" })).toEqual({
			editor: THEIRS,
			copies: [`${MINE}before\n`],
		});
	});
});

describe("a file without the newest text never takes text out of the doc (#923)", () => {
	async function doc() {
		const ID = `create-race-stale-file-${++n}`;
		const d = fmVault({ [PATH]: "" });
		d.map.set(PATH, ID);
		d.live.isBound = () => true; // open here, so not written to its file
		ends.push(async () => {
			await d.reg.destroyAll();
			d.engine.destroy();
		});
		const { text, ready } = d.reg.residentText(ID);
		await ready;
		return { d, text, ID };
	}

	test("typed in the note, then the server's text came: the file is still empty", async () => {
		const { d, text, ID } = await doc();
		text.insert(0, "mine\n");
		const server = new Y.Doc();
		seedContentInto(server, server.getText("content"), THEIRS, false);
		await d.reg.applyRemoteUpdate(ID, Y.encodeStateAsUpdate(server), 0);
		const before = text.toJSON();
		await d.reg.applyLocalEdit(ID, "");
		expect(before).toContain("api-content");
		expect(before).toContain("mine");
		expect(text.toJSON()).toBe(before);
		expect(d.copies).toEqual([]);
	});

	test("typed on after a save whose text the doc has", async () => {
		const { d, text, ID } = await doc();
		text.insert(0, THEIRS);
		text.insert(text.length, "typed on\n");
		d.reg.setMergeBase(ID, null, THEIRS);
		await d.reg.applyLocalEdit(ID, THEIRS);
		expect(text.toJSON()).toBe(`${THEIRS}typed on\n`);
		expect(d.copies).toEqual([]);
	});
});
