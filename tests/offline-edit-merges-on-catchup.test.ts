/**
 * A note edited here and on another device, where the catch-up ROW gets here
 * before the other device's update does (#835).
 *
 * Catch-up saved this device's text as a conflict copy and took the server's
 * text, although the edit would have merged; each later row did it again until
 * the server's state landed. Seen in real Obsidian: 2 and 3 copies of one note,
 * and one of a note edited while online, whose edit was merged as well.
 */
import { expect, spyOn, test } from "bun:test";
import { TFolder } from "obsidian";
import * as Y from "yjs";
import { MAX_CRDT_NOTE_BYTES } from "../src/sync";
import { fmVault } from "./helpers/first-sync-fm";
import { BASE, device, OFF, PATH, REMOTE, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

type Device = Awaited<ReturnType<typeof device>>;
const copies = (d: Device) => [...d.disk].filter(([p]) => p !== PATH).map(([, text]) => text);

/** The note as every side ends up holding it. */
async function settled(d: Device, text: string) {
	await waitFor(() => d.disk.get(PATH) === text && d.text() === text, `both hold "${text}"`);
	await tick(60);
	expect(d.disk.get(PATH)).toBe(text);
	expect(d.text()).toBe(text);
}

test("an offline edit is merged when the row arrives before the update", async () => {
	const d = await device();
	d.disk.set(PATH, BASE + OFF);
	d.remote();
	d.connect(true);
	await d.row(REMOTE + BASE, "s2", 2);
	await settled(d, REMOTE + BASE + OFF);
	expect(copies(d)).toEqual([]);
});

test("rows that repeat before the server's state lands make no copy", async () => {
	const d = await device();
	d.connect(false);
	d.disk.set(PATH, BASE + OFF);
	d.remote();
	for (const seq of [2, 3, 4]) {
		await d.row(REMOTE + BASE, `s${seq}`, seq);
		await tick(5); // the next copy would get another name
	}
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await settled(d, REMOTE + BASE + OFF);
	expect(copies(d)).toEqual([]);
});

test("a note only known from the feed: the edit is merged, not copied as well", async () => {
	const d = await device(BASE, { discovered: true });
	d.connect(true);
	d.disk.set(PATH, BASE + OFF);
	d.remote();
	await d.row(REMOTE + BASE, "s2", 2);
	await settled(d, REMOTE + BASE + OFF);
	expect(copies(d)).toEqual([]);
});

test("both changed the same word: the server's text, and one copy however many rows", async () => {
	const d = await device("meet at 3pm sharp\n");
	const converge = spyOn(d.engine, "socketConverge");
	d.connect(false);
	d.disk.set(PATH, "meet at 4pm sharp\n");
	const body = d.server.getText("content");
	body.delete(8, 1);
	body.insert(8, "5");
	for (const seq of [2, 3, 4]) {
		await d.row("meet at 5pm sharp\n", `s${seq}`, seq);
		await tick(5);
	}
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await settled(d, "meet at 5pm sharp\n");
	expect(copies(d)).toEqual(["meet at 4pm sharp\n"]);
	expect(converge).toHaveBeenCalledWith(PATH, d.id, "conflict_copy");
});

test("one text gets one copy, whoever asks and whatever was copied in between", async () => {
	const d = await device();
	for (const text of ["one", "two", "one"]) {
		await d.engine.keepHeldText(PATH, text);
		await tick(5);
	}
	expect(await d.engine.keepConflictCopy(PATH, "two")).toBe(true);
	expect(copies(d).sort()).toEqual(["one", "two"]);
});

test("the edit can be neither merged nor copied: the row changes nothing", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.disk.set(PATH, BASE + OFF);
	d.reg.applyLocalEdit = d.reg.takeInUnderFlush = async () => {
		throw new Error("ingest failed");
	};
	d.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	await d.row(REMOTE + BASE, "s2", 2);
	await tick(60);
	expect(d.disk.get(PATH)).toBe(BASE + OFF);
	expect(d.engine.syncState.get(PATH).serverHash).toBe("s1");
});

/** Two devices of one note. `a` is offline and its file gets an edit no doc has
 *  seen (another program, or Obsidian was closed); `b` edits online. Then the
 *  row reaches `a` before the update does. */
