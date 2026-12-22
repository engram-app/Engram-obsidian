/**
 * Server-supplied paths never reach disk inside the vault config dir, a VCS
 * dir, or with a file type the plugin does not sync, whatever their case or
 * Unicode form (inbound-path-guard.ts).
 */
import { describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const BYTES = new Uint8Array([1, 2, 3, 4]).buffer;

function makeEngine(configDir = ".obsidian") {
	const files = new Map<string, TFile>();
	const vault = {
		configDir,
		getAbstractFileByPath: (p: string) => files.get(p) ?? null,
		getFileByPath: (p: string) => files.get(p) ?? null,
		getFiles: () => [...files.values()],
		createFolder: mock().mockResolvedValue(undefined),
		createBinary: mock(async (p: string) => {
			const f = new TFile(p, Date.now(), BYTES.byteLength);
			files.set(p, f);
			return f;
		}),
		create: mock(async (p: string) => {
			const f = new TFile(p, Date.now(), 1);
			files.set(p, f);
			return f;
		}),
		modifyBinary: mock().mockResolvedValue(undefined),
		readBinary: mock().mockResolvedValue(BYTES),
		cachedRead: mock().mockResolvedValue(""),
		getName: () => "Test Vault",
	};
	const trashFile = mock().mockResolvedValue(undefined);
	const app = {
		vault,
		fileManager: { trashFile },
		workspace: { getActiveViewOfType: mock().mockReturnValue(null) },
	} as any;
	const api = {
		ping: mock().mockResolvedValue({ ok: true }),
		getAttachment: mock().mockResolvedValue({ bytes: BYTES }),
		canMatchAttachmentDigests: mock().mockResolvedValue(true),
		matchAttachmentDigests: mock().mockResolvedValue(new Map()),
	};
	const engine = new SyncEngine(
		app,
		api as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS },
		mock().mockResolvedValue(undefined),
	);
	engine.setReady();
	const ids = new NoteIdMap();
	engine.setNoteIdMap(ids);
	return { engine, vault, files, trashFile, ids, api };
}

async function pullAttachment(engine: SyncEngine, path: string) {
	return engine.applyAttachmentChange(
		{ path, content_hash: "h", mtime: 1 } as any,
		undefined,
		BYTES,
	);
}

describe("inbound attachment paths", () => {
	const refused = [
		".Obsidian/plugins/engram-vault-sync/main.js",
		".OBSIDIAN/plugins/x/data.png",
		".GIT/config",
		".git/hooks/x.png",
		"．obsidian/plugins/x/main.png",
		".obsidian./plugins/x/main.png",
		"a/../.obsidian/x.png",
		".github/workflows/run.yml",
		".vscode/tasks.json",
		"notes/payload.exe",
	];
	for (const path of refused) {
		test(`never writes ${JSON.stringify(path)}`, async () => {
			const { engine, vault } = makeEngine();
			expect(await pullAttachment(engine, path)).toBe(false);
			expect(vault.createBinary).not.toHaveBeenCalled();
			expect(vault.createFolder).not.toHaveBeenCalled();
		});
	}

	test("a custom config dir is protected too", async () => {
		const { engine, vault } = makeEngine(".cfg");
		expect(await pullAttachment(engine, ".CFG/plugins/x/main.png")).toBe(false);
		expect(vault.createBinary).not.toHaveBeenCalled();
	});

	test("ordinary attachments still land, any extension case", async () => {
		const { engine, vault } = makeEngine();
		expect(await pullAttachment(engine, "assets/img.png")).toBe(true);
		expect(await pullAttachment(engine, "assets/Photo.JPG")).toBe(true);
		expect(vault.createBinary).toHaveBeenCalledTimes(2);
	});
});

