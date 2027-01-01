/**
 * An edit that is only in a closed note's file, while the server's change of the
 * note is on its way (#835): what startup and an opened editor do to it.
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { merge3 } from "../src/crdt/lca-merge";
import { decideLoadedReconcile } from "../src/crdt/live/live-binding-decisions";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

/** `a` is offline and its file has `mine`; `b` sent `theirs`, after `before(b)`. */
async function two(base: string, mine: string, theirs: string, before?: (b: any) => Promise<void>) {
	const a = await device(base);
	const b = await device(base, { peer: a });
	await before?.(b);
	a.connect(false);
	b.connect(true);
	a.disk.set(PATH, mine);
	await b.save(PATH, theirs);
	await waitFor(() => theirs.endsWith(a.text()), "sent");
	if (theirs.startsWith("---")) await tick(40); // `text` has no properties
	const meet = async () => {
		a.connect(true);
		a.reg.enroll(a.id, "test");
		await tick(150);
	};
	const update = () => a.engine.applyPushedNoteUpdate(a.id, Y.encodeStateAsUpdate(a.server), "h");
	const copies = () => [...a.disk].filter(([p]) => p !== PATH).map(([, t]) => t);
	return { a, b, meet, startup: a.startup, update, copies };
}

const L = "one\ntwo\nthree\nfour\nfive\n";
const MINE = L.replace("one", "one MINE");
const THEIRS = L.replace("four", "four THEIRS");
const BOTH = MINE.replace("four", "four THEIRS");
const list = (...l: string[]) => `${l.map((x) => `- ${x}`).join("\n\n")}\n`;
const [I, C, S] = ["insect ocean candle", "coffee paper paper", "stone paper doctor"];
/** Both sides move paragraphs, and the doc mixes the two moves up. */
const MOVED = {
	base: list(I, C, S),
	mine: list(I, C, "zipper mine1", S, "ladder mine0"),
	theirs: list(I, S, "feather theirs1", C),
};

for (const typing of [false, true])
	test(`a note opened while its edit waits keeps the edit${typing ? ", and the typing" : ""}`, async () => {
		const { a, meet, copies } = await two(L, MINE, THEIRS);
		await a.row(a.text(), "s2", 2);
		const { open, end } = openEditors(a as any);
		const pane = open(PATH);
		if (typing) {
			pane.type(pane.text().length, "typed\n");
			pane.save(); // before the editor is bound
		}
		await tick(60);
		expect(pane.isLive()).toBe(true);
		pane.save();
		pane.close();
		await tick(20);
		await meet();
		end();
		const want = typing ? `${BOTH}typed\n` : BOTH;
		expect(a.disk.get(PATH)).toBe(want);
		expect(a.text()).toBe(want);
		expect(copies()).toEqual([]);
	});

test("a note opened before the startup check and any row keeps its file's edit", async () => {
	const { a, meet } = await two(L, MINE, THEIRS);
	const { open, end } = openEditors(a as any);
	const pane = open(PATH);
	await tick(60);
	expect(pane.text()).toBe(MINE);
	pane.close();
	await meet();
	end();
	expect(a.disk.get(PATH)).toBe(BOTH);
});

test("the file's edit fits nowhere: the editor stays unbound and the file as it is", async () => {
	const { a } = await two(L, MINE, THEIRS);
	const write = a.engine.writeDriftConflictCopy;
	const take = a.reg.applyLocalEdit;
	a.reg.applyLocalEdit = async () => null;
	a.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	const { open, end } = openEditors(a as any);
	const pane = open(PATH);
	pane.type(0, "x");
	pane.save();
	await tick(60);
	expect(pane.isLive()).toBe(false);
	expect(a.disk.get(PATH)).toBe(`x${MINE}`);
	a.engine.writeDriftConflictCopy = write;
	a.reg.applyLocalEdit = take;
	await waitFor(() => pane.isLive(), "bound on a later try", 8000);
	expect(pane.text()).toBe(`x${MINE}`);
	pane.close();
	end();
}, 15_000);

