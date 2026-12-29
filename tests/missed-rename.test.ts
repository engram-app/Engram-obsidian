/**
 * A note that kept another name on this device than on the server, for good (#911).
 * The row that told of the other device's rename was applied under the old name, or
 * passed for older than a rename made here, and the feed sends a row only once.
 */
import { expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n";
let runs = 0;

async function setup(
	texts: Record<string, string>,
	delay: Parameters<typeof movingDevice>[1] = () => 1,
) {
	const server = makeServer(`missed${++runs}`, texts);
	server.answersFolderOps = true;
	const d = await movingDevice(server, delay);
	const notes = [...server.notes.values()];
	const paths = () => [...d.disk.keys()].sort();
	/** The feed is past every row so far, and what it said of a name was not applied. */
	const missRows = () => d.engine.setCatchupSeq(server.manifest().change_seq);
	return { server, d, notes, note: notes[0] as (typeof notes)[number], paths, missRows };
}

test("a rename the feed is past is taken over at the next check", async () => {
	const { server, d, note, paths, missRows } = await setup({ "dir/a.md": TEXT });
	server.renameNote(note, "dir2/sub/d.md", false);
	missRows();

	await d.catchUp();
	await waitFor(() => paths().join() === "dir2/sub/d.md", "the file at the server's name");

	expect(d.map.pathForId(note.id)).toBe("dir2/sub/d.md");
	expect(d.disk.get("dir2/sub/d.md")).toBe(TEXT);
	expect(note.path).toBe("dir2/sub/d.md");
	await d.end();
});

test("an edit made under the missed name reaches the server, with no second file", async () => {
	const { server, d, note, paths, missRows } = await setup({ "dir/a.md": TEXT });
	server.renameNote(note, "dir2/b.md", false);
	missRows();
	d.save("dir/a.md", `${TEXT}Pack the tent.\n`, false);

	await d.catchUp();
	await waitFor(() => paths().join() === "dir2/b.md", "the file at the server's name");
	await d.engine.pushModifiedFiles(new Date(0).toISOString());
	await waitFor(() => server.text(note).includes("Pack the tent."), "the edit on the server");

	expect(d.disk.get("dir2/b.md")).toBe(server.text(note));
	expect(paths()).toEqual(["dir2/b.md"]);
	await d.end();
});

test("a rename made here that is not sent yet is never undone", async () => {
	const { server, d, note, paths, missRows } = await setup({ "dir/a.md": TEXT });
	await d.connect(false);
	d.rename("dir/a.md", "dir/mine.md");
	await waitFor(() => d.engine.syncState.get("dir/mine.md")?.relocating, "the rename recorded");
	server.renameNote(note, "dir2/b.md", false);
	missRows();
	// The mark of this session is long over, and nothing is queued: only the row knows.
	d.engine.pendingLocalMoves.clear();
	d.engine.setCrdtHasPendingOp(() => false);
	d.net.up = true;

	await d.engine.reconcileNoteIdMapFromManifest();
	await tick(20);

	expect(d.map.pathForId(note.id)).toBe("dir/mine.md");
	expect(paths()).toEqual(["dir/mine.md"]);
	await d.end();
});

test("a rename the feed still has to bring is left to the feed", async () => {
	const { server, d, note, paths } = await setup({ "dir/a.md": TEXT });
	server.renameNote(note, "dir2/b.md", false);

	await d.engine.reconcileNoteIdMapFromManifest();
	expect(d.map.pathForId(note.id)).toBe("dir/a.md");

	await d.catchUp();
	await waitFor(() => paths().join() === "dir2/b.md", "the file at the server's name");
	await d.end();
});

test("a name that came while the list was on its way is newer than the list", async () => {
	const { server, d, note, paths, missRows } = await setup({ "dir/a.md": TEXT });
	server.renameNote(note, "dir/old.md", false);
	missRows();
	const list = server.manifest();
	const now = d.engine.api.getManifest;
	d.engine.api.getManifest = async () => {
		d.engine.api.getManifest = now; // the live rename may ask for the list as well
		server.renameNote(note, "dir/new.md", true);
		await waitFor(() => paths().join() === "dir/new.md", "the live rename");
		return list;
	};

	await d.engine.reconcileNoteIdMapFromManifest();
	await tick(20);

	expect(d.map.pathForId(note.id)).toBe("dir/new.md");
	expect(paths()).toEqual(["dir/new.md"]);
	await d.end();
});

test("a rename made here goes along when another device moves the folder", async () => {
	// The push of the rename is still at its read when the folder moves.
	let slow = false;
	const { server, d, note, paths } = await setup({ "dir/a.md": TEXT }, (what) =>
		what === "read" && slow ? 60 : 1,
	);
	slow = true;
	d.rename("dir/a.md", "dir/mine.md");
	await waitFor(() => d.engine.syncState.get("dir/mine.md")?.relocating, "the rename recorded");
	server.renameFolder("dir", "moved", true);

	await waitFor(() => note.path === "moved/mine.md", "the new name on the server");
	await waitFor(() => paths().join() === "moved/mine.md", "the file in the moved folder");

	expect(d.map.pathForId(note.id)).toBe("moved/mine.md");
	expect(d.disk.get("moved/mine.md")).toBe(TEXT);
	await d.end();
});

test("a folder the plugin moves is not sent as one the user moved", async () => {
	const { server, d, notes, note, paths } = await setup({ "dir/a.md": TEXT, "dir/b.md": TEXT });
	// The folder goes, and one of its notes is put in a new folder of the old name.
	server.renameFolder("dir", "up/dir", false);
	server.renameNote(notes[1] as typeof note, "dir/b.md", false);
	const sent: string[] = [];
	const folderOp = server.folderOp;
	server.folderOp = (op) => {
		sent.push(`${op.from} -> ${op.to}`);
		return folderOp(op);
	};

	await d.catchUp();
	await waitFor(() => paths().join() === "dir/b.md,up/dir/a.md", "both files in place");
	await d.settled();

	expect(sent).toEqual([]);
	expect(d.engine.folderOps.all()).toEqual([]);
	expect(d.engine.pendingLocalMoves.size).toBe(0);
	await d.end();
});

test("a missed rename to a name that may not be on disk leaves the note as it is", async () => {
	const { server, d, note, paths, missRows } = await setup({ "dir/a.md": TEXT });
	server.renameNote(note, "dir/a: b.md", false);
	missRows();

	await d.catchUp();
	await d.settled();
	d.save("dir/a.md", `${TEXT}Pack the tent.\n`, false);
	await d.engine.pushModifiedFiles(new Date(0).toISOString());
	await waitFor(() => server.text(note).includes("Pack the tent."), "the edit on the server");

	expect(d.map.pathForId(note.id)).toBe("dir/a.md");
	expect(paths()).toEqual(["dir/a.md"]);
	expect(server.notes.size).toBe(1);
	await d.end();
});

test("a missed rename to a name a file here has loses neither text", async () => {
	const { server, d, note, paths, missRows } = await setup({ "dir/a.md": TEXT });
	await d.app.vault.create("dir/b.md", "# Mine\n\nA file of my own.\n");
	server.renameNote(note, "dir/b.md", false);
	missRows();

	for (let i = 0; i < 3; i++) {
		await d.catchUp();
		await d.settled();
		await d.engine.pushModifiedFiles(new Date(0).toISOString());
		await d.settled();
	}

	expect(d.disk.get("dir/a.md")).toBe(TEXT);
	expect(d.disk.get("dir/b.md")).toContain("A file of my own.");
	expect(server.text(note)).toBe(TEXT);

	// The name is free: now the note takes it.
	d.rename("dir/b.md", "dir/mine.md");
	await d.settled();
	await d.catchUp();
	await waitFor(() => paths().join() === "dir/b.md,dir/mine.md", "the note at its name");
	expect(d.disk.get("dir/b.md")).toBe(TEXT);
	await d.end();
});

test("a rename that still waits in the gate journal is not undone", async () => {
	const { server, d, note, paths, missRows } = await setup({ "dir/a.md": TEXT });
	server.renameNote(note, "dir/server.md", false);
	missRows();
	d.engine.ready = false; // the user renames before setReady
	d.rename("dir/a.md", "dir/mine.md");
	await tick(20);
	d.engine.ready = true;

	// The order of main.ts reconcileThenReplayGateJournal.
	await d.engine.reconcileNoteIdMapFromManifest();
	await d.engine.replayGateJournal();
	await d.catchUp();
	await d.settled();

	expect(paths()).toEqual(["dir/mine.md"]);
	expect(server.notes.size).toBe(1);
	expect(note.path).toBe("dir/mine.md");
	await d.end();
});

test("a list read before our rename landed does not undo it", async () => {
	const { server, d, note, paths } = await setup({ "dir/a.md": TEXT });
	const list = server.manifest();
	const now = d.engine.api.getManifest;
	d.rename("dir/a.md", "dir/mine.md");
	await waitFor(() => d.engine.syncState.get("dir/mine.md")?.relocating, "the rename recorded");
	d.engine.api.getManifest = async () => {
		d.engine.api.getManifest = now;
		await waitFor(() => note.path === "dir/mine.md", "the rename on the server");
		await d.settled();
		await tick(30);
		await d.engine.catchupViaSeqReplay(); // its row ends the rename mark
		await d.settled();
		return list;
	};

	await d.engine.reconcileNoteIdMapFromManifest();
	await tick(50);

	expect(paths()).toEqual(["dir/mine.md"]);
	expect(d.map.pathForId(note.id)).toBe("dir/mine.md");
	await d.end();
});

test("a folder moved here, still queued after a restart, is not undone", async () => {
	const { server, d, note } = await setup({ "dir/a.md": TEXT, "dir/k.md": TEXT });
	await d.connect(false);
	d.rename("dir", "mine");
	await tick(30);
	const ops = structuredClone(d.engine.exportFolderOps());
	const next = await d.restart(false, ({ engine }) => engine.restoreFolderOps(ops));
	next.engine.pendingLocalMoves.clear();
	next.net.up = true;

	await next.engine.reconcileNoteIdMapFromManifest();
	await tick(30);

	expect([...next.disk.keys()].sort()).toEqual(["mine/a.md", "mine/k.md"]);
	expect(next.map.pathForId(note.id)).toBe("mine/a.md");
	expect(server.notes.size).toBe(2);
	await next.end();
});

test("an unsent rename in a folder another device moved outlives a restart", async () => {
	// The push of the rename never gets past its read in the first session.
	let slow = false;
	const { server, d, note, paths } = await setup({ "dir/a.md": TEXT }, (what) =>
		what === "read" && slow ? 2000 : 1,
	);
	slow = true;
	d.rename("dir/a.md", "dir/mine.md");
	await waitFor(() => d.engine.syncState.get("dir/mine.md")?.relocating, "the rename recorded");
	server.renameFolder("dir", "moved", true);
	await waitFor(() => paths().join() === "moved/mine.md", "the file in the moved folder");
	expect(note.path).toBe("moved/a.md");

	slow = false;
	const next = await d.restart(true);
	// The echo of our rename (no seq), then a row read before the server had it.
	expect(next.engine.isStalePathClaim(note.id, "moved/mine.md")).toBe(false);
	expect(next.engine.isStalePathClaim(note.id, "moved/a.md", note.seq)).toBe(true);

	await next.connect(true);
	await waitFor(() => note.path === "moved/mine.md", "the new name on the server");
	await next.settled();

	expect([...next.disk.keys()]).toEqual(["moved/mine.md"]);
	expect(server.notes.size).toBe(1);
	await next.end();
});
