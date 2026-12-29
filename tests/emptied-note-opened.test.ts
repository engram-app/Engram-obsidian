/** Another device deleted all text of a note, and the file here still holds it.
 *  Opening the note must not wait forever, or send the deleted text back (#265). */
import { expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { bodyWasEmptied } from "../src/crdt/note-seed";
import { openEditors } from "./helpers/open-editor";
import { device, genesisOf, PATH, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(30_000);
const TEXT = "one\ntwo\nthree\n";
const FENCE = "---\na: 1\n---\n";

/** How the file came to keep the old text. "gate": the change arrived while sync was
 *  paused. "restart": the same, then the app was restarted and opens the note offline.
 *  "unread": the doc has nothing yet, the server's state comes in with the note open. */
type How = "gate" | "restart" | "unread";

async function emptiedElsewhere(how: How, fence: string) {
	const d: any = await device(fence + TEXT, { discovered: how === "unread" });
	d.connect(true);
	await tick(20);
	const text = d.server.getText("content");
	if (how === "unread") text.delete(0, text.length);
	else {
		d.engine.setSyncBlocked(true, "test");
		const sent = new Promise<Uint8Array>((done) => d.server.once("update", done));
		text.delete(0, text.length);
		await expect(d.reg.applyRemoteUpdate(d.id, await sent)).rejects.toThrow();
		d.engine.setSyncBlocked(false, "test");
		expect(d.disk.get(PATH)).toBe(fence + TEXT);
	}
	if (how === "restart") {
		d.connect(false);
		await d.restart();
	}
	return d;
}

/** Everything that is stored on this device. */
const files = (d: any) => [...d.disk.values()].join("\n");

for (const fence of ["", FENCE])
	for (const how of ["gate", "restart", "unread"] as const) {
		const name = `${how}, properties: ${fence !== ""}`;

		test(`the editor shows the empty note and goes live: ${name}`, async () => {
			const d = await emptiedElsewhere(how, fence);
			const editors = openEditors(d);
			const pane = editors.open(PATH);
			if (how !== "restart") d.reg.enroll(d.id, "test");
			await waitFor(() => pane.isLive(), "live", 5000);
			expect(pane.text()).toBe(fence);
			d.connect(true);
			d.reg.enroll(d.id, "test");
			await tick(50);
			pane.type(pane.text().length, "NEW");
			pane.close();
			await waitFor(() => d.disk.get(PATH) === `${fence}NEW`, "the file", 5000);
			await waitFor(() => d.text() === "NEW", "the server", 5000);
			expect(d.disk.size).toBe(1);
			editors.end();
		});

		test(`text typed before that is kept in a copy: ${name}`, async () => {
			const d = await emptiedElsewhere(how, fence);
			const editors = openEditors(d);
			const pane = editors.open(PATH);
			pane.type(pane.text().length, "MINE");
			pane.save();
			d.connect(true);
			d.reg.enroll(d.id, "test");
			await waitFor(() => pane.isLive(), "live", 5000);
			pane.close();
			await tick(100);
			expect(files(d)).toContain(`${TEXT}MINE`);
			expect(d.text()).toBe("");
			editors.end();
		});
	}

test("an edit made in the file while the app was closed is kept", async () => {
	const d = await emptiedElsewhere("restart", "");
	d.disk.set(PATH, `${TEXT}MINE\n`);
	const editors = openEditors(d);
	const pane = editors.open(PATH);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await waitFor(() => pane.isLive(), "live", 5000);
	pane.close();
	await tick(100);
	expect(files(d) + d.text()).toContain("MINE");
	editors.end();
});

test("text written into the synced empty note goes into the note, not a copy", async () => {
	const d: any = await device(TEXT);
	d.connect(true);
	const sent = new Promise<Uint8Array>((done) => d.server.once("update", done));
	const text = d.server.getText("content");
	text.delete(0, text.length);
	await d.reg.applyRemoteUpdate(d.id, await sent);
	await waitFor(() => d.disk.get(PATH) === "", "the file is empty", 5000);
	d.connect(false);
	await d.restart();
	d.disk.set(PATH, "FILE\n");
	const editors = openEditors(d);
	const pane = editors.open(PATH);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await waitFor(() => pane.isLive(), "live", 5000);
	await waitFor(() => d.text() === "FILE\n", "the file's edit is sent", 5000);
	await tick(100); // the file's own event is handled too
	pane.type(pane.text().length, "TYPED");
	pane.close();
	await waitFor(() => d.text() === "FILE\nTYPED", "the server", 5000);
	expect([...d.disk]).toEqual([[PATH, "FILE\nTYPED"]]);
	editors.end();
});

test("only a deleted text proves an empty note", () => {
	const server = new Y.Doc();
	Y.applyUpdate(server, genesisOf(TEXT));
	const here = new Y.Doc();
	const text = here.getText("content");
	expect(bodyWasEmptied(text)).toBe(false);

	// A property set on another device can arrive before the text does.
	const other = new Y.Doc();
	other.getMap("frontmatter").set("a", "1");
	Y.applyUpdate(here, Y.encodeStateAsUpdate(other));
	expect(here.store.clients.size).toBe(1);
	expect(bodyWasEmptied(text)).toBe(false);

	Y.applyUpdate(here, Y.encodeStateAsUpdate(server));
	expect(bodyWasEmptied(text)).toBe(false);
	server.getText("content").delete(0, server.getText("content").length);
	Y.applyUpdate(here, Y.encodeStateAsUpdate(server));
	expect(bodyWasEmptied(text)).toBe(true);

	// An update that builds on one not here yet: the text may still come.
	const before = Y.encodeStateVector(server);
	server.getText("content").insert(0, "x");
	const mid = Y.encodeStateVector(server);
	expect(mid).not.toEqual(before);
	server.getText("content").insert(1, "y");
	Y.applyUpdate(here, Y.encodeStateAsUpdate(server, mid));
	expect(text.length).toBe(0);
	expect(bodyWasEmptied(text)).toBe(false);
});
