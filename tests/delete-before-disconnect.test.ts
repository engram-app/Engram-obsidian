/** A delete waits for the note's doc to open, to tell the server what this device
 *  had seen of the note. The connection drops, or Obsidian quits, meanwhile: the
 *  delete still goes out, and never takes an edit made elsewhere with it (#987). */
import { expect, setDefaultTimeout, test } from "bun:test";
import { NoteDestroyedError } from "../src/crdt/destroyed-error";
import { makeServer, movingDevice, type Server } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(60_000); // a slow CI runner

const A = "# A\n\nBook the train.\n";
const B = "# B\n\nWater the plants.\n";
const NEW = "# New\n\nBuy a map.\n";
let runs = 0;

async function settle(d: any) {
	for (let i = 0; i < 3; i++) {
		await d.catchUp();
		await tick(60);
	}
	await d.settled();
}

async function start() {
	const server = makeServer(`delete-drop${++runs}`, { "a.md": A, "b.md": B });
	const create = server.create;
	// As the backend does (`genesis_adopt_or_insert`): a live note at the name is adopted.
	server.create = (id: string, path: string, b64?: string) => {
		const at = [...server.notes.values()].find((n) => !n.deleted && n.path === path);
		if (at && !server.notes.get(id))
			return { docId: at.id, seeded: false, genesisOutcome: "occupied" } as any;
		return create(id, path, b64);
	};
	const d: any = await movingDevice(server, () => 1);
	await tick(60);
	return { server, d, a: [...server.notes.values()][0] as any };
}

/** No doc of `d` opens for a delete before `open()`. */
function gate(d: any) {
	const read = d.reg.encodeStateVector.bind(d.reg);
	const g = { asked: false, open: () => {} };
	const opened = new Promise<void>((r) => {
		g.open = r;
	});
	d.reg.encodeStateVector = async (id: string) => {
		g.asked = true;
		await opened;
		return read(id);
	};
	return g;
}

/** The user deletes `a.md`, and its doc does not open before `open()`. */
async function deleting() {
	const { server, d, a } = await start();
	const g = gate(d);
	await d.app.fileManager.trashFile(d.file("a.md"));
	await waitFor(() => g.asked, "the delete asks for the doc");
	return { server, d, a, open: g.open };
}

async function quitWhileDeleting() {
	const { server, d: first, a } = await deleting();
	const d: any = await first.restart(false);
	await d.startupCheck();
	return { server, d, a };
}

const live = (server: Server) =>
	Object.fromEntries(
		[...server.notes.values()].filter((n) => !n.deleted).map((n) => [n.path, server.text(n)]),
	);

for (const end of ["the connection drops", "Obsidian quits"]) {
	/** Offline, then `meanwhile`, then online again. */
	const reconnected = async (meanwhile: (server: Server, a: any) => void, create = false) => {
		const { server, d: first, a, open } = await deleting();
		let d = first;
		if (end === "Obsidian quits") {
			d = await first.restart(false);
			await d.startupCheck();
		} else await d.connect(false);
		meanwhile(server, a);
		if (create) await d.app.vault.create("a.md", NEW);
		const joined = d.connect(true);
		open();
		await joined;
		await settle(d);
		const found = {
			deleted: a.deleted,
			server: live(server),
			disk: Object.fromEntries(d.disk),
		};
		await d.end();
		return found;
	};

	test(`${end}: the delete is sent`, async () => {
		const files = { "b.md": B };
		expect(await reconnected(() => {})).toEqual({ deleted: true, server: files, disk: files });
	});

	test(`${end}: a note edited elsewhere meanwhile is kept, and comes back`, async () => {
		const files = { "a.md": A.replace("train.", "train. Early!"), "b.md": B };
		const found = await reconnected((server, a) => server.edit(a, 2, " Early!"));
		expect(found).toEqual({ deleted: false, server: files, disk: files });
	});

	test(`${end}: a new file made at the name is a note of its own`, async () => {
		const files = { "a.md": NEW, "b.md": B };
		const found = await reconnected(() => {}, true);
		expect(found).toEqual({ deleted: true, server: files, disk: files });
	});
}

