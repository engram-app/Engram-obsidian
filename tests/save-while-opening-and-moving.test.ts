/** Another device renames a note, its file is still on the way, and the user opens it
 *  there and types. The editor is not live yet when Obsidian saves, so that text is in
 *  no doc. Recorded as synced, the next text of the server replaced it (#982). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { fnv1a } from "../src/content-hash";
import { projectNoteDoc } from "../src/crdt/frontmatter-codec";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Day\n\nfirst line here\n\nlast line here\n";
const A = "dir/a.md";
const X = "dir/x.md";
setDefaultTimeout(30_000); // a slow CI runner

for (const moving of [true, false])
	test(`typing saved while the editor still opens is kept, file on its way: ${moving}`, async () => {
		const server = makeServer(`savemove${moving}`, { [A]: TEXT });
		const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
		const d: any = await movingDevice(server, () => 1);
		await tick(60);
		await d.catchUp();
		d.engine.recordCrdtBaseline(A, TEXT); // synced before
		const editors = openEditors(d);
		d.editors.moved = editors.moved;
		let letMove = () => {};
		const { rename } = d.app.vault;
		if (moving) {
			const held = new Promise<void>((done) => {
				letMove = done;
			});
			d.app.vault.rename = async (...a: unknown[]) => {
				await held;
				return rename(...a);
			};
			server.renameNote(note, X, true);
			await waitFor(() => d.map.pathForId(note.id) === X, "the id is at the new path", 5000);
		}
		let letOpen = () => {};
		const opening = new Promise<void>((done) => {
			letOpen = done;
		});
		const keep = d.engine.keepFileEditNow.bind(d.engine);
		d.engine.keepFileEditNow = async (id: string) => {
			await opening;
			return keep(id);
		};
		const pane = editors.open(A);
		await tick(20);
		expect(pane.isLive()).toBe(false);
		pane.type(TEXT.indexOf("first line here") + 15, " MINE");
		pane.save();
		await tick(20);
		const typed = d.disk.get(A) as string;
		expect(typed).toContain("MINE");
		const rows = [A, X].map((p) => d.engine.syncState.get(p)?.hash);
		expect(rows).not.toContain(fnv1a(typed));

		server.edit(note, 4, " THEIRS");
		await tick(60);
		letMove();
		await tick(60);
		letOpen();
		await waitFor(() => server.text(note).includes("MINE"), "sent", 5000).catch(() => {});
		await tick(100);
		pane.close();
		await tick(100);
		const files = Object.fromEntries(d.disk);
		editors.end();
		await d.end();
		const want = TEXT.replace("first line here", "first line here MINE").replace(
			"last line here",
			"last line here THEIRS",
		);
		expect({ server: server.text(note), files }).toEqual({
			server: want,
			files: { [moving ? X : A]: want },
		});
	});

test("properties and text saved by a live editor are sent, file on its way", async () => {
	const server = makeServer("savemovelive", { [A]: TEXT });
	const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	await d.catchUp();
	d.save(A, `---\ntitle: one\n---\n${TEXT}`);
	await waitFor(() => projectNoteDoc(note.doc).includes("title: one"), "properties sent", 5000);
	const editors = openEditors(d);
	d.editors.moved = editors.moved;
	let letMove = () => {};
	const held = new Promise<void>((done) => {
		letMove = done;
	});
	const { rename } = d.app.vault;
	d.app.vault.rename = async (...a: unknown[]) => {
		await held;
		return rename(...a);
	};
	server.renameNote(note, X, true);
	await waitFor(() => d.map.pathForId(note.id) === X, "the id is at the new path", 5000);
	const pane = editors.open(A);
	await waitFor(() => pane.isLive(), "the editor is live", 5000);
	pane.type(pane.text().indexOf("first line here") + 15, " MINE");
	pane.type(pane.text().indexOf("title: one") + 10, "MORE");
	pane.save();
	await tick(20);
	const typed = d.disk.get(A) as string;
	// One row, where the id is: none at the old path.
	expect(d.engine.syncState.get(X)?.hash).toBe(fnv1a(typed));
	expect(d.engine.syncState.has(A)).toBe(false);
	server.edit(note, 4, " THEIRS");
	await tick(60);
	letMove();
	await tick(200);
	pane.close();
	await tick(100);
	const files = Object.fromEntries(d.disk);
	editors.end();
	await d.end();
	const want = typed.replace("last line here", "last line here THEIRS");
	expect(want).toContain("title: oneMORE");
	expect({ server: projectNoteDoc(note.doc), files }).toEqual({
		server: want,
		files: { [X]: want },
	});
});
