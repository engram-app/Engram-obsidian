/**
 * The check for an unsent edit on disk, which runs before every remote merge
 * (`MergeGuard`), must not itself lose, double or misplace text, or leave the
 * note behind. Review of #831.
 */
import { expect, mock, spyOn, test } from "bun:test";
import * as Y from "yjs";
import { MAX_CRDT_NOTE_BYTES } from "../src/sync";
import { BASE, device, MINE, OFF, PATH, REMOTE, THEIRS, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

type Device = Awaited<ReturnType<typeof device>>;
const copies = (d: Device) => [...d.disk.keys()].filter((p) => p !== PATH);

/** Handshake again, as a reconnect or a heal does. */
async function handshake(d: Device) {
	d.reg.reset(d.id);
	d.reg.enroll(d.id, "test");
	await tick(40);
}

/** An update that cannot integrate yet: the one before it was lost. */
async function applyGapped(d: Device) {
	d.server.getText("content").insert(0, "lost ");
	const missed = Y.encodeStateVector(d.server);
	d.server.getText("content").insert(5, "late ");
	await d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server, missed));
}

test("an edit after one taken in without a write is no conflict", async () => {
	const d = await device();
	d.disk.set(PATH, `${BASE} a`);
	await applyGapped(d);
	await d.save(PATH, `${BASE} a b`);
	await tick(40);

	expect(d.disk.get(PATH)).toBe(`${BASE} a b`);
	expect(copies(d)).toEqual([]);
});

test("undoing an edit taken in without a write is an edit", async () => {
	const d = await device();
	d.connect(true);
	d.disk.set(PATH, `${BASE} a`);
	await applyGapped(d);
	await d.save(PATH, BASE);
	await tick(40);

	expect(await d.reg.projectedText(d.id)).toBe(BASE);
	expect(d.disk.get(PATH)).toBe(BASE);
});

test("a handshake that brings nothing does not touch an oversized edit", async () => {
	const d = await device();
	d.connect(true);
	d.disk.set(PATH, "x".repeat(MAX_CRDT_NOTE_BYTES + 1));
	for (let i = 0; i < 3; i++) await handshake(d);

	expect(copies(d)).toEqual([]);
});

test("a local edit already copied is not merged in after a newer row", async () => {
	const d = await device();
	d.connect(true);
	d.remoteOverlap();
	d.disk.set(PATH, MINE);
	await d.row(THEIRS, "s2", 2);
	// A lagged echo of the old text restages the convergence before it commits.
	await d.row(BASE, "s3", 3);
	await tick(80);

	expect(d.disk.get(PATH)).toBe(THEIRS);
	expect(copies(d).map((p) => d.disk.get(p))).toEqual([MINE]);
	expect(d.text()).toBe(THEIRS);
});

test("refused server state is asked for again", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.disk.set(PATH, BASE + OFF);
	const [ingest, copy] = [d.reg.applyLocalEdit, d.engine.writeDriftConflictCopy];
	const fail = mock(async () => {
		d.reg.applyLocalEdit = ingest;
		throw new Error("disk full");
	});
	d.reg.applyLocalEdit = fail;
	const converge = spyOn(d.engine, "socketConverge");
	d.engine.writeDriftConflictCopy = async () => {
		d.engine.writeDriftConflictCopy = copy;
		throw new Error("disk full");
	};
	d.reg.enroll(d.id, "test");
	await waitFor(() => (d.disk.get(PATH) ?? "").includes(REMOTE), "the note catches up");
	await tick(40);

	expect(fail).toHaveBeenCalledTimes(1);
	expect(converge).toHaveBeenCalledWith(PATH, d.id, "kept_disk_edit");
	expect(d.disk.get(PATH)).toBe(REMOTE + BASE + OFF);
	expect(d.text()).toBe(REMOTE + BASE + OFF);
});