for (const how of ["the plugin unloads", "the docs are closed"])
	for (const edited of [false, true])
		test(`${how} before the doc is read${edited ? ", and the note is edited elsewhere" : ""}: the delete waits, with its doc`, async () => {
			const { server, d: first, a, open } = await deleting();
			let d = first;
			if (how === "the plugin unloads") {
				const next = first.restart(false);
				open(); // what the old plugin had started still runs
				d = await next;
			} else {
				await d.connect(false);
				const read = d.reg.entry.bind(d.reg);
				d.reg.entry = async (id: string) => {
					d.reg.entry = read;
					throw new NoteDestroyedError(id);
				};
				open();
			}
			await tick(60);
			if (edited) server.edit(a, 2, " Early!");
			await d.connect(true);
			await settle(d);
			const found = { deleted: a.deleted, text: d.disk.get("a.md") };
			await d.end();
			const text = edited ? A.replace("train.", "train. Early!") : undefined;
			expect(found).toEqual({ deleted: !edited, text });
		});

test("the note's doc is gone after the quit: nothing is deleted unchecked", async () => {
	const { server, d: first, a } = await deleting();
	await first.restart(false).then(async (d: any) => {
		d.reg.encodeStateVector = async () => new Uint8Array([0]);
		server.edit(a, 2, " Early!");
		await d.connect(true);
		await settle(d);
		expect(a.deleted).toBe(false);
		expect(server.text(a)).toContain("Early!");
		expect(d.disk.get("a.md")).toContain("Early!");
		await d.end();
	});
});

for (const quit of [false, true])
	test(`a file made at the name while the doc is read is kept${quit ? ", after a quit" : ""}`, async () => {
		const { server, d, open } = quit
			? { ...(await quitWhileDeleting()), open: null }
			: await deleting();
		const g = open ? { open } : gate(d);
		const joined = quit ? d.connect(true) : null;
		await tick(20);
		await d.app.vault.create("a.md", NEW);
		await tick(300);
		g.open();
		await joined;
		await settle(d);
		// Sends what is queued: the plugin also does on a timer, this device does not.
		await d.connect(false);
		await d.connect(true);
		await settle(d);
		const found = { server: live(server), disk: Object.fromEntries(d.disk) };
		await d.end();
		const files = { "a.md": NEW, "b.md": B };
		expect(found).toEqual({ server: files, disk: files });
	});

test("the docs are closed while a join reads one: the next join deletes", async () => {
	const { d, a } = await quitWhileDeleting();
	const read = d.reg.entry.bind(d.reg);
	d.reg.entry = async (id: string) => {
		d.reg.entry = read;
		throw new NoteDestroyedError(id);
	};
	await d.connect(true);
	await d.connect(false);
	await d.connect(true);
	await settle(d);
	const deleted = a.deleted;
	await d.end();
	expect(deleted).toBe(true);
});

test("the docs are closed under the first read, after a join began: that join deletes", async () => {
	const { d, a } = await start();
	const read = d.reg.encodeStateVector.bind(d.reg);
	let fail = () => {};
	let asked = false;
	d.reg.encodeStateVector = (id: string) =>
		new Promise((_, no) => {
			asked = true;
			fail = () => {
				d.reg.encodeStateVector = read;
				no(new NoteDestroyedError(id));
			};
		});
	await d.app.fileManager.trashFile(d.file("a.md"));
	await waitFor(() => asked, "the delete asks for the doc");
	await d.connect(false);
	const joined = d.connect(true);
	await tick(20);
	fail();
	await joined;
	await settle(d);
	const deleted = a.deleted;
	await d.end();
	expect(deleted).toBe(true);
});

test("after a delete is cancelled, an edit made elsewhere reaches the file", async () => {
	const { server, d, a, open } = await deleting();
	await d.app.vault.create("a.md", NEW);
	await tick(300);
	open();
	await settle(d);
	server.edit(a, 2, " Early!");
	await tick(200);
	await settle(d);
	const found = d.disk.get("a.md");
	await d.end();
	expect(found).toBe(NEW.replace("map.", "map. Early!"));
});
