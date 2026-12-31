/** An editor opens a note whose file is not at its recorded text, though the doc has
 *  the file's text: what an earlier editor saved while a rename ran. There is no text
 *  to merge from. Taken in as an edit it was diffed onto the doc, and a line another
 *  device wrote meanwhile read as deleted by the user, on every device (#975). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Day\n\nfirst line here\n\nlast line here\n";
const A = "dir/a.md";
setDefaultTimeout(30_000); // a slow CI runner

for (const when of [1, 2])
	test(`another device's line stays when the note is opened again, and it comes at read ${when}`, async () => {
		const server = makeServer(`indoc${when}`, { [A]: TEXT });
		const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
		const d = await movingDevice(server, () => 1);
		await tick(60);
		d.engine.recordCrdtBaseline(A, TEXT); // synced before
		await d.catchUp();
		const editors = openEditors(d as any);
		const has = (text: string) => d.reg.residentProjection(note.id).includes(text);
		const first = editors.open(A);
		await waitFor(() => first.isLive(), "the editor is live", 5000);
		server.edit(note, 2, " ONE");
		await waitFor(() => first.text().includes("ONE"), "shown", 5000);
		// To be sent again, and then recorded for the file: a text that went to a conflict copy, so not in the doc.
		const copied = TEXT.replace("first line here", "first line here MINE");
		d.engine.clearPushedBaselineForId(note.id);
		d.engine.recordCrdtBaseline(A, copied, { mergeBase: "if-doc-holds" });
		expect(await d.reg.mergeBaseOf(note.id)).toBeNull();
		// The editor's last save is not looked at before the note is opened again.
		const { handleModify, flushReleased } = d.engine;
		d.engine.handleModify = d.engine.flushReleased = () => {};
		first.close();
		await tick(20);
		expect(d.disk.get(A)).toBe(server.text(note));
		const { cachedRead } = d.app.vault;
		let reads = 0;
		let sent = false;
		d.app.vault.cachedRead = async (f: { path: string }) => {
			const text = await cachedRead(f);
			if (++reads === when) await other(); // before the edit is taken in
			return text;
		};
		const other = async () => {
			if (sent) return;
			sent = true;
			server.edit(note, 4, " TWO");
			await waitFor(() => has("TWO"), "it is here");
		};
		const pane = editors.open(A);
		await waitFor(() => pane.isLive(), "the editor is live", 5000);
		await other(); // the file was not looked at again
		Object.assign(d.engine, { handleModify, flushReleased });
		await tick(50);
		pane.close();
		await tick(100);
		const files = Object.fromEntries(d.disk);
		editors.end();
		await d.end();
		const want = TEXT.replace("first line here", "first line here ONE").replace(
			"last line here",
			"last line here TWO",
		);
		expect({ server: server.text(note), files }).toEqual({
			server: want,
			files: { [A]: want },
		});
	});
