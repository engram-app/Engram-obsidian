/**
 * Tests for SyncEngine's folder-aware behavior:
 *  - removeEmptyFolders exempts paths in the ExplicitFolders set.
 *  - handleFolderCreate pushes POST /folders + records in the set.
 *  - handleFolderDelete pushes DELETE only for known folders.
 *
 * The engine's folder methods are reached via `as unknown as` for the
 * private removeEmptyFolders (the simplest way to assert on its
 * walk-up loop) and directly for the public handleFolderCreate /
 * handleFolderDelete.
 */
import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { TFile, TFolder } from "obsidian";
import type { EngramApi } from "../src/api";
import { NotesCapGate } from "../src/crdt-op-dispatch";
import { ExplicitFolders } from "../src/explicit-folders";
import { initRemoteLog, rlog } from "../src/remote-log";
import { SyncEngine } from "../src/sync";
import { joinReporter } from "../src/sync-diagnostics";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS } from "../src/types";
import { emptyDisk } from "./helpers/empty-disk";

// --- Minimal API mock (only folder methods are exercised) ---
const mockApi = {
	createFolder: mock().mockResolvedValue({ folder: { name: "", count: 0 } }),
	createFolders: mock().mockResolvedValue({ folders: [], rejected: [] }),
	deleteFolder: mock().mockResolvedValue(undefined),
	listExplicitFolders: mock().mockResolvedValue([]),
	pushNote: mock().mockResolvedValue({ note: {}, chunks_indexed: 1 }),
	getRateLimit: mock().mockResolvedValue(0),
	getManifest: mock().mockResolvedValue(null),
	ping: mock().mockResolvedValue({ ok: true }),
} as unknown as EngramApi;

class MemoryAdapter {
	files = new Map<string, string>();
	read(path: string): Promise<string> {
		if (!this.files.has(path)) return Promise.reject(new Error("ENOENT"));
		return Promise.resolve(this.files.get(path) as string);
	}
	write(path: string, data: string): Promise<void> {
		this.files.set(path, data);
		return Promise.resolve();
	}
}

const mockApp = {
	vault: {
		configDir: ".obsidian",
		adapter: emptyDisk,
		getAbstractFileByPath: mock().mockReturnValue(null),
		createFolder: mock().mockResolvedValue(undefined),
	},
	fileManager: {
		trashFile: mock().mockResolvedValue(undefined),
	},
} as any;

const mockSaveData = mock().mockResolvedValue(undefined);

const activeEngines: SyncEngine[] = [];

async function createEngine(): Promise<{ engine: SyncEngine; explicit: ExplicitFolders }> {
	const engine = new SyncEngine(
		mockApp,
		mockApi,
		{ ...DEFAULT_SETTINGS, debounceMs: 10 },
		mockSaveData,
	);
	engine.setReady();
	const explicit = new ExplicitFolders(new MemoryAdapter(), "f.json");
	await explicit.load();
	engine.explicitFolders = explicit;
	activeEngines.push(engine);
	return { engine, explicit };
}

beforeEach(() => {
	jest.clearAllMocks();
	mockApp.vault.getAbstractFileByPath.mockReset().mockReturnValue(null);
	mockApp.fileManager.trashFile.mockReset().mockResolvedValue(undefined);
	mockApp.vault.createFolder.mockReset().mockResolvedValue(undefined);
	(mockApi.createFolder as jest.Mock)
		.mockReset()
		.mockResolvedValue({ folder: { name: "", count: 0 } });
	(mockApi.createFolders as jest.Mock)
		.mockReset()
		.mockResolvedValue({ folders: [], rejected: [] });
	(mockApi.deleteFolder as jest.Mock).mockReset().mockResolvedValue(undefined);
	(mockApi.listExplicitFolders as jest.Mock).mockReset().mockResolvedValue([]);
});

afterEach(() => {
	for (const engine of activeEngines) {
		engine.destroy();
	}
	activeEngines.length = 0;
});

// ---------------------------------------------------------------------------
// removeEmptyFolders exemption
// ---------------------------------------------------------------------------

describe("SyncEngine.removeEmptyFolders explicit-folder exemption", () => {
	test("stops walking up at an explicit folder", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Keeper");

		const keeper = new TFolder("Keeper", []);
		mockApp.vault.getAbstractFileByPath.mockImplementation((path: string) =>
			path === "Keeper" ? keeper : null,
		);

		const removeEmptyFolders = (
			engine as unknown as { removeEmptyFolders(p: string): Promise<void> }
		).removeEmptyFolders.bind(engine);

		await removeEmptyFolders("Keeper/a.md");

		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
	});

	test("removes a non-explicit empty folder", async () => {
		const { engine } = await createEngine();

		const empty = new TFolder("Doomed", []);
		mockApp.vault.getAbstractFileByPath.mockImplementation((path: string) =>
			path === "Doomed" ? empty : null,
		);

		const removeEmptyFolders = (
			engine as unknown as { removeEmptyFolders(p: string): Promise<void> }
		).removeEmptyFolders.bind(engine);

		await removeEmptyFolders("Doomed/a.md");

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(empty);
	});
});

// ---------------------------------------------------------------------------
// handleFolderCreate
// ---------------------------------------------------------------------------

describe("SyncEngine.handleFolderCreate", () => {
	test("POSTs /folders and records in the explicit set", async () => {
		const { engine, explicit } = await createEngine();
		const folder = new TFolder("Projects/New", []);

		await engine.handleFolderCreate(folder);

		expect(mockApi.createFolder).toHaveBeenCalledWith("Projects/New");
		expect(explicit.has("Projects/New")).toBe(true);
	});

	test("is idempotent client-side — skips folders already in the set", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Known");

		await engine.handleFolderCreate(new TFolder("Known", []));

		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});

	test("skips always-ignored paths (.obsidian, .trash)", async () => {
		const { engine, explicit } = await createEngine();

		await engine.handleFolderCreate(new TFolder(".obsidian/plugins/foo", []));
		await engine.handleFolderCreate(new TFolder(".trash/old", []));

		expect(mockApi.createFolder).not.toHaveBeenCalled();
		expect(explicit.has(".obsidian/plugins/foo")).toBe(false);
	});

	test("non-fatal on server error — folder stays on disk, not recorded", async () => {
		const { engine, explicit } = await createEngine();
		(mockApi.createFolder as jest.Mock).mockRejectedValueOnce({ status: 500 });

		await expect(
			engine.handleFolderCreate(new TFolder("Brittle", [])),
		).resolves.toBeUndefined();
		expect(explicit.has("Brittle")).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// handleFolderDelete
// ---------------------------------------------------------------------------

describe("SyncEngine.handleFolderDelete", () => {
	test("DELETEs and drops from the set for known folders", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Known");

		await engine.handleFolderDelete(new TFolder("Known", []));

		expect(mockApi.deleteFolder).toHaveBeenCalledWith("Known");
		expect(explicit.has("Known")).toBe(false);
	});

	test("is a no-op for folders the server never knew about", async () => {
		const { engine } = await createEngine();

		await engine.handleFolderDelete(new TFolder("Unknown", []));

		expect(mockApi.deleteFolder).not.toHaveBeenCalled();
	});

	test("still drops from the set when the server call fails", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Brittle");
		(mockApi.deleteFolder as jest.Mock).mockRejectedValueOnce({ status: 500 });

		await engine.handleFolderDelete(new TFolder("Brittle", []));

		// Local set is the source of truth post-delete — the server marker
		// either succeeded or will be cleaned up on the next pull.
		expect(explicit.has("Brittle")).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// resyncFolders removal reconcile — a folder deleted on another device (web)
// must be trashed locally, not just dropped from the tracked set.
// ---------------------------------------------------------------------------

describe("SyncEngine.resyncFolders removal reconcile", () => {
	test("trashes an explicit folder the server no longer lists", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Keep");
		await explicit.add("Gone");

		// Server now lists only Keep — Gone was deleted on another device.
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["Keep"]);

		const gone = new TFolder("Gone", []);
		const keep = new TFolder("Keep", []);
		mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
			p === "Gone" ? gone : p === "Keep" ? keep : null,
		);

		await engine.resyncFolders();

		expect(mockApp.fileManager.trashFile).toHaveBeenCalledWith(gone);
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalledWith(keep);
		expect(explicit.has("Gone")).toBe(false);
	});

	test("does NOT echo a DELETE /folders when the trash fires the vault delete event mid-reconcile", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Gone");

		// Server dropped Gone; it exists on disk as an empty folder.
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce([]);
		const gone = new TFolder("Gone", []);
		mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
			p === "Gone" ? gone : null,
		);

		// Obsidian dispatches vault.on("delete") while trashFile runs; that routes
		// to handleFolderDelete. If Gone is still in the explicit set at that
		// moment it echoes a real DELETE /folders to the server (the folder-level
		// twin of the test_86 wipe echo). The reconcile must drop Gone from the
		// set BEFORE trashing so the echo is suppressed.
		(mockApp.fileManager.trashFile as jest.Mock).mockImplementationOnce(async () => {
			await engine.handleFolderDelete(gone);
		});

		await engine.resyncFolders();

		expect(mockApi.deleteFolder).not.toHaveBeenCalled();
	});

	test("does NOT trash a server-removed folder that still holds children", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Busy");
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce([]);

		const busy = new TFolder("Busy", [new TFile("Busy/note.md")]);
		mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
			p === "Busy" ? busy : null,
		);

		await engine.resyncFolders();

		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
	});

	test("never trashes an ignored folder even if it drops off the list", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add(".obsidian/snippets");
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce([]);

		const ignored = new TFolder(".obsidian/snippets", []);
		mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
			p === ".obsidian/snippets" ? ignored : null,
		);

		await engine.resyncFolders();

		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// seedEmptyFolders — first-sync seeding of folders the server can't derive