test("closed while the edit could not be kept: what the file holds is sent later", async () => {
	const { a, meet } = await two(L, MINE, THEIRS);
	const take = a.reg.applyLocalEdit;
	a.reg.applyLocalEdit = async () => null;
	const { writeDriftConflictCopy } = a.engine;
	a.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	const { open, end } = openEditors(a as any);
	const pane = open(PATH);
	await tick(40);
	pane.type(pane.text().length, "typed\n");
	pane.close();
	await tick(20);
	a.engine.writeDriftConflictCopy = writeDriftConflictCopy;
	a.reg.applyLocalEdit = take;
	end();
	await meet();
	await waitFor(() => a.text() === `${BOTH}typed\n`, "sent");
	expect(a.disk.get(PATH)).toBe(`${BOTH}typed\n`);
});

test("a file read that never returns: the editor asks again and binds", async () => {
	const { a } = await two(L, MINE, THEIRS);
	const vault = a.app.vault;
	const read = vault.cachedRead;
	const real = window.setTimeout;
	window.setTimeout = ((fn: () => void, ms: number) =>
		real(fn, ms === 30_000 ? 20 : ms)) as typeof window.setTimeout;
	try {
		vault.cachedRead = () => {
			vault.cachedRead = read;
			return new Promise<string>(() => {});
		};
		const { open, end } = openEditors(a as any);
		const pane = open(PATH);
		await waitFor(() => pane.isLive(), "bound on a later try", 8000);
		expect(pane.text()).toBe(MINE);
		pane.close();
		end();
	} finally {
		window.setTimeout = real;
	}
}, 15_000);

test("typed and closed before the editor was bound: the typing stays", async () => {
	const { a, meet } = await two(L, L, THEIRS);
	await meet();
	expect(a.disk.get(PATH)).toBe(THEIRS);
	const { open, end } = openEditors(a as any);
	const pane = open(PATH);
	pane.type(pane.text().length, "typed\n");
	pane.close();
	await tick(100);
	end();
	expect(a.disk.get(PATH)).toBe(`${THEIRS}typed\n`);
	expect(a.text()).toBe(`${THEIRS}typed\n`);
});

test("typed, saved and closed before the editor was bound: not taken for synced text", async () => {
	const { a, b, meet, update } = await two(L, L, THEIRS);
	await meet();
	const vault = a.app.vault;
	const read = vault.cachedRead;
	const { open, end } = openEditors(a as any);
	vault.cachedRead = () => {
		vault.cachedRead = read;
		return new Promise<string>(() => {}); // the editor waits for this one
	};
	const pane = open(PATH);
	pane.type(pane.text().length, "typed\n");
	pane.save();
	await tick(40);
	expect(pane.isLive()).toBe(false);
	await b.save(PATH, THEIRS.replace("two", "two more"));
	await waitFor(() => a.server.getText("content").toJSON().includes("two more"), "sent");
	pane.close();
	await update();
	await tick(60);
	end();
	const want = `${THEIRS.replace("two", "two more")}typed\n`;
	expect(a.disk.get(PATH)).toBe(want);
	expect(a.text()).toBe(want);
});

test("typed and saved while the edit is taken in: there once", async () => {
	const p = ["ladder ladder", "needle ladder", "candle needle", "ladder ocean", "zipper needle"];
	const [p0, p1, ...rest] = p.map((t, i) => `p${i} ${t}`) as [string, string, ...string[]];
	const mine = list(`${p0} <A1>`, p1, ...rest);
	for (let wait = 0; wait < 6; wait++) {
		const { a, update } = await two(list(p0, p1, ...rest), mine, list(p1, p0, ...rest));
		const { open, end } = openEditors(a as any);
		const pane = open(PATH);
		pane.type(pane.text().length, "typed\n");
		pane.save();
		for (let i = 0; i < wait; i++) await Promise.resolve();
		await update();
		await waitFor(() => pane.isLive(), "bound");
		await tick(40);
		expect(pane.text().split("typed").length).toBe(2);
		pane.close();
		end();
	}
});

for (const first of ["row", "update"] as const) {
	test(`startup takes the edit in, then the ${first}: merged without a copy`, async () => {
		const t = await two(L, MINE, THEIRS);
		await t.startup();
		if (first === "update") await t.update();
		await t.a.row(t.a.text(), "s2", 2);
		await t.meet();
		expect(t.a.disk.get(PATH)).toBe(BOTH);
		expect(t.a.text()).toBe(BOTH);
		expect(t.copies()).toEqual([]);
	});

	test(`startup takes a moved paragraph in, then the ${first}: one copy, not a mix`, async () => {
		const t = await two(MOVED.base, MOVED.mine, MOVED.theirs);
		await t.startup();
		if (first === "update") await t.update();
		await t.a.row(MOVED.theirs, "s2", 2);
		await t.meet();
		expect(t.copies()).toEqual([MOVED.mine]);
	});
}

