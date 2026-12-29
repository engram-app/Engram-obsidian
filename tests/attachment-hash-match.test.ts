/**
 * Tests: a replay skips downloading attachments the vault already holds.
 *
 * A first sync into an old, partly matching vault used to GET every
 * attachment row whole, only to log "Attachment unchanged" and throw the
 * bytes away, and the progress bar only moved on changed files, so the sync
 * looked stuck. Now each op-log page's attachment rows that have a local file
 * are proven identical in bulk before the page is applied:
 *  - the synced row already pairs the row's content_hash with this file's
 *    bytes: proven locally, no request;
 *  - otherwise the file's v2 plaintext digest goes to
 *    `POST /attachments/hash-match` (one call per page), and the server says
 *    which rows hold exactly those bytes.
 * A proven row is recorded (hash + serverHash) and never downloaded. Anything
 * unproven (no endpoint, an error, a mismatch, a tombstone in the page)
 * downloads exactly as before. Checked files tick progress separately from
 * downloads, so the recap still counts only real downloads.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { plaintextDigestHex } from "../src/attachment-transfer";
import { fnv1aBase64 } from "../src/content-hash";
import { NoteIdMap } from "../src/crdt/note-id-map";
import type { ProviderRegistry as CrdtManager } from "../src/crdt/provider-registry";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS, type SyncChange, type SyncProgress } from "../src/types";
import { loadWasmCore, resetWasmCore } from "../src/wasm-core";

// The digest is engram_core's (wasm): load it as the plugin does at start.
beforeAll(() => loadWasmCore());
afterAll(() => resetWasmCore());

const LOCAL = new Uint8Array([1, 2, 3]).buffer;
const OTHER = new Uint8Array([9, 9]).buffer;

const att = (path: string, over: Partial<SyncChange> = {}): SyncChange =>
	({
		type: "attachment",
		id: `id-${path}`,
		seq: 1,
		path,
		mime_type: "image/png",
		size_bytes: 3,
		mtime: 1,
		updated_at: "2026-12-11T00:00:00Z",
		deleted: false,
		content_hash: `server-${path}`,
		...over,
	}) as SyncChange;

interface Opts {
	/** Server rows that hold the local bytes, path -> content_hash. */
	serverHolds?: Map<string, string>;
	/** What `matchAttachmentDigests` does instead of answering. */
	matchImpl?: () => Promise<Map<string, string>>;
	localFiles?: Record<string, ArrayBuffer>;
}

