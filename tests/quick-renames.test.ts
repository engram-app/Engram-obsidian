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

/** The first call of `on[name]` that `pick` takes waits, its result in hand, for `go`. */
function held(on: any, name: string, pick: (...args: any[]) => boolean = () => true) {
	const call = on[name].bind(on);
	const hold = { asked: 0, go: () => {} };
	const gone = new Promise<void>((go) => {
		hold.go = go;
	});
	on[name] = async (...args: any[]) => {
		const result = await call(...args);
		if (pick(...args) && ++hold.asked === 1) await gone;
		return result;
	};
	return hold;
}

/** The user makes a note, which waits in the queue. */
async function madeAndQueued(d: Setup["d"], path: string, text: string) {
	d.engine.handleModify(await d.app.vault.create(path, text));
	await waitFor(() => d.engine.crdtHasPendingOp(d.map.get(path)), `${path} is queued`);
}

/** Once all has arrived, these are the files here and the notes on the server. */
async function endsAs({ server, d }: Setup, want: Record<string, string>) {
	const all = () => ({
		here: Object.fromEntries(d.disk),
		server: Object.fromEntries(
			[...server.notes.values()]
				.filter((n) => !n.deleted)
				.map((n) => [n.path, server.text(n)]),
		),
	});
	for (let n = 0; n < 4; n++) {
		await tick(30);
		await d.settled();
		await d.catchUp();
	}
	expect(all()).toEqual({ here: want, server: want });
}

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
			const text = held(d.engine, reads);
			let joined: Promise<void> | undefined;
			if (route === "queued offline") {
				await d.connect(false);
				d.rename("dir/a.md", "dir/b.md");
				await waitFor(() => d.engine.crdtHasPendingOp(note.id), "the rename is queued");
				joined = d.connect(true);
			} else d.rename("dir/a.md", "dir/b.md");
			await waitFor(() => text.asked === 1, "the text of b is read");
			d.rename("dir/b.md", last);
			await waitFor(() => note.path === last, "the last name is on the server");
			text.go();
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
	const text = held(d.engine, "genesisUpdateFor");
	d.engine.handleModify(await d.app.vault.create("dir/new.md", "# New\n"));
	await waitFor(() => text.asked === 1, "the text of the new note is read");
	d.rename("dir", "moved");
	await tick(30);
	text.go();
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

const [NEW, OLD] = ["# New\n\nFresh text.\n", "# Old\n\nIts own text.\n"];

test("a queued new note gets a name just freed here: it waits until the server has freed it", async () => {
	const all = await setup({ "c.md": OLD });
	const { d } = all;
	await d.connect(false);
	await madeAndQueued(d, "n.md", NEW);
	const ofNew = held(d.engine, "buildGenesisFrame");
	const ofOld = held(d.engine, "genesisUpdateFor", (_id, path) => path === "d.md");
	const joined = d.connect(true);
	await waitFor(() => ofNew.asked === 1, "the text of n is read");
	d.rename("c.md", "d.md");
	await waitFor(() => ofOld.asked === 1, "the text of d is read");
	d.rename("n.md", "c.md");
	await tick(10);
	ofNew.go();
	await tick(30);
	ofOld.go();
	await joined;
	await endsAs(all, { "c.md": NEW, "d.md": OLD });
});

for (const gap of [0, 3])
	for (const answer of ["on its way", "held until after the renames"])
		test(`a new note is sent, then gets a name just freed here after ${gap} ms, answer ${answer}: the server hears of it`, async () => {
			const all = await setup({ "c.md": OLD });
			const { server, d } = all;
			const told: string[] = [];
			const { create } = server;
			server.create = (...args) => {
				told.push(args[1]);
				return create(...args);
			};
			const text = answer === "on its way" ? null : held(d.engine, "crdtCreate");
			d.engine.handleModify(await d.app.vault.create("n.md", NEW));
			await waitFor(() => told.length === 1 && text?.asked !== 0, "n is sent");
			d.rename("c.md", "d.md");
			await tick(gap);
			d.rename("n.md", "c.md");
			await tick(gap);
			text?.go();
			// Without a catch-up: the next one put the file back at n.
			await waitFor(() => told.length === 3, "the new name is sent", 3000).catch(() => {});
			expect(told).toEqual(["n.md", "d.md", "c.md"]);
			await endsAs(all, { "c.md": NEW, "d.md": OLD });
			expect(told.length).toBe(3);
		});

test("a new note gets a name just freed here, and that rename gets no answer: each keeps its text", async () => {
	const all = await setup({ "c.md": OLD });
	const { server, d, note } = all;
	const { create } = server;
	let lost = 0;
	let asked = 0;
	server.create = (...args) => {
		if (args[1] === "d.md" && ++lost === 1) throw new Error("timeout");
		if (args[1] === "c.md") asked++;
		return create(...args);
	};
	d.rename("c.md", "d.md");
	d.engine.handleModify(await d.app.vault.create("c.md", NEW));
	await waitFor(() => lost === 1 && asked > 0, "the lost rename, and the new note after it");
	await d.settled();
	await d.connect(false);
	await d.connect(true);
	await endsAs(all, { "c.md": NEW, "d.md": OLD });
	expect(note.path).toBe("d.md");
});

