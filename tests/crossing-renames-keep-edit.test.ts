/** Another device renames a note while its file holds an edit that is nowhere
 *  else yet, and the file cannot follow (#868): the folder it goes to is gone
 *  with a second rename, or the disk refuses. */
import { expect, spyOn, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n\nPack the tent.\n";
const MINE = TEXT.replace("train.", "train. <MINE>");
let runs = 0;

type Device = Awaited<ReturnType<typeof movingDevice>>;
type StreamEvent = { id: string; path: string; event_type: string };

/** The stream events the device has finished handling, as "type path". Those
 *  `hold` picks are kept back instead, for the test to hand over later. */
function streamEvents(d: Device, hold: (e: StreamEvent) => boolean = () => false) {
	const handle = d.engine.handleStreamEvent.bind(d.engine);
	const done = new Set<string>();
	const held: StreamEvent[] = [];
	d.engine.handleStreamEvent = async (e: StreamEvent) => {
		if (hold(e)) return void held.push(e);
		await handle(e);
		done.add(`${e.event_type} ${e.path}`);
	};
	const handled = (key: string) => waitFor(() => done.has(key), key);
	return { handle, held, handled };
}

async function failedMove(
	how: "renamed again" | "copy fails" | "saved before the trash",
): Promise<{ failed: boolean; note: string; at: string; files: Map<string, string> }> {
	const said = spyOn(console, "error").mockImplementation(() => {});
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	const { vault, fileManager } = d.app;
	const file = d.file("dir/a.md");
	const { rename, create, cachedRead } = vault;
	const save = () => d.save("dir/a.md", MINE, false);
	let failed = false;
	vault.rename = async (f: unknown, to: string) => {
		if (f !== file || failed) return rename(f, to);
		if (how !== "saved before the trash") save();
		if (how === "renamed again") {
			// The note's folder moves on, rows first (`followFolderMoveOnDisk`), and
			// the old one is removed: the file had not got there yet.
			server.renameNote(note, "dir/b.md", false);
			d.engine.rekeyMoved([["up/dir/b.md", "dir/b.md"]], false);
			await fileManager.trashFile(vault.getFolderByPath("up/dir"));
		}
		failed = true;
		if (how !== "renamed again") throw new Error("EIO");
		return rename(f, to);
	};
	let refused = false;
	vault.create = (p: string, text: string) => {
		if (how !== "copy fails" || refused || !p.includes("(conflict")) return create(p, text);
		refused = true;
		return Promise.reject(new Error("EIO"));
	};
	let saved = false;
	vault.cachedRead = async (f: unknown) => {
		const text = await cachedRead(f);
		if (how === "saved before the trash" && failed && !saved && f === file) {
			saved = true;
			save();
		}
		return text;
	};
	server.renameNote(note, "up/dir/b.md", true);
	for (let n = 0; n < 300 && !failed; n++) await tick(1);
	await tick(60);
	server.edit(note, 4, " <THEIRS>");
	for (let round = 0; round < 3; round++) {
		await d.catchUp();
		d.reg.enroll(note.id, "test");
		await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
		await tick(60);
	}
	const out = { failed, note: server.text(note), at: note.path, files: new Map(d.disk) };
	await d.end();
	said.mockRestore();
	return out;
}

test("the note is renamed again while its file moves: the file follows, with the edit", async () => {
	const { failed, note, at, files } = await failedMove("renamed again");
	expect(failed).toBe(true);
	expect(note).toBe(MINE.replace("tent.", "tent. <THEIRS>"));
	expect([...files]).toEqual([[at, note]]);
});

for (const how of ["copy fails", "saved before the trash"] as const)
	test(`the move fails, ${how}: the edit is in the note or in a file`, async () => {
		const { failed, note, files } = await failedMove(how);
		expect(failed).toBe(true);
		expect([note, ...files.values()].join("\n")).toContain("<MINE>");
		expect(note).toContain("<THEIRS>");
	});

for (const during of [
	"keeping its text",
	"keeping its text, which fails",
	"the last read before the trash",
] as const)
	test(`the move fails, and the note is renamed back during ${during}: its only file stays (#971)`, async () => {
		const said = spyOn(console, "error").mockImplementation(() => {});
		const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
		const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
		const d = await movingDevice(server, () => 0);
		const { vault } = d.app;
		const { rename, read } = vault;
		const { keepUnsyncedText, trashKeeping } = d.engine;
		let back = false;
		const renameBack = () => {
			if (back) return;
			back = true;
			server.renameNote(note, "dir/a.md", false);
			d.engine.rekeyMoved([["up/b.md", "dir/a.md"]], false);
			d.engine.setCatchupSeq(note.seq); // its row is in: the feed sends it once
		};
		let failed = false;
		vault.rename = async (f: unknown, to: string) => {
			if (failed) return rename(f, to);
			failed = true;
			throw new Error("EIO");
		};
		d.engine.keepUnsyncedText = async (...args: unknown[]) => {
			const text = await keepUnsyncedText.apply(d.engine, args);
			if (during !== "the last read before the trash") renameBack();
			return during === "keeping its text, which fails" ? null : text;
		};
		let trashing = false;
		d.engine.trashKeeping = (...args: unknown[]) => {
			trashing = true;
			return trashKeeping.apply(d.engine, args);
		};
		vault.read = async (f: unknown) => {
			const text = await read(f);
			if (trashing) renameBack();
			return text;
		};
		server.renameNote(note, "up/b.md", true);
		await waitFor(() => back, "renamed back");
		await tick(60);
		for (let round = 0; round < 2; round++) {
			await d.catchUp();
			await tick(60);
		}
		const [files, at, notes] = [[...d.disk], d.map.pathForId(note.id), server.notes.size];
		const row = d.engine.syncState.has("dir/a.md");
		const stuck = d.engine.stuckMoves.size;
		await d.end();
		said.mockRestore();
		expect(files).toEqual([["dir/a.md", TEXT]]);
		expect(at).toBe("dir/a.md");
		expect([notes, note.deleted]).toEqual([1, false]);
		expect([row, stuck]).toEqual([true, 0]);
	});

test("the folder is renamed right after an edit's copy is made: the note is still written (#971)", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	const copyOf = d.engine.writeDriftConflictCopy.bind(d.engine);
	let copies = 0;
	d.engine.writeDriftConflictCopy = async (...args: unknown[]) => {
		const path = await copyOf(...args);
		if (++copies === 1) {
			server.renameFolder("dir", "moved", true);
			await waitFor(() => d.file("moved/a.md") !== null, "moved");
			await tick(10);
		}
		return path;
	};
	// It overlaps the server's change, which the doc has already.
	const flush = (d.reg as any).queueFlush.bind(d.reg);
	(d.reg as any).queueFlush = (...args: unknown[]) => {
		if (copies === 0) d.save("dir/a.md", MINE, false);
		d.engine.crdt.takeInUnderFlush = async () => "clash";
		flush(...args);
	};
	server.edit(note, 2, " <THEIRS>");
	await waitFor(() => copies > 0, "a copy");
	// No catch-up: the feed's row is no help once it has been read.
	await waitFor(
		() => d.disk.get("moved/a.md") === server.text(note),
		"the note is written",
		5000,
	);
	const [text, files] = [server.text(note), new Map(d.disk)];
	await d.end();
	expect(files.get("moved/a.md")).toBe(text);
	expect(text).toContain("<THEIRS>");
	files.delete("moved/a.md");
	expect([...files.values()]).toEqual([MINE]);
});

