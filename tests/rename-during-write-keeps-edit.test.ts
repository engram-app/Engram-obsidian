// Another device renames a note, or its folder, while the server's text is being
// written over a file that holds an edit no doc has yet.
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { device, PATH, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

for (const how of ["note", "folder"] as const)
	test(`another device's ${how} rename lands during the write of the server's text: the waiting edit is kept`, async () => {
		const to = "dir/b.md";
		const base = "one\ntwo\nthree\nfour\n";
		const d: any = await device(base);
		const { vault, workspace } = d.app;
		workspace.getLeavesOfType = () => [];
		d.engine.api = {
			getManifest: async () => ({
				notes: [{ id: d.id, path: to }],
				attachments: [],
				folders: [],
			}),
		};
		const move = vault.rename;
		vault.rename = async (f: any, p: string) => {
			await tick(20); // the disk takes a moment
			await move(f, p);
		};
		d.connect(false);
		d.disk.set(PATH, "one MINE\ntwo\nthree\nfour\n"); // another program's edit
		d.server.getText("content").insert(base.length - 1, " THEIRS");
		await d.row("one\ntwo\nthree\nfour THEIRS\n", "s2", 2); // the edit waits

		const rename = async () => {
			if (how === "note")
				return d.engine.handleStreamEvent({
					event_type: "upsert",
					kind: "note",
					id: d.id,
					path: to,
					timestamp: 3,
					updated_at: "2026-01-01T00:00:03Z",
				});
			// followFolderMoveOnDisk: the rows first, then the folder.
			d.engine.rekeyMoved([[PATH, to]], false);
			await tick(20);
			if (!d.disk.has(to)) d.carry(PATH, to);
		};
		let writing = false;
		let renamed: Promise<void> | undefined;
		const write = d.engine.flushFromCrdt.bind(d.engine);
		d.engine.flushFromCrdt = (...a: any[]) => {
			writing = true;
			return write(...a);
		};
		const read = vault.cachedRead;
		vault.cachedRead = async (f: any) => {
			const text = await read(f);
			if (writing && !renamed && f.path === PATH) {
				renamed = rename();
				await tick(5);
			}
			return text;
		};
		d.connect(true);
		d.reg.enroll(d.id, "test");
		await tick(200);
		expect(renamed).toBeDefined();
		await renamed;
		await tick(60);
		expect([...d.disk.values(), d.text()].join()).toContain("MINE");
	});

const LINES = ["# Trip", "", "Book the train.", "", "Pack the tent.", "", "Water the plants.", ""];
const MINE = LINES.join("\n").replace("Water", "A new line MINE.\n\nWater");

/** A closed note whose file holds an edit that waits for the other device's. */
async function waiting() {
	const d: any = await device(LINES.join("\n"));
	d.app.workspace.getLeavesOfType = () => [];
	d.connect(false);
	d.disk.set(PATH, MINE); // another program's edit
	d.server.getText("content").insert("# Trip\n\n".length, "Another line THEIRS.\n\n");
	await d.row(d.text(), "s2", 2);
	return d;
}

/** Runs `then` once the write of the server's text has begun and read the file. */
function onFirstRead(d: any, then: () => void) {
	const { vault } = d.app;
	const write = d.engine.flushFromCrdt.bind(d.engine);
	let writing = false;
	let done = false;
	d.engine.flushFromCrdt = (...a: any[]) => {
		writing = true;
		return write(...a);
	};
	const cached = vault.cachedRead;
	vault.cachedRead = async (f: any) => {
		const text = await cached(f);
		if (writing && !done && f.path === PATH) {
			done = true;
			then();
		}
		return text;
	};
	return () => done;
}

const connect = async (d: any) => {
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(400);
};

test("another device's folder rename moves the file between two tries of a write: the waiting edit is kept", async () => {
	const to = "dir/b.md";
	const d = await waiting();
	let moved = false;
	// followFolderMoveOnDisk: the rows first ...
	const began = onFirstRead(d, () => d.engine.rekeyMoved([[PATH, to]], false));
	const { vault } = d.app;
	const read = vault.read;
	vault.read = async (f: any) => {
		const text = await read(f);
		// ... then the folder: the second try of the write is reading by now.
		if (began() && !moved && f.path === PATH) {
			moved = true;
			d.carry(PATH, to);
		}
		return text;
	};
	await connect(d);
	expect(began()).toBe(true);
	if (!moved) d.carry(PATH, to);
	await tick(100);
	expect(d.text()).toContain("THEIRS");
	expect(d.text()).toContain("MINE");
	expect([...d.disk.keys()]).toEqual([to]);
});

test("the server's text comes while the file still waits for its rename: no second file is made", async () => {
	const to = "dir/b.md";
	const d = await waiting();
	d.engine.rekeyMoved([[PATH, to]], false); // the disk is slow
	await connect(d);
	expect([...d.disk.keys()]).toEqual([PATH]);
	d.carry(PATH, to);
	await tick(100);
	expect(d.disk.get(to)).toContain("THEIRS");
	expect(d.disk.get(to)).toContain("MINE");
	expect(d.text()).toContain("MINE");
	expect(d.engine.syncState.has(PATH)).toBe(false);
});

test("the note's new path has a file already: its old copy is not taken in or pushed", async () => {
	const to = "dir/b.md";
	const d = await waiting();
	d.engine.rekeyMoved([[PATH, to]], false);
	d.disk.set(to, d.text());
	const old = d.app.vault.getFileByPath(PATH);
	const get = d.map.get.bind(d.map);
	d.map.get = (p: string) => (p === PATH ? d.id : get(p)); // asked before the rename
	const before = d.text();
	await connect(d);
	expect(await d.engine.pushFile(old, true)).toBe(false);
	expect(d.text()).toBe(before);
	expect(d.disk.get(PATH)).toBe(MINE); // for `putAwayOldCopy` to keep
});

test("the note is deleted elsewhere right after its waiting edit was merged: the edit is in a copy", async () => {
	const d = await waiting();
	// The server refuses the edit: it has deleted the note.
	d.engine.api = { ...d.engine.api, docUpdate: async () => Promise.reject(new Error("x")) };
	d.reg.hasCurrentDeliveryReceipt = () => false;
	await connect(d);
	expect(d.disk.get(PATH)).toContain("MINE");
	await d.engine.applyChange({ path: PATH, note_id: d.id, deleted: true, seq: 9 });
	expect(d.disk.has(PATH)).toBe(false);
	expect([...d.disk.values()].join()).toContain("MINE");
});

for (const how of ["live", "in the feed"] as const)
	test(`the note is deleted elsewhere (${how}), and saved again while each copy is written: every save is kept`, async () => {
		const d = await waiting();
		const copy = d.engine.keepHeldText.bind(d.engine);
		let copies = 0;
		d.engine.keepHeldText = async (...a: any[]) => {
			const at = await copy(...a);
			if (++copies === 1) d.disk.set(PATH, `${MINE}SECOND\n`);
			return at;
		};
		const again = d.engine.writeDriftConflictCopy.bind(d.engine);
		d.engine.writeDriftConflictCopy = async (at: string, text: string) => {
			const path = await again(at, text);
			if (text.includes("SECOND") && !text.includes("THIRD"))
				d.disk.set(PATH, `${text}THIRD\n`);
			return path;
		};
		if (how === "live")
			await d.engine.handleStreamEvent({
				event_type: "delete",
				kind: "note",
				id: d.id,
				path: PATH,
				seq: 9,
				timestamp: 9,
			});
		else await d.engine.applyChange({ path: PATH, note_id: d.id, deleted: true, seq: 9 });
		expect(d.disk.has(PATH)).toBe(false);
		expect([...d.disk.values()].join()).toContain("MINE");
		expect([...d.disk.values()].join()).toContain("SECOND");
		expect([...d.disk.values()].join()).toContain("THIRD");
	});

for (const when of ["still waits", "was merged, and not confirmed by the server"] as const)
	test(`the note is missing from the server's list while its edit ${when}: the edit is in a copy`, async () => {
		const d = await waiting();
		if (when !== "still waits") {
			d.reg.hasCurrentDeliveryReceipt = () => false;
			await connect(d);
		}
		await d.engine.reconcileFromManifest({ notes: [], attachments: [], folders: [] });
		expect(d.disk.has(PATH)).toBe(false);
		expect([...d.disk.values()].join()).toContain("MINE");
	});

test("the server's text is written while a push reads the file: the push does not take it out again", async () => {
	const d = await waiting();
	const { vault } = d.app;
	const file = vault.getFileByPath(PATH);
	const read = vault.cachedRead;
	let during: (() => void) | undefined = () => {
		const merged = MINE.replace("Book", "Another line THEIRS.\n\nBook");
		d.disk.set(PATH, merged);
		d.engine.recordCrdtBaseline(PATH, merged);
	};
	vault.cachedRead = async (f: any) => {
		const text = await read(f);
		during?.();
		during = undefined;
		return text;
	};
	expect(await d.engine.readWithBaseline(file, d.id)).toContain("THEIRS");
});

test("an edit the startup check took in is saved again before the other device's comes: it is there once", async () => {
	const d: any = await device(LINES.join("\n"));
	d.app.workspace.getLeavesOfType = () => [];
	const mine = LINES.join("\n").replace("Water", "New MINE.\nWater");
	d.disk.set(PATH, mine);
	await d.reg.applyLocalEdit(d.id, mine); // as the startup check does: no row is recorded
	d.disk.set(PATH, mine.replace("MINE.", "MINE. MORE"));
	// The other device writes on the empty line right above.
	const text = d.server.getText("content");
	text.insert(text.toString().indexOf("\nWater"), " THEIRS");
	await d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server));
	await tick(60);
	const all = [...d.disk.values()].join("\n");
	expect(all.split("MINE.").length - 1).toBe(1);
	expect(all).toContain("MINE. MORE");
	expect(all).toContain("THEIRS");
});

