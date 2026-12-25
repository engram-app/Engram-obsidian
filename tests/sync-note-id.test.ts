/**
 * Tests: Task 5 of the note_id-keyed CRDT rework.
 * - the pull/`changes` apply path (applySyncChange, the merged /sync/changes
 *   feed) learns a note's id into the NoteIdMap.
 * - handleRename re-keys the map (id stable, path moves).
 */
import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { MarkdownView, TFile } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { BaseStore } from "../src/base-store";
import { fnv1a } from "../src/content-hash";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncStore } from "../src/crdt/sync-store";
import { destroyRemoteLog, initRemoteLog } from "../src/remote-log";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { fakeProcess } from "./helpers/fake-process";

// A compliant backend adopts the client_id sent by the plugin and echoes it
// back as the authoritative note.id (per the brief: "server adopts it"). The
// mock models that contract so pushFile's post-response noteIdMap.set (which
// always trusts resp.note.id, since a NON-adopting backend must still be able
// to correct a locally-minted id) doesn't clobber the id under test.
function pushNoteResponse(
	_path: string,
	_content: string,
	_mtime: number,
	_version?: number,
	clientId?: string,
) {
	return Promise.resolve({ note: { id: clientId ?? "server-minted-id" }, chunks_indexed: 1 });
}

const mockApi = {
	pushNote: mock(pushNoteResponse),
	pushNotesBatch: mock().mockRejectedValue({ status: 404 }),
	deleteNote: mock().mockResolvedValue({ deleted: true, path: "" }),
	health: mock().mockResolvedValue(true),
	ping: mock().mockResolvedValue({ ok: true }),
	pushAttachment: mock().mockResolvedValue({ attachment: {} }),
	getAttachment: mock().mockResolvedValue({
		path: "",
		content_base64: "",
		mime_type: "",
		size_bytes: 0,
		mtime: 0,
	}),
	deleteAttachment: mock().mockResolvedValue({ deleted: true, path: "" }),
	getRateLimit: mock().mockResolvedValue(0),
	getManifest: mock().mockResolvedValue(null),
	registerVault: mock().mockResolvedValue({
		id: "v1",
		name: "Test",
		slug: "test",
		is_default: true,
	}),
} as unknown as EngramApi;

const mockApp = {
	vault: {
		configDir: ".obsidian",
		read: mock().mockResolvedValue("body"),
		cachedRead: mock().mockResolvedValue("body"),
		readBinary: mock().mockResolvedValue(new ArrayBuffer(3)),
		getMarkdownFiles: mock().mockReturnValue([]),
		getFiles: mock().mockReturnValue([]),
		getAbstractFileByPath: mock().mockReturnValue(null),
		getFileByPath: mock().mockReturnValue(null),
		modify: mock().mockResolvedValue(undefined),
		process: mock(fakeProcess(() => mockApp.vault)),
		modifyBinary: mock().mockResolvedValue(undefined),
		create: mock().mockResolvedValue(undefined),
		createBinary: mock().mockResolvedValue(undefined),
		createFolder: mock().mockResolvedValue(undefined),
		trash: mock().mockResolvedValue(undefined),
		rename: mock().mockResolvedValue(undefined),
		getName: mock().mockReturnValue("Test Vault"),
	},
	fileManager: { trashFile: mock().mockResolvedValue(undefined) },
	workspace: {
		getActiveViewOfType: mock().mockReturnValue(null),
		getLeavesOfType: mock().mockReturnValue([]),
	},
} as any;

/** Model Obsidian's `vault.rename`: the file MOVES. Lookups find it at the new
 *  path and no longer at the old, its body travels with it, and renaming onto an
 *  occupied path rejects — which is the atomicity the relocation path relies on
 *  when it races a concurrent flush.
 *
 *  Without this the double reports a rename as a silent no-op, and every
 *  assertion about where content ended up is vacuous. */
function modelVaultFs(initial: Record<string, string>): {
	present: Map<string, TFile>;
	bodies: Map<string, string>;
} {
	const present = new Map<string, TFile>();
	const bodies = new Map<string, string>();
	for (const [path, body] of Object.entries(initial)) {
		present.set(path, new TFile(path));
		bodies.set(path, body);
	}
	const lookup = (pth: string) => present.get(pth) ?? null;
	(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation(lookup);
	(mockApp.vault.getAbstractFileByPath as ReturnType<typeof mock>).mockImplementation(lookup);
	for (const read of [mockApp.vault.cachedRead, mockApp.vault.read])
		(read as ReturnType<typeof mock>).mockImplementation((f: TFile) =>
			Promise.resolve(bodies.get(f.path) ?? ""),
		);
	(mockApp.vault.rename as ReturnType<typeof mock>).mockImplementation(
		async (f: TFile, to: string) => {
			if (present.has(to)) throw new Error(`File already exists: ${to}`);
			present.delete(f.path);
			const body = bodies.get(f.path) ?? "";
			bodies.delete(f.path);
			f.path = to;
			present.set(to, f);
			bodies.set(to, body);
		},
	);
	(mockApp.vault.create as ReturnType<typeof mock>).mockImplementation(
		async (pth: string, body: string) => {
			present.set(pth, new TFile(pth));
			bodies.set(pth, body);
		},
	);
	(mockApp.vault.modify as ReturnType<typeof mock>).mockImplementation(
		async (f: TFile, body: string) => {
			bodies.set(f.path, body);
		},
	);
	// `modifyFile` prefers vault.process when present, and the shared stub returns
	// the transformed string without storing it — so any assertion about content
	// written through that route passes or fails for the wrong reason. Model it.
	(mockApp.vault.process as ReturnType<typeof mock>).mockImplementation(
		async (f: TFile, fn: (d: string) => string) => {
			const next = fn(bodies.get(f.path) ?? "");
			bodies.set(f.path, next);
			return next;
		},
	);
	(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockImplementation(
		async (f: TFile) => {
			present.delete(f.path);
			bodies.delete(f.path);
		},
	);
	return { present, bodies };
}

function createEngine(): SyncEngine {
	const engine = new SyncEngine(
		mockApp,
		mockApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	engine.setReady();
	return engine;
}

function flush(ms = 50): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}

/** Declare the server's authoritative {id, path} state for the destructive-op
 *  guard: moveIfIdRelocated refuses to trash a path unless the manifest either
 *  omits it (genuinely renamed away) or lists it under the SAME id. A legit
 *  server rename therefore needs the manifest to reflect the note at its NEW
 *  path — which is what a real fresh manifest says. */
function manifestWith(notes: Array<{ id: string; path: string }>) {
	(mockApi.getManifest as ReturnType<typeof mock>).mockResolvedValue({
		notes: notes.map((n) => ({ ...n, content_hash: "h" })),
		attachments: [],
		total_notes: notes.length,
		total_attachments: 0,
		change_seq: 1,
	});
}

beforeEach(() => {
	(mockApi.getManifest as ReturnType<typeof mock>).mockReset().mockResolvedValue(null);
	(mockApi.pushNote as ReturnType<typeof mock>).mockReset().mockImplementation(pushNoteResponse);
	(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockReset().mockResolvedValue("body");
	(mockApp.vault.read as ReturnType<typeof mock>).mockReset().mockResolvedValue("body");
	(mockApp.vault.getAbstractFileByPath as ReturnType<typeof mock>)
		.mockReset()
		.mockReturnValue(null);
	(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockReset().mockReturnValue(null);
	// `modelVaultFs` installs implementations on these too. Without a reset they
	// leak into later tests, where a stale virtual filesystem can make an
	// assertion pass for reasons the test never set up.
	(mockApp.vault.rename as ReturnType<typeof mock>).mockReset().mockResolvedValue(undefined);
	(mockApp.vault.create as ReturnType<typeof mock>).mockReset().mockResolvedValue(undefined);
	(mockApp.vault.modify as ReturnType<typeof mock>).mockReset().mockResolvedValue(undefined);
	(mockApp.vault.process as ReturnType<typeof mock>)
		.mockReset()
		.mockImplementation(fakeProcess(() => mockApp.vault));
	(mockApp.fileManager.trashFile as ReturnType<typeof mock>)
		.mockReset()
		.mockResolvedValue(undefined);
});

describe("pull/changes apply path learns note_id into the map", () => {
	test("applySyncChange captures id from a merged /sync/changes note entry", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);

		await engine.applySyncChange({
			type: "note",
			id: "id-9",
			seq: 1,
			path: "a.md",
			title: "a",
			content: "body",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
		});

		expect(noteIdMap.get("a.md")).toBe("id-9");
	});
});

describe("handleRename re-keys the map, id unchanged", () => {
	test("moves the id from oldPath to the new path", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("a.md", "id-1");
		engine.setNoteIdMap(noteIdMap);

		const fileB = new TFile("b.md");
		await engine.handleRename(fileB, "a.md");

		expect(noteIdMap.get("a.md")).toBeNull();
		expect(noteIdMap.get("b.md")).toBe("id-1");
	});
});

describe("rename/delete drop stale sync-state (echo-suppression on recreate)", () => {
	// Uses an OVERSIZED .md fixture: in-cap markdown/canvas notes no longer
	// REST-push via pushFile (CRDT-sole), so they record no sync-state entry to
	// assert against. An oversized note (> the CRDT transport cap) is the only
	// remaining REST-push path; the sync-state cleanup on rename/delete is
	// transport-agnostic and exercises the exact same syncState bookkeeping.
	test("handleRename removes the old path's sync-state entry", async () => {
		const engine = createEngine();
		engine.setNoteIdMap(new NoteIdMap());
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);

		// Push a.md so it gets a sync-state entry (recorded content hash).
		engine.handleModify(new TFile("a.md"));
		await flush();
		expect(engine.exportSyncState()["a.md"]).toBeDefined();

		// Rename a.md -> b.md. The old path no longer holds a note, so its stale
		// sync-state must be dropped (else a later create at a.md with the same
		// content echo-suppresses and never syncs).
		await engine.handleRename(new TFile("b.md"), "a.md");

		expect(engine.exportSyncState()["a.md"]).toBeUndefined();
	});

	test("handleDelete removes the deleted path's sync-state entry", async () => {
		const engine = createEngine();
		engine.setNoteIdMap(new NoteIdMap());
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);

		engine.handleModify(new TFile("a.md"));
		await flush();
		expect(engine.exportSyncState()["a.md"]).toBeDefined();

		await engine.handleDelete(new TFile("a.md"));

		expect(engine.exportSyncState()["a.md"]).toBeUndefined();
	});

	// The wiring half of Task 5. The store-level `release()` was covered, but
	// `handleDelete` called the LOCAL-only `delete()`, so the id vanished from
	// data.json while the claim survived in the shared doc — and the doc outlives
	// the process. Same-session a recreate still minted fresh (the local layers
	// hid the entry), so only a restart or a second device saw the resurrection.
	test("handleDelete releases the claim from the shared index", async () => {
		const engine = createEngine();
		const doc = new Y.Doc();
		const shared = doc.getMap<{ note_id: string }>("filemeta_v0");
		const noteIdMap = new NoteIdMap(new SyncStore(shared));
		noteIdMap.set("a.md", "id-dead");
		noteIdMap.flushNow();
		engine.setNoteIdMap(noteIdMap);
		expect(shared.get("a.md")).toEqual({ note_id: "id-dead" });

		await engine.handleDelete(new TFile("a.md"));
		noteIdMap.flushNow();

		expect(shared.has("a.md")).toBe(false);
	});
});

