/**
 * Engram-obsidian#818: a note's doc can lose an edit the sync row still calls
 * "taken in" (a failed IndexedDB write, an evicted store). A server
 * confirmation then proves nothing about the edit. No text may be lost, and a
 * lost store alone must not make copies.
 */
import { expect, test } from "bun:test";
import { fnv1a } from "../src/sync";
import { PATH, START, settle, setup } from "./helpers/one-note-two-devices";

type Note = any;
const want = `${START} T1. T2.`;
const texts = (n: Note): string[] => [...n.disk.values()];
const row = (n: Note) => n.engine.exportSyncState()[PATH];
const removeBy = async (n: Note, route: string) => {
	if (route !== "manifest") return n.remoteDelete(route);
	n.engine.seedEmptyFolders = async () => {};
	return n.engine.reconcileFromManifest({ notes: [], attachments: [], folders: [] });
};
const load = async (n: Note) => {
	await n.docText();
	await settle();
};

/** T1 is on the server. T2 is folded at startup or pushed, its frame is lost,
 *  the doc's store loses it, and the app restarts. */
async function lost(what: "store" | "doc" | "all", by: "fold" | "push" = "fold"): Promise<Note> {
	const n: Note = await setup();
	n.append(" T1.");
	await n.push();
	await settle();
	if (what !== "store") await n.stopSaving(what);
	n.net.mode = "lost";
	n.append(" T2.");
	if (by === "fold") await n.coldEdit();
	else await n.push();
	expect(row(n)).toMatchObject({ hash: fnv1a(want), unconfirmed: true });
	return n.restart({ loseStore: what === "store" });
}

for (const what of ["store", "doc", "all"] as const) {
	for (const by of ["fold", "push"] as const) {
		for (const route of ["row", "live", "manifest"] as const) {
			test(`${what} lost after a ${by}, doc loaded, ${route} delete: the text is kept`, async () => {
				const n = await lost(what, by);
				n.net.mode = "refused";
				await load(n);
				await removeBy(n, route);
				expect(n.disk.has(PATH)).toBe(false);
				expect(texts(n)).toEqual([want]);
				expect(n.serverText()).toBe(`${START} T1.`);
			});
			test(`${what} lost after a ${by}, rejoin, ${route} delete: the text is kept`, async () => {
				const n = await lost(what, by);
				await n.rejoin();
				const onServer = n.serverText() === want;
				await removeBy(n, route);
				expect(n.disk.has(PATH)).toBe(false);
				if (!onServer) expect(texts(n)).toEqual([want]);
			});
		}
		test(`${what} lost after a ${by}, server state loads, no delete: the text is kept`, async () => {
			const n = await lost(what, by);
			n.net.mode = "up";
			await n.serverSync();
			expect(texts(n)).toContain(want);
		});
		test(`${what} lost after a ${by}, another device edits: both texts survive`, async () => {
			const n = await lost(what, by);
			n.net.mode = "up";
			await load(n);
			await n.remoteEdit("R ");
			// An empty doc cannot use one edit: the engine asks for the whole doc.
			if (what === "store") await n.serverSync();
			await n.push();
			await settle();
			expect(n.disk.get(PATH)).toContain("R ");
			expect(texts(n).some((t) => t.includes("T2."))).toBe(true);
			expect(n.serverText()).toContain("R ");
			if (what !== "store") {
				expect(texts(n)).toEqual([`R ${want}`]); // merged, no copy
				expect(n.serverText()).toBe(`R ${want}`);
			}
		});
	}
}

test("a lost store with nothing unconfirmed: no copy, disk and server unchanged", async () => {
	let n: Note = await setup();
	n.append(" T1.");
	await n.push();
	await settle();
	expect(row(n).unconfirmed).toBeUndefined();
	n = await n.restart({ loseStore: true });
	await n.serverSync();
	await n.rejoin();
	expect(texts(n)).toEqual([`${START} T1.`]);
	expect(n.serverText()).toBe(`${START} T1.`);
	expect(row(n).unconfirmed).toBeUndefined();
});

test("typed past the last save, then a restart: the doc is ahead, not lost", async () => {
	let n: Note = await setup();
	n.append(" T1.");
	await n.push();
	await settle();
	n.net.mode = "lost";
	const doc = await n.registry.getDoc(n.map.get(PATH));
	doc.getText("content").insert(0, "typed ");
	await settle();
	expect(row(n).unconfirmed).toBe(true);
	n = await n.restart();
	await load(n);
	expect(row(n)).toMatchObject({ hash: fnv1a(`${START} T1.`), unconfirmed: true });
	await n.rejoin();
	expect(n.serverText()).toBe(`typed ${START} T1.`);
	expect(n.copies()).toEqual([]);
	expect(row(n).unconfirmed).toBeUndefined();
});

test("10,000 notes lose their store at once: no copies, no overwrite, only marked docs load", async () => {
	const first: Note = await lost("store");
	const rows: Record<string, any> = first.engine.exportSyncState();
	first.map.batch(() => {
		for (let i = 0; i < 10_000; i++) {
			const path = `old/${i}.md`;
			first.disk.set(path, `body ${i}`);
			first.map.set(path, `old-id-${i}`);
			rows[path] = { hash: fnv1a(`body ${i}`), crdtHead: "h", version: 1, seq: i + 1 };
		}
	});
	first.engine.importSyncState(rows);
	const loads: string[] = [];
	const reg = first.registry;
	const ensure = reg.ensureEntrySync.bind(reg);
	reg.ensureEntrySync = (id: string) => {
		if (!reg.entries.has(id)) loads.push(id);
		return ensure(id);
	};
	await first.rejoin();
	expect(loads.filter((id) => id.startsWith("old-id-"))).toEqual([]);
	for (let i = 0; i < 10_000; i++) {
		if (first.disk.get(`old/${i}.md`) !== `body ${i}`) throw new Error(`old/${i}.md changed`);
	}
	expect([...first.disk.keys()].filter((p: string) => p.startsWith("old/")).length).toBe(10_000);
	expect(texts(first).some((t) => t.includes("T2."))).toBe(true);
}, 60_000);

