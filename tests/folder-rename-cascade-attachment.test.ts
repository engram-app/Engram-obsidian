// Engram 0.106.0 staging matrix row 12: with `folder_ops` off, a REST folder
// rename cascades on the server. For each attachment under the folder it
// broadcasts delete(old) then upsert(new) (`Attachments.move_pairs`), after
// the notes leg, then `folders.batch {op: "rename"}`. Both plugins created the
// copy at the new path but kept the old copy and the emptied old folders, and
// the self-heal sweep then uploaded the old copy as a new attachment.
//
// The exit: Obsidian's `fileManager.trashFile` does not throw when the
// system trash refuses a file (default "Deleted files" option; gio refuses
// tmpfs, "Trashing on system internal mounts is not supported"). It shows a
// notice and RESOLVES `false`, leaving the file in place. The engine took
// that as trashed: no vault delete fired, it dropped the sync row, so the
// old copy turned untracked, and every emptied folder trash was a no-op too.
import { afterEach, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile, TFolder } from "obsidian";
import type { EngramApi } from "../src/api";
import { fnv1aBase64 } from "../src/content-hash";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { emptyDisk } from "./helpers/empty-disk";

const engines: SyncEngine[] = [];
afterEach(() => {
	for (const e of engines) e.destroy();
	engines.length = 0;
});

const OLD = "R/Top/MidX";
const NEW = "R/Top/MidY";
const PIC = "Deep/pic.png";
const PIC_BYTES = "\x89PNG-bytes";
/** The synced file is unedited. Any other hash would mean an unsent edit. */
const PIC_HASH = fnv1aBase64(new TextEncoder().encode(PIC_BYTES).buffer as ArrayBuffer);

/** How the fake Obsidian trash behaves: `ok` removes; `systemFails` is
 *  Obsidian 1.15 with the system trash refusing (resolves false, file kept;
 *  `vault.trash(f, false)` still moves it to the vault's .trash); `noop`
 *  resolves as if it worked but leaves the file. */
type TrashMode = "ok" | "systemFails" | "noop";