// ---------------------------------------------------------------------------
//
// The server only learns a folder exists when a note is pushed into it (or an
// explicit marker is POSTed). A folder whose entire subtree holds NO syncable
// file — truly empty, or containing only non-syncable types (.txt, .excalidraw)
// — would therefore never appear in the web UI after a first sync. seedEmptyFolders
// walks the local vault and POSTs a marker for exactly those folders.

describe("SyncEngine.seedEmptyFolders", () => {
	/** Point the engine's folder enumeration at a fixed tree. */
	function setVaultFolders(folders: TFolder[]) {
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(folders);
	}

	test("seeds a truly-empty folder", async () => {
		const { engine, explicit } = await createEngine();
		setVaultFolders([new TFolder("EmptyDir", [])]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).toHaveBeenCalledWith("EmptyDir");
		expect(explicit.has("EmptyDir")).toBe(true);
	});

	// 56k folders of a dependency tree were seeded this way (prod 2026-12-23).
	test("does NOT seed a folder containing only non-syncable files (.txt)", async () => {
		const { engine } = await createEngine();
		const onlyTxt = new TFolder("OnlyTxt", [new TFile("OnlyTxt/a.txt")]);
		setVaultFolders([onlyTxt]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});

	test("does NOT seed a folder containing a syncable note", async () => {
		const { engine } = await createEngine();
		const withNote = new TFolder("WithNote", [new TFile("WithNote/n.md")]);
		setVaultFolders([withNote]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).not.toHaveBeenCalledWith("WithNote");
	});

	test("does NOT seed an ancestor whose syncable file is nested deeper", async () => {
		const { engine } = await createEngine();
		// Parent -> Child -> n.md. The note creates folder Parent/Child server-side;
		// Parent appears via the SPA's ancestor synthesis. No marker needed for either.
		const child = new TFolder("Parent/Child", [new TFile("Parent/Child/n.md")]);
		const parent = new TFolder("Parent", [child]);
		setVaultFolders([parent, child]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});

	test("skips ignored folders and the vault root", async () => {
		const { engine } = await createEngine();
		setVaultFolders([
			new TFolder("/", []),
			new TFolder("", []),
			new TFolder(".obsidian/plugins/foo", []),
			new TFolder(".trash/old", []),
		]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});

	test("skips folders already in the explicit set (idempotent)", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Known");
		setVaultFolders([new TFolder("Known", [])]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});

	test("non-fatal on server error: not recorded, sent again next pass", async () => {
		const { engine, explicit } = await createEngine();
		// Two folders go out as one batch, so they fail together.
		(mockApi.createFolders as jest.Mock).mockRejectedValueOnce({ status: 500 });
		setVaultFolders([new TFolder("Brittle", []), new TFolder("Fine", [])]);

		await expect(engine.seedEmptyFolders()).resolves.toBeUndefined();
		expect(explicit.has("Brittle")).toBe(false);
		expect(explicit.has("Fine")).toBe(false);
		await engine.seedEmptyFolders();
		expect(explicit.all().sort()).toEqual(["Brittle", "Fine"]);
	});

	test("does NOT seed a folder whose only note is ignored", async () => {
		const { engine } = await createEngine();
		// It holds a file, so it is not empty; a marker would show the web an
		// empty folder the user knows is not.
		(engine as unknown as { ignoredFiles: Set<string> }).ignoredFiles.add("Foo/skip.md");
		setVaultFolders([new TFolder("Foo", [new TFile("Foo/skip.md")])]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});
});

// File-export hint so the test runner sees this file. Tests also serve as
// documentation of the engine's folder contract.
test("module loaded", () => {
	expect(TFile).toBeDefined();
});

// ---------------------------------------------------------------------------
// Mobile incident 2026-11-16: 429 hammering + failed delete resurrecting
// ---------------------------------------------------------------------------

describe("seedEmptyFolders rate limiting", () => {
	const rateLimited = () =>
		Object.assign(new Error("Request failed, status 429"), {
			status: 429,
			headers: { "Retry-After": "30" },
		});

	test("a 429 stops the pass and the next pass waits out the cooldown", async () => {
		const { engine } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([
			new TFolder("A", []),
			new TFolder("B", []),
			new TFolder("C", []),
		]);
		(mockApi.createFolders as jest.Mock).mockReset().mockRejectedValue(rateLimited());

		await engine.seedEmptyFolders();
		expect(mockApi.createFolders).toHaveBeenCalledTimes(1); // one batch for all 3
		await engine.seedEmptyFolders(); // next catch-up pass, immediately
		expect(mockApi.createFolders).toHaveBeenCalledTimes(1); // still cooling down
		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});
});

describe("syncExplicitFolders vs a failed local folder delete", () => {
	test("does not recreate a folder whose server delete failed; retries the delete", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Gone");
		(mockApi.deleteFolder as jest.Mock)
			.mockReset()
			.mockRejectedValueOnce(new Error("Request timed out after 15000ms"))
			.mockResolvedValue(undefined);
		await engine.handleFolderDelete({ path: "Gone" });
		// server never processed the delete, so it still lists the marker
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValue(["Gone"]);
		mockApp.vault.createFolder.mockClear();

		await engine.resyncFolders();

		expect(mockApp.vault.createFolder).not.toHaveBeenCalledWith("Gone");
		expect(mockApi.deleteFolder).toHaveBeenCalledTimes(2);
	});

	test("a server-listed empty/slash-only name never creates a folder", async () => {
		const { engine } = await createEngine();
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValue(["", "/", "ok//sub"]);
		mockApp.vault.createFolder.mockClear();

		await engine.resyncFolders();

		expect(mockApp.vault.createFolder.mock.calls.map((c: any[]) => c[0])).toEqual([
			"ok",
			"ok/sub",
		]);
	});
});

describe("failed-delete and seed-cooldown memory lifecycle", () => {
	async function failDelete(engine: SyncEngine, explicit: ExplicitFolders) {
		await explicit.add("Gone");
		(mockApi.deleteFolder as jest.Mock)
			.mockReset()
			.mockRejectedValueOnce(new Error("Request timed out after 15000ms"))
			.mockResolvedValue(undefined);
		await engine.handleFolderDelete({ path: "Gone" });
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValue(["Gone"]);
	}

	test("recreating the folder locally clears the memory: its marker is not deleted", async () => {
		const { engine, explicit } = await createEngine();
		await failDelete(engine, explicit);
		await engine.handleFolderCreate({ path: "Gone" });
		mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
			p === "Gone" ? new TFolder("Gone", []) : null,
		);
		await engine.resyncFolders();
		expect(mockApi.deleteFolder).toHaveBeenCalledTimes(1); // only the failed one
	});

	test("renaming a folder onto the path clears the memory", async () => {
		const { engine, explicit } = await createEngine();
		await failDelete(engine, explicit);
		await engine.handleRename(new TFolder("Gone", []), "Old");
		mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
			p === "Gone" ? new TFolder("Gone", []) : null,
		);
		await engine.resyncFolders();
		expect(mockApi.deleteFolder).toHaveBeenCalledTimes(1);
	});

	test("never deletes the marker of a folder that exists on disk", async () => {
		const { engine, explicit } = await createEngine();
		await failDelete(engine, explicit);
		mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
			p === "Gone" ? new TFolder("Gone", []) : null,
		);
		await engine.resyncFolders();
		expect(mockApi.deleteFolder).toHaveBeenCalledTimes(1);
	});

	test("a vault switch forgets failed deletes", async () => {
		const { engine, explicit } = await createEngine();
		await failDelete(engine, explicit);
		await engine.resetForVaultChange();
		await engine.resyncFolders();
		expect(mockApi.deleteFolder).toHaveBeenCalledTimes(1);
	});

	test("a vault switch ends the seed cooldown", async () => {
		const { engine } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([new TFolder("A", [])]);
		(mockApi.createFolder as jest.Mock)
			.mockReset()
			.mockRejectedValueOnce(Object.assign(new Error("429"), { status: 429 }))
			.mockResolvedValue({});
		await engine.seedEmptyFolders();
		await engine.resetForVaultChange();
		await engine.seedEmptyFolders();
		expect(mockApi.createFolder).toHaveBeenCalledTimes(2);
	});
});

