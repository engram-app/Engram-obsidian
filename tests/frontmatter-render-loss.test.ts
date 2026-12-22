/**
 * The canonical render must read back as the text it was given: a block that
 * reads back differently replaces the user's own on the next flush, and the
 * damage then syncs. The golden table cannot catch this: it pins the
 * serializer's bytes, not what a YAML reader makes of them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { IndexeddbPersistence } from "y-indexeddb";
import { parse } from "yaml";
import * as Y from "yjs";
import {
	CONTENT_KEY,
	emitFrontmatter,
	frontmatterOf,
	projectNote,
	useCanonicalEmitter,
} from "../src/crdt/frontmatter-codec";
import { seedContentInto } from "../src/crdt/note-seed";
import { loadWasmCore, resetWasmCore, wasmCore } from "../src/wasm-core";
import CASES from "./fixtures/frontmatter_canonical.json";
import { FM_SHAPES, fmDevice } from "./helpers/first-sync-fm";

const FIXTURE = CASES as {
	name: string;
	order: string[];
	values: Record<string, string>;
	raws?: Record<string, string>;
}[];

beforeAll(() => loadWasmCore());
afterAll(() => resetWasmCore());

// Texts an earlier serializer lost and the `yaml` render kept (Engram#3163).
const LOST = [
	"  one\ntwo\n",
	"\n  one\ntwo",
	"  one\n  two\n ",
	".5",
	"5.",
	"-.5e3",
	".NaN",
	"-\tx",
	"?\tx",
	":\tx",
	"a\t# b",
	"a\r\nb",
	"a\rb",
	"+",
	"\ufeffx",
	"--- x",
	"---\tx",
	"... x",
	"...\tx",
	":,x",
	":[x",
];

describe("text the render once lost reads back", () => {
	const block = (key: string, value: unknown) =>
		emitFrontmatter([key, "last"], { [key]: JSON.stringify(value), last: "1" });

	for (const text of LOST) {
		test(`${JSON.stringify(text)} as a value, in a list, nested and as a key`, () => {
			for (const value of [text, [text], { k: text }, { [text]: 1 }]) {
				expect(parse(block("k", value))).toEqual({ k: value, last: 1 });
			}
			expect(parse(block(text, 1))).toEqual({ [text]: 1, last: 1 });
		});
	}
});

// UTF-8 has no unpaired surrogate (half an emoji): it reads back as U+FFFD.
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const wellFormed = (s: string) => s.replace(LONE, "\ufffd");

test.each(["\ud800", "a\udc00b", "🦀\ud83e"])(
	"an unpaired surrogate reads back as U+FFFD: %j",
	(t) => {
		expect(wellFormed(t)).toContain("\ufffd");
		const read = parse(emitFrontmatter(["k", t], { k: JSON.stringify([t]), [t]: "1" }));
		expect(read).toEqual({ k: [wellFormed(t)], [wellFormed(t)]: 1 });
	},
);

test("generated text: whatever the yaml render keeps, the canonical one keeps", () => {
	const canonical = wasmCore()!.frontmatterBlock;
	const parts = [
		..." \t\n\r-?:#,[]{}&*!|>'\"%@`~=+_\\.05aex",
		"\r\n",
		"\u0000",
		"\u0085",
		"\u00a0",
		"\u2028",
		"\ufeff",
		"\ud800",
		"é",
		"🦀",
		"NaN",
		"inf",
		"null",
		"true",
		"---",
		"...",
		"0x1",
		"1e3",
		"2024-01-01",
	];
	let seed = 1;
	const pick = (n: number) => {
		seed = (seed * 48271) % 2147483647;
		return seed % n;
	};
	const keeps = (key: string, value: unknown, emit: typeof canonical | null) => {
		useCanonicalEmitter(emit);
		const want = emit ? wellFormed : (s: string) => s;
		try {
			const read = parse(
				emitFrontmatter([key, "last"], { [key]: JSON.stringify(value), last: "1" }),
			);
			const [name, kept] = [want(key), typeof value === "string" ? want(value) : value];
			const expected = Array.isArray(kept) ? kept.map(want) : kept;
			return JSON.stringify(read[name]) === JSON.stringify(expected) && read.last === 1;
		} catch {
			return false;
		}
	};
	const lost: string[] = [];
	try {
		for (let i = 0; i < 4_000; i++) {
			let text = "";
			for (let n = 1 + pick(6); n > 0; n--) text += parts[pick(parts.length)];
			for (const [key, value] of [
				["k", text],
				["k", [text]],
				[text, 1],
			] as [string, unknown][]) {
				if (!keeps(key, value, canonical) && keeps(key, value, null))
					lost.push(`${key === "k" ? "value" : "key"} ${JSON.stringify(text)}`);
			}
		}
	} finally {
		useCanonicalEmitter(canonical);
	}
	expect(lost).toEqual([]);
}, 60_000);

// The whole path: a remote edit to the body only, flushed over the file, then
// the echo of that write ingested.
test.each([
	"k: |2\n    one\n    two\n",
	"k: |2\n    one\n  two\n",
	'k: ".5"\n',
	'k: "5."\n',
	'k: ".NaN"\n',
	'k: "-\\tx"\n',
	'k: "a\\t# b"\n',
	'"... k": 1\n',
	'"--- k": 1\n',
])("a remote body edit keeps the property: %j", async (line) => {
	const disk = `---\nfirst: 1\n${line}title: T\n---\nbody\n`;
	const doc = new Y.Doc();
	seedContentInto(doc, doc.getText(CONTENT_KEY), disk, false);
	const before = frontmatterOf(doc);
	const d = fmDevice("loss", disk);
	const store = new IndexeddbPersistence((d.reg as any).storeName(d.ID), doc);
	await store.whenSynced;
	await store.destroy();
	d.engine.recordCrdtBaseline(d.PATH, disk);
	const live = await d.reg.getDoc(d.ID);
	const remote = new Y.Doc();
	Y.applyUpdate(remote, Y.encodeStateAsUpdate(live));
	remote.getText(CONTENT_KEY).insert(0, "remote ");
	Y.applyUpdate(live, Y.encodeStateAsUpdate(remote));
	await d.engine.flushFromCrdt(d.PATH, (d.reg as any).project((d.reg as any).entries.get(d.ID)));
	const flushed = d.disk.get(d.PATH) as string;
	await d.reg.applyLocalEdit(d.ID, flushed, undefined, async () => flushed);
	expect(flushed).toBe(disk.replace("body", "remote body"));
	expect(frontmatterOf(await d.reg.getDoc(d.ID))).toEqual(before);
	await d.reg.destroyAll();
});

// Upgrading must not touch a vault: notes whose file an older plugin rendered
// (the `yaml` package) or the user typed stay byte for byte, and their docs
// get no update, when this plugin reads and flushes them.
describe("an untouched note survives the switch to the canonical render", () => {
	const isJson = (v: string) => {
		try {
			JSON.parse(v);
			return true;
		} catch {
			return false;
		}
	};
	const oldRender = (order: string[], values: Record<string, string>) => {
		const canonical = wasmCore()!.frontmatterBlock;
		useCanonicalEmitter(null);
		try {
			return projectNote(order, values, "body\n");
		} finally {
			useCanonicalEmitter(canonical);
		}
	};
	const HALF_EMOJI = /\\ud[89a-f]/i;
	const notes: [string, () => string][] = [
		...FIXTURE.filter(
			(c) =>
				!c.raws && Object.values(c.values).every((v) => isJson(v) && !HALF_EMOJI.test(v)),
		).map((c): [string, () => string] => [c.name, () => oldRender(c.order, c.values)]),
		...LOST.flatMap((text): [string, () => string][] => [
			[`value ${JSON.stringify(text)}`, () => oldRender(["k"], { k: JSON.stringify(text) })],
			[`key ${JSON.stringify(text)}`, () => oldRender([text], { [text]: "1" })],
		]),
		...Object.entries(FM_SHAPES).map(([name, fm]): [string, () => string] => [
			`typed ${name}`,
			() => `${fm}body\n`,
		]),
	];

	/** The note's doc as synced from `disk`, then a read and a flush of the
	 *  unchanged file, twice: the CRDT updates and the file after each. */
	const readAndFlush = async (disk: string) => {
		const doc = new Y.Doc();
		seedContentInto(doc, doc.getText(CONTENT_KEY), disk, false);
		const d = fmDevice("untouched", disk);
		const store = new IndexeddbPersistence((d.reg as any).storeName(d.ID), doc);
		await store.whenSynced;
		await store.destroy();
		d.engine.recordCrdtBaseline(d.PATH, disk);
		const live = await d.reg.getDoc(d.ID);
		let updates = 0;
		live.on("update", () => updates++);
		const passes: { updates: number; disk: string }[] = [];
		for (let i = 0; i < 2; i++) {
			updates = 0;
			const now = d.disk.get(d.PATH) as string;
			await d.reg.applyLocalEdit(d.ID, now, undefined, async () => now);
			await d.engine.flushFromCrdt(
				d.PATH,
				(d.reg as any).project((d.reg as any).entries.get(d.ID)),
			);
			passes.push({ updates, disk: d.disk.get(d.PATH) as string });
		}
		await d.reg.destroyAll();
		return passes;
	};

	test.each(notes)("%s", async (_name, render) => {
		const disk = render();
		const same = { updates: 0, disk };
		expect(await readAndFlush(disk)).toEqual([same, same]);
	});

	// The one exception: the server cannot hold half an emoji either, so the
	// escape becomes U+FFFD when the note is next flushed, once.
	test("half an emoji becomes U+FFFD once, then the note is stable", async () => {
		const [first, second] = await readAndFlush("---\na: \"x\\ud83d y\"\nb: '1'\n---\nbody\n");
		expect(first!.disk).toBe("---\na: x\ufffd y\nb: '1'\n---\nbody\n");
		expect(second!.disk).toBe(first!.disk);
		const third = await readAndFlush(first!.disk);
		expect(third).toEqual([
			{ updates: 0, disk: first!.disk },
			{ updates: 0, disk: first!.disk },
		]);
	});
});
