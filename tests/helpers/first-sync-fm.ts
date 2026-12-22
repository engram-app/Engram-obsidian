/**
 * Shared harness for the first-sync frontmatter tests (Engram#1928 class,
 * PR 683): a real SyncEngine + createCrdtWiring + ProviderRegistry over an
 * in-memory vault, and the backend e2e fixture's frontmatter shapes.
 */
import { mock } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../../src/api";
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
	for (const p of disk.keys()) {
		const f = new TFile(p);
		(f as any).stat = { ...(f as any).stat, ctime };
		files.set(p, f);
		ids.set(p, idOf?.get(p) ?? `fm-first-sync-${++seq}`);
		map.set(p, ids.get(p) as string);
	}
	/** Set by `openNote` (./open-editor.ts); nothing is open by default. */
	const live = { isBound: (_path: string) => false };
	const at = (p: string) => files.get(p) ?? null;
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: mock(at),
			getFileByPath: mock(at),
			cachedRead: mock(async (f: TFile) => disk.get(f.path) ?? ""),
			read: mock(async (f: TFile) => disk.get(f.path) ?? ""),
			modify: mock(async (f: TFile, text: string) => void disk.set(f.path, text)),
			getMarkdownFiles: mock(() => [...files.values()]),
			getFiles: mock(() => [...files.values()]),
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
	const copies: string[] = [];
	engine.writeDriftConflictCopy = async (p: string, text: string) => {
		copies.push(text);
		return `${p}.copy`;
	};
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