test("renamed and saved while the server's answer is being recorded: the save is not taken for synced (#971)", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	const { rename } = d.app.vault;
	let go = () => {};
	const moves = new Promise<void>((done) => {
		go = done;
	});
	d.app.vault.rename = async (f: unknown, to: string) => {
		await moves;
		return rename(f, to);
	};
	const settle = d.engine.settleUndecided.bind(d.engine);
	d.engine.settleUndecided = async (id: string) => {
		d.engine.settleUndecided = settle;
		server.renameNote(note, "up/b.md", true);
		await waitFor(() => d.map.pathForId(note.id) === "up/b.md", "the id moves first");
		return settle(id);
	};
	// The save lands right before the file is read as the text to record.
	const { cachedRead } = d.app.vault;
	let committing = false;
	let saved = false;
	d.app.vault.cachedRead = async (f: any) => {
		const text = await cachedRead(f);
		if (!committing || saved) return text;
		saved = true;
		d.save("dir/a.md", MINE);
		return text;
	};
	const { content_hash: serverHash, version, seq } = server.row(note);
	d.engine.pendingConvergence.set(note.id, { serverHash, version, seq, content: TEXT });
	committing = true;
	await d.engine.commitCrdtConvergence(note.id);
	if (!saved) d.save("dir/a.md", MINE);
	committing = false;
	server.edit(note, 4, " <THEIRS>");
	await tick(60);
	go();
	await tick(100);
	for (let round = 0; round < 2; round++) {
		await d.catchUp();
		await tick(60);
	}
	const [text, files] = [server.text(note), [...d.disk]];
	await d.end();
	expect(text).toBe(MINE.replace("tent.", "tent. <THEIRS>"));
	expect(files).toEqual([["up/b.md", text]]);
});

