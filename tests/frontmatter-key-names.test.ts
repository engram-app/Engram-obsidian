/**
 * A number key has two names: its source text (`1.50`, what the server and the
 * web use) and the YAML parser's (`1.5`, what plugins up to 1.45.0 wrote). New
 * notes take the source text; a synced note keeps the name its doc has, and its
 * file is never rewritten or reverted over the difference.
 */
import { describe, expect, test } from "bun:test";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
	CONTENT_KEY,
	FRONTMATTER_KEY,
	frontmatterOf,
	keepDiskFrontmatter,
	ORDER_KEY,
	projectNote,
	sameNoteMeaning,
} from "../src/crdt/frontmatter-codec";
import { liftBodyFence, seedContentInto, seedFrontmatterInto } from "../src/crdt/note-seed";
import { fmDevice } from "./helpers/first-sync-fm";

function docOf(order: string[], values: Record<string, string>): Y.Doc {
	const doc = new Y.Doc();
	doc.getArray<string>(ORDER_KEY).insert(0, order);
	for (const [k, v] of Object.entries(values)) doc.getMap(FRONTMATTER_KEY).set(k, v);
	doc.getText(CONTENT_KEY).insert(0, "body\n");
	return doc;
}
const file = (line: string) => `---\nfirst: 1\n${line}\ntitle: T\n---\nbody\n`;
const project = (doc: Y.Doc) => {
	const { order, values } = frontmatterOf(doc);
	return projectNote(order, values, doc.getText(CONTENT_KEY).toJSON());
};

describe("which name a doc gets", () => {
	for (const [written, renamed] of [
		["1.50", "1.5"],
		["0x10", "16"],
		["007", "7"],
		["1e3", "1000"],
		["True", "true"],
		["12345678901234567890", "12345678901234567000"],
	] as const) {
		test(`${written}: new notes keep it, synced notes keep theirs`, () => {
			const fresh = new Y.Doc();
			seedContentInto(fresh, fresh.getText(CONTENT_KEY), file(`${written}: a`), false);
			expect(frontmatterOf(fresh).order).toEqual(["first", written, "title"]);

			for (const name of [written, renamed]) {
				const doc = docOf(["first", name, "title"], {
					first: "1",
					[name]: '"a"',
					title: '"T"',
				});
				let updates = 0;
				doc.on("update", () => updates++);
				seedFrontmatterInto(doc, file(`${written}: a`));
				seedContentInto(doc, doc.getText(CONTENT_KEY), file(`${written}: a`), true);
				expect(updates).toBe(0);
				seedFrontmatterInto(doc, file(`${written}: b`));
				expect(frontmatterOf(doc)).toEqual({
					order: ["first", name, "title"],
					values: { first: "1", [name]: '"b"', title: '"T"' },
				});
			}
		});
	}

	test("a fence lifted out of the body does not add a second name", () => {
		const doc = docOf(["1.5"], { "1.5": '"a"' });
		doc.getText(CONTENT_KEY).insert(0, "---\n1.50: b\n---\n");
		liftBodyFence(doc, "test");
		expect(frontmatterOf(doc)).toEqual({ order: ["1.5"], values: { "1.5": '"a"' } });
	});

	test("a plain key beside a quoted key of its parsed name takes no spelling", () => {
		// YAML gives both the name `1.5` and keeps the last value, the quoted key's.
		const doc = new Y.Doc();
		seedContentInto(doc, doc.getText(CONTENT_KEY), '---\n1.50: a\n"1.5": b\n---\nbody', false);
		expect(frontmatterOf(doc)).toEqual({ order: ["1.5"], values: { "1.5": '"b"' } });
	});

	test("a plain and a quoted key of the same text stay two properties", () => {
		const doc = new Y.Doc();
		const text = '---\n1.50: a\n"1.50": b\n---\nbody';
		seedContentInto(doc, doc.getText(CONTENT_KEY), text, false);
		expect(Object.values(frontmatterOf(doc).values).sort()).toEqual(['"a"', '"b"']);
	});
});

