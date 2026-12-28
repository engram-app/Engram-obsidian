/**
 * An attachment download that fails during catch-up is tried again, also after
 * a restart, although the saved position has moved past its row
 * (Engram-obsidian#624). Bounded: one bad file neither blocks the others nor
 * is asked for again and again.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { RETRY_CAP } from "../src/issue-store";
import { REPLACED_NOTES_FOLDER } from "../src/replaced-notes-path";
import { attachmentDevice, bytesOf, httpError, row, SERVER } from "./helpers/attachment-device";

type Device = ReturnType<typeof attachmentDevice>;
const devices: Device[] = [];
const track = (d: Device): Device => {
	devices.push(d);
	return d;
};
const device = (...args: Parameters<typeof attachmentDevice>) => track(attachmentDevice(...args));
afterEach(() => {
	for (const d of devices.splice(0)) d.engine.destroy();
});
const BAD = "a/bad.png";
const GOOD = "a/good.png";
const asked = (d: Device, path: string) => d.gets.filter((p) => p === path).length;
const flush = () => new Promise((r) => setTimeout(r, 10));
/** The server's reply for an upload it still checks: it names a wait too. */
const verifyPending = () =>
	Object.assign(httpError(503, { code: "verify_pending" }), { headers: { "retry-after": "5" } });

describe("a failed download during catch-up", () => {
	test("is tried again once its wait ends, without a new catch-up", async () => {
		const d = device([row(BAD)]);
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		expect(d.saved.seq).toBe(1); // the position moved on
		expect(d.engine.issues.all()).toEqual([]); // one blip stays quiet
		d.refuse.clear();

		d.time.advance(5_000);
		await flush();
		expect(d.disk.get(BAD)).toEqual(SERVER);
		expect(d.saved.pulls).toEqual([]);
	});

	test("survives a restart", async () => {
		const d = device([row(BAD)]);
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();

		const next = track(d.restart());
		next.time.advance(5_000);
		await next.engine.catchUp();
		// The catch-up starts the downloads and does not wait: joins that run.
		await next.engine.drainPullRetries();
		expect(next.disk.get(BAD)).toEqual(SERVER);
		expect(next.saved.pulls).toEqual([]);
	});

	test("a file that always fails: the others arrive, it stops at the cap and is listed", async () => {
		const d = device([row(BAD), row(GOOD, { seq: 2 })]);
		d.refuse.set(BAD, httpError(500));
		await d.engine.catchUp();
		expect(d.disk.get(GOOD)).toEqual(SERVER);
		for (let i = 0; i < 12; i++) await d.retryDue();
		expect(asked(d, BAD)).toBe(RETRY_CAP);
		expect(asked(d, GOOD)).toBe(1);
		expect(d.engine.issues.get(BAD)).toMatchObject({ kind: "attachment", category: "server" });

		// One more try per start.
		const next = track(d.restart());
		next.refuse.set(BAD, httpError(500));
		for (let i = 0; i < 4; i++) await next.retryDue();
		expect(asked(next, BAD)).toBe(1);

		// And when the user asks. Its download, never an upload.
		next.refuse.clear();
		await next.engine.retryFailedNow();
		expect(next.disk.get(BAD)).toEqual(SERVER);
		expect(next.engine.issues.get(BAD)).toBeUndefined();
		expect(next.uploads).toEqual([]);
	});

	test("one failing retry does not hold up the next one", async () => {
		const d = device([row(BAD), row(GOOD, { seq: 2 })]);
		d.refuse.set(BAD, httpError(500));
		d.refuse.set(GOOD, httpError(500));
		await d.engine.catchUp();
		d.refuse.delete(GOOD);
		await d.retryDue();
		expect(d.disk.get(GOOD)).toEqual(SERVER);
	});

	test("a rate limit ends the pass and costs no try", async () => {
		const d = device([row(BAD), row(GOOD, { seq: 2 })]);
		d.refuse.set(BAD, httpError(429));
		d.refuse.set(GOOD, httpError(429));
		await d.engine.catchUp();
		const before = d.gets.length;
		await d.retryDue();
		expect(d.gets.length).toBe(before + 1);
		for (let i = 0; i < 10; i++) await d.retryDue();
		expect(d.engine.issues.all()).toEqual([]);
		d.refuse.clear();
		await d.retryDue();
		await d.retryDue();
		expect(d.disk.get(BAD)).toEqual(SERVER);
		expect(d.disk.get(GOOD)).toEqual(SERVER);
	});

	test("no connection ends the pass and costs no try", async () => {
		const d = device([row(BAD), row(GOOD, { seq: 2 })]);
		d.refuse.set(BAD, new Error("net::ERR_INTERNET_DISCONNECTED"));
		d.refuse.set(GOOD, new Error("net::ERR_INTERNET_DISCONNECTED"));
		await d.engine.catchUp();
		d.online = false;
		const before = d.gets.length;
		for (let i = 0; i < 10; i++) await d.retryDue();
		expect(d.gets.length).toBe(before + 1);
		expect(d.engine.issues.all()).toEqual([]);
		d.online = true;
		d.refuse.clear();
		d.time.advance(60_000); // the health check
		await flush();
		await d.retryDue();
		expect(d.disk.get(BAD)).toEqual(SERVER);
		expect(d.disk.get(GOOD)).toEqual(SERVER);
	});
});