describe("id-keyed move: pull upsert at a new path for a known id RENAMES the old file", () => {
	test("applySyncChange moves the note instead of leaving a duplicate", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-move");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-move", path: "New.md" }]);

		// The old path exists on disk; the new path does not yet.
		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();

		// The server MOVED the row (same id, new path). The pull feed carries only
		// the upsert at the new path — no separate delete for the old path.
		await engine.applySyncChange({
			type: "note",
			id: "id-move",
			seq: 2,
			path: "New.md",
			title: "New",
			content: "body",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
		} as any);

		// A RENAME, not a trash+recreate: Obsidian keeps the file's identity, so
		// open editors follow it and no delete/create pair is fabricated.
		expect(mockApp.vault.rename).toHaveBeenCalledWith(oldFile, "New.md");
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
		expect(noteIdMap.pathForId("id-move")).toBe("New.md");
		expect(noteIdMap.get("Old.md")).toBeNull();
	});

	// A relocation is implemented as read-old + trash-old + create-new, NOT
	// `vault.rename()` — so Obsidian never learns these are "the same" file,
	// and any open editor leaf showing the old file gets orphaned by the
	// trash. Obsidian's own fallback then yanks focus to whatever the leaf
	// showed before, which is the "forced to look at the previous file I was
	// editing" report: a rename performed in the web app trashed the note the
	// user had open in Obsidian, and nothing pointed the editor at its new
	// location.
	test("an id-keyed move redirects an editor leaf open on the old file to the new one", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-redirect");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-redirect", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		const newFile = new TFile("New.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.vault.getAbstractFileByPath as ReturnType<typeof mock>).mockImplementation(
			(p: string) => (p === "New.md" ? newFile : null),
		);

		const leafView = new MarkdownView();
		leafView.file = oldFile;
		const openFile = mock().mockResolvedValue(undefined);
		const leaf = { view: leafView, openFile } as any;
		(mockApp.workspace.getLeavesOfType as ReturnType<typeof mock>).mockReturnValue([leaf]);

		await engine.applySyncChange({
			type: "note",
			id: "id-redirect",
			seq: 2,
			path: "New.md",
			title: "New",
			content: "body",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
		} as any);

		expect(openFile).toHaveBeenCalledWith(newFile);
	});

	// A rename changes no CONTENT, so the merge base is still the note's common
	// ancestor — it just lives under a new key. Deleting it leaves the note with
	// no LCA, and the 3-way merge has nothing to merge against: every subsequent
	// edit reads as a divergence and lands as a keep-both conflict copy, over and
	// over, until a reload rebuilds the base from a full pull.
	//
	// Reported from real use: renaming in the WEB app propagated the rename to
	// Obsidian, then "typing stopped syncing" and Obsidian wrote a conflict file
	// repeatedly. Reloading Obsidian fixed it, which is what proves the lost
	// state was the base and not anything on the server.
	//
	// The LOCAL rename path already gets this right (`baseStore.rename` then
	// `dropPath(old, {dropBase: false})`); the REMOTE leg simply never got the
	// same treatment.
	test("a remote relocation MOVES the merge base instead of deleting it", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-base");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-base", path: "New.md" }]);

		const renamed: Array<[string, string]> = [];
		const deleted: string[] = [];
		(engine as any).baseStore = {
			get: () => ({ content: "ancestor", version: 1, ts: 0 }),
			set: () => {},
			rename: (from: string, to: string) => renamed.push([from, to]),
			delete: (path: string) => deleted.push(path),
		};

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);

		await engine.applySyncChange({
			type: "note",
			id: "id-base",
			seq: 2,
			path: "New.md",
			title: "New",
			content: "body",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
		} as any);

		expect(renamed).toContainEqual(["Old.md", "New.md"]);
		expect(deleted).not.toContain("Old.md");
	});

	test("handleStreamEvent moves on a realtime upsert for a known id (belt-and-suspenders)", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-ws-move");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-ws-move", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();

		// A realtime upsert arrives at the new path with the stable id — no
		// preceding delete broadcast (missed/reordered).
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-ws-move",
			path: "New.md",
			timestamp: 2,
			content: "body",
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(mockApp.vault.rename).toHaveBeenCalledWith(oldFile, "New.md");
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
		expect(noteIdMap.pathForId("id-ws-move")).toBe("New.md");
		expect(noteIdMap.get("Old.md")).toBeNull();
	});

	test("relocation runs even when the new path was echo-suppressed", async () => {
		// The receiver's CRDT room is bound to the old path; incoming channel
		// traffic re-materializes + re-pushes the new path, so it lands in the
		// echo-suppression set. If the realtime upsert at the new path is
		// echo-skipped BEFORE relocation, the room stays bound to the old path
		// and perpetually resurrects it (e2e test_10). Relocation must run first.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-echo-move");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-echo-move", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();
		// This device just pushed the new path -> echo-suppressed.
		(engine as unknown as { markRecentlyPushed(p: string): void }).markRecentlyPushed("New.md");

		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-echo-move",
			path: "New.md",
			timestamp: 2,
			content: "body",
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(mockApp.vault.rename).toHaveBeenCalledWith(oldFile, "New.md");
		expect(noteIdMap.pathForId("id-echo-move")).toBe("New.md");
	});
});

describe("CRDT-managed rename materializes the new path when enroll() no-ops (#189)", () => {
	test("handleStreamEvent writes New.md from the already-synced CRDT doc", async () => {
		// e2e test_10: B already received Old.md live (this session) before A
		// renames it. The original bug was that moveIfIdRelocated TRASHED Old.md
		// and re-keyed the map, but a rename changes no doc content, so no Y.Doc
		// update ever fired onFlushToDisk and enroll() is a per-session no-op for
		// an already-enrolled id — New.md was never written (received=yes
		// materialized=no), and #189 added a CRDT-projection materialize to cover
		// it.
		//
		// Moving the file instead of trashing it removes the hole rather than
		// covering it: the bytes arrive at the new path because they were never
		// deleted. The CRDT backstop still matters where there IS no local source
		// file — that case has its own test below.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-relocate");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-relocate", path: "New.md" }]);

		const fs = modelVaultFs({ "Old.md": "# Rename Test\nunchanged body" });
		const oldFile = fs.present.get("Old.md") as TFile;

		const projectedText = mock().mockResolvedValue("# Rename Test\nunchanged body");
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText,
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		// Realtime rename broadcast — no content/content_hash on the wire, same
		// shape as the server's real "Event: upsert" for a pure path move.
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-relocate",
			path: "New.md",
			timestamp: 2,
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(mockApp.vault.rename).toHaveBeenCalledWith(oldFile, "New.md");
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
		// The outcome #189 cared about, reached by moving rather than re-creating.
		expect(fs.bodies.get("New.md")).toBe("# Rename Test\nunchanged body");
		expect(fs.present.has("Old.md")).toBe(false);
	});

	test("a LIVE-BOUND note whose CRDT handshake hasn't completed does NOT materialize (avoids premature-empty writes)", async () => {
		// A live-bound (open in the editor) note enrolls a room and isSynced() is
		// still false until its STEP2 lands. Its editor/room owns the body, so the
		// upsert must not write — materializing here would risk an empty/partial
		// file (#547 class); it stays on the STEP2->onFlushToDisk path. (An IDLE
		// first delivery is different: it joins no room and may have missed the
		// fan-out, so it materializes from AUTHORITATIVE fetched content — covered
		// in sync-crdt-gate / sync-c1-serverhash.)
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);
		engine.setLiveBoundCheck(() => true);
		(mockApp.vault.create as ReturnType<typeof mock>).mockClear();

		const projectedText = mock().mockResolvedValue("");
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(false),
			projectedText,
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-fresh",
			path: "Fresh.md",
			timestamp: 1,
			title: "Fresh",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(projectedText).not.toHaveBeenCalled();
		expect(mockApp.vault.create).not.toHaveBeenCalled();
	});
});