for (const mark of ["dropped", "plain"])
	for (const typing of [false, true])
		for (const row of [false, true])
			test(`recorded hash 0 (${mark}), ${row ? "a row, " : ""}then opened${typing ? " and typed in" : ""}: the file's edit stays`, async () => {
				const { a, meet, copies } = await two(L, MINE, THEIRS);
				a.app.vault.getFileByPath(PATH).stat = { ctime: 1, mtime: 1, size: 1 }; // an old note
				// "dropped": what the server's answer "I do not know this note" calls.
				if (mark === "dropped") a.engine.clearPushedBaselineForId(a.id);
				else a.engine.syncState.get(PATH).hash = 0;
				if (row) await a.row(a.text(), "s2", 2);
				const { open, end } = openEditors(a as any);
				const pane = open(PATH);
				if (typing) pane.type(pane.text().length, "typed\n");
				await tick(60);
				pane.save();
				pane.close();
				await tick(20);
				await meet();
				end();
				const all = [a.text(), ...copies()].join("\n");
				for (const word of ["MINE", "THEIRS", ...(typing ? ["typed"] : [])])
					expect(all).toContain(word);
				expect(copies().length).toBeLessThanOrEqual(1);
			});

test("recorded hash 0, but the doc has the file's text: opening makes no copy", async () => {
	const { a, startup, copies } = await two(L, MINE, THEIRS);
	await startup();
	a.engine.clearPushedBaselineForId(a.id);
	(a.reg as any).takenIn.clear(); // what a restart forgets
	expect(await a.engine.keepFileEdit(a.id)).toBeNull();
	expect(copies()).toEqual([]);
});

test("a note the server never had: opening it merges the file's edit, no copy", async () => {
	const { a, copies } = await two(L, MINE, THEIRS);
	const row = a.engine.syncState.get(PATH);
	Object.assign(row, {
		hash: 0,
		unbanked: "never_sent",
		crdtHead: undefined,
		serverHash: undefined,
	});
	delete row.version;
	delete row.seq;
	expect(a.engine.awaitsUpload(PATH)).toBe(true);
	expect(await a.engine.keepFileEdit(a.id)).toBe(MINE);
	expect(await a.reg.projectedText(a.id)).toBe(MINE);
	expect(copies()).toEqual([]);
});

const five = (three: string) => L.replace("three\n", three);
for (const [what, mine, theirs] of [
	["a word on a line they took out and put back", five("three MINE\n"), [five(""), `${L}six\n`]],
	[
		"a moved line they took out and put back",
		"one\ntwo\nfour\nthree\nfive\n",
		[five(""), `${L}six\n`],
	],
	["a line they typed again", five("three MINE\n"), [five("\n"), L.replace("one", "one X")]],
] as const)
	for (const first of ["row", "update", "parts"] as const)
		test(`startup took the edit in, then the ${first}: ${what}`, async () => {
			const t = await two(L, mine, theirs[0]);
			await t.startup();
			if (first === "parts") await t.update();
			await t.b.save(PATH, theirs[1]);
			await waitFor(() => t.a.text() === theirs[1], "sent");
			if (first !== "row") await t.update();
			await t.a.row(theirs[1], "s2", 2);
			await t.meet();
			const lines = t.a.text().split("\n");
			const whole =
				lines.includes(what.includes("moved") ? "three" : "three MINE") &&
				lines.filter((l) => l === "three").length <= 1;
			expect(whole || t.copies().some((c) => c === mine)).toBe(true);
			expect(t.copies().length).toBeLessThanOrEqual(1);
			expect(t.a.disk.get(PATH)).toBe(t.a.text());
		});

for (const route of ["a room frame", "a pushed update"])
	test(`${route} is recorded as the server sent it`, async () => {
		const mine = five("");
		const t = await two(L, mine, five(""));
		await t.startup();
		const { edits } = (t.a.reg as any).earlyEdits;
		const update = Y.encodeStateAsUpdate(t.a.server);
		const { receive } = (t.a.reg as any).earlyEdits;
		const got: Uint8Array[] = [];
		(t.a.reg as any).earlyEdits.receive = function (id: string, raw: Uint8Array) {
			got.push(raw);
			receive.call(this, id, raw);
		};
		expect(edits.size).toBe(1);
		// Both deleted the line, so the doc has nothing new to tell.
		if (route === "a pushed update") await t.update();
		else await t.a.reg.receive(t.a.id, t.a.updateFrame(update));
		expect(got).toEqual([update]);
	});

