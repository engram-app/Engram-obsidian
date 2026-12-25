import { describe, expect, test } from "bun:test";
import { keptBothSides, merge3, mergeDiskOntoDoc, mergeSure } from "../../src/crdt/lca-merge";

describe("mergeDiskOntoDoc", () => {
	test("applies a disk-side edit that the doc has not seen", () => {
		const r = mergeDiskOntoDoc("hello", "hello world", "hello");

		expect(r.text).toBe("hello world");
		expect(r.clean).toBe(true);
	});

	test("PRESERVES a remote edit the disk snapshot predates", () => {
		// The whole point. Two-way diff(current -> disk) would delete " remote"
		// because the disk snapshot was read before the remote merge landed. This
		// is the stale-snapshot revert class (e2e test_83), and the reason
		// applyLocalEdit needs a 3-attempt retry loop without an LCA.
		const lca = "line one\n";
		const disk = "line one\nlocal\n";
		const current = "line one\nremote\n";

		const r = mergeDiskOntoDoc(lca, disk, current);

		expect(r.text).toContain("remote");
		expect(r.text).toContain("local");
	});

	test("is a no-op when disk matches the base", () => {
		const r = mergeDiskOntoDoc("same", "same", "doc has moved on");

		// No disk-side delta means nothing to apply — the doc keeps its own state
		// rather than being dragged back to a stale snapshot.
		expect(r.text).toBe("doc has moved on");
		expect(r.clean).toBe(true);
	});

	test("returns the disk content unchanged when doc equals base", () => {
		const r = mergeDiskOntoDoc("base", "edited on disk", "base");

		expect(r.text).toBe("edited on disk");
	});

	test("applies a pure deletion made on disk", () => {
		const r = mergeDiskOntoDoc("a\nb\nc\n", "a\nc\n", "a\nb\nc\n");

		expect(r.text).toBe("a\nc\n");
		expect(r.clean).toBe(true);
	});

	test("keeps a remote insertion while applying a disk deletion elsewhere", () => {
		const lca = "one\ntwo\nthree\n";
		const disk = "one\nthree\n"; // deleted "two"
		const current = "one\ntwo\nthree\nfour\n"; // remote appended "four"

		const r = mergeDiskOntoDoc(lca, disk, current);

		expect(r.text).toContain("four");
		expect(r.text).not.toContain("two");
	});

	test("reports clean=false when a hunk could not be applied", () => {
		// Overlapping edits to the same region. The merge still returns usable
		// text, but the caller needs to know it was not a clean apply so it can
		// fall back rather than silently shipping a mangled note.
		const lca = "the quick brown fox jumps over the lazy dog";
		const disk = "the SLOW brown fox jumps over the lazy dog";
		const current = "totally different content with no relation whatsoever";

		const r = mergeDiskOntoDoc(lca, disk, current);

		expect(r.clean).toBe(false);
	});

	test("handles an empty base without throwing", () => {
		const r = mergeDiskOntoDoc("", "new content", "");

		expect(r.text).toBe("new content");
	});

	test("handles emptying a file on disk", () => {
		const r = mergeDiskOntoDoc("content", "", "content");

		expect(r.text).toBe("");
	});

	test("is stable when all three inputs are identical", () => {
		const r = mergeDiskOntoDoc("x", "x", "x");

		expect(r.text).toBe("x");
		expect(r.clean).toBe(true);
	});
});