describe("a waiting download is dropped", () => {
	const waiting = async () => {
		const d = device([row(BAD)]);
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		expect(d.saved.pulls.length).toBe(1);
		return d;
	};

	test("when the server no longer has the file", async () => {
		const d = await waiting();
		d.refuse.set(BAD, httpError(404));
		await d.retryDue();
		expect(d.saved.pulls).toEqual([]);
		expect(d.engine.issues.all()).toEqual([]);
	});

	test("when the feed deletes it", async () => {
		const d = await waiting();
		d.feed.push(row(BAD, { seq: 2, deleted: true }));
		await d.engine.catchUp();
		expect(d.saved.pulls).toEqual([]);
		expect(d.disk.has(BAD)).toBe(false);
	});

	test("when a newer version arrives", async () => {
		const d = await waiting();
		d.refuse.clear();
		d.feed.push(row(BAD, { seq: 2 }));
		await d.engine.catchUp();
		expect(d.disk.get(BAD)).toEqual(SERVER);
		expect(d.saved.pulls).toEqual([]);
	});

	test("when the user deletes the synced file: it does not come back", async () => {
		const d = device([row(BAD)], { [BAD]: bytesOf("old") });
		d.synced(BAD, bytesOf("old"));
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		const file = d.file(BAD);
		d.disk.delete(BAD);
		d.refuse.clear();
		await d.engine.handleDelete(file);
		await d.retryDue();
		expect(d.disk.has(BAD)).toBe(false);
	});

	test("when the feed deletes it while the retry downloads: it does not come back", async () => {
		const d = await waiting();
		d.refuse.clear();
		d.feed.push(row(BAD, { seq: 2, deleted: true }));
		d.onGet = async () => {
			d.onGet = async () => {};
			await d.engine.applySyncChange(d.feed[1]);
		};
		await d.retryDue();
		expect(d.disk.has(BAD)).toBe(false);
		expect(d.saved.pulls).toEqual([]);
	});

	test("when the vault changes", async () => {
		const d = await waiting();
		await d.engine.resetForVaultChange();
		d.refuse.clear();
		await d.retryDue();
		expect(d.disk.has(BAD)).toBe(false);
	});
});

describe("while a download waits", () => {
	const MINE = bytesOf("my own picture");

	test("the local file is not sent over the version not seen yet", async () => {
		const d = device([row(BAD)], { [BAD]: MINE });
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		expect(await d.engine.pushFile(d.file(BAD))).toBe(false);
		await d.engine.queue.enqueue({
			path: BAD,
			action: "upsert",
			kind: "attachment",
			mtime: 1,
			timestamp: 1,
		});
		await d.engine.flushQueue();
		expect(d.uploads).toEqual([]);

		d.refuse.clear();
		await d.retryDue();
		expect(d.disk.get(BAD)).toEqual(SERVER);
		expect([...d.disk.values()]).toContainEqual(MINE); // the saved copy
	});

	test("a forced send replaces the server's version and ends the wait", async () => {
		const d = device([row(BAD)], { [BAD]: MINE });
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		expect(await d.engine.pushFile(d.file(BAD), true)).toBe(true);
		d.refuse.clear();
		await d.retryDue();
		expect(d.uploads).toEqual([BAD]);
		expect(d.disk.get(BAD)).toEqual(MINE);
	});
});

