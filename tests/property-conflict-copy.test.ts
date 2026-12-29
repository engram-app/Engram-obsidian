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
import { waitFor } from "./helpers/wait-for";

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
async function opened(winner: "mine" | "theirs", opts?: Parameters<typeof openNote>[1]) {
	const n = await synced(winner);
	return { ...n, ...(await openNote(n.d, opts)) };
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

	describe.each(["saved", "closed"])("open and unsaved as theirs comes in, then %s", (how) => {
		const end = async (n: Awaited<ReturnType<typeof opened>>) => {
			if (how === "saved") await n.save();
			await n.close();
			await tick(100);
		};

		test("the editor keeps mine", async () => {
			await start();
			const n = await opened("theirs", { merges: false });
			n.swap("status: a", "status: mine");
			n.remote(set("status", '"theirs"'));
			await n.arrives();
			await end(n);
			expect(shown(n.d)).toEqual({ note: "mine", copies: ["theirs"] });
		});

		// What the merge makes of the two values differs, down to one of neither.
		test.each([
			["mine", "theirs"],
			["b", "c"],
			["in progress", "done"],
			["a very long value typed here", "x"],
			["a1", "a2"],
		])("Obsidian merges %j and %j", async (mine, theirs) => {
			await start();
			const n = await opened("theirs");
			n.swap("status: a", `status: ${mine}`);
			n.remote(set("status", JSON.stringify(theirs)));
			await n.arrives();
			await end(n);
			const { note: kept, copies: rest } = shown(n.d);
			expect([kept, ...rest]).toEqual(expect.arrayContaining([mine, theirs]));
			expect(new Set(rest).size).toBe(rest.length);
			expect(rest).not.toContain(kept);
		});

		test("typed through the value of the other device", async () => {
			await start();
			const n = await opened("theirs", { merges: false });
			n.swap("two", "TWO");
			await n.arrives(set("status", "1"));
			n.swap("status: a", "status: 1");
			n.swap("status: 1", "status: 10");
			await end(n);
			expect(shown(n.d)).toEqual({ note: "10", copies: ["1"] });
		});
	});

	test.each(["mine", "theirs"] as const)("both add one property, %s wins", async (winner) => {
		await start();
		for (const open of [true, false]) {
			const n = open ? await opened(winner) : { ...(await synced(winner)), close: tick };
			n.d.connect(false);
			const text = note("a").replace("count", "due: mine\ncount");
			if (open) {
				(n as Awaited<ReturnType<typeof opened>>).swap("count", "due: mine\ncount");
				await (n as Awaited<ReturnType<typeof opened>>).save();
			} else await n.d.save(PATH, text);
			await tick(40);
			n.remote(set("due", '"theirs"'));
			await online(n.d);
			await tick(100);
			const due = (t: string) => /^due: (.+)$/m.exec(t)?.[1];
			expect([due(n.d.disk.get(PATH)), ...copies(n.d).map(due)]).toEqual(
				winner === "mine" ? ["mine", "theirs"] : ["theirs", "mine"],
			);
			await n.close(1);
		}
	});

	describe.each(["offline", "unsaved"])("the copy cannot be written at first (%s)", (how) => {
		test.each(["another change comes", "nothing comes"])(
			"%s",
			async (then) => {
				await start();
				const n = await opened("mine", { merges: false });
				const { create } = n.d.app.vault;
				let tries = 0;
				n.d.app.vault.create = async (...a: any[]) => {
					if (tries++ < 2) throw new Error("EBUSY");
					return create(...a);
				};
				if (how === "offline") n.d.connect(false);
				n.swap("status: a", "status: mine");
				if (how === "offline") await n.save();
				n.remote(set("status", '"theirs"'));
				await (how === "offline" ? online(n.d) : n.arrives());
				await n.save();
				if (then === "another change comes") {
					n.d.server.getText("content").insert(0, "more ");
					await n.arrives();
				}
				await waitFor(() => copies(n.d).length > 0, "the copy", 15_000);
				await tick(300);
				expect(shown(n.d)).toEqual({ note: "mine", copies: ["theirs"] });
				await n.close();
			},
			30_000,
		);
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
		test("one device: half-typed values saved, and reconnects", async () => {
			await start();
			const n = await opened("theirs");
			for (const [old, now] of [
				["status: a", "status: "],
				["status: ", 'status: "in'],
				['status: "in', 'status: "in work"'],
				["count: 2", "count: 2\ndue"],
				["due", "due: 1"],
				["due: 1", "due: 10"],
			] as const) {
				n.d.connect(false);
				n.swap(old, now);
				await n.save();
				n.swap("one", "one more");
				await online(n.d);
				await n.save();
				await n.arrives();
			}
			await n.close();
			expect(n.d.disk.get(PATH)).toContain("due: 10");
			expect(copies(n.d)).toEqual([]);
		}, 20_000);

		test("another device types a value letter by letter, and this one types elsewhere", async () => {
			await start();
			const n = await opened("mine");
			n.d.connect(false);
			n.swap("count: 2", "count: 5");
			await n.save();
			for (const v of ["t", "th", "the"]) n.remote(set("status", JSON.stringify(v)));
			await online(n.d);
			for (const v of ["thei", "their"]) {
				n.swap("one", "one more");
				await n.arrives(set("status", JSON.stringify(v)));
			}
			await n.save();
			await n.close();
			expect(shown(n.d)).toEqual({ note: "their", copies: [] });
			expect(n.d.disk.get(PATH)).toContain("count: 5");
		});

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