describe("merge3 (both sides' edits on one base, CRDT-like)", () => {
	const cases: [string, string, string, string, string | null][] = [
		// [name, base, local, remote, expected merged text | null = conflict]
		["no edits", "a\n", "a\n", "a\n", "a\n"],
		["local only", "a\n", "a\nL\n", "a\n", "a\nL\n"],
		["remote only", "a\n", "a\n", "a\nR\n", "a\nR\n"],
		[
			"both append at EOF: remote first, both kept",
			"base line\n",
			"base line\nB change\n",
			"base line\nA change\n",
			"base line\nA change\nB change\n",
		],
		[
			"edits in different paragraphs",
			"# T\n\npara one\n\npara two\n",
			"# T\n\npara one EDIT\n\npara two\n",
			"# T\n\npara one\n\npara two REMOTE\n",
			"# T\n\npara one EDIT\n\npara two REMOTE\n",
		],
		[
			"same word changed differently",
			"one two three\n",
			"one TWO three\n",
			"one deux three\n",
			null,
		],
		["whole text replaced differently", "xxx\n", "zzz\n", "yyy\n", null],
		["identical edit on both sides applied once", "a b c\n", "a B c\n", "a B c\n", "a B c\n"],
		[
			"insert inside the other side's deletion",
			"keep DROPME keep\n",
			"keep DROP+ME keep\n",
			"keep  keep\n",
			null,
		],
		// Line granularity: both sides touched one line, so it is refused, and a
		// "\r\n" can never be split (review of PR 615).
		["two edits on one line", "abcXYZdef\n", "abc!XYZdef\n", "abcdef\n", null],
		["CRLF conversion vs line join", "a\nb", "a\r\nb", "ab", null],
		[
			"one insert contains the other: refused, not duplicated",
			"Hello world.\n",
			"Hello world.\nNew line\n",
			"Hello world.\nNew line\nMore from remote\n",
			null,
		],
		[
			"task line on both, plus more on remote",
			"# T\n\nbody\n",
			"# T\n\nbody\n- [ ] task\n",
			"# T\n\nbody\n- [ ] task\nintro\n",
			null,
		],
		[
			"surrogate pairs around an edit",
			"🤣 a 😂\nmid\n",
			"🤣 A 😂\nmid\n",
			"🤣 a 😂\nmid\nR\n",
			"🤣 A 😂\nmid\nR\n",
		],
		[
			"local deletes, remote edits elsewhere",
			"1\n2\n3\n4\n",
			"1\n3\n4\n",
			"1\n2\n3\n4!\n",
			"1\n3\n4!\n",
		],
		[
			"delete next to the other side's edit (touching lines, disjoint characters): merged",
			"1\n2\n3\n",
			"1\n3\n",
			"1\n2\n3!\n",
			"1\n3!\n",
		],
		// No trailing newline: keeping both would join them into one line "RL".
		["empty base, both write", "", "L", "R", null],
		[
			"EOF line loses its newline on one side, other appends",
			"x\na\n",
			"x\na\nadd\n",
			"x\nab",
			null,
		],
		["both append, no trailing newline in the result", "x\n", "x\nL", "x\nR", null],
	];
	for (const [name, base, local, remote, want] of cases) {
		test(name, () => {
			const r = merge3(base, local, remote);
			if (!r.clean) expect(r.text).toBe(remote); // a refusal changes nothing
			if (want === null) {
				expect(r.clean).toBe(false);
			} else {
				expect(r.clean).toBe(true);
				expect(r.text).toBe(want);
			}
		});
	}
});

test("merge3: edits on adjacent lines merge (the clashing region is re-merged by character)", () => {
	expect(merge3("1\n2\n3\n", "1\nTWO\n3\n", "1\n2\nTHREE\n")).toEqual({
		text: "1\nTWO\nTHREE\n",
		clean: true,
	});
	// A line replaced on one side plus a line inserted right under it.
	expect(merge3("a\nold\nb\n", "a\nold\nnew line\nb\n", "a\nnew\nb\n")).toEqual({
		text: "a\nnew\nnew line\nb\n",
		clean: true,
	});
	// Different words of one line.
	expect(merge3("one two three\n", "ONE two three\n", "one two THREE\n")).toEqual({
		text: "ONE two THREE\n",
		clean: true,
	});
	// The same word on both sides is a real overlap.
	expect(merge3("one two three\n", "one TWO three\n", "one deux three\n").clean).toBe(false);
	expect(merge3("1\n2\n3\n4\n", "1\nTWO\n3\n4\n", "1\n2\n3\nFOUR\n")).toEqual({
		text: "1\nTWO\n3\nFOUR\n",
		clean: true,
	});
});