for (const route of ["row", "live", "manifest"] as const) {
	test(`a doc with no stored server mark settles once its edits are stored, ${route} delete: no copy`, async () => {
		let n: Note = await setup();
		await settle();
		const e = n.registry.entries.get(n.map.get(PATH));
		await n.registry.flushAcked();
		await e.persistence.del(e.ackedKey);
		e.persistence.set = async () => {};
		n = await n.restart({ forgetMarks: true, dropField: true });
		await load(n);
		n.append(" T1.");
		await n.push();
		n.append(" T2.");
		await n.push();
		await settle();
		expect(n.serverText()).toBe(want);
		expect(row(n).unconfirmed).toBeUndefined();
		await removeBy(n, route);
		expect(texts(n)).toEqual([]);
	});
}

test("the loaded doc is itself unconfirmed and lost a later edit: a remote edit keeps both", async () => {
	let n: Note = await setup();
	n.net.mode = "lost";
	n.append(" T1.");
	await n.coldEdit();
	await n.stopSaving("all");
	n.append(" T2.");
	await n.coldEdit();
	n = await n.restart();
	n.net.mode = "up";
	await n.remoteEdit("R ");
	expect(texts(n)).toEqual([`R ${want}`]);
});

test("a doc ahead of disk with no record of what it took: the typed text is never reverted", async () => {
	let n: Note = await setup();
	n.append(" T1.");
	await n.push();
	await settle();
	n.net.mode = "lost";
	const id = n.map.get(PATH);
	(await n.registry.getDoc(id)).getText("content").insert(0, "typed ");
	await settle();
	await n.registry.entries.get(id).persistence.del("merge-base");
	n = await n.restart();
	await load(n);
	await n.rejoin();
	await n.coldEdit();
	await settle();
	expect(await n.docText()).toBe(`typed ${START} T1.`);
	expect(n.serverText()).toBe(`typed ${START} T1.`);
	expect(texts(n)).toContain(`${START} T1.`);
});

for (const what of ["store", "doc", "all"] as const) {
	test(`${what} lost, the server's newer row is served again and again: one copy at most`, async () => {
		const n = await lost(what);
		n.net.mode = "refused"; // the room that would settle it is not up yet
		const theirs = `REMOTE ${START} T1.`;
		for (let pass = 1; pass <= 4; pass++) {
			await n.row(theirs, "h7", 7);
			await load(n);
			await n.sweep();
			await settle();
		}
		expect(n.copies().length).toBeLessThanOrEqual(1);
		expect(texts(n).some((t) => t.includes("T2."))).toBe(true);
		n.net.mode = "up";
		await n.remoteEdit("REMOTE ");
		await n.serverSync();
		await n.rejoin();
		expect(n.disk.get(PATH)).toContain("REMOTE ");
		expect(n.serverText()).toBe(n.disk.get(PATH));
		expect(n.copies().length).toBeLessThanOrEqual(1);
		expect(texts(n).filter((t) => t.includes("T2."))).toHaveLength(1);
	});
}

test("a cold fold that waits while the server's text lands does not revert it", async () => {
	const n = await lost("store");
	const theirs = `REMOTE ${START}`;
	await n.srvReplace(theirs);
	n.net.mode = "up";
	// The server's text takes the note's lane first. The fold has read the file
	// and waits; the load keeps the edit in a copy and writes over the file.
	const landing = n.serverSync();
	await Promise.resolve();
	await Promise.all([landing, n.coldEdit()]);
	await settle();
	expect({ doc: await n.docText(), server: n.serverText() }).toEqual({
		doc: theirs,
		server: theirs,
	});
	expect(texts(n).sort()).toEqual([theirs, want].sort());
});

test("a catch-up row and a live update race on a slow disk: one copy", async () => {
	const n = await lost("store");
	const theirs = `REMOTE ${START}`;
	await n.srvReplace(theirs);
	n.net.mode = "up";
	const create = n.app.vault.create;
	let row: Promise<unknown> | null = null;
	n.app.vault.create = async (p: string, c: string) => {
		row ??= n.row(theirs, "h7", 7); // arrives while the first copy is written
		await settle(20);
		return create(p, c);
	};
	await n.serverSync();
	await row;
	await settle();
	expect(row).not.toBeNull();
	expect(texts(n).sort()).toEqual([theirs, want].sort());
});

test("a copy is reused only while it holds the same text", async () => {
	const n: Note = await setup();
	const copy = (text: string) => n.engine.writeDriftConflictCopy(PATH, text);
	const first = await copy("a");
	await settle(3); // copies are named to the millisecond
	expect(await Promise.all([copy("a"), copy("a")])).toEqual([first, first]);
	await settle(3);
	const second = await copy("b");
	expect(second).not.toBe(first);
	n.disk.set(second, "the user changed it");
	await settle(3);
	const third = await copy("b");
	expect([n.disk.get(first), n.disk.get(second), n.disk.get(third)]).toEqual([
		"a",
		"the user changed it",
		"b",
	]);
	n.disk.delete(third);
	await settle(3);
	expect(n.disk.get(await copy("b"))).toBe("b");
});
