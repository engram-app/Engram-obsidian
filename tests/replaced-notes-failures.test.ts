/**
 * What happens to an older text that could not be saved, and to one the first
 * load never asked about (the review of Engram-obsidian#878). The server's text
 * must reach no other device changed, and the old text must stay somewhere.
 */
import { afterEach, expect, test } from "bun:test";
import * as Y from "yjs";
import { seedContentInto } from "../src/crdt/note-seed";
import { toB64 } from "../src/crdt/wire";
import { REPLACED_NOTES_FOLDER } from "../src/replaced-notes-path";
import { fmVault } from "./helpers/first-sync-fm";
import { openEditors } from "./helpers/open-editor";
import { roomReplies } from "./helpers/room-device";

const PATH = "Work/Plan.md";
const OLD = "# Plan\n\nold local text\n";
const NEW = "# Plan\n\nnew server text\n";
const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));
const live: any[] = [];
afterEach(() => {
	for (const d of live.splice(0)) d.engine.destroy();
});

function world(ctime = 1_000) {
	const d: any = fmVault({ [PATH]: OLD }, ctime);
	live.push(d);
	const id = d.ids.get(PATH);
	const server = new Y.Doc();
	const text = server.getText("content");
	seedContentInto(server, text, NEW, false);
	const state = () => Y.encodeStateAsUpdate(server);
	const disk = { full: false };
	const create = d.app.vault.create;
	d.app.vault.create = async (p: string, t: string) => {
		if (disk.full) throw new Error("ENOSPC");
		return create(p, t);
	};
	d.reg.setConnected(true);
	const docState = async () => ({ b64: toB64(state()), gen: 0, head: "h1" });
	d.engine.readServerDocState = docState;
	d.engine.socketConverge = async () => {};
	d.engine.setCrdtPorts({
		live: () => true,
		docState,
		create: async () => ({ docId: id, seeded: false, genesisOutcome: "occupied" }),
	});
	return {
		d,
		disk,
		arrives: () => d.engine.applyPushedNoteUpdate(id, state(), "h", 0).catch(() => {}),
		catchUp: (seq = 1) =>
			d.engine.applyChange({
				kind: "upsert",
				id,
				path: PATH,
				title: "Plan",
				content: text.toString(),
				content_hash: `s${seq}`,
				version: seq,
				seq,
				folder: "Work",
				tags: [],
				deleted: false,
				mtime: 0,
				updated_at: "",
			}),
		peerEdit: () => text.insert(text.length, "peer line\n"),
		serverText: () => {
			for (const f of d.sent.splice(0)) roomReplies(server, f);
			return text.toString();
		},
		// The old text, wherever it was kept.
		written: () => [...d.disk.values()].some((t: any) => t.includes("written while unlinked")),
		kept: () => [...d.disk].filter(([p]: any) => p !== PATH).some(([, t]: any) => t === OLD),
	};
}

