// tests/crdt-note-seed-frontmatter.test.ts
//
// seedContentInto is the ONLY writer of the frontmatter shared types, and it is
// the whole reason CrdtFrontmatterHook could be deleted: the hook never wrote
// them, so properties sync has always run through here, off the disk-save path
// (vault modify -> routeModify -> seedContentInto). That path is not gated on
// the note being open: `isBound` only guards the remote->disk direction, so it
// covers open notes too.
//
// These pin that contract. If a future change moves frontmatter ingest back
// behind a view hook, the "no hook needed" premise breaks and these fail.
import { describe, expect, it, test } from "bun:test";
import * as Y from "yjs";
import {
	CONTENT_KEY,
	frontmatterOf,
	parseFrontmatterBlock,
	projectNote,
	projectNoteDoc,
	rawFrontmatterOf,
	splitFrontmatter,
} from "../src/crdt/frontmatter-codec";
import {
	applyFrontmatterInto,
	liftBodyFence,
	seedContentInto,
	seedFrontmatterInto,
} from "../src/crdt/note-seed";

function seed(content: string, doc = new Y.Doc(), lca = false): Y.Doc {
	seedContentInto(doc, doc.getText(CONTENT_KEY), content, lca);
	return doc;
}

describe("seedContentInto frontmatter ingest", () => {
	it("writes frontmatter into the shared types and keeps the body body-only", () => {
		const doc = seed("---\ntags: [a]\ntitle: T\n---\nbody here");
		expect(frontmatterOf(doc).values).toMatchObject({ tags: '["a"]', title: '"T"' });
		expect(frontmatterOf(doc).order).toEqual(["tags", "title"]);
		// The FM block must NOT leak into the body Y.Text (the corruption the
		// deleted hook used to cause by diffing the full file text in).
		expect(doc.getText(CONTENT_KEY).toJSON()).toBe("body here");
	});

	it("applies a properties-only edit without touching the body", () => {
		const doc = seed("---\ntags: [a]\n---\nbody here");
		const before = doc.getText(CONTENT_KEY).toJSON();
		// Second ingest = what the disk-save path does after a properties edit.
		seed("---\ntags: [b]\n---\nbody here", doc, true);
		expect(frontmatterOf(doc).values).toMatchObject({ tags: '["b"]' });
		expect(doc.getText(CONTENT_KEY).toJSON()).toBe(before);
	});

	it("removes a key deleted from the frontmatter", () => {
		const doc = seed("---\ntags: [a]\ndraft: true\n---\nbody");
		seed("---\ntags: [a]\n---\nbody", doc, true);
		expect(frontmatterOf(doc).values).toEqual({ tags: '["a"]' });
	});

	it("adds frontmatter to a note that had none, leaving the body intact", () => {
		const doc = seed("body only");
		expect(frontmatterOf(doc).values).toEqual({});
		seed("---\ntags: [a]\n---\nbody only", doc, true);
		expect(frontmatterOf(doc).values).toMatchObject({ tags: '["a"]' });
		expect(doc.getText(CONTENT_KEY).toJSON()).toBe("body only");
	});

	it("carries a body edit made in the same save as a properties edit", () => {
		const doc = seed("---\ntags: [a]\n---\nold body");
		seed("---\ntags: [b]\n---\nnew body", doc, true);
		expect(frontmatterOf(doc).values).toMatchObject({ tags: '["b"]' });
		expect(doc.getText(CONTENT_KEY).toJSON()).toBe("new body");
	});
});

