// #840. Another device renames a note while this one holds an edit the server
// never got, and the note's new file is already there, so the old file is
// trashed instead of moved. The edit was only in that file.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { fnv1a } from "../src/content-hash";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const ID = "01a011f9-3b85-79b3-af2f-de167b256949";
const SYNCED = "synced text\n";
const EDITED = "synced text\nedit the server never got\n";

let engine: SyncEngine;
beforeEach(() => engine?.destroy());

function setup(
	old: string,
	opts: {
		at?: string;
		docText?: string;
		failCopy?: boolean;
		onCopy?: (disk: Map<string, string>) => void;
		path?: string;
		/** The usual order: the upsert for the new path has not run yet. */
		upsertFirst?: boolean;
		onRead?: (path: string) => void;
		onTrash?: (disk: Map<string, string>) => void;
		copies?: number;
		failTrash?: boolean;
		/** The note's doc has edits of its own, so a flush writes the doc. */
		history?: boolean;
	} = {},
) {
	const from = opts.path ?? "Old.md";
	const to = from.replace("Old", "New");
	const disk = new Map([
		[from, old],
		[to, opts.at ?? SYNCED],
	]);
	let made = 0;
	const files = new Map([...disk.keys()].map((p) => [p, new TFile(p)]));
	const at = (p: string) => files.get(p) ?? null;
	/** A copy is made, or added to, only while there is room for it. */
	const room = (p?: string) => {
		if (p === from || p === to) return;
		if (opts.failCopy || made >= (opts.copies ?? Infinity))
			throw new Error("ENOSPC: no space left on device");
	};
	const app = {
		vault: {
			configDir: ".obsidian",
			getName: () => "V",
			getFiles: () => [...files.values()],
			getMarkdownFiles: () => [...files.values()],
			getFileByPath: at,
			getAbstractFileByPath: at,
			cachedRead: async (f: TFile) => disk.get(f.path) ?? "",
			read: async (f: TFile) => {
				const text = disk.get(f.path) ?? "";
				opts.onRead?.(f.path);
				return text;
			},
			rename: async () => {
				throw new Error("Destination file already exists!");
			},
			create: async (p: string, text: string) => {
				room();
				made++;
				disk.set(p, text);
				files.set(p, new TFile(p));
				opts.onCopy?.(disk);
				return files.get(p);
			},
			createFolder: async () => {},
			modify: async (f: TFile, text: string) => {
				room(f.path);
				disk.set(f.path, text);
			},
			process: async (f: TFile, fn: (t: string) => string) => {
				room(f.path);
				const next = fn(disk.get(f.path) ?? "");
				disk.set(f.path, next);
				return next;
			},
		},
		fileManager: {
			trashFile: async (f: TFile) => {
				if (opts.failTrash) throw new Error("locked");
				files.delete(f.path);
				disk.delete(f.path);
				opts.onTrash?.(disk);
				await engine.handleDelete(f);
			},
		},
		workspace: { getActiveViewOfType: () => null, getLeavesOfType: () => [] },
	} as any;
	engine = new SyncEngine(
		app,
		{
			getManifest: async () => ({
				notes: [{ id: ID, path: to, content_hash: "x" }],
				attachments: [],
				folders: [],
			}),
		} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, vaultId: "v1", debounceMs: 60_000 },
		mock().mockResolvedValue(undefined),
	);
	engine.setReady();
	const removeDoc = mock().mockResolvedValue(undefined);
	engine.setCrdtManager({
		isSynced: () => true,
		projectedText: async () => opts.docText ?? SYNCED,
		removeDoc,
		...(opts.history ? { hasHistory: async () => true, hasDoc: () => true } : {}),
	} as any);
	engine.setCrdtEnrollment({ enroll: () => {}, reset: () => {} } as any);
	const ids = new NoteIdMap();
	ids.seed({ [from]: ID });
	if (!opts.upsertFirst) ids.set(to, ID);
	engine.setNoteIdMap(ids);
	(engine as any).syncState.set(from, { hash: fnv1a(SYNCED), seq: 3 });
	const upsert = () =>
		engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			id: ID,
			path: to,
			timestamp: 2,
			updated_at: "2026-01-01T00:00:02Z",
		} as any);
	const manifestPass = () =>
		(engine as any).reconcileFromManifest({
			notes: [{ id: ID, path: to, content_hash: "x" }],
			attachments: [],
			folders: [],
		});
	const oldLeg = () =>
		engine.handleStreamEvent({
			event_type: "delete",
			kind: "note",
			id: ID,
			path: from,
			timestamp: 3,
			updated_at: "2026-01-01T00:00:03Z",
		} as any);
	const copies = () => [...disk].filter(([p]) => p !== from && p !== to);
	return { disk, files, copies, oldLeg, upsert, manifestPass, removeDoc, ids, opts };
}

