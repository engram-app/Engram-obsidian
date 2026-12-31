import { expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n";
type Note = Parameters<ReturnType<typeof makeServer>["edit"]>[0];

test("a rename by the user right after our move is sent", async () => {
	const server = makeServer("after", { "dir/a.md": TEXT });
	const d = await movingDevice(server, () => 1);
	const [note] = [...server.notes.values()] as [Note];
	server.renameNote(note, "dir/c.md", true);
	await waitFor(() => d.disk.has("dir/c.md"), "our move");
	await d.settled();
	d.rename("dir/c.md", "dir/mine.md");
	await tick(200);
	await d.catchUp();
	await d.settled();
	const out = { server: note.path, disk: [...d.disk.keys()] };
	await d.end();
	expect(out).toEqual({ server: "dir/mine.md", disk: ["dir/mine.md"] });
});

test("the user renames the folder while our move of a file in it runs: the other device's move stays", async () => {
	const server = makeServer("folder", {
		"dir/a.md": TEXT,
		"dir/z.md": "# Z\n",
		"other/k.md": "# K\n",
	});
	server.answersFolderOps = true;
	let slow = 0;
	const d = await movingDevice(server, (what) => (what === "write" ? slow : 1));
	const [note] = [...server.notes.values()] as [Note];
	const file = d.file("dir/a.md");
	slow = 60;
	server.renameNote(note, "other/c.md", true);
	await waitFor(() => d.engine.renaming.has(file), "our move");
	d.rename("dir", "dir2");
	slow = 0;
	await tick(400);
	await d.catchUp();
	await d.settled();
	await tick(100);
	const out = { server: note.path, disk: [...d.disk.keys()].sort() };
	await d.end();
	expect(out).toEqual({ server: "other/c.md", disk: ["dir2/z.md", "other/c.md", "other/k.md"] });
});
