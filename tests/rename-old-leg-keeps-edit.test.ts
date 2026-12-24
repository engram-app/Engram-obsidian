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
	} = {},
) {
	const from = opts.path ?? "Old.md";
	const to = from.replace("Old", "New");
	const disk = new Map([
		[from, old],
		[to, opts.at ?? SYNCED],
	]);
	const files = new Map([...disk.keys()].map((p) => [p, new TFile(p)]));
	const at = (p: string) => files.get(p) ?? null;
	const app = {
		vault: {
			configDir: ".obsidian",
			getName: () => "V",
			getFiles: () => [...files.values()],
			getMarkdownFiles: () => [...files.values()],
			getFileByPath: at,
			getAbstractFileByPath: at,
			cachedRead: async (f: TFile) => disk.get(f.path) ?? "",
			read: async (f: TFile) => disk.get(f.path) ?? "",
			rename: async () => {
				throw new Error("Destination file already exists!");
			},
			create: async (p: string, text: string) => {
				if (opts.failCopy) throw new Error("ENOSPC: no space left on device");
				disk.set(p, text);
				files.set(p, new TFile(p));
				opts.onCopy?.(disk);
				return files.get(p);
			},
			createFolder: async () => {},
		},
		fileManager: {
			trashFile: async (f: TFile) => {
				files.delete(f.path);
				disk.delete(f.path);
				await engine.handleDelete(f);
			},
		},
		workspace: { getActiveViewOfType: () => null, getLeavesOfType: () => [] },
	} as any;
	engine = new SyncEngine(
		app,
		{} as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, vaultId: "v1", debounceMs: 60_000 },
		mock().mockResolvedValue(undefined),
	);
	engine.setReady();
	const removeDoc = mock().mockResolvedValue(undefined);
	engine.setCrdtManager({
		isSynced: () => true,
		projectedText: async () => opts.docText ?? SYNCED,
		removeDoc,
	} as any);
	engine.setCrdtEnrollment({ enroll: () => {}, reset: () => {} } as any);
	const ids = new NoteIdMap();
	ids.seed({ [from]: ID });
	ids.set(to, ID);
	engine.setNoteIdMap(ids);
	(engine as any).syncState.set(from, { hash: fnv1a(SYNCED), seq: 3 });
	const oldLeg = () =>
		engine.handleStreamEvent({
			event_type: "delete",
			kind: from.endsWith(".md") ? "note" : "attachment",
			id: ID,
			path: from,
			timestamp: 3,
			updated_at: "2026-01-01T00:00:03Z",
		} as any);
	const copies = () => [...disk].filter(([p]) => p !== from && p !== to);
	return { disk, copies, oldLeg, removeDoc, from, to };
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
});
