/** A new file changes while its create is being answered, right after the note's
 *  text was written to it. That text is in the file only: recorded as synced, it
 *  never reached the server, and the next edit was merged from a text the note
 *  never had (#941). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(30_000);
const PATH = "new.md";
let runs = 0;

/** `edits`: what the file is saved as in that moment, then later on. */
async function create(first: string, edits: string[]) {
	const server = makeServer(`late-edit${++runs}`, { "other.md": "Other.\n" });
	const d = await (await movingDevice(server, () => 1)).restart(false);
	await d.connect(true);
	const file = () => d.app.vault.getFileByPath(PATH);
	const save = (text: string) => d.app.vault.modify(file(), text);
	const [now, ...later] = edits;

	const reg = d.reg as any;
	const apply = reg.applyRemoteUpdate.bind(reg);
	let hit = false;
	reg.applyRemoteUpdate = async (id: string, ...rest: unknown[]) => {
		const mine = server.notes.get(id)?.path === PATH && !hit;
		if (mine) hit = true;
		const done = await apply(id, ...rest);
		if (mine) await save(now as string);
		return done;
	};
	await d.app.vault.create(PATH, first);
	(d.engine as any).handleModify(file());
	await waitFor(() => hit, "the create is answered", 10_000);
	for (const text of later) {
		await tick(150);
		await save(text);
	}
	const note = () => [...server.notes.values()].find((n) => n.path === PATH);
	const last = edits.at(-1) as string;
	await waitFor(() => server.text(note() as any) === last, "the last text is sent", 5000).catch(
		() => {},
	);
	await tick(100);
	const out = {
		server: server.text(note() as any),
		file: d.disk.get(PATH),
		files: [...d.disk.keys()].sort(),
	};
	await d.end();
	return out;
}

const clean = (text: string) => ({ server: text, file: text, files: [PATH, "other.md"].sort() });

test("the edit reaches the server", async () => {
	expect(await create("One.\n", ["One. Two.\n"])).toEqual(clean("One. Two.\n"));
});

test("the edits after it merge: no conflict copy, and the file is not put back", async () => {
	const edits = ["word1\n", "word2\n", "word3\n"];
	expect(await create("word0\n", edits)).toEqual(clean("word3\n"));
});