async function pair(base: string, mine: string, theirs: string, createdNow = false) {
	const a = await device(base);
	a.engine.createdThisSession = () => createdNow;
	const b = await device(base, { peer: a });
	const up = { a: false };
	a.connect(false);
	b.connect(true);
	a.server.on("update", (u: Uint8Array) => {
		if (up.a) void a.engine.applyPushedNoteUpdate(a.id, u, "h");
		void b.engine.applyPushedNoteUpdate(b.id, u, "h");
	});
	a.disk.set(PATH, mine);
	await b.save(PATH, theirs);
	await tick(40);
	let seq = 1;
	const row = async (content = b.disk.get(PATH) as string) => {
		await a.row(content, `s${++seq}`, seq);
		await tick(5);
	};
	/** `a` online again: its room syncs, and the server's row comes once more. */
	const meet = async () => {
		up.a = true;
		a.connect(true);
		await a.engine.flushQueue();
		a.reg.enroll(a.id, "test");
		await tick(80);
		await row();
		await tick(80);
	};
	const notes = async () => [
		a.disk.get(PATH),
		b.disk.get(PATH),
		await a.reg.projectedText(a.id),
		await b.reg.projectedText(b.id),
	];
	return { a, b, row, meet, notes, copies: () => [...copies(a), ...copies(b)] };
}
const LINES = "one\ntwo\nthree\nfour\n";

for (const createdNow of [false, true])
	test(`two devices, different lines: the edit is on both, no copy (new file: ${createdNow})`, async () => {
		const mine = "one MINE\ntwo\nthree\nfour\n";
		const p = await pair(LINES, mine, "one\ntwo\nthree\nfour THEIRS\n", createdNow);
		await p.row();
		await p.row();
		await p.meet();
		const want = "one MINE\ntwo\nthree\nfour THEIRS\n";
		expect(await p.notes()).toEqual(Array(4).fill(want));
		expect(p.copies()).toEqual([]);
		// The merged text counts as synced once it is on disk.
		expect(p.a.engine.isUnchangedSynced(PATH, want)).toBe(true);
	});

test("two devices, the same line: the server's text on both, one copy", async () => {
	const p = await pair(LINES, "one\nmine\nthree\nfour\n", "one\ntheirs\nthree\nfour\n");
	for (let i = 0; i < 3; i++) await p.row();
	await p.meet();
	expect(await p.notes()).toEqual(Array(4).fill("one\ntheirs\nthree\nfour\n"));
	expect(p.copies()).toEqual(["one\nmine\nthree\nfour\n"]);
});

test("an edit a copy holds is not merged in as well when a later row leaves its line alone", async () => {
	const theirs = "one\ntheirs\nthree\nfour\n";
	const p = await pair(LINES, "one\nmine\nthree\nfour\n", theirs);
	await p.row();
	await p.b.save(PATH, LINES.replace("four", "four THEIRS"));
	await tick(40);
	await p.row();
	await p.meet();
	expect(await p.notes()).toEqual(Array(4).fill("one\ntwo\nthree\nfour THEIRS\n"));
	expect(p.copies()).toEqual(["one\nmine\nthree\nfour\n"]);
});

test("the same line added on both devices does not come twice", async () => {
	const p = await pair(LINES, `${LINES}milk\n`, `${LINES}milk\n`.replace("one", "one THEIRS"));
	await p.row();
	await p.meet();
	for (const text of await p.notes()) expect(text?.split("milk").length).toBe(2);
	expect((await p.notes())[0]).toContain("THEIRS");
});

test("no merge base: the edit is kept in one copy", async () => {
	const p = await pair(LINES, `${LINES}mine\n`, LINES.replace("one", "one THEIRS"));
	p.a.reg.setMergeBase(p.a.id, null);
	await p.row();
	await p.row();
	await p.meet();
	expect(new Set(await p.notes()).size).toBe(1);
	expect((await p.notes())[0]).toContain("THEIRS");
	expect(p.copies()).toEqual([`${LINES}mine\n`]);
});

test("a file still waiting for its first upload is copied, not merged", async () => {
	const p = await pair(LINES, `${LINES}mine\n`, LINES.replace("one", "one THEIRS"));
	p.a.engine.patchSyncedRow(PATH, { hash: 0, unbanked: "never_sent" });
	await p.row();
	expect(copies(p.a)).toEqual([`${LINES}mine\n`]);
	expect(await p.a.reg.projectedText(p.a.id)).toBe(LINES);
});

const FM = (fields: string, body = "body\n") => `---\n${fields}\n---\n${body}`;