test("an edit pushed while the file moves goes to its note, not to a new one", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	const { vault, fileManager } = d.app;
	const file = d.file("dir/a.md") as NonNullable<ReturnType<typeof d.file>>;
	const { rename } = vault;
	const { trashFile } = fileManager;
	let again = false;
	const saveAgain = () => {
		if (again) return;
		again = true;
		d.save(file.path, (d.disk.get(file.path) as string).replace("# Trip", "# Trip <AGAIN>"));
	};
	vault.rename = async (f: unknown, to: string) => {
		if (f === file) {
			d.save("dir/a.md", MINE);
			await tick(60);
			// Its text is written while the file is still at the old path.
			server.edit(note, 4, " <THEIRS>");
			await tick(60);
		}
		return rename(f, to);
	};
	fileManager.trashFile = (f: unknown) => {
		if (f === file) saveAgain(); // the trash takes a moment
		return trashFile(f);
	};
	server.renameNote(note, "up/dir/b.md", true);
	await tick(300);
	saveAgain();
	await tick(60);
	for (let round = 0; round < 3; round++) {
		await d.catchUp();
		await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
		await tick(60);
	}
	const [notes, text, files] = [server.notes.size, server.text(note), [...d.disk]];
	await d.end();
	expect(text).toBe(MINE.replace("# Trip", "# Trip <AGAIN>").replace("tent.", "tent. <THEIRS>"));
	expect(files).toEqual([[note.path, text]]);
	expect(notes).toBe(1);
});

/** An edit made offline, and two renames by another device: the second one comes
 *  while the first is on its way to the disk. */
async function editMeetsTwoRenames(during: "createFolder" | "rename", opened: boolean) {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	// Slow reads: the server's text is being written when the note is opened.
	let d = await movingDevice(server, (what) => (what === "read" ? 12 : 0));
	await d.connect(false);
	server.edit(note, 4, " <THEIRS>");
	d.save("dir/a.md", MINE, false);
	d = await d.restart(false);
	const { vault } = d.app;
	const call = vault[during];
	let again = false;
	vault[during] = async (...args: unknown[]) => {
		if (!again) {
			again = true;
			server.renameNote(note, "moved/b.md", true);
			await tick(30);
		}
		return call(...args);
	};
	server.renameNote(note, "moved/sub/c.md", false);
	const up = d.connect(true);
	for (let n = 0; n < 500 && !again; n++) await tick(1);
	await tick(50);
	if (opened) d.reg.enroll(note.id, "test");
	await up;
	await tick(60);
	for (let round = 0; round < 3; round++) {
		await d.catchUp();
		d.reg.enroll(note.id, "test");
		await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
		await tick(60);
	}
	const out = { again, note: server.text(note), files: new Map(d.disk) };
	await d.end();
	return out;
}

for (const during of ["createFolder", "rename"] as const) {
	test(`an offline edit, renamed again during ${during}: both edits are in the note`, async () => {
		const { again, note, files } = await editMeetsTwoRenames(during, false);
		expect(again).toBe(true);
		expect(note).toBe(MINE.replace("tent.", "tent. <THEIRS>"));
		expect([...files]).toEqual([["moved/b.md", note]]);
	});

	// Opened before the merge is done, the edit may get a copy instead.
	test(`the same during ${during}, and the note is opened: the edit is not lost`, async () => {
		const { again, note, files } = await editMeetsTwoRenames(during, true);
		expect(again).toBe(true);
		expect(files.get("moved/b.md")).toBe(note);
		expect(note).toContain("<THEIRS>");
		expect([...files.values()].join("\n")).toContain("<MINE>");
	});
}

