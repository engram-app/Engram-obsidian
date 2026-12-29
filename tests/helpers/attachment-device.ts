/** One device with real attachment bytes on an in-memory disk, fed by an op log.
 *  `restart()` builds the next session from what `saveData` last persisted. */
import { TFile, TFolder } from "obsidian";
import type { EngramApi } from "../../src/api";
import { fnv1aBase64 } from "../../src/content-hash";
import { NoteIdMap } from "../../src/crdt/note-id-map";
import type { PullRetry } from "../../src/pull-retry";
import { SyncEngine } from "../../src/sync";
import { ManualTimeProvider } from "../../src/time-provider";
import { DEFAULT_SETTINGS, type FileSyncState, type SyncChange } from "../../src/types";

export const bytesOf = (text: string): ArrayBuffer =>
	new Uint8Array(new TextEncoder().encode(text)).buffer;
export const SERVER = bytesOf("the server's picture");

export const row = (path: string, over: Partial<SyncChange> = {}): SyncChange =>
	({
		type: "attachment",
		id: `id-${path}`,
		seq: 1,
		path,
		mime_type: "image/png",
		size_bytes: SERVER.byteLength,
		mtime: 1,
		updated_at: "2026-12-11T00:00:00Z",
		deleted: false,
		content_hash: `server-${path}`,
		...over,
	}) as SyncChange;

export const httpError = (status: number, body: Record<string, unknown> = {}): Error =>
	Object.assign(new Error(`Request failed, status ${status}`), {
		status,
		json: body,
		text: JSON.stringify(body),
	});

interface Saved {
	seq: number;
	id: string | null;
	pulls: PullRetry[];
	rows: Record<string, FileSyncState>;
}

export function attachmentDevice(
	feed: SyncChange[],
	files: Record<string, ArrayBuffer> = {},
	from?: { disk: Map<string, ArrayBuffer>; saved: Saved },
) {
	const disk = from?.disk ?? new Map(Object.entries(files));
	const folders = new Set<string>();
	const handles = new Map<string, TFile>();
	const fail = { create: (_p: string) => false, modify: (_p: string) => false };
	/** Path to the error its download answers with. */
	const refuse = new Map<string, Error>();
	const gets: string[] = [];
	const uploads: string[] = [];
	/** Every upload with the version it says it replaces. */
	const sent: { path: string; bytes?: ArrayBuffer; base?: string }[] = [];
	const time = new ManualTimeProvider(1_000_000);
	const fileAt = (p: string): TFile | null => {
		const bytes = disk.get(p);
		if (!bytes) return null;
		const file = handles.get(p) ?? new TFile(p, 1, bytes.byteLength);
		file.stat.size = bytes.byteLength;
		handles.set(p, file);
		return file;
	};
	const folderAt = (p: string): TFolder | null => (folders.has(p) ? new TFolder(p) : null);
	const root = new TFolder("");
	const api = {
		getAttachment: async (path: string) => {
			gets.push(path);
			const e = refuse.get(path);
			if (e) throw e;
			await device.onGet(path);
			return { path, bytes: SERVER, content_hash: `server-${path}` };
		},
		pushAttachment: async (
			path: string,
			_content: unknown,
			_mime: string,
			_mtime: number,
			bytes?: ArrayBuffer,
			_route?: string,
			base?: string,
		) => {
			uploads.push(path);
			sent.push({ path, bytes, base });
			if (await device.onPush(path)) return null;
			return { attachment: { content_hash: `pushed-${path}` } };
		},
		sendsAttachmentBase: () => true,
		canMatchAttachmentDigests: async () => false,
		ping: async () => ({ ok: true }),
		health: async () => device.online,
		getManifest: async () => ({ unchanged: true }),
	} as unknown as EngramApi;
	const app = {
		vault: {
			configDir: ".obsidian",
			getRoot: () => root,
			read: async () => "",
			cachedRead: async () => "",
			readBinary: async (f: TFile) => disk.get(f.path) ?? bytesOf(""),
			createBinary: async (p: string, data: ArrayBuffer) => {
				if (fail.create(p)) throw new Error("disk full");
				disk.set(p, data);
				device.onCreate(p);
				return fileAt(p);
			},
			modifyBinary: async (f: TFile, data: ArrayBuffer) => {
				if (fail.modify(f.path)) throw new Error("locked");
				disk.set(f.path, data);
			},
			createFolder: async (p: string) => {
				folders.add(p);
			},
			getAbstractFileByPath: (p: string) => fileAt(p) ?? folderAt(p),
			getFileByPath: fileAt,
			getFolderByPath: folderAt,
			getFiles: () => [...disk.keys()].map(fileAt),
			getMarkdownFiles: () => [],
			getAllLoadedFiles: () => [],
			getName: () => "Test Vault",
		},
		fileManager: {
			trashFile: async (f: TFile) => {
				disk.delete(f.path);
			},
		},
		workspace: { getActiveViewOfType: () => null, getLeavesOfType: () => [] },
	};
	const saved: Saved = from?.saved ?? { seq: 0, id: null, pulls: [], rows: {} };
	const engine: any = new SyncEngine(
		app as never,
		api,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		// As main.ts: every save writes everything.
		async () => {
			saved.seq = engine.getCatchupSeq();
			saved.id = engine.getCatchupId();
			saved.pulls = JSON.parse(JSON.stringify(engine.pullRetries.serialize()));
			saved.rows = JSON.parse(JSON.stringify(engine.exportSyncState()));
		},
		time,
	);
	engine.setCatchupSeq(saved.seq);
	engine.setCatchupId(saved.id);
	engine.pullRetries.hydrate(saved.pulls);
	engine.importSyncState(saved.rows);
	engine.setCrdtManager({
		hasHistory: async () => false,
		projectedText: async () => "",
		closeDoc: () => {},
	});
	engine.setNoteIdMap(new NoteIdMap());
	engine.setReady();
	engine.setCrdtCatchupSince(async (seq: number) => ({
		changes: feed.filter((c) => c.seq > seq),
		has_more: false,
		next_seq: null,
	}));
	const device = {
		engine,
		disk,
		feed,
		time,
		fail,
		refuse,
		gets,
		uploads,
		sent,
		saved,
		online: true,
		onCreate: (_p: string): void => {},
		/** Runs while a download is on its way. */
		onGet: async (_p: string): Promise<void> => {},
		/** Runs while an upload is on its way; true: it landed and was replaced since. */
		onPush: async (_p: string): Promise<boolean> => false,
		file: (p: string) => fileAt(p),
		synced: (p: string, bytes: ArrayBuffer) =>
			engine.patchSyncedRow(p, { hash: fnv1aBase64(bytes), serverHash: `old-${p}` }),
		/** Let the next retry come due and finish. */
		retryDue: async () => {
			time.advance(5 * 60_000);
			await engine.drainPullRetries();
		},
		restart: () => {
			engine.destroy();
			return attachmentDevice(feed, {}, { disk, saved });
		},
	};
	return device;
}
