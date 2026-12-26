/** The file is stale, the saved doc holds newer text, and the user types before
 *  that doc has loaded (#806). The newer text stays in the note, and what was
 *  typed is in the note or in a conflict copy. */
import { afterEach, expect, test } from "bun:test";
import { ChangeSet, Text } from "@codemirror/state";
import * as Y from "yjs";
import { LiveBindingValue, setLiveBindingCoordinator } from "../src/crdt/live/live-binding";

const PATH = "Notes/Stale.md";
const STALE = "# Raced\n\nThe api-content line.\n";
const NEWER = "# Raced again\n\nThe plugin-content line.\n";

afterEach(() => setLiveBindingCoordinator(null));

function applySpec(text: string, changes: { from: number; to: number; insert: string }[]) {
	return ChangeSet.of(changes, text.length)
		.apply(Text.of(text.split("\n")))
		.toString();
}

type Edit = { from: number; to?: number; insert: string };

/** Opens the stale file, makes `edit` in it, then lets the doc load. */
async function editThenLoad(edit: Edit, { stale = STALE, newer = NEWER, copyOk = true } = {}) {
	const text = new Y.Doc().getText("content");
	text.insert(0, newer);
	const copies: string[] = [];
	let load!: () => void;
	const ready = new Promise<void>((r) => (load = r));
	const ed: any = { text: stale, composing: false };
	const info = { file: { path: PATH }, editor: { cm: ed } };
	const state = (t: string) => ({ doc: { toString: () => t }, field: () => info });
	Object.defineProperty(ed, "state", { get: () => state(ed.text) });
	const user = (changes: ChangeSet) => {
		const before = ed.text;
		ed.text = changes.apply(Text.of(before.split("\n"))).toString();
		const tr = {
			docChanged: true,
			isUserEvent: (x: string) => x === "input",
			annotation: () => undefined,
			startState: state(before),
			state: state(ed.text),
			changes,
		};
		binding.update({ ...tr, transactions: [tr] } as any);
	};
	ed.dispatch = (spec: any) => {
		if (!spec.changes) return;
		if (spec.annotations) ed.text = applySpec(ed.text, spec.changes);
		else user(ChangeSet.of(spec.changes, ed.text.length));
	};
	setLiveBindingCoordinator({
		resolveId: () => "id-stale",
		residentText: () => ({ text, ready }),
		enroll: () => {},
		onBind: () => {},
		onRelease: () => {},
		awaitsServer: () => false,
		onLoadGateOpen: () => () => {},
		loadMergeBase: async () => null,
		keepConflictCopy: async (_p, t) => {
			copies.push(t);
			return copyOk;
		},
		restoreLocalText: async () => {},
	});
	const binding = new LiveBindingValue(ed);
	user(ChangeSet.of([edit], stale.length));
	load();
	await new Promise((r) => setTimeout(r, 10));
	const out = { note: text.toJSON(), editor: ed.text as string, copies };
	binding.destroy();
	return out;
}

test.each([
	["at the end of the differing line", STALE.indexOf(" line.") + 6],
	["on a new last line", STALE.length],
	["inside the differing word", STALE.indexOf("api") + 1],
	["in the title", STALE.indexOf("Raced") + 5],
])("typed %s: both texts are kept", async (_where, at) => {
	const { note, editor, copies } = await editThenLoad({ from: at, insert: " TYPED" });
	expect(note).toContain("plugin-content");
	expect(note).toContain("Raced again");
	expect(editor).toBe(note);
	expect([note, ...copies].join()).toContain("TYPED");
	expect(copies.length).toBeLessThanOrEqual(1);
});

const MONDAY = "# Plan\n\nThe meeting is on Monday at the main office with the whole team.\n";
const TUESDAY = MONDAY.replace("Monday", "Tuesday");

test.each([
	["the sentence, typed over", MONDAY.indexOf("The"), MONDAY.length - 1, "TYPED"],
	["the sentence, deleted", MONDAY.indexOf("The"), MONDAY.length - 1, ""],
	["the whole note, typed over", 0, MONDAY.length, "TYPED"],
	["the whole note, deleted", 0, MONDAY.length, ""],
])("selected %s: the newer text is kept", async (_what, from, to, insert) => {
	const { note, editor, copies } = await editThenLoad(
		{ from, to, insert },
		{ stale: MONDAY, newer: TUESDAY },
	);
	expect(note).toContain("Tuesday");
	expect(editor).toBe(note);
	expect([note, ...copies].join()).toContain(insert);
});

test("the copy cannot be written: the editor's text wins", async () => {
	const edit = { from: STALE.indexOf("api") + 1, insert: " TYPED" };
	const { note, editor } = await editThenLoad(edit, { copyOk: false });
	expect(note).toContain("TYPED");
	expect(editor).toBe(note);
});
