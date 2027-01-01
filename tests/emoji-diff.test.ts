/** One emoji changed into another that shares half of its code units. Y.Text turns a
 *  character that is cut in two into U+FFFD, on every device. */
import { expect, test } from "bun:test";
import { diff_match_patch } from "diff-match-patch";
import * as Y from "yjs";
import { diffIntoYText } from "../src/crdt/bridge";
import { mergeDiskOntoDoc, mergeSure } from "../src/crdt/lca-merge";
import { applyCmChangesToYText, textDiffToChangeSpec } from "../src/crdt/live/cm-yjs-bridge";
import { holdsAllOf, mergeTypedEdits } from "../src/crdt/live/live-binding-decisions";
import { textDiff } from "../src/crdt/text-diff";
import { rng } from "./helpers/rng";
import { stateEditor, useCoordinator } from "./helpers/state-editor";

/** Same first half, same second half, and a pair beside a pair. */
const EDITS: [string, string, string][] = [
	["the first half is shared", "a 😀 b", "a 😁 b"],
	["the second half is shared", "a 😀 b", "a 🨀 b"],
	["between two others", "😀😁😂", "😀😃😂"],
	["one removed of two", "x 😀😁 y", "x 😁 y"],
	["one added before", "x 😁 y", "x 😀😁 y"],
	["at the very start", "😀", "😁"],
	["a flag", "🇩🇪 day", "🇩🇰 day"],
	["a skin tone", "👍🏻 ok", "👍🏽 ok"],
];

function docOf(text: string) {
	const doc = new Y.Doc();
	doc.getText("t").insert(0, text);
	return { doc, text: doc.getText("t") };
}
const elsewhere = (doc: Y.Doc) => {
	const other = new Y.Doc();
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	return other.getText("t").toString();
};

for (const [name, before, after] of EDITS) {
	test(`file edit, ${name}`, () => {
		const { doc, text } = docOf(before);
		diffIntoYText(text, after);
		expect([text.toString(), elsewhere(doc)]).toEqual([after, after]);
	});

	test(`open editor, ${name}`, () => {
		const { doc, text } = docOf(before);
		const changes = textDiffToChangeSpec(before, after);
		applyCmChangesToYText(
			text,
			changes.map((c) => ({ fromA: c.from, toA: c.to, insert: c.insert })),
		);
		expect([text.toString(), elsewhere(doc)]).toEqual([after, after]);
	});
}

/** The editor's text before, after, and the change another plugin's diff makes of it. */
const HALF_EDITS = [
	["ab 😀 b", "ab 😁 b", { from: 4, to: 5, insert: "\ude01" }],
	["ab 😀 b", "ab 🨀 b", { from: 3, to: 4, insert: "\ud83e" }],
	["x 😀😁 y", "x 😁 y", { from: 3, to: 5 }],
	["⭐ 😀😁😂 y", "⭐ 😂 y", { from: 3, to: 7 }],
	["x 😁 y", "x 😀😁 y", { from: 3, insert: "\ude00\ud83d" }],
] as const;

function bound(before: string, prefix = "") {
	const { doc, text } = docOf(before);
	useCoordinator(text);
	const editor = stateEditor({ path: "a.md", doc: prefix + before });
	const binding = editor.start();
	return { doc, text, editor, end: () => binding.destroy() };
}

test("an open editor's change from inside an emoji reaches the note whole", async () => {
	const first = "first line\n";
	for (const fm of ["", "---\na: 1\n---\n"])
		for (const [before, after, change] of HALF_EDITS) {
			const e = bound(first + before, fm);
			await new Promise((r) => setTimeout(r, 0));
			const at = fm.length + first.length;
			const to = "to" in change ? change.to + at : undefined;
			e.editor.dispatch({
				// An earlier change in the same edit moves the offsets.
				changes: [
					{ from: fm.length, to: fm.length + 5, insert: "longer" },
					{ ...change, from: change.from + at, to },
				],
				userEvent: "set",
			});
			const want = `longer line\n${after}`;
			expect([e.text.toString(), elsewhere(e.doc), e.editor.shown()]).toEqual([
				want,
				want,
				fm + want,
			]);
			e.end();
		}
});