// ---------------------------------------------------------------------------
// Always-on outcome lines (Loki-diagnosable mobile reports)
// ---------------------------------------------------------------------------

describe("forced diagnostics from the engine", () => {
	let lines: string[] = [];
	beforeEach(() => {
		lines = [];
		initRemoteLog().configure(
			async (entries) => {
				lines.push(...entries.map((e) => e.message));
			},
			"1.0.0",
			"mobile",
		);
	});
	const shipped = async () => {
		await rlog().flush();
		return lines;
	};

	test("a folder rename is logged with counts, never the path", async () => {
		const { engine } = await createEngine();
		await engine.handleRename(
			new TFolder("Projects/New", [new TFile("Projects/New/a.md")]),
			"Projects/Old",
		);
		(engine as any).folderRenames.clear();
		expect(await shipped()).toContain(
			"folder_renamed children=1 descendants=0 same_parent=true depth_from=2 depth_to=2",
		);
	});

	test("a 429 on folder seeding logs the cooldown and what the server asked", async () => {
		const { engine } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([new TFolder("A", [])]);
		(mockApi.createFolder as jest.Mock).mockReset().mockRejectedValue(
			Object.assign(new Error("Request failed, status 429"), {
				status: 429,
				headers: { "Retry-After": "30" },
			}),
		);
		await engine.seedEmptyFolders();
		// The wait honours Retry-After plus up to 20% jitter (rateLimitWaitMs).
		const line = (await shipped()).find((l) => l.startsWith("rate_limited reason=folder_seed"));
		const m = line?.match(
			/^rate_limited reason=folder_seed streak=1 wait_s=(\d+) retry_after_s=30$/,
		);
		expect(m).not.toBeNull();
		expect(Number(m![1])).toBeGreaterThanOrEqual(30);
		expect(Number(m![1])).toBeLessThanOrEqual(36);
	});

	test("a failed folder delete logs status and how many are pending", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Gone");
		(mockApi.deleteFolder as jest.Mock).mockReset().mockRejectedValue({ status: 504 });
		await engine.handleFolderDelete({ path: "Gone" });
		expect(await shipped()).toContain("folder_delete_failed pending=1 status=504");
	});

	test("gate transitions log once per change with their reason", async () => {
		const { engine } = await createEngine();
		engine.setSyncBlocked(true, "vault_switch");
		engine.setSyncBlocked(true, "vault_switch"); // no change, no line
		engine.setSyncBlocked(false, "user_accepted");
		const gate = (await shipped()).filter((l) => l.startsWith("sync_gate_"));
		expect(gate).toEqual([
			"sync_gate_closed reason=vault_switch",
			expect.stringMatching(/^sync_gate_open reason=user_accepted waited_s=\d+$/),
		] as string[]);
	});

	test("a folder delete that stays failed logs ONCE across N pull cycles, and once when it clears", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Gone");
		(mockApi.deleteFolder as jest.Mock).mockReset().mockRejectedValue({ status: 504 });
		await engine.handleFolderDelete({ path: "Gone" });
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValue(["Gone"]);
		for (let i = 0; i < 5; i++) await engine.resyncFolders(); // retries keep failing
		let out = (await shipped()).filter((l) => l.startsWith("folder_delete_"));
		expect(out).toEqual(["folder_delete_failed pending=1 status=504"]);
		(mockApi.deleteFolder as jest.Mock).mockReset().mockResolvedValue(undefined);
		await engine.resyncFolders();
		await engine.resyncFolders();
		out = (await shipped()).filter((l) => l.startsWith("folder_delete_"));
		expect(out).toEqual([
			"folder_delete_failed pending=1 status=504",
			"folder_delete_cleared pending=0",
		]);
	});

	test("folder seeding logs the 429 once per streak, not once per 429", async () => {
		const { engine } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([new TFolder("A", [])]);
		(mockApi.createFolder as jest.Mock)
			.mockReset()
			.mockRejectedValue(
				Object.assign(new Error("429"), { status: 429, headers: { "Retry-After": "1" } }),
			);
		const clock = { now: 1_000_000 };
		(engine as any).time = { ...(engine as any).time, now: () => clock.now };
		for (let i = 0; i < 6; i++) {
			await engine.seedEmptyFolders();
			clock.now += 60_000; // cooldown elapsed, 429 again
		}
		expect((await shipped()).filter((l) => l.startsWith("rate_limited"))).toHaveLength(1);
		(mockApi.createFolder as jest.Mock).mockReset().mockResolvedValue({});
		await engine.seedEmptyFolders();
		expect((await shipped()).filter((l) => l.startsWith("rate_limit_cleared"))).toHaveLength(1);
	});

	test("destroy flushes a pending rename line and leaves no live timer", async () => {
		const clock = new ManualTimeProvider();
		const engine = new SyncEngine(
			mockApp,
			mockApi,
			{ ...DEFAULT_SETTINGS, debounceMs: 10 },
			mockSaveData,
			clock,
		);
		engine.setReady();
		await engine.handleRename(new TFolder("B", []), "A");
		expect(await shipped()).toHaveLength(0); // still inside the burst window
		engine.destroy();
		expect((await shipped()).filter((l) => l.startsWith("folder_renamed"))).toHaveLength(1);
		expect((clock as any).pending.size).toBe(0);
	});

	test("a vault switch flushes a pending rename line", async () => {
		const clock = new ManualTimeProvider();
		const engine = new SyncEngine(
			mockApp,
			mockApi,
			{ ...DEFAULT_SETTINGS, debounceMs: 10 },
			mockSaveData,
			clock,
		);
		engine.setReady();
		activeEngines.push(engine);
		await engine.handleRename(new TFolder("B", []), "A");
		await engine.resetForVaultChange();
		expect((await shipped()).filter((l) => l.startsWith("folder_renamed"))).toHaveLength(1);
	});

	test("a trailing-slash delete and a clean-path re-create address the SAME failed-delete entry", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("A/b/");
		(mockApi.deleteFolder as jest.Mock).mockReset().mockRejectedValue({ status: 504 });
		await engine.handleFolderDelete({ path: "A/b/" });
		expect((engine as any).failedFolderDeletes.has("A/b")).toBe(true);
		await engine.handleFolderCreate({ path: "A/b" }); // user re-makes it
		expect((engine as any).failedFolderDeletes.size).toBe(0);
	});

	test("a vault switch and destroy reset the join reporter", async () => {
		const { engine } = await createEngine();
		// min differs only so the logger's identical-line collapse does not hide a re-log.
		joinReporter.rejected("plan_limit", 1);
		await engine.resetForVaultChange();
		joinReporter.rejected("plan_limit", 2); // logs again only if the session was reset
		engine.destroy();
		joinReporter.rejected("plan_limit", 3);
		const rejected = (await shipped()).filter((l) => l.startsWith("crdt_join_rejected"));
		expect(rejected).toHaveLength(3);
	});
});

