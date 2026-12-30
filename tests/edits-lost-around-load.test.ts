/** Edits made while a note's stored text loads, after rows or stores were lost
 *  (#953). Each one was gone, or the note's text was there twice. */
import { expect, test } from "bun:test";
import { createdNotes } from "./helpers/created-notes";
import { openEditors } from "./helpers/open-editor";
import { BASE, device, PATH, tick, upsertChange } from "./helpers/room-device";
import { times } from "./helpers/times";

const FENCE = "---\na: 1\n---\n";

async function deviceWithServer(base = BASE, lagMs = 0, unseen = false) {
	const d: any = await device(base, { unseen });
	let seq = 2;
	const notes = createdNotes(d, () => ++seq);
	d.engine.setCrdtPorts(
		notes.ports(
			async (answer) => {
				await tick(lagMs);
				return answer();
			},
			() => [upsertChange(d.id, PATH, base, notes.state(d.id).head, 2), ...notes.rows()],
		),
	);
	return d;
}

for (const after of [0, 4, 8, 12, 16, 20, 30])
	test(`an edit stays when the server's text loads before the editor binds, ${after} ms`, async () => {
		const d = await deviceWithServer(`${FENCE}${BASE}\n`, 20);
		d.connect(false);
		await d.restart({ rows: {}, docs: "gone" });
		d.connect(true);
		const editors = openEditors(d);
		await d.save(PATH, `${FENCE}${BASE}\n<file>\n`);
		await tick(after);
		const pane = editors.open(PATH);
		d.reg.enroll(d.id, "test");
		await tick(100);
		pane.close();
		await tick(60);
		editors.end();
		expect([...d.disk.values()].join()).toContain("<file>");
	});

test("a file is not put into an empty doc beside the server's text when only the rows are lost", async () => {
	const d = await deviceWithServer(BASE, 0, true);
	d.connect(true);
	await d.engine.catchupViaSeqReplay();
	expect(d.map.get(PATH)).toBe(d.id);
	d.connect(false);
	await d.restart({ rows: {}, docs: "gone" });
	await d.reg.applyLocalEdit(d.id, `${BASE} <file>`);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(60);
	expect(times(d.text(), BASE)).toBe(1);
});

test("an edit is sent when the browser has closed the note's store", async () => {
	const d = await deviceWithServer();
	d.connect(true);
	await d.reg.hasAnyHistory(d.id);
	const { persistence } = d.reg.entries.get(d.id);
	(await persistence._db).close();
	d.reg.enroll(d.id, "test");
	await tick(20);
	await d.reg.applyLocalEdit(d.id, `${BASE} <file>`).catch(() => {});
	await tick(60);
	expect(d.text()).toContain("<file>");
});

test("a file's edit does not count as synced while its create runs", async () => {
	const d = await deviceWithServer(BASE, 40);
	d.connect(true);
	await d.restart({ rows: {} });
	await d.save(PATH, `${BASE} <file>`);
	while (!d.engine.creatingPaths.has(PATH)) await tick(1);
	d.engine.stageConvergence(d.id, PATH, "s1", BASE, 1, 1);
	await d.engine.commitCrdtConvergence(d.id);
	await tick(150);
	expect(d.disk.get(PATH)).toContain("<file>");
	expect(d.text()).toContain("<file>");
});

test("a look into the stored doc does not free it under an editor that asks for it", async () => {
	const d = await deviceWithServer();
	d.connect(false);
	await d.restart();
	const look = d.reg.hasAnyHistoryTransient(d.id);
	const { ready } = d.reg.residentText(d.id);
	await ready;
	await look;
	await tick(20);
	expect(d.reg.hasDoc(d.id)).toBe(true);
});
