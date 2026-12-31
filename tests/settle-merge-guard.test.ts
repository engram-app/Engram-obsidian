/**
 * Where the check before every remote merge (#831), the settle step of a note
 * two devices created (#804) and the wait for an editor's file (#836) meet: one
 * of them decides, never two.
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { setLiveBindingCoordinator } from "../src/crdt/live/live-binding";
import { seedContentInto } from "../src/crdt/note-seed";
import { toB64 } from "../src/crdt/wire";
import type { UndecidedEditor } from "../src/sync";
import { fnv1a } from "../src/sync";
import { fmVault } from "./helpers/first-sync-fm";
import { device, tick } from "./helpers/room-device";
import { stateEditor, useCoordinator } from "./helpers/state-editor";

const P = "Race/Guard.md";
const MINE = "# Raced\n\nplugin-content\n";

/** The server's note, and each later edit of it as its own update. */
function serverNote(text: string) {
	const doc = new Y.Doc();
	const body = doc.getText("content");
	seedContentInto(doc, body, text, false);
	const first = Y.encodeStateAsUpdate(doc);
	const edit = (line: string) => {
		const before = Y.encodeStateVector(doc);
		body.insert(body.length, line);
		return Y.encodeStateAsUpdate(doc, before);
	};
	return { first, edit };
}

test("restarted while undecided: their next edit goes in, the file waits, then one copy", async () => {
	const server = serverNote("# Raced\n\napi-content\n");
	const before = fmVault({ [P]: MINE }, Date.now() + 60_000);
	before.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	const id = before.ids.get(P) as string;
	await before.reg.applyRemoteUpdate(id, server.first).catch(() => {});
	await before.reg.destroyAll();

	const d = fmVault({ [P]: MINE }, 1_000, before.ids);
	d.engine.importSyncState(before.engine.exportSyncState());
	expect(d.engine.isLoadUndecided(id)).toBe(true);
	const keep = d.engine.writeDriftConflictCopy;
	d.engine.writeDriftConflictCopy = before.engine.writeDriftConflictCopy;
	await d.reg.applyRemoteUpdate(id, server.edit("api-later\n")).catch(() => {});
	expect(await d.reg.projectedText(id)).toBe("# Raced\n\napi-content\napi-later\n");
	expect(d.disk.get(P)).toBe(MINE);

	d.engine.writeDriftConflictCopy = keep;
	expect(await d.engine.settleUndecided(id)).toBe(true);
	expect(d.copies).toEqual([MINE]);
	expect(d.disk.get(P)).toBe("# Raced\n\napi-content\napi-later\n");
	await d.reg.destroyAll();
});

for (const by of ["their update's own write", "a write asked for directly"]) {
	test(`their next edit comes while the note is being settled: the file gets it (${by}, #971)`, async () => {
		const server = serverNote("# Raced\n\napi-content\n");
		const d = fmVault({ [P]: MINE }, Date.now() + 60_000);
		const id = d.ids.get(P) as string;
		const keep = d.engine.writeDriftConflictCopy;
		d.engine.writeDriftConflictCopy = async () => {
			throw new Error("disk full");
		};
		await d.reg.applyRemoteUpdate(id, server.first).catch(() => {});
		d.engine.writeDriftConflictCopy = keep;
		expect(d.engine.isLoadUndecided(id)).toBe(true);

		// The write that settles it has its text, and the disk is slow.
		const write = d.app.vault.modify;
		let land = () => {};
		const slow = new Promise<void>((done) => {
			land = done;
		});
		let writing = false;
		d.app.vault.modify = async (f: any, text: string) => {
			writing = true;
			await slow;
			return write(f, text);
		};
		const settled = d.engine.settleUndecided(id);
		while (!writing) await tick(1);
		if (by !== "their update's own write") (d.reg as any).queueFlush = () => {};
		const theirs = d.reg.applyRemoteUpdate(id, server.edit("api-later\n"));
		await tick(5);
		const asked =
			by === "their update's own write"
				? theirs
				: d.engine.flushFromCrdt(P, await d.reg.projectedText(id));
		land();
		expect(await settled).toBe(true);
		expect(await asked).not.toBe(false);
		expect(d.copies).toEqual([MINE]);
		expect(d.disk.get(P)).toBe("# Raced\n\napi-content\napi-later\n");
		await d.reg.destroyAll();
		d.engine.destroy();
	});
}

test("a save and their next edit land while the note is being settled: the older text is not written (#971)", async () => {
	const server = serverNote("# Raced\n\napi-content\n");
	const d = fmVault({ [P]: MINE }, Date.now() + 60_000);
	const id = d.ids.get(P) as string;
	const keep = d.engine.writeDriftConflictCopy;
	d.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	await d.reg.applyRemoteUpdate(id, server.first).catch(() => {});
	d.engine.writeDriftConflictCopy = keep;
	expect(d.engine.isLoadUndecided(id)).toBe(true);

	// Their edit's own write has come and gone: only the one that settles is left.
	(d.reg as any).queueFlush = () => {};
	const { resolveDriftOnLoad, replaceIfStill } = d.engine;
	let resolved = 0;
	d.engine.resolveDriftOnLoad = async (...args: unknown[]) => {
		const out = await resolveDriftOnLoad.apply(d.engine, args);
		if (++resolved === 1) await d.reg.applyRemoteUpdate(id, server.edit("api-later\n"));
		return out;
	};
	const SAVED = `${MINE}saved meanwhile\n`;
	let writes = 0;
	d.engine.replaceIfStill = (...args: unknown[]) => {
		if (++writes === 1) d.disk.set(P, SAVED);
		return replaceIfStill.apply(d.engine, args);
	};
	expect(await d.engine.settleUndecided(id)).toBe(true);
	expect(writes).toBeGreaterThan(1);
	expect(d.disk.get(P)).toBe("# Raced\n\napi-content\napi-later\n");
	expect(d.copies.join("\n")).toContain(SAVED);
	await d.reg.destroyAll();
	d.engine.destroy();
});