// ---------------------------------------------------------------------------
// folders.batch rename (folder_ops off: a web or MCP folder rename). The old
// folder's only content is an explicit empty subfolder; the batch must leave
// no empty old folder behind (same mechanism as folder_changed,
// docs/context/folder-move-follow-race-empty-old-folder.md).
// ---------------------------------------------------------------------------

/** A stateful disk: createFolder adds, trashFile removes from the parent. */
function statefulDisk(paths: string[]): Map<string, TFolder> {
	const disk = new Map<string, TFolder>();
	const mk = (path: string) => {
		const f = new TFolder(path, []);
		disk.set(path, f);
		const i = path.lastIndexOf("/");
		if (i > 0) disk.get(path.slice(0, i))?.children.push(f);
		return f;
	};
	for (const p of paths) mk(p);
	mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) => disk.get(p) ?? null);
	mockApp.vault.createFolder.mockImplementation(async (p: string) => {
		mk(p);
	});
	(mockApp.fileManager.trashFile as jest.Mock).mockImplementation(async (f: TFolder) => {
		disk.delete(f.path);
		const parent = disk.get(f.path.slice(0, f.path.lastIndexOf("/")));
		if (parent) parent.children = parent.children.filter((c) => c !== f);
	});
	return disk;
}

describe("SyncEngine.resyncFolders folders.batch rename", () => {
	test.each([
		["implicit", false],
		["explicit", true],
	])("removes the emptied old folder (%s parent)", async (_label, parentExplicit) => {
		const { engine, explicit } = await createEngine();
		if (parentExplicit) await explicit.add("AR6");
		await explicit.add("AR6/sub");
		const disk = statefulDisk(["AR6", "AR6/sub"]);

		const listed = parentExplicit ? ["A2R6", "A2R6/sub"] : ["A2R6/sub"];
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(listed);

		await engine.resyncFolders({ op: "rename", from: "AR6", folder: "A2R6" });

		expect(disk.has("A2R6/sub")).toBe(true);
		expect(disk.has("AR6/sub")).toBe(false);
		expect(disk.has("AR6")).toBe(false);
		expect(mockApi.deleteFolder).not.toHaveBeenCalled();
	});

	// A late or out-of-order batch (AR6 renamed to A2R6 and back): the fresh
	// server list still names AR6/sub, so it is the authority and nothing
	// under AR6 is left.
	test("keeps an old folder the fresh server list still names", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("AR6/sub");
		const disk = statefulDisk(["AR6", "AR6/sub"]);
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["AR6/sub"]);

		await engine.resyncFolders({ op: "rename", from: "AR6", folder: "A2R6" });

		expect(disk.has("AR6/sub")).toBe(true);
		expect(explicit.has("AR6/sub")).toBe(true);
	});

	test("case-only rename leaves nothing", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("AR6/sub");
		// A case-insensitive disk still answers the old name.
		const disk = statefulDisk(["Ar6", "Ar6/sub"]);
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["AR6/sub"]);

		await engine.resyncFolders({ op: "rename", from: "Ar6", folder: "AR6" });

		expect(disk.has("Ar6")).toBe(true);
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalledWith(disk.get("Ar6"));
	});

	test("own rename echo: old folder already gone, nothing left", async () => {
		const { engine } = await createEngine();
		const disk = statefulDisk(["A2R6", "A2R6/sub"]);
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["A2R6/sub"]);

		await engine.resyncFolders({ op: "rename", from: "AR6", folder: "A2R6" });

		expect(disk.has("A2R6/sub")).toBe(true);
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
		// No moved-away mark for a folder that is not on disk: a later explicit
		// AR6 would otherwise be trashed once empty.
		expect((engine as unknown as { isMovedAway(f: string): boolean }).isMovedAway("AR6")).toBe(
			false,
		);
	});

	test.each(["create", "delete", "move"])("op %s leaves nothing", async (op) => {
		const { engine, explicit } = await createEngine();
		await explicit.add("AR6");
		const disk = statefulDisk(["AR6"]);
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["AR6", "A2R6"]);

		await engine.resyncFolders({ op, from: "AR6", folder: "A2R6" });

		expect(disk.has("AR6")).toBe(true);
	});

	test("an old folder that still holds a note stays", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("AR6/sub");
		const disk = statefulDisk(["AR6", "AR6/sub"]);
		disk.get("AR6")?.children.push(new TFile("AR6/note.md"));
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["A2R6/sub"]);

		await engine.resyncFolders({ op: "rename", from: "AR6", folder: "A2R6" });

		expect(disk.has("AR6")).toBe(true);
		expect(disk.has("A2R6/sub")).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// Local folder rename with folder_ops OFF (R3): the explicit-folder markers
// move with the folder (create at the new path, delete the old marker), or
// the server keeps the old explicit folder and every device re-creates it.
// ---------------------------------------------------------------------------

