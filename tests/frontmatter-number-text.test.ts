/**
 * A number in a note's properties keeps the characters it was typed with
 * (Engram#3392): `zip: 01234` was synced as 1234 and `ver: 1.10` as 1.1. The
 * server (frontmatter_test.exs) and the web app (frontmatter-codec.test.ts)
 * hold the same list.
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import {
	CONTENT_KEY,
	emitFrontmatter,
	frontmatterOf,
	keepDiskFrontmatter,
	parseFrontmatter,
	parseFrontmatterBlock,
	sameNoteMeaning,
} from "../src/crdt/frontmatter-codec";
import { seedContentInto } from "../src/crdt/note-seed";
import { syncedNote } from "./helpers/first-sync-fm";

const file = (fm: string, body = "body\n") => `---\n${fm}\n---\n${body}`;

const TYPED = [
	"01234",
	"0044123",
	"007",
	"-0",
	"+5",
	"1.10",
	"4.50",
	"1.00",
	"-2.50",
	"1e3",
	".5",
	"5.",
	"0x1F",
	"0o17",
	"1000.0",
	"3.14159265358979323846",
	"00000000000000000000123",
];

test.each(TYPED)("%s keeps every character", (typed) => {
	const cases: [string, unknown][] = [
		[`v: ${typed}\n`, typed],
		[`v: ${typed} # c\n`, typed],
		[`v: [${typed}, x]\n`, [typed, "x"]],
		[`v:\n  - ${typed}\n`, [typed]],
		[`v: {n: ${typed}}\n`, { n: typed }],
		[`v:\n  ${typed}: x\n`, { [typed]: "x" }],
	];
	for (const [block, want] of cases) {
		const parsed = parseFrontmatter(block)!;
		expect(JSON.parse(parsed.values.v!)).toEqual(want);
		expect(parseFrontmatter(emitFrontmatter(["v"], parsed.values))).toEqual(parsed);
	}
});

test.each(["0", "7", "-12", "1.5", "-1.5", "1.0", "0.25", "1.0e3", "12345678901234567890"])(
	"%s, a number we write as typed, stays a number with all its digits",
	(typed) => {
		expect(parseFrontmatter(`v: ${typed}\n`)!.values).toEqual({ v: typed });
		// This render is the backup one: no wasm is loaded in this file.
		expect(emitFrontmatter(["v"], { v: typed })).toBe(`v: ${typed}\n`);
		expect(parseFrontmatter(`v: {b: 1, a: ${typed}}\n`)!.values).toEqual({
			v: `{"a":${typed},"b":1}`,
		});
	},
);

test.each(["1.0", "0.0", "1.0e3", "7"])("a nested key typed %s keeps its characters", (key) => {
	expect(parseFrontmatter(`v:\n  ${key}: x\n`)!.values.v).toBe(JSON.stringify({ [key]: "x" }));
});

test.each(['v:\n  01: a\n  "01": b\n', "v:\n  - {1.10: a, '1.10': b}\n"])(
	"a nested number key beside its quoted twin is not read, so neither is lost: %j",
	(block) => {
		expect(parseFrontmatterBlock(block).kind).toBe("degraded");
	},
);

const docWith = (values: Record<string, string>) => {
	const doc = new Y.Doc();
	doc.getArray<string>("frontmatter_order").insert(0, Object.keys(values));
	for (const [k, v] of Object.entries(values)) doc.getMap<string>("frontmatter").set(k, v);
	doc.getText(CONTENT_KEY).insert(0, "body\n");
	return doc;
};

// What an older plugin or server stored for the file's text.
test.each([
	["1.10", "1.1"],
	["01234", "1234"],
	["1.0", "1"],
	["1000.0", "1.0e3"],
	["1000.0", "1000"],
	["[1.10, 2]", "\n  - 1.1\n  - 2"],
	["12345678901234567890", "12345678901234567000"],
])("a synced file with %s is not edited by the upgrade", (typed, stored) => {
	const disk = file(`v: ${typed}`);
	expect(sameNoteMeaning(file(`v: ${stored}`), disk)).toBe(true);
	expect(sameNoteMeaning(disk, file(`v: ${stored}`))).toBe(true);
	// A change from another device does not cost the file its characters.
	expect(keepDiskFrontmatter(file(`v: ${stored}`, "new\n"), disk)).toBe(
		file(`v: ${typed}`, "new\n"),
	);
});

test.each([
	["1.10", "1.100"],
	["1.10", "1.2"],
	["01234", "001234"],
	["'1.1'", "1.1"],
	["'1.10'", "1.1"],
	["[1.10, 2]", "[1.10, 3]"],
	["[1.10, 01]", "[1.1, 001]"],
])("%s and %s are two values", (a, b) => {
	expect(sameNoteMeaning(file(`v: ${a}`), file(`v: ${b}`))).toBe(false);
});

test("the quoted text the server writes is the file's own", () => {
	expect(sameNoteMeaning(file("v: '1.10'"), file("v: 1.10"))).toBe(true);
});

test("an ingest with no known base stores the text", () => {
	const doc = docWith({ ver: "1.1", n: "3" });
	seedContentInto(doc, doc.getText(CONTENT_KEY), file("ver: 1.10\nn: 3", "body more\n"), true);
	expect(frontmatterOf(doc)).toEqual({ order: ["ver", "n"], values: { ver: '"1.10"', n: "3" } });
});

// Through the registry, as a saved file is. A value nobody edited stays as the
// doc has it: another device may have changed 1.10 to 1.1 since.
for (const [name, from, to, ver] of [
	["a body edit of an older note", "ver: 1.10\nn: 3", "ver: 1.10\nn: 3", "1.1"],
	["another property of an older note", "ver: 1.10\nn: 3", "ver: 1.10\nn: 4", "1.1"],
	["1.1 changed to 1.10 by hand", "ver: 1.1\nn: 3", "ver: 1.10\nn: 3", '"1.10"'],
	["1.10 changed to 1.1 by hand", "ver: 1.10\nn: 3", "ver: 1.1\nn: 3", "1.1"],
] as const) {
	test(`${name} syncs what was edited and leaves the file alone`, async () => {
		const d = await syncedNote(docWith({ ver: "1.1", n: "3" }), file(from));
		await d.ingest(file(from));
		const edited = file(to, from === to ? "body typed\n" : "body\n");
		await d.ingest(edited);
		expect(d.disk.get(d.PATH)).toBe(edited);
		expect((await d.state()).values.ver).toBe(ver);
		expect((await d.state()).values.n).toBe(to.at(-1)!);
		await d.reg.destroyAll();
	});
}

test("an unchanged older file writes nothing into the doc", async () => {
	const disk = file("ver: 1.10\nn: 3");
	const d = await syncedNote(docWith({ ver: "1.1", n: "3" }), disk);
	const before = Y.encodeStateVector(await d.reg.getDoc(d.ID));
	await d.ingest(disk);
	expect(d.disk.get(d.PATH)).toBe(disk);
	expect(Y.encodeStateVector(await d.reg.getDoc(d.ID))).toEqual(before);
	await d.reg.destroyAll();
});

// The same through an open note, whose saves bring in only the properties.
test.each([
	["ver: 1.10\nn: 3", "ver: 1.10\nn: 3", "1.1"],
	["ver: 1.10\nn: 3", "ver: 1.10\nn: 4", "1.1"],
	["ver: 1.1\nn: 3", "ver: 1.10\nn: 3", '"1.10"'],
])("open note over a doc with 1.1: %j -> %j", async (from, to, ver) => {
	const d = await syncedNote(docWith({ ver: "1.1", n: "3" }), file(from));
	await d.ingest(file(from));
	d.live.isBound = () => true;
	for (const body of ["body typed\n", "body typed more\n"]) {
		d.disk.set(d.PATH, file(to, body));
		d.engine.handleModify(d.file);
		await new Promise((r) => setTimeout(r, 60));
		expect((await d.state()).values).toEqual({ ver, n: to.at(-1)! });
	}
	await d.reg.destroyAll();
});

/** Another device sets one property. */
async function remoteSet(d: Awaited<ReturnType<typeof syncedNote>>, key: string, value: string) {
	const peer = new Y.Doc();
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(await d.reg.getDoc(d.ID)));
	const seen = Y.encodeStateVector(peer);
	peer.getMap("frontmatter").set(key, value);
	return d.reg.applyRemoteUpdate(d.ID, Y.encodeStateAsUpdate(peer, seen));
}

