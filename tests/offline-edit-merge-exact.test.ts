/**
 * An offline edit that catch-up merges must end as the three-way merge of the
 * two texts, or in a conflict copy. Review of #850: the edit went into the doc
 * before the server's update, so the two were concurrent character changes, and
 * where paragraphs moved they mixed ("B para" and "A para" became "BA para").
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { merge3 } from "../src/crdt/lca-merge";
import { toB64 } from "../src/crdt/wire";
import { fnv1a, MAX_CRDT_NOTE_BYTES } from "../src/sync";
import { BASE, device, OFF, PATH, REMOTE, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

type Device = Awaited<ReturnType<typeof device>>;
const files = (d: Device) => [...d.disk.values()].join("\n");
const copies = (d: Device) => [...d.disk].filter(([p]) => p !== PATH).map(([, t]) => t);
const LINES = "one\ntwo\nthree\nfour\n";

/** `mine` is saved here offline, `theirs` on the other device; the row gets here
 *  first, then the update. */
async function rowFirst(base: string, mine: string, theirs: string) {
	const a = await device(base);
	const b = await device(base, { peer: a });
	a.connect(false);
	b.connect(true);
	a.server.on("update", (u: Uint8Array) => void b.engine.applyPushedNoteUpdate(b.id, u, "h"));
	a.disk.set(PATH, mine);
	await b.save(PATH, theirs);
	await waitFor(() => a.text() === theirs, "sent by the other device");
	await a.row(a.text(), "s2", 2);
	const early = copies(a);
	a.connect(true);
	a.reg.enroll(a.id, "test");
	await tick(120);
	return { a, b, early };
}

test("both devices move the same paragraph: the merge of both, on both", async () => {
	const [A, B, C, D] = ["A para\n\n", "B para\n\n", "C para\n\n", "D para\n"];
	const { a, b } = await rowFirst(A + B + C + D, B + A + C + D, `${B}${C}D para\n\nA para\n`);
	for (const p of ["A para", "B para", "C para", "D para"])
		expect(files(a).split(/\n+/)).toContain(p);
	expect(a.text()).toBe(a.disk.get(PATH) as string);
	expect(b.disk.get(PATH)).toBe(a.text());
});

test("two lines swap, one of them edited on the other device: no word moves", async () => {
	const [o, r, f, s, j] = [
		"ocean jungle zipper",
		"ribbon",
		"forest ladder",
		"stone lamp",
		"jacket",
	];
	const list = (...items: string[]) => items.map((i) => `- ${i}\n`).join("\n");
	const theirs = list(o, "saddle paper", r, f, `${s} rabbit`, j);
	const { a } = await rowFirst(list(o, r, f, s, j), list(o, r, j, s, f), theirs);
	expect(files(a).split("\n")).toContain(`- ${s} rabbit`);
	expect(files(a).split("\n")).toContain(`- ${j}`);
});

test("the same line added on both devices is in the note once, with no copy", async () => {
	const { a } = await rowFirst(LINES, `${LINES}milk\n`, `${LINES.replace("one", "one X")}milk\n`);
	expect(a.disk.get(PATH)).toBe("one X\ntwo\nthree\nfour\nmilk\n");
	expect(copies(a)).toEqual([]);
});

test("the same edit made on both devices: once, with no copy", async () => {
	const [A, B, C] = ["A para\n\n", "B para\n\n", "C para\n"];
	const { a } = await rowFirst(A + B + C, `C para\n\n${A}B para\n`, `C para\n\n${A}B para\n`);
	expect(a.disk.get(PATH)).toBe(`C para\n\n${A}B para\n`);
	expect(a.text()).toBe(`C para\n\n${A}B para\n`);
	expect(copies(a)).toEqual([]);
});

const P = ["p0", "p1", "p2", "p3", "p4"];
const text = (...lines: string[]) => `${lines.join("\n")}\n`;
// A clean three-way merge has the line twice in each of these.
for (const [what, mine, theirs] of [
	[
		"one paragraph moved to two places",
		text("p1", "p0", "p2", "p3", "p4"),
		text("p0", "p2", "p3", "p4", "p1"),
	],
	[
		"moved there, edited here",
		text("p0", "p1 X", "p2", "p3", "p4"),
		text("p0", "p2", "p3", "p1", "p4"),
	],
	["one new line put in at two places", text("p0", "new", ...P.slice(1)), text(...P, "new")],
] as const)
	test(`${what}: a copy, the line is not doubled`, async () => {
		const { a, early } = await rowFirst(text(...P), mine, theirs);
		expect(early).toEqual([mine]);
		expect(a.disk.get(PATH)).toBe(theirs);
		expect(copies(a)).toEqual([mine]);
	});