describe("local folder rename moves explicit markers (folder_ops off)", () => {
	const created = () => [
		...(mockApi.createFolder as jest.Mock).mock.calls.map((c: any[]) => c[0]),
		...(mockApi.createFolders as jest.Mock).mock.calls.flatMap((c: any[]) => c[0]),
	];
	const deleted = () => (mockApi.deleteFolder as jest.Mock).mock.calls.map((c: any[]) => c[0]);

	test("rename of an explicit folder moves it and its explicit children", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("A/T1");
		await explicit.add("A/T1/sub");
		statefulDisk(["A", "A/T2", "A/T2/sub"]);

		await engine.handleRename(new TFolder("A/T2", []), "A/T1");

		expect(created().sort()).toEqual(["A/T2", "A/T2/sub"]);
		expect(deleted().sort()).toEqual(["A/T1", "A/T1/sub"]);
		expect(explicit.all().sort()).toEqual(["A/T2", "A/T2/sub"]);
	});

	test("the per-descendant folder event sends nothing twice", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("A/T1");
		await explicit.add("A/T1/sub");
		statefulDisk(["A", "A/T2", "A/T2/sub"]);

		await Promise.all([
			engine.handleRename(new TFolder("A/T2/sub", []), "A/T1/sub"),
			engine.handleRename(new TFolder("A/T2", []), "A/T1"),
		]);

		expect(created().sort()).toEqual(["A/T2", "A/T2/sub"]);
		expect(deleted().sort()).toEqual(["A/T1", "A/T1/sub"]);
		expect(explicit.all().sort()).toEqual(["A/T2", "A/T2/sub"]);
	});

	test("rename of a non-explicit folder moves its explicit child", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("P/kid");
		statefulDisk(["Q", "Q/kid"]);

		await engine.handleRename(new TFolder("Q", []), "P");

		expect(created()).toEqual(["Q/kid"]);
		expect(deleted()).toEqual(["P/kid"]);
		expect(explicit.all()).toEqual(["Q/kid"]);
	});

	test("case-only rename moves the marker to the new case", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("A/T1");
		statefulDisk(["A", "A/t1"]);

		await engine.handleRename(new TFolder("A/t1", []), "A/T1");

		expect(created()).toEqual(["A/t1"]);
		expect(deleted()).toEqual(["A/T1"]);
		expect(explicit.all()).toEqual(["A/t1"]);
	});

	test("offline rename is applied once on reconnect, no duplicates", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("A/T1");
		await explicit.add("A/T1/sub");
		const disk = statefulDisk(["A", "A/T2", "A/T2/sub"]);
		const offline = Object.assign(new Error("net::ERR_INTERNET_DISCONNECTED"), {});
		(mockApi.createFolder as jest.Mock).mockReset().mockRejectedValue(offline);
		(mockApi.createFolders as jest.Mock).mockReset().mockRejectedValue(offline);
		(mockApi.deleteFolder as jest.Mock).mockReset().mockRejectedValue(offline);

		await engine.handleRename(new TFolder("A/T2", []), "A/T1");

		// Back online: the server still lists the old markers.
		(mockApi.createFolder as jest.Mock).mockReset().mockResolvedValue({});
		(mockApi.createFolders as jest.Mock).mockReset().mockResolvedValue({});
		(mockApi.deleteFolder as jest.Mock).mockReset().mockResolvedValue(undefined);
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["A/T1", "A/T1/sub"]);
		await engine.resyncFolders();
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValue(["A/T2", "A/T2/sub"]);
		await engine.resyncFolders();

		expect(created().sort()).toEqual(["A/T2", "A/T2/sub"]);
		expect(deleted().sort()).toEqual(["A/T1", "A/T1/sub"]);
		expect(explicit.all().sort()).toEqual(["A/T2", "A/T2/sub"]);
		// The old folder was never re-created on disk.
		expect(disk.has("A/T1")).toBe(false);
		expect(disk.has("A/T2/sub")).toBe(true);
	});

	test("a failed create keeps the old marker until the new one lands", async () => {
		// Create refused (5xx or rate limited) while the delete gets through:
		// deleting the old marker then would leave the server with neither, and
		// every peer trashes the folder until the create is retried.
		const { engine, explicit } = await createEngine();
		await explicit.add("A/T1");
		const disk = statefulDisk(["A", "A/T2"]);
		const busy = Object.assign(new Error("Request failed, status 503"), { status: 503 });
		(mockApi.createFolder as jest.Mock).mockReset().mockRejectedValue(busy);

		await engine.handleRename(new TFolder("A/T2", []), "A/T1");

		expect(deleted()).toEqual([]);

		// Next good poll: the server still lists the old marker; the create
		// lands first, then the old marker goes, and A/T1 is never re-made.
		(mockApi.createFolder as jest.Mock).mockReset().mockResolvedValue({});
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["A/T1"]);
		await engine.resyncFolders();

		expect(created()).toEqual(["A/T2"]);
		expect(deleted()).toEqual(["A/T1"]);
		expect(explicit.all()).toEqual(["A/T2"]);
		expect(disk.has("A/T1")).toBe(false);
	});

	test("a subtree's new markers go in one create call", async () => {
		// The create budget is 120 calls a minute per user: one call per marker
		// fails a big subtree part way through.
		const { engine, explicit } = await createEngine();
		for (const p of ["A/T1", "A/T1/a", "A/T1/b"]) await explicit.add(p);
		statefulDisk(["A", "A/T2", "A/T2/a", "A/T2/b"]);

		await engine.handleRename(new TFolder("A/T2", []), "A/T1");

		expect(mockApi.createFolders).toHaveBeenCalledTimes(1);
		expect(mockApi.createFolder).not.toHaveBeenCalled();
		expect(created().sort()).toEqual(["A/T2", "A/T2/a", "A/T2/b"]);
		expect(explicit.all().sort()).toEqual(["A/T2", "A/T2/a", "A/T2/b"]);
	});

	test("a batch input the server rejects is not tracked as landed", async () => {
		// `POST /folders/batch` answers 201 but lists inputs it stored nothing
		// for in `rejected`: tracking one would make the next poll trash it.
		const { engine, explicit } = await createEngine();
		for (const p of ["A/T1", "A/T1/a"]) await explicit.add(p);
		statefulDisk(["A", "A/T2", "A/T2/a"]);
		(mockApi.createFolders as jest.Mock).mockReset().mockResolvedValue({
			folders: [{ input: "A/T2", name: "A/T2", count: 0 }],
			rejected: ["A/T2/a"],
		});

		await engine.handleRename(new TFolder("A/T2", []), "A/T1");

		expect(explicit.all()).toEqual(["A/T2"]);
		expect(deleted()).toEqual(["A/T1"]);
	});

	test("a 422 create is terminal: no retry, old marker goes next poll", async () => {
		// The server refuses the name for good (it sanitizes to nothing):
		// retrying every poll would keep the old marker on every device forever.
		const { engine, explicit } = await createEngine();
		await explicit.add("A/T1");
		statefulDisk(["A", "A/T2"]);
		const invalid = Object.assign(new Error("Request failed, status 422"), { status: 422 });
		(mockApi.createFolder as jest.Mock).mockReset().mockRejectedValue(invalid);

		await engine.handleRename(new TFolder("A/T2", []), "A/T1");
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["A/T1"]);
		await engine.resyncFolders();

		expect(mockApi.createFolder).toHaveBeenCalledTimes(1);
		expect(deleted()).toEqual(["A/T1"]);
	});

	test("folder_ops ON: the folder op owns it, no marker calls", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("A/T1");
		await engine.setFolderOpsEnabled(true);
		statefulDisk(["A", "A/T2"]);

		await engine.handleRename(new TFolder("A/T2", []), "A/T1");

		expect(created()).toEqual([]);
		expect(deleted()).toEqual([]);
		expect(explicit.all()).toEqual(["A/T1"]);
	});
});

// ---------------------------------------------------------------------------
// Server cascade rename the device missed (R1): the re-poll drops a nested
// explicit chain; every empty one must go, and nothing is re-seeded.
// ---------------------------------------------------------------------------

