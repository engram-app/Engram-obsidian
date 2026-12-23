/**
 * The conflict copy of an unsettled note is an ordinary file: the user can edit,
 * delete, rename or move it while the note still waits (its file is locked, or
 * the server's answer is not here). From then on it is theirs. It is never
 * written again and no longer counts as "this text is kept" (review of #814).
 */
import { describe, expect, spyOn, test } from "bun:test";
import { diff_match_patch } from "diff-match-patch";
import * as Y from "yjs";
import { holdsAllOf } from "../src/crdt/live/live-binding-decisions";
import { seedContentInto } from "../src/crdt/note-seed";
import { fmVault } from "./helpers/first-sync-fm";
import { BASE, device, PATH, tick } from "./helpers/room-device";

const P = "Race/Copy.md";
const MINE = "# Raced\n\nplugin-content, a line long enough\n";
const API = "# Raced\n\napi-content\n";
const THEIRS = "WRITTEN IN THE COPY\n";
const stateOf = (text: string) => {
	const doc = new Y.Doc();
	seedContentInto(doc, doc.getText("content"), text, false);
	return Y.encodeStateAsUpdate(doc);
};
const copiesOf = (disk: Map<string, string>) =>
	[...disk.keys()].filter((p) => p.includes(" (conflict "));

/** What a user does to the copy; what must be in the vault for it afterwards. */
const touches: Record<string, (disk: Map<string, string>, copy: string) => [string, string][]> = {
	"edited it": (disk, copy) => {
		const text = `${disk.get(copy)}${THEIRS}`;
		disk.set(copy, text);
		return [[copy, text]];
	},
	"cut it down": (disk, copy) => {
		disk.set(copy, "only this\n");
		return [[copy, "only this\n"]];
	},
	"deleted it": (disk, copy) => {
		disk.delete(copy);
		return [];
	},
	"renamed and edited it": (disk, copy) => {
		const text = `${disk.get(copy)}${THEIRS}`;
		disk.set("Race/My version.md", text);
		disk.delete(copy);
		return [["Race/My version.md", text]];
	},
	"moved it": (disk, copy) => {
		const text = disk.get(copy) as string;
		disk.set(`Archive/${copy.slice(copy.lastIndexOf("/") + 1)}`, text);
		disk.delete(copy);
		return [[`Archive/${copy.slice(copy.lastIndexOf("/") + 1)}`, text]];
	},
};
const cases = Object.keys(touches).flatMap((how) =>
	["", "more\n"].map((typed) => [how, typed] as const),
);

/** A new note of this device, undecided: its copy is made, its file is locked. */
async function locked() {
	const d = fmVault({ [P]: MINE }, Date.now() + 60_000);
	const id = d.ids.get(P) as string;
	const lock = (v: any) => {
		const write = v.modify;
		v.modify = async (f: { path: string }, text: string) => {
			if (f.path === P) throw new Error("EBUSY");
			return write(f, text);
		};
		return () => {
			v.modify = write;
		};
	};
	const unlock = lock(d.app.vault);
	await d.engine.applyPushedNoteUpdate(id, stateOf(API), "h", 0).catch(() => {});
	expect(d.engine.isLoadUndecided(id)).toBe(true);
	expect(d.copies).toEqual([MINE]);
	return { ...d, id, lock, unlock };
}

/** The user's file is as they left it, and this device's text is in another. */
function bothKept(disk: Map<string, string>, users: [string, string][], mine: string) {
	for (const [path, text] of users) expect(disk.get(path)).toBe(text);
	const others = [...disk].filter(([p]) => !users.some(([u]) => u === p));
	expect(others.map(([, text]) => text)).toContain(mine);
}

