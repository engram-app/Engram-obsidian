/** `readableEdit` and `readableBlock`, without a note around them. */
import { describe, expect, test } from "bun:test";
import { parseFrontmatterBlock } from "../src/crdt/frontmatter-codec";
import { madeFromOld, readableBlock, readableEdit } from "../src/crdt/readable-properties";

const block = (...lines: string[]) => lines.map((l) => `${l}\n`).join("");
const edit = (from: string, now: string) => {
	const e = readableEdit(from, now);
	return e && { set: Object.fromEntries(e.set), gone: [...e.gone] };
};

/** Properties of every shape a note has: read one by one they are what the
 *  parser reads in the whole block. */
const SHAPES = [
	"title: A note",
	"tags: [a, b]",
	"list:\n  - a\n  - b: 1",
	"flush:\n- a\n- b",
	"nested:\n  x: 1\n  y:\n    z: 2",
	"text: |\n  one\n\n  key: no key",
	"fold: >-\n  one\n  two",
	'"quoted: key": 1',
	"'it''s': x",
	"1.50: number key",
	"2024: year",
	"empty:",
	"spaced : 1",
	"long: one\n  two",
	"# a comment\nafter: 1 # and one more",
	'url: "https://x.y/z: a"',
	"flow: {a: 1,\n  b: 2\n}",
	"zip: 01234",
	"date: 2026-12-28",
	"map: {{date}}",
];

test("each shape read on its own is what the whole block reads as", () => {
	for (let i = 0; i < SHAPES.length; i++) {
		const lines = [...SHAPES.slice(i), ...SHAPES.slice(0, i)];
		const whole = parseFrontmatterBlock(block(...lines));
		if (whole.kind !== "ok") throw new Error("the block must be readable");
		const read = readableEdit("", block(...lines));
		expect(Object.fromEntries(read!.set)).toEqual(whole.values);
		// Nor is there anything to do between the block and itself.
		expect(edit(block(...lines), block(...lines))).toEqual({ set: {}, gone: [] });
		// A bad line anywhere changes nothing of that.
		for (let at = 0; at <= lines.length; at++) {
			const now = block(...lines.slice(0, at), "bad: Foo: Bar", ...lines.slice(at));
			expect(edit("", now)).toEqual({ set: whole.values, gone: [] });
		}
	}
});

describe("what is left alone", () => {
	const from = block("a: 1", "b: 2");
	test.each([
		["a quote with no end", block('a: "1', "b: 3")],
		["a list with no end", block("a: [1", "b: 3")],
		["a flow block", block("{a: 1,", "b: 3")],
		["more than one document", block("a: 5", "...", "b: 3")],
		["a list above the first property", block("- x", "b: 3")],
	])("%s: nothing is read", (_what, now) => {
		expect(readableEdit(from, now)).toBeNull();
		expect(readableBlock(from, now)).toBe(from);
	});

	test("a property that is there twice, one that is broken, one that may be hidden", () => {
		expect(edit(from, block("a: 5", "a: 6", "b: 3"))).toEqual({ set: { b: "3" }, gone: [] });
		expect(edit(from, block("a: x: y", "b: 3"))).toEqual({ set: { b: "3" }, gone: [] });
		expect(edit(from, block("a 1", "b: 3"))).toEqual({ set: { b: "3" }, gone: [] });
		expect(edit(from, block("c: x: y", "b: 3"))).toEqual({ set: { b: "3" }, gone: ["a"] });
	});
});

test("a new property goes where the file has it, a moved one stays", () => {
	const now = block("b: 2", "new: 1", "bad: x: y", "last: 1", "a: 1");
	const e = readableEdit(block("a: 1", "b: 2"), now);
	expect(e!.place(["a", "b", "theirs"])).toEqual(["a", "b", "new", "last", "theirs"]);
	expect(e!.place(["a", "b", "bad"])).toEqual(["a", "b", "new", "bad", "last"]);
});

test("the block as read: the old lines, with the edit in them", () => {
	const from = block("# top", "a: 1 # one", "b: [x,  y]");
	expect(readableBlock(from, block("a: 1", "b: [x, z]", "c: 3", "due"))).toBe(
		block("# top", "a: 1 # one", "b: [x, z]", "c: 3"),
	);
	expect(readableBlock(from, block("c: x: y"))).toBeNull();
	expect(readableBlock(null, block("a: 1", "due"))).toBe(block("a: 1"));
	expect(readableBlock(null, block("due"))).toBeNull();
});

test("a save from before a write has the old value of all it changed", () => {
	const [from, to] = [block("a: 1", "b: 2", "c: 3"), block("a: 9", "b: 2")];
	expect(madeFromOld(from, to, block("a: 1", "b: 5", "c: 3", "due"))).toBe(true);
	expect(madeFromOld(from, to, block("a: 9", "b: 2", "due: x: y"))).toBe(false);
	expect(madeFromOld(from, from, from)).toBe(false);
});
