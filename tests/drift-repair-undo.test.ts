/**
 * The drift repair paints the doc over an editor that fell out of step (#684).
 * It was in the undo history: Ctrl+Z after it deleted another device's text, and
 * sent that to every device. Undo no longer brings back typing it took away, so
 * that goes into a copy.
 */
import { afterEach, expect, test } from "bun:test";
import { history, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import * as Y from "yjs";
import { LiveBindingValue, setLiveBindingCoordinator } from "../src/crdt/live/live-binding";

const TEXT = "# Note\n\nfirst line\n\nlast line\n";
const FM = "---\ntag: a\n---\n";

async function openNote(fm = "") {
	const text = new Y.Doc().getText("content");
	text.insert(0, TEXT);
	const held: string[] = [];
	setLiveBindingCoordinator({
		resolveId: (path) => path,
		residentText: () => ({ text, ready: Promise.resolve() }),
		enroll: () => {},
		onBind: () => {},
		onRelease: () => {},
		awaitsServer: () => false,
		onLoadGateOpen: () => () => {},
		loadMergeBase: async () => null,
		keepConflictCopy: async () => true,
		holdText: (_path, typed) => void held.push(typed),
	});
	let binding: LiveBindingValue | null = null;
	let failPaint = false;
	let state = EditorState.create({ doc: fm + TEXT, extensions: [history()] });
	const ed: any = { composing: false };
	const info = { file: { path: "a.md" }, editor: { cm: ed } };
	Object.defineProperty(ed, "state", {
		get: () =>
			new Proxy(state, {
				get: (t, k) => (k === "field" ? () => info : Reflect.get(t, k, t)),
			}),
	});
	const apply = (tr: ReturnType<EditorState["update"]>, seen = true) => {
		const startState = state;
		state = tr.state;
		const update = { docChanged: tr.docChanged, transactions: [tr], state, startState };
		if (seen) binding?.update(update as any);
	};
	ed.dispatch = (spec: TransactionSpec) => {
		if (failPaint) throw new Error("mid-update");
		apply(state.update(spec));
	};
	binding = new LiveBindingValue(ed);
	await new Promise((r) => setTimeout(r, 5));
	const live = binding;
	return {
		text,
		held,
		shown: () => state.doc.toString(),
		type: (spec: TransactionSpec, seen = true) =>
			apply(state.update({ ...spec, userEvent: "input.type" }), seen),
		/** Another device's edit, whose paint fails. */
		missed: (edit: () => void) => {
			failPaint = true;
			edit();
			failPaint = false;
		},
		repair: () => (live as any).runDriftCheck(),
		undo: () => undo({ state, dispatch: (tr) => apply(tr as any) }),
		end: () => live.destroy(),
	};
}

afterEach(() => setLiveBindingCoordinator(null));

test.each(["", FM])("undo after the repair keeps the other device's text (%j)", async (fm) => {
	const n = await openNote(fm);
	n.type({ changes: { from: fm.length, insert: "typed\n" } });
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
	n.type({ changes: { from: FM.length, insert: "lost typing\n" } }, false);
	n.missed(() => n.text.insert(n.text.length, "from the phone\n"));
	n.repair();
	expect(n.shown()).toBe(`${FM}${TEXT}from the phone\n`);
	expect(n.held).toEqual([`${FM}lost typing\n${TEXT}`]);
	n.repair(); // in step again
	expect(n.held).toHaveLength(1);
	n.end();
});
