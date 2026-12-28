/**
 * The user leaves a note and comes back before its doc has loaded (#561). The
 * editor attaches to the SAME note and Y.Text twice; both attaches went live, and
 * each edit from another device was then painted twice.
 */
import { afterEach, expect, test } from "bun:test";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import * as Y from "yjs";
import {
	type LiveBindingCoordinator,
	LiveBindingValue,
	setLiveBindingCoordinator,
} from "../src/crdt/live/live-binding";

const TEXT = "one\ntwo\n";
const tick = () => new Promise((r) => setTimeout(r, 5));

/** A gate that opens by hand: what the note still waits for. */
function gate<T>() {
	let open!: (value: T) => void;
	const wait = new Promise<T>((done) => (open = done));
	return { wait, open };
}

function editor(coordinator: Partial<LiveBindingCoordinator>) {
	const notes = new Map<string, Y.Text>();
	const loads = new Map<string, Promise<void>>();
	for (const path of ["a.md", "b.md"]) {
		const text = new Y.Doc().getText("content");
		text.insert(0, TEXT);
		notes.set(path, text);
		loads.set(path, Promise.resolve());
	}
	setLiveBindingCoordinator({
		resolveId: (path) => path,
		residentText: (id) => ({ text: notes.get(id)!, ready: loads.get(id)! }),
		enroll: () => {},
		onBind: () => {},
		onRelease: () => {},
		awaitsServer: () => false,
		onLoadGateOpen: () => () => {},
		loadMergeBase: async () => null,
		keepConflictCopy: async () => true,
		...coordinator,
	});
	let binding: LiveBindingValue | null = null;
	let state = EditorState.create({ doc: TEXT });
	const ed: any = { composing: false };
	// One file object throughout: the text in the editor counts as loaded.
	const file = { path: "a.md" };
	const info: any = { file, editor: { cm: ed }, data: TEXT };
	Object.defineProperty(ed, "state", {
		get: () =>
			new Proxy(state, {
				get: (t, k) => (k === "field" ? () => info : Reflect.get(t, k, t)),
			}),
	});
	ed.dispatch = (spec: TransactionSpec) => {
		const tr = state.update(spec);
		const startState = state;
		state = tr.state;
		binding?.update({
			view: ed,
			docChanged: tr.docChanged,
			transactions: [tr],
			state,
			startState,
		} as any);
	};
	return {
		notes,
		loads,
		start: () => (binding = new LiveBindingValue(ed)),
		show: (path: string) => {
			file.path = path;
			ed.dispatch({});
		},
		shown: () => state.doc.toString(),
	};
}

afterEach(() => setLiveBindingCoordinator(null));

test.each(["the doc", "the file check", "the merge base"])(
	"away and back while %s loads: a remote edit is shown once",
	async (step) => {
		const load = gate<void>();
		const file = gate<null>();
		const base = gate<string | null>();
		const ed = editor({
			...(step === "the file check" && { keepFileEdit: () => file.wait }),
			...(step === "the merge base" && {
				holdsUnrecorded: () => true,
				loadMergeBase: () => base.wait,
			}),
		});
		if (step === "the doc") ed.loads.set("a.md", load.wait);
		const binding = ed.start();
		await tick();
		ed.show("b.md");
		ed.show("a.md");
		await tick();
		load.open();
		file.open(null);
		base.open(TEXT);
		await tick();

		ed.notes.get("a.md")!.insert(0, "R");
		expect(ed.shown()).toBe(`R${TEXT}`);
		// Nor does an old observer paint note a into the editor of note b.
		ed.show("b.md");
		await tick();
		ed.notes.get("a.md")!.insert(0, "S");
		expect(ed.shown()).not.toContain("S");
		binding.destroy();
	},
);
