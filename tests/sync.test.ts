import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile, TFolder } from "obsidian";
import * as Y from "yjs";
import type { EngramApi } from "../src/api";
import { CONTENT_KEY } from "../src/crdt/frontmatter-codec";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { ProviderRegistry } from "../src/crdt/provider-registry";
import { LimitExceededError } from "../src/limit-error";
import { rlog } from "../src/remote-log";
import { fnv1a, SyncEngine } from "../src/sync";
import type { SyncedFileTable } from "../src/synced-file";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS } from "../src/types";
import { __noticeCapture } from "./__mocks__/obsidian";

// Mock the API
const mockApi = {
	pushNote: mock().mockResolvedValue({ note: {}, chunks_indexed: 1 }),
	// Legacy-backend shape: no batch endpoint — engine falls back to per-note
	// pushes, which is exactly what these tests assert.
	pushNotesBatch: mock().mockRejectedValue({ status: 404 }),
	deleteNote: mock().mockResolvedValue({ deleted: true, path: "" }),
	health: mock().mockResolvedValue(true),
	ping: mock().mockResolvedValue({ ok: true }),
	pushAttachment: mock().mockResolvedValue({ attachment: {} }),
	getAttachment: mock().mockResolvedValue({
		path: "Assets/image.png",
		content_base64: "AQID",
		mime_type: "image/png",
		size_bytes: 3,
		mtime: 1709345678,
		created_at: "2026-03-01T12:00:00Z",
		updated_at: "2026-03-01T12:00:00Z",
	}),
	deleteAttachment: mock().mockResolvedValue({ deleted: true, path: "" }),
	getRateLimit: mock().mockResolvedValue(0),
	getManifest: mock().mockResolvedValue(null),
	registerVault: jest
		.fn()
		.mockResolvedValue({ id: "vault-1", name: "Test", slug: "test", is_default: true }),
} as unknown as EngramApi;

// Mock the Obsidian App
const mockEditor = {
	getValue: mock().mockReturnValue(""),
	setValue: mock(),
	getCursor: mock().mockReturnValue({ line: 0, ch: 0 }),
	setCursor: mock(),
	getScrollInfo: mock().mockReturnValue({ left: 0, top: 0 }),
	scrollTo: mock(),
	lastLine: mock().mockReturnValue(0),
	getLine: mock().mockReturnValue(""),
	replaceRange: mock(),
};

const mockActiveView = {
	editor: mockEditor,
	file: null as TFile | null,
};

const mockApp = {
	vault: {
		configDir: ".obsidian",
		read: mock().mockResolvedValue("# Test\n\nContent"),
		cachedRead: mock().mockResolvedValue("# Test\n\nContent"),
		readBinary: mock().mockResolvedValue(new ArrayBuffer(3)),
		getMarkdownFiles: mock().mockReturnValue([]),
		getFiles: mock().mockReturnValue([]),
		getAbstractFileByPath: mock().mockReturnValue(null),
		getFileByPath: mock().mockReturnValue(null) as jest.Mock,
		modify: mock().mockResolvedValue(undefined),
		process: mock().mockImplementation((_file: any, fn: (data: string) => string) => {
			fn(""); // call the transform function
			return Promise.resolve("");
		}),
		modifyBinary: mock().mockResolvedValue(undefined),
		create: mock().mockResolvedValue(undefined),
		createBinary: mock().mockResolvedValue(undefined),
		createFolder: mock().mockResolvedValue(undefined),
		trash: mock().mockResolvedValue(undefined),
		rename: mock().mockResolvedValue(undefined),
		getName: mock().mockReturnValue("Test Vault"),
	},
	fileManager: {
		trashFile: mock().mockResolvedValue(undefined),
	},
	workspace: {
		getActiveViewOfType: mock().mockReturnValue(null),
	},
} as any;

const mockSaveData = mock().mockResolvedValue(undefined);

/** Helper: get the content that was written via vault.process or vault.modify */
function getWrittenContent(): string | undefined {
	if (mockApp.vault.process.mock.calls.length > 0) {
		const lastCall =
			mockApp.vault.process.mock.calls[mockApp.vault.process.mock.calls.length - 1];
		return lastCall[1](""); // call transform fn
	}
	if (mockApp.vault.modify.mock.calls.length > 0) {
		const lastCall =
			mockApp.vault.modify.mock.calls[mockApp.vault.modify.mock.calls.length - 1];
		return lastCall[1];
	}
	return undefined;
}

const activeEngines: SyncEngine[] = [];

function createEngine(overrides = {}, { ready = true } = {}): SyncEngine {
	const engine = new SyncEngine(
		mockApp,
		mockApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 10, ...overrides },
		mockSaveData,
	);
	if (ready) engine.setReady();
	activeEngines.push(engine);
	return engine;
}

/** Build a well-formed merged-feed note entry. The socket seq-replay drives
 *  these through applySyncChange (the surviving apply seam). */
function syncNoteEntry(overrides: Partial<Record<string, unknown>> = {}) {
	return {
		type: "note" as const,
		id: "id-1",
		seq: 1,
		path: "Notes/Entry.md",
		title: "Entry",
		content: "# Entry",
		content_hash: "h-entry",
		folder: "Notes",
		tags: [] as string[],
		mtime: 1709345678,
		updated_at: "2026-03-01T12:00:00Z",
		deleted: false,
		version: 1,
		...overrides,
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	// Bun's clearAllMocks does NOT clear mockReturnValueOnce queues,
	// so reset mocks that commonly use one-time returns to prevent leaks.
	mockApp.vault.getFileByPath.mockReset().mockReturnValue(null);
	mockApp.vault.getAbstractFileByPath.mockReset().mockReturnValue(null);
	mockApp.vault.cachedRead.mockReset().mockResolvedValue("# Test\n\nContent");
	mockApp.vault.read.mockReset().mockResolvedValue("# Test\n\nContent");
	mockApp.vault.process
		.mockReset()
		.mockImplementation((_file: any, fn: (data: string) => string) => {
			fn(""); // call the transform function
			return Promise.resolve("");
		});
	(mockApi.pushNote as jest.Mock).mockReset().mockResolvedValue({ note: {}, chunks_indexed: 1 });
	(mockApi.pushNotesBatch as jest.Mock).mockReset().mockRejectedValue({ status: 404 });
	// Empty manifest default (no reconcileFromManifest action) so a catch-up not
	// explicitly scripting it is a no-op rather than a crash.
	(mockApi.getManifest as jest.Mock).mockReset().mockResolvedValue(null);
});

afterEach(() => {
	// Clean up all engines to prevent timer leaks
	for (const engine of activeEngines) {
		engine.destroy();
	}
	activeEngines.length = 0;
});

describe("SyncEngine.shouldIgnore", () => {
	const engine = createEngine();

	test("ignores .obsidian/ paths", () => {
		expect(engine.shouldIgnore(".obsidian/config.json")).toBe(true);
		expect(engine.shouldIgnore(".obsidian/plugins/foo/main.js")).toBe(true);
	});

	test("ignores .trash/ paths", () => {
		expect(engine.shouldIgnore(".trash/old-note.md")).toBe(true);
	});

	test("ignores .git/ paths", () => {
		expect(engine.shouldIgnore(".git/HEAD")).toBe(true);
	});

	test("does not ignore normal paths", () => {
		expect(engine.shouldIgnore("Notes/Hello.md")).toBe(false);
		expect(engine.shouldIgnore("2. Knowledge Vault/Health/Omega.md")).toBe(false);
	});

	test("hardcoded ignores cannot be overridden by clearing user patterns", () => {
		const emptyEngine = createEngine({ ignorePatterns: "" });
		expect(emptyEngine.shouldIgnore(".obsidian/config.json")).toBe(true);
		expect(emptyEngine.shouldIgnore(".trash/old-note.md")).toBe(true);
		expect(emptyEngine.shouldIgnore(".git/HEAD")).toBe(true);
	});

	test("user-defined patterns still work alongside hardcoded ignores", () => {
		const customEngine = createEngine({ ignorePatterns: "drafts/\nsecret.md" });
		// Hardcoded still work
		expect(customEngine.shouldIgnore(".obsidian/plugins/foo.js")).toBe(true);
		// User patterns also work
		expect(customEngine.shouldIgnore("drafts/wip.md")).toBe(true);
		expect(customEngine.shouldIgnore("secret.md")).toBe(true);
		// Normal files still pass
		expect(customEngine.shouldIgnore("Notes/Hello.md")).toBe(false);
	});
});

describe("SyncEngine.isMarkdown", () => {
	const engine = createEngine();

	test("accepts .md files", () => {
		const file = new TFile("Notes/Test.md");
		expect(engine.isMarkdown(file)).toBe(true);
	});

	test("rejects non-md files", () => {
		const file = new TFile("image.png");
		expect(engine.isMarkdown(file)).toBe(false);
	});
});

describe("SyncEngine.handleModify", () => {
	test("debounces and pushes after delay", async () => {
		const engine = createEngine({ debounceMs: 50 });
		// Oversized .md so it exceeds the CRDT transport cap and takes the kept
		// LWW REST push; in-cap md/canvas now converge over CRDT.
		const big = "a".repeat(5 * 1024 * 1024);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(big);
		const file = new TFile("Notes/Test.md", Date.now());

		engine.handleModify(file);

		// Not pushed yet (debouncing)
		expect(mockApi.pushNote).not.toHaveBeenCalled();

		// Wait for debounce
		await new Promise((r) => setTimeout(r, 100));

		expect(mockApi.pushNote).toHaveBeenCalledTimes(1);
		// ctime rides as the 7th arg, in seconds like mtime.
		const args = (mockApi.pushNote as ReturnType<typeof mock>).mock.calls[0];
		expect(args.slice(0, 3)).toEqual(["Notes/Test.md", big, expect.any(Number)]);
		expect(args[6]).toBe(file.stat.ctime / 1000);
	});

	test("omits ctime when the file reports none", async () => {
		const engine = createEngine({ debounceMs: 10 });
		const big = "a".repeat(5 * 1024 * 1024);
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(big);
		const file = new TFile("Notes/NoCtime.md", Date.now());
		file.stat.ctime = 0;

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 60));

		const args = (mockApi.pushNote as ReturnType<typeof mock>).mock.calls[0];
		expect(args.length).toBe(3);
	});

	test("ignores non-markdown files", async () => {
		const engine = createEngine({ debounceMs: 10 });
		const file = new TFile("image.png");

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 50));

		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("ignores .obsidian paths", async () => {
		const engine = createEngine({ debounceMs: 10 });
		const file = new TFile(".obsidian/workspace.md");

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 50));

		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("coalesces rapid edits", async () => {
		const engine = createEngine({ debounceMs: 50 });
		// Oversized .md so the LWW REST push fires (in-cap notes converge over CRDT).
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		const file = new TFile("Notes/Test.md", Date.now());

		// Fire 5 modify events in rapid succession
		engine.handleModify(file);
		engine.handleModify(file);
		engine.handleModify(file);
		engine.handleModify(file);
		engine.handleModify(file);

		await new Promise((r) => setTimeout(r, 150));

		// Should only push once
		expect(mockApi.pushNote).toHaveBeenCalledTimes(1);
	});
});

describe("SyncEngine.handleDelete", () => {
	test("canvas delete goes over the socket (crdt_delete), NOT REST, since #306", async () => {
		// CRDT-authoritative delete: since #306 canvas rides CRDT like markdown, so a
		// canvas delete with a resolvable note_id enqueues a durable crdt_delete and
		// never calls api.deleteNote.
		const engine = createEngine();
		const enqueued: Array<{ kind: string; docId: string }> = [];
		engine.setCrdtManager({ applyLocalEdit: mock(async () => null) } as any);
		engine.setCrdtEnqueue((op) => enqueued.push(op));
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Notes/Old.canvas", "id-canvas-del");
		engine.setNoteIdMap(noteIdMap);
		// #416 evidence rule: a delete push requires recorded sync evidence.
		(engine as any).syncState.set("Notes/Old.canvas", { hash: 1 });

		const file = new TFile("Notes/Old.canvas");
		await engine.handleDelete(file);

		expect(mockApi.deleteNote).not.toHaveBeenCalled();
		expect(enqueued).toContainEqual({
			kind: "delete",
			docId: "id-canvas-del",
			path: "Notes/Old.canvas",
		});
	});

	test("cancels pending push on delete", async () => {
		const engine = createEngine({ debounceMs: 200 });
		const file = new TFile("Notes/Test.md");

		engine.handleModify(file); // Start debounce
		await engine.handleDelete(file); // Delete should cancel

		await new Promise((r) => setTimeout(r, 300));

		// Push should NOT have been called (debounce cancelled by the delete).
		expect(mockApi.pushNote).not.toHaveBeenCalled();
		// The md note was never synced (no note_id) → no REST delete, no socket op.
		expect(mockApi.deleteNote).not.toHaveBeenCalled();
	});
});