test("the server's text moved on after the row: judged again, by the newer text", async () => {
	const d = await device(text(...P));
	d.connect(false);
	const mine = text("p1", "p0", "p2", "p3", "p4");
	d.disk.set(PATH, mine);
	await d.row(text(...P, "row"), "s2", 2);
	expect(copies(d)).toEqual([]);
	const body = d.server.getText("content");
	body.insert(body.length, "p1\n");
	body.delete(3, 3);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(100);
	expect(d.disk.get(PATH)).toBe(text("p0", "p2", "p3", "p4", "p1"));
	expect(copies(d)).toEqual([mine]);
});

test("the server's text moved on after the row, and a clean merge is in doubt now: a copy", async () => {
	const [p0, p1, p2] = ["p0 zipper candle", "p1 ladder zipper", "p2 needle ocean"];
	const [p3, p4, p5] = ["p3 ocean candle", "p4 zipper needle", "p5 needle candle"];
	const list = (...lines: string[]) => text("title", "intro", ...lines);
	const base = list(p0, p1, p2, p3, p4, p5);
	const mine = list(p0, p3, p2, p4, p5, p1);
	const theirs = list(p0, p1, p2, p4, p5, `${p3} X`);
	expect(merge3(base, mine, theirs).clean).toBe(true);
	const d = await device(base);
	d.connect(false);
	d.disk.set(PATH, mine);
	await d.row(base.replace("title", "title row"), "s2", 2);
	expect(copies(d)).toEqual([]);
	const body = d.server.getText("content");
	body.delete(0, body.length);
	body.insert(0, theirs);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await waitFor(() => d.disk.get(PATH) !== mine, "written");
	await tick(60);
	expect(d.disk.get(PATH)).toBe(theirs);
	expect(copies(d)).toEqual([mine]);
});

test("no text recorded for the file: its merge base is still used", async () => {
	const d = await device();
	d.engine.syncState.get(PATH).hash = 0;
	expect(await d.reg.mergeBaseOf(d.id)).toBe(BASE);
});

/** The note got " WORK" from the other device. Then the vault folder, with the
 *  sync state, is put back to before that; the doc and its merge base are not in
 *  the folder and stay new. */
async function restoredFolder() {
	const a = await device(LINES);
	const saved = JSON.parse(JSON.stringify(a.engine.exportSyncState()));
	a.connect(true);
	const body = a.server.getText("content");
	body.insert(LINES.indexOf("three") + 5, " WORK");
	a.reg.enroll(a.id, "test");
	await waitFor(() => a.disk.get(PATH)?.includes("WORK") === true, "synced");
	await tick(60);
	a.connect(false);
	a.engine.importSyncState(saved);
	const mine = LINES.replace("one", "one MINE");
	a.disk.set(PATH, mine);
	expect(saved[PATH].hash).toBe(fnv1a(LINES));
	return { a, body, mine };
}

for (const first of ["row", "update", "push"])
	test(`vault folder restored to an older state, ${first} first: the other device's text stays`, async () => {
		const { a, body, mine } = await restoredFolder();
		body.insert(body.length, "five\n");
		if (first === "row") {
			await a.row(a.text(), "s3", 3);
			// Known from the row alone, so the copy does not wait for the server.
			expect(copies(a)).toEqual([mine]);
		}
		if (first === "push") await a.save(PATH, mine);
		if (first === "push") await tick(40);
		a.connect(true);
		if (first === "update")
			await a.engine.applyPushedNoteUpdate(a.id, Y.encodeStateAsUpdate(a.server), "h");
		a.reg.enroll(a.id, "test");
		await tick(120);
		const want = "one\ntwo\nthree WORK\nfour\nfive\n";
		expect(a.text()).toBe(want);
		expect(a.disk.get(PATH)).toBe(want);
		expect(copies(a)).toEqual([mine]);
	});

test("text saved while the write of the merge runs is judged by the same base check", async () => {
	const { a, mine } = await restoredFolder();
	expect(await a.reg.takeInUnderFlush(a.id, mine)).toBe("clash");
});

for (const how of ["row", "open"])
	test(`restored to a state with recorded hash 0, ${how}: the other device's text stays`, async () => {
		const { a, body, mine } = await restoredFolder();
		(a.app.vault.getFileByPath(PATH) as any).stat = { ctime: 1, mtime: 1, size: 1 };
		a.engine.clearPushedBaselineForId(a.id);
		body.insert(body.length, "five\n");
		if (how === "row") await a.row(a.text(), "s3", 3);
		else expect(await a.engine.keepFileEdit(a.id)).toBe(mine);
		expect(copies(a)).toEqual([mine]);
		a.connect(true);
		a.reg.enroll(a.id, "test");
		await tick(120);
		expect(a.text()).toBe("one\ntwo\nthree WORK\nfour\nfive\n");
		expect(copies(a)).toEqual([mine]);
	});

