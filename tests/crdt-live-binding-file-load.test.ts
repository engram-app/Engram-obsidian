/**
 * An editor whose text is not the note's (Engram#3239). Two ways to get there,
 * both seen in Obsidian 1.12.7:
 *   - leaving a note with unsaved typing empties the editor (`data` null) and
 *     rebuilds the binding on it while the file is still set;
 *   - switching away from a saved note keeps the OLD text in the editor, with
 *     the new file already set, until the new file is read.
 *
 * The binding used to reconcile against that text. The losses:
 *   - it painted the doc's BODY in, so a save wrote the file without its
 *     properties, and the ingest of that file deleted them on every device;
 *   - with an unseeded doc it went live, so the file load was forwarded as
 *     typing and the server's copy then doubled the body;
 *   - typing over the old note's text replaced the new note with it.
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
const ids = new Map<Y.Text, string>();
const tick = () => new Promise((r) => setTimeout(r, 5));

/** An editor on PATH holding `held`, with `TextFileView.data` as given (null:
 *  Obsidian has not loaded the note). */
function open(text: Y.Text, data: string | null, held = "") {
	let current = text;
	setLiveBindingCoordinator({
		resolveId: () => ids.get(current) ?? "id",
		residentText: () => ({ text: current, ready: Promise.resolve() }),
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
	const info: any = { file: { path: PATH }, editor: { cm: ed }, data };
	let state = EditorState.create({ doc: held });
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
				view: ed,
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
		load: (t: string) => {
			info.data = t;
			ed.dispatch({ changes: { from: 0, to: state.doc.length, insert: t } });
		},
		/** Obsidian sets the new file first; the text stays the old note's. */
		switchTo: (path: string, next: Y.Text, seen = true) => {
			current = next;
			info.file = { path };
			if (seen) ed.dispatch({});
		},
		/** A rename: same file object, new path. */
		rename: (path: string) => {
			info.file.path = path;
			ed.dispatch({});
		},
		clear: () =>
			ed.dispatch({ changes: { from: 0, to: state.doc.length }, userEvent: "delete" }),
		undo: () => ed.dispatch({ changes: { from: 0, to: 1 }, userEvent: "undo" }),
		adoptId: (next: Y.Text) => {
			current = next;
		},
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
	const ed = open(text, null);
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
	const ed = open(text, null);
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
	const ed = open(text, null);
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
	const ed = open(text, "");
	await tick();
	ed.type("first");
	expect(text.toJSON()).toBe("first");
	ed.binding.destroy();
});

test("closing the note before its file loads leaves the doc alone", async () => {
	const { text } = noteDoc(NOTE);
	const ed = open(text, null);
	await tick();
	ed.load(NOTE);
	ed.binding.destroy();
	await tick();
	expect(text.toJSON()).toBe(BODY);
});

test("typing into an editor that is not loaded paints nothing and is not a merge base", async () => {
	const { text } = noteDoc(`${NOTE}remote\n`);
	const ed = open(text, null);
	await tick();
	ed.type("x");
	await tick();
	expect(ed.shown(), "a body-only paint is mirrored to the note's other panes").toBe("x");
	ed.load(NOTE);
	await tick();
	expect(text.toJSON()).toBe(`${BODY}remote\n`);
	expect(ed.shown()).toBe(`${NOTE}remote\n`);
	ed.binding.destroy();
});

const OLD = "---\nold: yes\n---\nold line\n";

test("a reused editor is not painted while it still holds the old note", async () => {
	const old = noteDoc(OLD);
	const next = noteDoc(NOTE);
	const ed = open(old.text, OLD, OLD);
	await tick();
	ed.switchTo("Notes/Next.md", next.text);
	await tick();
	expect(ed.shown(), "the old note's properties over the new note's body").toBe(OLD);
	next.text.insert(next.text.length, "remote\n");
	ed.load(NOTE);
	await tick();
	expect(ed.shown()).toBe(`${NOTE}remote\n`);
	expect(next.text.toJSON()).toBe(`${BODY}remote\n`);
	expect(old.text.toJSON()).toBe("old line\n");
	ed.binding.destroy();
});

test("typing over the old note's text does not replace the new note", async () => {
	const old = noteDoc(OLD);
	const next = noteDoc(NOTE);
	const ed = open(old.text, OLD, OLD);
	await tick();
	ed.switchTo("Notes/Next.md", next.text);
	ed.type("x");
	await tick();
	expect(next.text.toJSON()).toBe(BODY);
	ed.load(NOTE);
	await tick();
	expect(next.text.toJSON()).toBe(BODY);
	ed.type("typed\n");
	expect(next.text.toJSON()).toBe(`${BODY}typed\n`);
	ed.binding.destroy();
});

test("a file switch first seen on the load itself goes live", async () => {
	const old = noteDoc(OLD);
	const next = noteDoc(NOTE);
	const ed = open(old.text, OLD, OLD);
	await tick();
	ed.switchTo("Notes/Next.md", next.text, false);
	ed.load(NOTE);
	await tick();
	ed.type("typed\n");
	expect(next.text.toJSON()).toBe(`${BODY}typed\n`);
	expect(old.text.toJSON()).toBe("old line\n");
	ed.binding.destroy();
});

test("a rename keeps the note live", async () => {
	const { text } = noteDoc(NOTE);
	const ed = open(text, NOTE, NOTE);
	await tick();
	ed.rename("Notes/Renamed.md");
	await tick();
	ed.type("typed\n");
	expect(text.toJSON()).toBe(`${BODY}typed\n`);
	ed.binding.destroy();
});

test("a loaded note the user just emptied stays live across an id change", async () => {
	const { text } = noteDoc("body\n");
	const adopted = noteDoc("body\n");
	ids.set(adopted.text, "server-id");
	const ed = open(text, "body\n", "body\n");
	await tick();
	ed.adoptId(adopted.text);
	ed.clear(); // this same update re-attaches; `data` still holds the old text
	await tick();
	expect(adopted.text.toJSON()).toBe("");
	ed.type("new");
	expect(adopted.text.toJSON()).toBe("new");
	ed.binding.destroy();
});

test("typing before the load does not replace the note when its id changes", async () => {
	const { text } = noteDoc(NOTE);
	const adopted = noteDoc(NOTE);
	ids.set(adopted.text, "server-id");
	const ed = open(text, null);
	await tick();
	ed.type("x");
	ed.adoptId(adopted.text);
	ed.type("y"); // this same update re-attaches, still before the load
	await tick();
	expect(adopted.text.toJSON(), "every device would lose the body").toBe(BODY);
	expect(ed.shown(), "a body-only paint is mirrored to the note's other panes").toBe("xy");
	ed.load(NOTE);
	await tick();
	expect(ed.shown()).toBe(NOTE);
	ed.type("typed\n");
	expect(adopted.text.toJSON()).toBe(`${BODY}typed\n`);
	ed.binding.destroy();
});

test("an undo or a plugin's edit on the old note's text does not end the wait", async () => {
	const old = noteDoc(OLD);
	const next = noteDoc(NOTE);
	const ed = open(old.text, OLD, OLD);
	await tick();
	ed.switchTo("Notes/Next.md", next.text);
	ed.undo();
	await tick();
	expect(ed.shown(), "painting here is mirrored to the new note's panes").toBe(OLD.slice(1));
	ed.type("x");
	expect(next.text.toJSON()).toBe(BODY);
	ed.load(NOTE);
	await tick();
	ed.type("typed\n");
	expect(next.text.toJSON()).toBe(`${BODY}typed\n`);
	ed.binding.destroy();
});

test("a loaded note emptied just before the plugin starts still syncs", async () => {
	const { text } = noteDoc("body\n");
	const ed = open(text, "body\n"); // `data` is the last saved text until Obsidian saves
	await tick();
	ed.type("typed\n");
	expect(text.toJSON()).toContain("typed");
	ed.binding.destroy();
});

test("a CRLF file ends the wait when it loads", async () => {
	const old = noteDoc(OLD);
	const next = noteDoc(NOTE);
	const ed = open(old.text, OLD, OLD);
	await tick();
	ed.switchTo("Notes/Next.md", next.text);
	ed.load(NOTE.replace(/\n/g, "\r\n"));
	await tick();
	ed.type("typed\n");
	expect(next.text.toJSON()).toBe(`${BODY}typed\n`);
	ed.binding.destroy();
});

test.each(["on open", "while live"])(
	"a body added %s to a properties-only note does not break the closing fence",
	async (when) => {
		const block = NOTE.slice(0, -BODY.length - 1); // no line break after the fence
		const { text } = noteDoc(block);
		if (when === "on open") text.insert(0, "remote\n");
		const ed = open(text, block, block);
		await tick();
		if (when === "while live") text.insert(0, "remote\n");
		expect(ed.shown()).toBe(`${block}\nremote\n`);
		expect(text.toJSON()).toBe("remote\n");
		ed.binding.destroy();
	},
);
