// A tab that closes with unsaved typing saves once more, after its binding is
// gone. That save may still show a property as it was before another device's
// change, which is no edit (#924). A later change back to that value is one.
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";

const note = (...p: string[]) => `---\n${p.join("\n")}\n---\nbody\n`;

/** An open pane on a synced note; `remote` is another device setting `status`. */
async function openNote() {
	const d: any = await device(note("status: a", "tags: [x]"));
	const online = async () => {
		d.connect(true);
		d.reg.enroll(d.id, "test");
		await tick(200);
	};
	await online();
	await d.save(PATH, note("status: a", "tags: [x]", "n: 1"));
	await tick(150);
	await d.restart();
	await online();
	// The save under test has the old value, so the file was not merged into it.
	const { open, end } = openEditors(d, { merges: false });
	const pane = open(PATH);
	await tick(60);
	return {
		d,
		pane,
		end,
		status: () => d.server.getMap("frontmatter").get("status"),
		remote: async (value: string) => {
			d.server.getMap("frontmatter").set("status", JSON.stringify(value));
			await d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server)).catch(() => {});
			await tick(200);
		},
		save: async (text: string) => {
			await d.save(PATH, text);
			await tick(250);
		},
	};
}

const backToA = (text: string) => {
	expect(text).toContain("status: c");
	return text.replace("status: c", "status: a");
};

/** The tab closes with `typed` unsaved, another device sets c, then the save lands. */
async function lateSave(typed: string) {
	const n = await openNote();
	n.pane.type(4, typed);
	await n.remote("c");
	const last = n.pane.text();
	expect(last).toContain("status: a");
	n.pane.save = () => {}; // its save comes after the close
	n.pane.close();
	await n.save(last);
	expect(n.status()).toBe('"c"');
	return n;
}

test("the last save lands after the editor is gone: no undo, and a later change back syncs", async () => {
	const n = await lateSave("mine: 1\n");
	await n.save(backToA(n.d.disk.get(PATH)));
	n.end();
	expect(n.status()).toBe('"a"');
});

// The file cannot get the new value while it has a line that is no YAML.
test.each([
	["more text", (t: string) => `${t}more\n`],
	["the line repaired", (t: string) => t.replace("title: Foo: Bar", 'title: "Foo: Bar"')],
])("the last save has a line that is no YAML: no undo, nor by %s after it", async (_, edit) => {
	const n = await lateSave("title: Foo: Bar\n");
	await n.save(edit(n.d.disk.get(PATH)));
	n.end();
	expect(n.status()).toBe('"c"');
});

test("a change back to the old value syncs after a pane that showed the new one", async () => {
	const n = await openNote();
	await n.remote("c");
	const shown = n.pane.text();
	n.pane.close();
	await tick(100);
	await n.save(backToA(shown));
	n.end();
	expect(n.status()).toBe('"a"');
});