test("the server changed the properties, this device the body: merged", async () => {
	const base = FM("status: a\ntags: [x, y]");
	const p = await pair(
		base,
		FM("status: a\ntags: [x, y]", "body MINE\n"),
		FM("status: b\ntags: [x, y]"),
	);
	await p.row();
	await p.row();
	await p.meet();
	for (const text of await p.notes()) {
		expect(text).toContain("status: b");
		expect(text).toContain("body MINE");
	}
	expect(p.copies()).toEqual([]);
});

test("the same property changed on both sides: one copy", async () => {
	const p = await pair(FM("status: a"), FM("status: mine"), FM("status: theirs"));
	await p.row();
	await p.row();
	await p.meet();
	for (const text of await p.notes()) expect(text).toContain("status: theirs");
	expect(p.copies()).toEqual([FM("status: mine")]);
});

for (const half of ["due", "aliases: [one, two"])
	test(`a property still being typed (${half}) is kept in one copy`, async () => {
		const mine = FM(`status: a\n${half}`);
		const p = await pair(FM("status: a"), mine, FM("status: a", "body THEIRS\n"));
		await p.row();
		await p.row();
		await p.meet();
		expect((await p.notes())[0]).toContain("body THEIRS");
		expect(p.copies()).toEqual([mine]);
	});

test("the user takes the edit back after the row merged it: it stays gone", async () => {
	const p = await pair(LINES, `${LINES}mine\n`, LINES.replace("one", "one THEIRS"));
	await p.row();
	await p.a.save(PATH, LINES);
	await tick(20);
	await p.meet();
	expect(await p.notes()).toEqual(Array(4).fill(LINES.replace("one", "one THEIRS")));
	expect(p.copies()).toEqual([]);
});

// The next edit is compared with a row that lacks the first one: it can get a copy.
for (const createdNow of [false, true])
	test(`typing on after the row merged the edit: kept, one copy at most (new file: ${createdNow})`, async () => {
		const theirs = LINES.replace("one", "one THEIRS");
		const p = await pair(LINES, `${LINES}mine\n`, theirs, createdNow);
		await p.row();
		p.a.disk.set(PATH, `${LINES}mine\nmore\n`);
		await p.row();
		await p.meet();
		const [text, ...rest] = await p.notes();
		expect(rest).toEqual([text, text, text]);
		expect(text).toContain("one THEIRS");
		expect(text?.split("mine").length).toBe(2);
		expect([text, ...p.copies()].join("")).toContain("more");
		expect(p.copies().length).toBeLessThanOrEqual(1);
	});

test("an edit over the size limit goes to a copy, never into the doc", async () => {
	const d = await device(LINES);
	d.connect(false);
	const big = `${LINES}${"x".repeat(MAX_CRDT_NOTE_BYTES)}`;
	d.disk.set(PATH, big);
	await d.row(`THEIRS\n${LINES}`, "s2", 2);
	expect(await d.reg.projectedText(d.id)).toBe(LINES);
	expect(copies(d)).toEqual([big]);
});

const change = (d: Device, over: object) =>
	d.engine.applySyncChange({
		type: "note",
		id: d.id,
		path: PATH,
		title: "a",
		content: "",
		content_hash: "s3",
		version: 3,
		seq: 3,
		folder: "",
		tags: [],
		deleted: false,
		mtime: 0,
		updated_at: "2026-01-01T00:00:00Z",
		...over,
	});

test("deleted on the other device after the row: the unsent edit is kept", async () => {
	const p = await pair(LINES, `${LINES}mine\n`, LINES.replace("one", "one THEIRS"));
	await p.row();
	await change(p.a, { deleted: true });
	await tick(40);
	expect(p.a.disk.has(PATH)).toBe(false);
	expect(copies(p.a).join("")).toContain("mine");
});

test("renamed on the other device after the row: the edit goes along", async () => {
	const p = await pair(LINES, `${LINES}mine\n`, LINES.replace("one", "one THEIRS"));
	await p.row();
	await change(p.a, { path: "b.md", title: "b", content: p.b.disk.get(PATH) });
	p.a.connect(true);
	await p.a.engine.flushQueue();
	p.a.reg.enroll(p.a.id, "test");
	await tick(120);
	const want = `${LINES.replace("one", "one THEIRS")}mine\n`;
	expect([...p.a.disk]).toEqual([["b.md", want]]);
	expect(p.a.text()).toBe(want);
});

