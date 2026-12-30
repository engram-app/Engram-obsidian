/** Two notes trade names while neither file can move: the other one is in the way (#908). */
import { expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(60_000);
const A = "# A\n\nBook the train.\n";
const C = "# C\n\nFeed the cat.\n";
let nr = 0;
const start = async () => {
	const server = makeServer(`ref${++nr}`, { "dir/a.md": A, "dir/c.md": C });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a, c] = [...server.notes.values()] as any[];
	return { server, d, a, c };
};
const trade = (server: any, a: any, c: any) => {
	server.renameNote(c, "tmp/x.md", false);
	server.renameNote(a, "dir/c.md", false);
	server.renameNote(c, "dir/a.md", false);
};
const settle = async (d: any) => {
	for (let i = 0; i < 3; i++) {
		await d.catchUp();
		await tick(80);
	}
};
const ok = (server: any, d: any, a: any, c: any, word: string) => {
	expect(server.text(a)).toContain("Book the train.");
	expect(server.text(a)).not.toContain("Feed the cat.");
	expect(server.text(c)).toContain("Feed the cat.");
	expect(server.text(c)).not.toContain("Book the train.");
	// Every file holds its own note, no spare one is left.
	for (const n of [a, c]) expect(d.disk.get(n.path)).toBe(server.text(n));
	expect([...d.disk.keys()].filter((p: string) => p.includes("(moving"))).toEqual([]);
	if (word) expect([server.text(c), ...d.disk.values()].join("\n")).toContain(word);
};
test("traded names, nothing else", async () => {
	const { server, d, a, c } = await start();
	trade(server, a, c);
	await d.engine.reconcileNoteIdMapFromManifest();
	await tick(20);
	await settle(d);
	await d.end();
	ok(server, d, a, c, "");
});
test("traded names, then an edit in a file that has not moved", async () => {
	const { server, d, a, c } = await start();
	trade(server, a, c);
	await d.engine.reconcileNoteIdMapFromManifest();
	d.save("dir/c.md", `${C}MINE\n`);
	await tick(20);
	await settle(d);
	await d.end();
	ok(server, d, a, c, "MINE");
});
test("traded names, then the first note is renamed again", async () => {
	const { server, d, a, c } = await start();
	trade(server, a, c);
	await d.engine.reconcileNoteIdMapFromManifest();
	server.renameNote(a, "dir1/b.md", false);
	await d.engine.reconcileNoteIdMapFromManifest();
	await tick(20);
	await settle(d);
	await d.end();
	ok(server, d, a, c, "");
});
test("traded names, an edit, and renamed again", async () => {
	const { server, d, a, c } = await start();
	trade(server, a, c);
	await d.engine.reconcileNoteIdMapFromManifest();
	d.save("dir/c.md", `${C}MINE\n`);
	server.renameNote(a, "dir1/b.md", false);
	await d.engine.reconcileNoteIdMapFromManifest();
	await tick(20);
	await settle(d);
	await d.end();
	ok(server, d, a, c, "MINE");
});
test("traded names, settled, then an edit", async () => {
	const { server, d, a, c } = await start();
	trade(server, a, c);
	await d.engine.reconcileNoteIdMapFromManifest();
	await tick(20);
	await settle(d);
	d.save("dir/c.md", `${d.disk.get("dir/c.md")}LATER\n`);
	await tick(80);
	await settle(d);
	await d.end();
	ok(server, d, a, c, "");
	expect(server.text(a)).toBe(`${A}LATER\n`);
	expect(server.text(c)).toBe(C);
});

test("three notes trade names in a circle, one with an unsent edit", async () => {
	const B = "# B\n\nWater the plants.\n";
	const server = makeServer("circle", { "dir/a.md": A, "dir/b.md": B, "dir/c.md": C });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a, b, c] = [...server.notes.values()] as any[];
	server.renameNote(a, "tmp/x.md", false);
	server.renameNote(c, "dir/a.md", false);
	server.renameNote(b, "dir/c.md", false);
	server.renameNote(a, "dir/b.md", false);
	d.save("dir/c.md", `${C}MINE\n`);
	await d.engine.reconcileNoteIdMapFromManifest();
	await tick(20);
	await settle(d);
	await d.end();
	expect([a, b, c].map((n) => server.text(n))).toEqual([A, B, `${C}MINE\n`]);
	expect([a, b, c].map((n) => d.disk.get(n.path))).toEqual([A, B, `${C}MINE\n`]);
	expect(d.disk.size).toBe(3);
});

