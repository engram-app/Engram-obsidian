/** One emoji changed into another that shares half of its code units. Y.Text turns a
 *  character that is cut in two into U+FFFD, on every device. */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { diffIntoYText } from "../src/crdt/bridge";
import { mergeDiskOntoDoc, mergeSure } from "../src/crdt/lca-merge";
import { applyCmChangesToYText, textDiffToChangeSpec } from "../src/crdt/live/cm-yjs-bridge";
import { textDiff } from "../src/crdt/text-diff";
import { rng } from "./helpers/rng";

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

test("an editor change that replaces half an emoji is widened to the whole one", () => {
	for (const [before, change, after] of [
		["ab 😀 b", { fromA: 4, toA: 5, insert: "\ude01" }, "ab 😁 b"],
		["ab 😀 b", { fromA: 3, toA: 4, insert: "\ud83e" }, "ab 🨀 b"],
	] as const) {
		const { doc, text } = docOf(before);
		// An earlier change in the same edit moves the offsets.
		applyCmChangesToYText(text, [{ fromA: 0, toA: 1, insert: "long" }, change]);
		const want = `long${after.slice(1)}`;
		expect([text.toString(), elsewhere(doc)]).toEqual([want, want]);
	}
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

test("a merge with an emoji changed on both sides never makes half of one", () => {
	const r = rng(11);
	const pick = () => ["😀", "😁", "🨀", "🨁", "x"][Math.floor(r() * 5)];
	const whole = (s: string) => new TextDecoder().decode(new TextEncoder().encode(s)) === s;
	for (let n = 0; n < 3000; n++) {
		const [a, b, c] = [0, 1, 2].map(() => `line one ${pick()}${pick()} end\nnext ${pick()}\n`);
		const sure = mergeSure(a, b, c);
		if (sure !== null) expect([whole(sure), sure]).toEqual([true, sure]);
		const loose = mergeDiskOntoDoc(a, b, c);
		if (loose.clean) expect([whole(loose.text), a, b, c]).toEqual([true, a, b, c]);
	}
});