test("the first load could not be written: their next edit does not delete their first text", async () => {
	const d = fmVault({ [P]: MINE }, 1_000);
	const id = d.ids.get(P) as string;
	d.engine.importSyncState({ [P]: { hash: fnv1a("# Raced\n\nolder\n"), crdtHead: "h" } });
	const server = serverNote("# Raced\n\napi-content\n");
	const write = d.app.vault.modify;
	d.app.vault.modify = async () => {
		throw new Error("EBUSY");
	};
	await d.reg.applyRemoteUpdate(id, server.first).catch(() => {});
	expect(d.disk.get(P)).toBe(MINE);
	d.app.vault.modify = write;

	await d.reg.applyRemoteUpdate(id, server.edit("api-later\n")).catch(() => {});
	expect(await d.reg.projectedText(id)).toBe("# Raced\n\napi-content\napi-later\n");
	expect(d.disk.get(P)).toBe("# Raced\n\napi-content\napi-later\n");
	expect(new Set(d.copies)).toEqual(new Set([MINE]));
	await d.reg.destroyAll();
});

test("a push already past its gate when the note becomes undecided takes nothing in", async () => {
	const d = fmVault({ [P]: MINE }, Date.now() + 60_000);
	const id = d.ids.get(P) as string;
	d.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	await d.reg.applyRemoteUpdate(id, serverNote("# Raced\n\napi-content\n").first).catch(() => {});
	expect(d.engine.isLoadUndecided(id)).toBe(true);
	expect(await d.reg.applyLocalEdit(id, `${MINE}more\n`)).toBeNull();
	expect(await d.reg.projectedText(id)).toBe("# Raced\n\napi-content\n");
	await d.reg.destroyAll();
});

test("the server's text is loaded after a push that read the file already, not under it", async () => {
	const base = "one\ntwo\nthree\n";
	const d = fmVault({ [P]: `${base}mine\n` });
	const id = d.ids.get(P) as string;
	d.engine.importSyncState({ [P]: { hash: fnv1a(base), crdtHead: "h" } });
	const doc = new Y.Doc();
	seedContentInto(doc, doc.getText("content"), base, false);
	doc.getText("content").insert(0, "theirs\n");
	const b64 = toB64(Y.encodeStateAsUpdate(doc));
	d.engine.setCrdtPorts({ docState: async () => ({ b64, head: "h2", gen: 0 }) });
	d.engine.rememberDiscoveryBase(P, base);
	// The push holds the file's text and has not reached the doc yet.
	const ingest = d.reg.applyLocalEdit.bind(d.reg);
	let go = () => {};
	const reached = new Promise<void>((entered) => {
		d.reg.applyLocalEdit = async (...a) => {
			entered();
			await new Promise<void>((r) => {
				go = r;
			});
			return ingest(...a);
		};
	});
	const push = d.engine.pushFile(d.files.get(P), true);
	await reached;
	d.reg.applyLocalEdit = ingest;
	const load = d.engine.loadServerState(id);
	await Promise.race([load, tick(300)]); // all the time it needs to go first
	go();
	await Promise.all([push, load]);
	await tick(30);
	const text = await d.reg.projectedText(id);
	expect(text).toBe(`theirs\n${base}mine\n`);
	expect(d.disk.get(P)).toBe(text);
	await d.reg.destroyAll();
});

test("an edit too big to merge is copied once, by the merge check or by catch-up", async () => {
	const d = await device();
	d.engine.stageAndConverge = () => {};
	const big = `${"x".repeat(5 * 1024 * 1024)}\n`;
	d.disk.set("a.md", big);
	expect(await d.engine.captureDiskDrift(d.id)).toBe(true);
	await tick(5); // the next copy would get another name
	await d.row("their text", "s2", 2);
	const copies = [...d.disk].filter(([p]) => p.includes("conflict"));
	expect(copies.map(([, text]) => text === big)).toEqual([true]);
});

test("an editor that gets its file late does not go live on an undecided note", async () => {
	const doc = new Y.Doc();
	const text = doc.getText("content");
	seedContentInto(doc, text, "their text\n", false);
	const waiting: UndecidedEditor[] = [];
	useCoordinator(text, {
		resolveId: () => "id",
		isLoadUndecided: () => true,
		openUndecided: (_id, editor) => {
			waiting.push(editor);
			return () => {};
		},
	});
	const ed = stateEditor({ path: P, data: null });
	const binding = ed.start();
	await tick(5);
	expect(waiting).toHaveLength(0);

	ed.load("my text\n");
	await tick(5);
	expect(ed.shown()).toBe("my text\n");
	expect(text.toJSON()).toBe("their text\n");
	expect(waiting.map((w) => w.read())).toEqual(["my text\n"]);

	waiting[0]?.show("their text\n");
	expect(ed.shown()).toBe("their text\n");
	ed.type(11, "typed\n");
	expect(text.toJSON()).toBe("their text\ntyped\n");
	binding.destroy();
	setLiveBindingCoordinator(null);
});
