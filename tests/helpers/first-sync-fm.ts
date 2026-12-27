/**
 * Shared harness for the first-sync frontmatter tests (Engram#1928 class,
 * PR 683): a real SyncEngine + createCrdtWiring + ProviderRegistry over an
 * in-memory vault, and the backend e2e fixture's frontmatter shapes.
 */

import { mock } from "bun:test";
import { IndexeddbPersistence } from "y-indexeddb";
import "fake-indexeddb/auto";
import { TFile, TFolder } from "obsidian";
import type * as Y from "yjs";
import type { EngramApi } from "../../src/api";
import { frontmatterOf } from "../../src/crdt/frontmatter-codec";
import { NoteIdMap } from "../../src/crdt/note-id-map";
import type { ProviderRegistry } from "../../src/crdt/provider-registry";
import { createCrdtWiring } from "../../src/crdt/wiring";
import { SyncEngine } from "../../src/sync";
import { DEFAULT_SETTINGS } from "../../src/types";

/** e2e/helpers/frontmatter_first_sync.py DRIFTING_SHAPES (backend repo):
 *  each one's raw bytes, the plugin's re-emit and the backend's differ. */
export const FM_SHAPES: Record<string, string> = {
	"wikilink-and-empty": '---\nup: "[[Home]]"\nstatus:\n---\n',
	"hashtag-and-flow-list": '---\ntag: "#project"\ntags: [a, b]\n---\n',
	"wikilink-and-quoted-title": '---\nup: "[[Home]]"\ntitle: "Hello"\n---\n',
	"colon-and-comment": '---\ntitle: "Meeting: kickoff" # agenda below\n---\n',
	"aliases-flow-wikilinks": '---\naliases: ["[[Alpha]]", "[[Beta]]"]\n---\n',
	"tilde-null": "---\nstatus: ~\n---\n",
	"yes-string": '---\nanswer: "yes"\n---\n',
	"obsidian-cssclasses": "---\ncssclasses: \n---\n",
};

let seq = 0;

/** One note at `FmFirstSync/<name>.md` holding `initial` on disk. */
export function fmDevice(name: string, initial: string, ctime?: number) {
	const PATH = `FmFirstSync/${name}.md`;
	const { ids, files, ...rest } = fmVault({ [PATH]: initial }, ctime);
	return { PATH, ids, ID: ids.get(PATH) as string, file: files.get(PATH) as TFile, ...rest };
}

/** Many notes on one device. `ctime`: when the files were created (default:
 *  long before the session; never "now", which is a coin toss against it).
 *  `idOf`: note ids to reuse, for a restart over the same saved docs. */