describe("dropped explicit folders after a missed rename", () => {
	test("a dropped nested chain is trashed whole, not just the deepest", async () => {
		const { engine, explicit } = await createEngine();
		for (const p of ["M", "M/D", "M/D/s"]) await explicit.add(p);
		const disk = statefulDisk(["M", "M/D", "M/D/s"]);
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce([]);

		await engine.resyncFolders();

		expect(disk.has("M/D/s")).toBe(false);
		expect(disk.has("M/D")).toBe(false);
		expect(disk.has("M")).toBe(false);
		expect(mockApi.deleteFolder).not.toHaveBeenCalled();
	});

	test("a failed refetch on a rename batch leaves the old folder after the next good poll", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("AR6/sub");
		const disk = statefulDisk(["AR6", "AR6/sub"]);
		(mockApi.listExplicitFolders as jest.Mock).mockRejectedValueOnce(new Error("timeout"));

		await engine.resyncFolders({ op: "rename", from: "AR6", folder: "A2R6" });
		expect(disk.has("AR6")).toBe(true);

		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["A2R6/sub"]);
		await engine.resyncFolders();

		expect(disk.has("AR6")).toBe(false);
		expect(disk.has("A2R6/sub")).toBe(true);
	});

	test("seed skips a folder the server just dropped", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Kept");
		// Still holds a non-syncable file, so the trash pass keeps it on disk.
		const disk = statefulDisk(["Kept"]);
		const kept = disk.get("Kept") as TFolder;
		kept.children.push(new TFile("Kept/a.txt"));
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce([]);
		await engine.resyncFolders();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([kept]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// A poll whose list predates this device's own marker write (folder_ops off).
// Staging R3/C1/H: NEW renamed an explicit folder H -> H2; the H2 create's
// folders.batch broadcast started a poll that fetched the list before the H
// delete landed, re-made an empty H on disk, and the seed pass then pushed H
// back as explicit (the original row revived on every device).
// ---------------------------------------------------------------------------

describe("explicit-list poll older than this device's own folder write", () => {
	function deferred<T>() {
		let resolve!: (v: T) => void;
		const promise = new Promise<T>((r) => {
			resolve = r;
		});
		return { promise, resolve };
	}
	async function until(cond: () => boolean): Promise<void> {
		for (let i = 0; i < 200 && !cond(); i++) await Promise.resolve();
		expect(cond()).toBe(true);
	}
	/** Disk after Obsidian's rename, `withNote` folders holding one note. */
	function diskAfterRename(paths: string[], withNote: string[]) {
		const disk = statefulDisk(paths);
		for (const p of withNote) disk.get(p)?.children.push(new TFile(`${p}/n.md`));
		mockApp.vault.getAllLoadedFiles = mock().mockImplementation(() => [...disk.values()]);
		return disk;
	}
	const created = () => [
		...(mockApi.createFolder as jest.Mock).mock.calls.map((c: any[]) => c[0]),
		...(mockApi.createFolders as jest.Mock).mock.calls.flatMap((c: any[]) => c[0]),
	];

	test("rename H -> H2: the create's broadcast poll lists H before its delete lands", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("CTL/H");
		const disk = diskAfterRename(["CTL", "CTL/H2"], ["CTL/H2"]);
		const list = deferred<string[]>();
		const del = deferred<void>();
		let broadcastPoll: Promise<void> | undefined;
		// The H2 create lands and the server broadcasts folders.batch.
		(mockApi.createFolder as jest.Mock).mockImplementationOnce(async () => {
			broadcastPoll = engine.resyncFolders({ op: "create", folder: "CTL/H2" });
			return {};
		});
		(mockApi.listExplicitFolders as jest.Mock).mockImplementationOnce(() => list.promise);
		(mockApi.deleteFolder as jest.Mock).mockImplementationOnce(() => del.promise);

		const rename = engine.handleRename(new TFolder("CTL/H2", []), "CTL/H");
		await until(() => (mockApi.deleteFolder as jest.Mock).mock.calls.length === 1);
		// The poll's list was read before the H delete reached the server.
		list.resolve(["CTL/H", "CTL/H2"]);
		await broadcastPoll;
		del.resolve();
		await rename;

		// The delete's own broadcast poll: the server is right.
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["CTL/H2"]);
		await engine.resyncFolders({ op: "delete", folder: "CTL/H" });
		await engine.seedEmptyFolders();

		expect(disk.has("CTL/H")).toBe(false);
		expect(created()).toEqual(["CTL/H2"]);
		expect(explicit.all()).toEqual(["CTL/H2"]);
	});

	test("rename while an older poll is in flight: the new empty folder stays, the old one is not re-made", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("E");
		const disk = diskAfterRename(["E2"], []);
		const list = deferred<string[]>();
		(mockApi.listExplicitFolders as jest.Mock).mockImplementationOnce(() => list.promise);

		const poll = engine.resyncFolders();
		await until(() => (mockApi.listExplicitFolders as jest.Mock).mock.calls.length === 1);
		await engine.handleRename(new TFolder("E2", []), "E");
		list.resolve(["E"]);
		await poll;
		await engine.seedEmptyFolders();

		expect(disk.has("E2")).toBe(true);
		expect(disk.has("E")).toBe(false);
		expect(explicit.all()).toEqual(["E2"]);
		expect(created()).toEqual(["E2"]);

		// A poll that started after both writes landed is the authority again.
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["E2"]);
		await engine.resyncFolders();
		expect(explicit.all()).toEqual(["E2"]);
		expect(disk.has("E")).toBe(false);
	});

	test("nested explicit children: a stale list re-makes none of the old subtree", async () => {
		const { engine, explicit } = await createEngine();
		for (const p of ["A/T1", "A/T1/a", "A/T1/a/b"]) await explicit.add(p);
		const disk = diskAfterRename(["A", "A/T2", "A/T2/a", "A/T2/a/b"], ["A/T2"]);
		const list = deferred<string[]>();
		const dels = deferred<void>();
		let broadcastPoll: Promise<void> | undefined;
		(mockApi.createFolders as jest.Mock).mockImplementationOnce(async () => {
			broadcastPoll = engine.resyncFolders();
			return { folders: [], rejected: [] };
		});
		(mockApi.listExplicitFolders as jest.Mock).mockImplementationOnce(() => list.promise);
		(mockApi.deleteFolder as jest.Mock).mockImplementation(() => dels.promise);

		const rename = engine.handleRename(new TFolder("A/T2", []), "A/T1");
		await until(() => (mockApi.deleteFolder as jest.Mock).mock.calls.length === 1);
		list.resolve(["A/T1", "A/T1/a", "A/T1/a/b", "A/T2", "A/T2/a", "A/T2/a/b"]);
		for (let i = 0; i < 50; i++) await Promise.resolve();
		dels.resolve();
		await Promise.all([broadcastPoll, rename]);
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce([
			"A/T2",
			"A/T2/a",
			"A/T2/a/b",
		]);
		await engine.resyncFolders();
		await engine.seedEmptyFolders();

		for (const p of ["A/T1", "A/T1/a", "A/T1/a/b"]) expect(disk.has(p)).toBe(false);
		expect(created().sort()).toEqual(["A/T2", "A/T2/a", "A/T2/a/b"]);
		expect(explicit.all().sort()).toEqual(["A/T2", "A/T2/a", "A/T2/a/b"]);
	});

	test("offline rename then reconnect: no ghost of the old folder, nothing seeded back", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("CTL/H");
		const disk = diskAfterRename(["CTL", "CTL/H2"], ["CTL/H2"]);
		const offline = new Error("net::ERR_INTERNET_DISCONNECTED");
		(mockApi.createFolder as jest.Mock).mockReset().mockRejectedValue(offline);
		(mockApi.deleteFolder as jest.Mock).mockReset().mockRejectedValue(offline);

		await engine.handleRename(new TFolder("CTL/H2", []), "CTL/H");

		(mockApi.createFolder as jest.Mock).mockReset().mockResolvedValue({});
		(mockApi.deleteFolder as jest.Mock).mockReset().mockResolvedValue(undefined);
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["CTL/H"]);
		await engine.resyncFolders();
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["CTL/H2"]);
		await engine.resyncFolders();
		await engine.seedEmptyFolders();

		expect(disk.has("CTL/H")).toBe(false);
		expect(created()).toEqual(["CTL/H2"]);
		expect(explicit.all()).toEqual(["CTL/H2"]);
	});

	test("a genuine re-create of H after the rename is still uploaded and kept", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("CTL/H");
		const disk = diskAfterRename(["CTL", "CTL/H2"], ["CTL/H2"]);
		const list = deferred<string[]>();
		(mockApi.listExplicitFolders as jest.Mock).mockImplementationOnce(() => list.promise);

		const stalePoll = engine.resyncFolders();
		await until(() => (mockApi.listExplicitFolders as jest.Mock).mock.calls.length === 1);
		await engine.handleRename(new TFolder("CTL/H2", []), "CTL/H");
		// The user makes a new, empty H.
		await mockApp.vault.createFolder("CTL/H");
		await engine.handleFolderCreate({ path: "CTL/H" });
		// The stale list predates both the rename and the re-create.
		list.resolve(["CTL/H"]);
		await stalePoll;

		expect(created()).toEqual(["CTL/H2", "CTL/H"]);
		expect(disk.has("CTL/H")).toBe(true);
		expect(explicit.all().sort()).toEqual(["CTL/H", "CTL/H2"]);

		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["CTL/H", "CTL/H2"]);
		await engine.resyncFolders();
		expect(disk.has("CTL/H")).toBe(true);
		expect(explicit.all().sort()).toEqual(["CTL/H", "CTL/H2"]);
	});

	test("poll fenced before the rename, still applying its list: H is not re-made", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("CTL/H");
		const disk = diskAfterRename(["CTL", "CTL/H2"], ["CTL/H2"]);
		// The poll read its list before the rename and stalls making "A".
		const makeA = deferred<void>();
		const make = mockApp.vault.createFolder.getMockImplementation();
		mockApp.vault.createFolder.mockImplementation(async (p: string) => {
			if (p === "A") await makeA.promise;
			await make?.(p);
		});
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["A", "CTL/H"]);

		const poll = engine.resyncFolders();
		await until(() => mockApp.vault.createFolder.mock.calls.some((c: any[]) => c[0] === "A"));
		await engine.handleRename(new TFolder("CTL/H2", []), "CTL/H");
		makeA.resolve();
		await poll;
		await engine.seedEmptyFolders();

		expect(disk.has("CTL/H")).toBe(false);
		expect(created()).toEqual(["CTL/H2"]);
	});

	/** An offline create of `Off` is owed; the next poll (stale list `[]`)
	 *  retries it, and while that retry is in flight the user makes an empty
	 *  folder `P`, whose create lands first. */
	async function owedCreateRaceWithOwnCreate(engine: SyncEngine) {
		const offline = new Error("net::ERR_INTERNET_DISCONNECTED");
		(mockApi.createFolder as jest.Mock).mockRejectedValueOnce(offline);
		await engine.handleFolderCreate({ path: "Off" });
		(mockApi.createFolder as jest.Mock).mockImplementation(async (p: string) => {
			if (p === "Off") {
				await mockApp.vault.createFolder("P");
				await engine.handleFolderCreate({ path: "P" });
			}
			return {};
		});
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce([]);
		await engine.resyncFolders();
	}

	test("own create landing during the owed-create retry is not trashed by the stale list", async () => {
		const { engine, explicit } = await createEngine();
		const disk = diskAfterRename(["Off"], []);

		await owedCreateRaceWithOwnCreate(engine);

		expect(disk.has("P")).toBe(true);
		expect(explicit.all().sort()).toEqual(["Off", "P"]);
	});

	test("owed-create retry still trashes a folder the server genuinely dropped", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Gone");
		const disk = diskAfterRename(["Off", "Gone"], []);

		await owedCreateRaceWithOwnCreate(engine);

		expect(disk.has("Gone")).toBe(false);
		expect(disk.has("P")).toBe(true);
		expect(explicit.all().sort()).toEqual(["Off", "P"]);
	});

	test("another device re-makes H after the delete landed: a fresh poll re-makes it here", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("CTL/H");
		const disk = diskAfterRename(["CTL", "CTL/H2"], ["CTL/H2"]);

		await engine.handleRename(new TFolder("CTL/H2", []), "CTL/H");
		(mockApi.listExplicitFolders as jest.Mock).mockResolvedValueOnce(["CTL/H", "CTL/H2"]);
		await engine.resyncFolders();

		expect(disk.has("CTL/H")).toBe(true);
		expect(explicit.all().sort()).toEqual(["CTL/H", "CTL/H2"]);
	});
});