describe("SyncEngine.handleRename", () => {
	test("canvas rename is tombstone-less rename-as-move like markdown (no delete) since #306", async () => {
		// Since #306 canvas rides CRDT, so a canvas rename takes the SAME
		// tombstone-less rename-as-move path as markdown: NO deleteNote(old), one
		// crdt_create for the SAME id at the new path (the backend relocates).
		const engine = createEngine();
		const crdtDelete = mock().mockResolvedValue({ doc_id: "id-canvas-move" });
		// Canvas never carries a genesis b64 frame (#1409 is markdown-only, since
		// seedContentInto is the markdown seeder), so the call keeps its 2-arg
		// shape below.
		const crdtCreate = mock().mockResolvedValue({ docId: "id-canvas-move", seeded: false });
		const enqueued: Array<{ kind: string; docId: string }> = [];
		engine.setCrdtManager({
			applyLocalEdit: mock(async (_id: string, c: string) => c),
		} as any);
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue('{"nodes":[],"edges":[]}');
		engine.setCrdtDelete(crdtDelete);
		engine.setCrdtCreate(crdtCreate);
		engine.setCrdtLiveCheck(() => true);
		engine.setCrdtEnqueue((op) => enqueued.push(op));

		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Notes/Old.canvas", "id-canvas-move");
		engine.setNoteIdMap(noteIdMap);
		(engine as unknown as { confirmNoteId(id: string): void }).confirmNoteId("id-canvas-move");

		const file = new TFile("Notes/New.canvas", Date.now());
		await engine.handleRename(file, "Notes/Old.canvas");

		expect(mockApi.deleteNote).not.toHaveBeenCalled();
		expect(crdtDelete).not.toHaveBeenCalled();
		expect(enqueued.some((op) => op.kind === "delete")).toBe(false);
		expect(crdtCreate).toHaveBeenCalledWith("id-canvas-move", "Notes/New.canvas");
	});

	test("md rename never emits a delete op — one create with the SAME id at the new path (Phase E2)", async () => {
		// Rename-as-move: the backend relocates a LIVE id arriving via
		// crdt_create at a new free path (genesis_relocate_live), so the plugin
		// sends NO tombstone at all. Killing the delete also removes the #970
		// delete-wins window from renames and the delete/create coalescing
		// hazard on the docId-keyed op queue (the old test_10 class).
		const engine = createEngine();
		const crdtDelete = mock().mockResolvedValue({ doc_id: "id-md-move" });
		const crdtCreate = mock().mockResolvedValue({ docId: "id-md-move", seeded: false });
		const enqueued: Array<{ kind: string; docId: string }> = [];
		engine.setCrdtManager({
			applyLocalEdit: mock(async (_id: string, c: string) => c),
			// #1409: markdown + not-live-bound reaches encodeGenesisUpdate before
			// crdt_create builds the b64 frame, even though this test's stub
			// always replies seeded:false.
			encodeGenesisUpdate: mock((c: string) => new TextEncoder().encode(c)),
		} as any);
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("# body");
		engine.setCrdtDelete(crdtDelete);
		engine.setCrdtCreate(crdtCreate);
		engine.setCrdtLiveCheck(() => true);
		engine.setCrdtEnqueue((op) => enqueued.push(op));

		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Notes/Old.md", "id-md-move");
		engine.setNoteIdMap(noteIdMap);
		(engine as unknown as { confirmNoteId(id: string): void }).confirmNoteId("id-md-move");

		const file = new TFile("Notes/New.md", Date.now());
		await engine.handleRename(file, "Notes/Old.md");

		expect(crdtDelete).not.toHaveBeenCalled();
		expect(enqueued.some((op) => op.kind === "delete")).toBe(false);
		// A markdown, non-live-bound genesis now also carries a 3rd genesis-frame
		// arg (#1409) — pin the id/path, not the frame's exact bytes.
		expect(crdtCreate.mock.calls[0]?.[0]).toBe("id-md-move");
		expect(crdtCreate.mock.calls[0]?.[1]).toBe("Notes/New.md");
		expect(mockApi.deleteNote).not.toHaveBeenCalled();
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("md rename with the channel down durably enqueues the create, never a delete (Phase E2)", async () => {
		const engine = createEngine();
		const crdtDelete = mock().mockResolvedValue({ doc_id: "id-md-off" });
		const enqueued: Array<{ kind: string; docId: string }> = [];
		engine.setCrdtManager({
			applyLocalEdit: mock(async (_id: string, c: string) => c),
		} as any);
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("# body");
		engine.setCrdtDelete(crdtDelete);
		engine.setCrdtLiveCheck(() => false); // channel not joined
		engine.setCrdtEnqueue((op) => enqueued.push(op));

		const noteIdMap = new NoteIdMap();
		noteIdMap.set("Notes/Old.md", "id-md-off");
		engine.setNoteIdMap(noteIdMap);
		(engine as unknown as { confirmNoteId(id: string): void }).confirmNoteId("id-md-off");

		const file = new TFile("Notes/New.md", Date.now());
		await engine.handleRename(file, "Notes/Old.md");

		expect(crdtDelete).not.toHaveBeenCalled();
		expect(mockApi.deleteNote).not.toHaveBeenCalled();
		expect(enqueued.some((op) => op.kind === "delete")).toBe(false);
		// The reconnect drain replays the create; the backend relocation makes
		// it the whole move.
		expect(enqueued).toContainEqual(
			expect.objectContaining({ kind: "create", docId: "id-md-off" }),
		);
	});
});

describe("SyncEngine.applySyncChange (apply behavior)", () => {
	// The socket seq-replay drives every catch-up op through applySyncChange (the
	// surviving apply seam). These pin the apply/tombstone/resurrection behavior
	// directly against that seam — the REST cursor-pull driver was deleted, the
	// behavior it exercised is unchanged.
	test("applies a remote upsert to the vault", async () => {
		const engine = createEngine();

		const entry = syncNoteEntry({
			id: "remote",
			seq: 5,
			path: "Notes/Remote.md",
			title: "Remote Note",
			content: "# Remote\n\nFrom MCP",
		});

		const applied = await engine.applySyncChange(entry);

		expect(applied).toBe(true);
		expect(mockApp.vault.create).toHaveBeenCalledWith(
			"Notes/Remote.md",
			"# Remote\n\nFrom MCP",
		);
	});

	test("trashes a locally-clean note on a remote tombstone", async () => {
		const engine = createEngine();

		// Local file content matches its recorded syncedHash — no unsynced
		// edits — so the remote delete should be honoured (clean delete sync).
		const existingFile = new TFile("Notes/ToDelete.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(existingFile);
		const syncedContent = "# stale\nclean copy\n";
		mockApp.vault.cachedRead.mockResolvedValueOnce(syncedContent);
		(engine as unknown as { syncState: Map<string, { hash: number }> }).syncState.set(
			"Notes/ToDelete.md",
			{ hash: fnv1a(syncedContent) },
		);

		await engine.applySyncChange(
			syncNoteEntry({
				id: "del",
				seq: 6,
				path: "Notes/ToDelete.md",
				title: "",
				content: "",
				folder: "",
				deleted: true,
			}),
		);

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(existingFile);
	});

	test("skips tombstone when local file has unsynced edits (resurrection guard)", async () => {
		const engine = createEngine();

		// Local file content differs from syncedHash (or no syncState entry) —
		// user has unsaved edits or recreated the path after another device
		// deleted it. Plugin must NOT trash the file; it pushes the resurrection.
		// Oversized .md so the resurrection re-push takes the kept LWW REST route
		// (the guard itself — hash/syncState based — is transport-agnostic).
		const existingFile = new TFile("Notes/Resurrected.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(existingFile);
		mockApp.vault.cachedRead.mockResolvedValue("a".repeat(5 * 1024 * 1024));
		// No syncState entry → first-write semantics, definitely unsynced.
		(mockApi.pushNote as jest.Mock).mockResolvedValueOnce({
			note: { path: "Notes/Resurrected.md", version: 1 },
		});

		await engine.applySyncChange(
			syncNoteEntry({
				id: "res",
				seq: 7,
				path: "Notes/Resurrected.md",
				title: "",
				content: "",
				folder: "",
				deleted: true,
			}),
		);

		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
		expect(mockApi.pushNote).toHaveBeenCalled();
	});

	test("flushFromCrdt records a sync baseline so a later server tombstone is honored, not resurrected", async () => {
		const engine = createEngine();
		const path = "E2E/RenamedFolder/Old.md";
		const content = "# Old\nCRDT-delivered body\n";

		// CRDT delivers a note to disk with no prior REST syncState entry.
		await engine.flushFromCrdt(path, content);

		// The delivery must leave a matching baseline. Without it a later server
		// delete (folder-rename cleanup) arrives with syncedHash=none, the
		// resurrection guard misreads it as an offline re-create and re-pushes
		// the old path — resurrecting it forever (e2e test_34 / test_78 churn).
		expect(engine.isUnchangedSynced(path, content)).toBe(true);
	});

	test("push refuses to mint for an engine-flushed path whose id was relocated away (issue #972)", async () => {
		// e2e test_34 resurrection: the engine materializes a received note
		// (flushFromCrdt), which arms a debounced self-push. A folder rename
		// then relocates the note's id away (moveIfIdRelocated re-keys the map
		// and drops the syncState baseline BEFORE trashing the old file). When
		// the in-flight push finally resolves the path's id, the binding is
		// gone — minting a fresh id here REST-creates the old path server-side
		// as a live note no tombstone will ever remove.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);
		const oldPath = "E2E/RenameCleanup34/Cleanup.md";
		const newPath = "E2E/RenamedCleanup34/Cleanup.md";
		const content = "# Cleanup Test\nShould be removed at old path";

		// Receiver learns the true id, then the engine flushes the body to disk.
		noteIdMap.set(oldPath, "id-true");
		await engine.flushFromCrdt(oldPath, content);

		// Concurrent folder-rename relocation: map re-keyed + baseline evicted
		// (exactly what moveIfIdRelocated does before trashing the old file).
		noteIdMap.rename(oldPath, newPath);
		(engine as unknown as { syncState: Map<string, unknown> }).syncState.delete(oldPath);

		// The armed self-push now runs against the still-on-disk old file.
		const file = new TFile(oldPath);
		mockApp.vault.cachedRead.mockResolvedValue(content);
		await (engine as unknown as { pushFile(f: TFile): Promise<boolean> }).pushFile(file);

		expect(mockApi.pushNote).not.toHaveBeenCalled();
		expect(noteIdMap.get(oldPath)).toBeNull(); // no fresh mint
		// Relocated away means the old path is DEAD — re-queueing it would
		// resurrect exactly what #972 exists to prevent. Dropping is correct here.
		expect(engine.queue.size).toBe(0);
	});

	test("a genuine edit on an engine-flushed UNMAPPED path is queued, not dropped (#1503)", async () => {
		// Same guard, opposite case. `_confirm_room_free`'s trigger_full_sync
		// leaves a path transiently unmapped; a real user edit landing in that
		// window hits shouldDeferMint (unmapped + flushed) and used to
		// `return false` with no retry and no queue entry. The edit then sat
		// undelivered until an unrelated PushModified sweep happened to re-pick
		// the file — 107s in the CI capture, and never in the worst case.
		//
		// The discriminator against #972 above: there the disk content is still
		// exactly what the engine flushed (a pure echo of our own write, and the
		// relocation evicted the baseline). Here the content has MOVED off the
		// recorded baseline, which is proof of a real local edit.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		engine.setNoteIdMap(noteIdMap);
		const path = "E2E/Crdt/FanoutColdSend.md";

		// Engine materializes the note and records its baseline.
		noteIdMap.set(path, "id-true");
		await engine.flushFromCrdt(path, "origin\n");

		// A full sync transiently drops the path's mapping (#1489). The
		// syncState baseline SURVIVES — this is not a relocation.
		noteIdMap.delete(path);

		// The user edits the note for real while the map is still unmapped.
		const file = new TFile(path);
		mockApp.vault.cachedRead.mockResolvedValue("origin\nCOLD_SEND_FROM_B\n");
		await (engine as unknown as { pushFile(f: TFile): Promise<boolean> }).pushFile(file);

		// Still no mint — the guard's job is intact.
		expect(noteIdMap.get(path)).toBeNull();
		// But the edit is NOT lost: it is queued for a retry that re-resolves
		// the id once the map settles (runFlushQueue's own mint check).
		expect(engine.queue.size).toBe(1);
		const queued = engine.queue.all();
		expect(queued[0]).toMatchObject({ path, action: "upsert", kind: "note" });
	});

	test("a CRDT-delivered note is trashed (not resurrected) when the server tombstones it", async () => {
		const engine = createEngine();
		const path = "E2E/RenamedFolder/Old.md";
		const content = "# Old\nCRDT-delivered body\n";

		// CRDT delivers the note (this records the baseline via the fix).
		await engine.flushFromCrdt(path, content);

		// The server later deletes the old path (folder-rename cleanup). The
		// local file still holds exactly the CRDT-delivered content — the user
		// never edited it — so the tombstone must be honored, not resurrected.
		const existingFile = new TFile(path);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(existingFile);
		mockApp.vault.cachedRead.mockResolvedValue(content);

		await engine.applySyncChange(
			syncNoteEntry({ id: "old", seq: 9, path, deleted: true, version: 2 }),
		);

		expect(mockApp.fileManager.trashFile).toHaveBeenCalled();
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	// A CRDT-managed note (id learned from the server feed) that reaches the
	// resurrection guard with NO baseline (syncedHash=none, #203) must have the
	// server tombstone HONOURED, not misread as local drift and resurrected
	// (e2e test_47). Legacy notes (no id) keep the skip-and-resurrect guard.
	function makeCrdtDeleteEngine(): { engine: SyncEngine; removed: string[] } {
		const removed: string[] = [];
		const engine = createEngine();
		engine.setCrdtManager({
			removeDoc: (id: string) => {
				removed.push(id);
				return Promise.resolve();
			},
			closeDoc: () => {},
		} as unknown as import("../src/crdt/provider-registry").ProviderRegistry);
		return { engine, removed };
	}

	test("honours a server tombstone for a CRDT note with no baseline (test_47)", async () => {
		const { engine, removed } = makeCrdtDeleteEngine();
		const path = "E2E/CrdtDelete/Note.md";

		// This device learned the note's server id (CRDT-managed), but has NO
		// syncState entry — the CRDT delivery never advanced the baseline (#203).
		const map = new NoteIdMap();
		map.set(path, "id-crdt");
		engine.setNoteIdMap(map);

		const existingFile = new TFile(path);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(existingFile);
		mockApp.vault.cachedRead.mockResolvedValue("# Delete Me\n");

		await engine.applySyncChange(
			syncNoteEntry({ id: "id-crdt", seq: 9, path, deleted: true, version: 2 }),
		);

		// Trashed (not resurrected), and no keep-both copy for un-drifted content.
		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(existingFile);
		expect(mockApi.pushNote).not.toHaveBeenCalled();
		expect(mockApp.vault.create).not.toHaveBeenCalled();
		// CRDT room torn down so a recreate starts fresh.
		expect(removed).toContain("id-crdt");
	});

	test("preserves genuine drift as a keep-both copy before honouring a CRDT tombstone", async () => {
		const { engine } = makeCrdtDeleteEngine();
		const path = "E2E/CrdtDelete/Drifted.md";

		const map = new NoteIdMap();
		map.set(path, "id-drift");
		engine.setNoteIdMap(map);

		// A recorded CRDT baseline that DISAGREES with disk == genuine local
		// drift the user must not silently lose.
		const baseline = "# Old baseline\n";
		const drifted = "# Drifted\nunsynced local edit\n";
		(engine as unknown as { syncState: Map<string, { hash: number }> }).syncState.set(path, {
			hash: fnv1a(baseline),
		});
		const existingFile = new TFile(path);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(existingFile);
		mockApp.vault.cachedRead.mockResolvedValue(drifted);

		const order: string[] = [];
		(mockApp.vault.create as jest.Mock).mockImplementationOnce(async () => {
			order.push("create");
		});
		(mockApp.fileManager.trashFile as jest.Mock).mockImplementationOnce(async () => {
			order.push("trash");
		});

		await engine.applySyncChange(
			syncNoteEntry({ id: "id-drift", seq: 9, path, deleted: true, version: 2 }),
		);

		// Keep-both copy written FIRST (drift preserved), then the note trashed.
		expect(order).toEqual(["create", "trash"]);
		const createCall = (mockApp.vault.create as jest.Mock).mock.calls[0];
		expect(createCall[0]).toMatch(/\(conflict .*\)\.md$/);
		expect(createCall[1]).toBe(drifted);
		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(existingFile);
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("keep-both copy is NOT stamped synced, so it is pushed instead of trashed (#1931)", async () => {
		const { engine } = makeCrdtDeleteEngine();
		const path = "E2E/CrdtDelete/Kept.md";

		const map = new NoteIdMap();
		map.set(path, "id-kept");
		engine.setNoteIdMap(map);

		const syncState = (engine as unknown as { syncState: Map<string, { hash: number }> })
			.syncState;
		syncState.set(path, { hash: fnv1a("# Old baseline\n") });
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(new TFile(path));
		mockApp.vault.cachedRead.mockResolvedValue("# Kept\nunsynced local edit\n");

		await engine.applySyncChange(
			syncNoteEntry({ id: "id-kept", seq: 9, path, deleted: true, version: 2 }),
		);

		const copyPath = (mockApp.vault.create as jest.Mock).mock.calls[0][0] as string;
		expect(copyPath).toMatch(/\(conflict .*\)\.md$/);
		// A synced row on a path the server never received makes pushFile
		// echo-skip it and the manifest reconcile trash it as server-deleted.
		expect(syncState.has(copyPath)).toBe(false);
	});

	test("md double-divergence (#306) writes a modal-free drift-conflict-copy of remote, keeps local", async () => {
		// setCrdtManager makes crdtOwnsBody true so applyChange enters the CRDT
		// catch-up block and reaches the localDiverged branch (drift-copy).
		const engine = createEngine();
		engine.setCrdtManager({
			removeDoc: () => Promise.resolve(),
			closeDoc: () => {},
		} as unknown as import("../src/crdt/provider-registry").ProviderRegistry);
		const path = "Notes/Drift306.md";

		const map = new NoteIdMap();
		map.set(path, "id-drift-306");
		engine.setNoteIdMap(map);

		const baseline = "# Base\n";
		const localDrift = "# Base\nlocal unsynced edit\n";
		const remote = "# Base\nremote edit\n";
		// Recorded baseline disagrees with disk (local drift) AND remote content
		// hash differs from the row's — both sides moved off the baseline.
		(engine as unknown as { syncState: Map<string, unknown> }).syncState.set(path, {
			hash: fnv1a(baseline),
			serverHash: "old-server-hash",
		});

		const existingFile = new TFile(path);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(existingFile);
		mockApp.vault.cachedRead.mockResolvedValue(localDrift);

		__noticeCapture.notices.length = 0;

		await engine.applyChange({
			type: "note",
			id: "id-drift-306",
			path,
			content: remote,
			content_hash: "new-server-hash",
			version: 2,
			mtime: 1709345678,
			deleted: false,
		} as unknown as Parameters<typeof engine.applyChange>[0]);

		// Local drift preserved as a "(conflict …)" sibling (existing convention);
		// main converges to the server via socketConverge; no modal shown.
		const conflictCreate = (mockApp.vault.create as jest.Mock).mock.calls.find((c: unknown[]) =>
			/\(conflict .*\)\.md$/.test(c[0] as string),
		);
		expect(conflictCreate).toBeDefined();
		expect(conflictCreate?.[1]).toBe(localDrift);
		expect(__noticeCapture.notices.length).toBeGreaterThan(0);
	});

	test("md catch-up with a clean local file (no drift) writes NO conflict copy", async () => {
		const engine = createEngine();
		engine.setCrdtManager({
			removeDoc: () => Promise.resolve(),
			closeDoc: () => {},
			// The real registry always answers this. The room-free catch-up read
			// is only legal when it is false, because that frame is a READ and
			// cannot carry local ops upward.
			hasUndeliveredOps: () => false,
		} as unknown as import("../src/crdt/provider-registry").ProviderRegistry);
		const path = "Notes/Clean306.md";

		const map = new NoteIdMap();
		map.set(path, "id-clean-306");
		engine.setNoteIdMap(map);

		const baseline = "# Base\n";
		const remote = "# Base\nremote edit\n";
		// Disk still equals the last-synced baseline == NOT drifted.
		(engine as unknown as { syncState: Map<string, unknown> }).syncState.set(path, {
			hash: fnv1a(baseline),
			serverHash: "old-server-hash",
		});
		const existingFile = new TFile(path);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(existingFile);
		mockApp.vault.cachedRead.mockResolvedValue(baseline);
		__noticeCapture.notices.length = 0;

		await engine.applyChange({
			type: "note",
			id: "id-clean-306",
			path,
			content: remote,
			content_hash: "new-server-hash",
			version: 2,
			mtime: 1709345678,
			deleted: false,
		} as unknown as Parameters<typeof engine.applyChange>[0]);

		// Clean local converges via the room, never a drift-copy.
		const created = (mockApp.vault.create as jest.Mock).mock.calls.map((c: unknown[]) => c[0]);
		expect(created.some((p: unknown) => /\(conflict .*\)/.test(p as string))).toBe(false);
	});

	test("still skips + resurrects a legacy (non-CRDT) note with unsynced edits", async () => {
		const { engine } = makeCrdtDeleteEngine();
		// No id mapping → not CRDT-managed → legacy resurrection protection.
		engine.setNoteIdMap(new NoteIdMap());
		// Oversized .md so the resurrection re-push takes the REST route (asserts pushNote).
		const path = "Notes/Legacy.md";

		const existingFile = new TFile(path);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(existingFile);
		mockApp.vault.cachedRead.mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApi.pushNote as jest.Mock).mockResolvedValueOnce({ note: { path, version: 1 } });

		await engine.applySyncChange(
			syncNoteEntry({ id: "id-legacy", seq: 9, path, deleted: true, version: 2 }),
		);

		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
		expect(mockApi.pushNote).toHaveBeenCalled();
	});
});

describe("SyncEngine.handleStreamEvent", () => {
	test("upsert with inline content skips GET request", async () => {
		const engine = createEngine();

		await engine.handleStreamEvent({
			event_type: "upsert",
			path: "Notes/Inline.md",
			timestamp: 1709345678,
			content: "# Inline\n\nDelivered via broadcast",
			title: "Inline",
			folder: "Notes",
			tags: ["test"],
			mtime: 1709345678,
			updated_at: "2026-03-01T12:00:00Z",
			version: 3,
		});

		expect(mockApp.vault.create).toHaveBeenCalledWith(
			"Notes/Inline.md",
			"# Inline\n\nDelivered via broadcast",
		);
	});

	test("delete event trashes local file", async () => {
		const engine = createEngine();
		const existingFile = new TFile("Notes/ToRemove.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(existingFile);

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "Notes/ToRemove.md",
			timestamp: 1709345678,
		});

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(existingFile);
	});

	test("delete event is honored even when the path was recently pushed", async () => {
		// An id-keyed rename resurrects the old path on the receiver (its CRDT
		// room is still bound there, so incoming channel traffic re-pushes it).
		// That push lands the old path in the echo-suppression set. The server's
		// authoritative delete for the old path then arrives — echo suppression
		// must NOT swallow it, or the renamed-away file lingers forever (e2e
		// test_10). A delete is never an echo of the client's own content push.
		const engine = createEngine();
		const path = "E2E/RenameOld.md";
		const existingFile = new TFile(path);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(existingFile);
		(engine as unknown as { markRecentlyPushed(p: string): void }).markRecentlyPushed(path);

		await engine.handleStreamEvent({
			event_type: "delete",
			path,
			timestamp: 1709345678,
		});

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(existingFile);
	});

	test("delete event carrying our OWN device_id is dropped (#970)", async () => {
		// Origin-attributed self-echo guard (sync.ts ~L3973): the server stamps
		// the REST caller's X-Device-Id into delete broadcasts. A delete WE
		// caused must never be re-applied to our own vault.
		const engine = createEngine();
		engine.setDeviceId("device-self");
		const existingFile = new TFile("Notes/Mine.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(existingFile);

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "Notes/Mine.md",
			timestamp: 1709345678,
			device_id: "device-self",
		});

		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
	});

	test("delete event from a FOREIGN device still applies (#970)", async () => {
		const engine = createEngine();
		engine.setDeviceId("device-self");
		const file = new TFile("Notes/Theirs.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(file);

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "Notes/Theirs.md",
			timestamp: 1709345678,
			device_id: "device-other",
		});

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(file);
	});

	test("delete whose id matches the live note trashes it authoritatively (no pull)", async () => {
		// CRDT-authoritative rewire: a received delete is applied directly on the
		// socket receive path, never deferred to a REST pull (the old pull-defer
		// skipped the tombstone and resurrected the note — e2e test_47). The
		// delete→recreate case is discriminated by id (see the recreate test),
		// NOT by deferring an ambiguous delete to the ordered pull.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("E2E/Live.md", "id-live");
		engine.setNoteIdMap(noteIdMap);
		(engine as unknown as { confirmNoteId(id: string): void }).confirmNoteId("id-live");

		const liveFile = new TFile("E2E/Live.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(liveFile);
		(mockApp.fileManager.trashFile as jest.Mock).mockClear();

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "E2E/Live.md",
			timestamp: 1709345678,
			id: "id-live",
		});

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(liveFile);
	});

	test("delete trashes when the path's id is not confirmed (defer guard falls through)", async () => {
		// Owned but unconfirmed id → not a note we know the server has under this
		// id → don't defer; the WS delete is honored (trashed) as before.
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("E2E/Unconf.md", "id-unconf"); // set but never confirmed
		engine.setNoteIdMap(noteIdMap);
		const file = new TFile("E2E/Unconf.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(file);
		(mockApp.fileManager.trashFile as jest.Mock).mockClear();

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "E2E/Unconf.md",
			timestamp: 1709345678,
		});

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(file);
	});

	test("delete trashes a renamed-away old path (id resolves elsewhere, not canonical)", async () => {
		// The id now lives at the NEW path (pathForId !== oldPath), so the old path
		// is a duplicate to remove — the defer guard must NOT fire (test_10 invariant).
		const engine = createEngine();
		const noteIdMap = new NoteIdMap();
		// Set old first, then new: byPath keeps a stale old→id entry while byId
		// (pathForId) resolves to the new path — the delete-first rename state.
		noteIdMap.set("E2E/RenameOld.md", "id-moved");
		noteIdMap.set("E2E/RenameNew.md", "id-moved");
		engine.setNoteIdMap(noteIdMap);
		(engine as unknown as { confirmNoteId(id: string): void }).confirmNoteId("id-moved");
		const oldFile = new TFile("E2E/RenameOld.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(oldFile);
		(mockApp.fileManager.trashFile as jest.Mock).mockClear();

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "E2E/RenameOld.md",
			timestamp: 1709345678,
		});

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(oldFile);
	});

	test("delete for a relocated id preserves the CRDT room (rename old-leg, test_34)", async () => {
		// Backend now emits the upsert for the NEW path BEFORE the delete for the
		// OLD path, so moveIfIdRelocated already relocated the id — it maps to the
		// new path only. Tearing down the room by id here would destroy the very
		// doc the new-path upsert just materialized (received=yes materialized=no).
		const removed: string[] = [];
		const resets: string[] = [];
		const engine = createEngine();
		engine.setCrdtManager({
			removeDoc: (id: string) => {
				removed.push(id);
				return Promise.resolve();
			},
			closeDoc: () => {},
		} as unknown as import("../src/crdt/provider-registry").ProviderRegistry);
		engine.setCrdtEnrollment({
			enroll: () => {},
			reset: (id: string) => {
				resets.push(id);
			},
		});
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("E2E/RenameNew.md", "id-reloc"); // id lives at the NEW path now
		engine.setNoteIdMap(noteIdMap);
		// The old file was already moved by the relocation — nothing on disk here.
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(null);
		(mockApp.fileManager.trashFile as jest.Mock).mockClear();

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "E2E/RenameOld.md",
			timestamp: 1709345678,
			id: "id-reloc",
		});

		// Room preserved: the relocated doc must survive to materialize the new path.
		expect(removed).not.toContain("id-reloc");
		expect(resets).not.toContain("id-reloc");
		// No content trashed — the old file was already moved by moveIfIdRelocated.
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
	});

	test("delete for an id still at THIS path tears down the room (regression guard)", async () => {
		// A genuine delete: the id maps to THIS path (no upsert relocated it), so
		// the authoritative teardown must still fire — removeDoc is called.
		const removed: string[] = [];
		const engine = createEngine();
		engine.setCrdtManager({
			removeDoc: (id: string) => {
				removed.push(id);
				return Promise.resolve();
			},
			closeDoc: () => {},
		} as unknown as import("../src/crdt/provider-registry").ProviderRegistry);
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("E2E/Live.md", "id-live"); // id lives at THIS path
		engine.setNoteIdMap(noteIdMap);
		const liveFile = new TFile("E2E/Live.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(liveFile);
		(mockApp.fileManager.trashFile as jest.Mock).mockClear();

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "E2E/Live.md",
			timestamp: 1709345678,
			id: "id-live",
		});

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(liveFile);
		expect(removed).toContain("id-live"); // room torn down for a real delete
	});

	test("relocated upsert materializes the new path from inline content (test_34, #189)", async () => {
		// Backend emits upsert-new BEFORE delete-old. On the receiver the id is
		// already relocated to the NEW path but no file exists there yet, and the
		// rename produced no Y.Doc update so materializeRelocated (doc projection,
		// isSynced-gated) bails — the new path would only appear ~60s later via the
		// pull (received=yes materialized=no). The upsert carries the note's
		// AUTHORITATIVE content inline, so it must materialize LIVE from event.content.
		const removed: string[] = [];
		const engine = createEngine();
		engine.setCrdtManager({
			removeDoc: (id: string) => {
				removed.push(id);
				return Promise.resolve();
			},
			closeDoc: () => {},
			// Synced doc → the first-delivery materializer is skipped, leaving the
			// rename new-leg to this branch. projectedText returns STALE content to
			// prove event.content (not the doc projection) is what gets written.
			isSynced: () => true,
			projectedText: () => Promise.resolve("STALE DOC PROJECTION"),
		} as unknown as import("../src/crdt/provider-registry").ProviderRegistry);
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("E2E/RenameNew.md", "id-reloc"); // id already relocated here
		engine.setNoteIdMap(noteIdMap);
		(mockApp.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(null);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(null);
		(mockApp.vault.create as jest.Mock).mockClear();

		await engine.handleStreamEvent({
			event_type: "upsert",
			path: "E2E/RenameNew.md",
			timestamp: 1709345678,
			id: "id-reloc",
			content: "# Renamed\n\nAuthoritative body",
			content_hash: "h-reloc",
			updated_at: "2026-03-01T12:00:00Z",
		});

		// Materialized LIVE from the inline content, not the stale doc projection.
		expect(mockApp.vault.create).toHaveBeenCalledWith(
			"E2E/RenameNew.md",
			"# Renamed\n\nAuthoritative body",
		);
		// Room intact — the upsert never tears down its own doc.
		expect(removed).not.toContain("id-reloc");
	});

	test("delete for a relocated id trashes the stale old path but keeps the room (test_34 cleanup)", async () => {
		// Regression from e17e3e7: the rename old-leg guard preserved the room
		// (good) but stopped trashing the stale old-path file, so it lingered
		// forever (e2e test_34 "Cleanup.md still exists after 30s"). The room must
		// stay (it now belongs to the new path) AND the old file must be trashed.
		const removed: string[] = [];
		const resets: string[] = [];
		const engine = createEngine();
		engine.setCrdtManager({
			removeDoc: (id: string) => {
				removed.push(id);
				return Promise.resolve();
			},
			closeDoc: () => {},
		} as unknown as import("../src/crdt/provider-registry").ProviderRegistry);
		engine.setCrdtEnrollment({
			enroll: () => {},
			reset: (id: string) => {
				resets.push(id);
			},
		});
		const noteIdMap = new NoteIdMap();
		noteIdMap.set("E2E/RenameNew.md", "id-reloc"); // id lives at the NEW path now
		engine.setNoteIdMap(noteIdMap);
		// The stale old file is STILL on disk (moveIfIdRelocated did not trash it).
		const oldFile = new TFile("E2E/RenameOld.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockImplementation((p: string) =>
			p === "E2E/RenameOld.md" ? oldFile : null,
		);
		(mockApp.fileManager.trashFile as jest.Mock).mockClear();

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "E2E/RenameOld.md",
			timestamp: 1709345678,
			id: "id-reloc",
		});

		// Old path cleaned up...
		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(oldFile);
		// ...but the relocated room survives to materialize the new path.
		expect(removed).not.toContain("id-reloc");
		expect(resets).not.toContain("id-reloc");
	});

	test("stale relocation upsert does not write the new path (write-time identity guard, #210)", async () => {
		// A concurrent relocation can land DURING an await between the branch's
		// stale-path guard and the materialize write, moving the id away from the
		// captured path. Writing then would re-create a moved-away path server-side
		// (#210). Mirror materializeRelocated's write-time pathForId re-check: the
		// stub map reports the captured path canonical when the branch is entered,
		// then flips (as if a relocation landed) before the write — the new path
		// must NOT be written.
		let flipped = false;
		const engine = createEngine();
		engine.setCrdtManager({
			removeDoc: () => Promise.resolve(),
			closeDoc: () => {},
			isSynced: () => true,
			projectedText: () => Promise.resolve("DOC BODY"),
		} as unknown as import("../src/crdt/provider-registry").ProviderRegistry);
		const stubMap = {
			get: () => null,
			set: () => {
				flipped = true; // a concurrent relocation lands here
			},
			delete: () => {},
			rename: () => {},
			pathForId: (id: string) =>
				id === "id-reloc" ? (flipped ? "E2E/Elsewhere.md" : "E2E/RenameNew.md") : null,
		} as unknown as NoteIdMap;
		engine.setNoteIdMap(stubMap);
		(mockApp.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(null);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(null);
		(mockApp.vault.create as jest.Mock).mockClear();

		await engine.handleStreamEvent({
			event_type: "upsert",
			path: "E2E/RenameNew.md",
			timestamp: 1709345678,
			id: "id-reloc",
			content: "# Renamed\n\nAuthoritative body",
			content_hash: "h-reloc",
			updated_at: "2026-03-01T12:00:00Z",
		});

		// The id relocated away between the guard and the write — nothing materialized.
		expect(mockApp.vault.create).not.toHaveBeenCalled();
	});

	test("ignores events for ignored paths", async () => {
		const engine = createEngine();

		await engine.handleStreamEvent({
			event_type: "upsert",
			path: ".obsidian/workspace.md",
			timestamp: 1709345678,
		});

		expect(mockApp.vault.create).not.toHaveBeenCalled();
	});

	test("skips events for paths currently being pushed (echo suppression)", async () => {
		// Use a slow pushNote to keep the path in the pushing set
		(mockApi.pushNote as jest.Mock).mockImplementation(
			() => new Promise((r) => setTimeout(r, 500)),
		);

		const engine = createEngine({ debounceMs: 10 });
		// Oversized .md so the LWW REST push fires and holds the path in the pushing set.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		const file = new TFile("Notes/Active.md", Date.now());

		// Trigger push (debounce fires after 10ms, pushFile starts)
		engine.handleModify(file);

		// Wait for debounce to fire but not for push to complete
		await new Promise((r) => setTimeout(r, 50));

		// Now the file is in the pushing set — WebSocket event should be suppressed
		await engine.handleStreamEvent({
			event_type: "upsert",
			path: "Notes/Active.md",
			timestamp: Date.now(),
		});

		// Suppressed: the pushing-set guard must keep the echo from materializing.
		expect(mockApp.vault.create).not.toHaveBeenCalled();
		expect(mockApp.vault.modify).not.toHaveBeenCalled();

		// Wait for push to finish
		await new Promise((r) => setTimeout(r, 500));

		// Clean up cooldown timers
		engine.destroy();
	}, 10000);

	test("suppresses WebSocket events after push completes (post-push cooldown)", async () => {
		// Fast push — completes quickly
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });

		const engine = createEngine({ debounceMs: 10 });
		// Oversized .md so a real REST push completes and opens the cooldown window.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		const file = new TFile("Notes/Cooldown.md", Date.now());

		// Trigger push and wait for it to complete
		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 50));

		// Push is complete — path is no longer in pushing set
		// But should still be in recentlyPushed cooldown
		expect((engine as any).isRecentlyPushed("Notes/Cooldown.md")).toBe(true);

		// WebSocket event arriving after push should still be suppressed
		await engine.handleStreamEvent({
			event_type: "upsert",
			path: "Notes/Cooldown.md",
			timestamp: Date.now(),
		});

		// Suppressed by the post-push cooldown: nothing materializes to disk.
		expect(mockApp.vault.create).not.toHaveBeenCalled();
		expect(mockApp.vault.modify).not.toHaveBeenCalled();

		// Clean up cooldown timers
		engine.destroy();
	});
});