async function setup(trash: TrashMode = "ok") {
	const tree = new Map<string, TFolder | TFile>();
	const localTrash: string[] = [];
	const deleteEvents: { path: string; stillAtPath: boolean }[] = [];
	let engineRef: SyncEngine | null = null;
	const bodies = new Map<string, string>([
		[`${OLD}/a.md`, "alpha"],
		[`${OLD}/Deep/b.md`, "beta"],
		[`${OLD}/Deep/Deeper/c.md`, "gamma"],
		[`${OLD}/${PIC}`, PIC_BYTES],
	]);
	const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
	const attach = (f: TFolder | TFile) => {
		tree.set(f.path, f);
		(tree.get(parentOf(f.path)) as TFolder | undefined)?.children.push(f);
	};
	const detach = (p: string) => {
		const node = tree.get(p);
		tree.delete(p);
		const parent = tree.get(parentOf(p)) as TFolder | undefined;
		if (parent) parent.children = parent.children.filter((c) => c !== node);
	};
	for (const p of ["R", "R/Top", OLD, `${OLD}/Deep`, `${OLD}/Deep/Deeper`])
		attach(new TFolder(p, []));
	for (const p of bodies.keys()) {
		const f = new TFile(p);
		(f as any).stat = { mtime: 1, ctime: 1, size: bodies.get(p)!.length };
		attach(f);
	}
	const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
	const app = {
		vault: {
			configDir: ".obsidian",
			getAbstractFileByPath: (p: string) => tree.get(p) ?? null,
			getFileByPath: (p: string) => {
				const f = tree.get(p);
				return f instanceof TFile ? f : null;
			},
			getFolderByPath: (p: string) => {
				const f = tree.get(p);
				return f instanceof TFolder ? f : null;
			},
			getName: () => "Vault",
			rename: async (f: TFolder | TFile, to: string) => {
				if (tree.has(to)) throw new Error("Destination file already exists!");
				detach(f.path);
				bodies.set(to, bodies.get(f.path) ?? "");
				bodies.delete(f.path);
				(f as { path: string }).path = to;
				attach(f);
			},
			read: async (f: TFile) => bodies.get(f.path) ?? "",
			readBinary: async (f: TFile) => enc(bodies.get(f.path) ?? ""),
			getFiles: () => [...tree.values()].filter((f): f is TFile => f instanceof TFile),
			cachedRead: async (f: TFile) => bodies.get(f.path) ?? "",
			create: async (p: string, text: string) => {
				if (tree.has(p)) throw new Error("File already exists.");
				const f = new TFile(p);
				(f as any).stat = { mtime: 2, ctime: 2, size: text.length };
				attach(f);
				bodies.set(p, text);
				return f;
			},
			createBinary: async (p: string, data: ArrayBuffer) => {
				if (tree.has(p)) throw new Error("File already exists.");
				const f = new TFile(p);
				(f as any).stat = { mtime: 2, ctime: 2, size: data.byteLength };
				attach(f);
				bodies.set(p, new TextDecoder().decode(data));
				return f;
			},
			modify: async (f: TFile, text: string) => {
				bodies.set(f.path, text);
			},
			modifyBinary: async (f: TFile, data: ArrayBuffer) => {
				bodies.set(f.path, new TextDecoder().decode(data));
			},
			createFolder: async (p: string) => {
				if (tree.has(p)) throw new Error("Folder already exists.");
				attach(new TFolder(p, []));
			},
			// Obsidian 1.15.1 `adapter.trashLocal`: the file is moved into
			// `.trash` FIRST, then reconciled, which fires the vault `delete`
			// event for the path it left (main.ts routes it to handleDelete).
			adapter: {
				...emptyDisk,
				trashLocal: async (p: string) => {
					const f = tree.get(p);
					if (!f) throw new Error(`ENOENT: ${p}`);
					localTrash.push(p);
					detach(p);
					bodies.delete(p);
					deleteEvents.push({ path: p, stillAtPath: tree.has(p) });
					await engineRef?.handleDelete(f);
				},
			},
		},
		fileManager: {
			trashFile: async (f: TFolder | TFile): Promise<boolean | undefined> => {
				if (trash === "systemFails") return false;
				if (trash === "noop") return undefined;
				detach(f.path);
				bodies.delete(f.path);
				return true;
			},
		},
		workspace: { getActiveViewOfType: () => null, iterateAllLeaves: () => {} },
		metadataCache: { getFirstLinkpathDest: () => null },
	} as any;
	const api = {
		pushAttachment: mock().mockResolvedValue({}),
		getAttachment: mock(async () => ({
			content_base64: btoa(PIC_BYTES),
			content_hash: "H-pic",
		})),
		listExplicitFolders: mock().mockResolvedValue([]),
		deleteAttachment: mock().mockResolvedValue(undefined),
		deleteNote: mock().mockResolvedValue(undefined),
		deleteFolder: mock().mockResolvedValue(undefined),
	};
	const engine = new SyncEngine(
		app,
		api as unknown as EngramApi,
		{ ...DEFAULT_SETTINGS, vaultId: "v1", debounceMs: 1 },
		mock().mockResolvedValue(undefined),
	);
	engines.push(engine);
	engineRef = engine;
	engine.setReady();
	const ids = new NoteIdMap();
	ids.set(`${OLD}/a.md`, "na");
	ids.set(`${OLD}/Deep/b.md`, "nb");
	ids.set(`${OLD}/Deep/Deeper/c.md`, "nc");
	ids.flushNow();
	engine.setCrdtPorts({ noteIdMap: ids });
	(engine as any).syncState.set(`${OLD}/${PIC}`, {
		hash: PIC_HASH,
		serverHash: "H-pic",
		seq: 93,
	});
	return { engine, ids, tree, api, bodies, localTrash, deleteEvents };
}