// ---------------------------------------------------------------------------
// Prod 2026-12-13: a desktop with ~640 empty folders seeded them with one
// POST /folders each, hit the 429 limit and repeated on every catch-up; each
// create's folders.batch broadcast made every device re-read the explicit
// list. Seeding goes through POST /folders/batch, and broadcast re-reads are
// coalesced.
// ---------------------------------------------------------------------------

describe("bulk empty-folder seeding", () => {
	const N = 640;
	const bulk = (n = N) => Array.from({ length: n }, (_, i) => new TFolder(`Bulk/d${i}`, []));
	const sent = () =>
		(mockApi.createFolders as jest.Mock).mock.calls.flatMap((c: any[]) => c[0] as string[]);
	const status = (s: number, headers?: Record<string, string>) =>
		Object.assign(new Error(`Request failed, status ${s}`), { status: s, headers });

	test("640 empty folders go out as two batch requests, not 640 single POSTs", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk());

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).not.toHaveBeenCalled();
		const sizes = (mockApi.createFolders as jest.Mock).mock.calls.map(
			(c: any[]) => c[0].length,
		);
		expect(sizes).toEqual([500, 140]);
		expect(explicit.all()).toHaveLength(N);
	});

	test("a landed batch prunes the in-flight write map once, not once per folder", async () => {
		const { engine } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk());
		const eng = engine as any;
		const prune = eng.pruneFolderWrites.bind(eng);
		let prunes = 0;
		eng.pruneFolderWrites = () => {
			prunes++;
			prune();
		};

		await engine.seedEmptyFolders();

		// Per folder it walks the whole map: 500 x 500 = 250k steps a batch.
		expect(prunes).toBe(2);
	});

	test("one empty folder still uses the single create (its reply carries the folder chain)", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([new TFolder("Solo", [])]);

		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).toHaveBeenCalledWith("Solo");
		expect(mockApi.createFolders).not.toHaveBeenCalled();
		expect(explicit.has("Solo")).toBe(true);
	});

	test("skip rules still apply to the batch", async () => {
		const { engine, explicit } = await createEngine();
		await explicit.add("Known");
		(engine as any).droppedExplicitFolders.add("Dropped");
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([
			new TFolder("Known", []),
			new TFolder("Dropped", []),
			new TFolder(".obsidian/plugins/x", []),
			new TFolder("WithNote", [new TFile("WithNote/n.md")]),
			new TFolder("E1", []),
			new TFolder("E2", []),
		]);

		await engine.seedEmptyFolders();

		expect(sent().sort()).toEqual(["E1", "E2"]);
	});

	test("folders the server rejects are not recorded; the rest are", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([
			new TFolder("A", []),
			new TFolder("B", []),
			new TFolder("C", []),
		]);
		(mockApi.createFolders as jest.Mock).mockReset().mockResolvedValue({
			folders: [],
			rejected: ["B"],
		});

		await engine.seedEmptyFolders();

		expect(explicit.all().sort()).toEqual(["A", "C"]);
	});

	test("a 429 on the first batch stops the pass and the cooldown holds the next one", async () => {
		const { engine, explicit } = await createEngine();
		const clock = { now: 1_000_000 };
		(engine as any).time = { ...(engine as any).time, now: () => clock.now };
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk());
		(mockApi.createFolders as jest.Mock)
			.mockReset()
			.mockRejectedValueOnce(status(429, { "Retry-After": "30" }))
			.mockResolvedValue({ folders: [], rejected: [] });

		await engine.seedEmptyFolders();
		expect(mockApi.createFolders).toHaveBeenCalledTimes(1); // the 140 wait too
		expect(explicit.all()).toHaveLength(0);
		// A rate-limited seed is retried by the seed cooldown, not by every poll.
		expect((engine as any).failedFolderCreates.size).toBe(0);

		await engine.seedEmptyFolders(); // next catch-up, immediately
		expect(mockApi.createFolders).toHaveBeenCalledTimes(1);

		clock.now += 60_000;
		await engine.seedEmptyFolders();
		expect(mockApi.createFolders).toHaveBeenCalledTimes(3);
		expect(explicit.all()).toHaveLength(N);
		expect(mockApi.createFolder).not.toHaveBeenCalled();
	});

	test("a 429 on the second batch keeps the first batch's folders", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk());
		(mockApi.createFolders as jest.Mock)
			.mockReset()
			.mockResolvedValueOnce({ folders: [], rejected: [] })
			.mockRejectedValueOnce(status(429, { "Retry-After": "30" }));

		await engine.seedEmptyFolders();

		expect(explicit.all()).toHaveLength(500);
		expect((engine as any).folderSeedNotBefore).toBeGreaterThan(0);
	});

	test("a server error on one batch is not fatal: the next batch still goes", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk());
		(mockApi.createFolders as jest.Mock)
			.mockReset()
			.mockRejectedValueOnce(status(500))
			.mockResolvedValue({ folders: [], rejected: [] });

		await engine.seedEmptyFolders();

		expect(mockApi.createFolders).toHaveBeenCalledTimes(2);
		expect(explicit.all()).toHaveLength(140);
	});

	test("an older server without the batch route: one probe, then single creates for the session", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk(5));
		(mockApi.createFolders as jest.Mock).mockReset().mockRejectedValue(status(404));

		await engine.seedEmptyFolders();
		expect(mockApi.createFolders).toHaveBeenCalledTimes(1);
		expect(mockApi.createFolder).toHaveBeenCalledTimes(5);
		expect(explicit.all()).toHaveLength(5);

		// Later passes do not retry the missing route.
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue([
			new TFolder("More1", []),
			new TFolder("More2", []),
		]);
		await engine.seedEmptyFolders();
		expect(mockApi.createFolders).toHaveBeenCalledTimes(1);
		expect(mockApi.createFolder).toHaveBeenCalledTimes(7);
	});

	test("an older server that rate limits the single creates still stops at the first 429", async () => {
		const { engine } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk(5));
		(mockApi.createFolders as jest.Mock).mockReset().mockRejectedValue(status(404));
		(mockApi.createFolder as jest.Mock)
			.mockReset()
			.mockResolvedValueOnce({})
			.mockRejectedValue(status(429, { "Retry-After": "30" }));

		await engine.seedEmptyFolders();
		await engine.seedEmptyFolders();

		expect(mockApi.createFolder).toHaveBeenCalledTimes(2); // probe + one 429
	});

	test("a 404 from a vault the server no longer has is not read as an old server", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk());
		(mockApi.createFolders as jest.Mock).mockReset().mockRejectedValue(status(404));
		(mockApi.createFolder as jest.Mock).mockReset().mockRejectedValue(status(404));

		await engine.seedEmptyFolders();

		// One batch and one probe per batch, never one POST per folder.
		expect(mockApi.createFolders).toHaveBeenCalledTimes(2);
		expect(mockApi.createFolder).toHaveBeenCalledTimes(2);
		expect(explicit.all()).toHaveLength(0);
		await engine.seedEmptyFolders();
		expect(mockApi.createFolders).toHaveBeenCalledTimes(4); // still batching
	});

	test("a batch 404 that lands after a vault switch sends no probe create into the new vault", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk(3));
		let fail!: () => void;
		(mockApi.createFolders as jest.Mock).mockReset().mockImplementation(
			() =>
				new Promise((_, reject) => {
					fail = () => reject(status(404));
				}),
		);

		const seeding = engine.seedEmptyFolders();
		await new Promise((r) => setTimeout(r, 0));
		await engine.resetForVaultChange();
		fail();
		await seeding;

		// The api is vault-scoped by its CURRENT vault: a probe now would
		// create the old vault's folder in the new one.
		expect(mockApi.createFolder).not.toHaveBeenCalled();
		expect(explicit.all()).toHaveLength(0);
	});

	test("an older server that refuses the probe's folder (422) still creates the rest singly", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk(4));
		(mockApi.createFolders as jest.Mock).mockReset().mockRejectedValue(status(404));
		(mockApi.createFolder as jest.Mock)
			.mockReset()
			.mockRejectedValueOnce(status(422))
			.mockResolvedValue({});

		await engine.seedEmptyFolders();

		// The 422 proves the vault exists, so the batch route is missing: the
		// other three must not be dropped with the refused one, nor re-probed
		// with it on every pass.
		expect(mockApi.createFolders).toHaveBeenCalledTimes(1);
		expect(mockApi.createFolder).toHaveBeenCalledTimes(4);
		expect(explicit.all().sort()).toEqual(["Bulk/d1", "Bulk/d2", "Bulk/d3"]);
	});

	test("a batch that lands after a vault switch is not recorded into the new vault", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk(3));
		let land!: () => void;
		(mockApi.createFolders as jest.Mock).mockReset().mockImplementation(
			() =>
				new Promise((r) => {
					land = () => r({ folders: [], rejected: [] });
				}),
		);

		const seeding = engine.seedEmptyFolders();
		await new Promise((r) => setTimeout(r, 0));
		await engine.resetForVaultChange();
		land();
		await seeding;

		expect(explicit.all()).toHaveLength(0);
	});

	test("a poll read before the batch landed does not drop the seeded folders", async () => {
		const { engine, explicit } = await createEngine();
		mockApp.vault.getAllLoadedFiles = mock().mockReturnValue(bulk(3));
		let answer!: (names: string[]) => void;
		(mockApi.listExplicitFolders as jest.Mock).mockReset().mockImplementationOnce(
			() =>
				new Promise((r) => {
					answer = r;
				}),
		);
		mockApp.vault.getAbstractFileByPath.mockImplementation((p: string) =>
			p.startsWith("Bulk/") ? new TFolder(p, []) : null,
		);

		const poll = engine.resyncFolders();
		await engine.seedEmptyFolders();
		answer([]); // read before the batch landed
		await poll;

		expect(explicit.all()).toHaveLength(3);
		expect(mockApp.fileManager.trashFile).not.toHaveBeenCalled();
	});
});