// #483 defect 2. `seedContentInto` collapsed two opposite facts into one null:
// "this note has no frontmatter" (delete every key: correct) and "this note has
// frontmatter I could not parse" (delete every key: destroys the user's
// properties). Half-typed YAML is invalid constantly, so the destructive branch
// was reachable by ordinary typing, and the projection then wrote a body-only
// note over the file on every device.
//
// The server has never behaved this way: `Frontmatter.parse_for_ingest` keeps
// the good keys and preserves the unparseable one verbatim in the raws map.
describe("unparseable frontmatter is inert, not destructive", () => {
	const BAD = "---\nkeep: me\nbad: [unclosed\n---\nbody";

	it("does not delete keys the doc already holds", () => {
		const doc = seed("---\nkeep: me\nalso: here\n---\nbody");
		seed(BAD, doc, true);
		expect(frontmatterOf(doc).values).toMatchObject({
			keep: '"me"',
			also: '"here"',
		});
	});

	it("leaves the key order intact", () => {
		const doc = seed("---\nkeep: me\nalso: here\n---\nbody");
		seed(BAD, doc, true);
		expect(frontmatterOf(doc).order).toEqual(["keep", "also"]);
	});

	it("does not push the raw fence into the body Y.Text", () => {
		// `body = parsed !== null ? splitBody : content` used the WHOLE file on a
		// failed parse, so the `---` block landed in the body — the fence-in-body
		// shape the server's normalize_doc exists to heal.
		const doc = seed("---\nkeep: me\n---\nbody");
		seed(BAD, doc, true);
		expect(doc.getText(CONTENT_KEY).toJSON()).toBe("body");
	});

	it("still carries a body edit made in the same save", () => {
		// Inert about frontmatter must not mean inert about everything: the user
		// may have typed in the body during the same broken-YAML window.
		const doc = seed("---\nkeep: me\n---\nold body");
		seed("---\nkeep: me\nbad: [unclosed\n---\nnew body", doc, true);
		expect(doc.getText(CONTENT_KEY).toJSON()).toBe("new body");
	});

	it("resumes normally once the YAML parses again", () => {
		const doc = seed("---\nkeep: me\n---\nbody");
		seed(BAD, doc, true);
		seed("---\nkeep: me\nbad: [closed]\n---\nbody", doc, true);
		expect(frontmatterOf(doc).values).toMatchObject({
			keep: '"me"',
			bad: '["closed"]',
		});
	});

	it("a note that genuinely has NO frontmatter still clears its keys", () => {
		// The other half of the null. Deleting the block must still delete the
		// keys, or removing frontmatter would be impossible.
		const doc = seed("---\ngone: soon\n---\nbody");
		seed("body", doc, true);
		expect(frontmatterOf(doc).values).toEqual({});
	});
});

// #483 defect 1, outbound half. `sync.ts:3594` skips the disk-driven CRDT route
// entirely while a note is live-bound:
//
//   if (crdtManaged && this.isLiveBound(file.path)) { ...baseline only...; return }
//
// Right for the BODY — the live binding forwards every keystroke into the
// Y.Text, and re-diffing the whole file every autosave would churn the doc.
// Wrong for the FRONTMATTER, which the binding drops (`classifyEditSpan` ->
// "frontmatter"). Between the two, frontmatter typed into an OPEN note has no
// route to the doc at all, which e2e confirmed: obsidian -> web fails with the
// note open and passes with it closed.
//
// `seedFrontmatterInto` is the narrow half the bound path can safely run: the
// same codec, the same unparseable guard, and it never touches the body.
describe("seedFrontmatterInto (the live-bound ingest half)", () => {
	function fm(content: string, doc = new Y.Doc()): Y.Doc {
		seedFrontmatterInto(doc, content);
		return doc;
	}

	it("ingests frontmatter without creating or touching the body", () => {
		const doc = fm("---\ntags: [a]\n---\nbody here");
		expect(frontmatterOf(doc).values).toMatchObject({ tags: '["a"]' });
		// THE point of the narrow variant: the body is the binding's, not ours.
		expect(doc.getText(CONTENT_KEY).toJSON()).toBe("");
	});

	it("leaves a body the binding already owns completely alone", () => {
		const doc = seed("---\ntags: [a]\n---\ntyped in the editor");
		seedFrontmatterInto(doc, "---\ntags: [b]\n---\nstale disk copy");
		expect(frontmatterOf(doc).values).toMatchObject({ tags: '["b"]' });
		expect(doc.getText(CONTENT_KEY).toJSON()).toBe("typed in the editor");
	});

	it("removes a key deleted while the note was open", () => {
		const doc = seed("---\na: 1\nb: 2\n---\nbody");
		seedFrontmatterInto(doc, "---\na: 1\n---\nbody");
		expect(frontmatterOf(doc).values).toEqual({ a: "1" });
	});

	it("inherits the unparseable guard rather than deleting everything", () => {
		const doc = seed("---\nkeep: me\n---\nbody");
		seedFrontmatterInto(doc, "---\nkeep: me\nbad: [unclosed\n---\nbody");
		expect(frontmatterOf(doc).values).toMatchObject({ keep: '"me"' });
	});

	it("clears the keys when the block is genuinely gone", () => {
		const doc = seed("---\ngone: soon\n---\nbody");
		seedFrontmatterInto(doc, "body");
		expect(frontmatterOf(doc).values).toEqual({});
	});

	it("re-ingesting identical frontmatter mints no ops", () => {
		// This runs on every autosave of an open note, so an identical re-ingest
		// has to be free — otherwise it is the #846 second-lineage trap on a
		// 2-second timer.
		const doc = seed("---\ntags: [a]\n---\nbody");
		const before = Y.encodeStateAsUpdate(doc).length;
		seedFrontmatterInto(doc, "---\ntags: [a]\n---\nbody");
		expect(Y.encodeStateAsUpdate(doc).length).toBe(before);
	});
});