/** The server's flag-off cascade, in its broadcast order. */
async function cascade(engine: SyncEngine) {
	const notes: [string, string][] = [
		["a.md", "na"],
		["Deep/b.md", "nb"],
		["Deep/Deeper/c.md", "nc"],
	];
	for (const [rel, id] of notes) {
		await engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			path: `${NEW}/${rel}`,
			id,
			seq: 107,
			updated_at: "2026-12-05T00:54:01Z",
		} as any);
		await engine.handleStreamEvent({
			event_type: "delete",
			kind: "note",
			path: `${OLD}/${rel}`,
			id,
			seq: 107,
		} as any);
	}
	await engine.handleStreamEvent({
		event_type: "delete",
		kind: "attachment",
		path: `${OLD}/${PIC}`,
		seq: 108,
		content_hash: "H-pic",
		mime_type: "image/png",
		size_bytes: PIC_BYTES.length,
	} as any);
	await engine.handleStreamEvent({
		event_type: "upsert",
		kind: "attachment",
		path: `${NEW}/${PIC}`,
		id: "att1",
		seq: 108,
		content_hash: "H-pic",
		mime_type: "image/png",
		size_bytes: PIC_BYTES.length,
	} as any);
	await engine.resyncFolders({ op: "rename", from: OLD, folder: NEW });
}

/** The attachments a push sweep would visit: untracked ones, plus tracked
 *  ones edited after the sweep window (the fakes stamp mtime 1 or 2). The
 *  fake notes carry no rows, so only attachments are compared. */
const sweepPics = (engine: SyncEngine) =>
	(engine as any)
		.pushCandidates(1_000)
		.map((f: TFile) => f.path)
		.filter((p: string) => p.endsWith(".png"));

const underOld = (tree: Map<string, unknown>) =>
	[...tree.keys()].filter((p) => p === OLD || p.startsWith(`${OLD}/`));

test("flag-off folder rename cascade: the attachment's old copy and the old folders go", async () => {
	const { engine, tree, api } = await setup();
	await cascade(engine);
	expect(tree.has(`${NEW}/${PIC}`)).toBe(true);
	expect(underOld(tree)).toEqual([]);
	expect(sweepPics(engine)).toEqual([]);
	expect(api.pushAttachment).not.toHaveBeenCalled();
});

// Row 12's exit. Red before the fix: the old copy and every old folder stay,
// and the old copy has no sync row, so the sweep picks it up as untracked.
test("system trash refused: the cascade still removes the old copy and folders, and nothing is re-uploaded", async () => {
	const { engine, tree, localTrash } = await setup("systemFails");
	await cascade(engine);
	expect(tree.has(`${NEW}/${PIC}`)).toBe(true);
	expect(underOld(tree)).toEqual([]);
	expect(localTrash).toContain(`${OLD}/${PIC}`);
	expect(sweepPics(engine)).toEqual([]);
});

// The local-trash fallback keeps trashFile's event order: the vault delete
// event for a path fires only after the file has left it, and the engine
// reads it as its own trash (no server delete), for the file and the
// emptied folders alike.
test("system trash refused: the fallback's delete events come after the move and send nothing", async () => {
	const { engine, api, deleteEvents } = await setup("systemFails");
	await cascade(engine);
	await engine.flushQueue();
	expect(deleteEvents.map((e) => e.path)).toContain(`${OLD}/${PIC}`);
	expect(deleteEvents.map((e) => e.path)).toContain(OLD);
	expect(deleteEvents.every((e) => !e.stillAtPath)).toBe(true);
	expect(api.deleteAttachment).not.toHaveBeenCalled();
	expect(api.deleteNote).not.toHaveBeenCalled();
	expect(api.deleteFolder).not.toHaveBeenCalled();
	expect(engine.queue.size).toBe(0);
});

