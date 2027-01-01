/**
 * Open editors over the real `CrdtLiveViews` and `LiveBindingValue`, for a vault
 * from ./first-sync-fm.ts. The editor is a fake CodeMirror view: text, cursor
 * and `dispatch`. Like Obsidian it saves its text to the file (`save`, also on
 * close) and shows a file changed on disk. Unsaved typing is merged with it, as
 * docs/context/obsidian-cdp-binding-probe.md (finding 2) saw. That it is this merge,
 * a fuzzy patch of the file's change, is an assumption. `merges: false`: the change
 * stays out of the editor, as when no part of the patch fits.
 */
import { ChangeSet, Text, Transaction } from "@codemirror/state";
import { diff_match_patch } from "diff-match-patch";
import { LiveBindingValue, setLiveBindingCoordinator } from "../../src/crdt/live/live-binding";
import { CrdtLiveViews } from "../../src/crdt/live/live-views";
import type { fmVault } from "./first-sync-fm";

type Vault = Omit<ReturnType<typeof fmVault>, "ids" | "files">;
type Pane = ReturnType<typeof pane>;

/** The live-editor stack of one device, wired as main.ts does it. */
export function openEditors(d: Vault, opts: { limitMs?: number; merges?: boolean } = {}) {
	const panes = new Set<Pane>();
	const views = new CrdtLiveViews({
		app: d.app,
		manager: d.reg,
		enrollment: { enroll: () => {}, reset: () => {} } as any,
		resolveId: (p) => d.engine.noteShownAt?.(p) ?? d.map.getOrMint(p),
		resolveExistingId: (p) => d.map.get(p),
		pathForId: (id) => d.map.pathForId(id),
		flushToDisk: (p, text) =>
			d.engine.flushReleased
				? d.engine.flushReleased(p, text)
				: d.engine.flushFromCrdt(p, text),
		loadMergeBase: (p: string, server: string, id?: string, opened?: string | null) =>
			d.engine.loadMergeBase(p, server, id, opened),
		openLoads: d.engine,
		isLoadUndecided: (id: string) => d.engine.isLoadUndecided(id),
		holdsUnrecorded: (id: string, shown: string) => d.engine.holdsUnrecorded(id, shown),
		openUndecided: (id: string, e: any) => d.engine.openUndecided(id, e),
		keepFileEdit: (id: string, view: string) =>
			d.engine.keepFileEdit?.(id, view) ?? Promise.resolve(null),
		editorSettled: (id: string, view: string, left?: boolean) =>
			d.engine.editorSettled?.(id, view, left),
		editorWaits: (id: string, view: string) => d.engine.editorWaits?.(id, view),
		holdText: (p: string, text: string) => void d.engine.holdText?.(p, text),
		keepConflictCopy: (p: string, text: string, own: any) =>
			d.engine.keepConflictCopy(p, text, undefined, undefined, own),
	} as any);
	(views as any).loadLimitMs = opts.limitMs;
	(views as any).requestSaveForBoundPath = (p: string) =>
		setTimeout(() => [...panes].find((x) => x.path === p)?.save(), 1);
	setLiveBindingCoordinator(views as any);
	d.live.isBound = (p) => views.isBound(p);
	d.map.onIdChanged = (p) =>
		queueMicrotask(() => {
			for (const x of [...panes]) if (x.path === p) x.poke();
		});
	// As Obsidian lists them: the file each shows, and has it something unsaved.
	(d.app as any).workspace = {
		...(d.app as any).workspace,
		getLeavesOfType: (type: string) =>
			type === "markdown" ? [...panes].map((x) => ({ view: x.view })) : [],
	};
	const seen = (name: "modify" | "process") => {
		const write = d.app.vault[name];
		if (!write) return;
		d.app.vault[name] = async (f: { path: string }, arg: any) => {
			const out = await write(f, arg);
			for (const x of [...panes]) if (x.path === f.path) x.fileChanged();
			return out;
		};
	};
	seen("modify");
	seen("process");
	const open = (path: string) => {
		const others = () => [...panes].filter((o) => o !== x && o.path === path);
		const saved = () => {
			for (const o of others()) o.fileChanged();
		};
		const x: Pane = pane(d, path, saved, () => panes.delete(x), opts.merges ?? true);
		panes.add(x);
		return x;
	};
	/** Obsidian keeps a renamed file's editor open, on the file's new path. */
	const moved = (from: string, to: string) => {
		for (const x of [...panes]) if (x.path === from) x.moveTo(to);
	};
	return { views, open, moved, end: () => setLiveBindingCoordinator(null) };
}

