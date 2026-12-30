/** The merge base differs from the row's text: which of the two is newer (#959)?
 *  Only a base proven newer may be merged from. A row that is newer means server
 *  text the doc has not got: merged as the user's edit, it doubles. */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { fnv1a } from "../src/sync";
import { device, PATH, tick } from "./helpers/room-device";

const OLD = "one\ntwo\nthree\n";
const BASE = `${OLD}LOCAL\n`;
const THEIRS = BASE.replace("one", "one THEIRS");
const count = (text: string, word: string) => text.split(word).length - 1;

/** The note goes OLD, then BASE. `rows`: as saved at either. */
async function twoBases() {
	const d: any = await device(OLD);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(20);
	const theirs = async (change: (t: Y.Text) => void) => {
		d.server.transact(() => change(d.server.getText("content")));
		await d.engine.applyPushedNoteUpdate(d.id, Y.encodeStateAsUpdate(d.server), "h");
		await tick(40);
	};
	const saved = () => structuredClone(d.engine.exportSyncState());
	await theirs((t) => t.insert(0, "x"));
	await theirs((t) => t.delete(0, 1));
	expect(d.disk.get(PATH)).toBe(OLD);
	const old = saved();
	await theirs((t) => t.insert(t.length, "LOCAL\n"));
	expect(d.disk.get(PATH)).toBe(BASE);
	return { d, rows: { old, base: saved() }, saved };
}

for (const how of ["refused", "down"])
	for (const crash of ["none", "rows saved", "rows of the last base", "rows of the base before"])
		test(`server text comes while the topic is ${how}, crash: ${crash}, then an edit: nothing doubles or is lost`, async () => {
			const { d, rows, saved } = await twoBases();
			if (how === "refused") d.engine.setCrdtManager(null); // main.ts setCrdtRefused
			d.connect(false);
			d.server.getText("content").insert(3, " THEIRS");
			await d.engine.handleStreamEvent({
				event_type: "upsert",
				kind: "note",
				path: PATH,
				id: d.id,
				content: THEIRS,
				content_hash: "s9",
				version: 9,
				seq: 9,
			});
			await tick(40);
			// Down, the text waits for the doc; refused, it goes to the file alone.
			expect(d.disk.get(PATH)).toBe(how === "refused" ? THEIRS : BASE);
			if (crash === "rows saved") await d.restart({ rows: saved() });
			if (crash === "rows of the last base") await d.restart({ rows: rows.base });
			if (crash === "rows of the base before") await d.restart({ rows: rows.old });
			d.engine.setCrdtManager(d.reg);
			await d.save(PATH, `${d.disk.get(PATH)}MINE\n`);
			if (crash !== "none") await d.startup();
			await tick(40);
			d.connect(true);
			d.reg.enroll(d.id, "test");
			await tick(150);
			for (const word of ["THEIRS", "LOCAL"]) expect(count(d.text(), word)).toBe(1);
			expect(d.disk.get(PATH)).toBe(d.text());
			const files = [...d.disk.values()].join("");
			expect(count(files, "MINE")).toBe(1);
			if (how === "down") expect([...d.disk.keys()]).toEqual([PATH]);
		});

const later = (mark: string) => mark.replace(/\d+$/, (n) => String(Number(n) + 9));
for (const [row, mark, want] of [
	["the base before", (m: string) => m, "merged"],
	["no base", () => undefined, "clash"],
	["a base whose own save was lost", later, "clash"],
	["a base of another device's store", (m: string) => `other${m}`, "clash"],
] as const)
	test(`an edit that adds to the base, the row records ${row}: ${want}`, async () => {
		const { d, rows } = await twoBases();
		expect(rows.old[PATH].baseMark).toBeDefined();
		rows.old[PATH].baseMark = mark(rows.old[PATH].baseMark);
		await d.restart({ rows: rows.old });
		expect(await d.reg.takeInUnderFlush(d.id, `${BASE}MINE\n`)).toBe(want);
	});

test("an edit that takes text of the base out is not merged, even from a newer base", async () => {
	const { d, rows } = await twoBases();
	await d.restart({ rows: rows.old });
	expect(await d.reg.takeInUnderFlush(d.id, `${OLD}MINE\n`)).toBe("clash");
});

for (const crash of ["none", "rows saved", "rows not saved"])
	test(`the server puts the text of the base before back while the topic is refused, crash: ${crash}: the row counts as newer`, async () => {
		const { d, rows, saved } = await twoBases();
		d.engine.setCrdtManager(null);
		d.connect(false);
		await d.engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			path: PATH,
			id: d.id,
			content: OLD,
			content_hash: "s9",
			version: 9,
			seq: 9,
		});
		await tick(40);
		expect(d.disk.get(PATH)).toBe(OLD);
		if (crash !== "none")
			await d.restart({ rows: crash === "rows saved" ? saved() : rows.old });
		expect(await d.reg.takeInUnderFlush(d.id, `${BASE}MINE\n`)).toBe("clash");
	});

test("server text comes while the topic is refused and the row is cleared, then a crash: nothing doubles", async () => {
	const { d, rows } = await twoBases();
	d.engine.clearPushedBaselineForId(d.id); // the server dropped a frame: hash 0
	d.engine.setCrdtManager(null);
	d.connect(false);
	d.server.getText("content").insert(3, " THEIRS");
	await d.engine.handleStreamEvent({
		event_type: "upsert",
		kind: "note",
		path: PATH,
		id: d.id,
		content: THEIRS,
		content_hash: "s9",
		version: 9,
		seq: 9,
	});
	await tick(40);
	expect(d.disk.get(PATH)).toBe(THEIRS);
	await d.restart({ rows: rows.old });
	d.engine.setCrdtManager(d.reg);
	await d.save(PATH, `${THEIRS}MINE\n`);
	await d.startup();
	await tick(40);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(150);
	expect(count(d.text(), "THEIRS")).toBe(1);
	expect([...d.disk.values()].join("")).toContain("MINE");
});

const T = "one\ntwo\nthree\nfour\n";
for (const [what, from, theirs, mine] of [
	["a line", T.length, "five PEER\n", (t: string) => t.replace("one", "one MINE")],
	["a word", T.indexOf("three") + 5, " PEER", (t: string) => t.replace("one", "one MINE")],
	["a line, with mine below it", T.length, "five PEER\n", (t: string) => `${t}six MINE\n`],
] as const)
	test(`folder and rows newer than the doc's store: ${what} of the other device is not doubled`, async () => {
		const d: any = await device(T);
		d.connect(false);
		// A file sync tool brought them here, or a power cut took the store's last writes.
		d.server.getText("content").insert(from, theirs);
		const now = d.text();
		const rows = structuredClone(d.engine.exportSyncState());
		rows[PATH] = { ...rows[PATH], hash: fnv1a(now), serverHash: "s2", version: 2, seq: 2 };
		await d.restart({ rows });
		d.disk.set(PATH, mine(now));
		await d.startup();
		await tick(40);
		d.connect(true);
		d.reg.enroll(d.id, "test");
		await tick(200);
		expect(count(d.text(), "PEER")).toBe(1);
		expect([...d.disk.values()].join("")).toContain("MINE");
	});
