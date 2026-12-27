/** A note with an unsent edit is renamed by another device, and another note takes
 *  its old name before this device has moved the file (#865). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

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