test("merge3: an appended line plus an edit elsewhere is not duplicated", () => {
	// Character diffs shifted the append's alignment on one side and kept it twice.
	expect(
		merge3("# T\n\nbody\n", "# T\n\nbody\n- [ ] task\n", "# T\n\nintro\nbody\n- [ ] task\n"),
	).toEqual({ text: "# T\n\nintro\nbody\n- [ ] task\n", clean: true });
});

// Each is a clean `merge3` that is wrong, found by random moves and edits (#835).
for (const [what, base, mine, theirs, wrong] of [
	[
		"a paragraph moved here, moved and edited there, stands twice",
		[
			"p0 zipper candle",
			"p1 ladder zipper",
			"p2 needle ocean",
			"p3 ocean candle",
			"p4 zipper needle",
			"p5 needle candle",
		],
		[
			"p0 zipper candle",
			"p3 ocean candle",
			"p2 needle ocean",
			"p4 zipper needle",
			"p5 needle candle",
			"p1 ladder zipper",
		],
		[
			"p0 zipper candle",
			"p1 ladder zipper",
			"p2 needle ocean",
			"p4 zipper needle",
			"p5 needle candle",
			"p3 ocean candle X",
		],
		"p3 ocean candle\n",
	],
	[
		"as above, and both added one same line",
		["p0 ocean candle", "", "p1 ladder candle", "", "p2 ladder candle", "", "p3 zipper needle"],
		["new", "", "p0 ocean candle <A>", "", "p2 ladder candle", "", "p3 zipper needle"],
		[
			"new",
			"",
			"p1 ladder candle",
			"",
			"p2 ladder candle",
			"",
			"<B> p0 ocean candle",
			"",
			"p3 zipper needle",
		],
		"p0 ocean candle <A>\n",
	],
	[
		"one new line put in at two places",
		["p0 ladder", "p1 ocean", "p2 needle", "p3 candle"],
		["new", "p0 ladder", "p1 ocean", "p2 needle", "p3 candle"],
		["p0 ladder", "p1 ocean", "p2 needle", "new", "p3 candle"],
		"new\np3 candle\n",
	],
	[
		"words added to a line the other side dropped go to its neighbour",
		["- p0 summer summer", "- p1 summer needle", "- p2 ladder candle", "- p3 zipper candle"],
		["- p0 summer summer", "- qA2 new", "- p1 summer needle", "- <A1> p3 zipper candle"],
		["- p0 summer summer", "- <B2> p2 ladder candle", "- p3 zipper candle"],
		"- <B2> <A1> p3 zipper candle\n",
	],
	[
		"words added to a line the other side moved go to the line now there",
		["- p0 ocean needle", "- p1 ocean zipper", "- p2 ocean summer", "- p3 summer summer"],
		["- qA1 new", "- p0 ocean needle", "- p3 summer summer", "- p1 ocean zipper"],
		["- <B1> p0 ocean needle", "- p1 ocean zipper", "- p2 ocean summer", "- p3 summer summer"],
		"- <B1> qA1 new\n",
	],
	[
		"words added there to a line replaced here",
		["- p0 candle candle", "- p1 zipper ocean", "- p2 summer candle", "- p3 needle ocean"],
		["- qS new", "- p1 zipper ocean", "- p2 summer candle", "- p3 needle ocean"],
		["- <B1> p0 candle candle", "- p1 zipper ocean", "- p3 needle ocean", "- p2 summer candle"],
		"- <B1> qS new\n",
	],
	[
		"words added here to a line replaced there",
		["- p0 ocean needle", "- p1 needle candle", "- p2 ladder ocean", "- p3 ladder summer"],
		["- p0 ocean needle", "- <A1> p1 needle candle", "- p2 ladder ocean", "- p3 ladder summer"],
		["- p0 ocean needle", "- qS new", "- p2 ladder ocean", "- p3 ladder summer"],
		"- <A1> qS new\n",
	],
	[
		"the words of two lines end up in one",
		["- p0 ocean candle", "- p1 ladder ocean", "- p2 needle summer", "- p3 summer ocean"],
		[
			"- p0 ocean candle",
			"- p1 ladder ocean",
			"- <A2> p2 needle summer",
			"- p3 summer ocean <A1>",
		],
		[
			"- p0 ocean candle",
			"- qS new",
			"- p2 needle summer",
			"- p1 ladder ocean",
			"- <B3> p3 summer ocean",
		],
		"- <A2> <B3> p3 summer ocean <A1>\n",
	],
	[
		"each side took out what the other kept",
		["one", "two", "three", "four"],
		["two", "three"],
		["one", "", "four"],
		"\n",
	],
	[
		"a word of the line next to it, almost the same",
		["- p0 ladder ocean", "- p2 zipper zipper", "- p3 zipper ocean"],
		["- p0 ladder ocean", "- p3 zipper ocean <A3>", "- p2 zipper zipper <A2>"],
		["- p0 ladder ocean", "- p2 zipper zipper", "- p3 B1 ocean"],
		"- p2 B1 zipper <A2>\n",
	],
	[
		"the same, with the sides changed",
		["- p0 ladder ocean", "- p2 zipper zipper", "- p3 zipper ocean"],
		["- p0 ladder ocean", "- p2 zipper zipper", "- p3 B1 ocean"],
		["- p0 ladder ocean", "- p3 zipper ocean <A3>", "- p2 zipper zipper <A2>"],
		"- p2 B1 zipper <A2>\n",
	],
] as const)
	test(`mergeSure refuses: ${what}`, () => {
		const [b, m, t] = [base, mine, theirs].map((l) => `${l.join("\n")}\n`) as [
			string,
			string,
			string,
		];
		const { text, clean } = merge3(b, m, t);
		expect(clean).toBe(true);
		expect(text).toContain(wrong);
		expect(mergeSure(b, m, t)).toBeNull();
	});