test("the update comes in two parts: the second is checked too", async () => {
	const t = await two(MOVED.base, MOVED.mine, MOVED.base.replace("ocean", "ocean x"));
	await t.startup();
	await t.update();
	expect(t.copies()).toEqual([]);
	await t.b.save(PATH, MOVED.theirs.replace("ocean", "ocean x"));
	await waitFor(() => t.a.text().includes("theirs1"), "second part sent");
	await t.update();
	await t.meet();
	expect(t.copies().length).toBe(1);
	expect(t.copies()[0]).toContain("- zipper mine1");
});

test("an edit the doc took in before a restart is copied, not merged unchecked", async () => {
	const t = await two(MOVED.base, MOVED.mine, MOVED.theirs);
	await t.startup();
	await t.a.restart();
	await t.a.row(MOVED.theirs, "s2", 2);
	await t.meet();
	expect(t.copies()).toEqual([MOVED.mine]);
});

test("caught up: an edit another device then changes gets no copy", async () => {
	const t = await two(L, MINE, L);
	await t.startup();
	await t.meet();
	t.a.reg.markCaughtUp((id) => t.a.engine.serverChanged(id));
	await waitFor(() => t.a.text() === MINE, "sent");
	await t.b.engine.applyPushedNoteUpdate(t.b.id, Y.encodeStateAsUpdate(t.a.server), "h");
	await t.b.save(PATH, MINE.replace("MINE", "changed"));
	await waitFor(() => t.a.text().includes("changed"), "their edit of it sent");
	await t.update();
	await tick(40);
	expect(t.a.disk.get(PATH)).toContain("one changed");
	expect(t.copies()).toEqual([]);
});

test("both sides add one line, and the doc took it in before a restart: a copy", async () => {
	const [mine, theirs] = [`${MINE}same\n`, `${THEIRS}same\n`];
	const t = await two(L, mine, theirs);
	await t.startup();
	await t.a.restart();
	await t.a.row(theirs, "s2", 2);
	await t.meet();
	expect(t.copies()).toEqual([mine]);
});

test("a catch-up that ends after the connection is lost clears nothing", async () => {
	const t = await two(L, MINE, THEIRS);
	await t.startup();
	t.a.reg.markCaughtUp(() => false);
	expect((t.a.reg as any).earlyEdits.edits.size).toBe(1);
});

for (const live of [false, true])
	test(`saved before the editor is live, ${live ? "then live" : "then closed"}: sent and recorded`, async () => {
		const { a, meet } = await two(L, L, THEIRS);
		await meet();
		const vault = a.app.vault;
		const read = vault.cachedRead;
		let answer = () => {};
		const { open, end } = openEditors(a as any);
		vault.cachedRead = (f: any) => {
			vault.cachedRead = read;
			return new Promise<string>((r) => {
				answer = () => void read(f).then(r);
			});
		};
		const pane = open(PATH);
		pane.type(pane.text().length, "typed\n");
		pane.save();
		await tick(20);
		if (live) answer();
		else pane.close();
		const want = `${THEIRS}typed\n`;
		await waitFor(() => a.server.getText("content").toJSON() === want, "sent");
		await tick(20);
		expect(a.disk.get(PATH)).toBe(want);
		expect(a.engine.needsColdReconcile(PATH, want)).toBe(false);
		expect(a.engine.openingEditors.size).toBe(0);
		if (live) pane.close();
		end();
	});

test("a save seen while the editor was not live yet is looked at again", async () => {
	const { a } = await two(L, MINE, THEIRS);
	const looked: string[] = [];
	a.live.isBound = () => true;
	a.reg.applyLocalEdit = () => new Promise<null>(() => {}); // still being taken in
	void a.engine.keepFileEdit(a.id);
	a.engine.handleModify(a.app.vault.getFileByPath(PATH));
	await tick(5);
	expect(a.engine.needsColdReconcile(PATH, MINE)).toBe(true); // not taken for synced
	a.engine.handleModify = (f: { path: string }) => looked.push(f.path);
	a.engine.editorSettled(a.id);
	a.engine.editorSettled(a.id);
	expect(looked).toEqual([PATH]);
});