// The sweep's own fence: whatever leaves a server-deleted file on disk with no
// sync row, the sweep must not upload it as a new file.
test("self-heal sweep skips an untracked file the server tombstoned after the device's view", async () => {
	const { engine, tree } = await setup("noop");
	await cascade(engine);
	expect(tree.has(`${OLD}/${PIC}`)).toBe(true);
	expect((engine as any).syncState.has(`${OLD}/${PIC}`)).toBe(false);
	expect(sweepPics(engine)).toEqual([]);
});

test("self-heal sweep still pushes a file the user edited after the tombstone", async () => {
	const { engine, tree } = await setup("noop");
	await cascade(engine);
	const old = tree.get(`${OLD}/${PIC}`) as TFile;
	(old as any).stat = { ...(old as any).stat, mtime: Date.now() + 60_000 };
	expect(sweepPics(engine)).toEqual([`${OLD}/${PIC}`]);
});

test("a tombstone no newer than the device's own row does not fence the path", async () => {
	const { engine, tree } = await setup("noop");
	(engine as any).syncState.set(`${OLD}/${PIC}`, {
		hash: PIC_HASH,
		serverHash: "H-pic",
		seq: 200,
	});
	await engine.handleStreamEvent({
		event_type: "delete",
		kind: "attachment",
		path: `${OLD}/${PIC}`,
		seq: 108,
	} as any);
	expect(tree.has(`${OLD}/${PIC}`)).toBe(true);
	expect(sweepPics(engine)).toEqual([`${OLD}/${PIC}`]);
});

// Review: a fence must not outlive the copy it fences. Once the stale copy is
// deleted, a different file renamed onto the path (its mtime predates the
// tombstone, renames keep it) is the user's, and the sweep must see it.
test("a file renamed onto a fenced path after the stale copy is deleted is not fenced", async () => {
	const { engine, tree, api, bodies } = await setup("noop");
	await cascade(engine);
	const stale = tree.get(`${OLD}/${PIC}`) as TFile;
	tree.delete(stale.path);
	const parent = tree.get(`${OLD}/Deep`) as TFolder;
	parent.children = parent.children.filter((c) => c !== stale);
	await engine.handleDelete(stale);
	const other = new TFile("other.png");
	(other as any).stat = { mtime: 1, ctime: 1, size: 3 };
	tree.set(other.path, other);
	bodies.set(other.path, "png");
	api.pushAttachment.mockRejectedValue(new Error("offline"));
	await (engine as any).app.vault.rename(other, `${OLD}/${PIC}`);
	await engine.handleRename(other, "other.png").catch(() => {});
	expect(sweepPics(engine)).toEqual([`${OLD}/${PIC}`]);
});

// Review: the fence map holds only paths whose stale copy is still on disk.
// A trash that worked fires a vault delete, which clears the path; without
// that, every server delete applied in a session left an entry behind.
test("a server delete whose trash worked leaves no fence entry behind", async () => {
	const { engine, tree } = await setup("ok");
	const pic = tree.get(`${OLD}/${PIC}`) as TFile;
	await cascade(engine);
	await engine.handleDelete(pic);
	expect((engine as any).serverTombstones.size).toBe(0);
});

// Delta check: `handleModify` clears the fence only past the gate. An edit
// made while the gate is closed leaves the entry in place, so it must be the
// edit's newer mtime that lifts it on reopen, or the file is skipped for the
// whole session.
test("an edit made while the gate is closed is pushed by the sweep after reopen", async () => {
	const { engine, tree } = await setup("noop");
	await cascade(engine);
	expect(sweepPics(engine)).toEqual([]);
	(engine as any).syncBlocked = true;
	const old = tree.get(`${OLD}/${PIC}`) as TFile;
	(old as any).stat = { ...(old as any).stat, mtime: Date.now() + 60_000 };
	engine.handleModify(old);
	expect((engine as any).serverTombstones.has(`${OLD}/${PIC}`)).toBe(true);
	(engine as any).syncBlocked = false;
	expect(sweepPics(engine)).toEqual([`${OLD}/${PIC}`]);
	engine.handleModify(old);
	expect((engine as any).serverTombstones.size).toBe(0);
});
