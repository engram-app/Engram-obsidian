/** After a restart a note leaves its name, and a new note is made there. The new
 *  one is a note of its own, on the server too, and the first keeps its text (#686). */
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as Y from "yjs";
import { STANDARD_INVARIANTS } from "../src/crdt/invariants";
import { destroyRemoteLog, initRemoteLog } from "../src/remote-log";
import { makeServer, movingDevice, type Server } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

setDefaultTimeout(60_000); // a slow CI runner

const A = "# A\n\nBook the train.\n";
const B = "# B\n\nWater the plants.\n";
const NEW = "# New\n\nBuy a map.\n";
const MORE = `${NEW}\nAnd a compass.\n`;
let runs = 0;

async function settle(d: any) {
	for (let i = 0; i < 3; i++) {
		await d.catchUp();
		await tick(60);
	}
	await d.settled();
}

async function restarted(server: Server, d: any, crash = false) {
	const next: any = await d.restart(crash);
	next.engine.setCrdtPorts({
		folderOp: async (op: { folder_id: string; name: string }) => {
			const row = server.manifest().folders.find((f) => f.id === op.folder_id);
			server.renameFolder(row?.name as string, op.name, true);
			return { kind: "ok", seq: server.manifest().change_seq };
		},
	});
	await next.startupCheck();
	await next.connect(true);
	await settle(next);
	return next;
}

/** A device that has started again since it learned its notes. */
async function start(texts: Record<string, string> = { "dir/a.md": A, "dir/b.md": B }) {
	const server = makeServer(`old-name-new${++runs}`, texts);
	const first = await movingDevice(server, () => 1);
	await tick(60);
	const d = await restarted(server, first);
	const [a, b] = [...server.notes.values()] as any[];
	return { server, d, a, b };
}

/** The user makes a note and goes on typing in it. */
async function make(d: any, path: string) {
	await d.app.vault.create(path, NEW);
	await tick(80);
	await settle(d);
	d.save(path, MORE);
	await tick(80);
	await settle(d);
}

/** What `id-map-bijective` reports, null when the two directions agree. */
function mismatch(d: any) {
	const check = STANDARD_INVARIANTS.find((i) => i.id === "id-map-bijective");
	return check?.check({
		mappedPaths: new Set(Object.keys(d.map.toJSON())),
		idForPath: (p: string) => d.map.get(p),
		pathForId: (id: string) => d.map.pathForId(id),
	} as any);
}

const live = (server: Server) =>
	Object.fromEntries(
		[...server.notes.values()].filter((n) => !n.deleted).map((n) => [n.path, server.text(n)]),
	);

/** The server and the disk have exactly `files`, now and after one more start. */
async function expectNotes(server: Server, d: any, files: Record<string, string>) {
	expect(mismatch(d)).toBeNull();
	expect(live(server)).toEqual(files);
	expect(Object.fromEntries(d.disk)).toEqual(files);
	const next = await restarted(server, d);
	const found = [mismatch(next), live(server), Object.fromEntries(next.disk)];
	await next.end();
	expect(found).toEqual([null, files, files]);
}

for (const by of ["this device", "another device"])
	for (const again of [false, true])
		test(`a note renamed by ${by}${again ? ", then a restart" : ""}`, async () => {
			const { server, d: first, a } = await start();
			let d = first;
			if (by === "this device") d.rename("dir/a.md", "dir/c.md");
			else server.renameNote(a, "dir/c.md", true);
			await tick(60);
			await settle(d);
			if (again) d = await restarted(server, d);
			await make(d, "dir/a.md");
			expect(a.path).toBe("dir/c.md");
			await expectNotes(server, d, { "dir/a.md": MORE, "dir/b.md": B, "dir/c.md": A });
		});

for (const by of ["this device", "another device"])
	test(`a folder renamed by ${by}`, async () => {
		const { server, d } = await start();
		if (by === "this device") d.rename("dir", "new");
		else server.renameFolder("dir", "new", true);
		await tick(100);
		await settle(d);
		if (!d.app.vault.getAbstractFileByPath("dir")) await d.app.vault.createFolder("dir");
		await make(d, "dir/a.md");
		await expectNotes(server, d, { "dir/a.md": MORE, "new/a.md": A, "new/b.md": B });
	});

test("offline: the new note is made right after the rename", async () => {
	const { server, d } = await start();
	await d.connect(false);
	d.rename("dir/a.md", "dir/c.md");
	await d.app.vault.create("dir/a.md", NEW);
	await tick(60);
	d.save("dir/a.md", MORE);
	await tick(60);
	await d.connect(true);
	await settle(d);
	await expectNotes(server, d, { "dir/a.md": MORE, "dir/b.md": B, "dir/c.md": A });
});

for (const [by, renamed] of [
	["this device", true],
	["another device", true],
	["this device", false],
	["another device", false],
] as const)
	test(`the ${renamed ? "renamed " : ""}note is deleted by ${by}`, async () => {
		const { server, d, a } = await start();
		if (renamed) d.rename("dir/a.md", "dir/c.md");
		await tick(60);
		await settle(d);
		if (by === "this device") {
			await d.app.fileManager.trashFile(d.file(a.path));
			await tick(20);
			await d.connect(false); // a join sends what is queued
			await d.connect(true);
		} else server.remove(a, true);
		await tick(60);
		await settle(d);
		expect(a.deleted).toBe(true);
		await make(d, "dir/a.md");
		expect(a.deleted).toBe(true);
		await expectNotes(server, d, { "dir/a.md": MORE, "dir/b.md": B });
	});