/** `a` is connected and has caught up, and `b`'s change is not there yet. */
async function caughtUp() {
	const t = await two(MOVED.base, MOVED.base, MOVED.theirs);
	t.a.connect(true);
	t.a.reg.markCaughtUp(() => false);
	return t;
}

test("caught up, a file edit and an update at once: one copy, and none for what comes later", async () => {
	const t = await caughtUp();
	t.a.disk.set(PATH, MOVED.mine);
	await t.update();
	await tick(40);
	expect(t.copies()).toEqual([MOVED.mine]);
	expect((t.a.reg as any).earlyEdits.edits.size).toBe(0);
});

test("caught up, a file edit of another line and an update: nothing left to check", async () => {
	const t = await two(L, L, THEIRS);
	t.a.connect(true);
	t.a.reg.markCaughtUp(() => false);
	t.a.disk.set(PATH, MINE);
	await t.update();
	await tick(40);
	expect(t.a.disk.get(PATH)).toBe(BOTH);
	expect(t.copies()).toEqual([]);
	expect((t.a.reg as any).earlyEdits.edits.size).toBe(0);
});

test("caught up, a save after the row: one copy, not a mix", async () => {
	const t = await two(MOVED.base, MOVED.base, MOVED.theirs);
	await t.a.row(MOVED.theirs, "s2", 2); // its update is still to come
	(t.a.reg as any).connected = true;
	t.a.reg.markCaughtUp(() => true);
	t.a.disk.set(PATH, MOVED.mine);
	await t.a.reg.applyLocalEdit(t.a.id, MOVED.mine);
	await t.update();
	await tick(40);
	expect(t.copies()).toEqual([MOVED.mine]);
});

for (const waits of [false, true])
	test(`caught up with a startup edit whose note ${waits ? "still waits" : "waits for nothing"}`, async () => {
		const t = await two(MOVED.base, MOVED.mine, MOVED.theirs);
		await t.startup();
		(t.a.reg as any).connected = true;
		t.a.reg.markCaughtUp(() => waits);
		expect((t.a.reg as any).earlyEdits.edits.size).toBe(waits ? 1 : 0);
		if (!waits) return;
		await t.update();
		expect(t.copies()).toEqual([MOVED.mine]);
	});

test("a mix that cannot be copied is not written over the file", async () => {
	const t = await two(MOVED.base, MOVED.mine, MOVED.theirs);
	await t.startup();
	const { writeDriftConflictCopy } = t.a.engine;
	t.a.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	await t.update().catch(() => {});
	await tick(40);
	expect(t.a.disk.get(PATH)).toBe(MOVED.mine);
	t.a.engine.writeDriftConflictCopy = writeDriftConflictCopy;
	await t.a.row(MOVED.theirs, "s2", 2);
	await t.meet();
	expect([...t.a.disk.values()].filter((x) => x === MOVED.mine).length).toBe(1);
});

test("offline again: an edit is checked again", async () => {
	const t = await caughtUp();
	t.a.connect(false);
	t.a.disk.set(PATH, MOVED.mine);
	await t.a.reg.applyLocalEdit(t.a.id, MOVED.mine);
	await t.update();
	await tick(40);
	expect(t.copies()).toEqual([MOVED.mine]);
});

for (const free of ["freeStored", "closeDoc"] as const)
	test(`${free} during a save: the edit still lands, and only then the doc goes`, async () => {
		const { a, meet } = await two(L, L, L);
		await meet();
		(a.reg as any).enrolledIds.delete(a.id);
		// The save waits for a write of the doc that is still running.
		let written = () => {};
		const entry = (a.reg as any).entries.get(a.id);
		entry.pendingFlush = new Promise<void>((r) => {
			written = r;
		});
		a.disk.set(PATH, MINE);
		const saved = a.reg.applyLocalEdit(a.id, MINE, undefined, async () => {
			await tick(10);
			return MINE;
		});
		await tick(5);
		entry.pendingFlush = null;
		written();
		await tick(5); // it reads the file again now
		a.reg[free](a.id);
		expect(a.reg.hasDoc(a.id)).toBe(true);
		expect(await saved).toBe(MINE);
		if (free === "freeStored") expect(a.reg.hasDoc(a.id)).toBe(false);
		expect(await a.reg.projectedText(a.id)).toBe(MINE);
	});

