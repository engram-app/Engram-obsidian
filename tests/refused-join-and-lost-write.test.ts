import { expect, test } from "bun:test";
import * as Y from "yjs";
import { setLiveBindingCoordinator } from "../src/crdt/live/live-binding";
import { PATH as NOTE, START, settle, setup } from "./helpers/one-note-two-devices";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";

test("topic refused, sync: works: the file gets the server's text", async () => {
	const n: any = await setup("h1"); // START is "ticks start"
	const id = n.map.get(NOTE);
	const other = new Y.Doc();
	Y.applyUpdate(other, await n.docState());
	n.net.mode = "refused";
	n.registry.setConnected(false);
	n.engine.setCrdtManager(null); // main.ts setCrdtRefused
	const t = other.getText("content");
	t.insert(t.length, " A"); // made while this device was offline
	const frames: Uint8Array[] = [];
	other.on("update", (u: Uint8Array) => frames.push(u));
	other.transact(() => {
		t.delete(6, 5);
		t.insert(6, "finish");
	});
	for (const f of frames) await n.engine.applyPushedNoteUpdate(id, f, "h2");
	await n.engine.handleStreamEvent({
		event_type: "upsert",
		kind: "note",
		path: NOTE,
		id,
		content: "ticks finish A",
		content_hash: "h2",
		version: 2,
		seq: 2,
	});
	await settle();
	expect([...n.disk.values()]).toEqual(["ticks finish A"]);
});

test("doc lost its last write, restart, note opened: the file's edit stays", async () => {
	const old = "one\ntwo\nthree\nfour\nfive\n";
	const a: any = await device(old);
	await tick(20);
	await a.reg.flushAcked();
	a.connect(false);
	const e = a.reg.entries.get(a.id);
	e.doc.off("update", e.persistence._storeUpdate); // the store takes no more writes
	a.disk.set(PATH, old.replace("one", "one MINE"));
	await a.startup();
	await tick(20);
	await a.restart();
	a.reg.takenIn.clear();
	const { open, end } = openEditors(a);
	const pane = open(PATH);
	await tick(80);
	pane.type(pane.text().length, "typed\n");
	await tick(20);
	pane.save();
	await tick(60);
	pane.close();
	await tick(60);
	end();
	expect([...a.disk.values()].join("\n")).toContain("one MINE");
});

test("killed while typing ahead of the autosave: no copy", async () => {
	let n: any = await setup();
	n.net.mode = "refused";
	const t = (await n.registry.getDoc(n.map.get(NOTE))).getText("content");
	t.insert(t.length, " typed");
	n.disk.set(NOTE, `${START} typed`); // the autosave
	t.insert(t.length, " more"); // the next keys, before the save is recorded
	await n.engine.recordLiveBoundBaseline(n.app.vault.getFileByPath(NOTE));
	await settle();
	n = await n.restart();
	await n.docText();
	await settle();
	await n.rejoin();
	await n.push();
	await settle();
	expect(n.copies()).toEqual([]);
});

test("edits taken in before the first join do not use up the catch-up attempts", async () => {
	const n: any = await setup();
	n.net.mode = "refused";
	n.registry.setConnected(false);
	n.engine.setCrdtPorts({
		catchupSince: async () => {
			throw new Error("not joined");
		},
	});
	n.engine.loadQueue([
		{ path: "big.md", action: "upsert", kind: "note", mtime: 1, timestamp: 1 },
	]);
	for (let i = 0; i < 3; i++) {
		n.append(` e${i}`);
		await n.coldEdit();
		await settle(20);
	}
	expect(n.engine.catchupPending).toBe(true);
});

// Refused as main.ts does it: the engine and the editors let go of the docs.
function refusable(d: any, ed: any, panes: any[]) {
	return (refused: boolean) => {
		d.connect(!refused);
		d.engine.setCrdtManager(refused ? null : d.reg);
		setLiveBindingCoordinator(refused ? null : ed.views);
		for (const p of panes) p.poke();
	};
}

const OLD = "one\ntwo\nthree\nfour\nfive\n";
const upsert = (d: any, content: string, seq: number) =>
	d.engine.handleStreamEvent({
		event_type: "upsert",
		kind: "note",
		path: PATH,
		id: d.id,
		content,
		content_hash: `s${seq}`,
		version: seq,
		seq,
	});