describe("folders.batch broadcast re-reads are coalesced", () => {
	test("a burst of broadcasts reads the explicit list twice, and the last read wins", async () => {
		const { engine, explicit } = await createEngine();
		let answerFirst!: (names: string[]) => void;
		(mockApi.listExplicitFolders as jest.Mock)
			.mockReset()
			.mockImplementationOnce(
				() =>
					new Promise((r) => {
						answerFirst = r;
					}),
			)
			.mockResolvedValue(["Final"]);

		const burst = Array.from({ length: 100 }, () =>
			engine.resyncFolders({ op: "create", folder: "x" }),
		);
		answerFirst([]);
		await Promise.all(burst);

		expect(mockApi.listExplicitFolders).toHaveBeenCalledTimes(2);
		expect(explicit.all()).toEqual(["Final"]);
	});

	// An empty folder deleted on the web or another device sends folders.batch
	// and no folder_changed: without this the held notes waited out the hold.
	test("a delete ends the folder limit's hold and asks for one sweep, a create does not", async () => {
		const { engine } = await createEngine();
		const gate = new NotesCapGate(() => 0);
		engine.setCrdtPorts({ capGate: gate });
		const sweeps: string[] = [];
		engine.runSelfHealSweep = async (why: string) => {
			sweeps.push(why);
		};
		gate.trip("folders_cap_reached", "New");

		await engine.resyncFolders({ op: "create", folder: "Other" });
		expect(gate.holdsFolder("New")).toBe(true);
		expect(sweeps).toEqual([]);

		await Promise.all([
			engine.resyncFolders({ op: "delete", folder: "Spare" }),
			engine.resyncFolders({ op: "delete", folder: "Spare2" }),
		]);
		expect(gate.holdsFolder("New")).toBe(false);
		expect(sweeps).toEqual(["folder deleted"]);
	});

	test("a broadcast after the burst settled reads again", async () => {
		const { engine } = await createEngine();
		await engine.resyncFolders();
		await engine.resyncFolders();
		expect(mockApi.listExplicitFolders).toHaveBeenCalledTimes(2);
	});

	test("every coalesced rename still leaves its old folder", async () => {
		const { engine } = await createEngine();
		let answerFirst!: (names: string[]) => void;
		(mockApi.listExplicitFolders as jest.Mock)
			.mockReset()
			.mockImplementationOnce(
				() =>
					new Promise((r) => {
						answerFirst = r;
					}),
			)
			.mockResolvedValue(["R1b", "R2b"]);

		const a = engine.resyncFolders({ op: "rename", from: "R1", folder: "R1b" });
		const b = engine.resyncFolders({ op: "rename", from: "R2", folder: "R2b" });
		expect([...(engine as any).pendingFolderLeaves].sort()).toEqual(["R1", "R2"]);
		answerFirst([]);
		await Promise.all([a, b]);
		expect(mockApi.listExplicitFolders).toHaveBeenCalledTimes(2);
	});

	test("a trailing read does not run while sync is blocked", async () => {
		const { engine } = await createEngine();
		let answerFirst!: (names: string[]) => void;
		(mockApi.listExplicitFolders as jest.Mock)
			.mockReset()
			.mockImplementationOnce(
				() =>
					new Promise((r) => {
						answerFirst = r;
					}),
			)
			.mockResolvedValue([]);

		const a = engine.resyncFolders();
		const b = engine.resyncFolders();
		engine.setSyncBlocked(true, "vault_switch");
		answerFirst([]);
		await Promise.all([a, b]);
		expect(mockApi.listExplicitFolders).toHaveBeenCalledTimes(1);
	});
});