test("a doc that is being loaded is not freed under whoever asked for it", async () => {
	const { a } = await two(L, L, L);
	a.reg.freeStored(a.id);
	expect(a.reg.hasDoc(a.id)).toBe(false);
	const text = a.reg.projectedText(a.id);
	a.reg.freeStored(a.id);
	expect(await text).toBe(L);
});

test.each(["mine", "theirs"])("both sides set one property, %s wins: one copy", async (winner) => {
	const fm = (due: string) => `---\ndue: ${due}\n---\n${L}`;
	const t = await two(fm("1"), fm("2"), fm("3"), async (d) => {
		// Yjs keeps the value of the higher client id.
		(await d.reg.getDoc(d.id)).clientID = winner === "mine" ? 1 : 2 ** 32 - 1;
	});
	(await t.a.reg.getDoc(t.a.id)).clientID = 1000;
	await t.startup();
	await t.update();
	await t.meet();
	const [won, lost] = winner === "mine" ? [fm("2"), fm("3")] : [fm("3"), fm("2")];
	expect(t.a.disk.get(PATH)).toBe(won);
	expect(t.copies()).toEqual([lost]);
});

/** `merge3` is clean here, but has "p1" twice: both sides moved it. */
const P = ["p0 summer zipper", "p1 needle zipper", "p2 ladder ocean", "p3 summer ocean"];
const lines = (...l: (string | undefined)[]) => l.map((x) => `- ${x}\n`).join("");
const DOUBT = {
	base: lines(...P),
	mine: lines(P[0], P[2], P[3], `${P[1]} <A3>`),
	theirs: lines(P[0], P[2], P[1], P[3]),
};

test("a merge in doubt is refused by every place that merges", async () => {
	const { a, meet, copies } = await two(DOUBT.base, DOUBT.base, DOUBT.theirs);
	await meet();
	expect(a.disk.get(PATH)).toBe(DOUBT.theirs);
	const { base, mine, theirs } = DOUBT;
	expect(await a.reg.mergeLocalEditFromBase(a.id, base, theirs, mine)).toBeNull();
	expect(decideLoadedReconcile(mine, theirs, base)).toEqual({ kind: "conflict" });

	const file = a.app.vault.getFileByPath(PATH);
	await a.reg.setMergeBase(a.id, base);
	a.engine.baseStore = { get: () => ({ content: base }) };
	expect(await a.engine.keepUnpushedEditOnMove(PATH, PATH, file, theirs, mine)).toBeNull();
	expect(copies()).toEqual([mine]);

	await a.reg.applyLocalEdit(a.id, mine);
	expect(a.text()).toBe(theirs);

	// No copy can be written: the clean merge, not a fuzzy patch.
	const forced = await a.reg.mergeLocalEditFromBase(a.id, base, theirs, mine, true);
	expect(forced).toBe(merge3(base, mine, theirs).text);
});

test("no copy can be written, one emoji changed on both sides: the forced merge has one of the two", async () => {
	const of = (e: string) => `mood ${e} today\n`;
	for (const theirs of ["🨁", "", "🨀"]) {
		const { a, meet } = await two(of("😀"), of("😀"), of(theirs));
		await meet();
		await a.reg.mergeLocalEditFromBase(a.id, of("😀"), of(theirs), of("😁"), true);
		expect([theirs, [of("😁"), of(theirs)].includes(a.text())]).toEqual([theirs, true]);
	}
});

test("the editor's question leaves alone what others settle", async () => {
	const { a, startup } = await two(L, MINE, THEIRS);
	const took: string[] = [];
	const take = a.reg.applyLocalEdit.bind(a.reg);
	a.reg.applyLocalEdit = async (...args: any[]) => {
		took.push(args[1]);
		return (take as any)(...args);
	};
	const { hadHistory } = a.reg;
	a.reg.hadHistory = async () => false; // the first load merges the file
	expect(await a.engine.keepFileEdit(a.id)).toBeNull();
	a.reg.hadHistory = hadHistory;

	const { isLoadUndecided } = a.engine;
	a.engine.isLoadUndecided = () => true; // two texts still to be stored
	expect(await a.engine.keepFileEdit(a.id)).toBeNull();
	a.engine.isLoadUndecided = isLoadUndecided;

	a.engine.recordCrdtBaseline = () => {};
	await startup();
	expect(took).toEqual([MINE]);
	expect(await a.engine.keepFileEdit(a.id)).toBeNull(); // the doc has it
	expect(took).toEqual([MINE]);
});