export function fmVault(notes: Record<string, string>, ctime = 1_000, idOf?: Map<string, string>) {
	const disk = new Map<string, string>(Object.entries(notes));
	const files = new Map<string, TFile>();
	const ids = new Map<string, string>();
	const map = new NoteIdMap();
	const folderOf = (p: string) => p.slice(0, p.lastIndexOf("/") + 1);
	const addFile = (p: string, made = ctime) => {
		const f = new TFile(p) as any;
		f.stat = { ...f.stat, ctime: made };
		// The files beside it: how a copy an earlier session made is found.
		const children = () =>
			[...files.values()].filter((o) => disk.has(o.path) && folderOf(o.path) === folderOf(p));
		Object.defineProperty(f, "parent", {
			get: () => ({ children: children() }),
			enumerable: false,
			configurable: true,
		});
		files.set(p, f);
		return f as TFile;
	};
	for (const p of disk.keys()) {
		addFile(p);
		ids.set(p, idOf?.get(p) ?? `fm-first-sync-${++seq}`);
		map.set(p, ids.get(p) as string);
	}
	/** Set by `openNote` (./open-editor.ts); nothing is open by default. */
	const live = { isBound: (_path: string) => false };
	/** Folders made since the start; the notes' own are not listed. */
	const folders = new Map<string, TFolder>([["", new TFolder("")]]);
	const parentOf = (p: string) => folders.get(p.slice(0, Math.max(p.lastIndexOf("/"), 0)));
	// A deleted file is gone for the engine too.
	const at = (p: string) => (disk.has(p) ? (files.get(p) ?? null) : (folders.get(p) ?? null));
	/** The text of every conflict copy now in the vault, oldest first. The copies
	 *  are real files: a test can edit, rename or delete one like a user does. */
	const copies: string[] = [];
	const track = () => {
		const texts = [...disk].filter(([p]) => p.includes(" (conflict ")).map(([, t]) => t);
		copies.splice(0, copies.length, ...texts);
	};
	track();
	const [setText, removeText] = [disk.set.bind(disk), disk.delete.bind(disk)];
	disk.set = (p, text) => {
		setText(p, text);
		track();
		return disk;
	};
	disk.delete = (p) => {
		const had = removeText(p);
		track();
		return had;
	};
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: mock(at),
			getFileByPath: mock((p: string) => (disk.has(p) ? (files.get(p) ?? null) : null)),
			getRoot: () => folders.get(""),
			createFolder: mock(async (p: string) => {
				if (at(p)) throw new Error("Folder already exists.");
				const f = new TFolder(p);
				folders.set(p, f);
				parentOf(p)?.children.push(f);
			}),
			cachedRead: mock(async (f: TFile) => disk.get(f.path) ?? ""),
			read: mock(async (f: TFile) => disk.get(f.path) ?? ""),
			modify: mock(async (f: TFile, text: string) => void disk.set(f.path, text)),
			create: mock(async (p: string, text: string) => {
				if (disk.has(p)) throw new Error("File already exists.");
				disk.set(p, text);
				const f = addFile(p, Date.now());
				parentOf(p)?.children.push(f);
				return f;
			}),
			getMarkdownFiles: mock(() => [...files.values()].filter((f) => disk.has(f.path))),
			getFiles: mock(() => [...files.values()].filter((f) => disk.has(f.path))),
			getName: mock().mockReturnValue("Test Vault"),
		},
		fileManager: { trashFile: mock().mockResolvedValue(undefined) },
		workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
	} as any;
	const sent: string[] = [];
	const engine = new SyncEngine(
		app,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 5 },
		mock().mockResolvedValue(undefined),
	) as any;
	const wiring = createCrdtWiring({
		ackScope: () => "s",
		noteIdMap: map,
		syncEngine: engine,
		canSendLive: () => true,
		isBound: (p: string) => live.isBound(p),
		onBoundUpdate: () => {},
		sendCrdt: (_id: string, frame: string) => {
			sent.push(frame);
			return true;
		},
	} as any);
	const reg = wiring.manager as ProviderRegistry;
	engine.setCrdtManager(reg);
	engine.setNoteIdMap(map);
	engine.setLiveBoundCheck((p: string) => live.isBound(p));
	engine.setCrdtLiveCheck(() => true);
	engine.setReady();
	// The real one, bound: tests wrap it to fail or to hold it back.
	engine.writeDriftConflictCopy = engine.writeDriftConflictCopy.bind(engine);
	/** Disk now, and whether the engine's baseline vouches for exactly it. */
	const diskSynced = (path = [...disk.keys()][0]) => {
		const now = disk.get(path) as string;
		return {
			now,
			synced: engine.isUnchangedSynced(path, now) && !engine.needsColdReconcile(path, now),
		};
	};
	return { ids, files, live, app, map, disk, engine, reg, copies, sent, diskSynced };
}

/** A closed note synced earlier: `doc` persisted, `disk` at its baseline. */
export async function syncedNote(doc: Y.Doc, disk: string) {
	const d = fmDevice("synced-note", disk);
	const store = new IndexeddbPersistence((d.reg as any).storeName(d.ID), doc);
	await store.whenSynced;
	await store.destroy();
	d.engine.recordCrdtBaseline(d.PATH, disk);
	const ingest = async (text: string) => {
		d.disk.set(d.PATH, text);
		await d.reg.applyLocalEdit(d.ID, text, undefined, async () => d.disk.get(d.PATH) as string);
	};
	return { ...d, ingest, state: async () => frontmatterOf(await d.reg.getDoc(d.ID)) };
}