describe("an attachment row at a note path", () => {
	for (const path of ["Projects/Plan.md", "Projects/Plan.MD", "Boards/Map.canvas"]) {
		test(`never overwrites or trashes the note at ${path}`, async () => {
			const { engine, vault, files, trashFile } = makeEngine();
			files.set(path, new TFile(path, 1, 99));

			expect(await pullAttachment(engine, path)).toBe(false);
			expect(await engine.applyAttachmentChange({ path, deleted: true } as any)).toBe(false);

			expect(vault.modifyBinary).not.toHaveBeenCalled();
			expect(trashFile).not.toHaveBeenCalled();
			expect(files.has(path)).toBe(true);
		});

		for (const [name, event] of [
			["delete", { event_type: "delete" }],
			["upsert", { event_type: "upsert", content_hash: "h" }],
			["blob_missing", { event_type: "upsert", content_hash: "h", blob_missing: true }],
		] as const) {
			test(`a live attachment ${name} leaves the note at ${path} alone`, async () => {
				const { engine, vault, files, trashFile, ids } = makeEngine();
				files.set(path, new TFile(path, 1, 99));
				ids.set(path, "note-1");

				await engine.handleStreamEvent({ ...event, kind: "attachment", path } as any);

				expect(trashFile).not.toHaveBeenCalled();
				expect(vault.modifyBinary).not.toHaveBeenCalled();
				expect(ids.get(path)).toBe("note-1");
				expect(engine.issues.get(path)).toBeUndefined();
			});
		}

		test(`never creates ${path}`, async () => {
			const { engine, vault } = makeEngine();
			expect(await pullAttachment(engine, path)).toBe(false);
			expect(vault.createBinary).not.toHaveBeenCalled();
		});
	}

	test("a stored blob_missing issue on a note is dropped, with no download", async () => {
		const { engine, api, files } = makeEngine();
		const path = "Projects/Plan.md";
		files.set(path, new TFile(path, 1, 99));
		engine.issues.record({ path, category: "blob_missing", rowHash: "h" } as any);

		await (engine as any).drainPendingBlobHeals();

		expect(engine.issues.get(path)).toBeUndefined();
		expect(api.getAttachment).not.toHaveBeenCalled();
	});

	// An older plugin recorded the attachment's row on a note already holding the
	// same bytes, so the note was never pushed. Removing the bad server row must
	// not read as "the note was deleted on the server".
	for (const path of ["Projects/Plan.md", "Projects/Plan.MD", "Boards/Map.canvas"]) {
		const reconcile = async (row: object, id?: string) => {
			const { engine, files, trashFile, ids } = makeEngine();
			const file = new TFile(path, 1, 99);
			file.extension = file.extension.toLowerCase(); // as Obsidian does
			files.set(path, file);
			(engine as any).patchSyncedRow(path, { hash: 7, ...row });
			if (id === "unacked") ids.mint(path);
			else if (id) ids.set(path, id);
			(engine as any).seedEmptyFolders = async () => {};
			await (engine as any).reconcileFromManifest({ notes: [], attachments: [] });
			return trashFile;
		};

		test(`the manifest pass keeps ${path} when only an attachment recorded it`, async () => {
			expect(await reconcile({ serverHash: "h" })).not.toHaveBeenCalled();
			expect(await reconcile({ serverHash: "h" }, "unacked")).not.toHaveBeenCalled();
		});

		test(`the manifest pass still trashes a server-deleted note at ${path}`, async () => {
			expect(await reconcile({ serverHash: "h" }, "note-1")).toHaveBeenCalledTimes(1);
			for (const mark of [{ seq: 5 }, { version: 2 }, { crdtHead: "c" }])
				expect(await reconcile({ serverHash: "h", ...mark })).toHaveBeenCalledTimes(1);
		});
	}

	test("the manifest pass still trashes a server-deleted attachment", async () => {
		const { engine, files, trashFile } = makeEngine();
		files.set("pics/a.png", new TFile("pics/a.png", 1, 4));
		(engine as any).patchSyncedRow("pics/a.png", { hash: 7, serverHash: "h" });
		(engine as any).seedEmptyFolders = async () => {};
		await (engine as any).reconcileFromManifest({ notes: [], attachments: [] });
		expect(trashFile).toHaveBeenCalledTimes(1);
	});

	test("a note's bytes are never offered as a match for an attachment row", async () => {
		const { engine, api, files } = makeEngine();
		const row = { type: "attachment", content_hash: "h", size_bytes: BYTES.byteLength };
		const paths = ["Projects/Plan.md", "pics/a.png"];
		for (const p of paths) files.set(p, new TFile(p, 1, BYTES.byteLength));

		await (engine as any).proveIdenticalAttachments(paths.map((path) => ({ ...row, path })));

		const asked = api.matchAttachmentDigests.mock.calls.flatMap(([rows]: any) => rows);
		expect(asked.map((r: any) => r.path)).toEqual(["pics/a.png"]);
	});
});

describe("inbound note paths", () => {
	test("a note under a differently cased config dir is skipped", async () => {
		const { engine, vault } = makeEngine();
		const applied = await engine.applyChange({
			path: ".Obsidian/snippets/x.md",
			content: "x",
			mtime: 1,
			deleted: false,
		} as any);
		expect(applied).toBe(false);
		expect(vault.create).not.toHaveBeenCalled();
	});

	test("shouldIgnore covers config and VCS dirs case-insensitively", () => {
		const { engine } = makeEngine();
		expect(engine.shouldIgnore(".OBSIDIAN/app.json")).toBe(true);
		expect(engine.shouldIgnore("sub/.Git/config")).toBe(true);
		expect(engine.shouldIgnore("notes/a.md")).toBe(false);
	});

	test("a folder name ending in a dot or space syncs both ways", async () => {
		// Legal on macOS, Linux, iOS and Android, and kept by the server.
		const { engine, vault } = makeEngine();
		expect(engine.shouldIgnore("Acme Inc./Plan.md")).toBe(false);
		expect(engine.shouldIgnore("Acme Inc.")).toBe(false);
		expect(engine.shouldIgnore("Draft /a.md")).toBe(false);
		expect(await pullAttachment(engine, "Acme Inc./logo.png")).toBe(true);
		expect(vault.createBinary).toHaveBeenCalledTimes(1);
	});

	test("under a custom config dir, no config or code file lands in another device's", async () => {
		// Sync only writes notes, canvas and media, so a server path into the
		// default config dir can never carry config (.json), CSS or code.
		const { engine, vault } = makeEngine(".obsidian-mobile");
		expect(engine.shouldIgnore(".obsidian-mobile/snippets/x.md")).toBe(true);
		for (const p of [
			".obsidian/plugins/x/main.js",
			".obsidian/app.json",
			".obsidian/snippets/x.css",
		]) {
			expect(await pullAttachment(engine, p)).toBe(false);
		}
		expect(vault.createBinary).not.toHaveBeenCalled();
	});
});
