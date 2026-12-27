/** Another device renames a folder while this one works on a note in it (#865). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n";
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

async function device(files: Record<string, string>) {
	const server = makeServer(`folder-move${++runs}`, files);
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	return { server, d };
}

test("a save right after the file moved into a folder that was there: still one note", async () => {
	const { server, d } = await device({ "old/a.md": TEXT });
	await d.app.vault.createFolder("new"); // so each file moves on its own, before its id
	const follow = d.engine.renameFollowingIdentity.bind(d.engine);
	let pushed = false;
	d.engine.renameFollowingIdentity = async (...a: unknown[]) => {
		const moved = await follow(...a);
		if (!pushed && d.file("new/a.md")) {
			pushed = true;
			d.save("new/a.md", `${TEXT}MINE\n`, true);
			await d.engine.pushFile(d.file("new/a.md")); // before the ids follow
		}
		return moved;
	};
	expect(server.renameFolder("old", "new", true)).toBeTruthy();
	await waitFor(() => pushed, "the file has moved", 5000);
	await tick(80);
	await d.catchUp();
	await waitFor(
		() => [...server.notes.values()].some((n) => server.text(n).includes("MINE")),
		"the edit is on the server",
		5000,
	);
	const notes = [...server.notes.values()].filter((n) => !n.deleted);
	const files = Object.fromEntries(d.disk);
	await d.end();
	expect(notes.map((n) => n.path)).toEqual(["new/a.md"]);
	expect(server.text(notes[0] as (typeof notes)[number])).toBe(`${TEXT}MINE\n`);
	expect(files).toEqual({ "new/a.md": `${TEXT}MINE\n` });
});

test("the folder is renamed while a conflict copy is written: the copy is beside the note", async () => {
	const { d } = await device({ "old/a.md": TEXT });
	const { create } = d.app.vault;
	let first = true;
	d.app.vault.create = async (...a: unknown[]) => {
		if (first) {
			first = false;
			d.map.rename("old/a.md", "new/a.md");
			await d.app.vault.rename(d.app.vault.getAbstractFileByPath("old"), "new");
		}
		return create(...a);
	};
	expect(await d.engine.keepConflictCopy("old/a.md", "my text\n")).toBe(true);
	const copies = [...d.disk].filter(([path]) => path.includes("conflict"));
	await d.end();
	expect(copies).toHaveLength(1);
	expect(copies[0][0]).toStartWith("new/a (conflict");
	expect(copies[0][1]).toBe("my text\n");
});

async function twoNotes() {
	const server = makeServer(`gap${++runs}`, { "old/a.md": TEXT, "old/b.md": TEXT });
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	await d.app.vault.createFolder("new");
	return { server, d };
}
const alive = (server: any) =>
	[...server.notes.values()]
		.filter((n: any) => !n.deleted)
		.map((n: any) => n.path)
		.sort();

/** `act` runs when new/a.md is there and its id has not followed. */
async function moveWith(server: any, d: any, act: () => unknown) {
	const follow = d.engine.renameFollowingIdentity.bind(d.engine);
	let did = false;
	d.engine.renameFollowingIdentity = async (...a: unknown[]) => {
		const moved = await follow(...a);
		if (!did && d.file("new/a.md")) {
			did = true;
			await act();
			await tick(10);
		}
		return moved;
	};
	server.renameFolder("old", "new", true);
	await waitFor(() => did, "the file has moved", 5000);
	await tick(200);
	await d.catchUp();
	await tick(150);
}

test("a file that cannot move yet keeps its note", async () => {
	const { server, d } = await twoNotes();
	const { rename } = d.app.vault;
	let locked = true;
	d.app.vault.rename = async (f: any, to: string) => {
		if (locked && f.path === "old/a.md") throw new Error("EBUSY");
		return rename(f, to);
	};
	const note = [...server.notes.values()][0] as any;
	server.renameFolder("old", "new", false); // the per-note events come later
	const m = server.manifest();
	const row = m.folders.find((f) => f.name === "new") as any;
	await d.engine.onFolderChanged({ ...row, seq: m.change_seq });
	d.save("old/a.md", `${TEXT}MINE\n`);
	await tick(60);
	server.edit(note, 0, " THEIRS");
	await tick(100);
	locked = false;
	await d.engine.retryStuckMoves();
	await d.catchUp();
	await tick(150);
	const paths = [...d.disk.keys()].sort();
	await d.end();
	expect(paths).toEqual(["new/a.md", "new/b.md"]);
	expect(server.text(note)).toBe("# Trip THEIRS\n\nBook the train.\nMINE\n");
});

test("the user renames the file before its id follows: still one note", async () => {
	const { server, d } = await twoNotes();
	await moveWith(server, d, () => d.rename("new/a.md", "new/z.md"));
	const paths = [...d.disk.keys()].sort();
	await d.end();
	expect(alive(server)).toEqual(["new/b.md", "new/z.md"]);
	expect(paths).toEqual(["new/b.md", "new/z.md"]);
});

test("the user deletes the file before its id follows: the delete is sent", async () => {
	const { server, d } = await twoNotes();
	const note = [...server.notes.values()][0] as any;
	const sent: string[] = [];
	const enqueue = d.engine.crdtEnqueue;
	d.engine.crdtEnqueue = (op: any) => {
		if (op.kind === "delete") sent.push(op.docId);
		return enqueue(op);
	};
	await moveWith(server, d, () => d.app.fileManager.trashFile(d.file("new/a.md")));
	await d.end();
	expect(sent).toEqual([note.id]);
});

test("the user renames a file another device's rename is about to move: the user's name stays", async () => {
	const { server, d } = await device({ "old/a.md": TEXT });
	const note = [...server.notes.values()][0] as any;
	const { createFolder } = d.app.vault;
	let did = false;
	d.app.vault.createFolder = async (path: string) => {
		const made = await createFolder(path);
		if (path === "new" && !did) {
			did = true; // the id is at new/a.md, the file is about to follow
			await d.rename("old/a.md", "old/mine.md");
			await tick(10);
		}
		return made;
	};
	server.renameNote(note, "new/a.md", true);
	await waitFor(() => did, "the move has begun", 5000);
	await tick(200);
	await d.catchUp();
	await tick(150);
	const paths = [...d.disk.keys()];
	await d.end();
	expect(paths).toEqual(["old/mine.md"]);
	expect(alive(server)).toEqual(["old/mine.md"]);
});

test("the user finishes a stuck move by hand: the note keeps its id", async () => {
	const { server, d } = await twoNotes();
	const { rename } = d.app.vault;
	d.app.vault.rename = async (f: any, to: string) => {
		if (f.path === "old/a.md") throw new Error("EBUSY");
		return rename(f, to);
	};
	const note = [...server.notes.values()][0] as any;
	server.renameFolder("old", "new", false); // the per-note events come later
	const m = server.manifest();
	const row = m.folders.find((f) => f.name === "new") as any;
	await d.engine.onFolderChanged({ ...row, seq: m.change_seq });
	await d.app.vault.create("new/a.md", TEXT);
	await tick(40);
	await d.app.fileManager.trashFile(d.file("old/a.md"));
	await tick(60);
	const id = d.map.get("new/a.md");
	d.save("new/a.md", `${TEXT}MINE\n`);
	await tick(100);
	const paths = alive(server);
	await d.end();
	expect(id).toBe(note.id);
	expect(paths).toEqual(["new/a.md", "new/b.md"]);
	expect(server.text(note)).toBe(`${TEXT}MINE\n`);
});