for (const edited of [false, true])
	test(`the app dies while a file has the name between two (unsent edit: ${edited})`, async () => {
		const { server, d: first, a, c } = await start();
		const { vault } = first.app;
		const { rename } = vault;
		let between = "";
		vault.rename = async (f: unknown, to: string) => {
			if (between) return new Promise(() => undefined); // dead from here on
			await rename(f, to);
			if (to.includes("(moving ")) between = to;
		};
		trade(server, a, c);
		void first.engine.reconcileNoteIdMapFromManifest();
		for (let n = 0; n < 200 && !between; n++) await tick(1);
		expect(between).not.toBe("");
		if (edited) first.save(between, `${first.disk.get(between)}MINE\n`, false);
		const d: any = await first.restart(true);
		await d.connect(true);
		await tick(60);
		await settle(d);
		await d.end();
		// Both notes have their own text, no file keeps the name between two, and the
		// edit is somewhere the user finds it.
		expect(server.text(a)).toBe(A);
		expect(server.text(c).replace("MINE\n", "")).toBe(C);
		for (const n of [a, c]) expect(d.disk.get(n.path)).toBe(server.text(n));
		expect([...d.disk.keys()].filter((p: string) => p.includes("(moving"))).toEqual([]);
		if (edited) expect([...d.disk.values()].join("")).toContain("MINE");
	});

/** The app is closed at that moment, and its records are saved. Nothing had tried to
 *  send the file yet, so nobody sent it when it was home: only the start after that
 *  one did (#925). `slow`: ms per disk call and message. */
for (const slow of [1, 9])
	test(`closed while a file has the name between two: its edit is sent at the next start (${slow} ms)`, async () => {
		const server = makeServer(`closed${++nr}`, { "dir/a.md": A, "dir/c.md": C });
		const first: any = await movingDevice(server, () => slow);
		await tick(60 * slow);
		const [a, c] = [...server.notes.values()] as any[];
		const { vault } = first.app;
		const { rename } = vault;
		let between = "";
		vault.rename = async (f: unknown, to: string) => {
			if (between) return new Promise(() => undefined); // closed from here on
			await rename(f, to);
			if (to.includes("(moving ")) between = to;
		};
		trade(server, a, c);
		void first.engine.reconcileNoteIdMapFromManifest();
		await waitFor(() => between !== "", "a file has the name between two", 5000);
		first.save(between, `${first.disk.get(between)}MINE\n`, false);
		const d: any = await first.restart(false);
		await d.startupCheck();
		await d.connect(true);
		await d.catchUp();
		const sent = () => `${server.text(a)}${server.text(c)}`.includes("MINE");
		await waitFor(sent, "the edit is sent", 5000).catch(() => {});
		await tick(60 * slow);
		await d.end();
		ok(server, d, a, c, "MINE");
		expect(sent()).toBe(true);
		expect(d.disk.size).toBe(2);
	});

/** Closed when one file has the name between two and the other has not moved yet:
 *  the row at the note's path is then the other note's. The note's merge base was
 *  checked against that one and looked out of date, so the edit went to a
 *  "(conflict)" copy (#961). The test above gets here only when the second rename
 *  is slow. */