test("a folder is renamed back while its first rename is on its way to the disk: no rename of ours is sent", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT, "dir/b.md": TEXT });
	const d = await movingDevice(server, () => 0);
	const { vault } = d.app;
	const { rename } = vault;
	const folder = server.manifest().folders.find((f) => f.name === "dir") as { id: string };
	let back = false;
	vault.rename = async (f: unknown, to: string) => {
		if (!back && to === "up/dir") {
			back = true;
			server.renameFolder("up/dir", "dir", true);
			await tick(30);
		}
		return rename(f, to);
	};
	server.renameFolder("dir", "up/dir", false);
	await d.catchUp();
	await tick(100);
	const ours = d.engine.folderOps.hasPending(folder.id);
	await d.catchUp();
	await tick(60);
	const files = [...d.disk.keys()].sort();
	await d.end();
	expect(back).toBe(true);
	expect(ours).toBe(false);
	expect(files).toEqual(["dir/a.md", "dir/b.md"]);
});

test("a file whose row a rename left behind holds an edit: a sync that ends takes it into the note", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	d.save("dir/a.md", MINE, false);
	d.engine.syncState.delete("dir/a.md");
	d.engine.stageConvergence(note.id, "dir/a.md", "h", TEXT, 1, 1);
	await d.engine.commitCrdtConvergence(note.id);
	const taken = await d.reg.projectedText(note.id);
	server.edit(note, 4, " <THEIRS>");
	await tick(100);
	await d.catchUp();
	d.reg.enroll(note.id, "test");
	await tick(60);
	const [text, files] = [server.text(note), [...d.disk]];
	await d.end();
	expect(taken).toBe(MINE);
	expect(text).toBe(MINE.replace("tent.", "tent. <THEIRS>"));
	expect(files).toEqual([["dir/a.md", text]]);
});

test("the file follows its note while the event for its old path is handled: it is not trashed", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	let d = await movingDevice(server, (what) => (what === "read" ? 12 : 0));
	await d.connect(false);
	server.edit(note, 4, " <THEIRS>");
	d.save("dir/a.md", MINE, false);
	d = await d.restart(false);
	const { vault, fileManager } = d.app;
	const { rename } = vault;
	const { trashFile } = fileManager;
	let byOther: Promise<unknown> | null = null;
	vault.rename = async (f: unknown, to: string) => {
		if (to === "moved/c.md") server.renameNote(note, "moved/b.md", true);
		// The move to the note's new path is refused, and looks at the file it has
		// left while something else puts that there.
		if (to === "moved/b.md" && !byOther) {
			byOther = tick(2).then(() => rename(f, to));
			throw new Error("EIO");
		}
		return rename(f, to);
	};
	fileManager.trashFile = async (f: { path: string }) => {
		if (f.path === "dir") await tick(15); // the emptied folder
		return trashFile(f);
	};
	server.renameNote(note, "moved/c.md", false);
	await d.connect(true);
	await tick(100);
	for (let round = 0; round < 3; round++) {
		await d.catchUp();
		d.reg.enroll(note.id, "test");
		await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
		await tick(60);
	}
	const [text, files] = [server.text(note), new Map(d.disk)];
	await d.end();
	expect(byOther).not.toBeNull();
	expect(await byOther?.then(() => "moved")).toBe("moved");
	expect(files.get("moved/b.md")).toBe(text);
	expect(text).toContain("<THEIRS>");
	expect([...files.values()].join("\n")).toContain("<MINE>");
});

/** The server's text comes for a file while its create is on the way and nothing
 *  says what the file was made from. */
async function writeWithoutBase(d: Awaited<ReturnType<typeof movingDevice>>, id: string) {
	const [path] = [...d.disk.keys()] as [string];
	d.reg.setMergeBase(id, null);
	d.engine.beginCreate(path);
	await d.engine.flushFromCrdt(path, TEXT.replace("tent.", "tent. <THEIRS>"), undefined, id);
	d.engine.endCreate(path);
	return [...d.disk.values()].join("\n");
}

test("the user renames the file while another device's folder move is on its way to the disk: its row comes along", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	const { vault } = d.app;
	const { rename } = vault;
	await d.connect(false);
	d.save("dir/a.md", MINE, false);
	let seen: { text: string; at: string; notes: number; rowLeft: boolean } | null = null;
	vault.rename = async (f: { path: string }, to: string) => {
		if (f.path === "dir" && !seen) {
			d.rename("dir/a.md", "dir/mine.md");
			// The folder waits until the edit is sent, however long that takes.
			for (let n = 0; n < 500 && server.text(note) !== MINE; n++) await tick(1);
			seen = {
				text: server.text(note),
				at: note.path,
				notes: server.notes.size,
				rowLeft: d.engine.syncState.has("up/dir/a.md"),
			};
		}
		return rename(f, to);
	};
	server.renameFolder("dir", "up/dir", false);
	await d.connect(true);
	await d.end();
	expect(seen).toEqual({ text: MINE, at: "dir/mine.md", notes: 1, rowLeft: false });
});