// Adversarial-review findings. The first fix for #483 defect 2 made EVERY
// unreadable parse inert, which fixed the wipe and broke removal: a block that
// holds no mapping is the user clearing their properties, not a block we cannot
// read. `parseFrontmatterBlock` separates the two.
describe("emptying a properties block clears the keys (#483 review)", () => {
	const seeded = () => {
		const doc = new Y.Doc();
		applyFrontmatterInto(doc, ["secret"], { secret: JSON.stringify("leaked") });
		return doc;
	};
	const project = (doc: Y.Doc) => {
		const { order, values } = frontmatterOf(doc);
		return projectNote(order, values, doc.getText(CONTENT_KEY).toJSON(), rawFrontmatterOf(doc));
	};

	// How you empty a properties block by hand in Source mode. Every one of
	// these parses to "no mapping", and every one used to resurrect the keys on
	// the next flush -- permanently, since the live-bound path re-runs it on
	// every autosave.
	test.each([
		["blank line", "---\n\n---\nbody\n"],
		["whitespace only", "---\n   \n---\nbody\n"],
		["comments only", "---\n# nothing here\n---\nbody\n"],
		["no lines at all", "---\n---\nbody\n"],
	])("%s clears the keys", (_label, disk) => {
		const doc = seeded();
		seedContentInto(doc, doc.getText(CONTENT_KEY), disk, true);
		expect(project(doc)).toBe("body\n");
	});

	// A block we genuinely cannot READ is the opposite case: the user is
	// mid-keystroke and the keys must survive until it parses again.
	test.each([
		["syntax error", "---\nbad: [unclosed\n---\nbody\n"],
		["a list, not a mapping", "---\n- a\n---\nbody\n"],
	])("%s leaves the keys alone", (_label, disk) => {
		const doc = seeded();
		seedContentInto(doc, doc.getText(CONTENT_KEY), disk, true);
		expect(project(doc)).toContain("secret: leaked");
	});

	// And on a doc with NO frontmatter to fall back on, an unreadable block has
	// to survive somewhere or the first flush deletes it from the file. It rides
	// in the body -- the fence-in-body shape the server's normalize_doc heals.
	// Ugly and lossless beats tidy and destructive.
	test("an unreadable block on a fresh doc round-trips instead of vanishing", () => {
		const doc = new Y.Doc();
		const disk = "---\ntags: [a, b\nstatus: draft\n---\nthe body\n";
		seedContentInto(doc, doc.getText(CONTENT_KEY), disk, true);
		expect(project(doc)).toBe(disk);
	});

	// seedFrontmatterInto runs on every autosave of an OPEN note, so the same
	// split has to hold there or properties can never be deleted from one.
	test("the live-bound path clears on empty and holds on unreadable", () => {
		const cleared = seeded();
		seedFrontmatterInto(cleared, "---\n\n---\nbody\n");
		expect(project(cleared)).toBe("");

		const held = seeded();
		seedFrontmatterInto(held, "---\nbad: [unclosed\n---\nbody\n");
		expect(project(held)).toContain("secret: leaked");
	});
});

