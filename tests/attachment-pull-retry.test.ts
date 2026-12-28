/**
 * An attachment download that fails during catch-up is tried again, also after
 * a restart, although the saved position has moved past its row
 * (Engram-obsidian#624). Bounded: one bad file neither blocks the others nor
 * is asked for again and again.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { RETRY_CAP } from "../src/issue-store";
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
