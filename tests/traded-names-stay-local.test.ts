import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { rng } from "./helpers/rng";
import { tick } from "./helpers/room-device";

setDefaultTimeout(240_000);

test("a trade's waiting name never gets to the server", async () => {
	const leaked: string[] = [];
	const one = async (seed: number) => {
		const r = rng(seed);
		const server = makeServer(`wait-${seed}`, {
			"dir/a.md": "# A\n\ntrain\n",
			"dir/b.md": "# B\n\ncat\n",
		});
		const d: any = await movingDevice(server, () => Math.floor(r() * 4));
		await tick(40);
		const [a, b] = [...server.notes.values()] as any[];
		if (r() < 0.5) d.save("dir/a.md", "# A\n\ntrain\nMINE\n");
		server.renameNote(a, "dir/e.md", true);
		await tick(Math.floor(r() * 20));
		const live = r() < 0.5;
		server.renameNote(b, "tmp/x.md", live);
		server.renameNote(a, "dir/b.md", live);
		server.renameNote(b, "dir/e.md", live);
		if (r() < 0.6) void d.catchUp();
		await tick(Math.floor(r() * 30));
		for (let i = 0; i < 4; i++) {
			await d.catchUp();
			await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
			await tick(50);
		}
		for (const n of server.notes.values())
			if (/\(moving [^)]*\)\.md$/.test(n.path)) leaked.push(`${seed}: ${n.path}`);
		await d.end();
	};
	for (let s = 0; s < 120; s += 12)
		await Promise.all(Array.from({ length: 12 }, (_, i) => one(s + i)));
	expect(leaked).toEqual([]);
});

test("the user moves a folder while another note is renamed: no file goes back", async () => {
	const server = makeServer("back", {
		"dir/a.md": "a\n",
		"dir/b.md": "b\n",
		"dir/e.md": "e\n",
		"other/c.md": "c\n",
	});
	let slow = 1;
	const d: any = await movingDevice(server, (w) => (w === "event" ? slow : 1));
	await tick(60);
	const [a, b, e, c] = [...server.notes.values()] as any[];
	for (const n of [a, b, e]) {
		server.renameNote(n, n.path.replace(".md", "1.md"), false);
		d.map.set(n.path, n.id); // the claim comes first, then the row
	}
	await d.catchUp();
	await tick(6000); // past the echo window of those moves
	slow = 15;
	d.rename("dir", "New/dir"); // a parent the server does not know yet: file by file
	server.renameNote(c, "other/c2.md", true);
	await tick(400);
	slow = 1;
	await d.catchUp();
	await tick(80);
	const want = ["New/dir/a1.md", "New/dir/b1.md", "New/dir/e1.md", "other/c2.md"];
	const got = [[...d.disk.keys()].sort(), [a, b, e, c].map((n) => n.path)];
	await d.end();
	expect(got).toEqual([want, want]);
});

const A = "# A\n\ntrain\n";
const besideOf = (id: string) => `dir/a (moving ${id.slice(-6)}).md`;
/** Note a at dir/a.md; its file has the name between two. */
const waiting = async (tag: string) => {
	const server = makeServer(tag, { "dir/a.md": A });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a] = [...server.notes.values()] as any[];
	const file = d.file("dir/a.md");
	d.engine.followingFiles.set(a.id, file);
	d.engine.files.mark("dir/a.md", "remotelyRenamed", 1000);
	await d.engine.renameInVault(file, "dir/a.md", besideOf(a.id));
	await tick(5);
	return { server, d, a, file };
};

test("an edit in a waiting file is sent when the file has arrived, under the note's own name", async () => {
	const { server, d, a, file } = await waiting("held");
	d.save(besideOf(a.id), `${A}MINE\n`, false);
	expect(await d.engine.pushFile(file)).toBe(false);
	await tick(80);
	const got = [server.notes.size, a.path, server.text(a), [...d.disk.keys()]];
	await d.end();
	expect(got).toEqual([1, "dir/a.md", `${A}MINE\n`, ["dir/a.md"]]);
});

