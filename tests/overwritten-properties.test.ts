/**
 * Which properties of a save are old ones that a write to the file replaced, and
 * not what the user typed (#888, #924).
 */
import { expect, test } from "bun:test";
import { OverwrittenProperties } from "../src/crdt/overwritten-properties";

const stale = (r: OverwrittenProperties, block: string) => [...r.staleIn(block)].sort();

test("a value from before any unseen write is old, a new one is an edit", () => {
	const r = new OverwrittenProperties();
	r.wrote("a: 1\nb: 1\n", "a: 2\nb: 1\n");
	r.wrote("a: 2\nb: 1\n", "a: 3\nb: 2\n");
	expect(stale(r, "a: 1\nb: 1\n")).toEqual(["a", "b"]);
	expect(stale(r, "a: 2\nb: 9\n")).toEqual(["a"]);
	expect(stale(r, "a: 3\nb: 2\n")).toEqual([]);
});

test("a property the write added is missing, one it deleted is still there", () => {
	const r = new OverwrittenProperties();
	r.wrote("gone: 1\n", "added: 1\n");
	expect(stale(r, "gone: 1\n")).toEqual(["added", "gone"]);
	expect(stale(r, "added: 1\n")).toEqual([]);
});

test("once shown, the old value can be set again", () => {
	const r = new OverwrittenProperties();
	r.wrote("a: 1\nb: 1\n", "a: 2\nb: 2\n");
	r.shows("a: 2\nb: 1\n");
	expect(stale(r, "a: 1\nb: 1\n")).toEqual(["b"]);
	r.shows("a: 2\nb: 2\n");
	expect(stale(r, "a: 1\nb: 1\n")).toEqual([]);
});

const NOTE = new Map([["a", { raw: false, text: "1" }]]);

test("half of a typed value can be the other device's: that one was not seen", () => {
	const r = new OverwrittenProperties();
	r.typedOver(() => "a: 0\n", "a: 0\n"); // typing, in the body too
	r.wrote("a: 0\n", "a: 1\n");
	r.typedOver(() => "a: \n", "a: 1\n");
	r.typedOver(() => "a: 1\n", "a: 1\n"); // 1 of 10
	expect(r.names()).toEqual(["a"]);
	r.took(null, "a: 1\n", NOTE);
	expect(r.names()).toEqual([]);
});

test("a value typed before the other device's equal one came was no half of another", () => {
	const r = new OverwrittenProperties();
	r.typedOver(() => "a: 0\n", "a: 0\n");
	r.wrote("a: 0\n", "a: 1\n"); // the editor has 1: Obsidian changes nothing
	r.typedOver(() => "a: 1\n", "a: 1\n");
	expect(r.names()).toEqual([]);
});

test("at the first key, a value that the editor and the file share was seen", () => {
	const r = new OverwrittenProperties();
	r.wrote("a: 0\n", "a: 1\n");
	r.typedOver(() => "a: 1\n", "a: 1\n");
	expect(r.names()).toEqual([]);
});

/** The file's change of `a` from 0 to 1 gets into an editor. */
for (const [what, before, after, lost, seen] of [
	["nothing typed there", "a: 0\n", "a: 1\n", false, true],
	["a typed value replaced", "a: 9\n", "a: 1\n", true, true],
	["the same value typed", "a: 1\n", "a: 1\n", false, true],
	["a typed value kept", "a: 9\n", "a: 9\n", false, false],
	["the two made one", "a: 9\n", "a: 91\n", true, false],
	["the note's value typed, and made another", "a: 1\n", "a: 11\n", false, false],
	["a typed line that is no YAML replaced", "a: x: y\n", "a: 1\n", true, true],
	["a typed value gone", "a: 9\n", "", true, false],
	["not in the editor yet", "a: 0\n", "a: 0\n", false, false],
] as const)
	test(`the editor takes a change of the file, ${what}`, () => {
		const r = new OverwrittenProperties();
		r.wrote("a: 0\n", "a: 1\n");
		expect(r.took(before, after, NOTE)).toBe(lost);
		expect(r.names()).toEqual(seen ? [] : ["a"]);
	});

test("a line that cannot be read says nothing about its property", () => {
	const r = new OverwrittenProperties();
	r.wrote("a: 1\nb: 1\n", "a: 2\nb: 2\n");
	expect(stale(r, "a: x: y\nb: 1\n")).toEqual(["b"]);
	r.shows("a: x: y\nb: 2\n");
	expect(stale(r, "a: 1\nb: 1\n")).toEqual(["a"]);
	r.clear();
	expect(stale(r, "a: 1\nb: 1\n")).toEqual([]);
});
