/** Another device's edit arrives while this one renames the note's folder. The folder
 *  has its new name on the disk, and Obsidian still has the old paths: the write fails
 *  with ENOENT. Nothing asked for it again, so the file kept the old text (#1005). */
import { afterEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { CONTENT_KEY } from "../src/crdt/frontmatter-codec";
import { NoteProvider } from "../src/crdt/note-provider";
import { seedContentInto } from "../src/crdt/note-seed";
import { noteRef } from "../src/note-ref";
import { rlog } from "../src/remote-log";
import { fnv1a } from "../src/sync";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n\nPack the bags.\n";
const MAX_TRIES = 5;
setDefaultTimeout(60_000); // a slow CI runner

let runs = 0;
let end = async () => {};
const { setTimeout: realTimeout } = window;
afterEach(async () => {
	await end();
	window.setTimeout = realTimeout;
});

/** The waits between tries are `per` of what they are. */
function shortWaits(per = 1 / 100) {
	window.setTimeout = ((fn: () => void, ms = 0) =>
		realTimeout(
			fn,
			[3, 6, 12, 24, 48].includes(ms / 1000) ? ms * per : ms,
		)) as typeof window.setTimeout;
}

async function setup(path = "dir/a.md", text = TEXT) {
	const server = makeServer(`lag${++runs}`, { [path]: text });
	const d = await movingDevice(server, () => 1);
	end = d.end;
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	const { vault } = d.app;
	const { rename, process } = vault;
	const disk = { behind: false, broken: false, failed: 0, catchUp: () => {} };
	vault.process = async (...args: unknown[]) => {
		if (disk.broken || disk.behind) {
			disk.failed++;
			throw new Error("ENOENT: no such file or directory");
		}
		return process(...args);
	};
	/** From now on a renamed folder is at its new path on the disk, and not in
	 *  Obsidian until `catchUp`. */
	const lag = () => {
		vault.rename = async (f: unknown, to: string) => {
			disk.behind = true;
			await new Promise<void>((go) => {
				disk.catchUp = go;
			});
			disk.behind = false;
			return rename(f, to);
		};
	};
	lag();
	/** The folder is renamed elsewhere, then the note is edited there. */
	const renameAndEdit = async () => {
		server.renameFolder("dir", "up", true);
		await waitFor(() => disk.behind, "the folder is being renamed");
		server.edit(note, 2, " THEIRS");
		await waitFor(() => disk.failed > 0, "the write failed");
	};
	const files = () => Object.fromEntries(d.disk);
	const upToDate = (at: string) =>
		waitFor(() => d.disk.get(at) === server.text(note), "the file has the edit", 20_000);
	return { server, d, note, disk, renameAndEdit, files, upToDate };
}

test("the edit gets to the file at its new path", async () => {
	shortWaits();
	const { server, d, note, disk, renameAndEdit, files, upToDate } = await setup();
	await renameAndEdit();
	// Not as synced while the file has the old text (#235).
	const row = d.engine.syncState.get("up/a.md") ?? d.engine.syncState.get("dir/a.md");
	expect(row.hash).toBe(fnv1a(TEXT));
	disk.catchUp();
	await upToDate("up/a.md");
	await d.settled();
	expect(files()).toEqual({ "up/a.md": server.text(note) });
	expect(server.text(note)).toContain("THEIRS");
	await waitFor(
		() => d.engine.syncState.get("up/a.md")?.hash === fnv1a(server.text(note)),
		"the row has the text",
	);
	expect(d.engine.failedWrites.size).toBe(0);
});

test("a canvas gets it too", async () => {
	shortWaits();
	const board = (x: number) =>
		JSON.stringify({
			nodes: [{ id: "n", type: "text", x, y: 0, width: 9, height: 9, text: "t" }],
			edges: [],
		});
	const { server, d, note, disk } = await setup("dir/a.canvas", board(1));
	server.renameFolder("dir", "up", true);
	await waitFor(() => disk.behind, "the folder is being renamed");
	server.saveCanvas(note, board(77));
	await waitFor(() => disk.failed > 0, "the write failed");
	disk.catchUp();
	await waitFor(() => !!d.disk.get("up/a.canvas")?.includes("77"), "the edit", 20_000);
	expect([...d.disk.keys()]).toEqual(["up/a.canvas"]);
});

for (const seen of [true, false])
	test(`an edit made here meanwhile stays (Obsidian told: ${seen})`, async () => {
		shortWaits();
		const { server, d, disk, renameAndEdit, files } = await setup();
		await renameAndEdit();
		disk.broken = true; // until the user has saved
		disk.catchUp();
		await waitFor(() => d.disk.has("up/a.md"), "renamed");
		d.save("up/a.md", TEXT.replace("bags.", "bags. MINE"), seen);
		disk.broken = false;
		const both = TEXT.replace("train.", "train. THEIRS").replace("bags.", "bags. MINE");
		await waitFor(() => d.disk.get("up/a.md") === both, "both are in the file", 20_000);
		await waitFor(() => server.text([...server.notes.values()][0]!) === both, "sent", 20_000);
		await d.settled();
		expect(files()).toEqual({ "up/a.md": both });
	});

for (const who of ["here", "elsewhere"])
	test(`a note deleted ${who} meanwhile does not come back`, async () => {
		shortWaits();
		const { server, d, note, disk, renameAndEdit, files } = await setup();
		await renameAndEdit();
		disk.broken = true;
		disk.catchUp();
		await waitFor(() => d.disk.has("up/a.md"), "renamed");
		if (who === "here") await d.app.fileManager.trashFile(d.file("up/a.md"));
		else server.remove(note, true);
		await waitFor(() => !d.disk.has("up/a.md"), "deleted", 20_000);
		disk.broken = false;
		await waitFor(() => d.engine.failedWrites.size === 0, "no more tries", 20_000);
		await d.settled();
		await tick(50);
		expect(files()).toEqual({});
		expect(disk.failed).toBeLessThan(1 + MAX_TRIES);
	});

test("two renames in a row: the edit gets to the last path", async () => {
	shortWaits();
	const { server, note, d, disk, renameAndEdit, files, upToDate } = await setup();
	await renameAndEdit();
	server.renameFolder("up", "top", true);
	disk.catchUp();
	await waitFor(() => d.disk.has("up/a.md"), "renamed once");
	await waitFor(() => disk.behind, "and is being renamed again");
	const failed = disk.failed;
	await waitFor(() => disk.failed > failed, "another try failed", 20_000);
	disk.catchUp();
	await upToDate("top/a.md");
	await d.settled();
	expect(files()).toEqual({ "top/a.md": server.text(note) });
});

test("a write that always fails is tried a few times, and a later edit again", async () => {
	shortWaits();
	const { server, d, note, disk, files, upToDate } = await setup();
	const error = rlog().error;
	const logged: string[] = [];
	rlog().error = (_category: string, message: string) => void logged.push(message);
	try {
		disk.broken = true;
		server.edit(note, 2, " THEIRS");
		await waitFor(() => d.engine.failedWrites.size > 0, "tried again");
		await waitFor(() => d.engine.failedWrites.size === 0, "given up", 20_000);
		expect(disk.failed).toBe(1 + MAX_TRIES);
		// The log is global: another test file's engine can still be trying its own note.
		const ours = `flushFromCrdt: write failed for ${noteRef("dir/a.md")}:`;
		const lines = logged.filter((m) => m.startsWith(ours));
		expect(lines).toHaveLength(1 + MAX_TRIES);
		expect(files()).toEqual({ "dir/a.md": TEXT });
		expect(d.engine.syncState.get("dir/a.md").hash).toBe(fnv1a(TEXT));
		server.edit(note, 4, " MORE");
		await waitFor(() => disk.failed > 1 + MAX_TRIES, "the next write failed");
		disk.broken = false;
		await upToDate("dir/a.md");
	} finally {
		rlog().error = error;
	}
});

test("an edit that fails late in the tries gets all of its own", async () => {
	shortWaits();
	const { server, d, note, disk, upToDate } = await setup();
	disk.broken = true;
	server.edit(note, 2, " THEIRS");
	await waitFor(() => disk.failed >= MAX_TRIES, "one try is left", 20_000);
	server.edit(note, 4, " MORE");
	await waitFor(() => disk.failed >= MAX_TRIES + 1 + 2, "more than the one left", 20_000);
	expect(d.engine.failedWrites.size).toBe(1);
	disk.broken = false;
	await upToDate("dir/a.md");
	expect(server.text(note)).toContain("MORE");
});

test("the doc is closed after the last try, and the next catch-up writes it", async () => {
	shortWaits();
	const { server, d, note, disk, upToDate } = await setup();
	// This server never answers the handshake, and a doc without one is never closed.
	const synced = spyOn(NoteProvider.prototype, "isFullySynced").mockReturnValue(true);
	try {
		disk.broken = true;
		server.edit(note, 2, " THEIRS");
		await waitFor(() => d.engine.failedWrites.size > 0, "tried again");
		await waitFor(() => d.engine.failedWrites.size === 0, "given up", 20_000);
		await waitFor(() => !d.engine.crdt.hasDoc(note.id), "closed", 5_000);
		disk.broken = false;
		await d.catchUp();
		await upToDate("dir/a.md");
	} finally {
		synced.mockRestore();
	}
});

test("a try that fails after the disk limit is not a new edit", async () => {
	shortWaits();
	const { server, d, note } = await setup();
	d.engine.crdt.opts.flushLimitMs = 300;
	let writes = 0;
	d.app.vault.process = async () => {
		if (++writes % 4 === 1) await tick(350); // fails after the limit
		throw new Error("ETIMEDOUT");
	};
	server.edit(note, 2, " THEIRS");
	await waitFor(() => d.engine.failedWrites.size > 0, "tried again");
	await waitFor(() => d.engine.failedWrites.size === 0, "given up", 10_000);
	expect(writes).toBeLessThanOrEqual(2 * (1 + MAX_TRIES));
});

const STOPS: Record<string, (d: any) => void> = {
	"the plugin unloads": (d) => d.engine.destroy(),
	"the vault is switched": (d) => d.engine.wipePerVaultState(),
	"the sync gate closes": (d) => d.engine.setSyncBlocked(true),
};
for (const [what, stop] of Object.entries(STOPS))
	test(`no try after ${what}`, async () => {
		shortWaits(1 / 30);
		const { d, disk, renameAndEdit, files } = await setup();
		await renameAndEdit();
		disk.broken = true;
		disk.catchUp();
		await waitFor(() => d.disk.has("up/a.md"), "renamed");
		await waitFor(() => d.engine.failedWrites.size > 0, "waiting for the next try");
		await d.settled();
		stop(d);
		const { failed } = disk;
		disk.broken = false;
		await waitFor(() => d.engine.failedWrites.size === 0, "stopped");
		await tick(250); // longer than the next wait
		expect(files()).toEqual({ "up/a.md": TEXT });
		expect(disk.failed).toBe(failed);
	});

test("the gate opens again: the file gets the edit", async () => {
	shortWaits();
	const { server, d, note, disk, renameAndEdit, files, upToDate } = await setup();
	await renameAndEdit();
	disk.broken = true;
	disk.catchUp();
	await waitFor(() => d.engine.failedWrites.size > 0, "waiting for the next try");
	d.engine.setSyncBlocked(true);
	await waitFor(() => d.engine.failedWrites.size === 0, "stopped");
	disk.broken = false;
	d.engine.setSyncBlocked(false);
	await d.catchUp();
	await upToDate("up/a.md");
	expect(files()).toEqual({ "up/a.md": server.text(note) });
});

test("a write that fails after the unload is not tried again", async () => {
	shortWaits();
	const { server, d, note } = await setup();
	let fail: (() => void) | undefined;
	let writes = 0;
	d.app.vault.process = () =>
		new Promise((_, no) => {
			writes++;
			fail = () => no(new Error("ENOENT: no such file or directory"));
		});
	server.edit(note, 2, " THEIRS");
	await waitFor(() => fail !== undefined, "the write runs");
	d.engine.destroy();
	fail?.();
	await d.settled();
	await tick(100); // longer than the first wait
	expect(d.engine.failedWrites.size).toBe(0);
	expect(writes).toBe(1);
});

test("the read before the write fails: the edit gets to the file", async () => {
	shortWaits();
	const { server, d, note, disk, files, upToDate } = await setup();
	const { vault } = d.app;
	const { cachedRead } = vault;
	let failed = 0;
	vault.cachedRead = async (...args: unknown[]) => {
		if (!disk.behind) return cachedRead(...args);
		failed++;
		throw new Error("ENOENT: no such file or directory");
	};
	server.renameFolder("dir", "up", true);
	await waitFor(() => disk.behind, "the folder is being renamed");
	server.edit(note, 2, " THEIRS");
	await waitFor(() => d.engine.failedWrites.size > 0, "the read failed");
	expect(disk.failed).toBe(0);
	expect(failed).toBeGreaterThan(0);
	disk.catchUp();
	await upToDate("up/a.md");
	await d.settled();
	expect(files()).toEqual({ "up/a.md": server.text(note) });
});

test("changed properties of an open note get to the file, not its editor's save", async () => {
	shortWaits();
	const text = (day: string) => `---\nday: ${day}\n---\n${TEXT}`;
	const { d, note, disk } = await setup("dir/a.md", text("mon"));
	d.live.isBound = (path) => path === "dir/a.md";
	disk.broken = true;
	const before = disk.failed;
	// Another device's save of the whole file, as the server merges it.
	note.doc.transact(() =>
		seedContentInto(note.doc, note.doc.getText(CONTENT_KEY), text("tue"), true),
	);
	await waitFor(() => disk.failed > before, "the write failed");
	disk.broken = false;
	await waitFor(() => d.disk.get("dir/a.md") === text("tue"), "the file has it", 20_000);
});
