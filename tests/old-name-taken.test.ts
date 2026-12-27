/** A note with an unsent edit is renamed by another device, and another note takes
 *  its old name before this device has moved the file (#865). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

setDefaultTimeout(30_000); // a slow CI runner

const A = "# A\n\nBook the train.\n";
const B = "# B\n\nWater the plants.\n";
let runs = 0;

test("each note keeps its own text, and the offline edit is kept", async () => {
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
	d.connect(true);
	await d.catchUp();
	await tick(300);
	await d.catchUp();
	await tick(150);
	const files = Object.fromEntries(d.disk);
	await d.end();
	expect([server.text(a), server.text(b)]).toEqual([`# A THEIRS\n\nBook the train.\nMINE\n`, B]);
	expect(files).toEqual({ "dir2/a.md": server.text(a), "dir/a.md": B });
});