for (const [what, base, mine, theirs] of [
	[
		"words added to both ends of one line",
		"a\none two\nb\n",
		"a\nX one two\nb\n",
		"a\none two Y\nb\n",
	],
	["a line dropped here, another edited there", "a\nb\nc\nd\n", "a\nc\nd\n", "a\nb\nc\nd Y\n"],
	["the same line dropped on both sides", "a\nb\nc\n", "a\nc\n", "a\nc\n"],
	["the same line added on both sides", "a\nb\n", "a\nb\nc\n", "a\nb\nc\n"],
	["each side adds a line of its own", "a\nb\n", "a\nb\nx\n", "y\na\nb\n"],
] as const)
	test(`mergeSure takes: ${what}`, () => {
		const { text, clean } = merge3(base, mine, theirs);
		expect(clean).toBe(true);
		expect(mergeSure(base, mine, theirs)).toBe(text);
	});

for (const [what, now, base, mine, theirs, kept] of [
	["the merge of the texts", "a X\nb\nc Y\n", "a\nb\nc\n", "a X\nb\nc\n", "a\nb\nc Y\n", true],
	["both sides' additions, in the doc's order", "a<1><2>\n", "a\n", "a<2>\n", "a<1>\n", true],
	["a new line in one side's rewrite", "x\nnew\ny\n", "a\nb\n", "a\nnew\nb\n", "x\ny\n", true],
	["a new line cut up", "x\nn\new\ny\n", "a\nb\n", "a\nnew\nb\n", "x\ny\n", false],
	["words of two rewrites mixed", "kite tree\n", "a dog\n", "kite sun\n", "blue tree\n", false],
	["one side's edit, the other put its line back", "a X\n", "a\n", "a X\n", "a\n", true],
	["a word on a line they typed again", " Xa\n", "a\n", "a X\n", "a\n", false],
	["a line typed again under their word", " Xa\n", "a\n", "a\n", "a X\n", false],
	["two additions, one line typed again", "2 X1\n1\n", "1\n", "1 X\n", "2\n1\n", false],
	["two additions, and a line twice", "a<1><2>\na\n", "a\n", "a<2>\n", "a<1>\n", false],
	[
		"a word on a line, theirs with a line after it",
		"a<1><2>\nx\n",
		"a\n",
		"a<2>\n",
		"a<1>\nx\n",
		true,
	],
	["two additions, one cut up", "a<<1>2>\n", "a\n", "a<2>\n", "a<1>\n", false],
	[
		"a new line, and their lines in another order",
		"y\nx\nnew\n",
		"a\nb\n",
		"a\nnew\nb\n",
		"x\ny\n",
		false,
	],
	[
		"two new lines in another order",
		"x\nn2\nn1\ny\n",
		"a\nb\n",
		"a\nn1\nn2\nb\n",
		"x\ny\n",
		false,
	],
	// Both moved "p"; `theirs` still shows it at its old place as well.
	["a line both moved, twice", "b\np\nc\np\n", "p\nb\nc\n", "b\np\nc\n", "p\nb\nc\np\n", false],
	// The same, and their line lost its start where both deleted text.
	[
		"a line both moved, cut",
		"a\n2 b\np\nc\np X\n",
		"a\np\n- 2 b\nc\n",
		"a\n- 2 b\nc\np X\n",
		"a\np\n2 b\np\nc\n",
		false,
	],
	[
		"another empty task",
		"- [ ] \nx\n- [ ] \ny Z\n",
		"- [ ] \ny\n",
		"- [ ] \ny Z\n",
		"- [ ] \nx\n- [ ] \ny\n",
		true,
	],
] as const)
	test(`keptBothSides: ${what} is ${kept ? "fine" : "a mix"}`, () => {
		expect(keptBothSides(base, mine, theirs, now)).toBe(kept);
	});

