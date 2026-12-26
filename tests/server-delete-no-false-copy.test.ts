/** A note is deleted on another device while its file here holds only text
 *  the server sent: no conflict copy may stay behind (#885). An edit saved in
 *  the same moment still gets one. */
import { expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

const BASE = "# Trip\n\nBook the train.\n";
const PATH = "dir/a.md";
let runs = 0;

async function synced(eventMs = 1) {
	const server = makeServer(`false-copy${++runs}`, { [PATH]: BASE });
	const d: any = await movingDevice(server, (what) => (what === "event" ? eventMs : 1));
	const note = [...server.notes.values()][0] as NonNullable<Parameters<typeof server.edit>[0]>;
	return { server, d, note };
}

test("a server edit is being written when the delete arrives: no copy", async () => {
	for (const at of [0, 1, 2, 3, 4, 5, 7, 9]) {
		const { server, d, note } = await synced(6);
		server.edit(note, 0, " THEIRS");
		await tick(at);
		server.remove(note, true);
		await tick(120);
		const left = [...d.disk.keys()];
		await d.end();
		expect({ at, left }).toEqual({ at, left: [] });
	}
});

/** Saves an edit at the moment `during` runs for the note: after the file was
 *  asked about, before it is removed. */
async function editDuring(during: "shouldKeepDriftCopy" | "trashKeeping") {
	const { server, d, note } = await synced(6);
	const real = d.engine[during].bind(d.engine);
	let saved = false;
	d.engine[during] = async (...args: unknown[]) => {
		const first = !saved;
		saved = true;
		if (first && during === "trashKeeping") d.save(PATH, `${BASE}MINE\n`, false);
		const answer = await real(...args);
		if (first && during === "shouldKeepDriftCopy") d.save(PATH, `${BASE}MINE\n`, false);
		return answer;
	};
	server.remove(note, true);
	await tick(120);
	const left = [...d.disk.entries()] as [string, string][];
	await d.end();
	return { saved, left };
}

for (const during of ["shouldKeepDriftCopy", "trashKeeping"] as const)
	test(`an edit saved during ${during} is in a copy`, async () => {
		const { saved, left } = await editDuring(during);
		expect(saved).toBe(true);
		expect(left.map(([, text]) => text)).toEqual([`${BASE}MINE\n`]);
		expect(left[0]?.[0]).toContain("(conflict");
	});