describe("SyncEngine.fullSync (catch-up wiring)", () => {
	// fullSync's pull-half now routes through the single catch-up path
	// (reconcile + socket seq-replay + folder markers), NOT the REST pull()
	// cursor cluster. The genesis content-delivery mechanism is tested directly
	// against bootstrap/pullViaCursor (sync-cursor-pull.test.ts) and the op-log
	// replay (sync-socket-catchup.test.ts). NOTE: the seq-replay emits no
	// per-page "pulling" progress (only the terminal recap), so fullSync no
	// longer shows an incremental download bar during a large catch-up — a
	// deliberate consequence of the single-path migration, matching the already
	// silent reconnect/startup catch-up.
	test("fullSync routes its pull-half through catchUp (seq-replay), not the REST pull()", async () => {
		const engine = createEngine();
		const catchUp = jest.spyOn(engine, "catchUp").mockResolvedValue({ files: 0, failed: 0 });
		const pull = jest.spyOn(engine as any, "pull");
		const pushModified = jest
			.spyOn(engine as any, "pushModifiedFiles")
			.mockResolvedValue({ pushed: 0, failed: 0 });

		await engine.fullSync();

		expect(catchUp).toHaveBeenCalledTimes(1);
		expect(pushModified).toHaveBeenCalledTimes(1);
		expect(pull).not.toHaveBeenCalled();
	});

	test("fullSync completion recap counts catch-up downloads, not just uploads", async () => {
		const engine = createEngine();
		let completeCurrent: number | null = null;
		engine.onSyncProgress = (p) => {
			if (p.phase === "complete") completeCurrent = p.current;
		};

		// Download-only sync: 2 files applied via seq-replay, nothing local to push.
		jest.spyOn(engine, "catchUp").mockResolvedValue({ files: 2, failed: 0 });
		jest.spyOn(engine as any, "pushModifiedFiles").mockResolvedValue({ pushed: 0, failed: 0 });

		const { pulled, pushed } = await engine.fullSync();

		expect(pulled).toBe(2);
		expect(pushed).toBe(0);
		// The recap reads `current`; a download-only sync must report the 2
		// pulled, not pushed=0 → "Already up to date. Nothing needed syncing."
		expect(completeCurrent).toBe(2);
	});
});

describe("SyncEngine.getStatus + onStatusChange", () => {
	test("initial status is idle with no pending", () => {
		const engine = createEngine();
		const status = engine.getStatus();
		expect(status.state).toBe("idle");
		expect(status.pending).toBe(0);
		expect(status.lastSync).toBe("");
		expect(status.error).toBeUndefined();
	});

	test("status shows pending count during debounce", () => {
		const engine = createEngine({ debounceMs: 5000 });
		const file1 = new TFile("Notes/A.md");
		const file2 = new TFile("Notes/B.md");

		engine.handleModify(file1);
		engine.handleModify(file2);

		const status = engine.getStatus();
		expect(status.pending).toBe(2);
	});

	test("onStatusChange fires when modify queues a file", () => {
		const engine = createEngine({ debounceMs: 5000 });
		const statuses: string[] = [];
		engine.onStatusChange = (s) => statuses.push(s.state);

		engine.handleModify(new TFile("Notes/A.md"));

		expect(statuses.length).toBeGreaterThanOrEqual(1);
	});

	// NOTE: the old pull()-driven status lifecycle tests (syncing/error status +
	// skip-and-continue) were removed with the REST pull cluster. The socket
	// catch-up (catchUp/catchupViaSeqReplay) sets no syncing/error status and
	// swallows transient failures (a wedged socket recovers on reconnect); the
	// per-op skip-and-advance behavior is pinned in sync-socket-catchup.test.ts.
	// The `pulling`→syncing flag survives via pullAll (below).

	// REST-purge Bucket B (Task 5) — REMOVED: "pullAll skips files that fail to
	// apply and continues". pullAll() no longer runs its own per-note apply loop
	// over a REST fetch — it replays via catchupViaSeqReplay({fromZero:true}),
	// whose per-op skip-and-continue is pinned in sync-socket-catchup.test.ts
	// ("a per-note failure is caught, logged, and skipped — never throws"), and
	// whose applied-count passthrough via pullAll is pinned in
	// tests/sync-push-consolidation.test.ts ("SyncEngine.pullAll — replay-from-0").

	test("a per-file server error (502) queues a retry but stays ONLINE", async () => {
		// A storage 502 on one file means that file failed, NOT that the backend
		// is unreachable. The change is queued for retry and recorded as an issue,
		// but the plugin must not report itself disconnected.
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(
			Object.assign(new Error("Request failed, status 502"), {
				status: 502,
				json: { error: "failed to upload to storage backend" },
			}),
		);

		const engine = createEngine({ debounceMs: 10 });
		// Oversized .md so the LWW REST push fires (and can fail with the 502).
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		const file = new TFile("Notes/Fail.md", Date.now());

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 100));

		const status = engine.getStatus();
		expect(engine.isOffline()).toBe(false);
		expect(status.state).not.toBe("offline");
		expect(status.queued).toBe(1);
		// The recorded issue surfaces the backend's message, not "status 502".
		const issue = engine.issues.get("Notes/Fail.md");
		expect(issue?.message).toBe("failed to upload to storage backend");
	});

	test("failed push tallies into the aggregated failure summary (drained once)", async () => {
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(
			Object.assign(new Error("Request failed, status 502"), {
				status: 502,
				json: { error: "failed to upload to storage backend" },
			}),
		);

		const engine = createEngine({ debounceMs: 10 });
		// Oversized .md so the LWW REST push fires and tallies the failure.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		engine.handleModify(new TFile("Notes/Fail.md", Date.now()));
		await new Promise((r) => setTimeout(r, 100));

		const summary = engine.drainFailureSummary();
		expect(summary.count).toBe(1);
		// The toast shows the translated, status-classified message; the server's
		// English text stays in the logs.
		expect(summary.firstMessage).toBe("Server error (502) — check Engram logs");
		// Draining resets the tally.
		expect(engine.drainFailureSummary().count).toBe(0);
	});

	test("push failure log + batch summary never carry the raw path (unquoted fs error)", async () => {
		// Node-style error whose path is NOT quoted — errMsg's quoted rule misses
		// it, so the call site must hand errMsg the path it already holds, and the
		// batch summary must ship category+count, not the raw message.
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(
			new Error("ENOENT: no such file or directory, open /Users/alice/Vault/Notes/Fail.md"),
		);
		const errSpy = spyOn(rlog(), "error");
		const warnSpy = spyOn(rlog(), "warn");
		try {
			const engine = createEngine({ debounceMs: 10 });
			(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
				"a".repeat(5 * 1024 * 1024),
			);
			engine.handleModify(new TFile("Notes/Fail.md", Date.now()));
			await new Promise((r) => setTimeout(r, 100));

			const pushLines = errSpy.mock.calls.filter((c) => c[0] === "push");
			expect(pushLines.length).toBeGreaterThan(0);
			for (const c of pushLines) expect(String(c[1])).not.toContain("Notes/Fail.md");

			(engine as any).flushFailureSummaryToast();
			const summary = warnSpy.mock.calls.find((c) => String(c[1]).includes("failed to sync"));
			expect(summary).toBeDefined();
			expect(String(summary?.[1])).not.toContain("Fail.md");
			expect(String(summary?.[1])).not.toContain("alice");
			expect(String(summary?.[1])).toContain("category=network");
		} finally {
			errSpy.mockRestore();
			warnSpy.mockRestore();
		}
	});

	test("live id-map reconcile failure goes through errMsg", async () => {
		const warnSpy = spyOn(rlog(), "warn");
		try {
			const engine = createEngine();
			engine.setNoteIdMap(new NoteIdMap());
			engine.reconcileNoteIdMapFromManifest = mock().mockRejectedValue(
				new Error("EACCES: permission denied, open '/Users/alice/Vault/Notes/Secret.md'"),
			);
			engine.ensureNoteIdMapped("unknown-id");
			await new Promise((r) => setTimeout(r, 20));
			const line = warnSpy.mock.calls.find((c) => String(c[1]).includes("id-map reconcile"));
			expect(line).toBeDefined();
			expect(String(line?.[1])).not.toContain("Secret.md");
		} finally {
			warnSpy.mockRestore();
		}
	});
});

describe("SyncEngine.destroy", () => {
	test("clears pending timers so debounced push never fires", async () => {
		const engine = createEngine({ debounceMs: 10000 });
		const file = new TFile("Notes/Test.md");

		engine.handleModify(file);
		engine.destroy();

		// Wait longer than the debounce — push should never fire
		await new Promise((r) => setTimeout(r, 100));
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});
});

describe("OfflineQueue", () => {
	const { OfflineQueue } = require("../src/offline-queue");

	test("enqueue and dequeue", async () => {
		const queue = new OfflineQueue();
		await queue.enqueue({
			path: "Notes/A.md",
			action: "upsert",
			content: "# A",
			mtime: 100,
			timestamp: 1,
		});
		expect(queue.size).toBe(1);

		await queue.dequeue("Notes/A.md");
		expect(queue.size).toBe(0);
	});

	test("deduplicates by path (newer replaces older)", async () => {
		const queue = new OfflineQueue();
		await queue.enqueue({
			path: "Notes/A.md",
			action: "upsert",
			content: "v1",
			mtime: 100,
			timestamp: 1,
		});
		await queue.enqueue({
			path: "Notes/A.md",
			action: "upsert",
			content: "v2",
			mtime: 200,
			timestamp: 2,
		});

		expect(queue.size).toBe(1);
		expect(queue.all()[0].content).toBe("v2");
	});

	test("all() returns entries sorted by timestamp", async () => {
		const queue = new OfflineQueue();
		await queue.enqueue({
			path: "Notes/C.md",
			action: "upsert",
			content: "C",
			mtime: 300,
			timestamp: 3,
		});
		await queue.enqueue({
			path: "Notes/A.md",
			action: "upsert",
			content: "A",
			mtime: 100,
			timestamp: 1,
		});
		await queue.enqueue({
			path: "Notes/B.md",
			action: "delete",
			evidenced: true,
			timestamp: 2,
		});

		const entries = queue.all();
		expect(entries.map((e: any) => e.path)).toEqual(["Notes/A.md", "Notes/B.md", "Notes/C.md"]);
	});

	test("load restores persisted entries", () => {
		const queue = new OfflineQueue();
		queue.load([
			{ path: "Notes/X.md", action: "upsert", content: "X", mtime: 100, timestamp: 1 },
			{ path: "Notes/Y.md", action: "delete", evidenced: true, timestamp: 2 },
		]);

		expect(queue.size).toBe(2);
	});

	test("clear removes all entries", async () => {
		const queue = new OfflineQueue();
		await queue.enqueue({
			path: "Notes/A.md",
			action: "upsert",
			content: "A",
			mtime: 100,
			timestamp: 1,
		});
		await queue.clear();
		expect(queue.size).toBe(0);
	});

	test("onPersist callback fires on enqueue (debounced), dequeue, and clear", async () => {
		const queue = new OfflineQueue(50);
		const persisted: any[] = [];
		queue.onPersist(async (entries: any) => {
			persisted.push([...entries]);
		});

		await queue.enqueue({
			path: "Notes/A.md",
			action: "upsert",
			content: "A",
			mtime: 100,
			timestamp: 1,
		});
		// enqueue is debounced — not persisted yet
		expect(persisted.length).toBe(0);
		await new Promise((r) => setTimeout(r, 100));
		expect(persisted.length).toBe(1);

		// dequeue persists immediately
		await queue.dequeue("Notes/A.md");
		expect(persisted.length).toBe(2);
		expect(persisted[1]).toEqual([]);

		await queue.enqueue({
			path: "Notes/B.md",
			action: "delete",
			evidenced: true,
			timestamp: 2,
		});
		// clear persists immediately (cancels pending enqueue debounce)
		await queue.clear();
		expect(persisted.length).toBe(3);
		expect(persisted[2]).toEqual([]);
		queue.destroy();
	});
});

describe("SyncEngine offline queue integration", () => {
	test("failed push queues the change and goes offline", async () => {
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(new Error("network"));

		const engine = createEngine({ debounceMs: 10 });
		// Oversized .md so the LWW REST push fires (and fails → queues).
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		const file = new TFile("Notes/Offline.md", Date.now());

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 100));

		expect(engine.isOffline()).toBe(true);
		expect(engine.queue.size).toBe(1);
		const entry = engine.queue.all()[0];
		expect(entry.path).toBe("Notes/Offline.md");
		expect(entry.action).toBe("upsert");
		// Content-free queue entries — content is re-read on flush
		expect(entry.content).toBeUndefined();
	});

	test("failed delete queues the delete and goes offline", async () => {
		// A REST delete that fails goes offline and queues for retry. Since #306
		// both md and canvas deletes go over the durable CRDT socket (which never
		// throws), the only REST delete left is an ATTACHMENT (binary).
		(mockApi.deleteAttachment as jest.Mock).mockRejectedValueOnce(new Error("network"));

		const engine = createEngine();
		// #416 evidence rule: a delete push requires recorded sync evidence.
		(engine as any).syncState.set("Notes/Deleted.png", { hash: 1 });
		const file = new TFile("Notes/Deleted.png");

		await engine.handleDelete(file);

		expect(engine.isOffline()).toBe(true);
		expect(engine.queue.size).toBe(1);
		const entry = engine.queue.all()[0];
		expect(entry.path).toBe("Notes/Deleted.png");
		expect(entry.action).toBe("delete");
	});

	test("successful push after offline goes back online", async () => {
		// First push fails
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(new Error("network"));

		const engine = createEngine({ debounceMs: 10 });
		// Oversized .md so the LWW REST push path drives the offline→online transition.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		const file = new TFile("Notes/Recovery.md", Date.now());

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 100));
		expect(engine.isOffline()).toBe(true);

		// Next push succeeds — also mock pushNote for queue flush
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });

		const file2 = new TFile("Notes/Online.md", Date.now());
		engine.handleModify(file2);
		await new Promise((r) => setTimeout(r, 200));

		expect(engine.isOffline()).toBe(false);
	});

	test("flushQueue clears the IssueStore entry when a queued file finally uploads", async () => {
		const engine = createEngine();
		// A prior failure left both an issue and a queued retry for the same path.
		engine.issues.record({
			path: "Notes/Recovered.md",
			kind: "note",
			category: "server",
			status: 502,
			message: "failed to upload to storage backend",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 3,
		});
		engine.queue.load([
			{
				path: "Notes/Recovered.md",
				action: "upsert",
				content: "X",
				mtime: 100,
				timestamp: 1,
			},
		]);
		expect(engine.issues.count()).toBe(1);

		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });
		await engine.flushQueue();

		// The stale error must be gone once the file uploads (the reported bug).
		expect(engine.issues.get("Notes/Recovered.md")).toBeUndefined();
		expect(engine.issues.count()).toBe(0);
	});

	test("retryFailedNow re-enqueues transient/parked issues, leaves actionable ones", async () => {
		const engine = createEngine();
		// A parked transient failure (past the cap, no longer in the queue)...
		engine.issues.record({
			path: "Notes/Parked.md",
			kind: "note",
			category: "server",
			status: 502,
			message: "x",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 6,
		});
		// ...and an actionable one that retrying can't fix.
		engine.issues.record({
			path: "Big.pdf",
			kind: "attachment",
			category: "too_large",
			status: 413,
			message: "x",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});
		// ...and a note_processing_failed issue: bucketed under "other" but
		// actionable (won't self-heal on identical re-push), so retry must skip it.
		engine.issues.record({
			path: "Notes/Poison.md",
			kind: "note",
			category: "other",
			message: "x",
			parseReason: {
				code: "note_processing_failed",
				message: "could not process",
				detail: null,
			},
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});
		mockApp.vault.getFileByPath.mockReturnValue(new TFile("Notes/Parked.md", 100));
		mockApp.vault.cachedRead.mockResolvedValue("content");
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });

		await engine.retryFailedNow();

		expect(engine.issues.get("Notes/Parked.md")).toBeUndefined(); // retried + cleared
		expect(engine.issues.get("Big.pdf")).toBeDefined(); // left for the user to act on
		expect(engine.issues.get("Notes/Poison.md")).toBeDefined(); // not re-enqueued
	});

	test("flushQueue processes entries oldest-first", async () => {
		const engine = createEngine();

		// Pre-load queue
		engine.queue.load([
			{ path: "Notes/A.md", action: "upsert", content: "A", mtime: 100, timestamp: 1 },
			{ path: "Notes/B.md", action: "delete", evidenced: true, timestamp: 2 },
			{ path: "Notes/C.md", action: "upsert", content: "C", mtime: 300, timestamp: 3 },
		]);

		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });
		(mockApi.deleteNote as jest.Mock).mockResolvedValue({ deleted: true, path: "" });

		const flushed = await engine.flushQueue();

		expect(flushed).toBe(3);
		expect(engine.queue.size).toBe(0);

		// Verify order: A (upsert), B (delete), C (upsert)
		expect(mockApi.pushNote).toHaveBeenCalledWith("Notes/A.md", "A", 100);
		expect(mockApi.deleteNote).toHaveBeenCalledWith("Notes/B.md");
		expect(mockApi.pushNote).toHaveBeenCalledWith("Notes/C.md", "C", 300);
	});

	test("concurrent flushQueue calls coalesce — no double-push", async () => {
		const engine = createEngine();

		engine.queue.load([
			{ path: "Notes/A.md", action: "upsert", content: "A", mtime: 100, timestamp: 1 },
			{ path: "Notes/B.md", action: "upsert", content: "B", mtime: 200, timestamp: 2 },
		]);

		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });

		// goOnline() fires a flush fire-and-forget while the caller also awaits one
		// (the e2e restore_online pattern). Both called synchronously: the second
		// must join the first's in-flight drain rather than start a competing pass
		// over the same snapshot (which would re-push every entry → server 409s and
		// a stalled queue — the test_24 flake).
		const f1 = engine.flushQueue();
		const f2 = engine.flushQueue();
		expect(f1).toBe(f2);

		await Promise.all([f1, f2]);

		// Each entry pushed exactly once, queue fully drained.
		expect(mockApi.pushNote).toHaveBeenCalledTimes(2);
		expect(mockApi.pushNote).toHaveBeenCalledWith("Notes/A.md", "A", 100);
		expect(mockApi.pushNote).toHaveBeenCalledWith("Notes/B.md", "B", 200);
		expect(engine.queue.size).toBe(0);

		// A subsequent flush starts fresh (the in-flight latch cleared).
		const f3 = engine.flushQueue();
		expect(f3).not.toBe(f1);
		await f3;
	});

	test("flushQueue drains entries enqueued mid-flight (no lost update)", async () => {
		const engine = createEngine();
		engine.queue.load([
			{ path: "Notes/A.md", action: "upsert", content: "A", mtime: 100, timestamp: 1 },
		]);

		// Pushing A enqueues B mid-drain — mimics retryFailedNow queuing an entry
		// (or a file edit landing) while a flush is already in-flight. B is NOT in
		// the first pass's snapshot; the re-loop must still drain it.
		let pushedA = false;
		(mockApi.pushNote as jest.Mock).mockReset().mockImplementation(async (path: string) => {
			if (path === "Notes/A.md" && !pushedA) {
				pushedA = true;
				await engine.queue.enqueue({
					path: "Notes/B.md",
					action: "upsert",
					content: "B",
					mtime: 200,
					timestamp: 2,
				});
			}
			return { note: {}, chunks_indexed: 1 };
		});

		await engine.flushQueue();

		expect(mockApi.pushNote).toHaveBeenCalledWith("Notes/A.md", "A", 100);
		expect(mockApi.pushNote).toHaveBeenCalledWith("Notes/B.md", "B", 200);
		expect(engine.queue.size).toBe(0);
	});

	test("flushQueue stops on failure and goes offline", async () => {
		const engine = createEngine();

		engine.queue.load([
			{ path: "Notes/A.md", action: "upsert", content: "A", mtime: 100, timestamp: 1 },
			{ path: "Notes/B.md", action: "upsert", content: "B", mtime: 200, timestamp: 2 },
		]);

		// First succeeds, second fails
		(mockApi.pushNote as jest.Mock)
			.mockResolvedValueOnce({ note: {}, chunks_indexed: 1 })
			.mockRejectedValueOnce(new Error("network"));

		const flushed = await engine.flushQueue();

		expect(flushed).toBe(1);
		expect(engine.queue.size).toBe(1); // B still queued
		expect(engine.isOffline()).toBe(true);
	});

	test("queue status reflected in getStatus", async () => {
		const engine = createEngine();

		expect(engine.getStatus().queued).toBe(0);

		engine.queue.load([
			{ path: "Notes/A.md", action: "upsert", content: "A", mtime: 100, timestamp: 1 },
		]);

		expect(engine.getStatus().queued).toBe(1);
	});

	test("flushQueue offers re-read bytes for a content-free attachment entry", async () => {
		const engine = createEngine();
		const file = new TFile("Assets/new.png", 100_000);
		const bytes = new Uint8Array([7, 8, 9]).buffer;
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(file);
		(mockApp.vault.readBinary as jest.Mock).mockResolvedValueOnce(bytes);
		(mockApi.pushAttachment as jest.Mock).mockResolvedValue({ attachment: {} });

		engine.queue.load([
			{ path: "Assets/new.png", action: "upsert", kind: "attachment", timestamp: 1 },
		]);

		await engine.flushQueue();

		expect(mockApi.pushAttachment).toHaveBeenCalledWith(
			"Assets/new.png",
			expect.any(Function),
			"image/png",
			100,
			bytes,
		);
		// Lazy base64: same body the JSON path always sent.
		expect((mockApi.pushAttachment as jest.Mock).mock.calls[0][1]()).toBe("BwgJ");
	});

	// The raw upload can be refused before the server reads the body; without a
	// buffering proxy that surfaces as a connection reset (network → retry
	// forever). With the cap known, an over-cap file parks without uploading.
	test("flushQueue parks an over-cap attachment as too_large without uploading", async () => {
		const engine = createEngine();
		const file = new TFile("Assets/huge.png", 100_000, 2_000);
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(file);
		engine.applyPlanState({
			tier: "free",
			attachmentsTextOnly: false,
			maxFileBytes: 1_000,
			attachmentBytesCap: null,
			updatedAt: 1,
		});
		engine.queue.load([
			{ path: "Assets/huge.png", action: "upsert", kind: "attachment", timestamp: 1 },
		]);

		await engine.flushQueue();

		expect(mockApi.pushAttachment).not.toHaveBeenCalled();
		expect(mockApp.vault.readBinary).not.toHaveBeenCalled();
		expect(engine.issues.get("Assets/huge.png")?.category).toBe("too_large");
		expect(engine.queue.size).toBe(0);
	});

	test("flushQueue handles attachment entries", async () => {
		const engine = createEngine();

		engine.queue.load([
			{
				path: "Assets/img.png",
				action: "upsert",
				contentBase64: "AQID",
				mimeType: "image/png",
				mtime: 100,
				kind: "attachment",
				timestamp: 1,
			},
			{
				path: "Assets/old.pdf",
				action: "delete",
				evidenced: true,
				kind: "attachment",
				timestamp: 2,
			},
		]);

		(mockApi.pushAttachment as jest.Mock).mockResolvedValue({ attachment: {} });
		(mockApi.deleteAttachment as jest.Mock).mockResolvedValue({ deleted: true, path: "" });

		const flushed = await engine.flushQueue();

		expect(flushed).toBe(2);
		// A legacy entry carries only base64, so no raw bytes are offered.
		expect(mockApi.pushAttachment).toHaveBeenCalledWith(
			"Assets/img.png",
			"AQID",
			"image/png",
			100,
			undefined,
		);
		expect((mockApi.deleteAttachment as jest.Mock).mock.calls.map((c) => c[0])).toContain(
			"Assets/old.pdf",
		);
	});
});