test("renamed here while the row is merged: one file, one row, no copy", async () => {
	for (let at = 0; at < 6; at++) {
		const p = await pair(LINES, `${LINES}mine\n`, LINES.replace("one", "one THEIRS"));
		const row = p.row();
		await tick(at);
		await p.a.move(PATH, "b.md");
		await row;
		p.a.connect(true);
		await p.a.engine.flushQueue();
		p.a.reg.enroll(p.a.id, "test");
		await tick(120);
		const want = `${LINES.replace("one", "one THEIRS")}mine\n`;
		expect({ at, files: [...p.a.disk] }).toEqual({ at, files: [["b.md", want]] });
		expect(p.a.engine.syncState.has(PATH)).toBe(false);
		expect(p.a.text()).toBe(want);
	}
});

test("a canvas row never merges the file as text, and makes no copy", async () => {
	const card = (id: string) => ({ id, type: "text", text: id, x: 0, y: 0, width: 1, height: 1 });
	const canvas = (...ids: string[]) => JSON.stringify({ nodes: ids.map(card), edges: [] });
	const path = "a.canvas";
	const mine = canvas("a", "mine");
	const d = fmVault({ [path]: mine });
	const id = d.ids.get(path) as string;
	d.engine.recordCrdtBaseline(path, canvas("a"));
	const takeIn = spyOn(d.reg, "takeInUnderFlush");
	for (const seq of [2, 3])
		await d.engine.applySyncChange({
			type: "note",
			id,
			path,
			content: canvas("a", "theirs"),
			content_hash: `s${seq}`,
			version: seq,
			seq,
			deleted: false,
		});
	expect([...d.disk]).toEqual([[path, mine]]);
	expect(d.copies).toEqual([]);
	expect(takeIn).not.toHaveBeenCalled();
	await d.reg.destroyAll();
	d.engine.destroy();
});

for (const overlap of [false, true])
	test(`slow reads: the folder is renamed while the row is handled (overlap: ${overlap})`, async () => {
		for (let at = 0; at <= 40; at += 8) {
			const d = await device(LINES, { path: "Late/n.md", readMs: 10 });
			d.engine.setCrdtPorts({ folderOp: async () => ({ kind: "retry" }) });
			d.engine.learnFolders([{ id: "f1", parent_id: null, name: "Late" }]);
			await d.engine.setFolderOpsEnabled(true);
			d.connect(true);
			const mine = overlap ? LINES.replace("two", "mine") : `${LINES}mine\n`;
			d.disk.set("Late/n.md", mine);
			const body = d.server.getText("content");
			if (overlap) body.delete(4, 3);
			body.insert(overlap ? 4 : 3, "THEIRS");
			const row = d.row(d.text(), "s2", 2);
			await tick(at);
			const file = d.carry("Late/n.md", "Moved/n.md");
			await d.engine.handleRename(new TFolder("Moved", [file]), "Late");
			await row;
			d.reg.enroll(d.id, "test");
			await tick(250);
			// A busy machine needs longer than that.
			for (let ms = 250; ms < 4000 && d.disk.get("Moved/n.md") !== d.text(); ms += 50)
				await tick(50);
			const { "Moved/n.md": text, ...rest } = Object.fromEntries(d.disk);
			expect({ at, old: d.disk.has("Late/n.md"), text }).toEqual({
				at,
				old: false,
				text: d.text(),
			});
			expect(text).toContain("THEIRS");
			// The rename can hide the row: then the update meets the edit in the doc,
			// and that is checked as well.
			if (!overlap) expect(text).toContain("mine");
			expect(Object.values(rest)).toEqual(overlap ? [mine] : []);
		}
	}, 30_000);

test("a write that lands while the row's file read runs is not read as a deletion", async () => {
	const d = await device(LINES);
	d.connect(false);
	d.disk.set(PATH, `${LINES}mine\n`);
	const vault = d.engine.app.vault;
	const read = vault.cachedRead;
	let first = true;
	vault.cachedRead = async (f: unknown) => {
		const text = await read(f);
		if (first) {
			first = false;
			d.server.getText("content").insert(0, "THEIRS\n");
			await d.engine.applyPushedNoteUpdate(d.id, Y.encodeStateAsUpdate(d.server), "h");
		}
		return text;
	};
	await d.row(`THEIRS\n${LINES.replace("four", "four MORE")}`, "s2", 2);
	expect(await d.reg.projectedText(d.id)).toBe(`THEIRS\n${LINES}mine\n`);
	expect(copies(d)).toEqual([]);
});