function pane(d: Vault, path: string, onSave: () => void, onClose: () => void, merges: boolean) {
	const ed: any = { text: d.disk.get(path) as string, composing: false };
	let cursor = 0;
	let dirty = false;
	/** The file's text as this editor last loaded or saved it. */
	let inFile: string = ed.text;
	let binding: LiveBindingValue | null = null;
	const info = { file: { path }, editor: { cm: ed } };
	const state = (t: string) => ({ doc: Text.of(t.split("\n")), field: () => info });
	Object.defineProperty(ed, "state", { get: () => state(ed.text) });
	const update = (transactions: any[], before: string) =>
		binding?.update({
			docChanged: transactions.length > 0,
			startState: state(before),
			state: state(ed.text),
			transactions,
		} as any);
	const change = (spec: any, own: unknown, user: boolean) => {
		const before = ed.text;
		const changes = ChangeSet.of(spec, before.length);
		ed.text = changes.apply(Text.of(before.split("\n"))).toString();
		cursor = changes.mapPos(cursor, 1);
		const tr = {
			docChanged: !changes.empty,
			isUserEvent: (x: string) => user && x === "input",
			annotation: (type: unknown) =>
				type !== Transaction.userEvent ? own : user ? "input" : undefined,
			startState: state(before),
			state: state(ed.text),
			changes,
		};
		update([tr], before);
	};
	ed.dispatch = (s: any) => {
		if (!s.changes) return void update([], ed.text); // CodeMirror updates its plugins
		dirty = true; // Obsidian saves what a plugin painted, too
		change(s.changes, s.annotations ? ed : undefined, false);
	};
	binding = new LiveBindingValue(ed);
	const self = {
		path,
		view: {
			file: info.file,
			get dirty() {
				return dirty;
			},
			save: async () => self.save(),
		},
		text: () => ed.text as string,
		cursor: () => cursor,
		isLive: () => (binding as any)?.ready === true,
		type(at: number, insert: string, to = at) {
			cursor = at;
			dirty = true;
			change([{ from: at, to, insert }], undefined, true);
		},
		/** Obsidian's save: only when something is unsaved. */
		save() {
			if (!dirty || !d.disk.has(path)) return;
			dirty = false;
			inFile = ed.text;
			d.disk.set(path, ed.text);
			onSave();
			d.engine.handleModify(d.app.vault.getFileByPath(path));
		},
		fileChanged() {
			if (dirty && !merges) return;
			const file = d.disk.get(path) as string;
			const dmp = new diff_match_patch();
			// With one text in both there is nothing to merge.
			const now =
				dirty && file !== ed.text
					? (dmp.patch_apply(dmp.patch_make(inFile, file), ed.text)[0] as string)
					: file;
			inFile = file;
			if (now === ed.text) return;
			// Only what differs. A whole-text replace of a note with properties is
			// taken back by the binding's drift check, settled or not.
			let from = 0;
			while (from < now.length && now[from] === ed.text[from]) from++;
			let tail = 0;
			const room = Math.min(now.length, ed.text.length) - from;
			while (tail < room && now.at(-1 - tail) === ed.text.at(-1 - tail)) tail++;
			const insert = now.slice(from, now.length - tail);
			change([{ from, to: ed.text.length - tail, insert }], undefined, false);
		},
		poke: () => update([], ed.text),
		moveTo(to: string) {
			path = to;
			self.path = to;
			info.file.path = to;
			self.poke();
		},
		close() {
			self.save();
			onClose();
			const b = binding;
			binding = null;
			b?.destroy();
		},
	};
	return self;
}
