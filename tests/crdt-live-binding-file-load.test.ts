/**
 * Opening a note before Obsidian has put its text in the editor (Engram#3239).
 *
 * Obsidian builds the editor empty and loads the file into it afterwards. The
 * binding used to reconcile against that empty editor. Two losses followed:
 *   - it painted the doc's BODY in, so a save wrote the file without its
 *     properties, and the ingest of that file deleted them on every device;
 *   - with an unseeded doc it went live, so the file load was forwarded as
 *     typing and the server's copy then doubled the body.
 *
 * The editor is a real CM6 EditorState behind the stand-in the crlf tests use.
 */
import { afterEach, expect, test } from "bun:test";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import * as Y from "yjs";
import { LiveBindingValue, setLiveBindingCoordinator } from "../src/crdt/live/live-binding";
import { seedContentInto } from "../src/crdt/note-seed";

const PATH = "Notes/Props.md";
const BODY = "- item one\n- item two\n";
const NOTE = `---\ntitle: T\nstatus: draft\n---\n${BODY}`;
const tick = () => new Promise((r) => setTimeout(r, 5));

/** An editor Obsidian has not filled yet, for a file of `size` bytes. */
function openEmpty(text: Y.Text, size: number) {
	setLiveBindingCoordinator({
		resolveId: () => "id",
		residentText: () => ({ text, ready: Promise.resolve() }),
		enroll: () => {},
		onBind: () => {},
		onRelease: () => {},
		awaitsServer: () => false,
		onLoadGateOpen: () => () => {},
		loadMergeBase: async () => null,
		keepConflictCopy: async () => true,
		restoreLocalText: async () => {},
	});
	let binding: LiveBindingValue | null = null;
	const ed: any = { composing: false };
	const info = { file: { path: PATH, stat: { size } }, editor: { cm: ed } };
	let state = EditorState.create({ doc: "" });
	Object.defineProperty(ed, "state", {
		get: () =>
			new Proxy(state, {
				get: (t, k) => (k === "field" ? () => info : Reflect.get(t, k, t)),
			}),
	});
	let updating = false;
	ed.dispatch = (spec: TransactionSpec) => {
		// CM6 throws here too: an update handler must not dispatch.
		if (updating) throw new Error("dispatch during an update");
		const tr = state.update(spec);
		const startState = state;
		state = tr.state;
		updating = true;
		try {
			binding?.update({
				docChanged: tr.docChanged,
				transactions: [tr],
				state,
				startState,
			} as any);
		} finally {
			updating = false;
		}
	};
	binding = new LiveBindingValue(ed);
	return {
		binding,
		shown: () => state.doc.toString(),
		/** Obsidian's file load: programmatic, not a user event. */
		load: (t: string) => ed.dispatch({ changes: { from: 0, to: state.doc.length, insert: t } }),
		type: (t: string) =>
			ed.dispatch({ changes: { from: state.doc.length, insert: t }, userEvent: "input" }),
	};
}

function noteDoc(raw: string): { doc: Y.Doc; text: Y.Text } {
	const doc = new Y.Doc();
	const text = doc.getText("content");
	if (raw !== "") seedContentInto(doc, text, raw, false);
	return { doc, text };
}

afterEach(() => setLiveBindingCoordinator(null));

test("an editor waiting for its file is not painted with the body alone", async () => {
	const { text } = noteDoc(NOTE);
	const ed = openEmpty(text, NOTE.length);
	await tick();
	expect(ed.shown(), "a save now would write the note without its properties").toBe("");

	ed.load(NOTE);
	await tick();
	expect(ed.shown()).toBe(NOTE);
	expect(text.toJSON()).toBe(BODY);
	// Live from here on, both ways.
	ed.type("typed\n");
	expect(text.toJSON()).toBe(`${BODY}typed\n`);
	text.insert(text.length, "remote\n");
	expect(ed.shown()).toBe(`${NOTE}typed\nremote\n`);
	ed.binding.destroy();
});

test("a file loaded into an unseeded note is not typed into the doc", async () => {
	const { doc, text } = noteDoc("");
	const ed = openEmpty(text, NOTE.length);
	await tick();
	ed.load(NOTE);
	await tick();
	expect(text.toJSON(), "a local copy here doubles the body once the server's lands").toBe("");

	Y.applyUpdate(doc, Y.encodeStateAsUpdate(noteDoc(NOTE).doc), "provider");
	await tick();
	expect(text.toJSON()).toBe(BODY);
	expect(ed.shown()).toBe(NOTE);
	ed.binding.destroy();
});

test("a remote edit that lands before the file loads reaches the editor", async () => {
	const { text } = noteDoc(NOTE);
	const ed = openEmpty(text, NOTE.length);
	await tick();
	text.insert(text.length, "remote\n");
	ed.load(NOTE);
	await tick();
	expect(ed.shown()).toBe(`${NOTE}remote\n`);
	expect(text.toJSON()).toBe(`${BODY}remote\n`);
	ed.binding.destroy();
});

test("a file that is really empty goes live at once", async () => {
	const { text } = noteDoc("");
	const ed = openEmpty(text, 0);
	await tick();
	ed.type("first");
	expect(text.toJSON()).toBe("first");
	ed.binding.destroy();
});

test("closing the note before its file loads leaves the doc alone", async () => {
	const { text } = noteDoc(NOTE);
	const ed = openEmpty(text, NOTE.length);
	await tick();
	ed.load(NOTE);
	ed.binding.destroy();
	await tick();
	expect(text.toJSON()).toBe(BODY);
});
