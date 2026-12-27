/** Two notes trade names while neither file can move: the other one is in the way (#908). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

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
