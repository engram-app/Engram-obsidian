/**
 * A change from another device rewrites only the property it changed: the file
 * keeps the lines of every other one as the user wrote them (#921). The doc's
 * writer quotes `y` and `n`, sorts and folds, so its lines are not the user's.
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import {
	keepDiskFrontmatter,
	parseFrontmatter,
	projectNoteDoc,
	useCanonicalEmitter,
} from "../src/crdt/frontmatter-codec";
import { seedContentInto } from "../src/crdt/note-seed";
import { loadWasmCore, resetWasmCore } from "../src/wasm-core";

const file = (fm: string) => `---\n${fm}---\nbody\n`;

/** The file after another device's `change` to the doc made from it. */
function after(fm: string, change: (values: Y.Map<string>, order: Y.Array<string>) => void) {
	const doc = new Y.Doc();
	seedContentInto(doc, doc.getText("content"), file(fm), false);
	change(doc.getMap("frontmatter"), doc.getArray("frontmatter_order"));
	return keepDiskFrontmatter(projectNoteDoc(doc), file(fm), new Set(["v"]));
}

afterEach(() => resetWasmCore());

describe.each(["the wasm core", "the yaml fallback"])("written by %s", (writer) => {
	const start = async () => {
		if (writer === "the wasm core") await loadWasmCore();
		else useCanonicalEmitter(null);
	};

	test.each([
		["a key the writer quotes", "n: 3\n"],
		["a quoted key", "'k': 3\n"],
		["a flow list", "tags: [a,  b]\n"],
		["quotes", "t: 'plain'\n"],
		["a comment", "t: a # why\n"],
		["a typed number", "zip: 01234\n"],
		["a block text", "t: |\n  one\n  two\n"],
		["a nested map", "m:\n    b: 1\n    a: 2\n"],
		["an empty value", "t:\nu: ~\n"],
		["yes and no", "yes: no\non: off\n"],
	])("%s stays as typed", async (_what, lines) => {
		await start();
		const changed = after(`v: x\n${lines}`, (values) => values.set("v", '"z"'));
		expect(changed).toBe(file(`v: z\n${lines}`));
		const added = after(lines, (values, order) => {
			values.set("v", '"z"');
			order.push(["v"]);
		});
		expect(added).toBe(file(`${lines}v: z\n`));
		const removed = after(`v: x\n${lines}`, (values, order) => {
			values.delete("v");
			order.delete(0, 1);
		});
		expect(removed).toBe(file(lines));
	});

	test("lines that need each other are written anew, with every value", async () => {
		await start();
		const next = after("v: &a x\nw: *a\nn: 3\n", (values) => values.set("v", '"z"'));
		expect(parseFrontmatter(next.split("---\n")[1] as string)?.values).toEqual({
			v: '"z"',
			w: '"x"',
			n: "3",
		});
	});

	test("the value the other device changed is never the file's", async () => {
		await start();
		expect(after("v: 1.10\nn: 3\n", (values) => values.set("v", "1.1"))).toBe(
			file("v: 1.1\nn: 3\n"),
		);
	});
});