describe("moveIfIdRelocated materializes the new path from ON-DISK content directly (round 2, e2e test_10 mechanism a)", () => {
	test("writes New.md from the old file's disk content even when isSynced is still false (fresh-boot receiver race)", async () => {
		// CI evidence (backend PR #950): test_10 STILL showed
		// "received=yes materialized=no" on the renamed NEW path even with the
		// #189 materializeRelocated fix present. Root cause: materializeRelocated
		// is correctly gated on `crdt.isSynced(noteId)` (declining avoids the
		// #547 premature-empty-write class), but on a fresh-boot receiver the
		// rename event can arrive before this device's own STEP2 handshake for
		// the note_id has landed THIS session — isSynced() reads false, the gate
		// declines, and nothing ever retries (no timer, no later hook). Relying
		// SOLELY on the CRDT handshake to backfill the new path is unnecessary:
		// the OLD file's on-disk content is already real, trustworthy content
		// (this device received it live before the rename). moveIfIdRelocated
		// should read it and flush it to the new path directly — independent of
		// CRDT session state — closing the race for good.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-fresh-race");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-fresh-race", path: "New.md" }]);

		const fs = modelVaultFs({ "Old.md": "# Rename Test\nreal content already on disk" });
		const oldFile = fs.present.get("Old.md") as TFile;
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();

		// isSynced is FALSE — this device's STEP2 handshake for this note_id has
		// not landed this session (the fresh-boot race). The old materialize
		// path (gated on isSynced) must decline; the fix must not need it.
		const projectedText = mock().mockResolvedValue("");
		engine.setCrdtManager({ isSynced: mock().mockReturnValue(false), projectedText } as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-fresh-race",
			path: "New.md",
			timestamp: 2,
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		// The content reaches the new path by MOVING with the file — no read,
		// trash and re-create, so nothing depends on the CRDT handshake having
		// landed. Asserted as an outcome (where the bytes ended up) rather than
		// which vault call delivered them.
		expect(mockApp.vault.rename).toHaveBeenCalledWith(oldFile, "New.md");
		expect(fs.bodies.get("New.md")).toBe("# Rename Test\nreal content already on disk");
		expect(fs.present.has("Old.md")).toBe(false);
		// The isSynced-gated CRDT backstop must not have been needed at all.
		expect(projectedText).not.toHaveBeenCalled();
	});

	test("does NOT materialize (no source content) when the old file never existed locally — leaves the isSynced-gated backstop in charge", async () => {
		// If this device never had the note on disk at all (only ever knew it
		// via CRDT), there is no on-disk content to read — moveIfIdRelocated's
		// disk-content path must no-op (oldFile null) and defer entirely to the
		// existing isSynced-gated materializeRelocated backstop, unchanged.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-no-disk");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-no-disk", path: "New.md" }]);

		// No file at Old.md locally.
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockReturnValue(null);
		(mockApp.vault.getAbstractFileByPath as ReturnType<typeof mock>).mockReturnValue(null);
		(mockApp.vault.create as ReturnType<typeof mock>).mockClear();
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();

		const projectedText = mock().mockResolvedValue("# from CRDT doc");
		engine.setCrdtManager({ isSynced: mock().mockReturnValue(true), projectedText } as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-no-disk",
			path: "New.md",
			timestamp: 2,
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		// No file to trash, but the isSynced-gated backstop still materializes
		// New.md from the CRDT doc.
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
		expect(projectedText).toHaveBeenCalledWith("id-no-disk");
		expect(mockApp.vault.create).toHaveBeenCalledWith("New.md", "# from CRDT doc");
	});
});

describe("moveIfIdRelocated survives the old file vanishing MID-FLIGHT (round 4, e2e test_10 CI run 28915097812)", () => {
	// Artifact trace (backend run 28915097812, B = device c151add9): the WS
	// delete for the OLD path arrives first and is deferred to a pull; the WS
	// upsert for the NEW path then enters moveIfIdRelocated and suspends on
	// `await manifestOwnerOf` (network). While suspended, the pull applies the
	// delete tombstone and trashes the OLD file. moveIfIdRelocated resumes,
	// cachedRead/trashFile hit the now-gone file and REJECT — and because
	// handleStreamEvent's hoisted call sits OUTSIDE its try/catch, the whole
	// upsert dies as an unhandled rejection: no relocation, no CRDT-branch
	// materialize, no file. received=yes materialized=no, 30s timeout.
	test("trashFile rejecting (concurrent tombstone won the race) must not drop the materialize", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-race-trash");
		// FORCE THE FALLBACK. A relocation now moves the file with `vault.rename`
		// and returns; the read/trash/re-create path below it only runs when that
		// cannot apply (destination already taken, adapter error). This test is
		// about that fallback's guards, so make the rename reject the way Obsidian
		// does when the destination exists.
		(mockApp.vault.rename as ReturnType<typeof mock>).mockRejectedValue(
			new Error("File already exists"),
		);
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-race-trash", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"# Rename Test\ndisk content read before the race",
		);
		(mockApp.vault.create as ReturnType<typeof mock>).mockClear();
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockRejectedValue(
			new Error("File does not exist"),
		);

		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock().mockResolvedValue(""),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		try {
			// Must resolve (not reject) AND still write New.md from the content
			// already read off disk — the trash failing means the concurrent
			// tombstone already removed the old file, which is the outcome the
			// trash wanted anyway.
			await engine.handleStreamEvent({
				event_type: "upsert",
				kind: "note",
				id: "id-race-trash",
				path: "New.md",
				timestamp: 2,
				title: "New",
				folder: "",
				tags: [],
				mtime: 2,
				updated_at: "2026-01-01T00:00:00Z",
			} as any);
		} finally {
			(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockReset();
			(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockResolvedValue(undefined);
		}

		expect(mockApp.vault.create).toHaveBeenCalledWith(
			"New.md",
			"# Rename Test\ndisk content read before the race",
		);
	});

	test("cachedRead rejecting (file gone before the read) falls through to the isSynced backstop", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-race-read");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-race-read", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		// Lookup still returns the TFile (stale handle), but the read rejects —
		// the pull's tombstone deleted the file between lookup and read.
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockRejectedValue(
			new Error("ENOENT: no such file"),
		);
		(mockApp.vault.create as ReturnType<typeof mock>).mockClear();
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();

		const projectedText = mock().mockResolvedValue("# from CRDT doc");
		engine.setCrdtManager({ isSynced: mock().mockReturnValue(true), projectedText } as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		// Must resolve; with no readable disk content the CRDT-branch backstop
		// (materializeRelocated, isSynced=true — STEP2 landed when the old path
		// materialized earlier this session) writes New.md from the doc.
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-race-read",
			path: "New.md",
			timestamp: 2,
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(projectedText).toHaveBeenCalledWith("id-race-read");
		expect(mockApp.vault.create).toHaveBeenCalledWith("New.md", "# from CRDT doc");
	});

	test("cachedRead rejecting AND the isSynced backstop declining triggers an immediate catch-up (final review MINOR-7)", async () => {
		// Neither materialize path can land the note: no disk content to flush
		// (cachedRead rejected) and the CRDT handshake for this note_id hasn't
		// completed yet this session (isSynced=false), so materializeRelocated's
		// backstop also declines. Left alone, the note stays invisible on this
		// device until the next scheduled poll (up to 5 min). The catch block
		// must kick an immediate op-log catch-up to close that window to one
		// replay instead — the missed op carries the relocated content.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-stall-face");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-stall-face", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockRejectedValue(
			new Error("ENOENT: no such file"),
		);

		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(false),
			projectedText: mock().mockResolvedValue(""),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		const catchupSpy = spyOn(engine, "catchupViaSeqReplay").mockResolvedValue(0);

		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-stall-face",
			path: "New.md",
			timestamp: 2,
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(catchupSpy).toHaveBeenCalled();
	});
});

describe("moveIfIdRelocated ignores a stale/out-of-order WS event that would relocate BACKWARD (round 2, e2e test_34 mechanism)", () => {
	test("a late-arriving upsert with an OLDER timestamp and the note's OLD path does not undo an already-applied relocation", async () => {
		// Live-repro evidence (local, 2026-07-08): a folder rename delivered a
		// genuine forward relocation (Old.md -> New.md) that this device applied
		// correctly, immediately followed by a duplicate/reordered upsert
		// broadcast still carrying the OLD path for the SAME note_id (a late
		// echo of the pre-rename create, or the tombstone's own broadcast).
		// moveIfIdRelocated's only precondition was "noteIdMap says id is at a
		// DIFFERENT path than event.path" — true in EITHER direction — so it
		// treated the stale event as a second, backward relocation: re-keyed the
		// map back to Old.md, trashed the just-created New.md, and (with the
		// on-disk materialize fix) recreated Old.md from New.md's content. The
		// old path was then perpetually resurrected (e2e test_34
		// old_paths_cleaned: "File .../Cleanup.md still exists after 30s").
		// Fix: track the timestamp of the last applied relocation per note_id
		// and ignore a relocation instruction whose event is OLDER — it cannot
		// be more current than what this device already applied.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-stale-echo");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-stale-echo", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		const newFile = new TFile("New.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) => {
			if (p === "Old.md") return oldFile;
			if (p === "New.md") return newFile;
			return null;
		});
		// Same content at both paths — only the ORDERING/routing matters here,
		// not a content diff (final review MINOR-8: was a dead per-path ternary).
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"# original content",
		);
		(mockApp.vault.create as ReturnType<typeof mock>).mockClear();
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock(),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		// 1) Genuine forward relocation. The staleness guard now keys off the
		// WS payload's `updated_at` (server clock) — NOT `timestamp` (client
		// receipt time, set in channel.ts) — so it's `updated_at` that must be
		// later here, not `timestamp`.
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-stale-echo",
			path: "New.md",
			timestamp: 100,
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:10Z",
		} as any);

		expect(mockApp.vault.rename).toHaveBeenCalledTimes(1);
		expect(noteIdMap.pathForId("id-stale-echo")).toBe("New.md");

		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();
		(mockApp.vault.create as ReturnType<typeof mock>).mockClear();
		(mockApp.vault.rename as ReturnType<typeof mock>).mockClear();

		// 2) A STALE echo arrives with the OLD path and an OLDER `updated_at`
		// (00:00:00Z < 00:00:10Z) — must be ignored, not treated as a second
		// relocation. `timestamp` is deliberately set NEWER than event 1's (the
		// realistic geometry: client receipt time is always ~now) to prove the
		// guard ignores it and compares `updated_at` instead.
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-stale-echo",
			path: "Old.md",
			timestamp: 200,
			title: "Old",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		// The already-applied forward relocation must stand: nothing is moved or
		// trashed, and the map is not re-keyed backward.
		expect(mockApp.vault.rename).not.toHaveBeenCalled();
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
		expect(noteIdMap.pathForId("id-stale-echo")).toBe("New.md");
	});
});

