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
