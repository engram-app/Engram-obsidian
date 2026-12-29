/**
 * A save changes only the properties the user changed since the editor last had
 * the file's. The editor can show older values: another device's change was
 * written under unsaved typing. A line that is no YAML stays in the file, and
 * neither hides nor removes another property (#888, #924).
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { useCanonicalEmitter } from "../src/crdt/frontmatter-codec";
import { loadWasmCore, resetWasmCore } from "../src/wasm-core";
import { drop, online, openNote, set, syncedNote } from "./helpers/open-note";
import { device, PATH, tick } from "./helpers/room-device";

const note = (...p: string[]) => `---\n${p.join("\n")}\n---\nbody\n`;
const props = (d: any) => d.server.getMap("frontmatter").toJSON();
const order = (d: any) => d.server.getArray("frontmatter_order").toArray();
const texts = (d: any) => [...d.disk.values()].join("");
const copies = (d: any) => [...d.disk.keys()].filter((p: string) => p !== PATH);

/** A synced note after a restart, so its merge base is known. */
const synced = (...lines: string[]) => syncedNote(note(...lines), note(...lines, "n: 1"));

/** The same, open in an editor. */
const opened = (...lines: string[]) => openedWith({}, ...lines);

/** The same, where the file's change does not get into unsaved typing. */
const openedUnmerged = (...lines: string[]) => openedWith({ merges: false }, ...lines);

async function openedWith(opts: { merges?: boolean }, ...lines: string[]) {
	const n = await synced(...lines);
	const editor = await openNote(n.d, opts);
	return { ...n, ...editor, top: (text: string) => editor.pane.type(4, text) };
}

afterEach(() => resetWasmCore());