describe("a new note whose file is locked after its copy was made", () => {
	test.each(cases)("the user %s, typed %j in the note", async (how, typed) => {
		const d = await locked();
		const users = touches[how](d.disk, copiesOf(d.disk)[0]);
		d.disk.set(P, MINE + typed);
		// Still locked: however often it is tried, one new copy.
		for (let i = 0; i < 4; i++) await d.engine.settleUndecided(d.id);
		bothKept(d.disk, users, MINE + typed);
		const before = [...d.disk.keys()];
		d.unlock();
		expect(await d.engine.settleUndecided(d.id)).toBe(true);
		expect(d.disk.get(P)).toBe(API);
		bothKept(d.disk, users, MINE + typed);
		expect([...d.disk.keys()]).toEqual(before);
		expect(before.length).toBe(2 + users.length);
		await d.reg.destroyAll();
	});

	test.each(cases)("the user %s, typed %j, and the plugin restarted", async (how, typed) => {
		const d = await locked();
		const users = touches[how](d.disk, copiesOf(d.disk)[0]);
		const rows = JSON.parse(JSON.stringify(d.engine.exportSyncState()));
		await d.reg.destroyAll();
		const next = fmVault(Object.fromEntries(d.disk), 1_000, d.ids);
		next.engine.importSyncState(rows);
		next.disk.set(P, MINE + typed);
		const unlock = d.lock(next.app.vault);
		for (let i = 0; i < 4; i++) await next.engine.settleUndecided(d.id);
		const before = [...next.disk.keys()];
		unlock();
		expect(await next.engine.settleUndecided(d.id)).toBe(true);
		expect(next.disk.get(P)).toBe(API);
		bothKept(next.disk, users, MINE + typed);
		expect([...next.disk.keys()]).toEqual(before);
		expect(before.length).toBe(2 + users.length);
		await next.reg.destroyAll();
	});

	test("nobody touched the copy: it is the only one, and takes what is typed", async () => {
		const d = await locked();
		for (let i = 0; i < 4; i++) await d.engine.settleUndecided(d.id);
		expect(d.copies).toEqual([MINE]);
		d.disk.set(P, `${MINE}more\n`);
		for (let i = 0; i < 4; i++) await d.engine.settleUndecided(d.id);
		expect(d.copies).toEqual([`${MINE}more\n`]);
		await d.reg.destroyAll();
	});

	test("the copy is edited in the instant before more text goes into it", async () => {
		const d = await locked();
		const [copy] = copiesOf(d.disk);
		let first = true;
		d.app.vault.process = async (f: { path: string }, fn: (now: string) => string) => {
			if (f.path === P) throw new Error("EBUSY");
			if (first) d.disk.set(f.path, MINE + THEIRS);
			first = false;
			d.disk.set(f.path, fn(d.disk.get(f.path) as string));
		};
		d.disk.set(P, `${MINE}more\n`);
		await d.engine.settleUndecided(d.id);
		bothKept(d.disk, [[copy, MINE + THEIRS]], `${MINE}more\n`);
		expect(d.copies).toEqual([MINE + THEIRS, `${MINE}more\n`]);
		await d.reg.destroyAll();
	});

	test("the copy is open: its editor may hold more than the file, so more text gets a new one", async () => {
		const d = await locked();
		const [copy] = copiesOf(d.disk);
		d.live.isBound = (p) => p === copy;
		for (let i = 0; i < 3; i++) await d.engine.settleUndecided(d.id);
		expect(d.copies).toEqual([MINE]); // same text: nothing to write
		for (const typed of ["more\n", "more\nand more\n"]) {
			d.disk.set(P, MINE + typed);
			await d.engine.settleUndecided(d.id);
			expect(d.copies).toEqual([MINE, MINE + typed]);
		}
		await d.reg.destroyAll();
	});

	test("the copy cannot be read for now: no other copy, and the note waits", async () => {
		const d = await locked();
		d.unlock();
		const read = d.app.vault.read;
		d.app.vault.read = async (f: { path: string }) => {
			if (f.path !== P) throw new Error("EIO");
			return read(f);
		};
		for (let i = 0; i < 3; i++) expect(await d.engine.settleUndecided(d.id)).toBe(false);
		expect(d.copies).toEqual([MINE]);
		expect(d.disk.get(P)).toBe(MINE);
		expect(d.engine.issues.get(P)?.category).toBe("copy_failed");
		d.app.vault.read = read;
		expect(await d.engine.settleUndecided(d.id)).toBe(true);
		expect(d.copies).toEqual([MINE]);
		expect(d.disk.get(P)).toBe(API);
		await d.reg.destroyAll();
	});

	test("two copies made in the same millisecond are two files", async () => {
		const d = fmVault({ [P]: MINE });
		const now = spyOn(Date, "now").mockReturnValue(Date.now());
		try {
			await d.engine.keepConflictCopy(P, "one\n");
			await d.engine.keepConflictCopy(P, "two\n");
		} finally {
			now.mockRestore();
		}
		expect(d.copies).toEqual(["one\n", "two\n"]);
	});

	test("the copy is deleted before more text goes into it", async () => {
		const d = await locked();
		d.app.vault.process = async (f: { path: string }) => {
			if (f.path === P) throw new Error("EBUSY");
			d.disk.delete(f.path);
			throw new Error("ENOENT");
		};
		d.disk.set(P, `${MINE}more\n`);
		await d.engine.settleUndecided(d.id);
		expect(d.copies).toEqual([`${MINE}more\n`]);
		await d.reg.destroyAll();
	});

	test("the copy is deleted between its check and the write over the note", async () => {
		const d = await locked();
		d.unlock();
		const read = d.app.vault.cachedRead;
		let reads = 0;
		// The note is read again after its text was found safe: right then.
		d.app.vault.cachedRead = async (f: { path: string }) => {
			const text = await read(f);
			if (f.path === P && d.engine.settling.size && ++reads === 4)
				for (const c of copiesOf(d.disk)) d.disk.delete(c);
			return text;
		};
		expect(await d.engine.settleUndecided(d.id)).toBe(true);
		expect(reads).toBeGreaterThanOrEqual(4);
		expect(d.disk.get(P)).toBe(API);
		expect(d.copies).toEqual([MINE]);
		await d.reg.destroyAll();
	});
});

