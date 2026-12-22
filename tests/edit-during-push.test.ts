/** An edit made while a push of the same note is running must go out after it,
 *  not wait for the next edit or sync (seen in the #804 race runs). */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { seedContentInto } from "../src/crdt/note-seed";
import { fmVault } from "./helpers/first-sync-fm";

const PATH = "Notes/Busy.md";
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

test("an edit during a running push is pushed when that push ends", async () => {
	const d = fmVault({ [PATH]: "one\n" });
	const id = d.ids.get(PATH) as string;
	const file = d.files.get(PATH);
	const server = new Y.Doc();
	seedContentInto(server, server.getText("content"), "one\n", false);
	await d.engine.applyPushedNoteUpdate(id, Y.encodeStateAsUpdate(server), "h", 0);
	expect(await d.reg.projectedText(id)).toBe("one\n");

	d.engine.pushing.add(PATH); // a push that has read the file already
	d.disk.set(PATH, "one\ntwo\n");
	d.engine.handleModify(file);
	await settle();
	expect(await d.reg.projectedText(id)).toBe("one\n");

	d.engine.pushing.delete(PATH);
	await settle();
	expect(await d.reg.projectedText(id)).toBe("one\ntwo\n");
	expect(d.diskSynced(PATH).synced).toBe(true);
	expect(d.engine.debounceTimers.size).toBe(0);
	await d.reg.destroyAll();
});
