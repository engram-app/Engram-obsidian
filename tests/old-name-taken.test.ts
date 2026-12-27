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
	return { d, b, settle, each };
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
