/**
 * The drift repair paints the doc over an editor that fell out of step (#684).
 * It was in the undo history: Ctrl+Z after it deleted another device's text, and
 * sent that to every device. Undo no longer brings back typing it took away, so
 * that goes into a copy.
 */
import { afterEach, expect, test } from "bun:test";
import * as Y from "yjs";
import { setLiveBindingCoordinator } from "../src/crdt/live/live-binding";
import { stateEditor, useCoordinator } from "./helpers/state-editor";

const TEXT = "# Note\n\nfirst line\n\nlast line\n";
const FM = "---\ntag: a\n---\n";

async function openNote(fm = "") {
	const text = new Y.Doc().getText("content");
	text.insert(0, TEXT);
	const held: string[] = [];
	useCoordinator(text, { holdText: (_path, typed) => void held.push(typed) });
	const ed = stateEditor({ path: "a.md", doc: fm + TEXT, history: true });
	const live = ed.start();
	await new Promise((r) => setTimeout(r, 5));
	return {
		text,
		held,
		shown: ed.shown,
		type: ed.type,
		/** Another device's edit, whose paint fails. */
		missed: (edit: () => void) => {
			ed.failPaint = true;
			edit();
			ed.failPaint = false;
		},
		repair: () => (live as any).runDriftCheck(),
		undo: ed.undo,
		end: () => live.destroy(),
	};
}

afterEach(() => setLiveBindingCoordinator(null));

test.each(["", FM])("undo after the repair keeps the other device's text (%j)", async (fm) => {
	const n = await openNote(fm);
	n.type(fm.length, "typed\n");
	n.missed(() => n.text.insert(n.text.length, "from the phone\n"));
	expect(n.shown()).toBe(`${fm}typed\n${TEXT}`);
	n.repair();
	expect(n.shown()).toBe(`${fm}typed\n${TEXT}from the phone\n`);

	n.undo(); // the user's own typing is still theirs to undo
	expect(n.shown()).toBe(`${fm}${TEXT}from the phone\n`);
	expect(n.text.toJSON()).toBe(`${TEXT}from the phone\n`);
	n.undo(); // nothing left
	expect(n.text.toJSON()).toBe(`${TEXT}from the phone\n`);
	expect(n.held).toEqual([]); // the editor's text was all in the doc
	n.end();
});

test("typing the doc never got goes into a copy before the repair", async () => {
	const n = await openNote(FM);
	n.type(FM.length, "lost typing\n", false);
	n.missed(() => n.text.insert(n.text.length, "from the phone\n"));
	n.repair();
	expect(n.shown()).toBe(`${FM}${TEXT}from the phone\n`);
	expect(n.held).toEqual([`${FM}lost typing\n${TEXT}`]);
	n.repair(); // in step again
	expect(n.held).toHaveLength(1);
	n.end();
});
