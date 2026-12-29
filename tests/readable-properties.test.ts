/**
 * One property line that is no YAML stopped every property edit in the note from
 * syncing (#888): the block was read as a whole. Now each line that can be read
 * syncs, and the bad one stays in the file.
 */
import { expect, test } from "bun:test";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";

const note = (...props: string[]) => `---\n${props.join("\n")}\n---\nbody\n`;
const copies = (d: any) => [...d.disk.keys()].filter((p: string) => p !== PATH);
const props = (d: any) => d.server.getMap("frontmatter").toJSON();
const order = (d: any) => d.server.getArray("frontmatter_order").toArray();

/** Synced, and the server holds these properties too. */
async function synced(...lines: string[]) {
	const d: any = await device(note(...lines));
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(200);
	return d;
}
async function arrives(d: any, change: (server: any) => void) {
	const { encodeStateAsUpdate } = await import("yjs");
	change(d.server);
	await d.reg.applyRemoteUpdate(d.id, encodeStateAsUpdate(d.server)).catch(() => {});
	await tick(200);
}

const BAD = ["title: Foo: Bar", "due", "'half: 1", "aliases: [one, two"];

for (const bad of BAD) {
	test(`closed note: a change, an add beside "${bad}" sync, with no copy`, async () => {
		const d = await synced("status: a", "tags: [x]");
		await d.save(PATH, note("status: mine", "tags: [x]", "new: 1", bad));
		await tick(150);
		expect(props(d)).toEqual({ status: '"mine"', tags: '["x"]', new: "1" });
		expect(order(d)).toEqual(["status", "tags", "new"]);
		expect([...d.disk]).toEqual([[PATH, note("status: mine", "tags: [x]", "new: 1", bad)]]);

		// The next edit starts from what was taken in, not from before it.
		await d.save(PATH, note("status: later", "tags: [x]", "new: 1", bad));
		await tick(150);
		expect(props(d).status).toBe('"later"');
		expect(copies(d)).toEqual([]);
		expect(d.server.getText("content").toString()).toBe("body\n");
	});

	test(`open note: a change beside "${bad}" syncs`, async () => {
		const d = await synced("status: a", "tags: [x]");
		const { open, end } = openEditors(d);
		const pane = open(PATH);
		await tick(60);
		pane.type("---\nstatus: a\ntags: [x]\n".length, `${bad}\n`);
		pane.save();
		await tick(60);
		pane.type("---\nstatus: ".length, "mine", "---\nstatus: a".length);
		pane.save();
		await tick(100);
		expect(props(d)).toEqual({ status: '"mine"', tags: '["x"]' });
		pane.close();
		await tick(80);
		end();
		expect([...d.disk]).toEqual([[PATH, note("status: mine", "tags: [x]", bad)]]);
	});
}

test("a removed property: gone, unless a line with no name could be it", async () => {
	for (const [bad, left] of [
		["title: Foo: Bar", ["tags"]],
		["status a", ["status", "tags"]],
	] as const) {
		const d = await synced("status: a", "tags: [x]");
		await d.save(PATH, note(bad, "tags: [x]"));
		await tick(150);
		expect(order(d)).toEqual([...left]);
		expect(Object.keys(props(d)).sort()).toEqual([...left]);
	}
});

test("a property that is broken for a while keeps its synced value, then takes the new one", async () => {
	const d = await synced("status: a", "tags: [x]");
	await d.save(PATH, note("status: mine", "tags: [x"));
	await tick(150);
	expect(props(d)).toEqual({ status: '"mine"', tags: '["x"]' });
	await d.save(PATH, note("status: mine", "tags: [x, y]"));
	await tick(150);
	expect(props(d)).toEqual({ status: '"mine"', tags: '["x","y"]' });
	expect(copies(d)).toEqual([]);
});

test.each([
	["not merged", false],
	["badly merged", true],
])("the file's old value does not undo a change from another device (%s)", async (_, merges) => {
	const d = await synced("status: a", "tags: [x]");
	const { open, end } = openEditors(d, { merges });
	const pane = open(PATH);
	await tick(60);
	pane.type("---\n".length, "due\n");
	pane.save();
	await tick(60);
	pane.type("---\ndue".length, "x"); // not saved yet: the pane keeps its old text
	await arrives(d, (s) => s.getMap("frontmatter").set("status", '"theirs"'));
	pane.save();
	await tick(100);
	// The fuzzy merge breaks the block here (`atheirs`, no closing fence).
	if (merges) expect([...d.disk.values()].join("")).toContain("status: theirs\n");
	else expect(props(d).status).toBe('"theirs"');
	pane.close();
	end();
	await tick(80);
	if (merges) expect([...d.disk.values()].join("")).toContain("status: theirs\n");
	else expect([...d.disk.values()].join("")).toContain("duex");
});

test("lines after an open quote may be part of it: nothing is read", async () => {
	const d = await synced("status: a", "tags: [x]");
	await d.save(PATH, note('desc: "one', "status: mine", "tags: [x]"));
	await tick(150);
	expect(props(d)).toEqual({ status: '"a"', tags: '["x"]' });
	expect([...d.disk.values()].join("")).toContain("status: mine");
});

test("an edit beside a line the server keeps word for word syncs, that line stays", async () => {
	const d = await synced("status: a");
	await arrives(d, (s) =>
		s.transact(() => {
			s.getMap("frontmatter_raw").set("title", "title: Foo: Bar\n");
			s.getArray("frontmatter_order").push(["title"]);
		}),
	);
	await d.save(PATH, note("status: mine", "title: Foo: Bar", "due: today"));
	await tick(150);
	expect(props(d)).toEqual({ status: '"mine"', due: '"today"' });
	expect(order(d)).toEqual(["status", "title", "due"]);
	expect(d.server.getMap("frontmatter_raw").toJSON()).toEqual({ title: "title: Foo: Bar\n" });
	expect(copies(d)).toEqual([]);
	// Taken out by the user: gone.
	await d.save(PATH, note("status: mine", "due: today"));
	await tick(150);
	expect(order(d)).toEqual(["status", "due"]);
});