// Two writes of one note at a time: the first is about to put the other device's
// line in the file when the second reads that, and has its text only after.
for (const how of ["write", "first load"] as const)
	test(`the server's text lands while another ${how} reads the file: it is not taken out again`, async () => {
		const d: any = await device(LINES.join("\n"));
		d.app.workspace.getLeavesOfType = () => [];
		d.connect(true);
		d.reg.enroll(d.id, "test");
		await tick(100);
		const { vault } = d.app;
		const { process, cachedRead } = vault;
		let go = () => {};
		const held = new Promise<void>((done) => {
			go = done;
		});
		let writing = false;
		vault.process = async (...a: any[]) => {
			writing = true;
			await held;
			return process(...a);
		};
		d.server.getText("content").insert("# Trip\n\n".length, "Another line THEIRS.\n\n");
		// Taken out and put back is wrong too: the next round only sometimes does.
		let undone = false;
		d.server.on("update", () => {
			undone ||= !d.text().includes("THEIRS");
		});
		const first = d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server));
		await waitFor(() => writing, "the first write");
		// A write reads the file for the doc's text first: the read that is judged
		// is its second.
		let reads = how === "write" ? 2 : 1;
		vault.cachedRead = async (f: any) => {
			const text = await cachedRead(f);
			if (--reads === 0) {
				go();
				await first;
			}
			return text;
		};
		if (how === "write") await d.engine.flushFromCrdt(PATH, d.text());
		else
			await d.engine.resolveDriftOnLoad(PATH, vault.getFileByPath(PATH), d.id, {
				text: d.text(),
				base: null,
				handled: null,
			});
		await tick(60);
		expect(reads).toBeLessThanOrEqual(0);
		expect(d.disk.get(PATH)).toContain("THEIRS");
		expect(await d.reg.projectedText(d.id)).toContain("THEIRS");
		expect(d.text()).toContain("THEIRS");
		expect(undone).toBe(false);
	});