function makeEngine(feed: SyncChange[], opts: Opts = {}) {
	const local = new Map(
		Object.entries(opts.localFiles ?? {}).map(([p, b]) => [
			p,
			{ file: new TFile(p, 1, b.byteLength), bytes: b },
		]),
	);
	const asked: Array<Array<{ path: string; plaintext_digest: string }>> = [];
	const matchAttachmentDigests = mock(
		async (items: Array<{ path: string; plaintext_digest: string }>) => {
			asked.push(items);
			if (opts.matchImpl) return opts.matchImpl();
			const want = await plaintextDigestHex(LOCAL);
			const out = new Map<string, string>();
			for (const it of items) {
				const hash = opts.serverHolds?.get(it.path);
				if (hash && it.plaintext_digest === want) out.set(it.path, hash);
			}
			return out;
		},
	);
	const getAttachment = mock(async (path: string) => ({
		path,
		bytes: OTHER,
		content_hash: `server-${path}`,
		mime_type: "image/png",
		size_bytes: 2,
		mtime: 1,
		updated_at: "x",
	}));
	const api = {
		getAttachment,
		matchAttachmentDigests,
		canMatchAttachmentDigests: () => true,
		ping: mock().mockResolvedValue({ ok: true }),
		getManifest: mock().mockResolvedValue({ unchanged: true }),
	} as unknown as EngramApi;
	const app = {
		vault: {
			configDir: ".obsidian",
			read: mock().mockResolvedValue("body"),
			cachedRead: mock().mockResolvedValue("body"),
			readBinary: mock(async (f: TFile) => local.get(f.path)?.bytes ?? new ArrayBuffer(0)),
			createBinary: mock().mockResolvedValue(undefined),
			modifyBinary: mock().mockResolvedValue(undefined),
			createFolder: mock().mockResolvedValue(undefined),
			getAbstractFileByPath: mock((p: string) => local.get(p)?.file ?? null),
			getFileByPath: mock((p: string) => local.get(p)?.file ?? null),
			getFiles: mock(() => [...local.values()].map((l) => l.file)),
			getMarkdownFiles: mock().mockReturnValue([]),
			getName: mock().mockReturnValue("Test Vault"),
			getRoot: () => ({ children: [] }),
		},
		fileManager: { trashFile: mock().mockResolvedValue(undefined) },
		workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
	} as any;
	const engine = new SyncEngine(
		app,
		api,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	const crdt: Partial<CrdtManager> = {
		hasHistory: () => Promise.resolve(false),
		applyRemoteUpdate: () => Promise.resolve(),
		encodeStateVector: () => Promise.resolve(new Uint8Array([0])),
		encodeGenesisUpdate: () => new Uint8Array([1, 2]),
		projectedText: () => Promise.resolve(""),
		closeDoc: () => {},
	};
	engine.setCrdtManager(crdt as unknown as CrdtManager);
	engine.setReady();
	engine.setNoteIdMap(new NoteIdMap());
	engine.setCrdtCatchupSince(async () => ({ changes: feed, has_more: false, next_seq: null }));
	const events: SyncProgress[] = [];
	engine.onSyncProgress = (p) => events.push({ ...p });
	const row = (p: string) => (engine as any).syncState.get(p);
	return { engine, app, getAttachment, matchAttachmentDigests, asked, events, row };
}

describe("replay skips downloading attachments the vault already holds", () => {
	test("a server-confirmed identical file is recorded and never downloaded", async () => {
		const t = makeEngine([att("img/a.png")], {
			localFiles: { "img/a.png": LOCAL },
			serverHolds: new Map([["img/a.png", "server-img/a.png"]]),
		});

		const res = await t.engine.catchUp({ reportProgress: true });

		expect(t.getAttachment).not.toHaveBeenCalled();
		expect(t.app.vault.modifyBinary).not.toHaveBeenCalled();
		expect(t.asked).toEqual([
			[{ path: "img/a.png", plaintext_digest: await plaintextDigestHex(LOCAL) }],
		]);
		expect(t.row("img/a.png")).toMatchObject({
			hash: fnv1aBase64(LOCAL),
			serverHash: "server-img/a.png",
		});
		// Checked, not downloaded: the recap's file count stays 0.
		expect(res.files).toBe(0);
		const pulling = t.events.filter((e) => e.phase === "pulling");
		expect(pulling.some((e) => e.checked === 1 && e.current === 0)).toBe(true);
		expect(pulling.every((e) => e.current === 0)).toBe(true);
	});

	test("a local file that differs downloads as before", async () => {
		const t = makeEngine([att("img/a.png")], {
			localFiles: { "img/a.png": LOCAL },
			serverHolds: new Map(),
		});

		const res = await t.engine.catchUp({ reportProgress: true });

		expect(t.getAttachment).toHaveBeenCalledTimes(1);
		expect(t.app.vault.modifyBinary).toHaveBeenCalledTimes(1);
		expect(res.files).toBe(1);
	});

	test("a local file whose size differs from the row is not asked about", async () => {
		// A remote edit in a steady-state poll: the size alone proves it
		// changed. It is read only right before it is replaced (#882).
		const t = makeEngine([att("img/a.png", { size_bytes: 50 })], {
			localFiles: { "img/a.png": LOCAL },
			serverHolds: new Map([["img/a.png", "server-img/a.png"]]),
		});

		const readFirst: number[] = [];
		t.getAttachment.mockImplementationOnce(async (path: string) => {
			readFirst.push(t.app.vault.readBinary.mock.calls.length);
			return { path, bytes: OTHER, content_hash: `server-${path}` } as never;
		});

		await t.engine.catchUp();

		expect(t.matchAttachmentDigests).not.toHaveBeenCalled();
		expect(readFirst).toEqual([0]);
		expect(t.getAttachment).toHaveBeenCalledTimes(1);
	});

	test("a server match for a different hash than the row proves nothing", async () => {
		const t = makeEngine([att("img/a.png")], {
			localFiles: { "img/a.png": LOCAL },
			serverHolds: new Map([["img/a.png", "a-newer-hash"]]),
		});

		await t.engine.catchUp();

		expect(t.getAttachment).toHaveBeenCalledTimes(1);
	});

	test("an older backend (no endpoint) or a failing call falls back to the download", async () => {
		const t = makeEngine([att("img/a.png")], {
			localFiles: { "img/a.png": LOCAL },
			matchImpl: () => Promise.reject(new Error("Request failed, status 404")),
		});

		const res = await t.engine.catchUp();

		expect(t.getAttachment).toHaveBeenCalledTimes(1);
		expect(res.failed).toBe(0);
	});

	test("only rows with a local file are asked about, all in one call per page", async () => {
		const t = makeEngine([att("img/a.png", { seq: 1 }), att("img/b.png", { seq: 2 })], {
			localFiles: { "img/a.png": LOCAL },
			serverHolds: new Map([["img/a.png", "server-img/a.png"]]),
		});

		await t.engine.catchUp();

		expect(t.matchAttachmentDigests).toHaveBeenCalledTimes(1);
		expect(t.asked[0]?.map((i) => i.path)).toEqual(["img/a.png"]);
		// b.png has no local copy: downloaded.
		expect(t.getAttachment.mock.calls.map((c) => c[0])).toEqual(["img/b.png"]);
	});

	test("a synced row that already pairs the hash with these bytes needs no request", async () => {
		const t = makeEngine([att("img/a.png")], { localFiles: { "img/a.png": LOCAL } });
		(t.engine as any).syncState.set("img/a.png", {
			hash: fnv1aBase64(LOCAL),
			serverHash: "server-img/a.png",
		});

		await t.engine.catchUp();

		expect(t.matchAttachmentDigests).not.toHaveBeenCalled();
		expect(t.getAttachment).not.toHaveBeenCalled();
	});

	test("a file with an open blob_missing issue still downloads, and the issue clears", async () => {
		// The server's blob was lost, then restored (reconcile bumps the seq).
		// Only the download proves the blob is back; skipping it as identical
		// would leave the issue up forever and never re-arm the heal.
		const t = makeEngine([att("img/a.png", { size_bytes: 2 })], {
			localFiles: { "img/a.png": OTHER },
		});
		(t.engine as any).syncState.set("img/a.png", {
			hash: fnv1aBase64(OTHER),
			serverHash: "server-img/a.png",
		});
		(t.engine as any).issues.record({
			path: "img/a.png",
			kind: "attachment",
			category: "blob_missing",
			status: 410,
			message: "blob missing",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});

		await t.engine.catchUp();

		expect(t.getAttachment).toHaveBeenCalledTimes(1);
		expect((t.engine as any).issues.get("img/a.png")).toBeUndefined();
	});

	test("a synced serverHash whose bytes changed locally is not proof", async () => {
		const t = makeEngine([att("img/a.png")], {
			localFiles: { "img/a.png": LOCAL },
			serverHolds: new Map(),
		});
		(t.engine as any).syncState.set("img/a.png", {
			hash: fnv1aBase64(OTHER),
			serverHash: "server-img/a.png",
		});

		await t.engine.catchUp();

		expect(t.getAttachment).toHaveBeenCalledTimes(1);
	});

	test("a path with a tombstone in the same page is never skipped", async () => {
		const t = makeEngine(
			[
				att("img/a.png", { seq: 1 }),
				att("img/a.png", { seq: 2, deleted: true, content_hash: undefined }),
				att("img/a.png", { seq: 3 }),
			],
			{
				localFiles: { "img/a.png": LOCAL },
				serverHolds: new Map([["img/a.png", "server-img/a.png"]]),
			},
		);

		await t.engine.catchUp();

		expect(t.asked.flat().map((i) => i.path)).not.toContain("img/a.png");
		expect(t.getAttachment).toHaveBeenCalled();
	});

	test("earlier live rows of a proven path are skipped with it", async () => {
		const t = makeEngine(
			[att("img/a.png", { seq: 1, content_hash: "older" }), att("img/a.png", { seq: 2 })],
			{
				localFiles: { "img/a.png": LOCAL },
				serverHolds: new Map([["img/a.png", "server-img/a.png"]]),
			},
		);

		await t.engine.catchUp();

		// Downloading the superseded row first would overwrite the matching
		// file with older bytes that the skipped last row never restores.
		expect(t.getAttachment).not.toHaveBeenCalled();
		expect(t.row("img/a.png")?.serverHash).toBe("server-img/a.png");
	});
});