describe("a rename's old file with an unsynced edit", () => {
	test("the edit goes to a copy beside the renamed note, then the file is trashed", async () => {
		const h = setup(EDITED);
		await h.oldLeg();
		expect(h.disk.has("Old.md")).toBe(false);
		expect(h.disk.get("New.md")).toBe(SYNCED);
		expect(h.copies().map(([, text]) => text)).toEqual([EDITED]);
		expect(h.copies()[0]?.[0]).toStartWith("New");
		expect(h.removeDoc).not.toHaveBeenCalled();
	});

	test("synced text is trashed with no copy", async () => {
		const h = setup(SYNCED, { at: "newer server text\n", docText: "newer server text\n" });
		await h.oldLeg();
		expect([...h.disk.keys()]).toEqual(["New.md"]);
	});

	test("an edit the note already holds at its new path makes no copy", async () => {
		const h = setup(EDITED, { at: EDITED });
		await h.oldLeg();
		expect([...h.disk.keys()]).toEqual(["New.md"]);
	});

	test("an edit the note's doc already holds makes no copy", async () => {
		const h = setup(EDITED, { docText: EDITED });
		await h.oldLeg();
		expect([...h.disk.keys()]).toEqual(["New.md"]);
	});

	test("the file stays when its copy cannot be written", async () => {
		const h = setup(EDITED, { failCopy: true });
		await h.oldLeg();
		expect(h.disk.get("Old.md")).toBe(EDITED);
	});

	test("an edit saved while the copy is written is kept too", async () => {
		const LATER = `${EDITED}typed during the copy\n`;
		let saved = false;
		const h = setup(EDITED, {
			onCopy: (disk) => {
				if (saved) return;
				saved = true;
				disk.set("Old.md", LATER);
			},
		});
		await h.oldLeg();
		expect(h.disk.has("Old.md")).toBe(false);
		expect(h.copies().map(([, text]) => text)).toContain(LATER);
	});

	test("a kept file survives the next manifest pass, is not pushed, and is retried", async () => {
		const h = setup(EDITED, { failCopy: true });
		await h.oldLeg();
		await h.manifestPass();
		expect(h.disk.get("Old.md")).toBe(EDITED);
		expect(await (engine as any).pushFile(new TFile("Old.md"))).toBe(false);
		const card = () => (engine as any).issues.get("Old.md")?.category;
		expect(card()).toBe("copy_failed");
		expect((engine as any).issues.get("New.md")).toBeUndefined();

		h.opts.failCopy = false;
		await engine.retryStuckMoves();
		expect(h.disk.has("Old.md")).toBe(false);
		expect(h.copies().map(([, text]) => text)).toEqual([EDITED]);
		expect(card()).toBeUndefined();
	});

	test("a later edit whose copy fails stays through a manifest pass", async () => {
		const LATER = `${EDITED}typed during the copy\n`;
		const h = setup(EDITED, { copies: 1, onCopy: (disk) => disk.set("Old.md", LATER) });
		await h.oldLeg();
		await h.manifestPass();
		expect(h.disk.get("Old.md")).toBe(LATER);
	});

	test("a later edit goes into the copy of the first one when that has room", async () => {
		const LATER = `${EDITED}typed during the copy\n`;
		const h = setup(EDITED, { onCopy: (disk) => disk.set("Old.md", LATER) });
		await h.oldLeg();
		expect(h.disk.has("Old.md")).toBe(false);
		expect(h.copies().map(([, text]) => text)).toEqual([LATER]);
	});

	test("a vault switch during the trash leaves the file and the new vault's row", async () => {
		const h = setup(SYNCED, {
			onRead: (p) => {
				if (p !== "Old.md" || switchedVault) return;
				switchedVault = true;
				engine.resetForVaultChange();
				(engine as any).syncState.set("Old.md", { hash: 7 });
			},
		});
		let switchedVault = false;
		await h.oldLeg();
		expect(h.disk.get("Old.md")).toBe(SYNCED);
		expect((engine as any).syncState.get("Old.md")?.hash).toBe(7);
	});

	test("a canvas that differs only in formatting makes no copy", async () => {
		const canvas = { nodes: [], edges: [] };
		const h = setup(JSON.stringify(canvas, null, 2), {
			path: "Old.canvas",
			at: JSON.stringify(canvas),
			docText: "",
		});
		await h.oldLeg();
		expect(h.disk.has("Old.canvas")).toBe(false);
		expect(h.copies()).toEqual([]);
	});
});