describe("pull-applied relocations record lastRelocationTs too (final review IMPORTANT-2)", () => {
	test("a stale WS echo after a PULL-applied relocation does not relocate backward", async () => {
		// applySyncChange (the pull/`/sync/changes` path) called moveIfIdRelocated
		// with no eventTs at all, so a relocation applied via pull never recorded
		// lastRelocationTs for that id. A later stale/reordered WS broadcast
		// carrying the pre-rename path then found no recorded timestamp to compare
		// against — the staleness guard silently no-ops (`lastTs !== undefined`
		// is false) — and re-keyed the map BACKWARD to the old path, cross-channel
		// ping-pong.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-pull-then-ws");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-pull-then-ws", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"# original content",
		);
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock(),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		// 1) Pull delivers the forward relocation, `updated_at` far in the future
		// relative to any WS `timestamp` used below.
		await engine.applySyncChange({
			type: "note",
			id: "id-pull-then-ws",
			seq: 2,
			path: "New.md",
			title: "New",
			content: "# original content",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:10Z",
			deleted: false,
		} as any);
		expect(noteIdMap.pathForId("id-pull-then-ws")).toBe("New.md");

		// 2) A stale/reordered WS echo arrives with the OLD path and a `timestamp`
		// that predates the pull's `updated_at` (converted to the same epoch-ms
		// basis) — must be ignored, not re-key the map backward.
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-pull-then-ws",
			path: "Old.md",
			timestamp: 1,
			title: "Old",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(noteIdMap.pathForId("id-pull-then-ws")).toBe("New.md");
	});

	test("an event whose ts TIES the last-applied ts now APPLIES (last-write-wins), so a shared-op rename is not self-blocked (e2e test_34)", async () => {
		// A folder rename shares ONE server `updated_at` across every touched row,
		// so the old-leg delete, the id-keyed move, and the new-path upsert collide
		// on the exact same eventTs. A `<=` guard dropped the move that advances
		// canonical to the new path once a same-ts sibling had stamped the
		// watermark — canonical stayed OLD and the new-path upsert was then rejected
		// (received=yes materialized=no). The guard is now strict `<`: a tie
		// applies. This is safe because (a) distinct server ops get distinct
		// `updated_at`, so a real tie is always the SAME op targeting the SAME path;
		// (b) a genuine duplicate no-ops via the priorPath === newPath early-return;
		// (c) a genuinely-OLDER event (older updated_at) is still refused — the next
		// test pins that backward-stale guard, which `<` does not weaken.
		// Consequence for an artificial tie between two DIFFERENT targets: the
		// last-delivered relocation wins (below, the second event re-keys to Old).
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-tie");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-tie", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"# original content",
		);
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock(),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		const tieTs = Date.parse("2026-01-01T00:00:10Z");
		await engine.applySyncChange({
			type: "note",
			id: "id-tie",
			seq: 2,
			path: "New.md",
			title: "New",
			content: "# original content",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:10Z",
			deleted: false,
		} as any);
		expect(noteIdMap.pathForId("id-tie")).toBe("New.md");

		// A second relocation event whose `updated_at` ties the pull's exact
		// epoch-ms value. Under strict `<` this now APPLIES (last-write-wins on a
		// tie), so canonical re-keys to Old. `timestamp` (client receipt) is
		// irrelevant to the guard — set it to something else to prove that.
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-tie",
			path: "Old.md",
			timestamp: tieTs + 999,
			title: "Old",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:10Z",
		} as any);

		expect(noteIdMap.pathForId("id-tie")).toBe("Old.md");
	});
});

describe("WS staleness guard uses server-clock `updated_at`, not client-receipt `timestamp` (re-review clock-base fix)", () => {
	test("a stale WS backward event with a NOW `timestamp` but an older `updated_at` is refused after a forward pull", async () => {
		// Realistic geometry that the bug missed: `timestamp` is Date.now() at
		// client receipt (channel.ts), so a WS event delivered AFTER a pull is
		// applied almost always carries a LATER `timestamp` than the pull's
		// server-clock relocation — even when the WS event itself is stale
		// (its `updated_at` predates the pull's). Comparing `timestamp` against
		// the pull's `updated_at`-derived baseline therefore fails open: the
		// stale event reads as newer and re-keys the map backward, trashing the
		// just-applied forward relocation and permanently refusing the
		// corrective pull (its `updated_at` never exceeds the wrongly-recorded
		// receipt-time baseline). Fixed by keying the WS side off
		// `event.updated_at` too (src/sync.ts moveIfIdRelocated call site).
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-pingpong");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-pingpong", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"# original content",
		);
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock(),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		// 1) Pull applies the forward relocation at server ts T2.
		await engine.applySyncChange({
			type: "note",
			id: "id-pingpong",
			seq: 2,
			path: "New.md",
			title: "New",
			content: "# original content",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:10Z", // T2
			deleted: false,
		} as any);
		expect(noteIdMap.pathForId("id-pingpong")).toBe("New.md");

		// 2) A stale WS backward event arrives: `updated_at` = T1 < T2, but
		// `timestamp` (client receipt) is NOW — always later than any past
		// server ts. Must be refused.
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-pingpong",
			path: "Old.md",
			timestamp: Date.now(), // T1
			title: "Old",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z", // T1 < T2
		} as any);

		expect(noteIdMap.pathForId("id-pingpong")).toBe("New.md");
	});
});

