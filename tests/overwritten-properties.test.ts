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

test("a line that cannot be read says nothing about its property", () => {
	const r = new OverwrittenProperties();
	r.wrote("a: 1\nb: 1\n", "a: 2\nb: 2\n");
	expect(stale(r, "a: x: y\nb: 1\n")).toEqual(["b"]);
	r.shows("a: x: y\nb: 2\n");
	expect(stale(r, "a: 1\nb: 1\n")).toEqual(["a"]);
	r.clear();
	expect(stale(r, "a: 1\nb: 1\n")).toEqual([]);
});