// The key order used to be read off the text with `^key:`, so any key whose
// source spelling differs from its parsed name was left out of
// `frontmatter_order`. A key missing from the order is never projected: the
// server and every other device lose the property.
describe("every parsed key reaches the order, however it is spelled", () => {
	const spellings: [name: string, line: string, key: string][] = [
		["double-quoted yes", '"yes": 1', "yes"],
		["single-quoted no", "'no': 1", "no"],
		["quoted on", "'on': 1", "on"],
		["quoted off", '"off": 1', "off"],
		["quoted true", '"true": 1', "true"],
		["plain true, which this codec renders quoted", "true: 1", "true"],
		["plain integer, which this codec renders quoted", "2024: 1", "2024"],
		["escaped double quote in the key", '"a\\"b": 1', 'a"b'],
		["quoted integer", '"2024": 1', "2024"],
		["quoted decimal", "'1.5': 1", "1.5"],
		["quoted date", '"2026-12-21": 1', "2026-12-21"],
		["quoted key with a colon", "'a: b': 1", "a: b"],
		["plain key with a colon", "a:b: 1", "a:b"],
		["quoted key with a space", '"due date": 1', "due date"],
		["escaped quote in the key", "'it''s': 1", "it's"],
		["quoted hash", "'#x': 1", "#x"],
		["space before the colon", "k : 1", "k"],
		["plain decimal keeps its spelling", "1.0: 1", "1.0"],
	];

	for (const [name, line, key] of spellings) {
		test(`${name} keeps its value and its place`, () => {
			const block = `---\nfirst: 1\n${line}\nlast: 2\n---\nbody`;
			const doc = seed(block);
			expect(frontmatterOf(doc).order).toEqual(["first", key, "last"]);
			// Another device writes the projection; ingesting that file must
			// not lose the key either (this codec quotes some keys itself).
			const { order, values } = frontmatterOf(doc);
			const other = seed(projectNote(order, values, "body"));
			expect(frontmatterOf(other)).toEqual({ order, values });
		});
	}

	test("a body edit on server-rendered text does not drop the key from a synced doc", () => {
		// The server holds `yes` and renders it quoted onto this device's disk.
		const server = new Y.Doc();
		seed("---\nyes: 1\ntitle: T\n---\nbody", server);
		const device = new Y.Doc();
		Y.applyUpdate(device, Y.encodeStateAsUpdate(server));
		seed("---\n'yes': 1\ntitle: T\n---\nbody edited", device, true);
		Y.applyUpdate(server, Y.encodeStateAsUpdate(device));
		expect(frontmatterOf(server).order).toEqual(["yes", "title"]);
	});

	// The shape the old order code left behind: the value in the map, no order entry.
	const damaged = () => {
		const doc = seed("---\ntitle: T\n---\nbody");
		doc.getMap<string>("frontmatter").set("yes", "1");
		return doc;
	};

	test("a doc that lost the order entry heals when the file still has the key", () => {
		const doc = damaged();
		seedFrontmatterInto(doc, '---\ntitle: T\n"yes": 1\n---\nbody');
		const { order, values } = frontmatterOf(doc);
		// The canonical render quotes `yes`, the fallback does not: read it back.
		const { fmBlock, body } = splitFrontmatter(projectNote(order, values, "body"));
		expect(body).toBe("body");
		expect(parseFrontmatterBlock(fmBlock ?? "")).toMatchObject({ order, values });
		expect(order).toEqual(["title", "yes"]);
	});

	test("a file without the key does not delete the hidden value", () => {
		const doc = damaged();
		seed("---\ntitle: T2\n---\nbody edited", doc, true);
		seedFrontmatterInto(doc, "---\ntitle: T3\n---\nbody edited");
		seedFrontmatterInto(doc, "body edited");
		expect(frontmatterOf(doc)).toEqual({ order: [], values: { yes: "1" } });
	});

	test("an ordinary delete, rename or cleared block still removes the value", () => {
		for (const [text, left] of [
			["---\ntitle: T\n---\nbody", ["title"]],
			["---\ntitle: T\nagree: 1\n---\nbody", ["agree", "title"]],
			["---\n---\nbody", []],
			["body", []],
		] as const) {
			const doc = seed("---\ntitle: T\n'yes': 1\n---\nbody");
			seed(text, doc, true);
			expect(Object.keys(frontmatterOf(doc).values).sort()).toEqual([...left]);
		}
	});

	// Why a hidden value is kept but not shown again: it can be the user's own delete.
	test("a delete racing another device's edit leaves a hidden value too", () => {
		const a = seed("---\ntitle: T\ndue: 1\n---\nbody");
		const b = new Y.Doc();
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
		seed("---\ntitle: T\n---\nbody", a, true);
		seed("---\ntitle: T\ndue: 2\n---\nbody", b, true);
		Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
		expect(frontmatterOf(a)).toEqual({ order: ["title"], values: { title: '"T"', due: "2" } });
	});

	test("the open-note ingest keeps a quoted key", () => {
		const doc = seed("---\nyes: 1\n---\nbody");
		seedFrontmatterInto(doc, '---\n"yes": 1\n---\nbody');
		expect(frontmatterOf(doc).order).toEqual(["yes"]);
	});

	test("lifting a fence out of the body keeps a quoted key", () => {
		const doc = new Y.Doc();
		doc.getText(CONTENT_KEY).insert(0, '---\n"yes": 1\ntitle: T\n---\nbody');
		expect(liftBodyFence(doc, "test")).toBe(true);
		expect(frontmatterOf(doc)).toEqual({
			order: ["yes", "title"],
			values: { yes: "1", title: '"T"' },
		});
	});
});

