// The canonical frontmatter block, asserted against the backend's golden table.
//
// tests/fixtures/frontmatter_canonical.json is a byte-for-byte copy of
//   engram-app/Engram native/engram_core/fixtures/frontmatter_canonical.json
//   at the rev wasm/Cargo.toml pins (lint.yml checks it), GENERATED from the
//   Rust serializer this plugin runs as wasm (engram_core::frontmatter_emit).
// The backend ExUnit suite asserts the same file, so a block this plugin
// projects is the server's byte for byte. Add cases upstream, then re-copy.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import {
	CONTENT_KEY,
	emitFrontmatter,
	FRONTMATTER_KEY,
	frontmatterOf,
	ORDER_KEY,
	parseFrontmatterBlock,
	projectNote,
	RAW_FRONTMATTER_KEY,
	rawFrontmatterOf,
	useCanonicalEmitter,
} from "../src/crdt/frontmatter-codec";
import { seedContentInto } from "../src/crdt/note-seed";
import { loadWasmCore, resetWasmCore, wasmCore } from "../src/wasm-core";

interface Case {
	name: string;
	order: string[];
	values: Record<string, string>;
	raws?: Record<string, string>;
	block: string;
}
const CASES: Case[] = JSON.parse(
	readFileSync(join(import.meta.dir, "fixtures/frontmatter_canonical.json"), "utf8"),
);

beforeAll(() => loadWasmCore());
afterAll(() => resetWasmCore());

test.each(CASES.map((c) => [c.name, c] as const))(
	"emitFrontmatter matches the shared table byte for byte: %s",
	(_name, { order, values, raws, block }) => {
		expect(emitFrontmatter(order, values, raws ?? {})).toBe(block);
	},
);

describe("canonical frontmatter", () => {
	test("the table is not empty and covers raws", () => {
		expect(CASES.length).toBeGreaterThan(20);
		expect(CASES.some((c) => c.raws && Object.keys(c.raws).length > 0)).toBe(true);
	});

	test("projectNote fences the canonical block", () => {
		const note = projectNote(["tags", "tags"], { tags: '["a","b"]' }, "body\n");
		expect(note).toBe("---\ntags:\n  - a\n  - b\n---\nbody\n");
	});

	test("multi-byte keys and values cross the wasm boundary intact", () => {
		const block = emitFrontmatter(["名前", "emoji"], { 名前: '"日本語"', emoji: '"🦀 ok"' });
		expect(block).toBe("名前: 日本語\nemoji: 🦀 ok\n");
	});

	test("a block larger than the core's fixed windows round-trips", () => {
		const long = "x".repeat(200_000);
		const block = emitFrontmatter(["k"], { k: JSON.stringify(long) });
		expect(block).toBe(`k: ${long}\n`);
	});

	test("resetting the core falls back to the JS render, loading restores it", async () => {
		resetWasmCore();
		// The fallback still writes every key once.
		expect(emitFrontmatter(["a", "a"], { a: "1" })).toBe("a: 1\n");
		await loadWasmCore();
		const bucketA = CASES.find((c) => c.name.includes("bucket A"));
		expect(bucketA).toBeDefined();
		expect(emitFrontmatter(bucketA!.order, bucketA!.values)).toBe(bucketA!.block);
	});

	test("a failed load leaves no canonical emitter behind", async () => {
		resetWasmCore();
		await loadWasmCore(new Uint8Array([0, 97, 115, 109])).catch(() => undefined);
		// Must not throw: the codec uses its fallback.
		expect(emitFrontmatter(["a"], { a: "true" })).toBe("a: true\n");
		useCanonicalEmitter(null);
		await loadWasmCore();
	});
});

// A quoted key left out of the order is never projected: the property is lost.
test.each([
	['"yes": 1\nb: 2\n', ["yes", "b"]],
	['b: 2\n"a: b": 1\n', ["b", "a: b"]],
	["b: 1\n'2': x\n", ["b", "2"]],
	["{b: 1, a: 2}\n", ["b", "a"]],
])("every key keeps its source position: %j", (block, order) => {
	const parsed = parseFrontmatterBlock(block);
	expect(parsed.kind === "ok" && parsed.order).toEqual(order);
});

// A device without wasm renders with `yaml`, the server with the canonical
// form. Formatting is not in the doc, so reading either render back must not
// write ops once the values have settled, or the two would rewrite each other.
const isJson = (v: string) => {
	try {
		JSON.parse(v);
		return true;
	} catch {
		return false;
	}
};
// The old render throws on a value that is not JSON.
const RENDERABLE = CASES.filter((c) => Object.values(c.values).every(isJson));

test.each(RENDERABLE.map((c) => [c.name, c] as const))(
	"canonical and fallback renders do not rewrite each other: %s",
	(_name, c) => {
		const canonical = wasmCore()!.frontmatterBlock;
		const doc = new Y.Doc();
		doc.getArray<string>(ORDER_KEY).insert(0, c.order);
		for (const [k, v] of Object.entries(c.values)) doc.getMap(FRONTMATTER_KEY).set(k, v);
		for (const [k, v] of Object.entries(c.raws ?? {}))
			doc.getMap(RAW_FRONTMATTER_KEY).set(k, v);
		const text = doc.getText(CONTENT_KEY);
		text.insert(0, "body\n");
		const roundTrip = (emit: typeof canonical | null) => {
			useCanonicalEmitter(emit);
			const { order, values } = frontmatterOf(doc);
			seedContentInto(
				doc,
				text,
				projectNote(order, values, text.toJSON(), rawFrontmatterOf(doc)),
				true,
			);
		};
		try {
			// One pass may normalise a value (1.0e10 reads back as an integer).
			roundTrip(canonical);
			let updates = 0;
			doc.on("update", () => updates++);
			for (let i = 0; i < 3; i++) {
				roundTrip(null);
				roundTrip(canonical);
			}
			expect(updates).toBe(0);
		} finally {
			useCanonicalEmitter(canonical);
		}
	},
);

// `floatText` is a copy of the Rust printer, for a device without wasm. A
// difference would make two devices rewrite each other's properties.
test("floats render the same with and without wasm", () => {
	const near = [2 ** 53 - 1, 2 ** 53, 2 ** 53 + 2, 1e15, 1e16, 1e21, 1e22];
	const small = [0.1, 0.001, 0.0001, 0.00001, 0.000123, 1.5e-7, 5e-324, 2.2250738585072014e-308];
	const other = [0, 1, 10, 100, 1000, 10000, 1.1, 123456.789, 1e5, 1.7976931348623157e308];
	const floats = [...near, ...small, ...other].flatMap((n) => [n, -n]);
	const values = Object.fromEntries(floats.map((n, i) => [`k${i}`, n.toExponential()]));
	const order = Object.keys(values);
	const rust = emitFrontmatter(order, values);
	expect(rust).toBe(wasmCore()!.frontmatterBlock(order, values, {}));
	useCanonicalEmitter(null);
	try {
		expect(emitFrontmatter(order, values)).toBe(rust);
	} finally {
		useCanonicalEmitter(wasmCore()!.frontmatterBlock);
	}
});