for (const [when, restarts] of [
	["offline", false],
	["offline, after a restart", true],
] as const)
	test(`a queued new note gets a name freed ${when}: each note keeps its text`, async () => {
		const all = await setup({ "c.md": OLD });
		await all.d.connect(false);
		await madeAndQueued(all.d, "n.md", NEW);
		const d = restarts ? await all.d.restart(false) : all.d;
		open = d;
		d.rename("c.md", "d.md");
		await waitFor(() => d.engine.crdtHasPendingOp(d.map.get("d.md")), "d is queued");
		const id = d.map.get("n.md") as string;
		const queued = held(d.engine, "crdtEnqueue", (op) => op.docId === id);
		d.rename("n.md", "c.md");
		await waitFor(() => queued.asked === 1, "the new name is queued");
		await d.connect(true);
		await endsAs({ ...all, d }, { "c.md": NEW, "d.md": OLD });
	});

test("a new note whose first answer was lost is renamed while its text is read: it is moved", async () => {
	const all = await setup({ "x.md": OLD });
	const { server, d } = all;
	// The server makes the note, and neither its answer nor its news gets here.
	const { create } = server;
	let lost = false;
	server.create = (...args) => {
		const reply = create(...args);
		if (lost) return reply;
		lost = true;
		throw new Error("timeout");
	};
	d.engine.handleStreamEvent = async () => undefined;
	const text = held(d.engine, "buildGenesisFrame");
	await madeAndQueued(d, "n.md", NEW);
	await d.connect(false);
	const joined = d.connect(true);
	await waitFor(() => text.asked === 1, "the text of n is read");
	// The rename's own push is a little later than the queue.
	const push = d.engine.pushFile.bind(d.engine);
	d.engine.pushFile = async (f: { path: string }, ...args: unknown[]) => {
		if (f.path === "m.md") await tick(60);
		return push(f, ...args);
	};
	d.rename("n.md", "m.md");
	await tick(5);
	text.go();
	await joined;
	await endsAs(all, { "m.md": NEW, "x.md": OLD });
});

test("renamed to b, queued, then to c while b's text is read, and a new b made: both keep name and text", async () => {
	const all = await setup({ "a.md": OLD });
	const { d, note } = all;
	await d.connect(false);
	d.rename("a.md", "b.md");
	await waitFor(() => d.engine.crdtHasPendingOp(note.id), "the rename is queued");
	const text = held(d.engine, "buildGenesisFrame");
	const joined = d.connect(true);
	await waitFor(() => text.asked === 1, "the text of b is read");
	d.rename("b.md", "c.md");
	await waitFor(() => note.path === "c.md", "the last name is on the server");
	await d.app.vault.create("b.md", NEW);
	text.go();
	await joined;
	await endsAs(all, { "b.md": NEW, "c.md": OLD });
	// Not by trading notes: history and links are the note's.
	expect(note.path).toBe("c.md");
});

for (const [what, moves, a, b] of [
	// The new name of a is queued before the rename that frees it.
	["a takes the name b leaves", ["a>x", "b>c", "x>b"], "b.md", "c.md"],
	["a and b trade names", ["a>x", "b>a", "x>b"], "b.md", "a.md"],
] as const)
	test(`offline, ${what}: the server has both new names after the join`, async () => {
		const all = await setup({ "a.md": OLD, "b.md": NEW });
		const { server, d } = all;
		const [first, second] = [...server.notes.values()];
		await d.connect(false);
		for (const move of moves) {
			const [from, to] = move.split(">").map((n) => `${n}.md`) as [string, string];
			expect(d.rename(from, to)).toBe(true);
			await waitFor(() => d.engine.crdtHasPendingOp(d.map.get(to)), `${to} is queued`);
			await tick(20);
		}
		await d.connect(true);
		await endsAs(all, { [a]: OLD, [b]: NEW });
		expect([first?.path, second?.path]).toEqual([a, b]);
		expect(d.engine.issues.all()).toEqual([]);
	});

// One of the two takes a name in between on the server. Its request can be slow, or fail.
for (const [ms, fails] of [
	[5, 0],
	[20, 0],
	[50, 0],
	[0, 1],
	[0, 2],
] as const)
	test(`names traded offline, the name in between takes ${ms} ms and fails ${fails} times`, async () => {
		const all = await setup({ "a.md": OLD, "b.md": NEW });
		const { d } = all;
		const send = d.engine.crdtCreate;
		let asked = 0;
		d.engine.crdtCreate = async (...args: any[]) => {
			if (args[1].includes("(moving")) {
				await tick(ms);
				if (++asked <= fails) throw new Error("timeout");
			}
			return send(...args);
		};
		await d.connect(false);
		for (const [from, to] of [
			["a.md", "x.md"],
			["b.md", "a.md"],
			["x.md", "b.md"],
		] as const) {
			d.rename(from, to);
			await waitFor(() => d.engine.crdtHasPendingOp(d.map.get(to)), `${to} is queued`);
			await tick(20);
		}
		await d.connect(true);
		await tick(400);
		for (let n = 0; n < 8; n++) {
			await tick(30);
			await d.settled();
			await d.catchUp();
		}
		await endsAs(all, { "b.md": OLD, "a.md": NEW });
		expect(d.engine.issues.all()).toEqual([]);
	});