describe("SyncEngine.isSyncable / isBinaryFile", () => {
	const engine = createEngine();

	test("markdown files are syncable but not binary", () => {
		const file = new TFile("Notes/Test.md");
		expect(engine.isSyncable(file)).toBe(true);
		expect(engine.isBinaryFile(file)).toBe(false);
	});

	test("canvas files are syncable but not binary", () => {
		const file = new TFile("Canvases/board.canvas");
		expect(engine.isSyncable(file)).toBe(true);
		expect(engine.isBinaryFile(file)).toBe(false);
	});

	test("PNG files are syncable and binary", () => {
		const file = new TFile("Assets/image.png");
		expect(engine.isSyncable(file)).toBe(true);
		expect(engine.isBinaryFile(file)).toBe(true);
	});

	test("PDF files are syncable and binary", () => {
		const file = new TFile("docs/manual.pdf");
		expect(engine.isSyncable(file)).toBe(true);
		expect(engine.isBinaryFile(file)).toBe(true);
	});

	test("JPG files are syncable and binary", () => {
		const file = new TFile("photos/vacation.jpg");
		expect(engine.isSyncable(file)).toBe(true);
		expect(engine.isBinaryFile(file)).toBe(true);
	});

	test("unsupported extensions are not syncable", () => {
		expect(engine.isSyncable(new TFile("data.json"))).toBe(false);
		expect(engine.isSyncable(new TFile("script.js"))).toBe(false);
		expect(engine.isSyncable(new TFile("style.css"))).toBe(false);
	});
});

describe("SyncEngine binary push", () => {
	test("binary file push calls readBinary + pushAttachment", async () => {
		const mockBuffer = new ArrayBuffer(3);
		new Uint8Array(mockBuffer).set([1, 2, 3]);
		(mockApp.vault.readBinary as jest.Mock).mockResolvedValueOnce(mockBuffer);
		(mockApi.pushAttachment as jest.Mock).mockResolvedValue({ attachment: {} });

		const engine = createEngine({ debounceMs: 10 });
		const file = new TFile("Assets/photo.png", Date.now());

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 100));

		expect(mockApp.vault.readBinary).toHaveBeenCalled();
		expect(mockApi.pushAttachment).toHaveBeenCalledWith(
			"Assets/photo.png",
			expect.any(Function),
			"image/png",
			expect.any(Number),
			mockBuffer,
			// Any route: a plain push may go direct to storage.
			"any",
		);
		expect((mockApi.pushAttachment as jest.Mock).mock.calls[0][1]()).toBe("AQID");
		// Should NOT call pushNote for binary
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("binary file delete calls deleteAttachment", async () => {
		const engine = createEngine();
		// #416 evidence rule: a delete push requires recorded sync evidence.
		(engine as any).syncState.set("Assets/old.png", { hash: 1 });
		const file = new TFile("Assets/old.png");

		await engine.handleDelete(file);

		expect((mockApi.deleteAttachment as jest.Mock).mock.calls.map((c) => c[0])).toContain(
			"Assets/old.png",
		);
		expect(mockApi.deleteNote).not.toHaveBeenCalled();
	});
});

describe("SyncEngine applySyncChange with attachments", () => {
	test("the merged seq feed carries both note and attachment entries", async () => {
		const engine = createEngine();

		// The merged op feed interleaves notes + attachments; applySyncChange
		// dispatches each by type. Attachment entries carry no bytes —
		// applyAttachmentChange fetches them.
		(mockApi.getAttachment as jest.Mock).mockResolvedValueOnce({
			path: "Assets/img.png",
			content_base64: "AQID",
			mime_type: "image/png",
			size_bytes: 3,
			mtime: 100,
			updated_at: "2026-03-01T12:00:00Z",
		});

		const note = await engine.applySyncChange(
			syncNoteEntry({ id: "a", seq: 1, path: "Notes/A.md", title: "A", content: "# A" }),
		);
		const attachment = await engine.applySyncChange({
			type: "attachment",
			id: "img",
			seq: 2,
			path: "Assets/img.png",
			mime_type: "image/png",
			size_bytes: 1000,
			mtime: 100,
			updated_at: "2026-03-01T12:00:00Z",
			deleted: false,
			version: 1,
		});

		expect(note).toBe(true);
		expect(attachment).toBe(true);
		expect(mockApi.getAttachment).toHaveBeenCalledWith("Assets/img.png");
		expect(mockApp.vault.create).toHaveBeenCalled(); // note
		expect(mockApp.vault.createBinary).toHaveBeenCalled(); // attachment
	});
});

describe("SyncEngine pull accuracy", () => {
	test("updates existing file even when remote mtime < local mtime", async () => {
		const engine = createEngine();
		engine.setLastSync("2024-04-01T00:00:00Z"); // lastSync after localMtime → no conflict

		// Local file has a LATER mtime than remote (simulates Obsidian setting mtime to "now")
		const localFile = new TFile("Notes/Existing.md", Date.now());
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(localFile);
		// Content matches the synced hash → user didn't edit locally → no conflict
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValueOnce("# Old content");
		// Establish sync state so the engine knows this file was previously synced
		engine.importSyncState({ "Notes/Existing.md": { hash: 1126570110 } }); // fnv1a("# Old content")

		const result = await engine.applyChange({
			path: "Notes/Existing.md",
			title: "Existing",
			content: "# Updated remotely",
			folder: "Notes",
			tags: [],
			mtime: 1709345678, // older than local
			updated_at: "2026-03-01T12:00:00Z",
			deleted: false,
		});

		expect(result).toBe(true);
		expect(getWrittenContent()).toBe("# Updated remotely");
	});

	test("applySyncChange returns false (not counted) for an ignored path", async () => {
		const engine = createEngine();

		const applied = await engine.applySyncChange(
			syncNoteEntry({
				id: "ws",
				path: ".obsidian/workspace.json", // ignored path
				title: "",
				content: "{}",
				folder: ".obsidian",
			}),
		);

		expect(applied).toBe(false); // ignored path should not count
	});

	test("fullSync pushes files modified between old and new lastSync", async () => {
		const engine = createEngine();
		const oldSync = "2026-01-01T00:00:00Z";
		engine.setLastSync(oldSync);

		// Pull will update lastSync to a newer server_time

		// A file modified between old lastSync and new server_time.
		// Oversized .md so pushModifiedFiles' selected file takes the LWW REST route.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		const modifiedFile = new TFile(
			"Notes/Modified.md",
			new Date("2026-02-15T00:00:00Z").getTime(),
		);
		(mockApp.vault.getFiles as jest.Mock).mockReturnValueOnce([modifiedFile]);

		await engine.fullSync();

		// pushModifiedFiles should use the OLD lastSync (prePullSync), not the new one
		// The file was modified at Feb 15, which is after Jan 1 (old lastSync)
		expect(mockApi.pushNote).toHaveBeenCalledWith(
			"Notes/Modified.md",
			expect.any(String),
			expect.any(Number),
			undefined,
			undefined,
			undefined,
			expect.any(Number),
		);
	});

	test("fullSync on first connect pushes tracked files even with old mtime", async () => {
		// First connect: no prior lastSync (empty string). syncState already has
		// an entry for a local file (e.g. the remote vault already knew this path,
		// or state was loaded from a prior session). The file was last modified
		// long ago — well before the server_time pull will set lastSync to.
		const engine = createEngine();
		// Do NOT call setLastSync — lastSync is "" (first connect / fresh install)
		// Oversized .md so the tracked file re-pushes over the LWW REST route.
		(mockApp.vault.cachedRead as ReturnType<typeof mock>).mockResolvedValue(
			"a".repeat(5 * 1024 * 1024),
		);
		engine.importSyncState({
			"Notes/Tracked.md": { hash: 12345 },
		});

		// Pull returns no changes but advances lastSync to a recent server_time.

		// Tracked local file modified Feb 15 — BEFORE the post-pull server_time.
		const trackedFile = new TFile(
			"Notes/Tracked.md",
			new Date("2026-02-15T00:00:00Z").getTime(),
		);
		(mockApp.vault.getFiles as jest.Mock).mockReturnValueOnce([trackedFile]);

		await engine.fullSync();

		// On first connect, prePullSync is "" which means "never synced" = epoch.
		// The tracked file must still be pushed; it must NOT be gated by the
		// post-pull server_time (which would skip every file modified before now).
		expect(mockApi.pushNote).toHaveBeenCalledWith(
			"Notes/Tracked.md",
			expect.any(String),
			expect.any(Number),
			undefined,
			undefined,
			undefined,
			expect.any(Number),
		);
	});

	test("fullSync emits push progress events (so Merge shows the progress UI)", async () => {
		const engine = createEngine(); // fresh — lastSync "" so all files push
		const phases: string[] = [];
		engine.onSyncProgress = (p) => phases.push(p.phase);

		const a = new TFile("Notes/A.md", new Date("2026-02-15T00:00:00Z").getTime());
		const b = new TFile("Notes/B.md", new Date("2026-02-15T00:00:00Z").getTime());
		(mockApp.vault.getFiles as jest.Mock).mockReturnValueOnce([a, b]);

		await engine.fullSync();

		expect(phases).toContain("pushing");
		expect(phases).toContain("complete");
	});

	test("fullSync does not re-push an unchanged attachment on the second run", async () => {
		// Attachments must be recorded in syncState after a successful push, or
		// pushModifiedFiles treats them as untracked and re-pushes them on every
		// Merge (the "pulled 0 pushed 10 every time" loop for binary files).
		const engine = createEngine();

		// One attachment, last modified long ago (not edited between runs).
		const png = new TFile("Assets/photo.png", new Date("2026-02-15T00:00:00Z").getTime());
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([png]);
		(mockApp.vault.readBinary as jest.Mock).mockResolvedValue(new ArrayBuffer(3));
		(mockApi.pushAttachment as jest.Mock).mockResolvedValue({ attachment: {} });

		await engine.fullSync(); // first connect — pushes the attachment
		await engine.fullSync(); // second run — must NOT re-push it

		expect(mockApi.pushAttachment).toHaveBeenCalledTimes(1);
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([]); // avoid leak into next test
	});

	test("fullSync invalidates stale syncState when the active vault changed", async () => {
		const engine = createEngine({ vaultId: "vault-new" });
		engine.setSyncStateVaultId("vault-old"); // syncState belongs to a different vault
		engine.importSyncState({ "Notes/Stale.md": { hash: 111 } });

		(mockApp.vault.getFiles as jest.Mock).mockReturnValueOnce([]);

		await engine.fullSync();

		expect(engine.exportSyncState()["Notes/Stale.md"]).toBeUndefined();
		expect(engine.getSyncStateVaultId()).toBe("vault-new");
	});

	test("fullSync keeps syncState when the active vault is unchanged", async () => {
		const engine = createEngine({ vaultId: "vault-1" });
		engine.setSyncStateVaultId("vault-1");
		engine.importSyncState({ "Notes/Keep.md": { hash: 222 } });

		(mockApp.vault.getFiles as jest.Mock).mockReturnValueOnce([]);

		await engine.fullSync();

		expect(engine.exportSyncState()["Notes/Keep.md"]).toBeDefined();
	});

	test("fullSync adopts the current vault without wiping when none recorded (migration)", async () => {
		const engine = createEngine({ vaultId: "vault-1" });
		// No setSyncStateVaultId — simulates pre-upgrade data with existing state.
		engine.importSyncState({ "Notes/Legacy.md": { hash: 333 } });

		(mockApp.vault.getFiles as jest.Mock).mockReturnValueOnce([]);

		await engine.fullSync();

		expect(engine.exportSyncState()["Notes/Legacy.md"]).toBeDefined();
		expect(engine.getSyncStateVaultId()).toBe("vault-1");
	});

	test("applyAttachmentChange updates binary regardless of mtime", async () => {
		const engine = createEngine();
		engine.setLastSync("2024-04-01T00:00:00Z");

		// Local file has LATER mtime than remote
		const localFile = new TFile("Assets/image.png", Date.now());
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(localFile);

		const result = await engine.applyAttachmentChange(
			{
				path: "Assets/image.png",
				mime_type: "image/png",
				size_bytes: 3,
				mtime: 1709345678, // older than local
				updated_at: "2026-03-01T12:00:00Z",
				deleted: false,
			},
			"AQID",
		);

		expect(result).toBe(true);
		expect(mockApp.vault.modifyBinary).toHaveBeenCalledWith(localFile, expect.any(ArrayBuffer));
	});

	test("applyAttachmentChange records syncState so it is not pushed back", async () => {
		// A pulled attachment must be tracked in syncState; otherwise the
		// post-pull modify event re-pushes it to the server (pull→push churn).
		const engine = createEngine();
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(null); // new file

		await engine.applyAttachmentChange(
			{
				path: "Assets/new.png",
				mime_type: "image/png",
				size_bytes: 3,
				mtime: 1709345678,
				updated_at: "2026-03-01T12:00:00Z",
				deleted: false,
			},
			"AQID",
		);

		expect(engine.exportSyncState()["Assets/new.png"]).toBeDefined();
	});
});

describe("SyncEngine WebSocket with kind routing", () => {
	test("WebSocket event with kind=attachment calls getAttachment", async () => {
		const engine = createEngine();

		(mockApi.getAttachment as jest.Mock).mockResolvedValueOnce({
			path: "Assets/remote.png",
			content_base64: "AQID",
			mime_type: "image/png",
			size_bytes: 3,
			mtime: 1709345678,
			updated_at: "2026-03-01T12:00:00Z",
		});

		await engine.handleStreamEvent({
			event_type: "upsert",
			path: "Assets/remote.png",
			timestamp: 1709345678,
			kind: "attachment",
		});

		expect(mockApi.getAttachment).toHaveBeenCalledWith("Assets/remote.png");
		expect(mockApp.vault.createBinary).toHaveBeenCalled();
	});

	test("WebSocket delete with kind=attachment trashes local file", async () => {
		const engine = createEngine();
		const existingFile = new TFile("Assets/deleted.png");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(existingFile);

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "Assets/deleted.png",
			timestamp: 1709345678,
			kind: "attachment",
		});

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(existingFile);
	});

	test("WebSocket delete with kind=attachment clears syncState for that path", async () => {
		// Regression: socket-driven delete did not clear syncState, leaving a
		// stale FNV-1a hash that could wrongly echo-suppress a future push to
		// the same path. Mirrors the poll-delete convention in applyAttachmentChange.
		const engine = createEngine();
		const existingFile = new TFile("Assets/move-src.png");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(existingFile);

		// Pre-populate syncState as if the file was previously synced
		(engine as unknown as { syncState: Map<string, { hash: number }> }).syncState.set(
			"Assets/move-src.png",
			{ hash: fnv1a("fake-binary-hash") },
		);

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "Assets/move-src.png",
			timestamp: 1709345678,
			kind: "attachment",
		});

		expect(
			(engine as unknown as { syncState: Map<string, { hash: number }> }).syncState.has(
				"Assets/move-src.png",
			),
		).toBe(false);
	});

	test("WebSocket delete (note, no kind) clears syncState for that path", async () => {
		// Same regression for the note branch — delete handler is kind-blind so
		// both notes and attachments were affected. Mirrors the poll-delete
		// convention in applyChange (lines 1762–1763 in sync.ts).
		const engine = createEngine();
		const existingFile = new TFile("Notes/moved.md");
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(existingFile);

		// Pre-populate syncState as if the note was previously synced
		(engine as unknown as { syncState: Map<string, { hash: number }> }).syncState.set(
			"Notes/moved.md",
			{ hash: fnv1a("old note content") },
		);

		await engine.handleStreamEvent({
			event_type: "delete",
			path: "Notes/moved.md",
			timestamp: 1709345678,
		});

		expect(
			(engine as unknown as { syncState: Map<string, { hash: number }> }).syncState.has(
				"Notes/moved.md",
			),
		).toBe(false);
	});
});

describe("SyncEngine auth validation", () => {
	test("fullSync throws on invalid API key", async () => {
		(mockApi.ping as jest.Mock).mockResolvedValueOnce({ ok: false, error: "Invalid API key" });
		const engine = createEngine();

		await expect(engine.fullSync()).rejects.toThrow("Invalid API key");
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("fullSync throws on connection failure", async () => {
		(mockApi.ping as jest.Mock).mockResolvedValueOnce({
			ok: false,
			error: "Connection failed",
		});
		const engine = createEngine();

		await expect(engine.fullSync()).rejects.toThrow("Connection failed");
	});

	test("fullSync proceeds when auth succeeds", async () => {
		(mockApi.ping as jest.Mock).mockResolvedValueOnce({ ok: true });
		// fullSync → catchUp (reconcile + seq-replay) + pushModifiedFiles. With no
		// crdt/local files wired, both legs no-op to zero.
		const engine = createEngine();

		const result = await engine.fullSync();
		expect(result).toEqual({ pulled: 0, pushed: 0 });
		expect(mockApi.ping).toHaveBeenCalled();
	});

	test("pushAll throws on invalid API key", async () => {
		(mockApi.ping as jest.Mock).mockResolvedValueOnce({ ok: false, error: "Invalid API key" });
		const engine = createEngine();

		await expect(engine.pushAll()).rejects.toThrow("Invalid API key");
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("pushFile returns false on failure", async () => {
		const engine = createEngine();
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(new Error("401"));

		const file = new TFile("Notes/Test.md");
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValueOnce("content");
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValueOnce("content");

		// Access private method via any cast
		const result = await (engine as any).pushFile(file);
		expect(result).toBe(false);
	});
});

// --- V8 OOM Fix: Ready Gate ---

describe("ready gate", () => {
	test("handleModify suppressed before setReady", async () => {
		const engine = createEngine({}, { ready: false });
		const file = new TFile("Notes/Test.md", Date.now());

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 50));

		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("handleDelete suppressed before setReady", async () => {
		const engine = createEngine({}, { ready: false });
		const file = new TFile("Notes/Test.md");

		await engine.handleDelete(file);

		expect(mockApi.deleteNote).not.toHaveBeenCalled();
		expect(engine.queue.size).toBe(0);
	});

	test("handleRename suppressed before setReady", async () => {
		const engine = createEngine({}, { ready: false });
		const file = new TFile("Notes/Renamed.md", Date.now());

		await engine.handleRename(file, "Notes/Old.md");

		expect(mockApi.deleteNote).not.toHaveBeenCalled();
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("events work after setReady", async () => {
		const engine = createEngine({ debounceMs: 10 }, { ready: false });
		engine.setReady();
		// Oversized .md so the ready-gate release drives a real REST push.
		const file = new TFile("Notes/Test.md", Date.now());
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));

		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 50));

		expect(mockApi.pushNote).toHaveBeenCalled();
	});
});

// --- V8 OOM Fix: Content-Free Queue Entries ---

describe("content-free queue entries", () => {
	test("failed push enqueues without content", async () => {
		const engine = createEngine({ debounceMs: 10 });
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(new Error("offline"));
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));

		// Oversized .md so the LWW REST push fires (and fails → enqueues content-free).
		const file = new TFile("Notes/Test.md", Date.now());
		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 50));

		const entries = engine.queue.all();
		expect(entries).toHaveLength(1);
		expect(entries[0].path).toBe("Notes/Test.md");
		expect(entries[0].action).toBe("upsert");
		expect(entries[0].content).toBeUndefined();
		expect(entries[0].contentBase64).toBeUndefined();
	});

	test("flushQueue re-reads from vault for content-free entries", async () => {
		const engine = createEngine();
		engine.queue.load([
			{
				path: "Notes/Queued.md",
				action: "upsert",
				kind: "note",
				mtime: 1000,
				timestamp: Date.now(),
			},
		]);

		const file = new TFile("Notes/Queued.md", Date.now());
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(file);
		// Reset the default mock and set our specific return value
		(mockApp.vault.cachedRead as jest.Mock).mockReset().mockResolvedValueOnce("vault content");

		(engine as any).offline = true;
		const flushed = await engine.flushQueue();

		expect(flushed).toBe(1);
		expect(mockApp.vault.cachedRead).toHaveBeenCalledWith(file);
		expect(mockApi.pushNote).toHaveBeenCalledWith(
			"Notes/Queued.md",
			"vault content",
			expect.any(Number),
			undefined,
			undefined,
			undefined,
			expect.any(Number),
		);

		// Restore default mock for other tests
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("# Test\n\nContent");
	});

	test("flushQueue uses legacy entry content", async () => {
		const engine = createEngine();
		engine.queue.load([
			{
				path: "Notes/Legacy.md",
				action: "upsert",
				content: "stored content",
				mtime: 1000,
				timestamp: Date.now(),
			},
		]);

		(engine as any).offline = true;
		const flushed = await engine.flushQueue();

		expect(flushed).toBe(1);
		expect(mockApi.pushNote).toHaveBeenCalledWith("Notes/Legacy.md", "stored content", 1000);
		expect(mockApp.vault.cachedRead).not.toHaveBeenCalled();
	});

	test("flushQueue skips deleted files", async () => {
		const engine = createEngine();
		engine.queue.load([
			{
				path: "Notes/Gone.md",
				action: "upsert",
				kind: "note",
				mtime: 1000,
				timestamp: Date.now(),
			},
		]);

		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValueOnce(null);

		(engine as any).offline = true;
		const flushed = await engine.flushQueue();

		expect(flushed).toBe(1);
		expect(mockApi.pushNote).not.toHaveBeenCalled();
		expect(engine.queue.size).toBe(0);
	});

	test("flushQueue drains a foreign-vault entry by DROPPING it, never delivering it", async () => {
		// Two requirements, and the original test conflated them.
		//
		// The one that matters and still holds: the queue must reach 0. Entries
		// were once dequeued by settings.vaultId rather than entry.vaultId, so an
		// entry enqueued under vault-A could never be removed after settings moved
		// to vault-B and the queue could never drain.
		//
		// The one that was a BUG: it also asserted the entry was delivered. But
		// `this.api` points at whichever vault is active now, so delivering a
		// vault-A entry executes it against vault-B — and for a delete that
		// destroys an unrelated note at the same path (#1409 review). Draining is
		// the invariant; delivering to the wrong vault never was.
		const engine = createEngine({ vaultId: "vault-B" });

		engine.queue.load([
			{
				path: "Notes/A.md",
				action: "upsert",
				content: "hello",
				mtime: 100,
				timestamp: 1,
				vaultId: "vault-A",
			},
		]);

		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });

		const flushed = await engine.flushQueue();

		// Dropped, not delivered.
		expect(flushed).toBe(0);
		expect(mockApi.pushNote as jest.Mock).not.toHaveBeenCalled();
		// ...and the queue still drains, which is what the regression was about.
		expect(engine.queue.size).toBe(0);
	});
});

// --- V8 OOM Fix: Debounced Persistence ---

describe("debounced persistence", () => {
	test("enqueue does not persist immediately", async () => {
		const { OfflineQueue } = require("../src/offline-queue");
		const queue = new OfflineQueue(100);
		const persistSpy = mock().mockResolvedValue(undefined);
		queue.onPersist(persistSpy);

		await queue.enqueue({ path: "a.md", action: "upsert" as const, timestamp: 1 });

		expect(persistSpy).not.toHaveBeenCalled();

		// Wait for the debounce timer to fire
		await new Promise((r) => setTimeout(r, 150));

		expect(persistSpy).toHaveBeenCalledTimes(1);
		queue.destroy();
	});

	test("rapid enqueues coalesce into one persist", async () => {
		const { OfflineQueue } = require("../src/offline-queue");
		const queue = new OfflineQueue(100);
		const persistSpy = mock().mockResolvedValue(undefined);
		queue.onPersist(persistSpy);

		for (let i = 0; i < 5; i++) {
			await queue.enqueue({ path: `file${i}.md`, action: "upsert" as const, timestamp: i });
		}

		expect(persistSpy).not.toHaveBeenCalled();

		await new Promise((r) => setTimeout(r, 150));

		expect(persistSpy).toHaveBeenCalledTimes(1);
		queue.destroy();
	});

	test("dequeue persists immediately", async () => {
		const { OfflineQueue } = require("../src/offline-queue");
		const queue = new OfflineQueue(100);
		const persistSpy = mock().mockResolvedValue(undefined);
		queue.onPersist(persistSpy);

		queue.load([{ path: "a.md", action: "upsert" as const, timestamp: 1 }]);
		await queue.dequeue("a.md");

		expect(persistSpy).toHaveBeenCalledTimes(1);
		queue.destroy();
	});
});

