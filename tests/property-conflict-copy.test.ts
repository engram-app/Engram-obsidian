/**
 * Two devices set one property, neither knowing of the other: the note keeps one
 * value and the conflict copy has the other, whichever side it came from (#909).
 * Changes that do not conflict make no copy.
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { useCanonicalEmitter } from "../src/crdt/frontmatter-codec";
import { loadWasmCore, resetWasmCore } from "../src/wasm-core";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";

const note = (status: string, n = 2, body = "one two\n") =>
	`---\nstatus: ${status}\ncount: ${n}\n---\n${body}`;
const statusOf = (text: string) => /^status: (.+)$/m.exec(text)?.[1] ?? "none";
const copies = (d: any): string[] => [...d.disk].filter(([p]) => p !== PATH).map(([, t]) => t);
const shown = (d: any) => ({ note: statusOf(d.disk.get(PATH)), copies: copies(d).map(statusOf) });

async function online(d: any) {
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(100);
}

/** A synced note after a restart, all news known. Yjs keeps the value of the higher
 *  client id, so `winner` decides which one stays. */
async function synced(winner: "mine" | "theirs") {
	const d: any = await device(note("a", 1));
	d.server.clientID = winner === "mine" ? 1 : 2 ** 32 - 1;
	await online(d);
	await d.save(PATH, note("a"));
	await tick(60);
	await d.restart();
	await online(d);
	d.reg.markCaughtUp(() => false);
	const arrives = async () => {
		await d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server)).catch(() => {});
		await tick(150);
	};
	const set = (key: string, value: string) => d.server.getMap("frontmatter").set(key, value);
	const drop = (key: string) =>
		d.server.transact(() => {
			d.server.getMap("frontmatter").delete(key);
			const order = d.server.getArray("frontmatter_order");
			order.delete(order.toArray().indexOf(key), 1);
		});
	return { d, arrives, set, drop };
}

/** The same, open in an editor. */
async function opened(winner: "mine" | "theirs") {
	const n = await synced(winner);
	const { open, end } = openEditors(n.d);
	const pane = open(PATH);
	await tick(60);
	const swap = (old: string, text: string) => {
		const at = pane.text().indexOf(old);
		expect(at).toBeGreaterThanOrEqual(0);
		pane.type(at, text, at + old.length);
	};
	const save = async () => {
		pane.save();
		await tick(80);
	};
	const close = () => {
		pane.close();
		end();
	};
	return { ...n, pane, swap, save, close };
}

afterEach(() => resetWasmCore());

describe.each(["the wasm core", "the yaml fallback"])("written by %s", (writer) => {
	const start = async () => {
		if (writer === "the wasm core") await loadWasmCore();
		else useCanonicalEmitter(null);
	};

	describe.each(["mine", "theirs"] as const)("%s stays in the note", (winner) => {
		const both = { note: winner, copies: [winner === "mine" ? "theirs" : "mine"] };

		test("closed, set while offline", async () => {
			await start();
			const { d, set } = await synced(winner);
			d.connect(false);
			await d.save(PATH, note("mine"));
			await tick(40);
			set("status", '"theirs"');
			await online(d);
			await tick(100);
			expect(shown(d)).toEqual(both);
		});

		test("closed, set as the other value comes in", async () => {
			await start();
			const { d, arrives, set } = await synced(winner);
			set("status", '"theirs"');
			d.disk.set(PATH, note("mine"));
			await arrives();
			await tick(100);
			expect(shown(d)).toEqual(both);
		});

		test("open, set while offline", async () => {
			await start();
			const n = await opened(winner);
			n.d.connect(false);
			n.swap("status: a", "status: mine");
			await n.save();
			n.set("status", '"theirs"');
			await online(n.d);
			await tick(100);
			expect(shown(n.d)).toEqual(both);
			n.close();
		});

		test("open, set while offline, then a restart; typing in the body is no conflict", async () => {
			await start();
			const n = await opened(winner);
			n.d.connect(false);
			n.swap("status: a", "status: mine");
			await n.save();
			n.swap("two", "TWO");
			await n.save();
			n.close();
			await tick(60);
			await n.d.restart();
			n.set("status", '"theirs"');
			await online(n.d);
			await tick(100);
			expect(shown(n.d)).toEqual(both);
			expect(n.d.disk.get(PATH)).toContain("one TWO");
		});
	});

	test.each(["saved", "closed"])("open and unsaved as theirs comes in, then %s", async (how) => {
		await start();
		const n = await opened("theirs");
		n.swap("status: a", "status: mine");
		n.set("status", '"theirs"');
		await n.arrives();
		if (how === "saved") await n.save();
		n.close();
		await tick(100);
		expect(shown(n.d)).toEqual({ note: "mine", copies: ["theirs"] });
	});

	test("deleted here, set there: the value is in the note or the copy", async () => {
		await start();
		for (const winner of ["mine", "theirs"] as const) {
			const { d, set } = await synced(winner);
			d.connect(false);
			await d.save(PATH, "---\ncount: 2\n---\none two\n");
			await tick(40);
			set("status", '"theirs"');
			await online(d);
			await tick(100);
			expect([shown(d).note, ...shown(d).copies]).toContain("theirs");
		}
	});

	test("set here, deleted there: the value is in the note or the copy", async () => {
		await start();
		for (const winner of ["mine", "theirs"] as const) {
			const { d, drop } = await synced(winner);
			d.connect(false);
			await d.save(PATH, note("mine"));
			await tick(40);
			drop("status");
			await online(d);
			await tick(100);
			expect([shown(d).note, ...shown(d).copies]).toContain("mine");
		}
	});

	describe("no conflict, no copy", () => {
		test("each device set its own property", async () => {
			await start();
			const n = await opened("theirs");
			n.d.connect(false);
			n.swap("status: a", "status: mine");
			await n.save();
			n.set("count", "7");
			await online(n.d);
			await tick(100);
			expect(n.d.disk.get(PATH)).toBe(note("mine", 7));
			n.swap("status: mine", "status: b");
			n.set("count", "8");
			await n.arrives();
			await n.save();
			await tick(100);
			expect(n.d.disk.get(PATH)).toBe(note("b", 8));
			expect(copies(n.d)).toEqual([]);
			n.close();
		});

		test("both set the same value", async () => {
			await start();
			const n = await opened("theirs");
			n.swap("status: a", "status: same");
			n.set("status", '"same"');
			await n.arrives();
			await n.save();
			n.d.connect(false);
			n.swap("status: same", "status: again");
			await n.save();
			n.set("status", '"again"');
			await online(n.d);
			await tick(100);
			expect(shown(n.d)).toEqual({ note: "again", copies: [] });
			n.close();
		});

		test("theirs was shown before it was changed here", async () => {
			await start();
			const n = await opened("theirs");
			n.set("status", '"theirs"');
			await n.arrives();
			n.swap("status: theirs", "status: mine");
			await n.save();
			await tick(100);
			expect(shown(n.d)).toEqual({ note: "mine", copies: [] });
			n.close();
		});
	});
});