/** `ids` as an older version saved them: `path` still names the note that left. */
async function withStale(server: Server, d: any, path: string, id: string, last: boolean) {
	const ids = d.map.toJSON();
	d.map.toJSON = () => (last ? { ...ids, [path]: id } : { [path]: id, ...ids });
	return restarted(server, d);
}

for (const last of [false, true])
	test(`an entry an older version left in data.json, ${last ? "after" : "before"} the true one`, async () => {
		const { server, d: first, a } = await start({ "dir/c.md": A, "dir/b.md": B });
		const d = await withStale(server, first, "dir/a.md", a.id, last);
		await make(d, "dir/a.md");
		await expectNotes(server, d, { "dir/a.md": MORE, "dir/b.md": B, "dir/c.md": A });
	});

for (const last of [false, true])
	test(`the refused note is there already, its old entry ${last ? "after" : "before"} the true one`, async () => {
		const { server, d: first, a } = await start({ "dir/c.md": A, "dir/b.md": B });
		first.disk.set("dir/a.md", NEW); // never sent
		const d = await withStale(server, first, "dir/a.md", a.id, last);
		d.save("dir/a.md", MORE);
		await tick(80);
		await settle(d);
		await expectNotes(server, d, { "dir/a.md": MORE, "dir/b.md": B, "dir/c.md": A });
	});

test("two notes trade names, then one leaves its new name", async () => {
	const { server, d, a, b } = await start();
	d.rename("dir/a.md", "dir/tmp.md");
	await tick(60);
	await settle(d);
	d.rename("dir/b.md", "dir/a.md");
	await tick(60);
	await settle(d);
	d.rename("dir/tmp.md", "dir/b.md");
	await tick(60);
	await settle(d);
	expect([a.path, b.path]).toEqual(["dir/b.md", "dir/a.md"]);
	expect(mismatch(d)).toBeNull();
	d.rename("dir/b.md", "dir/c.md");
	await tick(60);
	await settle(d);
	await make(d, "dir/b.md");
	await expectNotes(server, d, { "dir/a.md": B, "dir/b.md": MORE, "dir/c.md": A });
});

for (const crash of [false, true])
	test(`the app ends while the file is being moved${crash ? ", by a crash" : ""}: the file is still the note's`, async () => {
		const { server, d: first, a } = await start();
		let asked = false;
		first.app.vault.rename = () => {
			asked = true;
			return new Promise(() => {}); // the app is gone before the disk gets to it
		};
		server.renameNote(a, "dir/c.md", false);
		first.map.set("dir/c.md", a.id); // as the news that its document is ready does
		for (let i = 0; i < 100 && !asked; i++) await tick(5);
		expect([asked, first.map.pathForId(a.id)]).toEqual([true, "dir/c.md"]);
		await tick(5);
		expect(first.map.get("dir/a.md")).toBe(a.id);
		const d = await restarted(server, first, crash);
		await expectNotes(server, d, { "dir/b.md": B, "dir/c.md": A });
	});

test("a file refused as an old copy is reported once, also with diagnostics off", async () => {
	const { d, a } = await start();
	const log = initRemoteLog();
	const shipped: string[] = [];
	const anomaly = spyOn(log, "anomaly").mockImplementation((_: string, code: string) => {
		shipped.push(code);
	});
	const warn = spyOn(log, "warn").mockImplementation((_: string, line: string) => {
		if (line.includes("moved on")) shipped.push("warn");
	});
	try {
		// Another device's index claims the note at two names, and both have a file.
		const claims = d.map.store.map;
		claims.set("dir/a.md", { note_id: a.id });
		claims.set("dir/c.md", { note_id: a.id });
		d.save("dir/a.md", `${A}0`, false);
		await d.app.vault.create("dir/c.md", A);
		for (const more of ["1", "2", "3"]) {
			d.save("dir/a.md", `${A}${more}`);
			await d.engine.pushFile(d.file("dir/a.md"), true);
		}
		expect(shipped.filter((s) => s === "warn" || s === "old_copy_not_pushed")).toEqual([
			"warn",
			"old_copy_not_pushed",
		]);
	} finally {
		anomaly.mockRestore();
		warn.mockRestore();
		await destroyRemoteLog();
	}
});

test("another device renames a note onto a name a new file here has: the old file is no new note", async () => {
	const { server, d, a } = await start();
	await d.app.vault.create("dir/c.md", NEW); // not sent yet
	// The shared index names the new path first, then the rename is announced.
	const doc = d.map.store.doc as Y.Doc;
	const peer = new Y.Doc();
	const [name] = [...doc.share.keys()] as [string];
	const claims = peer.getMap(name);
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
	peer.transact(() => {
		claims.set("dir/c.md", { note_id: a.id });
		claims.delete("dir/a.md");
	});
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), "peer");
	server.renameNote(a, "dir/c.md", true);
	d.save("dir/a.md", `${A}\nMine.\n`);
	await tick(60);
	await settle(d);
	const texts = live(server);
	const kept = [...Object.values(texts), ...d.disk.values()].join(); // a copy can still wait to be sent
	await d.end();
	expect(Object.keys(texts)).not.toContain("dir/a.md"); // the name the note left
	expect(texts["dir/c.md"]).toBe(A);
	expect(kept).toContain("Mine.");
	expect(kept).toContain("Buy a map.");
});