describe.each(["the wasm core", "the yaml fallback"])("properties written by %s", (writer) => {
	const start = async () => {
		if (writer === "the wasm core") await loadWasmCore();
		else useCanonicalEmitter(null);
	};

	// "" is #924: the same loss with no bad line at all.
	describe.each(["due\n", "title: Foo: Bar\n", ""])("open, unsaved %j", (bad) => {
		const typed = bad || "mine: 1\n";

		test("the second of two remote changes stays, the first was shown", async () => {
			await start();
			const n = await opened("status: a", "tags: [x]");
			await n.arrives(set("status", '"b"'));
			expect(n.pane.text()).toContain("status: b");
			n.top(typed);
			await n.arrives(set("status", '"c"'));
			await n.save();
			expect(props(n.d).status).toBe('"c"');
			await n.save();
			await n.close();
			expect(props(n.d).status).toBe('"c"');
			if (bad) expect(texts(n.d)).toContain(bad);
		});

		test("two remote changes that were not shown stay", async () => {
			await start();
			const n = await opened("status: a", "tags: [x]");
			n.top(typed);
			await n.arrives(set("status", '"b"'));
			await n.arrives(set("status", '"c"'));
			await n.save();
			expect(props(n.d).status).toBe('"c"');
			await n.close();
		});

		test("an edit to one property does not undo the other", async () => {
			await start();
			const n = await openedUnmerged("status: a", "prio: low");
			n.swap("low", "mid");
			n.top(typed);
			await n.arrives((fm) => {
				fm.set("status", '"c"');
				fm.set("prio", '"high"');
			});
			await n.save();
			expect(props(n.d)).toMatchObject({ status: '"c"', prio: '"mid"' });
			await n.close();
		});

		test("an added property stays, a deleted one stays gone", async () => {
			await start();
			const n = await opened("status: a", "tags: [x]");
			await n.arrives(set("status", '"b"'));
			n.top(typed);
			await n.arrives((fm, names) => {
				set("theirs", "1")(fm, names);
				drop("tags")(fm, names);
			});
			await n.save();
			expect(props(n.d).theirs).toBe("1");
			expect(props(n.d).tags).toBeUndefined();
			expect(order(n.d)).toContain("theirs");
			expect(order(n.d)).not.toContain("tags");
			await n.close();
			expect(props(n.d).theirs).toBe("1");
		});

		test("a value from another device, once shown, can be set back", async () => {
			await start();
			const n = await opened("status: a", "tags: [x]");
			await n.arrives(set("status", '"b"'));
			n.swap("status: b", "status: a");
			n.top(typed);
			await n.save();
			expect(props(n.d).status).toBe('"a"');
			await n.close();
			expect(props(n.d).status).toBe('"a"');
		});

		test("a property the user takes out is gone, whatever was not shown", async () => {
			await start();
			const n = await opened("status: a", "tags: [x]");
			n.swap("tags: [x]\n", "");
			if (bad !== "due\n") n.top(typed); // a line with no name could be it
			await n.arrives(set("status", '"c"'));
			await n.save();
			expect(props(n.d).tags).toBeUndefined();
			expect(props(n.d).status).toBe('"c"');
			await n.close();
		});
	});

	test("the bad line repaired: its property syncs, nothing else is undone", async () => {
		await start();
		const n = await opened("status: a", "tags: [x]");
		n.top("title: Foo: Bar\n");
		await n.arrives((fm, names) => {
			set("status", '"c"')(fm, names);
			set("theirs", "1")(fm, names);
			drop("tags")(fm, names);
		});
		await n.save();
		n.swap("title: Foo: Bar", 'title: "Foo: Bar"');
		await n.save();
		await tick(200);
		expect(props(n.d)).toEqual({ title: '"Foo: Bar"', status: '"c"', theirs: "1", n: "1" });
		await n.close();
		// The file has them again too.
		const file = n.d.disk.get(PATH);
		for (const line of ["status: c", "theirs: 1", "Foo: Bar", "body"])
			expect(file).toContain(line);
		expect(file).not.toContain("tags");
		expect(copies(n.d)).toEqual([]);
	});

	test("the bad line repaired after a restart: nothing is undone", async () => {
		await start();
		const n = await opened("status: a", "tags: [x]");
		n.top("title: Foo: Bar\n");
		await n.arrives(set("status", '"c"'));
		await n.save();
		await n.close();
		await n.d.restart();
		await online(n.d);
		const again = await openNote(n.d);
		again.swap("Foo: Bar", '"Foo: Bar"');
		await again.save();
		expect(props(n.d)).toMatchObject({ title: '"Foo: Bar"', status: '"c"' });
		await again.close();
	});

	test("a property broken while another device changes it: no undo, and a real edit syncs", async () => {
		await start();
		const n = await openedUnmerged("status: a", "tags: [x]");
		n.swap("status: a", "status a");
		await n.arrives(set("status", '"c"'));
		await n.save();
		expect(props(n.d).status).toBe('"c"');
		n.swap("status a", "status: a");
		await n.save();
		expect(props(n.d).status).toBe('"c"');
		n.swap(n.pane.text().includes("status: a") ? "status: a" : "status: c", "status: mine");
		await n.save();
		expect(props(n.d).status).toBe('"mine"');
		await n.close();
	});

	test("closed: a bad line, then add, change and delete elsewhere, then the repair", async () => {
		await start();
		const { d, arrives } = await synced("status: a", "tags: [x]");
		await d.save(PATH, note("title: Foo: Bar", "status: a", "tags: [x]", "n: 1"));
		await tick(150);
		await arrives((fm, names) => {
			set("status", '"c"')(fm, names);
			set("theirs", "1")(fm, names);
			drop("tags")(fm, names);
		});
		const theirs = { status: '"c"', theirs: "1", n: "1" };
		expect(props(d)).toEqual(theirs);
		expect(texts(d)).toContain("title: Foo: Bar");
		// Whatever the file has now, the user's next save of it changes one line.
		const now: string = d.disk.get(PATH);
		const repaired = now.replace(/^---\n(title: Foo: Bar\n)?/, '---\ntitle: "Foo: Bar"\n');
		await d.save(PATH, repaired);
		await tick(200);
		expect(props(d)).toEqual({ ...theirs, title: '"Foo: Bar"' });
	});
});

test("no merge base yet: a change from another device is not undone", async () => {
	const d: any = await device(note("status: a", "tags: [x]"));
	await online(d);
	const { pane, save, close } = await openNote(d);
	pane.type(4, "due\n");
	d.server.getMap("frontmatter").set("status", '"c"');
	await d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server)).catch(() => {});
	await tick(200);
	await save();
	expect(props(d).status).toBe('"c"');
	await close();
});