test("an overlap the row shows is copied at once, before the server answers", async () => {
	const { early } = await rowFirst(
		LINES,
		LINES.replace("two", "mine"),
		LINES.replace("two", "2"),
	);
	expect(early).toEqual([LINES.replace("two", "mine")]);
});

test("a note only known from the feed: an overlap is copied at once", async () => {
	const d = await device(LINES, { discovered: true });
	d.connect(false);
	const mine = LINES.replace("two", "mine");
	d.disk.set(PATH, mine);
	await d.row(LINES.replace("two", "theirs"), "s2", 2);
	expect(copies(d)).toEqual([mine]);
});

test("the server writes the properties in its own form: that alone is no overlap", async () => {
	const fm = (tags: string, body: string) => `---\n${tags}\n---\n${body}`;
	const d = await device(fm("tags: [x, y]", LINES));
	d.connect(false);
	d.disk.set(PATH, fm("tags: [x, y, z]", LINES));
	await d.row(fm("tags:\n  - x\n  - y", LINES.replace("one", "one X")), "s2", 2);
	expect(copies(d)).toEqual([]);
});

test("a merge over the size limit is copied, though each side fits", async () => {
	const d = await device(LINES);
	d.connect(false);
	const half = `${"x".repeat(MAX_CRDT_NOTE_BYTES * 0.6)}\n`;
	d.disk.set(PATH, LINES + half);
	await d.row(half.replaceAll("x", "y") + LINES, "s2", 2);
	expect(copies(d)).toEqual([LINES + half]);
});

test("the merge base cannot be read: the edit gets a copy", async () => {
	const d = await device();
	d.connect(false);
	d.disk.set(PATH, BASE + OFF);
	d.reg.mergeBaseOf = async () => {
		throw new Error("no storage");
	};
	await d.row(REMOTE + BASE, "s2", 2);
	expect(copies(d)).toEqual([BASE + OFF]);
});

/** The edit waits in the file for a server that has not answered. */
async function waiting() {
	const d = await device();
	d.connect(false);
	d.disk.set(PATH, BASE + OFF);
	d.remote();
	await d.row(REMOTE + BASE, "s2", 2);
	expect(d.engine.editAwaitsServer(d.id)).toBe(true);
	return d;
}

test("a waiting edit goes into no doc, whoever asks", async () => {
	const d = await waiting();
	expect(await d.reg.applyLocalEdit(d.id, BASE + OFF)).toBeNull();
	expect(await d.engine.pushFile(d.engine.app.vault.getFileByPath(PATH))).toBe(false);
	expect(await d.reg.projectedText(d.id)).toBe(BASE);
});

test("a row that only repeats the old text leaves the edit waiting", async () => {
	const d = await waiting();
	await d.row(BASE, "s3", 3);
	expect(d.engine.editAwaitsServer(d.id)).toBe(true);
});

test("the server's text never comes: the edit is copied, then pushed", async () => {
	const d = await waiting();
	const staged = d.engine.pendingConvergence.get(d.id);
	staged.at -= 10 * 60_000;
	await d.engine.pushFile(d.engine.app.vault.getFileByPath(PATH));
	expect(copies(d)).toEqual([BASE + OFF]);
	expect(await d.reg.projectedText(d.id)).toBe(BASE + OFF);
	expect(d.engine.editAwaitsServer(d.id)).toBe(false);
});

test("no copy possible either: the edit stays in the file and is not sent", async () => {
	const d = await waiting();
	d.engine.pendingConvergence.get(d.id).at -= 10 * 60_000;
	d.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	await d.engine.pushFile(d.engine.app.vault.getFileByPath(PATH));
	expect(d.disk.get(PATH)).toBe(BASE + OFF);
	expect(await d.reg.projectedText(d.id)).toBe(BASE);
});

test("deleted on the other device while the edit waits, its doc not loaded: a copy", async () => {
	const d = await waiting();
	await d.reg.destroyAll();
	await d.engine.applySyncChange({
		type: "note",
		id: d.id,
		path: PATH,
		content: "",
		content_hash: "s3",
		version: 3,
		seq: 3,
		deleted: true,
	});
	await tick(40);
	expect(d.disk.has(PATH)).toBe(false);
	expect(copies(d)).toEqual([BASE + OFF]);
});