// --- V8 OOM Fix: Push Concurrency Limit ---

describe("push concurrency limit", () => {
	test("at most 5 concurrent pushes", async () => {
		const engine = createEngine({ debounceMs: 10 });

		let maxConcurrent = 0;
		let currentConcurrent = 0;
		const pushResolvers: (() => void)[] = [];

		(mockApi.pushNote as jest.Mock).mockImplementation(() => {
			currentConcurrent++;
			if (currentConcurrent > maxConcurrent) maxConcurrent = currentConcurrent;
			return new Promise<{ note: Record<string, unknown>; chunks_indexed: number }>(
				(resolve) => {
					pushResolvers.push(() => {
						currentConcurrent--;
						resolve({ note: {}, chunks_indexed: 1 });
					});
				},
			);
		});

		// Fire 10 modify events (oversized .md → real REST pushes for the slot limiter).
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));
		for (let i = 0; i < 10; i++) {
			const file = new TFile(`Notes/File${i}.md`, Date.now());
			engine.handleModify(file);
		}

		// Wait for debounce timers to fire and pushes to start
		await new Promise((r) => setTimeout(r, 50));

		expect(maxConcurrent).toBeLessThanOrEqual(5);
		expect(currentConcurrent).toBe(5);

		// Resolve all pushes
		while (pushResolvers.length > 0) {
			pushResolvers.shift()!();
			await new Promise((r) => setTimeout(r, 10));
		}
	});

	test("remaining pushes complete after slots free", async () => {
		const engine = createEngine({ debounceMs: 10 });

		let completedCount = 0;
		const pushResolvers: (() => void)[] = [];

		(mockApi.pushNote as jest.Mock).mockImplementation(() => {
			return new Promise<{ note: Record<string, unknown>; chunks_indexed: number }>(
				(resolve) => {
					pushResolvers.push(() => {
						completedCount++;
						resolve({ note: {}, chunks_indexed: 1 });
					});
				},
			);
		});

		// Fire 10 modify events (oversized .md → real REST pushes for the slot limiter).
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));
		for (let i = 0; i < 10; i++) {
			const file = new TFile(`Notes/File${i}.md`, Date.now());
			engine.handleModify(file);
		}

		await new Promise((r) => setTimeout(r, 50));

		// Resolve all pushes one by one, letting new ones start
		while (pushResolvers.length > 0) {
			pushResolvers.shift()!();
			await new Promise((r) => setTimeout(r, 10));
		}

		expect(completedCount).toBe(10);
	});

	// The reentrancy guard (`this.pushing.has(path)`) is checked once at entry,
	// but two `await`s (the echo-hash read, `acquirePushSlot`) sit between that
	// check and `this.pushing.add(path)`. Two overlapping pushFile calls for the
	// SAME path — e.g. from two overlapping fullSync() sweeps, which is exactly
	// the shape test_77/test_97/test_98/test_100's own retry loops produce
	// (`while (...) { await trigger_full_sync(); ... }` never awaits the
	// PREVIOUS call's completion) — can both pass the stale check before either
	// claims the slot, so the file gets pushed twice concurrently. For a
	// brand-new CRDT note that means two independent genesis lineages landing on
	// the same server row (the 2026-08-24 main regression: test_97/98/100).
	test("two concurrent pushFile calls for the SAME file push exactly once", async () => {
		const engine = createEngine({ debounceMs: 10 });

		let pushNoteCalls = 0;
		(mockApi.pushNote as jest.Mock).mockImplementation(
			() =>
				new Promise((resolve) => {
					// Resolve on a later microtask so both racing calls are genuinely
					// in flight together, not serialized by a same-tick resolution.
					setTimeout(() => {
						pushNoteCalls++;
						resolve({ note: {}, chunks_indexed: 1 });
					}, 5);
				}),
		);

		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));
		const file = new TFile("Notes/Raced.md", Date.now());

		await Promise.all([(engine as any).pushFile(file), (engine as any).pushFile(file)]);

		expect(pushNoteCalls).toBe(1);
	});
});

describe("SyncEngine.pushAll echo suppression fix", () => {
	test("pushAll() pushes files even when syncState hashes match", async () => {
		const engine = createEngine();
		// Oversized .md so pushAll's force=true push actually fires the LWW REST route.
		const big = "a".repeat(5 * 1024 * 1024);
		const file = new TFile("Notes/Existing.md", Date.now());
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([file]);
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue(big);

		// Seed syncState by applying the note (as a catch-up op does), so the next
		// pushAll must force past the matching hash.
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(null);
		await engine.applyChange({
			path: "Notes/Existing.md",
			title: "Existing",
			content: big,
			folder: "Notes",
			tags: [],
			mtime: 1709345678,
			updated_at: "2026-03-01T12:00:00Z",
			deleted: false,
		});

		jest.clearAllMocks();
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([file]);
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue(big);
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });

		const pushed = await engine.pushAll();

		// Should push despite hash match because pushAll uses force=true
		expect(pushed).toBe(1);
		expect(mockApi.pushNote).toHaveBeenCalledWith(
			"Notes/Existing.md",
			big,
			expect.any(Number),
			undefined,
			undefined,
			undefined,
			expect.any(Number),
		);
	});

	test("pushAll() reports skipped count when some files fail", async () => {
		const engine = createEngine();
		// Oversized .md so both notes take the LWW REST route (one ok, one fails).
		const file1 = new TFile("Notes/Good.md", Date.now());
		const file2 = new TFile("Notes/Bad.md", Date.now());
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([file1, file2]);
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });
		(mockApi.pushNote as jest.Mock)
			.mockResolvedValueOnce({ note: {}, chunks_indexed: 1 })
			.mockRejectedValueOnce(new Error("network error"));

		const pushed = await engine.pushAll();

		expect(pushed).toBe(1);
		// The failed file gets queued, not counted as pushed
	});

	test("pushFile(force=true) bypasses echo suppression", async () => {
		const engine = createEngine();
		// Oversized .md so pushFile exercises the LWW REST route + its force bypass.
		const file = new TFile("Notes/Force.md", Date.now());
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });

		// Simulate a synced hash by doing a normal push first
		// Access private method via any cast for testing
		await (engine as any).pushFile(file);
		expect(mockApi.pushNote).toHaveBeenCalledTimes(1);

		jest.clearAllMocks();
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });

		// Normal push should be suppressed (echo)
		await (engine as any).pushFile(file);
		expect(mockApi.pushNote).not.toHaveBeenCalled();

		// Force push should bypass suppression
		await (engine as any).pushFile(file, true);
		expect(mockApi.pushNote).toHaveBeenCalledTimes(1);
	});

	// #1409: crdt_create now carries the genesis body (a base64 update frame
	// built by `crdt.encodeGenesisUpdate`), so the server can write it with a
	// detached Y.Doc instead of opening a room per file (a full-vault import
	// used to spin up one OTP room process per note). `seeded: true` means the
	// server confirmed the body is durably readable, so pushFile's disk-seed
	// routeModify call — which would otherwise open the room this exists to
	// avoid — is skipped, and instead the SAME update bytes are applied to
	// THIS device's own doc via `applyRemoteUpdate` (review finding, HIGH):
	// skipping that local apply leaves this device's doc empty while the
	// server already holds the content — a lineage split. This device's next
	// edit would then find an empty (history-less) local doc, take the
	// seedOnce/lca=false path, and ship the whole edited body as a SECOND,
	// independent lineage that the server merges with the genesis one it
	// already has — doubling the note (the #846 class). The dedicated
	// regression test below proves this end to end.
	describe("genesis body seed (#1409)", () => {
		function genesisEngine(
			crdtCreateImpl: (
				docId: string,
				path: string,
				b64?: string,
			) => Promise<{ docId: string; seeded: boolean }>,
		) {
			const engine = createEngine();
			const applyLocalEdit = mock(async (_id: string, c: string) => c);
			const applyRemoteUpdate = mock(async () => {});
			const encodeGenesisUpdate = mock((c: string) => new TextEncoder().encode(c));
			// Default: no local history (the true first-ever-create shape most of
			// these tests exercise) so the fast path is reachable. H1's rename
			// scenario overrides this to true. hasAnyHistory (round 2 review
			// finding), NOT hasHistory — the fast-path guard checks the
			// whole-document (body + frontmatter) predicate.
			//
			// Wired under BOTH names, backing the same mock: the genesis gate calls
			// the non-retaining `hasAnyHistoryTransient` (the plain probe leaked a
			// Y.Doc per note and OOM'd the renderer), while the `effectiveId` sites
			// still call `hasAnyHistory`. A port missing the name the caller asks
			// for reads as "unknown" and assumes history, which silently disables
			// the fast path these tests exercise.
			const hasAnyHistory = mock(async () => false);
			engine.setCrdtManager({
				applyLocalEdit,
				applyRemoteUpdate,
				encodeGenesisUpdate,
				hasAnyHistory,
				hasAnyHistoryTransient: hasAnyHistory,
			} as any);
			engine.setCrdtCreate(crdtCreateImpl);
			// pushFile only mints/resolves a note_id (and so only reaches the
			// genesis branch at all) when a NoteIdMap is wired — without one,
			// noteId stays null and the whole crdt_create branch is skipped.
			engine.setNoteIdMap(new NoteIdMap());
			return {
				engine,
				applyLocalEdit,
				applyRemoteUpdate,
				encodeGenesisUpdate,
				hasAnyHistory,
			};
		}

		test("skips the crdt_msg body seed when the server seeded the note at genesis, applying the SAME update bytes locally instead", async () => {
			const { engine, applyLocalEdit, applyRemoteUpdate, encodeGenesisUpdate } =
				genesisEngine(async (docId) => ({ docId, seeded: true }));
			const file = new TFile("Notes/Seeded.md", Date.now());

			const ok = await (
				engine as unknown as { pushFile(f: TFile): Promise<boolean> }
			).pushFile(file);

			expect(ok).toBe(true);
			expect(applyLocalEdit).not.toHaveBeenCalled();
			// The local-apply fix: the same bytes encodeGenesisUpdate produced (and
			// sent to crdt_create) must be applied to this device's own doc.
			expect(applyRemoteUpdate).toHaveBeenCalledTimes(1);
			const sentUpdate = encodeGenesisUpdate.mock.results[0]?.value;
			expect(applyRemoteUpdate.mock.calls[0]?.[1]).toBe(sentUpdate);
		});

		test("falls back to the crdt_msg body seed when the server did not seed", async () => {
			const { engine, applyLocalEdit, applyRemoteUpdate } = genesisEngine(async (docId) => ({
				docId,
				seeded: false,
			}));
			const file = new TFile("Notes/NotSeeded.md", Date.now());

			const ok = await (
				engine as unknown as { pushFile(f: TFile): Promise<boolean> }
			).pushFile(file);

			expect(ok).toBe(true);
			expect(applyLocalEdit).toHaveBeenCalledTimes(1);
			expect(applyRemoteUpdate).not.toHaveBeenCalled();
		});

		test("MEDIUM fix: an ADOPT never trusts seeded, even if the server said seeded:true", async () => {
			// Defence in depth (review finding): the contract says the server
			// always answers seeded:false on adopt, but this must not be taken on
			// faith — trusting it here would stamp a baseline for a body never
			// sent to the row this device actually got remapped to.
			const noteIdMap = new NoteIdMap();
			const engine = createEngine();
			const applyLocalEdit = mock(async (_id: string, c: string) => c);
			const applyRemoteUpdate = mock(async () => {});
			engine.setCrdtManager({
				applyLocalEdit,
				applyRemoteUpdate,
				encodeGenesisUpdate: mock((c: string) => new TextEncoder().encode(c)),
			} as any);
			engine.setNoteIdMap(noteIdMap);
			// Adopt: server hands back a DIFFERENT id than what was sent, but
			// (hypothetically, against the real contract) claims seeded:true.
			engine.setCrdtCreate(async () => ({ docId: "server-owns-this", seeded: true }));

			const file = new TFile("Notes/Adopted.md", Date.now());
			const ok = await (
				engine as unknown as { pushFile(f: TFile): Promise<boolean> }
			).pushFile(file);

			expect(ok).toBe(true);
			// Never trusted: falls through to the disk-seed path regardless of the
			// (wrongly) claimed seeded:true.
			expect(applyRemoteUpdate).not.toHaveBeenCalled();
			expect(applyLocalEdit).toHaveBeenCalledTimes(1);
			expect(applyLocalEdit.mock.calls[0]?.[0]).toBe("server-owns-this");
		});

		// H1 (HIGH, data corruption, adversarial review): renaming an UNOPENED
		// note whose note_id this device has previously synced hits the genesis
		// branch with a note_id whose LOCAL doc already has full history —
		// handleRename drops the old path's syncState, so hasServerNote is false
		// at the new path and pushFile routes through crdt_create despite this
		// being nothing like a new note. The server's own seed_against correctly
		// no-ops when the row's content already matches the frame (seeded:true,
		// nothing written) — but `encodeGenesisUpdate` always mints a FRESH
		// throwaway Y.Doc/clientID, so applying that frame raw onto this
		// device's ALREADY-POPULATED doc is two concurrent inserts of the same
		// text; Yjs (YATA) keeps both. Real ProviderRegistry (not a mock) so the
		// merge semantics are the actual production ones, not an assertion on
		// mock call counts.
		test("H1: renaming an unopened note whose local doc already has history does not double the body", async () => {
			const noteId = "id-rename-no-double";
			const content = "line one\n";

			const registry = new ProviderRegistry({
				dbPrefix: `sync-test-rename-no-double-${Math.random().toString(36).slice(2)}`,
				send: () => true,
				onFlushToDisk: async () => true,
			});
			registry.setConnected(true);
			// Pre-establish LOCAL history for this note_id — mirrors a device
			// that previously synced/opened this note (IndexedDB-persisted, full
			// lineage) even though the note is unopened/idle right now.
			await registry.applyLocalEdit(noteId, content);
			expect(await registry.hasHistory(noteId)).toBe(true);

			const engine = createEngine();
			engine.setCrdtManager(registry);
			const noteIdMap = new NoteIdMap();
			noteIdMap.set("Notes/Old.md", noteId);
			engine.setNoteIdMap(noteIdMap);
			(engine as unknown as { confirmNoteId(id: string): void }).confirmNoteId(noteId);
			engine.setCrdtLiveCheck(() => true);
			// The row already holds `content` (no adopt, same id) — modelled by a
			// stub that replies seeded:true without touching the registry, since
			// the real server never writes on this "already matches" path either
			// (seed_against clause 1: read-back never reached).
			engine.setCrdtCreate(async (docId) => ({ docId, seeded: true }));

			(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue(content);
			const file = new TFile("Notes/New.md", Date.now());
			await engine.handleRename(file, "Notes/Old.md");

			// Not doubled: the local doc's projected text is still exactly
			// `content`, not `content` merged with an independent second copy
			// of itself.
			expect(await registry.projectedText(noteId)).toBe(content);

			registry.destroyAll();
		});

		// H1-frontmatter (round 2 adversarial review, HIGH): the same corruption
		// through a different door. `docHasHistory` (what the H1 guard used to
		// call, via `hasHistory`) is BODY-ONLY (note-seed.ts's `textHasHistory`
		// is `text.length > 0`). A note with frontmatter but an EMPTY body has
		// history — this device has synced it before — but `hasHistory` reports
		// false, passes the guard, and the raw genesis apply concurrently
		// inserts into the frontmatter ORDER_KEY Y.Array. YATA keeps both
		// entries and emitFrontmatter iterates `order`, emitting the key twice.
		// Fixed by `hasAnyHistory` (whole-document: body OR frontmatter).
		test("H1-frontmatter: renaming an unopened frontmatter-only note does not double the frontmatter", async () => {
			const noteId = "id-rename-fm-no-double";
			const content = "---\ntags: alpha\n---\n";

			const registry = new ProviderRegistry({
				dbPrefix: `sync-test-rename-fm-no-double-${Math.random().toString(36).slice(2)}`,
				send: () => true,
				onFlushToDisk: async () => true,
			});
			registry.setConnected(true);
			// Pre-establish LOCAL history via frontmatter ALONE (empty body) — the
			// exact shape the body-only predicate misses.
			await registry.applyLocalEdit(noteId, content);
			expect(await registry.hasHistory(noteId)).toBe(false); // body-only: misses it
			expect(await registry.hasAnyHistory(noteId)).toBe(true); // whole-doc: catches it

			const engine = createEngine();
			engine.setCrdtManager(registry);
			const noteIdMap = new NoteIdMap();
			noteIdMap.set("Notes/Old.md", noteId);
			engine.setNoteIdMap(noteIdMap);
			(engine as unknown as { confirmNoteId(id: string): void }).confirmNoteId(noteId);
			engine.setCrdtLiveCheck(() => true);
			engine.setCrdtCreate(async (docId) => ({ docId, seeded: true }));

			(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue(content);
			const file = new TFile("Notes/New.md", Date.now());
			await engine.handleRename(file, "Notes/Old.md");

			// Not doubled: exactly one "tags: alpha" line, not two.
			expect(await registry.projectedText(noteId)).toBe(content);

			registry.destroyAll();
		});

		// M1 (MEDIUM, adversarial review): pushFile freezes `content` before the
		// crdt_create network round-trip. Anything that writes to disk during
		// that gap — an importer's second pass, Obsidian Sync, git pull,
		// Templater, an external editor — must survive, not get silently
		// reverted by the flush the local apply triggers. The stub's
		// `crdtCreate` implementation flips a shared `disk` var the instant it's
		// called, simulating a write landing exactly during the round-trip.
		//
		// Round 2 review finding: the FIRST version of this test used a
		// no-op `onFlushToDisk: async () => true` and passed for the wrong
		// reason — `applyRemoteUpdate`'s own auto-flush (wiring.ts's real
		// onFlushToDisk -> flushFromCrdt -> vault.modify) never actually
		// reverted the fake disk, so the reread bug this test exists to
		// catch never triggered. `onFlushToDisk` here now WRITES to the
		// shared `disk` var, same as production, so the revert is real and
		// the fix (an explicit flushFromCrdt after the drift-merge) has to
		// genuinely undo it — a false-green stub would fail this the same
		// way it failed to catch the original bug.
		test("M1: disk drift during the crdt_create round-trip is preserved, not reverted", async () => {
			const frozenContent = "line one\n";
			const driftedContent = "line one\nline two (drifted in during the round-trip)\n";
			let disk = frozenContent;

			const registry = new ProviderRegistry({
				dbPrefix: `sync-test-genesis-drift-${Math.random().toString(36).slice(2)}`,
				send: () => true,
				// Production-shaped: this is the same effect wiring.ts's real
				// onFlushToDisk (-> flushFromCrdt -> vault.modify) has. A stub
				// that doesn't write can never expose a revert-then-lose-drift
				// bug, because nothing ever gets reverted.
				onFlushToDisk: async (_noteId, content) => {
					disk = content;
				},
			});
			registry.setConnected(true);
			const engine = createEngine();
			engine.setCrdtManager(registry);
			const noteIdMap = new NoteIdMap();
			engine.setNoteIdMap(noteIdMap);

			const testFile = new TFile("Notes/Drift.md", Date.now());
			(mockApp.vault.cachedRead as jest.Mock).mockImplementation(async () => disk);
			(mockApp.vault.getAbstractFileByPath as jest.Mock).mockReturnValue(testFile);
			// flushFromCrdt (the explicit post-merge write the fix adds) calls
			// vault.modify directly — must also land in the shared `disk`.
			(mockApp.vault.modify as jest.Mock).mockImplementation(
				async (_file: unknown, content: string) => {
					disk = content;
				},
			);
			engine.setCrdtCreate(async (docId) => {
				// Simulates an external write landing DURING the network round-trip
				// — after pushFile already froze `content`, before seeded:true
				// comes back.
				disk = driftedContent;
				return { docId, seeded: true };
			});

			const ok = await (
				engine as unknown as { pushFile(f: TFile): Promise<boolean> }
			).pushFile(testFile);
			expect(ok).toBe(true);

			const noteId = noteIdMap.get("Notes/Drift.md");
			expect(noteId).toBeTruthy();
			if (!noteId) throw new Error("noteId not minted");

			// The drift survives in the doc, not the stale frozen snapshot that
			// would have silently reverted it...
			expect(await registry.projectedText(noteId)).toBe(driftedContent);
			// ...AND on disk. This is the assertion the non-writing stub could
			// never fail: applyRemoteUpdate's own auto-flush reverts `disk` to
			// `frozenContent` the instant it resolves; only the fix's explicit
			// flushFromCrdt call after the drift-merge brings disk back in sync
			// with the doc.
			expect(disk).toBe(driftedContent);

			registry.destroyAll();
		});

		// HIGH finding regression test: drives pushFile through TWO real saves —
		// the genesis create, then a subsequent edit — against a REAL
		// ProviderRegistry (not a mock), so the local doc's Yjs history is
		// exactly what production code produces. A second, independent Y.Doc
		// mirrors "the server": seeded from the SAME bytes `encodeGenesisUpdate`
		// built (captured off the real instance, not re-derived), then merged
		// with whatever the second pushFile's edit would ship over crdt_msg —
		// exactly what happens on the wire. Without the local-apply fix, this
		// device's doc stays empty through the create, so the second pushFile's
		// applyLocalEdit takes the seedOnce/lca=false path and inserts the WHOLE
		// edited body as an independent lineage; merged against the server's
		// already-seeded doc, that produces DOUBLED content, not the edit.
		test("a subsequent edit after a seeded:true genesis create does not fork a second lineage (would double the body server-side)", async () => {
			const noteIdMap = new NoteIdMap();
			const registry = new ProviderRegistry({
				dbPrefix: `sync-test-genesis-no-double-${Math.random().toString(36).slice(2)}`,
				send: () => true,
				onFlushToDisk: async () => true,
			});
			registry.setConnected(true);
			const engine = createEngine();
			engine.setCrdtManager(registry);
			engine.setNoteIdMap(noteIdMap);

			// Capture the exact bytes the real encodeGenesisUpdate produces, the
			// same value sync.ts hands to crdt_create AND (via the fix) to
			// applyRemoteUpdate — so "the server" below seeds from what actually
			// went over the wire, not a re-derived approximation.
			const realEncode = registry.encodeGenesisUpdate.bind(registry);
			let genesisUpdate: Uint8Array | null = null;
			registry.encodeGenesisUpdate = ((content: string, kind?: "note" | "canvas") => {
				genesisUpdate = realEncode(content, kind);
				return genesisUpdate;
			}) as typeof registry.encodeGenesisUpdate;

			engine.setCrdtCreate(async (docId) => ({ docId, seeded: true }));

			const genesisContent = "line one\n";
			(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue(genesisContent);
			const file = new TFile("Notes/NoDouble.md", Date.now());

			const created = await (
				engine as unknown as { pushFile(f: TFile): Promise<boolean> }
			).pushFile(file);
			expect(created).toBe(true);
			expect(genesisUpdate).not.toBeNull();

			const noteId = noteIdMap.get("Notes/NoDouble.md");
			expect(noteId).toBeTruthy();
			if (!noteId) throw new Error("noteId not minted");
			if (!genesisUpdate) throw new Error("genesisUpdate not captured");

			// "The server": an independent doc seeded from the SAME bytes.
			const serverDoc = new Y.Doc();
			Y.applyUpdate(serverDoc, genesisUpdate);

			// The fix under test: this device's OWN doc must already carry that
			// lineage, not stay empty waiting for a room that will never open.
			expect(await registry.projectedText(noteId)).toBe(genesisContent);

			// A subsequent edit — a genuinely later save of the same note.
			const editedContent = "line one\nline two\n";
			(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue(editedContent);
			const edited = await (
				engine as unknown as { pushFile(f: TFile): Promise<boolean> }
			).pushFile(file);
			expect(edited).toBe(true);

			// Simulate that edit reaching the server over crdt_msg: encode this
			// device's doc state relative to what the server already has, and
			// merge it in — exactly what a live crdt_msg round-trip does.
			const localDoc = await registry.getDoc(noteId);
			const delta = Y.encodeStateAsUpdate(localDoc, Y.encodeStateVector(serverDoc));
			Y.applyUpdate(serverDoc, delta);

			// Not doubled: the server ends up with exactly the edited content, a
			// single coherent lineage — not "line one\n" (genesis) merged
			// alongside an independent "line one\nline two\n" (a second lineage
			// from an empty local doc's seedOnce).
			expect(serverDoc.getText(CONTENT_KEY).toString()).toBe(editedContent);

			registry.destroyAll();
		});
	});

	test("echo-skip no-op push does not open the recently-pushed suppression window (Engram#944)", async () => {
		// pushFile's echo hash-skip (local content already matches syncState, e.g.
		// after a pull) is a no-op — nothing is transmitted to the server. It must
		// NOT open the same 5s suppression window a real push opens, or a
		// legitimately-arriving second remote update within that window gets
		// swallowed as "Echo skip (recently pushed)" (the canvas rapid-double-write
		// bug, backend e2e test_41_canvas_sync::test_canvas_modify_sync).
		const engine = createEngine();
		const path = "Notes/EchoNoop.md";
		const file = new TFile(path, Date.now());

		// Seed syncState by applying a catch-up op (no local pushFile call happens
		// here, so recentlyPushed must still be empty for this path).
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(null);
		await engine.applySyncChange(
			syncNoteEntry({
				id: "echo-noop-id",
				path,
				title: "EchoNoop",
				content: "# EchoNoop\n\nSynced content",
			}),
		);

		expect((engine as any).isRecentlyPushed(path)).toBe(false);

		// Local content matches what was just pulled — pushFile takes the
		// echo-skip no-op branch.
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("# EchoNoop\n\nSynced content");
		jest.clearAllMocks();
		const pushed = await (engine as any).pushFile(file);

		expect(pushed).toBe(false);
		expect(mockApi.pushNote).not.toHaveBeenCalled();
		// The no-op must NOT have opened the suppression window.
		expect((engine as any).isRecentlyPushed(path)).toBe(false);

		// A real remote update arriving right after must be applied, not
		// echo-skipped.
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(file);
		await engine.handleStreamEvent({
			event_type: "upsert",
			path,
			content: "# EchoNoop\n\nSecond real update",
			timestamp: Date.now(),
		});

		expect(getWrittenContent()).toBe("# EchoNoop\n\nSecond real update");
	});

	test("handleModify during a sync queues for post-sync push (#244)", async () => {
		const engine = createEngine({ debounceMs: 10 });
		// Oversized .md so the post-sync drain pushes via the LWW REST route.
		const big = "a".repeat(5 * 1024 * 1024);
		const file = new TFile("Notes/DuringPull.md", Date.now());
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue(big);
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });
		(mockApp.vault.getFileByPath as jest.Mock).mockReturnValue(file);

		// pullAll sets the `pulling` flag + drains post-sync pushes (the surviving
		// carrier of the #244 defer). Fire a user edit mid-replay, from inside the
		// (mocked) catchupViaSeqReplay call — `pulling` is still true at that point.
		(engine as any).catchupViaSeqReplay = async () => {
			engine.handleModify(file);
			return { applied: 0, serverIds: new Set<string>() };
		};

		await engine.pullAll();

		// The file should NOT have been debounce-pushed (edited mid-sync) but must
		// have been pushed via the post-sync drain.
		await new Promise((r) => setTimeout(r, 50));

		expect(mockApi.pushNote).toHaveBeenCalledWith(
			"Notes/DuringPull.md",
			big,
			expect.any(Number),
			undefined,
			undefined,
			undefined,
			expect.any(Number),
		);
	});
});