test("the file's own spelling matches either name, and only that key", () => {
	const disk = file("1.50: a");
	for (const name of ["1.50", "1.5"]) {
		const text = project(
			docOf(["first", name, "title"], { first: "1", [name]: '"a"', title: '"T"' }),
		);
		expect(sameNoteMeaning(text, disk)).toBe(true);
		expect(keepDiskFrontmatter(text, disk)).toBe(disk);
	}
	expect(sameNoteMeaning(file('"1.5": a'), file('"1.50": a'))).toBe(false);
	expect(sameNoteMeaning(file("1.50: b"), disk)).toBe(false);
	expect(sameNoteMeaning(file("1.51: a"), disk)).toBe(false);
});

/** A closed note synced earlier: `doc` persisted, `disk` at its baseline. */
async function synced(doc: Y.Doc, disk: string) {
	const d = fmDevice("key-names", disk);
	const store = new IndexeddbPersistence((d.reg as any).storeName(d.ID), doc);
	await store.whenSynced;
	await store.destroy();
	d.engine.recordCrdtBaseline(d.PATH, disk);
	const ingest = async (text: string) => {
		d.disk.set(d.PATH, text);
		await d.reg.applyLocalEdit(d.ID, text, undefined, async () => d.disk.get(d.PATH) as string);
	};
	return { ...d, ingest, state: async () => frontmatterOf(await d.reg.getDoc(d.ID)) };
}

// What 1.45.0 leaves for each line (run on its code): the value under the
// parser's name, and no order entry. `shown` is a doc whose order has it.
const LINES = [
	["1.50: a", "1.5", '"a"'],
	["{{title}}: x", "{ ? { title } }", '"x"'],
] as const;

for (const [line, name, value] of LINES) {
	const values = { first: "1", [name]: value, title: '"T"' };
	for (const [shape, order] of [
		["as 1.45.0 left it", ["first", "title"]],
		["with the key in its order", ["first", name, "title"]],
	] as const) {
		describe(`a synced note with "${line}", ${shape}`, () => {
			const disk = file(line);

			test("editing another property keeps the edit and the key", async () => {
				const d = await synced(docOf([...order], values), disk);
				await d.ingest(disk);
				const edited = disk.replace("title: T", "title: Changed");
				await d.ingest(edited);
				expect(d.disk.get(d.PATH)).toBe(edited);
				expect((await d.state()).values).toEqual({ ...values, title: '"Changed"' });
				await d.reg.destroyAll();
			});

			test("the first ingest after the upgrade may already be that edit", async () => {
				const d = await synced(docOf([...order], values), disk);
				const edited = disk.replace("title: T", "title: Changed");
				await d.ingest(edited);
				expect(d.disk.get(d.PATH)).toBe(edited);
				expect((await d.state()).values).toEqual({ ...values, title: '"Changed"' });
				await d.reg.destroyAll();
			});

			test("a body edit leaves the block as written", async () => {
				const d = await synced(docOf([...order], values), disk);
				const edited = disk.replace("body", "body typed");
				await d.ingest(edited);
				expect(d.disk.get(d.PATH)).toBe(edited);
				expect((await d.state()).values).toEqual(values);
				await d.reg.destroyAll();
			});
		});
	}
}

test("a note the server named 1.50 is not renamed by an edit here", async () => {
	const disk = file("1.50: a");
	const d = await synced(
		docOf(["first", "1.50", "title"], { first: "1", "1.50": '"a"', title: '"T"' }),
		disk,
	);
	const edited = disk.replace("title: T", "title: Changed");
	await d.ingest(edited);
	expect(d.disk.get(d.PATH)).toBe(edited);
	expect(await d.state()).toEqual({
		order: ["first", "1.50", "title"],
		values: { first: "1", "1.50": '"a"', title: '"Changed"' },
	});
	await d.reg.destroyAll();
});