test("random editor changes, by units: every device has the editor's text", async () => {
	const r = rng(5);
	const parts = ["😀", "😁", "🨀", "a", " "];
	const make = () =>
		Array.from({ length: Math.floor(r() * 8) }, () => parts[Math.floor(r() * 5)]).join("");
	const dmp = new diff_match_patch();
	for (let n = 0; n < 1500; n++) {
		const [before, after] = [`- ${make()}`, `- ${make()}`];
		const e = bound(before);
		await new Promise((done) => setTimeout(done, 0));
		let at = 0;
		const changes: { from: number; to: number; insert: string }[] = [];
		for (const [op, s] of dmp.diff_main(before, after)) {
			if (op === 0) at += s.length;
			else if (op === 1) changes.push({ from: at, to: at, insert: s });
			else {
				changes.push({ from: at, to: at + s.length, insert: "" });
				at += s.length;
			}
		}
		e.editor.dispatch({ changes, userEvent: "set" });
		expect([elsewhere(e.doc), before]).toEqual([after, before]);
		e.end();
	}
}, 60_000);

test("an emoji added between two others is an addition, not a replacement", () => {
	expect(textDiff("party 😂😁", "party 😂😀😁")).toEqual([
		[0, "party 😂"],
		[1, "😀"],
		[0, "😁"],
	]);
	expect(holdsAllOf("party 😂😀😁 tonight\n", "party 😂😁 tonight\n")).toBe(true);
	const r = rng(3);
	const parts = ["😀", "😁", "😂", "🨀", "🨁"];
	const one = () => parts[Math.floor(r() * 5)] as string;
	for (let n = 0; n < 2000; n++) {
		const row = Array.from({ length: 2 + Math.floor(r() * 4) }, one);
		const more = [...row];
		more.splice(Math.floor(r() * (row.length + 1)), 0, one());
		expect([holdsAllOf(`p ${more.join("")} x`, `p ${row.join("")} x`), row, more]).toEqual([
			true,
			row,
			more,
		]);
	}
});

test("two devices each add an emoji at one place: none is doubled or cut", () => {
	const { doc, text } = docOf("😂😁");
	const other = new Y.Doc();
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	diffIntoYText(text, "😂😀😁");
	diffIntoYText(other.getText("t"), "😂😅😁");
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
	expect([...text.toString()].sort()).toEqual([..."😂😀😅😁"].sort());
});

test("random texts of emoji: the edit is exact and cuts none", () => {
	const r = rng(7);
	const parts = ["😀", "😁", "🨀", "a", " ", "\n", "👍🏻", "é", "🇩🇪"];
	const make = () =>
		Array.from(
			{ length: Math.floor(r() * 12) },
			() => parts[Math.floor(r() * parts.length)],
		).join("");
	for (let n = 0; n < 3000; n++) {
		const [before, after] = [make(), make()];
		const diffs = textDiff(before, after);
		const side = (skip: number) =>
			diffs.flatMap(([op, s]) => (op === skip ? [] : [s])).join("");
		expect([side(1), side(-1)]).toEqual([before, after]);
		for (const [, s] of diffs)
			expect(new TextDecoder().decode(new TextEncoder().encode(s))).toBe(s);
		const { doc, text } = docOf(before);
		diffIntoYText(text, after);
		expect(elsewhere(doc)).toBe(after);
	}
});

test("an emoji changed on both sides: the merge has one of the two, never a third or half of one", () => {
	const of = (e: string) => `mood ${e} today`;
	const all = ["😀", "😁", "🨀", "🨁", ""];
	for (const a of all)
		for (const b of all)
			for (const c of all)
				for (const text of [
					mergeDiskOntoDoc(of(a), of(b), of(c)).text,
					mergeTypedEdits(of(a), of(b), of(c)),
					mergeSure(of(a), of(b), of(c)),
				])
					if (text !== null)
						for (const e of text.replace(/^mood | today$/g, "").replace(/ /g, ""))
							expect([a, b, c, [b, c].includes(e)]).toEqual([a, b, c, true]);
});

test("a merge keeps a private-use character the note has itself", () => {
	const own = "\ue000\ue001";
	const merged = mergeDiskOntoDoc(`${own} 😀 a\nb\n`, `${own} 😁 a\nb\n`, `${own} 😀 a\nb 😂\n`);
	expect(merged).toEqual({ text: `${own} 😁 a\nb 😂\n`, clean: true });
});

test("more different emoji than a merge can tell apart: the edit lands, in doubt", () => {
	const many = Array.from({ length: 6500 }, (_, i) => String.fromCodePoint(0x20000 + i)).join("");
	const merged = mergeDiskOntoDoc(`${many}\none\n`, `${many}\none <MINE>\n`, `<X>${many}\none\n`);
	expect(merged).toEqual({ text: `<X>${many}\none <MINE>\n`, clean: false });
});