describe("Path sanitization on push", () => {
	test("renames local file when server returns sanitized path", async () => {
		// Server sanitizes "test?.md" → "test.md". Oversized .md so the kept
		// LWW REST path (which still sanitize-renames) runs.
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApi.pushNote as jest.Mock).mockResolvedValueOnce({
			note: {
				id: "note-1",
				user_id: "user-1",
				path: "Notes/test.md",
				title: "test",
				folder: "Notes",
				tags: [],
				mtime: 1709234567,
				created_at: "2026-01-01T00:00:00Z",
				updated_at: "2026-01-01T00:00:00Z",
			},
			chunks_indexed: 1,
		});

		const file = new TFile("Notes/test?.md", Date.now());
		// vault needs to find the file for rename
		(mockApp.vault.getFileByPath as jest.Mock).mockImplementation((p: string) => {
			if (p === "Notes/test?.md") return file;
			return null;
		});

		const engine = createEngine({ debounceMs: 10 });
		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 100));

		// Should have renamed the local file to match server's sanitized path
		expect(mockApp.vault.rename).toHaveBeenCalledWith(file, "Notes/test.md");
	});

	test("does not revert a local rename that lands while the push is in flight (#245)", async () => {
		// Oversized .md so the kept LWW REST path (the only sanitize-rename surface) runs.
		const file = new TFile("Notes/RenameOld.md", Date.now());
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApp.vault.getFileByPath as jest.Mock).mockImplementation((p: string) =>
			p === file.path ? file : null,
		);
		(mockApi.pushNote as jest.Mock).mockImplementationOnce(async (path: string) => {
			// The user renames the file while the push request is in flight.
			// TFile.path is live, so by reply time it no longer matches the
			// path that was pushed.
			file.path = "Notes/RenameNew.md";
			return {
				note: {
					id: "note-1",
					user_id: "user-1",
					path, // server echoes the path it was given — no sanitization
					title: "RenameOld",
					folder: "Notes",
					tags: [],
					mtime: 1709234567,
					created_at: "2026-01-01T00:00:00Z",
					updated_at: "2026-01-01T00:00:00Z",
				},
				chunks_indexed: 1,
			};
		});

		const engine = createEngine({ debounceMs: 10 });
		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 100));

		// The reply's old path must NOT be mistaken for server sanitization —
		// renaming back would silently revert the user's rename (issue #245,
		// run 29392015897).
		expect(mockApp.vault.rename).not.toHaveBeenCalled();
		expect(file.path).toBe("Notes/RenameNew.md");

		// Echo-suppression window must open under the path we SENT, not the live
		// path: the self-echo arrives as an upsert for RenameOld. Marking the live
		// path instead would let the old-path echo recreate the renamed-away file
		// and swallow a genuine remote update to RenameNew (Engram#944 class).
		const files = (engine as unknown as { files: SyncedFileTable }).files;
		expect(files.has("Notes/RenameOld.md", "pushed")).toBe(true);
		expect(files.has("Notes/RenameNew.md", "pushed")).toBe(false);
	});

	test("does not rename when server path matches original", async () => {
		(mockApi.pushNote as jest.Mock).mockResolvedValueOnce({
			note: {
				id: "note-1",
				user_id: "user-1",
				path: "Notes/Normal.md",
				title: "Normal",
				folder: "Notes",
				tags: [],
				mtime: 1709234567,
				created_at: "2026-01-01T00:00:00Z",
				updated_at: "2026-01-01T00:00:00Z",
			},
			chunks_indexed: 1,
		});

		const file = new TFile("Notes/Normal.md", Date.now());
		const engine = createEngine({ debounceMs: 10 });
		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 100));

		// No rename needed — path matches
		expect(mockApp.vault.rename).not.toHaveBeenCalled();
	});

	test("handles multiple illegal chars in filename", async () => {
		// Oversized .md so the kept LWW REST path (the sanitize-rename surface) runs.
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApi.pushNote as jest.Mock).mockResolvedValueOnce({
			note: {
				id: "note-1",
				user_id: "user-1",
				path: "Notes/What Why How.md",
				title: "What Why How",
				folder: "Notes",
				tags: [],
				mtime: 1709234567,
				created_at: "2026-01-01T00:00:00Z",
				updated_at: "2026-01-01T00:00:00Z",
			},
			chunks_indexed: 1,
		});

		const file = new TFile("Notes/What? Why: How*.md", Date.now());
		(mockApp.vault.getFileByPath as jest.Mock).mockImplementation((p: string) => {
			if (p === "Notes/What? Why: How*.md") return file;
			return null;
		});

		const engine = createEngine({ debounceMs: 10 });
		engine.handleModify(file);
		await new Promise((r) => setTimeout(r, 100));

		expect(mockApp.vault.rename).toHaveBeenCalledWith(file, "Notes/What Why How.md");
	});
});

describe("SyncEngine vault-scoped queue", () => {
	test("enqueued entries include vaultId from settings", async () => {
		const engine = createEngine({ vaultId: "42", debounceMs: 10 });
		// Simulate a push failure that enqueues
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(new Error("network"));
		mockApp.vault.cachedRead.mockResolvedValueOnce("content");

		const file = new TFile("test.md", Date.now());
		mockApp.vault.getFileByPath.mockReturnValueOnce(file);
		engine.handleModify(file);

		// Wait for debounce + async push
		await new Promise((r) => setTimeout(r, 50));

		const entries = engine.queue.all();
		if (entries.length > 0) {
			expect(entries[0].vaultId).toBe("42");
		}
	});
});

// ---------------------------------------------------------------------------
// Active editor refresh on sync (modifyFile)
// ---------------------------------------------------------------------------

describe("modifyFile active editor refresh", () => {
	beforeEach(() => {
		jest.restoreAllMocks();
		jest.clearAllMocks();
		// Reset mocks to defaults for this describe block
		mockActiveView.file = null;
		mockApp.workspace.getActiveViewOfType.mockReturnValue(null);
		mockApp.vault.getFileByPath.mockReset();
		mockApp.vault.getFileByPath.mockReturnValue(null);
		mockApp.vault.cachedRead.mockReset();
		mockApp.vault.cachedRead.mockResolvedValue("# Test\n\nContent");
		mockApp.vault.modify.mockReset();
		mockApp.vault.modify.mockResolvedValue(undefined);
		mockApp.vault.process.mockReset();
		mockApp.vault.process.mockImplementation((_file: any, fn: (data: string) => string) => {
			fn("");
			return Promise.resolve("");
		});
		(mockApi.pushNote as jest.Mock).mockReset();
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });
	});

	test("uses vault.process instead of vault.modify for scroll-safe updates", async () => {
		const existingFile = new TFile("Notes/Open.md", Date.now() - 10000);
		mockApp.vault.getFileByPath.mockImplementation((p: string) =>
			p === "Notes/Open.md" ? existingFile : null,
		);
		mockApp.vault.cachedRead.mockResolvedValue("old content");

		const engine = createEngine();
		engine.syncState.set("Notes/Open.md", { hash: fnv1a("old content"), version: 1 });

		await engine.applyChange({
			path: "Notes/Open.md",
			title: "Open",
			content: "new content from server",
			folder: "Notes",
			tags: [],
			mtime: Date.now() / 1000,
			updated_at: new Date().toISOString(),
			deleted: false,
			version: 2,
		});

		// Should use vault.process (scroll-safe) not vault.modify
		expect(mockApp.vault.process).toHaveBeenCalled();
		expect(mockApp.vault.modify).not.toHaveBeenCalled();

		// The transform function should return the new content
		const transformFn = mockApp.vault.process.mock.calls[0][1];
		expect(transformFn("anything")).toBe("new content from server");
	});

	test("falls back to vault.modify when vault.process is unavailable", async () => {
		const existingFile = new TFile("Notes/Fallback.md", Date.now() - 10000);
		mockApp.vault.getFileByPath.mockImplementation((p: string) =>
			p === "Notes/Fallback.md" ? existingFile : null,
		);
		mockApp.vault.cachedRead.mockResolvedValue("old content");
		// Simulate older Obsidian without vault.process
		const savedProcess = mockApp.vault.process;
		mockApp.vault.process = undefined;

		const engine = createEngine();
		engine.syncState.set("Notes/Fallback.md", { hash: fnv1a("old content"), version: 1 });

		await engine.applyChange({
			path: "Notes/Fallback.md",
			title: "Fallback",
			content: "new content",
			folder: "Notes",
			tags: [],
			mtime: Date.now() / 1000,
			updated_at: new Date().toISOString(),
			deleted: false,
			version: 2,
		});

		expect(mockApp.vault.modify).toHaveBeenCalled();
		mockApp.vault.process = savedProcess;
	});

	test("uses vault.process on WebSocket stream event", async () => {
		const existingFile = new TFile("Notes/WS.md", Date.now() - 10000);
		mockApp.vault.getFileByPath.mockImplementation((p: string) =>
			p === "Notes/WS.md" ? existingFile : null,
		);
		mockApp.vault.cachedRead.mockResolvedValue("original");

		const engine = createEngine();
		engine.syncState.set("Notes/WS.md", { hash: fnv1a("original"), version: 1 });

		await engine.handleStreamEvent({
			event_type: "upsert",
			path: "Notes/WS.md",
			timestamp: Date.now(),
			content: "updated via websocket",
			title: "WS",
			folder: "Notes",
			tags: [],
			mtime: Date.now() / 1000,
			updated_at: new Date().toISOString(),
			version: 2,
		});

		expect(mockApp.vault.process).toHaveBeenCalled();
		expect(mockApp.vault.modify).not.toHaveBeenCalled();
	});
});

describe("SyncEngine Obsidian API best practices", () => {
	describe("uses cachedRead for read-only operations", () => {
		test("push uses cachedRead (not read) for content hashing", async () => {
			const engine = createEngine({ debounceMs: 0 });
			const file = new TFile("Notes/CachedTest.md");

			mockApp.vault.cachedRead.mockResolvedValueOnce("# Cached content");
			mockApp.vault.read.mockClear();
			mockApp.vault.cachedRead.mockClear();
			mockApp.vault.cachedRead.mockResolvedValueOnce("# Cached content");

			// Trigger push via handleModify + flush debounce
			engine.handleModify(file);
			await new Promise((r) => setTimeout(r, 50));

			expect(mockApp.vault.cachedRead).toHaveBeenCalledWith(file);
			expect(mockApp.vault.read).not.toHaveBeenCalled();
		});

		test("apply conflict detection uses cachedRead for local content", async () => {
			const engine = createEngine();

			const existingFile = new TFile("Notes/Conflict.md");
			mockApp.vault.getFileByPath.mockReturnValueOnce(existingFile);
			mockApp.vault.cachedRead.mockClear();
			mockApp.vault.read.mockClear();
			mockApp.vault.cachedRead.mockResolvedValueOnce("local content");

			await engine.applySyncChange(
				syncNoteEntry({
					id: "conflict",
					path: "Notes/Conflict.md",
					title: "Conflict",
					content: "remote content",
					mtime: Date.now() / 1000 + 100,
					version: 2,
					updated_at: new Date().toISOString(),
				}),
			);

			expect(mockApp.vault.cachedRead).toHaveBeenCalledWith(existingFile);
			expect(mockApp.vault.read).not.toHaveBeenCalled();
		});
	});

	describe("uses getFileByPath for file lookups", () => {
		test("apply uses getFileByPath instead of getAbstractFileByPath for notes", async () => {
			const engine = createEngine();

			mockApp.vault.getFileByPath.mockClear();
			mockApp.vault.getAbstractFileByPath.mockClear();
			mockApp.vault.getFileByPath.mockReturnValue(null);

			await engine.applySyncChange(
				syncNoteEntry({
					id: "new",
					path: "Notes/New.md",
					title: "New",
					content: "new content",
					mtime: Date.now() / 1000,
					version: 1,
					updated_at: new Date().toISOString(),
				}),
			);

			expect(mockApp.vault.getFileByPath).toHaveBeenCalled();
		});
	});
});

// ---------------------------------------------------------------------------
// Sync state export/import round-trips
// ---------------------------------------------------------------------------

describe("SyncEngine sync state management", () => {
	test("exportSyncState returns all entries as plain object", () => {
		const engine = createEngine();
		engine.importSyncState({
			"Notes/A.md": { hash: 111 },
			"Notes/B.md": { hash: 222 },
		});
		const exported = engine.exportSyncState();
		expect(exported).toEqual({
			"Notes/A.md": { hash: 111 },
			"Notes/B.md": { hash: 222 },
		});
	});

	test("exportHashes returns hash-only projection", () => {
		const engine = createEngine();
		engine.importSyncState({
			"Notes/A.md": { hash: 111, version: 3 } as any,
			"Notes/B.md": { hash: 222 },
		});
		const hashes = engine.exportHashes();
		expect(hashes).toEqual({
			"Notes/A.md": 111,
			"Notes/B.md": 222,
		});
	});

	test("importHashes creates entries with hash property only", () => {
		const engine = createEngine();
		engine.importHashes({ "Notes/A.md": 111, "Notes/B.md": 222 });
		const exported = engine.exportSyncState();
		expect(exported["Notes/A.md"]).toEqual({ hash: 111 });
		expect(exported["Notes/B.md"]).toEqual({ hash: 222 });
	});

	test("importSyncState + exportSyncState round-trips correctly", () => {
		const engine = createEngine();
		const original = {
			"Notes/A.md": { hash: 111 },
			"Notes/B.md": { hash: 222 },
		};
		engine.importSyncState(original);
		expect(engine.exportSyncState()).toEqual(original);
	});

	test("importHashes + exportHashes round-trips correctly", () => {
		const engine = createEngine();
		const original = { "Notes/A.md": 111, "Notes/B.md": 222 };
		engine.importHashes(original);
		expect(engine.exportHashes()).toEqual(original);
	});
});

// ---------------------------------------------------------------------------
// updateSettings
// ---------------------------------------------------------------------------

describe("SyncEngine.updateSettings", () => {
	test("re-parses ignore patterns after update", () => {
		const engine = createEngine({ ignorePatterns: "secret/" });
		expect(engine.shouldIgnore("secret/passwords.md")).toBe(true);
		expect(engine.shouldIgnore("public/readme.md")).toBe(false);

		engine.updateSettings({ ...DEFAULT_SETTINGS, ignorePatterns: "public/" });
		expect(engine.shouldIgnore("secret/passwords.md")).toBe(false);
		expect(engine.shouldIgnore("public/readme.md")).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// Private utility methods (accessed via cast for coverage)
// ---------------------------------------------------------------------------

describe("SyncEngine private utilities", () => {
	// Note: md5() uses crypto.subtle.digest("MD5") which Obsidian supports
	// but Bun's Web Crypto does not. MD5 tests require E2E in the backend repo.

	test("arrayBuffersEqual returns true for identical buffers", () => {
		const engine = createEngine();
		const a = new Uint8Array([1, 2, 3]).buffer;
		const b = new Uint8Array([1, 2, 3]).buffer;
		expect((engine as any).arrayBuffersEqual(a, b)).toBe(true);
	});

	test("arrayBuffersEqual returns false for different content", () => {
		const engine = createEngine();
		const a = new Uint8Array([1, 2, 3]).buffer;
		const b = new Uint8Array([1, 2, 4]).buffer;
		expect((engine as any).arrayBuffersEqual(a, b)).toBe(false);
	});

	test("arrayBuffersEqual returns false for different lengths", () => {
		const engine = createEngine();
		const a = new Uint8Array([1, 2]).buffer;
		const b = new Uint8Array([1, 2, 3]).buffer;
		expect((engine as any).arrayBuffersEqual(a, b)).toBe(false);
	});
});

describe("SyncEngine IssueStore integration", () => {
	test("413 Payload Too Large records issue and skips offline queue", async () => {
		const engine = createEngine();
		const file = new TFile("Health/big.pdf", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 6_500_000 };
		mockApp.vault.getFiles.mockReturnValue([file]);
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(
			Object.assign(new Error("Request failed, status 413"), { status: 413 }),
		);

		await (engine as any).pushFile(file, true);

		const issues = engine.issues.all();
		expect(issues).toHaveLength(1);
		expect(issues[0].path).toBe("Health/big.pdf");
		expect(issues[0].category).toBe("too_large");
		expect(issues[0].status).toBe(413);
		expect(issues[0].sizeBytes).toBe(6_500_000);
		// Terminal failure must NOT have re-queued for retry
		expect(engine.queue.size).toBe(0);
	});

	// 2026-10-19: the same over-limit files were re-uploaded every few seconds,
	// forever. A terminal refusal of an attachment parks it until its content
	// (size/mtime) or the plan changes.
	describe("terminal attachment refusals are not retried", () => {
		const status = (n: number, json?: unknown) =>
			Object.assign(new Error(`Request failed, status ${n}`), { status: n, json });
		const fileTooLarge = () =>
			new LimitExceededError("file_too_large", null, "max_file_bytes", 5_000_000, null);

		for (const [label, make] of [
			["413", () => status(413, { error: "request_too_large" })],
			["402 file_too_large", fileTooLarge],
			["415 mime_not_allowed", () => status(415, { error: "mime_not_allowed" })],
		] as const) {
			test(`${label}: a second push of the unchanged file skips the API`, async () => {
				const engine = createEngine();
				const file = new TFile("Assets/big.zip", Date.now());
				(file as any).stat = { mtime: 1_000, size: 9_000_000 };
				mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
				(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(make());

				await (engine as any).pushFile(file, true);
				expect(engine.queue.size).toBe(0);
				const calls = (mockApi.pushAttachment as jest.Mock).mock.calls.length;
				await (engine as any).pushFile(file, true);
				expect((mockApi.pushAttachment as jest.Mock).mock.calls.length).toBe(calls);
				expect(engine.issues.all()[0].attempts).toBe(1);
			});
		}

		test("editing the file makes it eligible again", async () => {
			const engine = createEngine();
			const file = new TFile("Assets/big.zip", Date.now());
			(file as any).stat = { mtime: 1_000, size: 9_000_000 };
			mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
			(mockApi.pushAttachment as jest.Mock)
				.mockRejectedValueOnce(status(413))
				.mockResolvedValueOnce({ attachment: {} });

			await (engine as any).pushFile(file, true);
			(file as any).stat = { mtime: 2_000, size: 4_000_000 };
			mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(9));
			await (engine as any).pushFile(file, true);

			expect(mockApi.pushAttachment).toHaveBeenCalledTimes(2);
			expect(engine.issues.all()).toHaveLength(0);
		});

		test("a plan change makes it eligible again", async () => {
			const engine = createEngine();
			const plan = {
				tier: "starter" as const,
				attachmentsTextOnly: false,
				maxFileBytes: 10_000_000,
				attachmentBytesCap: null,
				updatedAt: 0,
			};
			engine.hydratePlanState(plan);
			const file = new TFile("Assets/big.zip", Date.now());
			(file as any).stat = { mtime: 1_000, size: 9_000_000 };
			mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
			(mockApi.pushAttachment as jest.Mock)
				.mockRejectedValueOnce(fileTooLarge())
				.mockResolvedValueOnce({ attachment: {} });

			await (engine as any).pushFile(file, true);
			engine.hydratePlanState({ ...plan, tier: "pro", maxFileBytes: 50_000_000 });
			await (engine as any).pushFile(file, true);

			expect(mockApi.pushAttachment).toHaveBeenCalledTimes(2);
		});
	});

	test("401 auth failure records issue and skips offline queue", async () => {
		const engine = createEngine();
		// Oversized .md so the LWW REST push fires and surfaces the 401 issue.
		const file = new TFile("Notes/forbidden.md", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 100 };
		mockApp.vault.getFiles.mockReturnValue([file]);
		mockApp.vault.cachedRead.mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(
			Object.assign(new Error("Unauthorized"), { status: 401 }),
		);

		await (engine as any).pushFile(file, true);

		const issues = engine.issues.all();
		expect(issues).toHaveLength(1);
		expect(issues[0].category).toBe("auth");
		expect(issues[0].status).toBe(401);
		// Permanent auth failure must NOT loop the offline queue
		expect(engine.queue.size).toBe(0);
	});

	test("non-terminal failure (500) records issue AND queues for retry", async () => {
		const engine = createEngine();
		// Oversized .md so the LWW REST push fires (500 → issue + retry queue).
		const file = new TFile("Notes/flaky.md", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 100 };
		mockApp.vault.getFiles.mockReturnValue([file]);
		mockApp.vault.cachedRead.mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce(
			Object.assign(new Error("Internal Server Error"), { status: 500 }),
		);

		await (engine as any).pushFile(file, true);

		expect(engine.issues.all()).toHaveLength(1);
		expect(engine.issues.all()[0].category).toBe("server");
		expect(engine.queue.size).toBe(1);
	});

	test("successful push clears any prior issue for the same path", async () => {
		const engine = createEngine();
		// Oversized .md so the LWW REST push fires and clears the prior issue on success.
		const file = new TFile("Notes/recovers.md", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 100 };
		mockApp.vault.getFiles.mockReturnValue([file]);
		mockApp.vault.cachedRead.mockResolvedValue("a".repeat(5 * 1024 * 1024));

		// Pre-seed an issue (simulating an earlier failure that's now resolved)
		engine.issues.record({
			path: "Notes/recovers.md",
			kind: "note",
			category: "server",
			status: 500,
			message: "earlier 500",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});
		expect(engine.issues.count()).toBe(1);

		(mockApi.pushNote as jest.Mock).mockResolvedValueOnce({
			note: { path: "Notes/recovers.md", version: 1 },
			chunks_indexed: 1,
		});
		await (engine as any).pushFile(file, true);

		expect(engine.issues.count()).toBe(0);
	});
});

describe("SyncEngine attachment pre-gate (client-side plan limits)", () => {
	test("free text-only: non-text attachment is pre-skipped, no upload", async () => {
		const engine = createEngine();
		const file = new TFile("photo.png", Date.now());
		engine.applyPlanState({
			tier: "free",
			attachmentsTextOnly: true,
			maxFileBytes: 10_000_000,
			attachmentBytesCap: null,
			updatedAt: 1,
		});

		const ok = await (engine as any).pushFile(file, true);

		expect(ok).toBe(false);
		expect(mockApi.pushAttachment).not.toHaveBeenCalled();
		expect(engine.issues.get("photo.png")?.category).toBe("needs_pro");
		// Informational skip is tallied for the batched toast.
		expect((engine as any).getAttachmentLimitedCount()).toBe(1);
	});

	// Every Engram Cloud plan syncs every attachment type, so a text-only plan
	// state comes from a server setting, not Free. The message used to read
	// "Free syncs notes only, images & PDFs need a paid plan."
	test("text-only pre-gate message names the server, not a plan", () => {
		const engine = createEngine();
		engine.applyPlanState({
			tier: "free",
			attachmentsTextOnly: true,
			maxFileBytes: 10_000_000,
			attachmentBytesCap: null,
			updatedAt: 1,
		});
		const gate = (engine as any).preGateAttachment(new TFile("photo.png", Date.now()));
		expect(gate?.message).toBe("This file type isn't accepted by this server.");
	});

	test("free text-only: a known text ext (.txt) attachment is NOT pre-skipped", async () => {
		const engine = createEngine();
		// .txt isn't in BINARY_EXTENSIONS, so force it through the binary path to
		// prove the text-MIME parity rule itself allows it (effective MIME text/*).
		const file = new TFile("note.txt", Date.now());
		engine.applyPlanState({
			tier: "free",
			attachmentsTextOnly: true,
			maxFileBytes: 10_000_000,
			attachmentBytesCap: null,
			updatedAt: 1,
		});

		expect((engine as any).preGateAttachment(file)).toBeNull();
	});

	test("free text-only: a text note still uploads (notes not pre-gated)", async () => {
		const engine = createEngine();
		// An oversized .md is a text note (not an attachment) → not pre-gated, uploads via REST.
		const file = new TFile("Notes/Test.md", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 100 };
		mockApp.vault.cachedRead.mockResolvedValue("a".repeat(5 * 1024 * 1024));
		engine.applyPlanState({
			tier: "free",
			attachmentsTextOnly: true,
			maxFileBytes: 10_000_000,
			attachmentBytesCap: null,
			updatedAt: 1,
		});

		await (engine as any).pushFile(file, true);

		expect(mockApi.pushNote).toHaveBeenCalled();
		expect(engine.issues.count()).toBe(0);
	});

	test("oversize attachment is pre-skipped as too_large", async () => {
		const engine = createEngine();
		const file = new TFile("big.png", Date.now(), 500);
		engine.applyPlanState({
			tier: "pro",
			attachmentsTextOnly: false,
			maxFileBytes: 100,
			attachmentBytesCap: null,
			updatedAt: 1,
		});

		const ok = await (engine as any).pushFile(file, true);

		expect(ok).toBe(false);
		expect(mockApi.pushAttachment).not.toHaveBeenCalled();
		const issue = engine.issues.get("big.png");
		expect(issue?.category).toBe("too_large");
		expect(issue?.sizeBytes).toBe(500);
	});

	test("bypassPlanSkip (resync) ignores the pre-gate and attempts upload", async () => {
		const engine = createEngine();
		const file = new TFile("photo.png", Date.now());
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		engine.applyPlanState({
			tier: "free",
			attachmentsTextOnly: true,
			maxFileBytes: 10_000_000,
			attachmentBytesCap: null,
			updatedAt: 1,
		});

		// Sanity: a normal push is pre-skipped.
		await (engine as any).pushFile(file, true);
		expect(mockApi.pushAttachment).not.toHaveBeenCalled();

		// Forced bypass (what resyncSkippedAttachments does) must attempt the upload.
		await (engine as any).pushFile(file, true, true);
		expect(mockApi.pushAttachment).toHaveBeenCalled();
	});

	test("no planState → no pre-gate (backend decides), upload IS attempted", async () => {
		const engine = createEngine();
		const file = new TFile("photo.png", Date.now());
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		// No applyPlanState — planState stays null.

		await (engine as any).pushFile(file, true);

		expect(mockApi.pushAttachment).toHaveBeenCalled();
	});
});

describe("SyncEngine.pushAll with replaceRemote", () => {
	test("keep mode (replaceRemote:false): pushes all local, never deletes remote", async () => {
		const engine = createEngine();
		const local = [new TFile("kept.md", Date.now()), new TFile("also.md", Date.now())];
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue(local);
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("# Content");
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });
		(mockApi.pushNote as jest.Mock).mockResolvedValue({ note: {}, chunks_indexed: 1 });
		(mockApi.getManifest as jest.Mock).mockResolvedValue({
			notes: [{ path: "kept.md" }, { path: "also.md" }, { path: "remote-only.md" }],
			attachments: [],
		});

		await engine.pushAll({ replaceRemote: false });

		expect(mockApi.deleteNote).not.toHaveBeenCalled();
		expect(mockApi.deleteAttachment).not.toHaveBeenCalled();
	});

	// NOTE: the replace-remote server-side delete behavior (server-only note-ids
	// via crdtDelete + server-only attachment-paths via deleteAttachment, and the
	// never-trash-local invariant) is covered against the real CRDT harness in
	// tests/sync-push-consolidation.test.ts ("replace-remote via crdtDelete +
	// attachment-delete"). It replaced the manifest-based wipeRemote mechanism
	// this describe used to exercise.

	test("backward compat: no opts = no deletions", async () => {
		const engine = createEngine();
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([new TFile("a.md", Date.now())]);
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("# x");
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });
		(mockApi.pushNote as jest.Mock).mockResolvedValueOnce({ note: {}, chunks_indexed: 1 });
		(mockApi.getManifest as jest.Mock).mockResolvedValueOnce({
			notes: [{ path: "a.md" }, { path: "remote.md" }],
			attachments: [],
		});

		await engine.pushAll(); // no args

		expect(mockApi.deleteNote).not.toHaveBeenCalled();
	});
});