describe("moveIfIdRelocated's disk-content flush must be create-only (final review CRITICAL-1)", () => {
	test("does not overwrite content a concurrent flush already wrote to newPath during the suspend window", async () => {
		// moveIfIdRelocated suspends on cachedRead + trashFile awaits while
		// holding the OLD file's now-stale bytes. If a concurrent doc-triggered
		// flush (e.g. another applyChange racing this same upsert) writes NEWER
		// content to newPath during that window, flushFromCrdt's modify-if-
		// exists semantics would clobber it with the stale bytes on resume.
		// Fix: re-check newPath for existence right before flushing (mirrors
		// materializeRelocated's own exists check) and skip when something else
		// already landed there.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-race-overwrite");
		// FORCE THE FALLBACK. A relocation now moves the file with `vault.rename`
		// and returns; the read/trash/re-create path below it only runs when that
		// cannot apply (destination already taken, adapter error). This test is
		// about that fallback's guards, so make the rename reject the way Obsidian
		// does when the destination exists.
		(mockApp.vault.rename as ReturnType<typeof mock>).mockRejectedValue(
			new Error("File already exists"),
		);
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-race-overwrite", path: "New.md" }]);
		// Stale means synced once: text this device never synced is kept as a
		// conflict copy instead (#840, rename-old-leg-keeps-edit.test.ts).
		engine.importSyncState({
			"Old.md": { hash: fnv1a("# stale content read before the rename") },
		});

		const oldFile = new TFile("Old.md");
		const newFile = new TFile("New.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		// oldFile reads as the stale pre-rename content; newFile (once it
		// exists) reads as whatever the concurrent flush already wrote —
		// distinct content, so flushFromCrdt's idempotency check (skip when
		// disk already holds exactly `content`) can't mask a real overwrite.
		const onDisk = (f: TFile) =>
			Promise.resolve(
				f.path === "Old.md"
					? "# stale content read before the rename"
					: "# newer content the concurrent flush already wrote",
			);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockImplementation(onDisk);
		// Read once more right before the trash, for a save in between (#868).
		(mockApp.vault.read as ReturnType<typeof mock>).mockImplementation(onDisk);
		(mockApp.vault.getAbstractFileByPath as ReturnType<typeof mock>).mockReturnValue(null);
		(mockApp.vault.create as ReturnType<typeof mock>).mockClear();
		(mockApp.vault.modify as ReturnType<typeof mock>).mockClear();
		// Model the race: trashFile's await is the suspend window. By the time
		// it resolves, a concurrent flush has already created New.md with newer
		// content — getAbstractFileByPath must now report it.
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockImplementation(async () => {
			(mockApp.vault.getAbstractFileByPath as ReturnType<typeof mock>).mockReturnValue(
				newFile,
			);
		});
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock(),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		try {
			await engine.handleStreamEvent({
				event_type: "upsert",
				kind: "note",
				id: "id-race-overwrite",
				path: "New.md",
				timestamp: 2,
				title: "New",
				folder: "",
				tags: [],
				mtime: 2,
				updated_at: "2026-01-01T00:00:00Z",
			} as any);
		} finally {
			(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockReset();
			(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockResolvedValue(undefined);
		}

		// The just-landed content at New.md must survive untouched — the
		// relocation must never write the old file's stale bytes over it.
		expect(mockApp.vault.modify).not.toHaveBeenCalled();
		expect(mockApp.vault.create).not.toHaveBeenCalled();
	});
});

describe("pushFile echo suppression covers the CRDT-managed branch (e2e test_37 content-loss mechanism)", () => {
	// Root cause (CI backend PR #950, plugin e7e0e4f): a note's own
	// materialize write (e.g. applyChange's CRDT-discovery flushFromCrdt, or
	// materializeRelocated) fires Obsidian's vault create/modify event same as
	// a real edit. pushFile's echo-hash check (skip when disk content matches
	// the last-synced hash) previously ran ONLY in the legacy REST branch,
	// AFTER the CRDT branch had already returned — so a CRDT-managed note's
	// self-materialize echo unconditionally diffed unchanged content into the
	// Y.Doc via applyLocalEdit. If the Y.Doc had meanwhile advanced (a
	// concurrent remote update — e.g. a second API append landing a moment
	// later), that diff computed a stale delta and transmitted it, erasing
	// the just-arrived remote content. Hoisting the echo check above the CRDT
	// branch closes this for both paths.
	test("does not re-diff already-synced content into CRDT on a self-materialize echo", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);
		const applyLocalEdit = mock(async (_id: string, c: string) => c);
		engine.setCrdtManager({ applyLocalEdit } as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}) } as any);
		engine.setCrdtLiveCheck(() => true);

		// Discovery via pull: applyChange's CRDT-discovery branch calls
		// flushFromCrdt, which records the written content's hash as the
		// last-synced baseline (recordCrdtBaseline) and confirms the id.
		const content = "# Append Test\nOriginal content.";
		await engine.applySyncChange({
			id: "id-echo",
			path: "Notes/Echo.md",
			title: "Echo",
			content,
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
			version: 1,
		} as any);

		// Simulate Obsidian firing vault create/modify for that exact disk
		// write (the self-materialize echo) — pushFile reads the SAME content
		// flushFromCrdt just wrote; nothing has changed since the last sync.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(content);
		applyLocalEdit.mockClear();
		(mockApi.pushNote as ReturnType<typeof mock>).mockClear();

		const file = new TFile("Notes/Echo.md", Date.now());
		await (engine as any).pushFile(file);

		expect(applyLocalEdit).not.toHaveBeenCalled();
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("guard-rail: a genuine local edit after the same discovery still routes through CRDT", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);
		const applyLocalEdit = mock(async (_id: string, c: string) => c);
		engine.setCrdtManager({ applyLocalEdit } as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}) } as any);
		engine.setCrdtLiveCheck(() => true);

		await engine.applySyncChange({
			id: "id-real-edit",
			path: "Notes/RealEdit.md",
			title: "RealEdit",
			content: "# RealEdit\nOriginal.",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
			version: 1,
		} as any);
		// CRDT-sole oracle: a server-known note routes CRDT only once it has a
		// recorded crdtHead. The REST pull confirms the id but the head is delivered
		// over the CRDT channel (absent in this unit); seed it directly.
		(engine as unknown as { setCrdtHead(p: string, h: string): void }).setCrdtHead(
			"Notes/RealEdit.md",
			"server-head",
		);

		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"# RealEdit\nOriginal.\nA genuine local edit.",
		);
		applyLocalEdit.mockClear();

		const file = new TFile("Notes/RealEdit.md", Date.now());
		await (engine as any).pushFile(file);

		expect(applyLocalEdit).toHaveBeenCalled();
	});
});

describe("a successful CRDT push updates the echo-hash baseline (final review IMPORTANT-4)", () => {
	// Root cause: a successful `consumed` CRDT push (routeModify -> true) never
	// updated syncState's hash. The hoisted echo-hash gate at the top of
	// pushFile therefore kept comparing against the last-FLUSHED baseline
	// (from discovery/pull), not the last-TRANSMITTED content. Edit -> CRDT
	// push -> undo back to the original content hash-matches the stale
	// baseline and is echo-skipped: the revert never reaches the Y.Doc.
	test("edit, CRDT push, then revert-to-baseline must still route through CRDT (not echo-skip)", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);
		const applyLocalEdit = mock(async (_id: string, c: string) => c);
		engine.setCrdtManager({ applyLocalEdit } as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}) } as any);
		engine.setCrdtLiveCheck(() => true);

		// Discovery establishes the last-FLUSHED baseline.
		const original = "# Revert Test\nOriginal content.";
		await engine.applySyncChange({
			id: "id-revert",
			path: "Notes/Revert.md",
			title: "Revert",
			content: original,
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
			version: 1,
		} as any);
		// CRDT-sole oracle: seed the server head so this server-known note routes
		// CRDT (the head normally arrives over the CRDT channel, absent here).
		(engine as unknown as { setCrdtHead(p: string, h: string): void }).setCrdtHead(
			"Notes/Revert.md",
			"server-head",
		);

		// User edits the note and it pushes through CRDT (consumed=true).
		const edited = "# Revert Test\nOriginal content.\nA local edit.";
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(edited);
		applyLocalEdit.mockClear();
		const file = new TFile("Notes/Revert.md", Date.now());
		await (engine as any).pushFile(file);
		expect(applyLocalEdit).toHaveBeenCalled();

		// User undoes back to the original content. Without recording the
		// transmitted hash on the prior push, syncState still holds the
		// discovery-time baseline (hash(original)) — which this revert's disk
		// content also hashes to, so it would be wrongly echo-skipped.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(original);
		applyLocalEdit.mockClear();
		await (engine as any).pushFile(file);

		expect(applyLocalEdit).toHaveBeenCalled();
	});
});

describe("resetForVaultChange clears the relocation-guard's per-vault state (final review MINOR-6)", () => {
	test("a relocation timestamp recorded under the OLD vault must not stale-gate an event after a vault switch", async () => {
		// lastRelocationTs is keyed by note_id, but note_ids are only unique
		// WITHIN a vault — resetForVaultChange (fired on a vault switch) must
		// drop it along with the rest of the per-vault bookkeeping, or a
		// timestamp recorded for "id-x" under the old vault could wrongly
		// stale-gate a genuine relocation for an unrelated "id-x" in the new
		// vault.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-vault-switch");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-vault-switch", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : null,
		);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"# original content",
		);
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock(),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		// Record a relocation timestamp far in the future.
		await engine.applySyncChange({
			type: "note",
			id: "id-vault-switch",
			seq: 2,
			path: "New.md",
			title: "New",
			content: "# original content",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:10Z",
			deleted: false,
		} as any);
		expect(noteIdMap.pathForId("id-vault-switch")).toBe("New.md");

		await engine.resetForVaultChange();

		// New vault, same (coincidentally reused) id, at a path this device
		// still maps to New.md locally — a genuine relocation delivered with an
		// OLDER-looking timestamp than the stale pre-switch record must not be
		// rejected as stale; the guard's state belongs to the vault that's gone.
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-vault-switch",
			path: "Old.md",
			timestamp: 1,
			title: "Old",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(noteIdMap.pathForId("id-vault-switch")).toBe("Old.md");
	});
});