for (const opened of ["before", "while refused"])
	test(`topic refused, note opened ${opened}: outside edit and typing stay in the file, and sync after a join`, async () => {
		const d: any = await device(OLD);
		const ed = openEditors(d);
		d.connect(true);
		await tick(20);
		const panes: any[] = [];
		const refuse = refusable(d, ed, panes);
		if (opened === "before") panes.push(ed.open(PATH));
		await tick(40);
		refuse(true);
		await tick(20);
		d.disk.set(PATH, OLD.replace("two", "two OUTSIDE"));
		if (opened === "before") panes[0].fileChanged();
		else panes.push(ed.open(PATH));
		await tick(40);
		const p = panes[0];
		expect(p.isLive()).toBe(false);
		expect(p.text()).toContain("OUTSIDE");
		p.type(p.text().length, "TYPED\n");
		p.save();
		await tick(60);
		expect(d.disk.get(PATH)).toBe(`${OLD.replace("two", "two OUTSIDE")}TYPED\n`);
		refuse(false);
		await tick(20);
		d.reg.enroll(d.id, "test");
		await tick(150);
		p.save();
		await tick(60);
		p.close();
		await tick(60);
		ed.end();
		const all = [...d.disk.values()].join("\n");
		for (const w of ["OUTSIDE", "TYPED"]) {
			expect(all).toContain(w);
			expect(d.disk.get(PATH).split(w)).toHaveLength(2);
			expect(d.text().split(w)).toHaveLength(2);
		}
	});

test("server text written while refused is in the note once after a join, open or edited", async () => {
	for (const open of [true, false]) {
		const d: any = await device(OLD);
		const ed = openEditors(d);
		d.connect(true);
		await tick(20);
		const panes: any[] = [];
		const refuse = refusable(d, ed, panes);
		refuse(true);
		d.server.getText("content").insert(3, " THEIRS");
		await upsert(d, OLD.replace("one", "one THEIRS"), 2);
		await tick(40);
		expect(d.disk.get(PATH)).toBe(OLD.replace("one", "one THEIRS"));
		if (open) panes.push(ed.open(PATH));
		await tick(20);
		refuse(false);
		if (!open) {
			await d.save(PATH, `${d.disk.get(PATH)}MINE\n`);
		}
		await tick(20);
		d.reg.enroll(d.id, "test");
		await tick(200);
		if (open) {
			panes[0].save();
			panes[0].close();
		}
		await tick(60);
		ed.end();
		const want = OLD.replace("one", "one THEIRS");
		if (open) {
			expect([...d.disk.values(), d.text()]).toEqual([want, want]);
			continue;
		}
		// Edited before the doc caught up: the edit may be in a copy (1.48.0 too).
		expect(d.text().split("THEIRS")).toHaveLength(2);
		expect([...d.disk.values()].join("\n").split("MINE")).toHaveLength(2);
	}
});

/** A note open in an editor while the server refuses the crdt: topic, wired as
 *  `setCrdtRefused` does it. `join` is what main.ts runs on the next join. */
async function refusedWithOpenNote() {
	const d: any = await device(OLD);
	const ed = openEditors(d);
	d.connect(true);
	d.engine.selfHealSince = Date.now();
	await tick(20);
	const pane = ed.open(PATH);
	await tick(40);
	d.engine.setCrdtManager(null);
	setLiveBindingCoordinator(null);
	pane.poke();
	d.connect(false);
	await tick(20);
	const join = async () => {
		d.engine.setCrdtManager(d.reg);
		setLiveBindingCoordinator(ed.views as any);
		pane.poke();
		d.engine.reopenRoomsOnRejoin([d.id]);
		d.connect(true);
		await tick(30);
		d.engine.retryHeldLocalEdits();
		await d.engine.flushQueue();
		await d.engine.selfHealSweep();
		await tick(200);
	};
	return { d, ed, pane, join };
}

test("typed while refused, note closed, the 5 minute poll runs: a later join sends it", async () => {
	const { d, ed, pane, join } = await refusedWithOpenNote();
	pane.type(pane.text().length, "TYPED\n");
	d.app.vault.getFileByPath(PATH).stat.mtime = Date.now();
	pane.close();
	await tick(60);
	await d.engine.selfHealSweep(); // main.ts startSyncInterval
	await tick(10);
	await join();
	ed.end();
	expect(d.disk.get(PATH)).toContain("TYPED");
	expect(d.text()).toContain("TYPED");
});
