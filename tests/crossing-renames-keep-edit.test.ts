/** Another device renames a note while its file holds an edit that is nowhere
 *  else yet, and the file cannot follow (#868): the folder it goes to is gone
 *  with a second rename, or the disk refuses. */
import { expect, spyOn, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

const TEXT = "# Trip\n\nBook the train.\n\nPack the tent.\n";
const MINE = TEXT.replace("train.", "train. <MINE>");
let runs = 0;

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
