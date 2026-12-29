/**
 * An open note's editor for the live binding: a real CM6 EditorState behind just
 * enough of an EditorView (state, dispatch -> update(), composing), and a
 * coordinator that answers nothing unless told to.
 */
import { history, undo } from "@codemirror/commands";
import { EditorState, type Transaction, type TransactionSpec } from "@codemirror/state";
import type * as Y from "yjs";
import {
	type LiveBindingCoordinator,
	LiveBindingValue,
	setLiveBindingCoordinator,
} from "../../src/crdt/live/live-binding";

/** Every note is resident with `text`, and its server state is here. */
export function useCoordinator(text: Y.Text | null, own: Partial<LiveBindingCoordinator> = {}) {
	setLiveBindingCoordinator({
		resolveId: (path) => path,
		residentText: () => (text ? { text, ready: Promise.resolve() } : null),
		enroll: () => {},
		onBind: () => {},
		onRelease: () => {},
		awaitsServer: () => false,
		onLoadGateOpen: () => () => {},
		loadMergeBase: async () => null,
		keepConflictCopy: async () => true,
		...own,
	});
}

export interface StateEditorOptions {
	path: string;
	doc?: string;
	/** Run the stock undo history. */
	history?: boolean;
	/** `TextFileView.data` (null: Obsidian has not loaded the note). Left out:
	 *  the owner has none. */
	data?: string | null;
}

export function stateEditor(opts: StateEditorOptions) {
	let binding: LiveBindingValue | null = null;
	let updating = false;
	let state = EditorState.create({
		doc: opts.doc ?? "",
		extensions: opts.history ? [history()] : [],
	});
	const ed: any = { composing: false };
	const info: any = { file: { path: opts.path }, editor: { cm: ed } };
	if ("data" in opts) info.data = opts.data;
	Object.defineProperty(ed, "state", {
		get: () =>
			new Proxy(state, {
				get: (t, k) => (k === "field" ? () => info : Reflect.get(t, k, t)),
			}),
	});
	/** The specs dispatched, by the binding or a test. */
	const dispatched: TransactionSpec[] = [];
	/** `seen` false: the binding is not told. */
	const apply = (tr: Transaction, seen = true) => {
		const startState = state;
		state = tr.state;
		if (!seen) return;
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
	const editor = {
		ed,
		info,
		dispatched,
		/** Every dispatch throws, as CM6 does in the middle of an update. */
		failPaint: false,
		start: () => (binding = new LiveBindingValue(ed)),
		shown: () => state.doc.toString(),
		dispatch: (spec: TransactionSpec, seen = true) => {
			dispatched.push(spec);
			apply(state.update(spec), seen);
		},
		type: (at: number, insert: string, seen = true) =>
			editor.dispatch({ changes: { from: at, insert }, userEvent: "input.type" }, seen),
		/** Obsidian's file load: programmatic, not a user event. */
		load: (text: string) => {
			info.data = text;
			editor.dispatch({ changes: { from: 0, to: state.doc.length, insert: text } });
		},
		undo: () => undo({ state, dispatch: (tr) => apply(tr) }),
	};
	ed.dispatch = (spec: TransactionSpec) => {
		// CM6 throws here too: an update handler must not dispatch.
		if (updating || editor.failPaint) throw new Error("dispatch during an update");
		editor.dispatch(spec);
	};
	return editor;
}