const numbered = (tag: string, n: number) =>
	Array.from({ length: n }, (_, i) => `${tag}${i} ${tag.repeat(9)}\n`).join("");
for (const [what, theirs, kept, fine] of [
	["a new line like one we typed again", "a dog and a cat\nb\na dog and a cow\n", "b\n", false],
	["a new line like one we never touched", "a dog and a cat\nb\na dog and a cow\n", null, true],
	["another new line", "a dog and a cat\nb\nsomething else\n", "b\n", true],
] as const)
	test(`keptBothSides, both may have deleted the same: ${what} is ${fine ? "fine" : "a mix"}`, () => {
		const base = "a dog and a cat\nb\n";
		expect(keptBothSides(base, base, theirs, theirs, kept)).toBe(fine);
	});

test("keptBothSides, both may have deleted the same: too many lines to compare is a mix", () => {
	const base = numbered("x", 60);
	const theirs = base + numbered("y", 60);
	expect(keptBothSides(base, base, theirs, theirs, base)).toBe(true);
	expect(keptBothSides(base, base, theirs, theirs, "")).toBe(false);
});

/** Paragraphs of about 500 characters: most words are their own, some are common. */
const prose = (tag: string, n: number) =>
	Array.from({ length: n }, (_, p) =>
		Array.from({ length: 90 }, (_, w) =>
			w % 4 === 0
				? ["the", "a", "of", "to"][(w / 4) % 4]
				: ((p * 90 + w + 7) * 7919).toString(36) + tag,
		).join(" "),
	);