describe("a synced note edited here, with the server's text still on its way", () => {
	const EDIT = `${BASE}\nmy first line that is long enough to count\n`;
	async function rows() {
		const d = await device();
		const converge = d.engine.stageAndConverge.bind(d.engine);
		d.engine.stageAndConverge = () => {}; // no answer yet
		d.disk.set(PATH, EDIT);
		await d.row("their text", "s2", 2);
		await tick(5);
		expect(copiesOf(d.disk)).toHaveLength(1);
		return { ...d, answers: () => (d.engine.stageAndConverge = converge) };
	}
	test.each(cases)("the user %s, typed %j in the note", async (how, typed) => {
		const d = await rows();
		const users = touches[how](d.disk, copiesOf(d.disk)[0]);
		d.disk.set(PATH, EDIT + typed);
		for (let seq = 3; seq < 7; seq++) await d.row("their text", `s${seq}`, seq);
		await tick(5);
		for (const [path, text] of users) expect(d.disk.get(path)).toBe(text);
		expect(d.disk.size).toBe(2 + users.length); // the note, one copy, theirs
		d.answers();
		d.remote();
		await d.row(`R2 REMOTE ${BASE}`, "s9", 9);
		await tick(200);
		for (const [path, text] of users) expect(d.disk.get(path)).toBe(text);
		const rest = [...d.disk].filter(([p]) => !users.some(([u]) => u === p));
		expect(rest.some(([, t]) => t.includes("my first line that is long"))).toBe(true);
		if (typed) expect(rest.some(([, t]) => t.includes("more\n"))).toBe(true);
	});

	test("the copy is gone when the server's edit is merged: this device's edit is merged too", async () => {
		const d = await rows();
		for (const c of copiesOf(d.disk)) d.disk.delete(c);
		d.remote();
		await d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server), 0);
		await tick(50);
		const all = [...d.disk.values()].join("\n");
		expect(all).toContain("my first line that is long");
		expect(all).toContain("R2 REMOTE");
	});

	test("deleted by another device: the copy it left is not written again", async () => {
		const d = await rows();
		d.engine.app.fileManager.trashFile = async (f: any) => void d.disk.delete(f.path);
		await d.engine.handleStreamEvent({
			event_type: "delete",
			kind: "note",
			id: d.id,
			path: PATH,
			seq: 9,
		});
		await tick(20);
		expect(d.disk.has(PATH)).toBe(false);
		expect([...d.disk.values()]).toEqual([EDIT]);
		expect(d.engine.heldCopies.size).toBe(0);
	});
});

test("two different long texts are told apart without a full diff", () => {
	const words = (seed: number) =>
		Array.from({ length: 3_000 }, (_, i) => ((i * seed) % 7919).toString(36)).join(" ");
	const diff = spyOn(diff_match_patch.prototype, "diff_main");
	try {
		expect(holdsAllOf(words(31), words(37))).toBe(false);
		expect(diff).not.toHaveBeenCalled();
		expect(holdsAllOf(`${words(31)} and more`, words(31))).toBe(true);
	} finally {
		diff.mockRestore();
	}
});