test("R1 a failed save: the background sweep does not send the old text over the server's", async () => {
	const w = world();
	w.disk.full = true;
	await w.arrives();
	await settle();
	w.disk.full = false;
	await w.d.engine.pushModifiedFiles();
	await settle(200);
	expect(w.serverText()).toBe(NEW);
	expect(w.kept() || w.d.disk.get(PATH) === OLD).toBe(true);
});
test("R2 a failed save: the next catch-up saves it, and a later server edit loses nothing", async () => {
	const w = world();
	w.disk.full = true;
	await w.arrives();
	await settle();
	w.disk.full = false;
	await w.catchUp();
	await settle();
	w.peerEdit();
	await w.arrives();
	await settle();
	expect(w.d.disk.get(PATH)).toBe(`${NEW}peer line\n`);
	expect(w.kept()).toBe(true);
});
test("R3 a failed save: opening the note does not drop the old text", async () => {
	const w = world();
	w.disk.full = true;
	await w.arrives();
	await settle();
	w.disk.full = false;
	const { open, end } = openEditors(w.d);
	const pane = open(PATH);
	await settle();
	pane.save();
	pane.close();
	await settle();
	end();
	expect(w.kept() || w.d.disk.get(PATH) === OLD).toBe(true);
});
async function switchedAwayAndBack(ctime?: number) {
	const w = world(ctime);
	w.d.disk.set(PATH, NEW);
	await w.arrives();
	await settle();
	await w.d.engine.resetForVaultChange();
	w.d.map.set(PATH, w.d.ids.get(PATH));
	w.d.disk.set(PATH, `${NEW}written while unlinked\n`);
	return w;
}
test("R4 the doc store outlived the rows: catch-up, then a server edit", async () => {
	const w = await switchedAwayAndBack();
	await w.catchUp();
	await settle();
	w.peerEdit();
	await w.arrives();
	await settle();
	expect(w.written()).toBe(true);
});
test("R5 the doc store outlived the rows: opening the note", async () => {
	const w = await switchedAwayAndBack();
	const { open, end } = openEditors(w.d);
	const pane = open(PATH);
	await settle();
	pane.save();
	pane.close();
	await settle();
	end();
	expect(w.written()).toBe(true);
});
test("R6 the saved copy was deleted before the note's own write went through", async () => {
	const w = world();
	const modify = w.d.app.vault.modify;
	w.d.app.vault.modify = async () => {
		throw new Error("locked");
	};
	await w.arrives();
	await settle();
	for (const p of [...w.d.disk.keys()])
		if (p.startsWith(REPLACED_NOTES_FOLDER)) w.d.disk.delete(p);
	w.d.app.vault.modify = modify;
	await w.d.engine.flushFromCrdt(PATH, NEW);
	await settle();
	expect(w.d.disk.get(PATH)).toBe(NEW);
	expect(w.kept()).toBe(true);
});

test("a failed save with the note open: the editor waits, nothing old is sent", async () => {
	const w = world();
	const { open, end } = openEditors(w.d);
	const pane = open(PATH);
	await settle();
	w.disk.full = true;
	await w.arrives();
	await settle(200);
	expect(pane.text()).toBe(OLD);
	expect(w.serverText()).toBe(NEW);
	w.disk.full = false;
	await w.d.engine.pushModifiedFiles(); // the sweep is the next to ask
	await settle(200);
	expect(pane.text()).toBe(NEW);
	pane.close();
	await settle();
	end();
	expect(w.kept()).toBe(true);
	expect(w.d.disk.get(PATH)).toBe(NEW);
	expect(w.serverText()).toBe(NEW);
});

test("a failed save: the retry uses the folder, and the mark ends", async () => {
	const w = world();
	w.disk.full = true;
	await w.arrives();
	await settle();
	const id = w.d.ids.get(PATH);
	expect(w.d.engine.isLoadUndecided(id)).toBe(true);
	w.disk.full = false;
	expect(await w.d.engine.settleUndecided(id)).toBe(true);
	expect(w.d.copies).toEqual([]);
	expect(w.kept()).toBe(true);
	expect(w.d.engine.isLoadUndecided(id)).toBe(false);
	expect(w.d.engine.syncState.get(PATH).oldText).toBeUndefined();
	expect(w.d.diskSynced(PATH).synced).toBe(true);
});

test("long names cut to the same start: each text gets its own file", async () => {
	const real = Date.now;
	const now = real();
	const names = ["a", "b", "c"].map((x) => `Work/${"n".repeat(240)}${x}.md`);
	const d: any = fmVault(Object.fromEntries(names.map((n) => [n, `${OLD}${n}`])), 1_000);
	live.push(d);
	Date.now = () => now;
	try {
		await Promise.all(names.map((n) => d.engine.saveReplaced(n, `${OLD}${n}`)));
	} finally {
		Date.now = real;
	}
	const kept = [...d.disk].filter(([p]: any) => p.startsWith(REPLACED_NOTES_FOLDER));
	expect(kept.map(([, t]: any) => t).sort()).toEqual(names.map((n) => `${OLD}${n}`));
});