test("the note is at another path and its file has no row and no known base: the file's text is kept", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	d.save("dir/a.md", MINE, false);
	d.map.rename("dir/a.md", "dir2/c.md");
	d.engine.syncState.delete("dir/a.md");
	const files = await writeWithoutBase(d, note.id);
	await d.end();
	expect(files).toContain("<MINE>");
});

test("renamed again, and the emptied folder cannot be removed: the file still follows", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	await d.connect(false);
	const { vault, fileManager } = d.app;
	const { rename } = vault;
	const { trashFile } = fileManager;
	let again = false;
	let refused = false;
	vault.rename = async (f: unknown, to: string) => {
		if (!again) {
			again = true;
			server.renameNote(note, "moved/b.md", true);
			await tick(30);
		}
		return rename(f, to);
	};
	fileManager.trashFile = async (f: { path: string }) => {
		if (f.path !== "dir" || refused) return trashFile(f);
		refused = true;
		throw new Error("EBUSY");
	};
	server.renameNote(note, "moved/sub/c.md", false);
	await d.connect(true);
	for (let n = 0; n < 3; n++) {
		await d.catchUp();
		await tick(60);
	}
	const files = [...d.disk.keys()];
	await d.end();
	expect(refused).toBe(true);
	expect(files).toEqual(["moved/b.md"]);
});

test("a manifest read before a live folder move does not move the folder back", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT, "dir/b.md": TEXT });
	const d = await movingDevice(server, () => 0);
	const { vault } = d.app;
	const { rename } = vault;
	const before = server.manifest();
	const id = before.folders.find((f) => f.name === "dir")?.id;
	const moves: string[] = [];
	let run: Promise<void> | null = null;
	vault.rename = async (f: { path: string }, to: string) => {
		moves.push(`${f.path} -> ${to}`);
		run ??= d.engine.syncManifestFolders(before);
		await tick(20);
		return rename(f, to);
	};
	server.renameFolder("dir", "up/dir", true);
	await tick(100);
	await run;
	const at = d.engine.folderOps.index.pathFor(id);
	await d.end();
	expect(moves).toEqual(["dir -> up/dir"]);
	expect(at).toBe("up/dir");
});

test("an older event does not take the note back to the path it left", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	server.renameNote(note, "dir/b.md", false);
	const older = server.row(note);
	server.renameNote(note, "dir/c.md", true);
	await tick(60);
	await d.engine.applyOp(older);
	await tick(60);
	const [at, files] = [d.map.pathForId(note.id), [...d.disk.keys()]];
	await d.end();
	expect(at).toBe("dir/c.md");
	expect(files).toEqual(["dir/c.md"]);
});

test("a row from before the user's rename does not move the file back to the folder's new path", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	// The echoes of the user's rename are held until the server has them all, so
	// the older row lands after them however busy the machine is.
	const events = streamEvents(
		d,
		(e) =>
			e.path.endsWith("mine.md") || (e.event_type === "delete" && e.path === "up/dir/a.md"),
	);
	const { vault } = d.app;
	const { rename } = vault;
	const moves: string[] = [];
	let older: unknown = null;
	vault.rename = async (f: { path: string }, to: string) => {
		moves.push(`${f.path} -> ${to}`);
		if (f.path === "dir" && !older) {
			older = server.row(note);
			d.rename("dir/a.md", "dir/mine.md");
			// Only until the engine has taken the rename in: its push waits for
			// this folder move.
			await waitFor(() => d.engine.pendingLocalMoves.has(note.id), "the user's rename");
		}
		return rename(f, to);
	};
	server.renameFolder("dir", "up/dir", true);
	await waitFor(() => events.held.length === 4, "the echoes of the user's rename");
	for (const e of events.held) await events.handle(e);
	await d.engine.applyOp(older);
	await tick(20);
	const files = [...d.disk.keys()];
	await d.end();
	expect(moves).toEqual(["dir -> up/dir"]);
	expect(files).toEqual(["up/dir/mine.md"]);
});