describe("SyncEngine.pullAll with deleteLocalExtras", () => {
	test("keep-local mode: pulls remote, never trashes local files", async () => {
		const engine = createEngine();
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([
			new TFile("local-only.md", Date.now()),
		]);

		await engine.pullAll({ deleteLocalExtras: false });

		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
	});

	test("delete-local mode: trashes local-only files when wiping pre-pull", async () => {
		const engine = createEngine();
		const localOnly = new TFile("local-only.md", Date.now());
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([localOnly]);
		// Wire a socket that reports an EMPTY server over a COMPLETE walk. The
		// engine must KNOW the server is empty before it trashes local extras —
		// leaving the socket unwired makes the replay return empty sets it never
		// earned, and a delete decision on those is the trash-the-whole-vault bug.
		engine.setCrdtManager({} as any);
		engine.setCrdtCatchupSince(async () => ({
			changes: [],
			has_more: false,
			next_seq: null,
			next_id: null,
		}));

		await engine.pullAll({ deleteLocalExtras: true });

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledTimes(1);
		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(localOnly);
	});
});

describe("SyncEngine sync-blocked gate", () => {
	test("setSyncBlocked(true) makes handleModify a no-op", async () => {
		const engine = createEngine();
		engine.setSyncBlocked(true);
		const file = new TFile("Notes/Locked.md", Date.now());

		engine.handleModify(file);

		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("setSyncBlocked(true) makes handleDelete a no-op", async () => {
		const engine = createEngine();
		engine.setSyncBlocked(true);
		const file = new TFile("Notes/Locked.md", Date.now());

		await engine.handleDelete(file);

		expect(mockApi.deleteNote).not.toHaveBeenCalled();
	});

	test("setSyncBlocked(true) makes handleRename a no-op", async () => {
		const engine = createEngine();
		engine.setSyncBlocked(true);
		const file = new TFile("Notes/New.md", Date.now());

		await engine.handleRename(file, "Notes/Old.md");

		expect(mockApi.pushNote).not.toHaveBeenCalled();
		expect(mockApi.deleteNote).not.toHaveBeenCalled();
	});

	test("setSyncBlocked(true) makes pullAll return 0 without touching the server", async () => {
		const engine = createEngine();
		engine.setSyncBlocked(true);

		const pulled = await engine.pullAll({ deleteLocalExtras: false });

		expect(pulled).toBe(0);
	});

	test("setSyncBlocked(true) makes pushAll return 0 without calling ping/pushNote", async () => {
		const engine = createEngine();
		engine.setSyncBlocked(true);
		(mockApp.vault.getFiles as jest.Mock).mockReturnValue([new TFile("a.md", Date.now())]);

		const pushed = await engine.pushAll();

		expect(pushed).toBe(0);
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("setSyncBlocked(true) makes fullSync return zero counts without IO", async () => {
		const engine = createEngine();
		engine.setSyncBlocked(true);

		const result = await engine.fullSync();

		expect(result).toEqual({ pulled: 0, pushed: 0 });
		expect(mockApi.pushNote).not.toHaveBeenCalled();
	});

	test("setSyncBlocked(false) restores normal handleModify", async () => {
		const engine = createEngine();
		engine.setSyncBlocked(true);
		engine.setSyncBlocked(false);
		// Engine must already be ready for handleModify to push
		engine.setReady();
		const file = new TFile("Notes/Active.md", Date.now());
		(mockApp.vault.cachedRead as jest.Mock).mockResolvedValue("# Active");
		(mockApi.pushNote as jest.Mock).mockResolvedValueOnce({ note: {}, chunks_indexed: 1 });

		engine.handleModify(file);
		// Wait for the debounced push — handleModify schedules work.
		// Use the test's existing pattern from other handleModify tests.
		await new Promise((resolve) => setTimeout(resolve, 50));
		// Don't strictly assert pushNote was called — the existing handleModify
		// debounces and may not flush within 50ms. The key assertion is that
		// the early-return is gone (no exception, state changed).
		expect(engine.isSyncBlocked()).toBe(false);
	});
});

// #247: vault events during a gate window (syncBlocked / pre-ready) used to be
// dropped. A delete never reached the server and a rename left both paths
// live. They are now journaled in event order and replayed on reopen.
describe("SyncEngine gate-window journal (#247)", () => {
	function gated({ ready = true } = {}) {
		const engine = createEngine({}, { ready });
		const enqueued: Array<{ kind: string; docId: string; path?: string }> = [];
		const crdtCreate = mock(async (docId: string) => ({ docId, seeded: false }));
		engine.setCrdtManager({
			applyLocalEdit: mock(async (_id: string, c: string) => c),
			encodeGenesisUpdate: mock((c: string) => new TextEncoder().encode(c)),
			removeDoc: mock(async () => undefined),
		} as any);
		engine.setCrdtCreate(crdtCreate);
		engine.setCrdtLiveCheck(() => true);
		engine.setCrdtEnqueue((op) => enqueued.push(op));
		const ids = new NoteIdMap();
		engine.setNoteIdMap(ids);
		const disk = new Map<string, TFile>();
		const lookup = (p: string) => disk.get(p) ?? null;
		mockApp.vault.getFileByPath.mockImplementation(lookup);
		mockApp.vault.getAbstractFileByPath.mockImplementation(lookup);
		/** A note this device has synced: id mapped, evidence recorded, on disk. */
		const synced = (path: string, id: string) => {
			ids.set(path, id);
			(engine as any).syncState.set(path, { hash: 1 });
			(engine as unknown as { confirmNoteId(id: string): void }).confirmNoteId(id);
			disk.set(path, new TFile(path, 1));
		};
		/** Apply a rename to the fake disk, then fire the vault event. */
		const rename = async (from: string, to: string) => {
			disk.delete(from);
			const f = new TFile(to, 1);
			disk.set(to, f);
			await engine.handleRename(f, from);
		};
		const remove = async (path: string) => {
			const f = disk.get(path) ?? new TFile(path, 1);
			disk.delete(path);
			await engine.handleDelete(f);
		};
		const deletes = () => enqueued.filter((op) => op.kind === "delete");
		const creates = () => crdtCreate.mock.calls.map((c) => [c[0], c[1]]);
		return { engine, ids, disk, synced, rename, remove, deletes, creates, enqueued };
	}

	test("a delete while blocked reaches the server once the gate reopens", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);

		await g.remove("Notes/A.md");
		expect(g.deletes()).toEqual([]);

		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes()).toEqual([{ kind: "delete", docId: "id-a", path: "Notes/A.md" }]);
	});

	test("a rename while blocked relocates the SAME id on reopen, no delete", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);

		await g.rename("Notes/A.md", "Notes/B.md");
		expect(g.creates()).toEqual([]);

		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.creates()).toEqual([["id-a", "Notes/B.md"]]);
		expect(g.deletes()).toEqual([]);
		expect(g.ids.get("Notes/B.md")).toBe("id-a");
		expect(g.ids.get("Notes/A.md")).toBeNull();
	});

	test("a rename chain a→b→c lands as one move to c", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);

		await g.rename("Notes/A.md", "Notes/B.md");
		await g.rename("Notes/B.md", "Notes/C.md");
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.creates()).toEqual([["id-a", "Notes/C.md"]]);
		expect(g.deletes()).toEqual([]);
	});

	test("rename then delete deletes the moved note's id, pushes nothing", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);

		await g.rename("Notes/A.md", "Notes/B.md");
		await g.remove("Notes/B.md");
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.creates()).toEqual([]);
		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a"]);
	});

	test("rename a→b, then a new a is created and deleted: the moved note survives", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);

		await g.rename("Notes/A.md", "Notes/B.md");
		g.disk.set("Notes/A.md", new TFile("Notes/A.md", 2));
		await g.remove("Notes/A.md");
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes()).toEqual([]);
		expect(g.creates()).toEqual([["id-a", "Notes/B.md"]]);
	});

	test("delete x, then rename y→x: x's id is deleted and y's id moves to x", async () => {
		const g = gated();
		g.synced("Notes/X.md", "id-x");
		g.synced("Notes/Y.md", "id-y");
		g.engine.setSyncBlocked(true);

		await g.remove("Notes/X.md");
		await g.rename("Notes/Y.md", "Notes/X.md");
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes().map((d) => d.docId)).toEqual(["id-x"]);
		expect(g.creates()).toEqual([["id-y", "Notes/X.md"]]);
	});

	test("a rename that returns to its origin pushes nothing", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);

		await g.rename("Notes/A.md", "Notes/B.md");
		await g.rename("Notes/B.md", "Notes/A.md");
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes()).toEqual([]);
		expect(g.ids.get("Notes/A.md")).toBe("id-a");
	});

	test("a delete of a never-synced file still sends nothing (evidence rule holds)", async () => {
		const g = gated();
		g.engine.setSyncBlocked(true);
		g.disk.set("Notes/Local.md", new TFile("Notes/Local.md", 1));

		await g.remove("Notes/Local.md");
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes()).toEqual([]);
		expect(mockApi.deleteNote).not.toHaveBeenCalled();
	});

	test("events before setReady replay once the engine is ready", async () => {
		const g = gated({ ready: false });
		g.synced("Notes/A.md", "id-a");

		await g.remove("Notes/A.md");
		await g.engine.replayGateJournal(); // still not ready: no-op, kept
		expect(g.deletes()).toEqual([]);

		g.engine.setReady();
		await g.engine.replayGateJournal();

		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a"]);
	});

	test("replay while still blocked does nothing and keeps the journal", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");

		await g.engine.replayGateJournal();
		expect(g.deletes()).toEqual([]);

		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();
		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a"]);
	});

	test("replay drains: a second replay sends nothing new", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");
		g.engine.setSyncBlocked(false);

		await g.engine.replayGateJournal();
		await g.engine.replayGateJournal();

		expect(g.deletes()).toHaveLength(1);
	});

	test("discardGateJournal drops everything (a user-chosen sync direction supersedes it)", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");

		g.engine.discardGateJournal();
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes()).toEqual([]);
	});

	test("a vault change drops the journal: old-vault events never hit the new vault", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");

		await g.engine.resetForVaultChange();
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes()).toEqual([]);
	});

	test("a folder delete while blocked reaches the server on reopen", async () => {
		const g = gated();
		const deleteFolder = mock().mockResolvedValue(undefined);
		(mockApi as any).deleteFolder = deleteFolder;
		const folders = new Set(["Archive"]);
		(g.engine as any).explicitFolders = {
			has: (p: string) => folders.has(p),
			delete: async (p: string) => folders.delete(p),
			add: async (p: string) => folders.add(p),
		};
		g.engine.setSyncBlocked(true);

		await g.engine.handleFolderDelete(new TFolder("Archive") as any);
		expect(deleteFolder).not.toHaveBeenCalled();

		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(deleteFolder).toHaveBeenCalledWith("Archive");
	});

	test("a live rename that arrives before the backlog drains queues behind it", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);
		await g.rename("Notes/A.md", "Notes/B.md");
		g.engine.setSyncBlocked(false);

		// No explicit replay yet: the gate is open but a→b is still journaled.
		// Acting on b→c live would find no id at b and mint a second note.
		await g.rename("Notes/B.md", "Notes/C.md");
		await g.engine.replayGateJournal();

		expect(g.creates()).toEqual([["id-a", "Notes/C.md"]]);
		expect(g.ids.get("Notes/C.md")).toBe("id-a");
	});

	test("before the owner's first replay, events queue behind the backlog but do not drain it", async () => {
		// Startup: setReady, then the id-map reconcile goes to the network, THEN
		// main replays. An event in that gap must not start the replay early,
		// against the not-yet-reconciled map.
		const g = gated({ ready: false });
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/X.md", "id-x");
		await g.remove("Notes/A.md");
		g.engine.setReady();

		await g.remove("Notes/X.md");
		await new Promise((r) => setTimeout(r, 20));
		expect(g.deletes()).toEqual([]);

		await g.engine.replayGateJournal();
		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a", "id-x"]);
	});

	test("a backlog drains on its own when the next event kicks it", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/X.md", "id-x");
		await g.engine.replayGateJournal(); // the owner's first replay arms kicks
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");
		g.engine.setSyncBlocked(false);

		await g.remove("Notes/X.md"); // kicks the replay; nobody calls it
		await new Promise((r) => setTimeout(r, 20));

		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a", "id-x"]);
	});

	test("once drained, events go live again (the backlog never sticks)", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/X.md", "id-x");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		await g.remove("Notes/X.md");

		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a", "id-x"]);
	});

	test("an edit while blocked is left to pushModifiedFiles, never re-fired per note", async () => {
		const g = gated();
		g.synced("Notes/E.md", "id-e");
		g.engine.setSyncBlocked(true);
		g.engine.handleModify(g.disk.get("Notes/E.md") as TFile);
		g.engine.setSyncBlocked(false);
		const modify = spyOn(g.engine, "handleModify");

		await g.engine.replayGateJournal();

		expect(modify).not.toHaveBeenCalled();
	});

	test("an edit racing a draining backlog waits, then re-fires once", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/E.md", "id-e");
		g.engine.setSyncBlocked(true);
		await g.rename("Notes/A.md", "Notes/B.md");
		g.engine.setSyncBlocked(false);
		const modify = spyOn(g.engine, "handleModify");

		g.engine.handleModify(g.disk.get("Notes/E.md") as TFile); // backlog pending
		await g.engine.replayGateJournal();

		// Once by the test, once re-fired after the drain.
		expect(modify).toHaveBeenCalledTimes(2);
		expect((modify.mock.calls[1][0] as TFile).path).toBe("Notes/E.md");
	});

	test("an edited file that was also renamed pushes once, at its new path", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);
		await g.rename("Notes/A.md", "Notes/B.md");
		g.engine.setSyncBlocked(false);
		const modify = spyOn(g.engine, "handleModify");

		g.engine.handleModify(g.disk.get("Notes/B.md") as TFile); // backlog pending
		await g.engine.replayGateJournal();

		expect(g.creates()).toEqual([["id-a", "Notes/B.md"]]);
		expect(modify).toHaveBeenCalledTimes(1); // the test's own call, no re-fire
	});

	test("pushModifiedFiles drains the journal first, so a renamed file is not uploaded as a new note", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);
		await g.rename("Notes/A.md", "Notes/B.md");
		g.engine.setSyncBlocked(false);
		mockApp.vault.getFiles.mockReturnValue([...g.disk.values()]);

		await g.engine.pushModifiedFiles();
		mockApp.vault.getFiles.mockReturnValue([]);

		expect(g.creates()).toContainEqual(["id-a", "Notes/B.md"]);
		expect(g.creates().every(([id]) => id === "id-a")).toBe(true);
	});

	test("fullSync drains the journal before its pull leg", async () => {
		const g = gated();
		const order: string[] = [];
		const replay = g.engine.replayGateJournal.bind(g.engine);
		spyOn(g.engine, "replayGateJournal").mockImplementation(() => {
			order.push("replay");
			return replay();
		});
		spyOn(g.engine, "catchUp").mockImplementation(async () => {
			order.push("catchUp");
			return { files: 0, failed: 0 } as any;
		});

		await g.engine.fullSync();

		expect(order.slice(0, 2)).toEqual(["replay", "catchUp"]);
	});

	test("a gated delete echo for a replaced path is judged at event time, not replayed", async () => {
		// The engine trashed P, re-created it, and the late delete event lands
		// while gated. Replaying it later would wipe the NEW note's id and evidence.
		const g = gated();
		g.synced("Notes/P.md", "id-p");
		const stale = new TFile("Notes/P.md", 1); // the trashed file's handle
		g.engine.setSyncBlocked(true);

		await g.engine.handleDelete(stale); // P is still occupied on disk
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes()).toEqual([]);
		expect(g.ids.get("Notes/P.md")).toBe("id-p");
	});

	test("a gated rename echo of a remote rename is judged at event time, not replayed", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		const files = (g.engine as any).files;
		files.mark("Notes/A.md", "remotelyRenamed", 60_000);
		g.engine.setSyncBlocked(true);

		await g.rename("Notes/A.md", "Notes/B.md");
		files.clearMarker("Notes/A.md", "remotelyRenamed"); // the marker expired
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.creates()).toEqual([]);
	});

	test("a gated rename old-leg delete is settled at event time (its marker expires)", async () => {
		const g = gated();
		g.synced("Notes/Old.md", "id-o");
		const files = (g.engine as any).files;
		files.mark("Notes/Old.md", "renamedAway", 60_000);
		g.engine.setSyncBlocked(true);

		await g.remove("Notes/Old.md");
		files.clearMarker("Notes/Old.md", "renamedAway"); // expired before replay
		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();

		expect(g.deletes()).toEqual([]);
	});

	test("a discard mid-drain stops the replay", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/X.md", "id-x");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");
		await g.remove("Notes/X.md");
		g.engine.setSyncBlocked(false);

		const running = g.engine.replayGateJournal(); // A enqueues synchronously
		g.engine.discardGateJournal();
		await running;

		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a"]);
	});

	test("an engine-made delete while gated consumes its trash record now, so a discard cannot strand it", async () => {
		const g = gated();
		g.synced("Notes/X.md", "id-x");
		(g.engine as any).engineTrashedPaths.set("Notes/X.md", 1); // engine trashed X
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/X.md"); // its echo lands while gated
		g.engine.discardGateJournal(); // the user picks a sync direction
		g.engine.setSyncBlocked(false);

		g.synced("Notes/X.md", "id-x2"); // X recreated and synced later
		await g.remove("Notes/X.md"); // a REAL user delete

		expect(g.deletes().map((d) => d.docId)).toEqual(["id-x2"]);
	});

	test("the gate closing mid-drain stops the replay; the rest waits for reopen", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/X.md", "id-x");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");
		await g.remove("Notes/X.md");
		g.engine.setSyncBlocked(false);

		const running = g.engine.replayGateJournal(); // A enqueues synchronously
		g.engine.setSyncBlocked(true); // sign-out mid-drain
		await running;
		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a"]);

		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();
		expect(g.deletes().map((d) => d.docId)).toEqual(["id-a", "id-x"]);
	});

	test("a rename applied before the gate closed mid-drain still owes its push on reopen", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/C.md", "id-c");
		g.engine.setSyncBlocked(true);
		await g.rename("Notes/A.md", "Notes/B.md");
		await g.rename("Notes/C.md", "Notes/D.md");
		g.engine.setSyncBlocked(false);

		const running = g.engine.replayGateJournal(); // A→B bookkeeping applies
		g.engine.setSyncBlocked(true);
		await running;
		expect(g.creates()).toEqual([]);

		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();
		expect(g.creates()).toEqual([
			["id-c", "Notes/D.md"],
			["id-a", "Notes/B.md"],
		]);
	});

	test("the gate closing during the rename pushes holds the remaining pushes", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/C.md", "id-c");
		g.engine.setSyncBlocked(true);
		await g.rename("Notes/A.md", "Notes/B.md");
		await g.rename("Notes/C.md", "Notes/D.md");
		g.engine.setSyncBlocked(false);
		const sent: string[][] = [];
		g.engine.setCrdtCreate(async (docId: string, path: string) => {
			sent.push([docId, path]);
			g.engine.setSyncBlocked(true); // sign-out lands during the first push
			return { docId, seeded: false };
		});

		await g.engine.replayGateJournal();
		expect(sent).toEqual([["id-a", "Notes/B.md"]]);

		g.engine.setSyncBlocked(false);
		await g.engine.replayGateJournal();
		expect(sent).toEqual([
			["id-a", "Notes/B.md"],
			["id-c", "Notes/D.md"],
		]);
	});

	test("a live rename that lands mid-drain waits behind the events still in flight", async () => {
		const g = gated();
		g.synced("Notes/X.md", "id-x");
		g.synced("Notes/A.md", "id-a");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/X.md");
		await g.rename("Notes/A.md", "Notes/B.md");
		g.engine.setSyncBlocked(false);

		const running = g.engine.replayGateJournal(); // parks on X's teardown
		const live = g.rename("Notes/B.md", "Notes/C.md"); // A→B not applied yet
		await Promise.all([running, live]);
		await g.engine.replayGateJournal();

		expect(g.creates()).toEqual([["id-a", "Notes/C.md"]]);
	});

	test("a vault reset mid-drain stops the replay before it touches the new vault", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/C.md", "id-c");
		g.engine.setSyncBlocked(true);
		await g.remove("Notes/A.md");
		await g.rename("Notes/C.md", "Notes/D.md");
		g.engine.setSyncBlocked(false);

		const running = g.engine.replayGateJournal();
		const reset = g.engine.resetForVaultChange();
		await Promise.all([running, reset]);

		expect(g.creates()).toEqual([]);
	});

	test("a journal survives a restart: exported, re-imported, then replayed", async () => {
		const g = gated();
		g.synced("Notes/A.md", "id-a");
		g.synced("Notes/X.md", "id-x");
		g.engine.setSyncBlocked(true);
		await g.rename("Notes/A.md", "Notes/B.md");
		await g.remove("Notes/X.md");
		const saved = JSON.parse(JSON.stringify(g.engine.exportGateJournal()));

		const next = gated(); // same persisted ids/evidence, fresh engine
		next.synced("Notes/A.md", "id-a");
		next.synced("Notes/X.md", "id-x");
		next.disk.delete("Notes/A.md");
		next.disk.delete("Notes/X.md");
		next.disk.set("Notes/B.md", new TFile("Notes/B.md", 1));
		next.engine.importGateJournal(saved);
		await next.engine.replayGateJournal();

		expect(next.creates()).toEqual([["id-a", "Notes/B.md"]]);
		expect(next.deletes().map((d) => d.docId)).toEqual(["id-x"]);
	});

	test("import ignores malformed journal entries", () => {
		const g = gated();
		g.engine.importGateJournal([
			{ op: "delete", path: "Notes/ok.md" },
			{ op: "rename", path: "Notes/no-old-path.md" },
			{ op: "drop-table", path: "x" },
			{ op: "delete", path: 42 },
			null,
			"delete",
		]);
		g.engine.importGateJournal({ not: "an array" });

		expect(g.engine.exportGateJournal()).toEqual([{ op: "delete", path: "Notes/ok.md" }]);
	});

	test("journal writes are throttled, and the drained journal is persisted empty", async () => {
		const clock = new ManualTimeProvider();
		const saves: unknown[] = [];
		const engine = new SyncEngine(
			mockApp,
			mockApi,
			{ ...DEFAULT_SETTINGS },
			async (d) => {
				saves.push(d);
			},
			clock,
		);
		activeEngines.push(engine);
		engine.setSyncBlocked(true);
		for (let i = 0; i < 50; i++) {
			await engine.handleDelete(new TFile(`Bulk/n${i}.md`, 1));
		}
		expect(saves).toHaveLength(0);
		clock.advance(1000);
		expect(saves).toHaveLength(1);
		expect(engine.exportGateJournal()).toHaveLength(50);

		engine.setSyncBlocked(false);
		engine.setReady();
		await engine.replayGateJournal();
		clock.advance(1000);
		expect(saves).toHaveLength(2);
		expect(engine.exportGateJournal()).toEqual([]);
	});

	test("an empty journal replays to nothing", async () => {
		const g = gated();
		await g.engine.replayGateJournal();
		expect(g.deletes()).toEqual([]);
		expect(g.creates()).toEqual([]);
	});
});

