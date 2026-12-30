import { expect, test } from "bun:test";
import { createdNotes } from "./helpers/created-notes";
import { BASE, device, PATH, tick, upsertChange } from "./helpers/room-device";

// The order of #953. The copy of the file is a new note on the server. A test
// server that answered its create with the old note's id had `<agent>` deleted.
test("a server edit stays when a file with other text is kept in a copy", async () => {
	const d: any = await device();
	let seq = 2;
	const notes = createdNotes(d, () => ++seq);
	const row = () => upsertChange(d.id, PATH, d.text(), notes.state(d.id).head, 2);
	d.engine.setCrdtPorts(notes.ports(undefined, () => [row(), ...notes.rows()]));
	d.connect(false);
	await d.restart({ rows: {}, docs: "gone" });
	d.server.getText("content").insert(BASE.length, " <agent>");
	await d.save(PATH, `${BASE} <other-program>`);
	d.connect(true);
	await d.engine.catchupViaSeqReplay();
	await tick(100);
	expect(d.text()).toBe(`${BASE} <agent>`);
	expect(d.disk.get(PATH)).toBe(`${BASE} <agent>`);
	expect([...d.disk.values()].join()).toContain("<other-program>");
});