test("refusing server state still answers the server's request", async () => {
	const d = await device();
	d.connect(false);
	await d.save(PATH, `${BASE} sent`);
	await tick(40);
	// Handed to a socket that was already dead: in the doc, not on the server.
	const sent = d.reg.docs.get(d.id)?.provider as unknown as { buffer: unknown[] };
	sent.buffer.length = 0;
	d.remote();
	d.engine.captureDiskDrift = async () => false;
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(60);

	expect(d.text()).toBe(`${REMOTE + BASE} sent`);
});

test("a body typed offline into a properties-only note survives", async () => {
	const fm = "---\na: 1\n---\n";
	const d = await device(fm);
	d.connect(true);
	d.server.getText("content").insert(0, "remote body\n");
	d.disk.set(PATH, `${fm}typed offline\n`);
	await handshake(d);

	expect(d.disk.get(PATH)).toContain("typed offline");
	expect(d.disk.get(PATH)).toContain("remote body");
});

test("text typed offline into a note another device emptied survives", async () => {
	const d = await device();
	d.connect(true);
	d.server.getText("content").delete(0, BASE.length);
	await handshake(d);
	expect(d.disk.get(PATH)).toBe("");
	d.disk.set(PATH, "typed offline\n");
	d.server.getText("content").insert(0, "remote body\n");
	await handshake(d);

	await waitFor(() => d.text().includes("typed offline"), "the edit is sent");

	expect(d.disk.get(PATH)).toBe(d.text());
	expect(d.text()).toContain("remote body");
	expect(copies(d)).toEqual([]);
});

test("a burst of room frames looks at the file once, not once each", async () => {
	const d = await device();
	const frames: string[] = [];
	const send = d.server;
	send.on("update", (u: Uint8Array) => frames.push(d.updateFrame(u)));
	for (let i = 0; i < 50; i++) d.server.getText("content").insert(0, `${i} `);
	const capture = d.engine.captureDiskDrift.bind(d.engine);
	const looks = mock(capture);
	d.engine.captureDiskDrift = looks;
	d.disk.set(PATH, BASE + OFF);
	await Promise.all(frames.map((f) => d.reg.receive(d.id, f, 0)));
	await tick(40);

	expect(looks).toHaveBeenCalledTimes(1);
	expect(d.disk.get(PATH)).toBe(d.text() + OFF);
});

test("a doc freed right after a merge reopens with its latest merge base", async () => {
	const d = await device();
	const ours = "ours\n";
	await d.reg.applyLocalEdit(d.id, ours);
	const e = d.reg.docs.get(d.id);
	d.reg.setMergeBase(d.id, "older\n");
	d.reg.setMergeBase(d.id, ours);
	// biome-ignore lint/complexity/useLiteralKeys: the eviction, without its idle check
	const freed = d.reg["destroy"](d.id, false);
	await d.reg.getDoc(d.id);
	await freed;

	expect(d.reg.docs.get(d.id)).not.toBe(e);
	expect(d.reg.docs.get(d.id)?.mergeBase).toBe(ours);
});

test("a frame that arrives after a teardown is not dropped with the old ones", async () => {
	const d = await device();
	let open = () => {};
	const gate = new Promise<void>((r) => {
		open = r;
	});
	const capture = d.engine.captureDiskDrift.bind(d.engine);
	d.engine.captureDiskDrift = async (id: string) => {
		await gate;
		return capture(id);
	};
	const frames: string[] = [];
	d.server.on("update", (u: Uint8Array) => frames.push(d.updateFrame(u)));
	d.server.getText("content").insert(0, "one ");
	d.server.getText("content").insert(0, "two ");
	const before = d.reg.receive(d.id, frames[0] as string, 0).then(
		() => "merged",
		() => "dropped",
	);
	await tick(5);
	await d.reg.destroyAll();
	const after = d.reg.receive(d.id, frames[1] as string, 0);
	open();

	expect(await before).toBe("dropped");
	await after;
});

test("a note deleted while its edit is taken in leaves no copy", async () => {
	const d = await device();
	d.connect(true);
	d.disk.set(PATH, BASE + OFF);
	const ingest = d.reg.applyLocalEdit.bind(d.reg);
	d.reg.applyLocalEdit = async (...args) => {
		d.disk.delete(PATH);
		await d.reg.removeDoc(d.id, 9, PATH);
		return ingest(...args);
	};
	d.remote();
	d.reg.enroll(d.id, "test");
	await tick(60);

	expect([...d.disk.keys()]).toEqual([]);
});