for (const moved of ["dir/a.md", "dir/c.md"])
	for (const [how, edit] of [
		["added", (text: string) => `${text}MINE\n`],
		["changed", (text: string) => text.replace(/the \w+\./, "the MINE.")],
	] as const)
		test(`closed when only ${moved} has the name between two: a line ${how} there is sent`, async () => {
			const { server, d: first, a, c } = await start();
			const n = moved === a.path ? a : c;
			const { vault } = first.app;
			const { rename } = vault;
			let between = "";
			vault.rename = async (f: { path: string }, to: string) => {
				if (between || f.path !== moved) return new Promise(() => undefined);
				await rename(f, to);
				between = to;
			};
			trade(server, a, c);
			void first.engine.reconcileNoteIdMapFromManifest();
			await waitFor(() => between !== "", "a file has the name between two", 5000);
			expect(between).toContain("(moving ");
			let text = edit(server.text(n));
			first.save(between, text, false);
			const d: any = await first.restart(false);
			await d.startupCheck();
			await d.connect(true);
			await d.catchUp();
			await waitFor(() => server.text(n) === text, "the edit is sent", 5000).catch(() => {});
			await settle(d);
			expect(server.text(n)).toBe(text);
			// The records are right as well: the next edit is no conflict.
			d.save(n.path, text.replace("#", "# LATER"));
			await settle(d);
			text = text.replace("#", "# LATER");
			await d.end();
			expect([a, c].map((x) => server.text(x))).toEqual(
				[a, c].map((x) => (x === n ? text : x === a ? A : C)),
			);
			expect(Object.fromEntries(d.disk)).toEqual({
				[a.path]: server.text(a),
				[c.path]: server.text(c),
			});
		});

test("renamed again while its file is on the way: one move at a time, the edit stays", async () => {
	const server = makeServer("twice", { "dir/a.md": A });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a] = [...server.notes.values()] as any[];
	const { vault } = d.app;
	const { rename, createFolder } = vault;
	let running = 0;
	let most = 0;
	let made = () => {};
	const folder = new Promise<void>((resolve) => {
		made = resolve;
	});
	vault.createFolder = async (path: string) => {
		await folder; // the first move waits for its folder
		return createFolder(path);
	};
	vault.rename = async (f: { path: string }, to: string) => {
		if (!to.endsWith(".md")) return rename(f, to);
		most = Math.max(most, ++running);
		try {
			made(); // a second move goes at the same time
			await tick(20);
			return await rename(f, to);
		} finally {
			running--;
		}
	};
	server.renameNote(a, "up/a.md", true);
	await tick(10);
	server.renameNote(a, "dir/c.md", false);
	setTimeout(() => made(), 60); // no second one came
	void d.catchUp();
	await tick(5);
	d.save([...d.disk.keys()][0], `${A}MINE\n`, false);
	await tick(120);
	await settle(d);
	await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
	await tick(80);
	await d.end();
	expect(most).toBe(1);
	expect(a.path).toBe("dir/c.md");
	expect([server.text(a), ...d.disk.values()].join("")).toContain("MINE");
	expect(d.disk.get("dir/c.md")).toBe(server.text(a));
});

test("a note takes a name whose file has not left, and the folder is renamed: each keeps its text", async () => {
	const B = "# B\n\nWater the plants.\n";
	const server = makeServer("folder", { "dir/a.md": A, "dir/b.md": B });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a, b] = [...server.notes.values()] as any[];
	await d.app.vault.createFolder("new"); // so the files go one by one
	await tick(20);
	d.map.store.commit();
	await tick(5);
	const mine: Y.Doc = d.map.store.doc;
	const peer = new Y.Doc();
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(mine));
	const paths = peer.getMap([...mine.share.keys()][0] as string) as Y.Map<any>;
	const move = (from: string, to: string) => {
		peer.transact(() => {
			const row = paths.get(from);
			paths.delete(from);
			paths.set(to, { ...row });
		});
		Y.applyUpdate(mine, Y.encodeStateAsUpdate(peer), "remote");
	};
	server.renameNote(a, "far/a.md", false);
	server.renameNote(b, "dir/a.md", false);
	move("dir/a.md", "far/a.md");
	move("dir/b.md", "dir/a.md");
	expect(server.renameFolder("dir", "new", true)).toBe(true);
	await tick(60);
	await settle(d);
	const at = [...d.disk].find(([, t]: any) => t.includes("Book the train."))?.[0] as string;
	d.save(at, `${d.disk.get(at)}LATER\n`);
	await tick(80);
	await settle(d);
	await d.end();
	expect([a, b].map((n) => server.text(n))).toEqual([`${A}LATER\n`, B]);
	expect(Object.fromEntries(d.disk)).toEqual({ "far/a.md": `${A}LATER\n`, "new/a.md": B });
});

