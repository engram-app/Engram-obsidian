/** A note with an unsent edit is renamed by another device, and another note takes
 *  its old name before this device has moved the file (#865). */
import { expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { fnv1a } from "../src/content-hash";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(30_000); // a slow CI runner

const A = "# A\n\nBook the train.\n";
const B = "# B\n\nWater the plants.\n";
let runs = 0;

/** The offline edit, and the renames the device hears of when it is back. */
async function backOnline() {
	const server = makeServer(`old-name${++runs}`, { "dir/a.md": A, "dir/b.md": B });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a, b] = [...server.notes.values()] as any[];
	d.connect(false);
	d.save("dir/a.md", `${A}MINE\n`);
	server.edit(a, 0, " THEIRS");
	server.renameNote(a, "dir2/tmp.md", false);
	server.renameNote(b, "dir/a.md", false);
	server.renameNote(a, "dir2/a.md", false); // last, so the other note's rename is heard first
	const settle = async () => {
		d.connect(true);
		await d.catchUp();
		await tick(300);
		await d.catchUp();
		await tick(150);
		const files = Object.fromEntries(d.disk);
		await d.end();
		return files;
	};
	const each = () => {
		expect([server.text(a), server.text(b)]).toEqual([
			"# A THEIRS\n\nBook the train.\nMINE\n",
			B,
		]);
		return { "dir2/a.md": server.text(a), "dir/a.md": B };
	};
	return { server, d, b, settle, each };
}

test("each note keeps its own text, and the offline edit is kept", async () => {
	const { settle, each } = await backOnline();
	expect(await settle()).toEqual(each());
});

test("the edit is sent when the other note has the name and the file is still there", async () => {
	const { d, b, settle, each } = await backOnline();
	const { rename } = d.app.vault;
	let sent = false;
	d.app.vault.rename = async (f: any, to: string) => {
		if (f.path === "dir/a.md" && !sent) {
			sent = true;
			// The other note must wait for this move: then it never has the name here.
			for (let i = 0; i < 50 && d.map.get("dir/a.md") !== b.id; i++) await tick(2);
			await d.engine.pushFile(f);
		}
		return rename(f, to);
	};
	const files = await settle();
	expect(sent).toBe(true);
	expect(files).toEqual(each());
});

/** `act` runs while the other note has the name and the file is still there. What
 *  the plugin knows of the other note right after it. */
async function whileTaken(act: (d: any, file: any) => Promise<unknown>) {
	const at = await backOnline();
	const { d, b } = at;
	const { createFolder } = d.app.vault;
	let known: { id: string | null; row: boolean } | undefined;
	d.app.vault.createFolder = async (path: string) => {
		const made = await createFolder(path);
		if (path === "dir2" && !known) {
			d.map.set("dir/a.md", b.id); // as the server's list of notes does
			const file = d.file("dir/a.md");
			await act(d, file);
			await tick(10);
			known = { id: d.map.get("dir/a.md"), row: d.engine.syncState.has("dir/a.md") };
		}
		return made;
	};
	const files = await at.settle();
	expect(at.server.text(b)).toBe(B);
	expect([b.path, !!b.deleted]).toEqual(["dir/a.md", false]);
	return { ...at, files, known };
}

test("the user renames that file: the other note keeps its name", async () => {
	const { b, files, known } = await whileTaken((d) => d.rename("dir/a.md", "dir/mine.md"));
	expect(known?.id).toBe(b.id);
	expect(Object.values(files).join("")).toContain("MINE");
});

test("the user deletes that file: the other note is not deleted", async () => {
	const { b, known } = await whileTaken((d, f) => d.app.fileManager.trashFile(f));
	expect(known?.id).toBe(b.id);
});

test("two notes trade names while an edit of one is taken in: neither gets the other's text", async () => {
	const B = "# B\n\nWater the plants.\n";
	const C = "# C\n\nBook the train.\n";
	const server = makeServer("trade", { "dir/b.md": B, "dir/c.md": C });
	const d: any = await movingDevice(server, () => 1);
	const [b, c] = [...server.notes.values()] as any[];
	const { applyLocalEdit } = d.reg;
	let row: number | undefined;
	let pushed = false;
	d.reg.applyLocalEdit = async function (...args: unknown[]) {
		const taken = await applyLocalEdit.apply(this, args);
		if (row !== undefined) return taken;
		row = 0;
		server.renameNote(c, "tmp/c.md", false);
		server.renameNote(b, "dir/c.md", false);
		server.renameNote(c, "dir/b.md", false);
		await d.engine.reconcileNoteIdMapFromManifest(); // the ids trade, the files have not yet
		setTimeout(() => {
			row = d.engine.syncState.get("dir/b.md")?.hash;
			void d.engine.pushFile(d.file("dir/b.md")).finally(() => {
				pushed = true;
			});
		}, 0);
		return taken;
	};
	d.save("dir/c.md", `${C}MINE\n`);
	await waitFor(() => pushed, "the other note's file is pushed", 20_000);
	const sent = () => (server.text(b) + server.text(c)).includes("MINE");
	await waitFor(sent, "the edit is sent", 20_000);
	await tick(150); // a text that goes to the wrong note can come later
	const texts = [server.text(b), server.text(c)];
	await d.end();
	expect(row).toBe(fnv1a(B)); // the file there is still the other note's
	expect(texts).toEqual([B, `${C}MINE\n`]);
});

test("a renamed folder of many notes: finding a file's note is one lookup", async () => {
	const files = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`dir/n${i}.md`, A]));
	const server = makeServer("many", files);
	const d: any = await movingDevice(server, () => 1);
	server.renameFolder("dir", "new", true);
	await d.catchUp();
	await tick(200);
	const following = d.engine.followingFiles;
	let scanned = 0;
	following[Symbol.iterator] = function* () {
		scanned++;
		yield* Map.prototype[Symbol.iterator].call(following);
	};
	d.save("new/n1.md", `${A}MINE\n`);
	await tick(100);
	await d.app.fileManager.trashFile(d.file("new/n2.md"));
	await tick(100);
	const at = d.engine.noteOfFile(d.file("new/n1.md"));
	await d.end();
	expect(at).toBe("many-n1");
	expect(scanned).toBe(0);
});

test("a note passes through a name whose file has not left: the file stays the first note's", async () => {
	const B = "# B\n\nWater the plants.\n";
	const server = makeServer("through", { "dir/a.md": A, "dir/b.md": B });
	const d: any = await movingDevice(server, () => 1);
	const [a, b] = [...server.notes.values()] as any[];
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
	server.renameNote(b, "dir/y.md", false);
	move("dir/a.md", "far/a.md");
	move("dir/b.md", "dir/a.md");
	move("dir/a.md", "dir/y.md");
	const owner = d.engine.noteOfFile(d.file("dir/a.md"));
	d.rename("dir/a.md", "dir/mine.md");
	await tick(20);
	d.save("dir/mine.md", `${A}MINE\n`);
	await tick(60);
	for (let i = 0; i < 2; i++) {
		await d.catchUp();
		await tick(100);
	}
	await d.end();
	expect(owner).toBe(a.id);
	expect([server.text(a), server.text(b), b.path]).toEqual([`${A}MINE\n`, B, "dir/y.md"]);
});