/** A property whose line the server could not read is in the raws only. */
describe("a removed property takes its unreadable line with it", () => {
	const withRaw = () => {
		const doc = seed("---\na: 1\nz: 2\n---\nbody\n");
		doc.getMap<string>("frontmatter_raw").set("title", "title: Foo: Bar\n");
		doc.getArray<string>("frontmatter_order").push(["title"]);
		return doc;
	};
	/** Another device then adds the property anew. */
	const addedAgain = (doc: Y.Doc) => {
		doc.getMap<string>("frontmatter").set("title", '"new"');
		doc.getArray<string>("frontmatter_order").push(["title"]);
		return projectNoteDoc(doc);
	};

	test.each([
		["the note is closed", (d: Y.Doc) => void seed("---\na: 1\nz: 2\n---\nbody\n", d, true)],
		[
			"the note is open",
			(d: Y.Doc) => void seedFrontmatterInto(d, "---\na: 1\nz: 2\n---\nbody\n"),
		],
		["all are removed", (d: Y.Doc) => void seed("body\n", d, true)],
		[
			"another line is no YAML",
			(d: Y.Doc) =>
				void seedFrontmatterInto(d, "---\na: 1\nz: 2\nw: Foo: Bar\n---\nbody\n", {
					block: "a: 1\nz: 2\ntitle: Foo\n",
					partial: false,
				}),
		],
	])("%s", (_what, remove) => {
		const doc = withRaw();
		remove(doc);
		expect(rawFrontmatterOf(doc)).toEqual({});
		const text = addedAgain(doc);
		expect(text).toContain("title: new\n");
		expect(text).not.toContain("Foo: Bar");
	});

	it("one that no text ever showed is kept", () => {
		const doc = seed("---\na: 1\n---\nbody\n");
		doc.getMap<string>("frontmatter_raw").set("title", "title: Foo: Bar\n");
		seed("---\na: 2\n---\nbody\n", doc, true);
		expect(rawFrontmatterOf(doc)).toEqual({ title: "title: Foo: Bar\n" });
	});

	it("one that the save shows as it was before another device's change is kept", () => {
		const doc = withRaw();
		seedFrontmatterInto(doc, "---\na: 5\nz: 2\n---\nbody\n", null, new Set(["title"]));
		expect(projectNoteDoc(doc)).toContain("title: Foo: Bar\n");
	});
});
