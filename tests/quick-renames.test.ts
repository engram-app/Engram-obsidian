/**
 * Renames that follow each other quickly, here and on another device (#865). Each of
 * these left a note under a wrong name for good, its file at a path it had left, or
 * undid the other device's move.
 */
import { afterEach, expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n";
let runs = 0;
let open: { end: () => Promise<void> } | null = null;
afterEach(async () => {
	await open?.end();
	open = null;
});

async function setup(texts: Record<string, string> = { "dir/a.md": TEXT }) {
	const server = makeServer(`quick${++runs}`, texts);
	server.answersFolderOps = true;
	const d = await movingDevice(server, () => 1);
	open = d;
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const paths = () => [...d.disk.keys()].sort().join();
	/** Every rename the disk is asked for; `during` runs first, in the first one. */
	const moves: string[] = [];
	const { rename } = d.app.vault;
	const onMove = (during: () => Promise<void>) => {
		d.app.vault.rename = async (f: { path: string }, to: string) => {
			moves.push(`${f.path} -> ${to}`);
			if (moves.length === 1) await during();
			return rename(f, to);
		};
	};
	return { server, d, note, paths, moves, onMove };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** The user renames the note, and the server has it. */
async function renamedHere({ d, note }: Setup, to: string) {
	d.rename(note.path, to);
	await waitFor(() => note.path === to, "the rename on the server");
	await waitFor(() => !d.engine.syncState.get(to)?.relocating, "the server's answer");
	await d.settled();
}

for (const to of ["dir/a.md", "dir2/c.md"])
	test(`renamed here, then elsewhere to ${to}: the next check gives the file that name`, async () => {
		const all = await setup();
		const { server, d, note, paths } = all;
		await renamedHere(all, "dir/mine.md");
		server.renameNote(note, to, false);

		await d.catchUp();
		await waitFor(() => paths() === to, "the file at the server's name");

		expect(d.map.pathForId(note.id)).toBe(to);
		expect(d.disk.get(to)).toBe(TEXT);
		expect(note.path).toBe(to);
	});

test("renamed here, its folder moved elsewhere, then renamed back there: the file follows", async () => {
	const all = await setup();
	const { server, d, note, paths } = all;
	// Our own echo never comes: the rename stays unconfirmed.
	const handle = d.engine.handleStreamEvent.bind(d.engine);
	d.engine.handleStreamEvent = async (e: { device_id?: string }) =>
		e.device_id ? undefined : handle(e);
	await renamedHere(all, "dir/mine.md");
	server.renameFolder("dir", "moved", true);
	await waitFor(() => paths() === "moved/mine.md", "the file in the moved folder");
	await d.settled();
	server.renameNote(note, "dir/a.md", false);

	await d.catchUp();
	await waitFor(() => paths() === "dir/a.md", "the file at the server's name");
	expect(d.map.pathForId(note.id)).toBe("dir/a.md");
});

test("the note is renamed back while its file is being moved: the file comes back", async () => {
	const { server, d, note, paths, moves, onMove } = await setup();
	onMove(async () => {
		server.renameNote(note, "dir/a.md", true);
		await waitFor(() => d.map.pathForId(note.id) === "dir/a.md", "the rename back");
		await d.settled();
	});
	// The feed is past the row: the list of names moves the file.
	server.renameNote(note, "dir2/b.md", false);
	d.engine.setCatchupSeq(server.manifest().change_seq);
	await d.engine.reconcileNoteIdMapFromManifest();

	await waitFor(() => moves.length > 1, "the file moved on");
	await waitFor(() => paths() === "dir/a.md", "the file at the note's path");
	expect(d.map.pathForId(note.id)).toBe("dir/a.md");
	expect(d.engine.syncState.has("dir/a.md")).toBe(true);
	expect(d.engine.syncState.has("dir2/b.md")).toBe(false);
});

test("the answer to our rename comes after another device's: the note stays at the newer name", async () => {
	const { server, d, note, paths, moves, onMove } = await setup();
	let answered = false;
	const create = d.engine.crdtCreate;
	d.engine.crdtCreate = async (...args: unknown[]) => {
		const reply = await create(...args);
		server.renameNote(note, "dir2/c.md", true);
		await waitFor(() => moves.length > 0, "the other device's rename on its way");
		setTimeout(() => {
			answered = true;
		}, 20);
		return reply;
	};
	onMove(() => waitFor(() => answered, "our answer"));
	d.rename("dir/a.md", "dir/mine.md");

	await waitFor(() => paths() === "dir2/c.md", "the file at the newer name");
	await d.settled();
	await tick(30);
	expect(moves).toEqual(["dir/mine.md -> dir2/c.md"]);
	expect(d.map.pathForId(note.id)).toBe("dir2/c.md");
	expect(note.path).toBe("dir2/c.md");
});

test("an older row comes while the folder is being moved: the note stays in the folder", async () => {
	const { server, d, note, paths, moves, onMove } = await setup();
	const older = server.row(note);
	onMove(async () => {
		void d.engine.applyOp(older);
		await tick(20);
	});
	server.edit(note, 2, " <THEIRS>");
	server.renameFolder("dir", "moved", false);
	await d.engine.reconcileNoteIdMapFromManifest();

	await d.settled();
	expect(moves).toEqual(["dir -> moved"]);
	expect(paths()).toBe("moved/a.md");
	expect(d.map.pathForId(note.id)).toBe("moved/a.md");
});

test("the echo of our rename comes after its folder was moved: the note stays in the folder", async () => {
	const all = await setup();
	const { server, d, note, paths, moves, onMove } = all;
	const handle = d.engine.handleStreamEvent.bind(d.engine);
	const echoes: { event_type: string }[] = [];
	d.engine.handleStreamEvent = async (e: { event_type: string; device_id?: string }) =>
		e.device_id ? void echoes.push(e) : handle(e);
	await renamedHere(all, "dir/mine.md");
	await waitFor(() => echoes.length === 2, "the echo");
	onMove(async () => {});
	server.renameFolder("dir", "moved", false);
	await d.engine.reconcileNoteIdMapFromManifest();
	for (const e of echoes) await handle(e);

	await d.settled();
	expect(moves).toEqual(["dir -> moved"]);
	expect(paths()).toBe("moved/mine.md");
	expect(d.map.pathForId(note.id)).toBe("moved/mine.md");
});

test("a folder that goes along with one the plugin moves is not sent as one the user moved", async () => {
	const { server, d, paths } = await setup({ "dir/sub/a.md": TEXT });
	const sent: string[] = [];
	const folderOp = server.folderOp;
	server.folderOp = (op) => {
		sent.push(`${op.from} -> ${op.to}`);
		return folderOp(op);
	};
	// `sub` is in a newer folder of the same name, made elsewhere since this move.
	const { index } = d.engine.folderOps;
	const sub = server.manifest().folders.find((f) => f.name === "sub") as { id: string };
	server.renameFolder("dir", "moved", true);
	index.set({ id: "newer", parent_id: null, name: "dir" });
	index.set({ id: sub.id, parent_id: "newer", name: "sub" });

	await waitFor(() => paths() === "moved/sub/a.md", "the folder moved");
	await d.settled();
	expect(sent).toEqual([]);
	expect(d.engine.folderOps.all()).toEqual([]);
	expect(d.engine.pendingLocalMoves.size).toBe(0);
});

for (const answers of ["in order", "the other way round"])
	test(`renamed to b, c and b again before the first answer, answers ${answers}: the last name wins`, async () => {
		const { server, d, note, paths } = await setup();
		const create = d.engine.crdtCreate;
		let answer = () => {};
		const held = new Promise<void>((go) => {
			answer = go;
		});
		const told: string[] = [];
		d.engine.crdtCreate = async (...args: unknown[]) => {
			const reply = await create(...args);
			const n = told.push(args[1] as string);
			await held;
			await tick(answers === "in order" ? 5 * n : 20 - 5 * n);
			return reply;
		};
		d.rename("dir/a.md", "dir/b.md");
		await waitFor(() => told.length === 1, "the first rename sent");
		d.rename("dir/b.md", "dir/c.md");
		await waitFor(() => told.length === 2, "the second rename sent");
		d.rename("dir/c.md", "dir/b.md");
		await tick(10);
		answer();
		await waitFor(() => note.path === "dir/b.md", "the last rename sent").catch(() => {});
		for (let n = 0; n < 2; n++) {
			await d.settled();
			await d.catchUp();
			await tick(30);
		}
		expect({ told, server: note.path, here: paths(), id: d.map.pathForId(note.id) }).toEqual({
			told: ["dir/b.md", "dir/c.md", "dir/b.md"],
			server: "dir/b.md",
			here: "dir/b.md",
			id: "dir/b.md",
		});
		expect([...server.notes.values()].length).toBe(1);
	});

for (const by of ["feed", "feed twice", "live"])
	test(`renamed to b, c and b again; the news of b and c comes by ${by} before the answers: the last name wins`, async () => {
		const server = makeServer(`quickfeed-${by}`, { "dir/a.md": "# Trip\n\nBook the train.\n" });
		const d = await movingDevice(server, () => 1);
		const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
		// Live events wait until all three renames are made, the answers until after those.
		const handle = d.engine.handleStreamEvent.bind(d.engine);
		const events: { event_type: string; path: string }[] = [];
		let hold = true;
		d.engine.handleStreamEvent = async (e: { event_type: string; path: string }) =>
			hold ? void events.push(e) : handle(e);
		const create = d.engine.crdtCreate;
		let answer = () => {};
		const held = new Promise<void>((go) => {
			answer = go;
		});
		let told = 0;
		d.engine.crdtCreate = async (...args: unknown[]) => {
			const reply = await create(...args);
			told++;
			await held;
			return reply;
		};
		d.rename("dir/a.md", "dir/b.md");
		await waitFor(() => told === 1, "the first rename sent");
		d.rename("dir/b.md", "dir/c.md");
		await waitFor(() => told === 2, "the second rename sent");
		d.rename("dir/c.md", "dir/b.md");
		await waitFor(() => events.length === 4, "the events of both");
		hold = false;
		await handle(events[0]); // the echo of b
		// A page read before the second rename got there has the note at b.
		if (by === "feed twice")
			await d.engine.applyOp({ ...server.row(note), path: "dir/b.md", seq: note.seq - 1 });
		if (by !== "live")
			await d.engine.applyOp(server.row(note)); // the server is at c
		else for (const e of events.slice(1)) await handle(e);
		answer();
		for (let n = 0; n < 3; n++) {
			await tick(30);
			await d.settled();
			await d.catchUp();
		}
		const got = { here: [...d.disk.keys()].join(), server: note.path };
		await d.end();
		expect(got).toEqual({ here: "dir/b.md", server: "dir/b.md" });
	});

for (const route of ["queued offline", "sent at once"])
	for (const last of ["dir/c.md", "dir/c.canvas"])
		test(`renamed to b, ${route}, then to ${last} while b's text is read: the last name wins`, async () => {
			const { server, d, note, paths } = await setup();
			const reads = route === "queued offline" ? "buildGenesisFrame" : "genesisUpdateFor";
			const read = d.engine[reads].bind(d.engine);
			let done = () => {};
			const held = new Promise<void>((go) => {
				done = go;
			});
			let asked = 0;
			d.engine[reads] = async (...args: unknown[]) => {
				const frame = await read(...args);
				if (++asked === 1) await held;
				return frame;
			};
			let joined: Promise<void> | undefined;
			if (route === "queued offline") {
				await d.connect(false);
				d.rename("dir/a.md", "dir/b.md");
				await waitFor(() => d.engine.crdtHasPendingOp(note.id), "the rename is queued");
				joined = d.connect(true);
			} else d.rename("dir/a.md", "dir/b.md");
			await waitFor(() => asked === 1, "the text of b is read");
			d.rename("dir/b.md", last);
			await waitFor(() => note.path === last, "the last name is on the server");
			done();
			await joined;
			for (let n = 0; n < 2; n++) {
				await tick(30);
				await d.settled();
				await d.catchUp();
			}
			expect({ server: note.path, here: paths(), id: d.map.pathForId(note.id) }).toEqual({
				server: last,
				here: last,
				id: last,
			});
			expect([...server.notes.values()].length).toBe(1);
		});

test("the folder of a new note is renamed while the note's text is read: it is sent, once", async () => {
	const { server, d, paths } = await setup();
	const read = d.engine.genesisUpdateFor.bind(d.engine);
	let done = () => {};
	const held = new Promise<void>((go) => {
		done = go;
	});
	let asked = 0;
	d.engine.genesisUpdateFor = async (...args: unknown[]) => {
		const frame = await read(...args);
		if (++asked === 1) await held;
		return frame;
	};
	d.engine.handleModify(await d.app.vault.create("dir/new.md", "# New\n"));
	await waitFor(() => asked === 1, "the text of the new note is read");
	d.rename("dir", "moved");
	await tick(30);
	done();
	for (let n = 0; n < 3; n++) {
		await tick(30);
		await d.settled();
		await d.catchUp();
	}
	expect(paths()).toBe("moved/a.md,moved/new.md");
	expect([...server.notes.values()].map((n) => n.path).sort()).toEqual([
		"moved/a.md",
		"moved/new.md",
	]);
});