test("a late event for a name the note only passed through does not put two notes at one path", async () => {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT, "dir/b.md": "# B\n" });
	const [a, b] = [...server.notes.values()] as Parameters<typeof server.text>[0][];
	const d = await movingDevice(server, () => 0);
	const events = streamEvents(
		d,
		(e) => e.id === b.id && e.path === "dir/q.md" && e.event_type === "upsert",
	);
	// Each rename waits until the server's answer to the one before is in.
	const renamed = async (from: string, note: typeof a, to: string) => {
		d.rename(from, to);
		await waitFor(() => note.path === to && d.engine.hasServerNote(note.id), `${to} is sent`);
	};
	await renamed("dir/b.md", b, "dir/q.md");
	await renamed("dir/q.md", b, "dir/r.md");
	await events.handled("upsert dir/r.md");
	await d.engine.applyOp(server.row(b));
	await renamed("dir/a.md", a, "dir/q.md");
	await events.handled("upsert dir/q.md");
	expect(events.held).toHaveLength(1);
	for (const e of events.held) await events.handle(e);
	await tick(20);
	const at = [d.map.pathForId(a.id), d.map.pathForId(b.id)];
	const files = [...d.disk.keys()].sort();
	await d.end();
	expect(at).toEqual(["dir/q.md", "dir/r.md"]);
	expect(files).toEqual(["dir/q.md", "dir/r.md"]);
});