test("the folders made for a copy are marked as ours", async () => {
	const at = "Projects/Node.md/Plan.md";
	const d: any = fmVault({ [at]: OLD }, 1_000);
	live.push(d);
	const mark = d.engine.files.mark.bind(d.engine.files);
	const marked: string[] = [];
	d.engine.files.mark = (p: string, what: string, ms: number) => {
		if (what === "engineCreated") marked.push(p);
		return mark(p, what, ms);
	};
	expect(await d.engine.saveReplaced(at, OLD)).toBe(true);
	expect(marked).toEqual([
		REPLACED_NOTES_FOLDER,
		`${REPLACED_NOTES_FOLDER}/Projects`,
		`${REPLACED_NOTES_FOLDER}/Projects/Node.md`,
	]);
});

test("many notes in one folder: the folder is listed once, not per note", async () => {
	const names = Array.from({ length: 200 }, (_, i) => `Big/Note ${i}.md`);
	const d: any = fmVault(Object.fromEntries(names.map((n) => [n, OLD])), 1_000);
	live.push(d);
	let lists = 0;
	const files = names.map((n) => d.files.get(n));
	for (const f of files)
		Object.defineProperty(f, "parent", {
			get: () => ({
				get children() {
					lists++;
					return files;
				},
			}),
		});
	for (const n of names) await d.engine.savedCopy(n, OLD);
	expect(lists).toBe(1);
});

const thisSession = () => Date.now() + 1_000; // e.g. the first sync just wrote the file
test("R4b as R4, the file was created in this session", async () => {
	const w = await switchedAwayAndBack(thisSession());
	await w.catchUp();
	await settle();
	w.peerEdit();
	await w.arrives();
	await settle();
	expect(w.written()).toBe(true);
});
test("R5b as R5, the file was created in this session", async () => {
	const w = await switchedAwayAndBack(thisSession());
	const { open, end } = openEditors(w.d);
	const pane = open(PATH);
	await settle();
	pane.save();
	pane.close();
	await settle();
	end();
	expect(w.written()).toBe(true);
});
test("R4c as R4b, no merge base, a server edit arrives first", async () => {
	const w = await switchedAwayAndBack(thisSession());
	w.d.reg.setMergeBase(w.d.ids.get(PATH), null);
	w.peerEdit();
	await w.arrives();
	await settle(200);
	expect(w.written()).toBe(true);
});
test("R7 renamed while the save fails: the mark follows the file", async () => {
	const w = world();
	const id = w.d.ids.get(PATH);
	const to = "Work/Moved.md";
	const create = w.d.app.vault.create;
	w.d.app.vault.create = async () => {
		const f = w.d.files.get(PATH);
		w.d.disk.set(to, OLD);
		w.d.disk.delete(PATH);
		w.d.files.delete(PATH);
		f.path = to;
		w.d.files.set(to, f);
		w.d.map.delete(PATH);
		w.d.map.set(to, id);
		w.d.app.vault.create = create;
		throw new Error("ENOSPC");
	};
	await w.arrives();
	await settle(200);
	await w.d.engine.pushModifiedFiles();
	await settle(200);
	expect(w.serverText()).toBe(NEW);
});
test("typing while this device's own create runs is not an older text", async () => {
	const { d } = await switchedAwayAndBack(thisSession());
	d.engine.beginCreate(PATH);
	expect(d.engine.isUnrecordedText(PATH, d.disk.get(PATH), NEW, false)).toBe(false);
	await d.engine.endCreate(PATH);
	expect(d.engine.isUnrecordedText(PATH, d.disk.get(PATH), NEW, false)).toBe(true);
});
/** The server's text lands while the editor is still being attached. */
async function arrivesDuringOpen(ms: number, ctime?: number) {
	const w = world(ctime);
	const { open, end } = openEditors(w.d);
	const pane = open(PATH);
	if (ms >= 0) await settle(ms);
	await w.arrives();
	await settle();
	const shown = pane.text();
	pane.close();
	await settle();
	end();
	return { shown, kept: w.kept() || w.d.copies.includes(OLD), disk: w.d.disk.get(PATH) };
}
for (const made of ["earlier", "this session"])
	test(`the server's text lands while the note is being opened, file made ${made}`, async () => {
		for (const ms of [-1, 0, 1, 2, 3, 5, 8, 12]) {
			const ctime = made === "earlier" ? undefined : thisSession();
			const got = await arrivesDuringOpen(ms, ctime);
			expect({ ms, ...got }).toEqual({ ms, shown: NEW, kept: true, disk: NEW });
		}
	});