test.each([
	["1.10", "1.1"],
	["01234", "1234"],
])("another device types %s, then changes it to %s", async (typed, num) => {
	const d = await syncedNote(docWith({ v: num }), file(`v: ${typed}`));
	await remoteSet(d, "v", `"${typed}"`);
	expect(d.disk.get(d.PATH)).toBe(file(`v: ${typed}`));
	await remoteSet(d, "v", num);
	expect(d.disk.get(d.PATH)).toBe(file(`v: ${num}`));
	await d.reg.destroyAll();
});

// The file has the only copy of an older note's typed characters. The key is
// not `n`: the wasm emitter quotes that one (YAML 1.1 reads it as false) and the
// JS fallback does not, and which of them runs depends on the files before this.
test.each([
	["num: 3", "num", "4", "num: 4"],
	["num: 1.10", "num", '"1.10"', "num: 1.10"],
	["num: 1.10", "num", "1.2", "num: 1.2"],
])("another device's edit of %j to %j=%s leaves the other numbers", async (n, key, value, now) => {
	const fm = (x: string) =>
		`zip: 01234 # home\n${x}\nids:\n  - 007\n  - 8\nsub:\n  a: 1.10\n1.50: 4.50`;
	const old = { zip: "1234", num: n === "num: 3" ? "3" : "1.1", ids: "[7,8]", sub: '{"a":1.1}' };
	const d = await syncedNote(docWith({ ...old, "1.50": "4.5" }), file(fm(n)));
	await remoteSet(d, key, value);
	expect(d.disk.get(d.PATH)).toBe(file(fm(now)));
	// Nor does the next save here change them in the doc.
	await d.ingest(file(fm(now), "body typed\n"));
	expect(d.disk.get(d.PATH)).toBe(file(fm(now), "body typed\n"));
	expect((await d.state()).values).toEqual({ ...old, "1.50": "4.5", [key]: value });
	await d.reg.destroyAll();
});

test.each([
	["{zip: 01234, n: 3}", "a flow block"],
	["zip: &z 01234\nother: *z\nn: 3", "an anchor"],
])("%s: the doc's own block is written when the lines cannot be kept (%s)", (fm) => {
	const next = file("zip: 1234\nother: 1234\nn: 4");
	const kept = keepDiskFrontmatter(next, file(fm));
	expect(sameNoteMeaning(kept, next)).toBe(true);
});

test("a value that is not JSON does not stop another device's change", async () => {
	const d = await syncedNote(docWith({ v: "not json", num: "3" }), file("v: x\nnum: 3"));
	expect(await remoteSet(d, "v", '"new"')).toBe(true);
	expect(d.disk.get(d.PATH)).toBe(file("v: new\nnum: 3"));
	await d.reg.destroyAll();
});

test("a body edit leaves an older number under a number key alone", async () => {
	const d = await syncedNote(docWith({ "1.50": "1.1" }), file("1.50: 1.10"));
	await d.ingest(file("1.50: 1.10"));
	await d.ingest(file("1.50: 1.10", "body typed\n"));
	expect((await d.state()).values).toEqual({ "1.50": "1.1" });
	await d.reg.destroyAll();
});
