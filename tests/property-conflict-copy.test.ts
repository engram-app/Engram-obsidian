/**
 * Two devices set one property, neither knowing of the other: the note keeps one
 * value and the conflict copy has the other, whichever side it came from (#909).
 * Changes that do not conflict make no copy.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { useCanonicalEmitter } from "../src/crdt/frontmatter-codec";
import { loadWasmCore, resetWasmCore } from "../src/wasm-core";
import { drop, online, openNote, set, syncedNote } from "./helpers/open-note";
import { PATH, tick } from "./helpers/room-device";

const note = (status: string, n = 2, body = "one two\n") =>
	`---\nstatus: ${status}\ncount: ${n}\n---\n${body}`;
const statusOf = (text: string) => /^status: (.+)$/m.exec(text)?.[1] ?? "none";
const copies = (d: any): string[] => [...d.disk].filter(([p]) => p !== PATH).map(([, t]) => t);
const shown = (d: any) => ({ note: statusOf(d.disk.get(PATH)), copies: copies(d).map(statusOf) });

/** A synced note after a restart, all news known. Yjs keeps the value of the higher
 *  client id, so `winner` decides which one stays. */
async function synced(winner: "mine" | "theirs") {
	const n = await syncedNote(note("a", 1), note("a"), winner === "mine" ? 1 : 2 ** 32 - 1);
	n.d.reg.markCaughtUp(() => false);
	return n;
}

/** The same, open in an editor. */
async function opened(winner: "mine" | "theirs") {
	const n = await synced(winner);
	return { ...n, ...(await openNote(n.d)) };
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
			const { d, remote } = await synced(winner);
			d.connect(false);
			await d.save(PATH, note("mine"));
			await tick(40);
			remote(set("status", '"theirs"'));
			await online(d);
			await tick(100);
			expect(shown(d)).toEqual(both);
		});

		test("closed, set as the other value comes in", async () => {
			await start();
			const { d, arrives, remote } = await synced(winner);
			remote(set("status", '"theirs"'));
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
			n.remote(set("status", '"theirs"'));
			await online(n.d);
			await tick(100);
			expect(shown(n.d)).toEqual(both);
			await n.close();
		});

		test("open, set while offline, then a restart; typing in the body is no conflict", async () => {
			await start();
			const n = await opened(winner);
			n.d.connect(false);
			n.swap("status: a", "status: mine");
			await n.save();
			n.swap("two", "TWO");
			await n.save();
			await n.close();
			await tick(60);
			await n.d.restart();
			n.remote(set("status", '"theirs"'));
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
		n.remote(set("status", '"theirs"'));
		await n.arrives();
		if (how === "saved") await n.save();
		await n.close();
		await tick(100);
		expect(shown(n.d)).toEqual({ note: "mine", copies: ["theirs"] });
	});

	test("deleted here, set there: the value is in the note or the copy", async () => {
		await start();
		for (const winner of ["mine", "theirs"] as const) {
			const { d, remote } = await synced(winner);
			d.connect(false);
			await d.save(PATH, "---\ncount: 2\n---\none two\n");
			await tick(40);
			remote(set("status", '"theirs"'));
			await online(d);
			await tick(100);
			expect([shown(d).note, ...shown(d).copies]).toContain("theirs");
		}
	});

	test("set here, deleted there: the value is in the note or the copy", async () => {
		await start();
		for (const winner of ["mine", "theirs"] as const) {
			const { d, remote } = await synced(winner);
			d.connect(false);
			await d.save(PATH, note("mine"));
			await tick(40);
			remote(drop("status"));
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
			n.remote(set("count", "7"));
			await online(n.d);
			await tick(100);
			expect(n.d.disk.get(PATH)).toBe(note("mine", 7));
			n.swap("status: mine", "status: b");
			n.remote(set("count", "8"));
			await n.arrives();
			await n.save();
			await tick(100);
			expect(n.d.disk.get(PATH)).toBe(note("b", 8));
			expect(copies(n.d)).toEqual([]);
			await n.close();
		});

		test("both set the same value", async () => {
			await start();
			const n = await opened("theirs");
			n.swap("status: a", "status: same");
			n.remote(set("status", '"same"'));
			await n.arrives();
			await n.save();
			n.d.connect(false);
			n.swap("status: same", "status: again");
			await n.save();
			n.remote(set("status", '"again"'));
			await online(n.d);
			await tick(100);
			expect(shown(n.d)).toEqual({ note: "again", copies: [] });
			await n.close();
		});

		test("theirs was shown before it was changed here", async () => {
			await start();
			const n = await opened("theirs");
			n.remote(set("status", '"theirs"'));
			await n.arrives();
			n.swap("status: theirs", "status: mine");
			await n.save();
			await tick(100);
			expect(shown(n.d)).toEqual({ note: "mine", copies: [] });
			await n.close();
		});
	});
});