test("a note got another file: the one it had before is not put in its place", async () => {
	const server = makeServer("second", { "dir/a.md": A });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a] = [...server.notes.values()] as any[];
	const { vault } = d.app;
	const files = d.engine.followingFiles;
	const old = await vault.create("mine.md", "# Old\n");
	await tick(80);
	// A write that was running when the user renamed the file ends after it.
	files.own(a.id, old);
	files.own(a.id, vault.getFileByPath("dir/a.md"));
	const { rename } = vault;
	let go = () => {};
	const held = new Promise<void>((resolve) => {
		go = resolve;
	});
	vault.rename = async (f: { path: string }, to: string) => {
		if (f.path === "dir/a.md") await held; // the name is still free
		return rename(f, to);
	};
	server.renameNote(a, "up/b.md", true);
	void d.catchUp();
	await tick(20);
	await d.engine.clearTheWay("mine.md", "another-note");
	go();
	await tick(60);
	await settle(d);
	await d.end();
	expect(d.disk.get("up/b.md")).toBe(A);
	expect(server.text(a)).toBe(A);
	expect(d.disk.get("mine.md")).toBe("# Old\n");
});

test("a note is renamed while its folder is being moved: it keeps its one file", async () => {
	const server = makeServer("both", { "dir/a.md": A, "dir/c.md": C });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a] = [...server.notes.values()] as any[];
	const { vault } = d.app;
	const { rename } = vault;
	let go = () => {};
	const held = new Promise<void>((resolve) => {
		go = resolve;
	});
	let moving = false;
	vault.rename = async (f: { path: string }, to: string) => {
		if (f.path === "dir") {
			moving = true;
			await held;
		}
		return rename(f, to);
	};
	const file = vault.getFileByPath("dir/a.md");
	// From the server's list: a live folder event would hold the note's back.
	server.renameFolder("dir", "new", false);
	void d.engine.reconcileNoteIdMapFromManifest();
	for (let i = 0; i < 50 && !moving; i++) await tick(5);
	expect(moving).toBe(true);
	server.renameNote(a, "dir/b.md", true);
	await tick(40);
	server.edit(a, 2, "THEIRS");
	go();
	await tick(40);
	await d.catchUp();
	await tick(80);
	// One file, where its note is: without the wait it had gone along with the folder.
	expect(vault.getFileByPath("dir/b.md")).toBe(file);
	expect(vault.getFileByPath("new/b.md")).toBeNull();
	server.renameNote(a, "new/b.md", true);
	await tick(80);
	await settle(d);
	await d.end();
	expect(server.text(a)).toContain("THEIRS");
	expect(vault.getFileByPath("new/b.md")).toBe(file);
	expect(Object.fromEntries(d.disk)).toEqual({ "new/b.md": server.text(a), "new/c.md": C });
});

for (const gap of [4, 12, 20])
	test(`the user trades two names, ${gap} ms apart: the last rename is sent too`, async () => {
		const server = makeServer(`user-trade${gap}`, { "dir/a.md": A, "dir/b.md": C });
		const d: any = await movingDevice(server, () => 4);
		await tick(240);
		await d.connect(true);
		const [a, b] = [...server.notes.values()] as any[];
		d.rename("dir/a.md", "dir/t.md");
		await tick(gap);
		d.rename("dir/b.md", "dir/a.md");
		await tick(gap);
		d.rename("dir/t.md", "dir/b.md");
		await tick(500);
		await d.catchUp();
		await tick(100);
		await d.end();
		expect([a.path, b.path]).toEqual(["dir/b.md", "dir/a.md"]);
	});

test("a queued create is answered after its note was renamed again: the new name still goes up", async () => {
	const { d, a } = await start();
	const row = () => d.engine.syncState.get("dir/new.md");
	await d.connect(false);
	d.rename("dir/a.md", "dir/t.md");
	await tick(20);
	d.rename("dir/t.md", "dir/new.md");
	await tick(20);
	expect(row().relocating).toBe(true);
	await d.engine.applyCrdtCreateAck(a.id, a.id, "dir/t.md");
	expect(row().relocating).toBe(true);
	await d.engine.applyCrdtCreateAck(a.id, a.id, "dir/new.md");
	expect(row().relocating).toBeUndefined();
	await d.end();
});