test("a waiting file whose note got another file since is put away on a later reconcile", async () => {
	const { server, d, a } = await waiting("left");
	d.save(besideOf(a.id), `${A}MINE\n`, false);
	d.engine.followingFiles.clear(); // nobody knows it any more
	await d.app.vault.create("dir/a.md", A);
	await tick(20);
	await d.catchUp();
	await tick(80);
	const got = [
		[...server.notes.values()].filter((n: any) => /\(moving /.test(n.path)).length,
		a.path,
	];
	const paths = [...d.disk.keys()];
	const all = [...d.disk.values()].join("");
	await d.end();
	expect(got).toEqual([0, "dir/a.md"]);
	expect(paths.filter((p: string) => p.includes("(moving "))).toEqual([]);
	expect(all).toContain("MINE");
	// The copy has the note's name.
	expect(paths.some((p: string) => p.startsWith("dir/a (conflict "))).toBe(true);
});

test("a file the user gave such a name is pushed like any other", async () => {
	const { server, d } = await waiting("users");
	await d.app.vault.create("dir/x (moving abcdef).md", "mine\n");
	await d.engine.pushFile(d.file("dir/x (moving abcdef).md"));
	await tick(40);
	const paths = [...server.notes.values()].map((n: any) => n.path);
	await d.end();
	expect(paths).toContain("dir/x (moving abcdef).md");
});

test("a push that is to run again does not run after the engine ended or behind a closed gate", async () => {
	const { d, file } = await waiting("ended");
	d.engine.settleFilesSoon();
	await tick(80);
	const pushed: string[] = [];
	const { pushFile } = d.engine;
	d.engine.pushFile = async () => pushed.push("push");
	d.engine.pushAgainIn(file, 5);
	await tick(20);
	expect(pushed).toEqual(["push"]);
	d.engine.setSyncBlocked(true);
	d.engine.pushAgainIn(file, 5);
	await tick(20);
	expect(pushed).toEqual(["push"]);
	d.engine.setSyncBlocked(false);
	d.engine.pushAgainIn(file, 5);
	d.engine.pushFile = async () => pushed.push("late");
	await d.end();
	await tick(20);
	d.engine.pushFile = pushFile;
	expect(pushed).not.toContain("late");
});

test("two moves that wait for the same one run one after the other", async () => {
	const { d, file } = await waiting("turns");
	d.engine.settleFilesSoon();
	await tick(80);
	let running = 0;
	let most = 0;
	d.app.vault.rename = async (f: any, to: string) => {
		most = Math.max(most, ++running);
		await tick(5);
		f.path = to;
		running--;
	};
	const go = (from: string, to: string) =>
		d.engine.renameInVault(file, from, to).catch(() => undefined);
	await Promise.all([
		go("dir/a.md", "dir/1.md"),
		go("dir/1.md", "dir/2.md"),
		go("dir/1.md", "dir/3.md"),
	]);
	await d.end();
	expect([most, file.path]).toEqual([1, "dir/2.md"]);
});

test("the app dies during a trade of notes that were renamed before: no waiting name is left", async () => {
	const server = makeServer("again", {
		"dir/a.md": "# A\n\ntrain\n",
		"dir/c.md": "# C\n\ncat\n",
	});
	let d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a, c] = [...server.notes.values()] as any[];
	d = await d.restart(false); // its id list now comes from what was saved
	await d.connect(true);
	await tick(60);
	server.renameNote(a, "dir/a2.md", true);
	server.renameNote(c, "dir/c2.md", true);
	await tick(60);
	await d.catchUp();
	await tick(60);
	const { rename } = d.app.vault;
	let between = "";
	d.app.vault.rename = async (f: unknown, to: string) => {
		if (between) return new Promise(() => undefined);
		await rename(f, to);
		if (to.includes("(moving ")) between = to;
	};
	server.renameNote(c, "tmp/x.md", false);
	server.renameNote(a, "dir/c2.md", false);
	server.renameNote(c, "dir/a2.md", false);
	void d.engine.reconcileNoteIdMapFromManifest();
	for (let n = 0; n < 300 && !between; n++) await tick(1);
	d.save(between, `${d.disk.get(between)}MINE\n`, false);
	d = await d.restart(true);
	await d.startupCheck();
	await d.connect(true);
	await tick(60);
	for (let i = 0; i < 4; i++) {
		await d.catchUp();
		await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
		await tick(80);
	}
	const paths = [...d.disk.keys(), ...[...server.notes.values()].map((n: any) => n.path)];
	const all = [...d.disk.values()].join("");
	await d.end();
	expect(between).not.toBe("");
	expect(paths.filter((p: string) => p.includes("(moving "))).toEqual([]);
	expect(all).toContain("MINE");
});