test("a row does not leave the edit in the file once the note is open", async () => {
	const { a } = await two(L, MINE, THEIRS);
	const merges = () => a.engine.mergesWithRow(PATH, a.id, MINE, THEIRS);
	expect(await merges()).toBe(true);
	a.live.isBound = () => true;
	expect(await merges()).toBe(false);
});

test("a row leaves an edit in the file only when the doc's part of it is checked", async () => {
	const { a, startup } = await two(L, MINE, THEIRS);
	const merges = () => a.engine.mergesWithRow(PATH, a.id, MINE, THEIRS);
	a.engine.recordCrdtBaseline = () => {};
	await startup();
	expect(await merges()).toBe(true);
	(a.reg as any).takenIn.clear(); // taken in by an earlier session
	expect(await merges()).toBe(false);
});

for (const end of ["commit", "teardown"])
	test(`an early edit is forgotten at ${end}`, async () => {
		const { a, startup } = await two(L, MINE, THEIRS);
		const early = () => (a.reg as any).earlyEdits.edits.size;
		await startup();
		expect(early()).toBe(1);
		if (end === "commit") a.engine.freeMergedDoc(a.id);
		else await a.reg.destroyAll();
		expect(early()).toBe(0);
	});

test("deleted elsewhere while the edit is only in the file: it gets a copy", async () => {
	const { a } = await two(L, MINE, THEIRS);
	expect(await a.engine.shouldKeepDriftCopy(PATH, MINE, a.id)).toBe(true);
});

test("new rows do not make a waiting edit wait longer", async () => {
	const { a, copies } = await two(L, MINE, THEIRS);
	let now = 0;
	const timers: { at: number; fn: () => void }[] = [];
	a.engine.time = {
		now: () => now,
		setTimeout: (fn: () => void, ms: number) => timers.push({ at: now + ms, fn }),
		clearTimeout: (id: number) => {
			if (timers[id - 1]) (timers[id - 1] as { fn: () => void }).fn = () => {};
		},
	};
	for (let minute = 0; minute < 4; minute++) {
		await a.row(a.text(), `s${minute + 2}`, minute + 2);
		now += 60_000;
		for (const t of timers) if (t.at <= now) t.fn();
		for (const t of timers) if (t.at <= now) t.fn = () => {};
		await tick(30);
	}
	expect(copies()).toEqual([MINE]);
});

test("a text already in a copy does not grow another copy into the same", async () => {
	const { a, copies } = await two(L, MINE, THEIRS);
	const more = `${MINE}six\n`;
	for (const text of [more, MINE.replace("two", "2"), MINE, more])
		expect(await a.engine.keepConflictCopy(PATH, text)).toBe(true);
	expect(new Set(copies()).size).toBe(copies().length);
});

/** `keepFileEdit` still merges the file's edit when its editor is gone (a rename
 *  binds a new one). A save then is not in the doc: recorded, it cleared the merge
 *  base, and the merge took the other device's words out. */
for (const [when, readMs] of [
	["before the save", 3],
	["while the save is read", 12],
] as const)
	test(`the editor that asked is gone ${when}: the other device's words stay`, async () => {
		const path = "dir/a.md";
		const server = makeServer(`gone${readMs}`, { [path]: "# Trip\n\nBook the train.\n" });
		const d = await movingDevice(server, (what) => (what === "read" ? readMs : 3));
		await d.connect(false);
		const note = [...server.notes.values()][0]!;
		server.edit(note, 0, " THEIRS");
		d.live.isBound = () => true;
		d.save(path, "# Trip\n\nBook the train. MINE\n", false);
		await d.reg.applyRemoteUpdate(note.id, Y.encodeStateAsUpdate(note.doc));
		const typed = "# Trip\n\nBook the train. MINE\nTYPED\n";
		if (when === "while the save is read") d.save(path, typed);
		const kept = d.engine.keepFileEdit(note.id);
		if (when === "before the save") {
			d.engine.editorSettled(note.id);
			d.save(path, typed);
		}
		await kept;
		const text = await d.reg.projectedText(note.id);
		await d.end();
		expect(text).toContain("THEIRS");
		expect(text).toContain("MINE");
	});