describe("eventToOp timestamp honesty (repo-review 2026-08)", () => {
	test("absent mtime/updated_at pass through as undefined, never a client-clock fabrication", () => {
		// eventToOp stamped `Date.now()` / `new Date().toISOString()` when the WS
		// event lacked the fields. handleStreamEvent's own guard (4453-4466)
		// documents why a client-receipt time must become undefined instead: a
		// fabricated now-timestamp is almost always newer than any genuine server
		// updated_at, so any consumer comparing clocks (the relocation staleness
		// guard, or a future one) is poisoned in the stale direction for the rest
		// of the session. Absence must stay absence.
		const engine = createEngine() as unknown as {
			eventToOp(
				event: Record<string, unknown>,
				content: string | undefined,
				id: string,
			): { mtime?: number; updated_at?: string };
		};
		const op = engine.eventToOp(
			{ event_type: "upsert", path: "A.md", timestamp: 123 },
			"body",
			"id-1",
		);
		expect(op.updated_at).toBeUndefined();
		expect(op.mtime).toBeUndefined();
	});

	test("present mtime/updated_at pass through unchanged", () => {
		const engine = createEngine() as unknown as {
			eventToOp(
				event: Record<string, unknown>,
				content: string | undefined,
				id: string,
			): { mtime?: number; updated_at?: string };
		};
		const op = engine.eventToOp(
			{
				event_type: "upsert",
				path: "A.md",
				mtime: 42,
				updated_at: "2026-01-01T00:00:10Z",
			},
			"body",
			"id-1",
		);
		expect(op.mtime).toBe(42);
		expect(op.updated_at).toBe("2026-01-01T00:00:10Z");
	});
});

describe("moveIfIdRelocated must not discard content when newPath exists but is EMPTY (e2e test_34, 0-byte clobber)", () => {
	// The 5-of-7-red-nights folder-rename failure. Two code paths race for the
	// new path and BOTH behave 'correctly' in isolation:
	//
	//   1. CRDT discovery (sync.ts) calls flushFromCrdt(newPath, content) for a
	//      note this device has never had on disk. flushFromCrdt's content-loss
	//      guard is gated on `file instanceof TFile`, so on the CREATE branch an
	//      empty `content` is written with no guard at all -> 0-byte file.
	//
	//   2. moveIfIdRelocated reads the OLD file's real body, then hits its
	//      CREATE-ONLY GUARD: `if (getAbstractFileByPath(newPath))` -> skip.
	//
	// The guard's own comment states its assumption -- that an existing newPath
	// means "a CONCURRENT doc-triggered flush already wrote content" whose bytes
	// are newer than ours. That assumption is FALSE when the concurrent flush
	// wrote an EMPTY placeholder, and the skip then throws away the only copy of
	// the body. B is left with a 0-byte note forever; wait_for_delivery's
	// non-empty guard never satisfies and the test times out at 120s.
	//
	// "Exists" is not "has content".
	test("an empty placeholder at newPath does NOT suppress the flush of real content", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("E2E/RenameFolder34/Note1.md", "id-empty-target");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-empty-target", path: "E2E/RenamedFolder34/Note1.md" }]);

		const oldFile = new TFile("E2E/RenameFolder34/Note1.md");
		// The 0-byte placeholder CRDT discovery just created at the new path.
		const emptyNewFile = new TFile("E2E/RenamedFolder34/Note1.md");

		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "E2E/RenameFolder34/Note1.md"
				? oldFile
				: p === "E2E/RenamedFolder34/Note1.md"
					? emptyNewFile
					: null,
		);
		(mockApp.vault.getAbstractFileByPath as ReturnType<typeof mock>).mockImplementation(
			(p: string) =>
				p === "E2E/RenamedFolder34/Note1.md"
					? emptyNewFile
					: p === "E2E/RenameFolder34/Note1.md"
						? oldFile
						: null,
		);
		// Old path holds the real body; the new-path placeholder is empty.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockImplementation((f: TFile) =>
			Promise.resolve(f === oldFile ? "# Note 1\nIn old folder" : ""),
		);
		(mockApp.vault.modify as ReturnType<typeof mock>).mockClear();
		(mockApp.vault.create as ReturnType<typeof mock>).mockClear();

		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock().mockResolvedValue(""),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-empty-target",
			path: "E2E/RenamedFolder34/Note1.md",
			timestamp: 2,
			title: "Note1",
			folder: "E2E/RenamedFolder34",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		// The body must reach the new path. The file already exists, so
		// flushFromCrdt takes its modify branch.
		expect(mockApp.vault.modify).toHaveBeenCalledWith(emptyNewFile, "# Note 1\nIn old folder");
	});

	test("a NON-empty file at newPath still suppresses the flush (the guard's real purpose)", async () => {
		// The guard exists for a reason: a concurrent doc-triggered flush that
		// wrote REAL content must not be overwritten with the old file's bytes,
		// which are never newer. Narrowing it to "empty only" must not weaken
		// that -- this is the regression fence for the fix above.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Old.md", "id-nonempty-target");
		engine.setNoteIdMap(noteIdMap);
		manifestWith([{ id: "id-nonempty-target", path: "New.md" }]);

		const oldFile = new TFile("Old.md");
		const freshNewFile = new TFile("New.md");

		(mockApp.vault.getFileByPath as ReturnType<typeof mock>).mockImplementation((p: string) =>
			p === "Old.md" ? oldFile : p === "New.md" ? freshNewFile : null,
		);
		(mockApp.vault.getAbstractFileByPath as ReturnType<typeof mock>).mockImplementation(
			(p: string) => (p === "New.md" ? freshNewFile : p === "Old.md" ? oldFile : null),
		);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockImplementation((f: TFile) =>
			Promise.resolve(f === oldFile ? "stale old bytes" : "# winner from the CRDT doc"),
		);
		(mockApp.vault.modify as ReturnType<typeof mock>).mockClear();

		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock().mockResolvedValue(""),
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: "id-nonempty-target",
			path: "New.md",
			timestamp: 2,
			title: "New",
			folder: "",
			tags: [],
			mtime: 2,
			updated_at: "2026-01-01T00:00:00Z",
		} as any);

		expect(mockApp.vault.modify).not.toHaveBeenCalledWith(freshNewFile, "stale old bytes");
	});
});