test("keptBothSides, both may have deleted the same: unlike paragraphs cost no character diff", () => {
	const [own, more] = [prose("x", 10), prose("y", 30)];
	const base = `${own.join("\n")}\n`;
	const theirs = `${base}${more.join("\n")}\n`;
	const start = performance.now();
	expect(keptBothSides(base, base, theirs, theirs, "")).toBe(true);
	// Without the word check: seconds, or a mix because of letters alike by chance.
	expect(performance.now() - start).toBeLessThan(1000);
});

test("keptBothSides, both may have deleted the same: a long paragraph they moved and edited is a mix", () => {
	const own = prose("x", 3);
	const base = `${own.join("\n")}\n`;
	const edited = own[1]
		?.split(" ")
		.map((w, i) => (i % 2 ? w : "new"))
		.join(" ");
	const theirs = `${edited}\n${base}`;
	expect(keptBothSides(base, base, theirs, theirs, "")).toBe(false);
});

const han = Array.from({ length: 150 }, (_, i) => String.fromCharCode(0x4e00 + i * 37)).join("");
const thai = "การบันทึกประจำวันเกี่ยวกับการเดินทางไปภูเขาและทะเลกับเพื่อนสนิท".repeat(3);
const token = Array.from({ length: 150 }, (_, i) =>
	String.fromCharCode(97 + ((i * i * 7 + i) % 26)),
).join("");
for (const [what, line, from, to] of [
	["Chinese", han, han.slice(40, 50), ""],
	[
		"Chinese with a Latin word",
		`- [ ] 1 a b Obsidian ${han.slice(0, 90)}`,
		han.slice(45, 46),
		"X",
	],
	["Chinese after a Latin word", `Obsidian${han}`, han.slice(75, 76), "X"],
	["Thai", thai, thai.slice(70, 72), "X"],
	["one long token", "0123456789abcdef".repeat(9), "f0123", "g0123"],
	["inline base64", `![](data:image/png;base64,${token})`, token.slice(80, 81), "_"],
	[
		"a long link",
		`see https://example.com/${"part-of-a-long-path/".repeat(8)}end now`,
		"end",
		"fin",
	],
] as const)
	test(`keptBothSides, both may have deleted the same: a long line, ${what}, moved and edited, is a mix`, () => {
		const base = `${line}\nb\n`;
		const theirs = `${line.replace(from, to)}\n${base}`;
		expect(keptBothSides(base, base, theirs, theirs, "b\n")).toBe(false);
	});

test("keptBothSides, both may have deleted the same: too much text to compare is a mix", () => {
	// The same words in another order pass the word check, so each pair needs a diff.
	const own = prose("x", 12);
	const base = `${own.join("\n")}\n`;
	const theirs = `${base}${own.map((l) => l.split(" ").reverse().join(" ")).join("\n")}\n`;
	const start = performance.now();
	expect(keptBothSides(base, base, theirs, theirs, "")).toBe(false);
	expect(performance.now() - start).toBeLessThan(1000);
});

describe("an edit the other side already has", () => {
	// The merge reached the server, and the file was not written before the
	// connection dropped: the server's next text holds both edits.
	const base = "# Trip\n\nBook the train.\n\nPack the tent.\n\nWater the plants.\n";
	const mine = base.replace("train.", "train MINE.");
	const both = mine.replace("plants.", "plants THEIRS.");

	test("merges in either order, once", () => {
		expect(mergeSure(base, mine, both)).toBe(both);
		expect(mergeSure(base, both, mine)).toBe(both);
	});

	test("merges when both took out the same line", () => {
		const cut = base.replace("Pack the tent.\n\n", "");
		const cutAndMore = cut.replace("plants.", "plants THEIRS.");
		expect(mergeSure(base, cut, cutAndMore)).toBe(cutAndMore);
	});

	test("still doubts a paragraph that would stand there twice", () => {
		const lines = base.split("\n\n");
		const [a, b, c, d] = lines as [string, string, string, string];
		expect(
			mergeSure(base, [a, c, b, d].join("\n\n"), [a, b, d.trimEnd(), `${c}\n`].join("\n\n")),
		).toBeNull();
	});
});