/** One note at dir/a.md, and its row alone moved, as a pull does before the file. */
async function oneNote() {
	const server = makeServer(`cross${++runs}`, { "dir/a.md": TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	await tick(40);
	const rows = (from: string, to: string) => {
		server.renameNote(note, to, false);
		d.engine.rekeyMoved([[from, to]], false);
		d.engine.setCatchupSeq(note.seq);
	};
	/** Runs `then` once, after the next answer of `on[name]`. */
	const after = (on: any, name: string, then: () => void) => {
		const real = on[name];
		on[name] = async (...args: unknown[]) => {
			const answer = await real.apply(on, args);
			on[name] = real;
			then();
			return answer;
		};
	};
	return { server, note, d, rows, after };
}

test("deleted elsewhere while an undecided note is written: its file stays gone (#971)", async () => {
	const { server, note, d } = await oneNote();
	d.disk.set("dir/a.md", "# Trip\n\nmy own first text\n");
	d.engine.patchSyncedRow("dir/a.md", { hash: 0, unbanked: "undecided" });
	expect(d.engine.isLoadUndecided(note.id)).toBe(true);
	let writing = false;
	let land = () => {};
	const slow = new Promise<void>((done) => {
		land = done;
	});
	for (const name of ["modify", "process"]) {
		const real = d.app.vault[name];
		if (!real) continue;
		d.app.vault[name] = async (...args: any[]) => {
			if (!writing && args[0]?.path === "dir/a.md") {
				writing = true;
				await slow;
			}
			return real(...args);
		};
	}
	server.edit(note, 2, " <THEIRS>");
	await waitFor(() => writing, "the write");
	server.remove(note, true);
	await tick(80);
	land();
	await tick(80);
	d.engine.setCatchupSeq(note.seq); // the feed is past the delete
	for (let round = 0; round < 2; round++) {
		await d.catchUp();
		await tick(60);
	}
	const [has, row] = [d.disk.has("dir/a.md"), d.engine.syncState.has("dir/a.md")];
	await d.end();
	expect([has, row]).toEqual([false, false]);
});

test("renamed while it is settled, with a new file at the old path: the note is written at its new one (#971)", async () => {
	const { note, d, rows } = await oneNote();
	const wrote: string[] = [];
	d.engine.isLoadUndecided = () => true;
	d.engine.settleUndecided = async () => {
		rows("dir/a.md", "up/b.md");
		return true;
	};
	d.engine.writeCrdtNote = async (path: string, text: string) => {
		wrote.push(path);
		return text;
	};
	await d.engine.flushFromCrdt("dir/a.md", TEXT, undefined, note.id);
	await d.end();
	expect(wrote).toEqual(["up/b.md"]);
});

for (const taken of [false, true])
	test(`a stuck move is retried, and the note is renamed back meanwhile${taken ? ", its new path taken" : ""}: its file stays (#971)`, async () => {
		const { note, d, rows, after } = await oneNote();
		rows("dir/a.md", "up/b.md");
		if (taken) await d.app.vault.createFolder("up").catch(() => undefined);
		if (taken) await d.app.vault.create("up/b.md", "another text\n");
		d.engine.renameFollowingIdentity = async () => false;
		after(d.engine, "keepHeldText", () => {
			after(d.app.vault, "read", () => rows("up/b.md", "dir/a.md"));
		});
		const rec = { id: note.id, hash: 0, tries: 99, since: 0 };
		const done = await d.engine.resolveStuckMove("dir/a.md", rec);
		const [text, at] = [d.disk.get("dir/a.md"), d.map.pathForId(note.id)];
		await d.end();
		expect([done, at, text]).toEqual([true, "dir/a.md", TEXT]);
	});

test("the old path's delete comes late, and the note is renamed back at the last read: its file stays (#971)", async () => {
	const { note, d, rows, after } = await oneNote();
	rows("dir/a.md", "up/b.md");
	await d.app.vault.createFolder("up").catch(() => undefined);
	await d.app.vault.create("up/b.md", TEXT); // else the old file would move there
	d.engine.pendingLocalMoves.clear(); // it was the pull that put it there, not the user
	const { trashKeeping } = d.engine;
	let trashing = false;
	d.engine.trashKeeping = (...args: unknown[]) => {
		trashing = true;
		after(d.app.vault, "read", () => rows("up/b.md", "dir/a.md"));
		return trashKeeping.apply(d.engine, args);
	};
	await d.engine.handleStreamEvent({
		kind: "note",
		event_type: "delete",
		id: note.id,
		path: "dir/a.md",
		seq: note.seq,
	});
	const [text, at] = [d.disk.get("dir/a.md"), d.map.pathForId(note.id)];
	await d.end();
	expect([trashing, at, text]).toEqual([true, "dir/a.md", TEXT]);
});

for (const during of ["settling", "the file's read"] as const)
	test(`deleted during ${during} while the server's answer is recorded: no row is left (#971)`, async () => {
		const { server, note, d, after } = await oneNote();
		const { content_hash: serverHash, version, seq } = server.row(note);
		d.engine.pendingConvergence.set(note.id, { serverHash, version, seq, content: TEXT });
		const gone = () => {
			d.map.delete("dir/a.md");
			d.engine.syncState.delete("dir/a.md");
		};
		if (during === "settling") after(d.engine, "settleUndecided", gone);
		else {
			d.engine.syncState.delete("dir/a.md");
			d.engine.takeInUnrecorded = async () => true;
			after(d.app.vault, "cachedRead", gone);
		}
		await d.engine.commitCrdtConvergence(note.id);
		const row = d.engine.syncState.has("dir/a.md");
		await d.end();
		expect(row).toBe(false);
	});

test("a canvas is renamed while its history is asked for: no row is left at the old path (#971)", async () => {
	const { server, note, d, rows } = await oneNote();
	rows("dir/a.md", "dir/a.canvas"); // the test server makes text docs only
	const { content_hash: serverHash, version, seq } = server.row(note);
	d.engine.pendingConvergence.set(note.id, { serverHash, version, seq });
	d.engine.canvasLanded = async () => true;
	d.engine.takeInUnrecorded = async () => true;
	const crdt = Object.create(d.engine.crdt);
	let asked = false;
	crdt.hasHistory = async () => {
		asked = true;
		rows("dir/a.canvas", "up/b.canvas");
		return true;
	};
	d.engine.crdt = crdt;
	await d.engine.commitCrdtConvergence(note.id);
	const has = ["dir/a.canvas", "up/b.canvas"].map((p) => d.engine.syncState.has(p));
	await d.end();
	expect(asked).toBe(true);
	expect(has).toEqual([false, true]);
});

test("renamed while its earlier copy is read: the copy is still known as the note's (#971)", async () => {
	const { note, d, rows, after } = await oneNote();
	const copy = await d.engine.keepHeldText("dir/a.md", MINE);
	d.engine.copiedDisk.clear();
	after(d.engine, "copyHolds", () => rows("dir/a.md", "up/b.md"));
	const again = await d.engine.keepHeldText("dir/a.md", MINE);
	const known = d.engine.copiedDisk.get(note.id)?.path;
	await d.end();
	expect([again, known]).toEqual([copy, copy]);
});