describe("the upsert for the new path arrives first, as the server sends it", () => {
	test("the edit is kept, then the old file is trashed", async () => {
		const h = setup(EDITED, { upsertFirst: true });
		await h.upsert();
		await h.oldLeg();
		expect(h.disk.has("Old.md")).toBe(false);
		expect(h.disk.get("New.md")).toBe(SYNCED);
		expect(h.copies().map(([, text]) => text)).toEqual([EDITED]);
	});

	test("synced text makes no copy, also when the new path has its own row", async () => {
		const h = setup(SYNCED, {
			upsertFirst: true,
			at: "newer server text\n",
			docText: "newer server text\n",
		});
		(engine as any).syncState.set("New.md", { hash: 99, seq: 4 });
		await h.upsert();
		await h.oldLeg();
		expect([...h.disk.keys()]).toEqual(["New.md"]);
	});

	test("the file stays through both events and a manifest pass when no copy can be made", async () => {
		const h = setup(EDITED, { upsertFirst: true, failCopy: true });
		await h.upsert();
		await h.oldLeg();
		await h.manifestPass();
		expect(h.disk.get("Old.md")).toBe(EDITED);
	});

	test("an empty file at the new path still takes the old file's text", async () => {
		const h = setup(EDITED, { upsertFirst: true, at: "", docText: "" });
		await h.upsert();
		await h.oldLeg();
		expect([...h.disk.values()]).toContain(EDITED);
		expect(h.disk.has("Old.md")).toBe(false);
	});

	test("text written to the new path during the trash does not cost the edit", async () => {
		const h = setup(EDITED, {
			upsertFirst: true,
			at: "",
			docText: "",
			onTrash: (disk) => disk.set("New.md", "server text\n"),
		});
		await h.upsert();
		expect(h.disk.get("New.md")).toBe("server text\n");
		expect(h.copies().map(([, text]) => text)).toEqual([EDITED]);
	});

	for (const [what, at] of [
		["empty", ""],
		["only whitespace", " \n"],
	] as const) {
		test(`the edit is kept when the new file is ${what} and the doc has its own text`, async () => {
			const h = setup(EDITED, { upsertFirst: true, at, history: true });
			await h.upsert();
			await h.oldLeg();
			expect([...h.disk.values()]).toContain(EDITED);
		});
	}

	test("the edit is kept when the new file is missing and the rename throws", async () => {
		const h = setup(EDITED, { upsertFirst: true, history: true });
		h.disk.delete("New.md");
		h.files.delete("New.md");
		await h.upsert();
		await h.oldLeg();
		expect([...h.disk.values()]).toContain(EDITED);
	});

	test("a trash that keeps failing makes one copy, not one per retry", async () => {
		const h = setup(EDITED, { upsertFirst: true, failTrash: true });
		await h.upsert();
		await h.oldLeg();
		for (let i = 0; i < 5; i++) await engine.retryStuckMoves();
		expect(h.copies().map(([, text]) => text)).toEqual([EDITED]);
		expect(h.disk.get("Old.md")).toBe(EDITED);

		h.opts.failTrash = false;
		await engine.retryStuckMoves();
		expect(h.disk.has("Old.md")).toBe(false);
		expect(h.copies().length).toBe(1);
	});

	test("a vault switch while a stuck file is read records nothing in the new vault", async () => {
		let armed = false;
		const h = setup(EDITED, {
			onRead: (p) => {
				if (armed && p === "Old.md") engine.resetForVaultChange();
			},
		});
		armed = true;
		await (engine as any).noteStuck("Old.md", ID, "New.md");
		expect((engine as any).stuckMoves.size).toBe(0);
		expect(h.disk.get("Old.md")).toBe(EDITED);
	});

	for (const missing of [false, true]) {
		test(`the edit outlives the next server text when the new file was ${missing ? "missing" : "empty"} and the doc has no history`, async () => {
			const h = setup(EDITED, { upsertFirst: true, at: "", docText: "" });
			if (missing) {
				h.disk.delete("New.md");
				h.files.delete("New.md");
			}
			await h.upsert();
			await h.oldLeg();
			await engine.flushFromCrdt("New.md", "newer server text\n");
			expect([...h.disk.values()]).toContain(EDITED);
		});
	}
});
