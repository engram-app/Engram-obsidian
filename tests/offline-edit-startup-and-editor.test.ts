/**
 * An edit that is only in a closed note's file, while the server's change of the
 * note is on its way (#835): what startup and an opened editor do to it.
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { reconcileColdStart } from "../src/sync";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

/** `a` is offline and its file has `mine`; `b` sent `theirs`. */
async function two(base: string, mine: string, theirs: string) {
	const a = await device(base);
	const b = await device(base, { peer: a });
	a.connect(false);
	b.connect(true);
	a.disk.set(PATH, mine);
	await b.save(PATH, theirs);
	await waitFor(() => a.text() === theirs, "sent");
	const meet = async () => {
		a.connect(true);
		a.reg.enroll(a.id, "test");
		await tick(150);
	};
	/** The startup check of main.ts. */
	const startup = () =>
		reconcileColdStart(
			{
				path: PATH,
				noteId: a.id,
				diskContent: mine,
				reread: async () => a.disk.get(PATH) as string,
			},
			a.reg,
			() => {},
		);
	const update = () => a.engine.applyPushedNoteUpdate(a.id, Y.encodeStateAsUpdate(a.server), "h");
	const copies = () => [...a.disk].filter(([p]) => p !== PATH).map(([, t]) => t);
	return { a, b, meet, startup, update, copies };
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
	const { a, update } = await two(MOVED.base, MOVED.mine, MOVED.theirs);
	const { open, end } = openEditors(a as any);
	const pane = open(PATH);
	pane.type(pane.text().length, "typed\n");
	pane.save();
	await update();
	await waitFor(() => pane.isLive(), "bound");
	await tick(40);
	expect(pane.text().split("typed").length).toBe(2);
	pane.close();
	end();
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
	(t.a.reg as any).earlyEdits.clear(); // what a restart forgets
	(t.a.reg as any).takenIn.clear();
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