describe("a remote rename must not kill the renamed note's live sync", () => {
	// Reported live 2026-08-18: renaming a note in the web app propagated the
	// rename to Obsidian, and then typing in either client stopped syncing.
	// Obsidian's plugin log:
	//
	//   ws     Event: delete note: n41
	//   ws     Event: upsert note: n426
	//   vault  create .../mommy v5.md      <- new file
	//   vault  delete .../mommy v4.md      <- old file
	//   crdt   fan-out skip (recent local delete): 01a011f9-...
	//   crdt   op-replay skip (recent/pending local delete): 01a011f9-...
	//   error  getYText failed: NoteDestroyedError: Note was destroyed
	//
	// A rename is broadcast as two frames, and the server orders them
	// deliberately — new path's upsert first, old path's delete second — so the
	// receiver relocates the id before the delete arrives and the delete then
	// reads as a relocation leg. The client dropped that ordering on the floor:
	// each frame was applied as its own un-awaited async task. When the delete
	// won the race, `pathForId` still answered the OLD path, the rename read as
	// a genuine death, and the id was tombstoned for the 60s delete-wins window
	// with its Y.Doc destroyed — which is precisely the two skips and the
	// NoteDestroyedError above.
	const ID = "01a011f9-3b85-79b3-af2f-de167b256949";
	const OLD = "mommy v4.md";
	const NEW = "mommy v5.md";

	/** Wire a rename's two frames into the engine and report what survived. */
	async function renameOverTheWire(order: "server" | "delete-first") {
		const fs = modelVaultFs({ [OLD]: "hello" });
		// Trashing dispatches Obsidian's vault delete event — the boundary the
		// tombstone crosses, so the bug is invisible without it.
		(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockImplementation(
			async (f: TFile) => {
				fs.present.delete(f.path);
				fs.bodies.delete(f.path);
				await engine.handleDelete(f);
			},
		);
		manifestWith([{ id: ID, path: NEW }]);

		const engine = createEngine();
		const map = new NoteIdMap();
		map.set(OLD, ID);
		engine.setNoteIdMap(map);

		const removeDoc = mock().mockResolvedValue(undefined);
		engine.setCrdtManager({
			isSynced: mock().mockReturnValue(true),
			projectedText: mock().mockResolvedValue("hello"),
			removeDoc,
		} as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

		const upsert = {
			event_type: "upsert",
			kind: "note",
			id: ID,
			path: NEW,
			timestamp: 2,
			updated_at: "2026-01-01T00:00:02Z",
		} as any;
		const del = {
			event_type: "delete",
			kind: "note",
			id: ID,
			path: OLD,
			timestamp: 3,
			updated_at: "2026-01-01T00:00:03Z",
		} as any;

		// Fire-and-forget, exactly as main.ts's `channel.onEvent` does — the
		// engine, not the call site, is what must impose order.
		const frames = order === "server" ? [upsert, del] : [del, upsert];
		await Promise.all(frames.map((f) => engine.handleStreamEvent(f)));
		await flush();
		return { fs, map, removeDoc, engine };
	}

	test("server order: the note is MOVED, and its CRDT room is never torn down", async () => {
		const { fs, map, removeDoc } = await renameOverTheWire("server");

		expect([...fs.present.keys()]).toEqual([NEW]);
		expect(map.pathForId(ID)).toBe(NEW);
		// The whole point of ordering the upsert first: the id relocates, the
		// delete reads as the old leg, and the live doc is left alone.
		expect(removeDoc).not.toHaveBeenCalled();
	});

	test("delete-first: the id is NOT left tombstoned, so live updates still land", async () => {
		// Even with the legs reversed the note must not end up muted. This is the
		// state the user hit: file renamed correctly, note silently deaf.
		const { fs, map, engine } = await renameOverTheWire("delete-first");

		expect([...fs.present.keys()]).toEqual([NEW]);
		expect(map.pathForId(ID)).toBe(NEW);

		// Assert the literal symptom. A tombstoned id makes BOTH convergence
		// paths refuse the note by id, each announcing itself in the log — those
		// two lines are what the user's report contained. Matching on their text
		// keeps the test tied to the reported failure rather than to whichever
		// internal branch happens to reach them.
		//
		// Asserted as "no line anywhere matches", never "the last line was X":
		// rlog is a process singleton, so a spy on it sees every line the engine
		// emits, and an index-based assertion silently drifts with unrelated logging.
		const lines: string[] = [];
		const log = initRemoteLog() as unknown as Record<string, unknown>;
		for (const level of ["info", "warn", "error", "debug"]) {
			log[level] = (_cat: string, msg: string) => void lines.push(msg);
		}
		try {
			await engine.applyPushedNoteUpdate(ID, Y.encodeStateAsUpdate(new Y.Doc()), "h");
			await engine.catchupViaSeqReplay?.();
			expect(lines.filter((l) => l.includes("recent local delete"))).toEqual([]);
			expect(lines.filter((l) => l.includes("recent/pending local delete"))).toEqual([]);
		} finally {
			await destroyRemoteLog();
		}
	});
});

describe("the file follows its identity when a note is relocated remotely", () => {
	// The bug users saw as "it deleted and remade my note". A remote rename
	// arrives as IDENTITY first: the map is moved early (doc-ready announce,
	// discovery) and the file is not. By the time the rename's upsert applies,
	// `pathForId` already reports the new location, so the relocation check
	// concludes there is nothing to move, the create branch finds the target
	// empty and writes a NEW file, and the delete leg trashes the old one.
	//
	// Traced live 2026-08-18:
	//   1/3 upsert id=01a011f9 -> n426 mapSaysIdLivesAt=n426
	//   2/3 SKIPPED (map already at target) targetOnDisk=false
	//   3/3 CREATING n426
	//
	// So the move has to happen when identity moves, which is the only moment
	// both the old and new path are known.
	test("claiming a note at a new path MOVES its file there", async () => {
		const fs = modelVaultFs({ "Old.md": "body" });
		const engine = createEngine();
		const map = new NoteIdMap();
		map.set("Old.md", "id-1");
		engine.setNoteIdMap(map);
		// A REAL BaseStore, not a stub: the assertion is that the entry moves keys,
		// which a stub with a hand-written `rename` would satisfy by construction.
		const bases = new BaseStore(
			{ read: async () => "", write: async () => {}, exists: async () => false } as never,
			"bases.json",
		);
		bases.set("Old.md", "body", 1);
		(engine as unknown as { baseStore: BaseStore | null }).baseStore = bases;

		// Identity moves — exactly what the announce/discovery path does.
		map.set("New.md", "id-1");
		await flush();

		expect([...fs.present.keys()]).toEqual(["New.md"]);
		expect(fs.bodies.get("New.md")).toBe("body");
		// The merge base must travel with the note. The rename echo guard returns
		// early assuming the mover re-keyed it; a base stranded on the old path
		// leaves the next convergence with no common ancestor, which it resolves
		// by writing a conflict copy — the other half of the user's report.
		expect(bases.get("New.md")).toBeDefined();
		expect(bases.get("Old.md")).toBeUndefined();
	});

	test("a claim for a brand-new note creates nothing and moves nothing", async () => {
		const fs = modelVaultFs({ "Other.md": "other" });
		const engine = createEngine();
		const map = new NoteIdMap();
		engine.setNoteIdMap(map);

		map.set("Fresh.md", "id-fresh");
		await flush();

		// No prior claim, so there is no move to make — and nothing else is touched.
		expect([...fs.present.keys()]).toEqual(["Other.md"]);
	});

	test("an occupied target is left alone — convergence owns that, not this", async () => {
		const fs = modelVaultFs({ "Old.md": "mine", "New.md": "someone else" });
		const engine = createEngine();
		const map = new NoteIdMap();
		map.set("Old.md", "id-1");
		engine.setNoteIdMap(map);

		map.set("New.md", "id-1");
		await flush();

		expect(fs.bodies.get("New.md")).toBe("someone else");
		// Asserted on the CALL, not just the outcome: the vault double rejects an
		// occupied destination, so the bytes survive either way and an
		// outcome-only assertion passes even with the guard deleted (it did).
		// The guard's job is to not attempt the move at all — attempting it means
		// a thrown rename and a spurious warning on every legitimate race.
		expect(mockApp.vault.rename).not.toHaveBeenCalled();
	});

	test("the move survives a vault switch (rebind re-attaches the handler)", async () => {
		const fs = modelVaultFs({ "A.md": "body" });
		const engine = createEngine();
		const map = new NoteIdMap();
		engine.setNoteIdMap(map);
		// Vault change replaces the index room's store; the handler lives on the
		// store, so without re-attaching, relocations stop following silently.
		map.rebind(new SyncStore(new Y.Doc().getMap("filemeta_v0")));

		map.set("A.md", "id-1");
		map.set("B.md", "id-1");
		await flush();

		expect([...fs.present.keys()]).toEqual(["B.md"]);
	});
});

describe("materializing a note that already exists elsewhere MOVES it", () => {
	// Whichever path wins the race to put bytes at a renamed note's new location
	// -- the id-keyed mover, the discovery create, the CRDT flush -- the loser
	// sees an occupied target and degrades to create-here + trash-there. Traced
	// live 2026-08-18:
	//
	//   Id-keyed move: skipping stale disk flush for n426 -- already holds
	//     content (a concurrent flush won the race)
	//   vault create .../mommy v15.md
	//   vault delete .../mommy v14.md
	//
	// The bytes were right and the file was new, so Obsidian closed the tab and
	// reset the note's identity. They all funnel through createFileWithFolders,
	// so the note's own id is what decides create-vs-move, once, for all of them.
	test("a create for a path whose note lives elsewhere renames instead", async () => {
		// Isolates the FUNNEL. The eager move that runs when identity relocates is
		// covered above; this is the fallback for when that move loses the race,
		// which is what the prod log showed ("already holds content — a concurrent
		// flush won the race"). The funnel's only input is the recorded origin, so
		// the test supplies exactly that and nothing else.
		const fs = modelVaultFs({ "Old.md": "old body" });
		const engine = createEngine();
		engine.setNoteIdMap(new NoteIdMap());
		(
			engine as unknown as { relocatedFrom: Map<string, { from: string; timer: number }> }
		).relocatedFrom.set("New.md", { from: "Old.md", timer: 0 });

		await (
			engine as unknown as { createFileWithFolders(p: string, c: string): Promise<void> }
		).createFileWithFolders("New.md", "new body");

		// Moved, not duplicated — and critically nothing left at the old name for
		// a delete leg to clean up afterwards, which is what made Obsidian treat
		// the note as brand new.
		expect([...fs.present.keys()]).toEqual(["New.md"]);
		expect(fs.bodies.get("New.md")).toBe("new body");
		expect(mockApp.vault.rename).toHaveBeenCalled();
	});

	test("a genuinely new note is still created, not moved", async () => {
		const fs = modelVaultFs({});
		const engine = createEngine();
		engine.setNoteIdMap(new NoteIdMap());

		await (
			engine as unknown as {
				createFileWithFolders(p: string, c: string): Promise<void>;
			}
		).createFileWithFolders("Fresh.md", "hello");

		expect(fs.bodies.get("Fresh.md")).toBe("hello");
		expect(mockApp.vault.rename).not.toHaveBeenCalled();
	});
});

describe("the origin survives a move the store never announced", () => {
	// The live `relocatedFrom` record only exists when the relocation ran through
	// the store's claim path. In the field the map is reached other ways -- the
	// doc-ready announce, catch-up, discovery -- and by the time anything
	// observable happens the map already answers the new path with no record of
	// the old one. Traced live 2026-08-18:
	//
	//   rename-trace 1/3 upsert -> n426 mapSaysIdLivesAt=n426   (already moved)
	//   rename-trace 3/3 CREATING n426
	//   vault create .../mommy v17.md
	//   vault delete .../mommy v16.md
	//
	// data.json's cached mapping is not erased by a claim, so it still remembers
	// where the note was, and that is enough to turn the create back into a move.
	test("a create still becomes a move using the cached origin", async () => {
		const fs = modelVaultFs({ "Old.md": "old body" });
		const engine = createEngine();
		const map = new NoteIdMap();
		// data.json load: the note was at Old.md.
		map.seed({ "Old.md": "id-1" });
		// A note this engine synced carries bookkeeping for its path; the cached
		// origin is only trusted for such a path, so the harness must model it.
		// A real baseline (what was synced): a stub hash reads as an unpushed
		// local edit, which a move must keep instead of overwriting.
		(engine as unknown as { syncState: Map<string, unknown> }).syncState.set("Old.md", {
			hash: fnv1a("old body"),
		});
		// Move the map BEFORE the engine is watching. That is the state the trace
		// showed -- the map already at the new path, no record of the old one --
		// and doing it this way produces it without faking any internals.
		map.set("New.md", "id-1");
		engine.setNoteIdMap(map);

		await (
			engine as unknown as { createFileWithFolders(p: string, c: string): Promise<void> }
		).createFileWithFolders("New.md", "new body");

		expect([...fs.present.keys()]).toEqual(["New.md"]);
		expect(fs.bodies.get("New.md")).toBe("new body");
		expect(mockApp.vault.rename).toHaveBeenCalled();
	});

	test("a stale cached origin whose file is gone does not misfire", async () => {
		// The cache is a load-time snapshot. If nothing is actually sitting at the
		// remembered path, there is nothing to move and a normal create must run —
		// otherwise a note legitimately recreated at a reused path would drag an
		// unrelated file with it.
		const fs = modelVaultFs({});
		const engine = createEngine();
		const map = new NoteIdMap();
		map.seed({ "Deleted.md": "id-1" });
		map.set("New.md", "id-1");
		engine.setNoteIdMap(map);

		await (
			engine as unknown as { createFileWithFolders(p: string, c: string): Promise<void> }
		).createFileWithFolders("New.md", "new body");

		expect(fs.bodies.get("New.md")).toBe("new body");
		expect(mockApp.vault.rename).not.toHaveBeenCalled();
	});
});

describe("a re-minted id must never be treated as server-known (e2e test_27, note_not_found content loss)", () => {
	// Root cause, traced from CI client logs (release-v0.17.0, e2e-clerk):
	//
	//   route: n90 ... server=false id=01a0145d-cd61-…   <- create, server row keyed cd61
	//   modify path=E2E/EmptyNote.md bytes=44
	//   route: n90 ... server=true  id=01a0145d-d1a9-…   <- FRESH id, minted by pushFile
	//   CRDT push ok: n90
	//   crdt_msg dropped by server (note_not_found): 01a0145d-d1a9-…
	//
	// `hasServerNote(id)` resolves the id to a PATH and asks whether that PATH
	// has a crdtHead. The head is recorded under the vault path (see
	// setCrdtHead's own comment), so an id minted seconds ago for a path that
	// already has a server row inherits that path's "the server knows this"
	// verdict — and routes over the id-keyed CRDT ops branch, which the backend
	// drops as note_not_found because it never issued that id. The oracle is
	// path-keyed; the wire is id-keyed.
	//
	// Asserts the INVARIANT (which id reaches the wire), not the mechanism, so
	// it survives a change in how the id is recovered.
	test("a lost id-map entry on a server-known path must not send a freshly minted id", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);
		const applyLocalEdit = mock(async (_id: string, c: string) => c);
		// #1409: the genesis branch now calls encodeGenesisUpdate(content) before
		// crdt_create (to build the b64 frame) whenever the note is markdown and
		// not live-bound — both true here — so the mock needs it even though this
		// test's crdt_create always replies seeded:false (applyRemoteUpdate is
		// never reached).
		const encodeGenesisUpdate = mock((c: string) => new TextEncoder().encode(c));
		engine.setCrdtManager({ applyLocalEdit, encodeGenesisUpdate } as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}) } as any);
		engine.setCrdtLiveCheck(() => true);
		// Model the server's crdt_create, not a stub that echoes: a path the
		// server already owns comes back with the AUTHORITATIVE id (the ADOPT
		// branch), which is the whole recovery mechanism under test. An echoing
		// stub would hand back the client's fresh mint and pass by construction.
		const serverRows = new Map<string, string>();
		engine.setCrdtCreate(async (id: string, p: string) => {
			const existing = serverRows.get(p);
			if (existing) return { docId: existing, seeded: false };
			serverRows.set(p, id);
			return { docId: id, seeded: false };
		});

		// Device A authors the note itself: an EMPTY note takes the socket-native
		// genesis path, which creates the server row under the client's mint and
		// flips the hasServerNote oracle for the PATH. Nothing marks the file
		// engine-flushed, so shouldDeferMint (which covers only engine-written
		// files) does not apply here — this is the field shape.
		const path = "Notes/Empty.md";
		const file = new TFile(path, Date.now());
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue("");
		await (engine as any).pushFile(file);

		const serverId = noteIdMap.get(path);
		expect(serverId).toBeTruthy(); // genesis really did run and claim an id

		// The id-map entry is lost. In the field this is a SyncStore hiding layer
		// that never expired (docs/context/crdt-sync-store-hiding-layers.md); the
		// engine cannot tell that apart from a path it has never seen.
		noteIdMap.delete(path);

		// The note's first real content lands on disk.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"# No Longer Empty\nThis note has content now.",
		);
		applyLocalEdit.mockClear();
		await (engine as any).pushFile(file);

		// An id-keyed CRDT op may only be sent under an id the server issued.
		// Sending under a fresh mint is the bug: the backend drops the frame as
		// note_not_found and the bytes are gone.
		for (const call of applyLocalEdit.mock.calls) {
			expect(call[0]).toBe(serverId);
		}
		// And the push must not have silently done nothing, which would strand
		// the content just as surely (guards the assertion above against being
		// vacuous).
		expect(applyLocalEdit.mock.calls.length).toBeGreaterThan(0);
	});

	// Second defect, independent of the first: the echo-hash baseline is banked
	// the instant routeModify consumes the edit into the local Y.Doc
	// (sync.ts recordCrdtBaseline, "CRDT push ok"), with no server ack. When the
	// server then drops the frame, nothing un-banks it — so every later push of
	// that same content is `Echo skip` and the bytes are stranded for good.
	// Observed in CI as `Echo skip: n90 | hash=1821472990` repeating after the
	// note_not_found drop.
	test("a frame the server dropped must not leave the content echo-skipped forever", async () => {
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);
		const applyLocalEdit = mock(async (_id: string, c: string) => c);
		engine.setCrdtManager({ applyLocalEdit } as any);
		engine.setCrdtEnrollment({ enroll: mock(() => {}) } as any);
		engine.setCrdtLiveCheck(() => true);

		await engine.applySyncChange({
			id: "id-dropped",
			path: "Notes/Dropped.md",
			title: "Dropped",
			content: "",
			folder: "",
			tags: [],
			mtime: 1,
			updated_at: "2026-01-01T00:00:00Z",
			deleted: false,
			version: 1,
		} as any);
		(engine as unknown as { setCrdtHead(p: string, h: string): void }).setCrdtHead(
			"Notes/Dropped.md",
			"server-head",
		);

		const body = "# No Longer Empty\nThis note has content now.";
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(body);
		const file = new TFile("Notes/Dropped.md", Date.now());
		await (engine as any).pushFile(file);
		expect(applyLocalEdit).toHaveBeenCalled();

		// The server rejects the frame: it never issued this note_id.
		(engine as any).clearPushedBaselineForId(noteIdMap.get("Notes/Dropped.md"));

		// The same bytes are still on disk and still undelivered. A retry must
		// actually re-send them rather than hash-match the banked baseline.
		applyLocalEdit.mockClear();
		await (engine as any).pushFile(file);
		expect(applyLocalEdit).toHaveBeenCalled();
	});
});