/** A synced file, edited here while the download of a newer version is owed. */
describe("an edit made while a download waits", () => {
	const OLD = bytesOf("old");
	const EDIT = bytesOf("my unsent edit");
	const copies = (d: Device) =>
		[...d.disk].filter(([p]) => p.startsWith(REPLACED_NOTES_FOLDER)).map(([, b]) => b);
	const edit = async (d: Device, path: string, bytes = EDIT) => {
		d.time.advance(1_000);
		d.disk.set(path, bytes);
		const file = d.file(path)!;
		file.stat.mtime = d.time.now();
		d.engine.handleModify(file);
		d.time.advance(10);
		await flush();
	};
	const held = async () => {
		const d = device([row(BAD)], { [BAD]: OLD });
		d.synced(BAD, OLD);
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		await edit(d, BAD);
		expect(d.uploads).toEqual([]);
		// The sweep steps past the edit: from here only the end of the wait sends it.
		d.time.advance(1_000);
		await d.engine.selfHealSweep();
		return d;
	};
	const rename = async (d: Device, to: string) => {
		const bytes = d.disk.get(BAD)!;
		d.disk.delete(BAD);
		d.disk.set(to, bytes);
		await d.engine.handleRename(d.file(to), BAD);
		await flush();
	};

	for (const [name, error] of [
		["the server lost its bytes", httpError(410, { code: "blob_missing" })],
		["the server no longer has the file", httpError(404)],
	] as const)
		test(`is sent when ${name}`, async () => {
			const d = await held();
			d.refuse.set(BAD, error);
			await d.retryDue();
			await flush();
			expect(d.uploads).toEqual([BAD]);
			expect(d.disk.get(BAD)).toEqual(EDIT);
			expect(d.engine.issues.all()).toEqual([]);
		});

	test("is saved when the feed deletes the file", async () => {
		const d = await held();
		d.feed.push(row(BAD, { seq: 2, deleted: true }));
		await d.engine.catchUp();
		expect(d.disk.has(BAD)).toBe(false);
		expect(copies(d)).toEqual([EDIT]);
		expect(d.uploads).toEqual([]);
	});

	test("is saved when a live event deletes the file", async () => {
		const d = await held();
		await d.engine.handleStreamEvent({
			event_type: "delete",
			path: BAD,
			kind: "attachment",
			seq: 2,
		});
		expect(d.disk.has(BAD)).toBe(false);
		expect(copies(d)).toEqual([EDIT]);
		expect(d.engine.pullOwed(BAD)).toBe(false);
	});

	test("stays in place when the copy before a delete cannot be written", async () => {
		const d = await held();
		d.fail.create = (p) => p.startsWith(REPLACED_NOTES_FOLDER);
		d.feed.push(row(BAD, { seq: 2, deleted: true }));
		await d.engine.catchUp();
		expect(d.disk.get(BAD)).toEqual(EDIT);
	});

	test("is saved when the server's file list no longer has the file", async () => {
		const d = await held();
		await d.engine.reconcileFromManifest({ notes: [], attachments: [] });
		expect(d.disk.has(BAD)).toBe(false);
		expect(copies(d)).toEqual([EDIT]);
		expect(d.engine.pullOwed(BAD)).toBe(false);
	});

	test("a delete without an edit makes no copy", async () => {
		const d = device([row(BAD, { deleted: true })], { [BAD]: OLD });
		d.synced(BAD, OLD);
		await d.engine.catchUp();
		expect(d.disk.has(BAD)).toBe(false);
		expect(copies(d)).toEqual([]);
	});

	test("stays held after a rename, and the download follows to the new name", async () => {
		const d = await held();
		d.engine.api.renameAttachment = async () => ({});
		await rename(d, "a/new.png");
		await edit(d, "a/new.png", bytesOf("a later edit"));
		expect(d.uploads).toEqual([]);
		d.refuse.clear();
		await d.retryDue();
		expect(d.disk.get("a/new.png")).toEqual(SERVER);
		expect(copies(d)).toEqual([bytesOf("a later edit")]);
	});

	test("a rename the server refused deletes nothing there: both versions stay", async () => {
		const d = await held();
		const deleted: string[] = [];
		d.engine.api.renameAttachment = async () => {
			throw httpError(500);
		};
		d.engine.api.deleteAttachment = async (p: string) => {
			deleted.push(p);
		};
		await rename(d, "a/new.png");
		expect(deleted).toEqual([]);
		expect(d.uploads).toEqual(["a/new.png"]);
		d.refuse.clear();
		await d.retryDue();
		expect(d.disk.get(BAD)).toEqual(SERVER);
		expect(d.disk.get("a/new.png")).toEqual(EDIT);
	});

	test("a file listed as failed keeps its entry under the new name", async () => {
		const d = await held();
		for (let i = 0; i < 6; i++) await d.retryDue();
		expect(d.engine.issues.get(BAD)).toBeDefined();
		d.engine.api.renameAttachment = async () => ({});
		await rename(d, "a/new.png");
		expect(d.engine.issues.get(BAD)).toBeUndefined();
		expect(d.engine.issues.get("a/new.png")).toMatchObject({ path: "a/new.png" });
		d.refuse.clear();
		await d.engine.retryFailedNow();
		expect(d.engine.issues.all()).toEqual([]);
	});

	test("a missing file moves with its folder, and waits until the server knows", async () => {
		const d = device([row(BAD)]);
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		d.refuse.clear();
		d.engine.rekeyMoved(d.engine.descendantMoves("a", "b"));
		const touches = d.engine.folderOps.touches;
		d.engine.folderOps.touches = () => true; // the move is not sent yet
		const before = d.gets.length;
		await d.retryDue();
		expect(d.gets.length).toBe(before);
		d.engine.folderOps.touches = touches;
		await d.retryDue();
		expect(d.disk.get("b/bad.png")).toEqual(SERVER);
		expect(d.disk.has(BAD)).toBe(false);
	});

	test("ignoring the file and restoring it does not send it over the unseen version", async () => {
		const d = await held();
		d.engine.ignoredFiles.add(BAD);
		await d.retryDue();
		d.engine.ignoredFiles.remove(BAD);
		await edit(d, BAD, bytesOf("after the restore"));
		expect(d.uploads).toEqual([]);
		d.refuse.clear();
		await d.retryDue();
		expect(d.disk.get(BAD)).toEqual(SERVER);
		expect(copies(d)).toEqual([bytesOf("after the restore")]);
	});

	test("a queued upload behind it wakes nothing, and goes out when the wait ends", async () => {
		const d = await held();
		for (let i = 0; i < 6; i++) await d.retryDue();
		await d.engine.queue.enqueue({
			path: BAD,
			action: "upsert",
			kind: "attachment",
			mtime: 1,
			timestamp: 1,
			nextAttemptAt: d.time.now() + 1_000,
		});
		let flushes = 0;
		const real = d.engine.runFlushQueue.bind(d.engine);
		d.engine.runFlushQueue = () => {
			flushes++;
			return real();
		};
		await d.engine.flushQueue();
		for (let i = 0; i < 60; i++) {
			d.time.advance(5_000);
			await flush();
		}
		expect(flushes).toBeLessThan(3);

		d.refuse.set(BAD, httpError(404));
		await d.engine.retryFailedNow();
		await flush();
		expect(d.uploads).toEqual([BAD]); // once, not by both routes
		expect(d.engine.queue.size).toBe(0);
	});
});