test("the server has nothing new after all: the waiting edit is still sent", async () => {
	const d = await device();
	d.connect(true);
	d.disk.set(PATH, BASE + OFF);
	// The doc holds the server's text already; only the row is late.
	await d.row(REMOTE + BASE, "s2", 2);
	await waitFor(() => d.text() === BASE + OFF, "sent");
	expect(copies(d)).toEqual([]);
});

/** The server's state read without a room, as the real server answers it. */
const roomFree = (d: Device) => {
	const reads: string[] = [];
	d.engine.setCrdtPorts({
		docState: async (id: string) => {
			reads.push(id);
			return { b64: toB64(Y.encodeStateAsUpdate(d.server)), head: "h1", gen: 0 };
		},
	});
	return reads;
};

test("the edit is merged off one read of the server's state, and the doc is freed", async () => {
	const d = await device();
	d.connect(true);
	await d.reg.destroyAll();
	const reads = roomFree(d);
	d.disk.set(PATH, BASE + OFF);
	d.remote();
	await d.row(REMOTE + BASE, "s2", 2);
	await waitFor(() => d.text() === REMOTE + BASE + OFF, "sent");
	await waitFor(() => !d.reg.hasDoc(d.id), "freed");
	expect(d.disk.get(PATH)).toBe(REMOTE + BASE + OFF);
	expect(reads).toEqual([d.id]);
	expect(d.reg.enrolled.size).toBe(0);
	expect(copies(d)).toEqual([]);
});

test("merged through a room, with slow file reads: recorded and freed after the write", async () => {
	const d = await device(BASE, { readMs: 15 });
	d.connect(true);
	d.disk.set(PATH, BASE + OFF);
	d.remote();
	await d.row(REMOTE + BASE, "s2", 2);
	await waitFor(() => d.disk.get(PATH) === REMOTE + BASE + OFF, "written");
	await waitFor(() => d.engine.syncState.get(PATH).serverHash === "s2", "recorded");
	await waitFor(() => !d.reg.hasDoc(d.id), "freed");
	expect(d.text()).toBe(REMOTE + BASE + OFF);
});

test("offline again before the merged edit is sent: the freed doc still has it to send", async () => {
	const d = await device();
	d.connect(true);
	await d.reg.destroyAll();
	roomFree(d);
	d.disk.set(PATH, BASE + OFF);
	d.remote();
	d.connect(false);
	await d.row(REMOTE + BASE, "s2", 2);
	await waitFor(() => !d.reg.hasDoc(d.id), "freed");
	expect(d.text()).toBe(REMOTE + BASE);
	expect(d.reg.needsResend(d.id)).toBe(true);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await waitFor(() => d.text() === REMOTE + BASE + OFF, "sent");
	expect(copies(d)).toEqual([]);
});

test("a doc is not freed while its text is being written, nor in an open room", async () => {
	const d = await device();
	let release = () => {};
	const process = d.engine.app.vault.process;
	d.engine.app.vault.process = async (...a: unknown[]) => {
		await new Promise<void>((r) => {
			release = r;
		});
		return process(...a);
	};
	d.remote();
	const applied = d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server));
	await tick(20);
	d.reg.freeStored(d.id);
	expect(d.reg.hasDoc(d.id)).toBe(true);
	release();
	await applied;
	expect(d.disk.get(PATH)).toBe(REMOTE + BASE);
	d.reg.enroll(d.id, "test");
	await tick(5);
	d.reg.freeStored(d.id);
	expect(d.reg.hasDoc(d.id)).toBe(true);
	d.reg.reset(d.id);
	d.reg.freeStored(d.id);
	expect(d.reg.hasDoc(d.id)).toBe(false);
});

test("a note open in an editor keeps its doc after the merge", async () => {
	const d = await waiting();
	d.reg.reset(d.id); // no open room
	await d.reg.getText(d.id);
	d.engine.setLiveBoundCheck(() => true);
	d.engine.freeMergedDoc(d.id);
	expect(d.reg.hasDoc(d.id)).toBe(true);
	d.engine.setLiveBoundCheck(() => false);
	d.engine.freeMergedDoc(d.id);
	expect(d.reg.hasDoc(d.id)).toBe(false);
});

test("a doc loaded only for its merge base is freed, unless someone else asked for it", async () => {
	const d = await device();
	await d.reg.destroyAll();
	expect(await d.reg.mergeBaseOf(d.id)).toBe(BASE);
	expect(d.reg.hasDoc(d.id)).toBe(false);
	const [, text] = await Promise.all([d.reg.mergeBaseOf(d.id), d.reg.projectedText(d.id)]);
	expect(text).toBe(BASE);
	expect(d.reg.hasDoc(d.id)).toBe(true);
});