/** `fn` runs while the check reads the file. */
function duringRead(d: Device, fn: () => void) {
	const vault = d.engine.app.vault;
	const read = vault.cachedRead;
	vault.cachedRead = async (f: unknown) => {
		vault.cachedRead = read;
		fn();
		await tick(5);
		return read(f);
	};
}

function framesOf(d: Device): string[] {
	const frames: string[] = [];
	d.server.on("update", (u: Uint8Array) => frames.push(d.updateFrame(u)));
	return frames;
}

test("a file read that never returns does not stop the note's later room frames", async () => {
	const d = await device();
	const frames = framesOf(d);
	for (const w of ["one ", "two ", "three "]) d.server.getText("content").insert(0, w);
	d.disk.set(PATH, BASE + OFF);
	const vault = d.engine.app.vault;
	const read = vault.cachedRead;
	let answer = (_: string) => {};
	vault.cachedRead = () => {
		vault.cachedRead = read;
		return new Promise<string>((r) => {
			answer = r;
		});
	};
	// The lane's 30 s stall limit, without the wait.
	const stall: (() => void)[] = [];
	const { time } = d.engine;
	const set = time.setTimeout.bind(time);
	time.setTimeout = (fn: () => void, ms: number) =>
		ms === 30_000 ? stall.push(fn) : set(fn, ms);
	const merged = frames.slice(0, 2).map((f) => d.reg.receive(d.id, f, 0));
	await tick(20);
	expect(d.disk.get(PATH)).toBe(BASE + OFF);
	stall[0]?.();
	merged.push(d.reg.receive(d.id, frames[2] as string, 0));
	await Promise.all(merged); // the stalled turn's frames too, in order
	await tick(40);
	expect(d.disk.get(PATH)).toBe(d.text() + OFF);

	answer(BASE + OFF); // the hung read ends after all
	await tick(40);
	expect(await d.reg.projectedText(d.id)).toBe(d.text() + OFF);
	expect(d.disk.get(PATH)).toBe(d.text() + OFF);
	expect(copies(d)).toEqual([]);
});

test("a deleted note keeps no room frame waiting on a hung read", async () => {
	const d = await device();
	const frames = framesOf(d);
	d.remote();
	d.engine.app.vault.cachedRead = () => new Promise(() => {});
	const dropped = d.reg.receive(d.id, frames[0] as string, 0).then(
		() => "merged",
		() => "dropped",
	);
	await tick(5);
	await d.reg.removeDoc(d.id, 9, PATH);

	expect(await Promise.race([dropped, tick(50)])).toBe("dropped");
});

test("a row cleared to be sent again stays cleared after an update that cannot integrate", async () => {
	const d = await device();
	d.connect(true);
	d.engine.clearPushedBaselineForId(d.id);
	await applyGapped(d);

	expect(d.engine.syncState.get(PATH).unbanked).toBe(true);
});

test("an unsent edit survives a rename while the file is read", async () => {
	const d = await device();
	d.connect(true);
	const frames = framesOf(d);
	d.disk.set(PATH, BASE + OFF);
	d.remote();
	const vault = d.engine.app.vault;
	duringRead(d, () => {
		const file = vault.getAbstractFileByPath(PATH);
		d.disk.set("n.md", d.disk.get(PATH) as string);
		d.disk.delete(PATH);
		file.path = "n.md";
		const find = vault.getAbstractFileByPath;
		vault.getAbstractFileByPath = vault.getFileByPath = (p: string) =>
			p === "n.md" ? file : find(p);
		void d.engine.handleRename(file, PATH).catch(() => {});
	});
	await d.reg.receive(d.id, frames[0] as string, 0);
	await tick(60);

	expect(await d.reg.projectedText(d.id)).toBe(REMOTE + BASE + OFF);
});