describe("many or slow downloads", () => {
	test("an outage longer than the tries: the file still arrives, without a restart", async () => {
		const d = device([row(BAD)]);
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		for (let i = 0; i < 6; i++) await d.retryDue();
		expect(d.engine.issues.get(BAD)).toBeDefined();
		const before = asked(d, BAD);
		for (let i = 0; i < 24; i++) await d.retryDue(); // two hours
		expect(asked(d, BAD) - before).toBeLessThanOrEqual(3);
		d.refuse.clear();
		for (let i = 0; i < 13; i++) await d.retryDue();
		expect(d.disk.get(BAD)).toEqual(SERVER);
		expect(d.engine.issues.all()).toEqual([]);
	});

	test("downloads that hang after a restart hold up neither a new file nor the queue", async () => {
		const slow = [1, 2, 3].map((i) => row(`h/${i}.png`, { seq: i }));
		const d = device(slow);
		for (const r of slow) d.refuse.set(r.path, httpError(502));
		await d.engine.catchUp();
		const next = track(d.restart());
		next.onGet = (p) =>
			p.startsWith("h/")
				? new Promise<void>((r) => next.time.setTimeout(() => r(), 120_000))
				: Promise.resolve();
		await next.engine.catchUp();
		next.feed.push(row("new.png", { seq: 9 }));
		await next.engine.catchUp();
		expect(next.disk.get("new.png")).toEqual(SERVER);

		next.disk.set("mine.png", bytesOf("mine"));
		await next.engine.queue.enqueue({
			path: "mine.png",
			action: "upsert",
			kind: "attachment",
			mtime: 1,
			timestamp: 1,
		});
		void next.engine.retryFailedNow();
		await flush();
		expect(next.uploads).toEqual(["mine.png"]);
	});

	test("a row that arrives while an older retry downloads wins", async () => {
		const d = device([row(BAD)]);
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		d.refuse.clear();
		const NEWER = bytesOf("the newer picture");
		let landRetry = () => {};
		d.onGet = () => new Promise<void>((r) => (landRetry = r));
		d.time.advance(5_000);
		await flush(); // the retry waits for its download, of the older bytes
		d.engine.api.getAttachment = async (path: string) => {
			landRetry(); // the retry's answer comes while the row is applied
			await flush();
			expect(d.disk.has(BAD)).toBe(false);
			return { path, bytes: NEWER, content_hash: "newer" };
		};
		d.feed.push(row(BAD, { seq: 2 }));
		await d.engine.catchUp();
		await flush();
		expect(d.disk.get(BAD)).toEqual(NEWER);
		expect(d.engine.pullOwed(BAD)).toBe(false);
	});

	test("one Retry-After holds back every waiting file", async () => {
		const rows = Array.from({ length: 50 }, (_, i) => row(`r/${i}.png`, { seq: i + 1 }));
		const d = device(rows);
		const limited = Object.assign(httpError(429), { headers: { "retry-after": "300" } });
		for (const r of rows) d.refuse.set(r.path, limited);
		await d.engine.catchUp();
		const before = d.gets.length;
		for (let s = 0; s < 600; s += 5) {
			d.time.advance(5_000);
			await flush();
		}
		expect(d.gets.length - before).toBeLessThan(4);
	});

	test("a rate limit without Retry-After backs off", async () => {
		const d = device([row(BAD)]);
		d.refuse.set(BAD, httpError(429));
		await d.engine.catchUp();
		const before = d.gets.length;
		for (let s = 0; s < 600; s += 5) {
			d.time.advance(5_000);
			await flush();
		}
		expect(d.gets.length - before).toBeLessThan(12);
	});

	test("an upload the server never finishes checking is listed", async () => {
		const d = device([row(BAD)]);
		d.refuse.set(BAD, httpError(502));
		await d.engine.catchUp();
		d.refuse.set(BAD, verifyPending());
		for (let i = 0; i < 6; i++) await d.retryDue();
		expect(d.engine.issues.get(BAD)).toMatchObject({ category: "server" });
	});

	test("an upload the server still checks holds up no other retry", async () => {
		const d = device([row(BAD), row(GOOD, { seq: 2 })]);
		d.refuse.set(BAD, httpError(502));
		d.refuse.set(GOOD, httpError(502));
		await d.engine.catchUp();
		d.refuse.set(BAD, verifyPending());
		d.refuse.delete(GOOD);
		await d.retryDue();
		expect(d.disk.get(GOOD)).toEqual(SERVER);
	});

	test("a delete stops when the vault switches while its copy is made", async () => {
		const d = device([], { [GOOD]: bytesOf("mine") });
		d.synced(GOOD, bytesOf("old"));
		d.onCreate = (p: string) => {
			if (!p.startsWith(REPLACED_NOTES_FOLDER)) return;
			d.engine.settings.vaultId = "v2";
			void d.engine.resetForVaultChange();
			d.synced(GOOD, bytesOf("mine"));
		};
		await d.engine.applySyncChange(row(GOOD, { seq: 2, deleted: true }));
		expect(d.disk.has(GOOD)).toBe(true);
		expect(d.engine.syncState.get(GOOD)).toBeDefined();
	});
});