describe("moveIfIdRelocated never follows a move to a path it refuses to write", () => {
	for (const target of ["New:Draft.md", "New.exe", ".git/New.md"]) {
		test(`keeps Old.md in place for ${JSON.stringify(target)}`, async () => {
			const engine = createEngine();
			const noteIdMap = new NoteIdMap();
			noteIdMap.set("Old.md", "id-refused-move");
			engine.setNoteIdMap(noteIdMap);
			manifestWith([{ id: "id-refused-move", path: target }]);
			const fs = modelVaultFs({ "Old.md": "body that must survive" });
			(mockApp.fileManager.trashFile as ReturnType<typeof mock>).mockClear();
			(mockApp.vault.rename as ReturnType<typeof mock>).mockClear();
			engine.setCrdtManager({
				isSynced: mock().mockReturnValue(false),
				projectedText: mock().mockResolvedValue(""),
			} as any);
			engine.setCrdtEnrollment({ enroll: mock(() => {}), reset: mock(() => {}) } as any);

			await (engine as any).moveIfIdRelocated("id-refused-move", target, 2);

			expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
			expect(mockApp.vault.rename).not.toHaveBeenCalled();
			expect(fs.bodies.get("Old.md")).toBe("body that must survive");
			expect(noteIdMap.pathForId("id-refused-move")).toBe("Old.md");
		});
	}
});