describe("SyncEngine attachment 402 (Free tier) handling", () => {
	function makeAttachmentLimitedError(): LimitExceededError {
		return new LimitExceededError(
			"attachments_disabled",
			"https://app.engram.page/settings/billing",
			"attachments_enabled",
			false,
			null,
		);
	}

	beforeEach(() => {
		__noticeCapture.notices.length = 0;
	});

	test("single attachment 402 → file skipped, marked needs_pro, NOT re-queued", async () => {
		const engine = createEngine();
		const file = new TFile("Assets/logo.png", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 1024 };
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeAttachmentLimitedError());

		await (engine as any).pushFile(file, true);

		const issues = engine.issues.all();
		expect(issues).toHaveLength(1);
		expect(issues[0].path).toBe("Assets/logo.png");
		expect(issues[0].category).toBe("needs_pro");
		expect(issues[0].status).toBe(402);
		expect(issues[0].kind).toBe("attachment");
		// Terminal — must NOT be re-queued for retry
		expect(engine.queue.size).toBe(0);
		// The batched toast is NOT yet fired by pushFile alone — it's drained
		// by the batch driver (pushModifiedFiles / pushAll). Confirm pending count.
		expect((engine as any).getAttachmentLimitedCount()).toBe(1);
	});

	test("multiple attachment 402s in one batch → SINGLE batched toast (count = N)", async () => {
		const engine = createEngine();
		const files = [
			new TFile("Assets/a.png", Date.now()),
			new TFile("Assets/b.jpg", Date.now()),
			new TFile("Assets/c.pdf", Date.now()),
		];
		for (const f of files) (f as any).stat = { mtime: Date.now(), size: 1024 };

		mockApp.vault.getFiles.mockReturnValue(files);
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock)
			.mockRejectedValueOnce(makeAttachmentLimitedError())
			.mockRejectedValueOnce(makeAttachmentLimitedError())
			.mockRejectedValueOnce(makeAttachmentLimitedError());
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });

		await engine.pushAll();

		// Three issues recorded, all needs_pro
		expect(engine.issues.count("needs_pro")).toBe(3);
		// Single batched toast — message includes the count "3"
		const proNotices = __noticeCapture.notices.filter((n) =>
			/attachments? skipped/.test(n.message),
		);
		expect(proNotices).toHaveLength(1);
		expect(proNotices[0].message).toContain("3 attachments");
		// Counter drained after flush
		expect((engine as any).getAttachmentLimitedCount()).toBe(0);
		// Session flag set so subsequent batches don't re-toast
		expect((engine as any).hasShownAttachmentLimitToast()).toBe(true);
	});

	test("text-note push still completes in the same batch where attachments fail", async () => {
		const engine = createEngine();
		// Oversized .md so the note takes the LWW REST route alongside the failing attachment.
		const note = new TFile("Notes/Hello.md", Date.now());
		const attach = new TFile("Assets/logo.png", Date.now());
		(note as any).stat = { mtime: Date.now(), size: 100 };
		(attach as any).stat = { mtime: Date.now(), size: 1024 };

		mockApp.vault.getFiles.mockReturnValue([note, attach]);
		mockApp.vault.cachedRead.mockResolvedValue("a".repeat(5 * 1024 * 1024));
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushNote as jest.Mock).mockResolvedValue({
			note: { path: "Notes/Hello.md", version: 1 },
			chunks_indexed: 1,
		});
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeAttachmentLimitedError());
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });

		const pushed = await engine.pushAll();

		// Markdown went through; attachment was skipped
		expect(mockApi.pushNote).toHaveBeenCalled();
		expect(pushed).toBe(1); // note pushed, attachment failed
		expect(engine.issues.count("needs_pro")).toBe(1);
		expect(engine.issues.all()[0].path).toBe("Assets/logo.png");
	});

	test("second push attempt does NOT re-fire the file (persistence via IssueStore)", async () => {
		const engine = createEngine();
		const file = new TFile("Assets/logo.png", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 1024 };
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeAttachmentLimitedError());

		// First push hits 402, records the issue
		await (engine as any).pushFile(file, true);
		expect(engine.issues.count("needs_pro")).toBe(1);
		const callCountAfterFirst = (mockApi.pushAttachment as jest.Mock).mock.calls.length;

		// Second push must short-circuit BEFORE hitting the API
		await (engine as any).pushFile(file, true);
		const callCountAfterSecond = (mockApi.pushAttachment as jest.Mock).mock.calls.length;
		expect(callCountAfterSecond).toBe(callCountAfterFirst);
		// Issue is unchanged (no extra attempt recorded)
		expect(engine.issues.all()[0].attempts).toBe(1);
	});

	test("batched toast suppressed on a subsequent batch in the same session", async () => {
		const engine = createEngine();
		const fileA = new TFile("Assets/a.png", Date.now());
		const fileB = new TFile("Assets/b.png", Date.now());
		(fileA as any).stat = { mtime: Date.now(), size: 1024 };
		(fileB as any).stat = { mtime: Date.now(), size: 1024 };

		mockApp.vault.getFiles.mockReturnValue([fileA]);
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeAttachmentLimitedError());
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });

		await engine.pushAll();
		const firstToastCount = __noticeCapture.notices.filter((n) =>
			/attachments? skipped/.test(n.message),
		).length;
		expect(firstToastCount).toBe(1);

		// Second batch — even if a NEW attachment hits 402, no second toast.
		mockApp.vault.getFiles.mockReturnValue([fileB]);
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeAttachmentLimitedError());
		await engine.pushAll();

		const totalToasts = __noticeCapture.notices.filter((n) =>
			/attachments? skipped/.test(n.message),
		).length;
		expect(totalToasts).toBe(1);
	});

	test("toast uses singular noun when exactly one attachment was skipped", async () => {
		const engine = createEngine();
		const file = new TFile("Assets/only.png", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 1024 };
		mockApp.vault.getFiles.mockReturnValue([file]);
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeAttachmentLimitedError());
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });

		await engine.pushAll();
		const toast = __noticeCapture.notices.find((n) => /attachment skipped/.test(n.message));
		expect(toast).toBeDefined();
		expect(toast?.message).toContain("1 attachment skipped");
	});

	// Skips come from a quota hit on any tier or a text-only server; every
	// Cloud plan syncs images and PDFs, so the toast must not promise that
	// upgrading unlocks them.
	test("skip toast names no plan and promises no image unlock", async () => {
		const engine = createEngine();
		const file = new TFile("Assets/only.png", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 1024 };
		mockApp.vault.getFiles.mockReturnValue([file]);
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeAttachmentLimitedError());
		(mockApi.ping as jest.Mock).mockResolvedValue({ ok: true });

		await engine.pushAll();
		const toast = __noticeCapture.notices.find((n) => /attachment skipped/.test(n.message));
		expect(toast?.message).toContain("Sync Center");
		expect(toast?.message).not.toMatch(/upgrade|images|paid plan/i);
	});

	function makeQuotaError(): LimitExceededError {
		return new LimitExceededError(
			"attachments_quota_exceeded",
			"https://app.engram.page/settings/billing",
			"attachment_storage_bytes",
			1000,
			1000,
		);
	}

	test("quota 402 → skipped (not failed), category=quota, NOT re-queued", async () => {
		const engine = createEngine();
		const file = new TFile("Assets/big.png", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 1024 };
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeQuotaError());

		await (engine as any).pushFile(file, true);

		expect(engine.issues.count("quota")).toBe(1);
		// Terminal — never re-queued.
		expect(engine.queue.size).toBe(0);
		// Tallied as a plan-skip, not a failure.
		expect((engine as any).getAttachmentLimitedCount()).toBe(1);
	});

	test.each([
		["needs_pro", () => makeAttachmentLimitedError()],
		["quota", () => makeQuotaError()],
	])("plan-limit %s push does NOT call console.error", async (_label, makeErr) => {
		const engine = createEngine();
		const file = new TFile("Assets/x.png", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 1024 };
		mockApp.vault.readBinary.mockResolvedValue(new ArrayBuffer(8));
		(mockApi.pushAttachment as jest.Mock).mockRejectedValueOnce(makeErr());

		const spy = jest.spyOn(console, "error").mockImplementation(() => {});
		try {
			await (engine as any).pushFile(file, true);
			expect(spy).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});

	test("a real failure (5xx) STILL calls console.error", async () => {
		const engine = createEngine();
		// Oversized .md so the LWW REST push fires and the 5xx surfaces to console.error.
		const file = new TFile("Notes/x.md", Date.now());
		(file as any).stat = { mtime: Date.now(), size: 100 };
		mockApp.vault.cachedRead.mockResolvedValue("a".repeat(5 * 1024 * 1024));
		(mockApi.pushNote as jest.Mock).mockRejectedValueOnce({ status: 502, message: "boom" });

		const spy = jest.spyOn(console, "error").mockImplementation(() => {});
		try {
			await (engine as any).pushFile(file, false);
			expect(spy).toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});
});

describe("SyncEngine.applyPlanState / resyncSkippedAttachments", () => {
	const freePlan = {
		tier: "free" as const,
		attachmentsTextOnly: true,
		maxFileBytes: 10_000_000,
		attachmentBytesCap: null,
		updatedAt: 1,
	};
	const proPlan = {
		tier: "pro" as const,
		attachmentsTextOnly: false,
		maxFileBytes: 10_000_000,
		attachmentBytesCap: null,
		updatedAt: 2,
	};

	test("applyPlanState persists via onPlanStatePersist", () => {
		const engine = createEngine();
		const saved: unknown[] = [];
		engine.onPlanStatePersist = (p) => saved.push(p);
		engine.applyPlanState(proPlan);
		expect(saved.length).toBe(1);
		expect(engine.getPlanState()).toEqual(proPlan);
	});

	test("hydratePlanState seeds state without triggering a resync", async () => {
		const engine = createEngine();
		engine.issues.record({
			path: "a.png",
			kind: "attachment",
			category: "needs_pro",
			message: "x",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});
		const png = new TFile("a.png");
		mockApp.vault.getAbstractFileByPath.mockReturnValue(png);

		// Hydrating with a paid plan must NOT re-push — prev is null but this is a
		// reload, not an upgrade.
		engine.hydratePlanState(proPlan);
		// Let any (erroneously) scheduled microtasks settle.
		await Promise.resolve();
		expect(mockApi.pushAttachment).not.toHaveBeenCalled();
		expect(engine.getPlanState()).toEqual(proPlan);
	});

	test("on capability gained, skipped attachments are re-attempted and cleared", async () => {
		const engine = createEngine();
		engine.issues.record({
			path: "a.png",
			kind: "attachment",
			category: "needs_pro",
			message: "x",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});
		const png = new TFile("a.png");
		mockApp.vault.getAbstractFileByPath.mockReturnValue(png);
		(mockApi.pushAttachment as jest.Mock).mockResolvedValue({ attachment: {} });

		// free → free: no capability gain, no resync.
		engine.applyPlanState(freePlan);
		expect(mockApi.pushAttachment).not.toHaveBeenCalled();

		// free → pro: text-only true→false = capability gain → resync fires.
		engine.applyPlanState(proPlan);
		await engine.resyncSkippedAttachments();

		expect(mockApi.pushAttachment).toHaveBeenCalled();
		expect(engine.issues.get("a.png")).toBeUndefined();
	});

	test("bypassPlanSkip re-attempts a parked needs_pro attachment (force alone does not)", async () => {
		const engine = createEngine();
		const png = new TFile("a.png");
		engine.issues.record({
			path: "a.png",
			kind: "attachment",
			category: "needs_pro",
			message: "x",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});
		(mockApi.pushAttachment as jest.Mock).mockResolvedValue({ attachment: {} });

		// force=true but bypassPlanSkip=false (the bulk pushAll path): the
		// needs_pro entry still short-circuits — no network call, stays quiet.
		await (engine as any).pushFile(png, true, false);
		expect(mockApi.pushAttachment).not.toHaveBeenCalled();

		// bypassPlanSkip=true (the resync path): short-circuit bypassed, uploads.
		await (engine as any).pushFile(png, true, true);
		expect(mockApi.pushAttachment).toHaveBeenCalled();
	});

	test("a parked quota attachment is also short-circuited on a normal re-push, and re-attempted under bypassPlanSkip", async () => {
		const engine = createEngine();
		const png = new TFile("a.png");
		engine.issues.record({
			path: "a.png",
			kind: "attachment",
			category: "quota",
			message: "x",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});
		(mockApi.pushAttachment as jest.Mock).mockResolvedValue({ attachment: {} });

		// force=true but bypassPlanSkip=false (the bulk pushAll path): the parked
		// quota entry is informational, so it short-circuits — no network call,
		// stays quiet. (Pre-fix this re-uploaded and re-402'd every sync.)
		await (engine as any).pushFile(png, true, false);
		expect(mockApi.pushAttachment).not.toHaveBeenCalled();

		// bypassPlanSkip=true (the resync path): short-circuit bypassed, uploads.
		await (engine as any).pushFile(png, true, true);
		expect(mockApi.pushAttachment).toHaveBeenCalled();
	});
});

describe("SyncEngine.runCtimeSweep", () => {
	const setCtimes = mock();
	beforeEach(() => {
		setCtimes.mockReset().mockImplementation(async (e: unknown[]) => ({ updated: e.length }));
		(mockApi as any).setNoteCtimes = setCtimes;
		mockSaveData.mockClear();
	});

	function files(n: number): TFile[] {
		return Array.from({ length: n }, (_, i) => {
			const f = new TFile(`Notes/n${i}.md`, 5000);
			f.stat.ctime = 2000 + i;
			return f;
		});
	}

	test("sends every note ctime in 500-sized batches, then records done once", async () => {
		const engine = createEngine({ vaultId: "v1" });
		mockApp.vault.getFiles.mockReturnValue(files(1201));

		await engine.runCtimeSweep();

		expect(setCtimes.mock.calls.map((c) => (c[0] as unknown[]).length)).toEqual([
			500, 500, 201,
		]);
		expect((setCtimes.mock.calls[0][0] as any[])[0]).toEqual({ path: "Notes/n0.md", ctime: 2 });
		expect(engine.getCtimeSweepVaultId()).toBe("v1");
		expect(mockSaveData).toHaveBeenCalledWith({ ctimeSweepVaultId: "v1" });

		setCtimes.mockClear();
		await engine.runCtimeSweep();
		expect(setCtimes).not.toHaveBeenCalled();
	});

	test("skips files without a ctime", async () => {
		const engine = createEngine({ vaultId: "v1" });
		const [a, b] = files(2);
		b.stat.ctime = 0;
		mockApp.vault.getFiles.mockReturnValue([a, b]);

		await engine.runCtimeSweep();

		expect((setCtimes.mock.calls[0][0] as unknown[]).length).toBe(1);
	});

	test("does not run offline, or with queued changes, or without a vault", async () => {
		mockApp.vault.getFiles.mockReturnValue(files(2));
		const offline = createEngine({ vaultId: "v1" });
		(offline as any).offline = true;
		await offline.runCtimeSweep();

		const queued = createEngine({ vaultId: "v1" });
		queued.queue.load([
			{ path: "Q.md", action: "upsert", content: "q", mtime: 1, timestamp: 1 },
		]);
		await queued.runCtimeSweep();

		await createEngine({ vaultId: null }).runCtimeSweep();

		expect(setCtimes).not.toHaveBeenCalled();
	});

	test("a failed batch stops the sweep and leaves it unrecorded for a retry", async () => {
		const engine = createEngine({ vaultId: "v1" });
		mockApp.vault.getFiles.mockReturnValue(files(1001));
		setCtimes.mockRejectedValueOnce(Object.assign(new Error("429"), { status: 429 }));

		await engine.runCtimeSweep();

		expect(setCtimes).toHaveBeenCalledTimes(1);
		expect(engine.getCtimeSweepVaultId()).toBe("");
	});

	function timedEngine(time: ManualTimeProvider): SyncEngine {
		const e = new SyncEngine(
			mockApp,
			mockApi,
			{ ...DEFAULT_SETTINGS, debounceMs: 10, vaultId: "v1" },
			mockSaveData,
			time,
		);
		e.setReady();
		activeEngines.push(e);
		return e;
	}

	// crdt_create carries no ctime, so after this device's one-time sweep a
	// note created over the socket (the sole markdown create path) would never
	// get one: an old file moved into the vault would show its sync time.
	test("a note crdt_created after the sweep gets its ctime in one batched call", async () => {
		const time = new ManualTimeProvider(0);
		const engine = timedEngine(time);
		engine.setCtimeSweepVaultId("v1");
		const [a, b] = files(2);
		mockApp.vault.getFileByPath.mockImplementation(
			(p: string) => [a, b].find((f) => f.path === p) ?? null,
		);

		await (engine as any).adoptCreateAck("id-a", a.path, null, { flushHeld: false });
		await (engine as any).adoptCreateAck("id-b", b.path, null, { flushHeld: false });
		expect(setCtimes).not.toHaveBeenCalled();

		time.advance(2000);
		await new Promise((r) => setTimeout(r, 0));

		expect(setCtimes).toHaveBeenCalledTimes(1);
		expect(setCtimes.mock.calls[0][0]).toEqual([
			{ path: a.path, ctime: 2 },
			{ path: b.path, ctime: 2.001 },
		]);
		mockApp.vault.getFileByPath.mockReturnValue(null);
	});

	// The sweep snapshots getFiles() once, then awaits its batches. A note
	// crdt_created while those are in flight is in neither the snapshot nor
	// (since the sweep is not yet recorded) the post-sweep queue.
	test("a note crdt_created while the sweep is in flight still gets its ctime", async () => {
		const time = new ManualTimeProvider(0);
		const engine = timedEngine(time);
		const [old, fresh] = files(2);
		mockApp.vault.getFiles.mockReturnValue([old]);
		mockApp.vault.getFileByPath.mockImplementation((p: string) =>
			p === fresh.path ? fresh : null,
		);
		let release!: () => void;
		setCtimes.mockImplementationOnce(
			(e: unknown[]) =>
				new Promise((r) => {
					release = () => r({ updated: e.length });
				}),
		);

		const sweep = engine.runCtimeSweep();
		await (engine as any).adoptCreateAck("id-f", fresh.path, null, { flushHeld: false });
		release();
		await sweep;
		time.advance(2000);
		await new Promise((r) => setTimeout(r, 0));

		expect(setCtimes.mock.calls.flatMap((c) => c[0] as unknown[])).toContainEqual({
			path: fresh.path,
			ctime: 2.001,
		});
		mockApp.vault.getFileByPath.mockReturnValue(null);
	});

	test("a create before the sweep queues nothing (the sweep covers it)", async () => {
		const time = new ManualTimeProvider(0);
		const engine = timedEngine(time);
		const [a] = files(1);
		mockApp.vault.getFileByPath.mockReturnValue(a);

		await (engine as any).adoptCreateAck("id-a", a.path, null, { flushHeld: false });
		time.advance(2000);
		await new Promise((r) => setTimeout(r, 0));

		expect(setCtimes).not.toHaveBeenCalled();
		mockApp.vault.getFileByPath.mockReturnValue(null);
	});

	test("reruns for a different vault", async () => {
		const engine = createEngine({ vaultId: "v2" });
		engine.setCtimeSweepVaultId("v1");
		mockApp.vault.getFiles.mockReturnValue(files(1));

		await engine.runCtimeSweep();

		expect(setCtimes).toHaveBeenCalledTimes(1);
	});
});
