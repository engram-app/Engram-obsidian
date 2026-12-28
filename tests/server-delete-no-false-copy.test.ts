/** A note is deleted on another device while its file here holds only text
 *  the server sent: no conflict copy may stay behind (#885). An edit saved in
 *  the same moment still gets one. */
import { expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const BASE = "# Trip\n\nBook the train.\n";
const PATH = "dir/a.md";
let runs = 0;

const mine = ({ d }: any) => d.save(PATH, `${BASE}MINE\n`, false);

/** The server's newer text is written to the file by the plugin itself. */
async function theirs({ server, d, note }: any) {
	server.edit(note, 0, " THEIRS");
	await waitFor(() => d.disk.get(PATH)?.includes("THEIRS"), "their text in the file");
}

/** Deletes the note on the server and runs `act` once, in the window that the
 *  engine's `during` opens. What is left on disk. `slowMs`: how long each disk
 *  call and message takes from the delete on, as on a busy machine. */
async function inWindow(
	during: "shouldKeepDriftCopy" | "trashKeeping" | "applyRemoteRemoval",
	act: (x: any) => unknown,
	o: { prep?: (x: any) => unknown; catchUp?: boolean; slowMs?: number } = {},
): Promise<string[]> {
	const server = makeServer(`false-copy${++runs}`, { [PATH]: BASE });
	let ms = 1;
	const d: any = await movingDevice(server, () => ms);
	const note = [...server.notes.values()][0] as NonNullable<Parameters<typeof server.edit>[0]>;
	const x = { server, d, note };
	await o.prep?.(x);
	ms = o.slowMs ?? ms;
	const real = d.engine[during].bind(d.engine);
	let first = true;
	// The engine catches what `act` throws: it is thrown again below.
	let acted: Promise<unknown> = Promise.resolve();
	const once = () => (acted = Promise.resolve(act(x)));
	d.engine[during] = async (...args: unknown[]) => {
		const now = first;
		first = false;
		if (now && during !== "shouldKeepDriftCopy") await once();
		const answer = await real(...args);
		if (now && during === "shouldKeepDriftCopy") await once();
		return answer;
	};
	server.remove(note, !o.catchUp);
	if (o.catchUp) await d.catchUp();
	await d.settled(); // the delete is done, however long it took
	await acted;
	await tick(300); // and no copy comes after it
	const left = [...d.disk.values()] as string[];
	await d.end();
	expect(first).toBe(false);
	return left;
}

for (const during of ["shouldKeepDriftCopy", "trashKeeping"] as const) {
	test(`a server edit written during ${during}: no copy`, async () => {
		expect(await inWindow(during, theirs)).toEqual([]);
	});

	// Slow enough that the delete is still at work 300 ms after it was sent.
	test(`a server edit written during ${during}, on a busy machine: no copy`, async () => {
		expect(await inWindow(during, theirs, { slowMs: 30 })).toEqual([]);
	});

	test(`an edit saved during ${during} is in a copy`, async () => {
		expect(await inWindow(during, mine)).toEqual([`${BASE}MINE\n`]);
	});

	test(`an edit saved during ${during}, nothing recorded for the note: in a copy`, async () => {
		const prep = ({ d, note }: any) => {
			d.engine.syncState.delete(PATH);
			d.reg.setMergeBase(note.id, null);
		};
		expect(await inWindow(during, mine, { prep })).toEqual([`${BASE}MINE\n`]);
	});

	test(`the vault is switched while an edit saved during ${during} is asked about: no copy there`, async () => {
		let switched = false;
		let copies = 0;
		await inWindow(during, (x) => {
			mine(x);
			const { engine } = x.d;
			const write = engine.writeDriftConflictCopy.bind(engine);
			engine.writeDriftConflictCopy = (...args: unknown[]) => {
				if (switched) copies++;
				return write(...args);
			};
			const ask = engine.shouldKeepDriftCopy.bind(engine);
			engine.shouldKeepDriftCopy = async (...args: unknown[]) => {
				const answer = await ask(...args);
				if (!switched) engine.resetForVaultChange();
				switched = true;
				return answer;
			};
		});
		expect(switched).toBe(true);
		expect(copies).toBe(0);
	});
}

test("a delete found by catch-up, a server edit written before the trash: no copy", async () => {
	expect(await inWindow("applyRemoteRemoval", theirs, { catchUp: true })).toEqual([]);
});

test("a delete found by catch-up, an edit saved before the trash: in a copy", async () => {
	expect(await inWindow("applyRemoteRemoval", mine, { catchUp: true })).toEqual([
		`${BASE}MINE\n`,
	]);
});

/** The server has deleted the note, and this device's queue has not come to the
 *  delete yet. `sends` puts a frame for the note on the wire: the server answers
 *  that it has no such note, and then the delete is applied. */
async function frameBeforeDelete(sends: (x: any) => unknown): Promise<string[]> {
	const server = makeServer(`false-copy${++runs}`, { [PATH]: BASE });
	const d: any = await movingDevice(server, () => 1);
	const note = [...server.notes.values()][0] as NonNullable<Parameters<typeof server.edit>[0]>;
	// The file came to this device in this session.
	d.file(PATH).stat.ctime = Date.now();
	await theirs({ server, d, note });
	await waitFor(() => d.engine.syncState.get(PATH)?.hash, "the text is recorded");
	server.remove(note, false); // the event below is the only one
	sends({ d, note });
	await waitFor(() => d.notFound.includes(note.id), "the server refused the frame");
	await d.engine.handleStreamEvent({
		event_type: "delete",
		kind: "note",
		id: note.id,
		path: PATH,
		seq: note.seq,
		timestamp: Date.now(),
	});
	const left = [...d.disk.values()] as string[];
	await d.end();
	return left;
}

test("a queued handshake reaches the server after the delete: no copy", async () => {
	const handshake = ({ d, note }: any) => d.engine.poolIdleHeal(PATH, note.id, "manifest");
	expect(await frameBeforeDelete(handshake)).toEqual([]);
});

test("an edit reaches the server after the delete: it is in a copy", async () => {
	const edited = "# Trip THEIRS\n\nBook the train.\nMINE\n";
	expect(await frameBeforeDelete(({ d }) => d.save(PATH, edited))).toEqual([edited]);
});
