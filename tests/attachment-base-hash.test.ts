/**
 * An attachment upload names the version this device last saw, so it cannot
 * replace a newer file from another device (Engram-obsidian#662). Refused, the
 * server's file comes down and this device's bytes are kept beside it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { REPLACED_NOTES_FOLDER } from "../src/replaced-notes-path";
import { attachmentDevice, bytesOf, httpError, SERVER } from "./helpers/attachment-device";

type Device = ReturnType<typeof attachmentDevice>;
const devices: Device[] = [];
const track = (d: Device): Device => {
	devices.push(d);
	return d;
};
afterEach(() => {
	for (const d of devices.splice(0)) d.engine.destroy();
});

const PIC = "a/pic.png";
const OLD = bytesOf("the picture both devices had");
const EDIT = bytesOf("the edit made here");
const flush = () => new Promise((r) => setTimeout(r, 10));
const copies = (d: Device) =>
	[...d.disk].filter(([p]) => p.startsWith(REPLACED_NOTES_FOLDER)).map(([, b]) => b);
const conflict = () =>
	httpError(409, {
		error: "version_conflict",
		server_attachment: { id: "x", path: PIC, content_hash: `server-${PIC}` },
	});
const refuseStale = (d: Device) => {
	d.onPush = async (p) => {
		if (d.sent.at(-1)?.base === `server-${p}`) return false;
		throw conflict();
	};
};
/** Synced at `old-`, then edited here. */
const edited = () => {
	const d = track(attachmentDevice([], { [PIC]: OLD }));
	d.synced(PIC, OLD);
	d.disk.set(PIC, EDIT);
	return d;
};
const push = (d: Device, ...rest: unknown[]) => d.engine.pushFile(d.file(PIC), ...rest);
const queue = (d: Device, over: Record<string, unknown> = {}) =>
	d.engine.queue.enqueue({
		path: PIC,
		action: "upsert",
		kind: "attachment",
		mtime: 1,
		timestamp: 1,
		...over,
	});

describe("an upload names the version last seen", () => {
	test("on an edit, and the next edit names the version that upload made", async () => {
		const d = edited();
		expect(await push(d)).toBe(true);
		d.disk.set(PIC, bytesOf("a second edit"));
		await push(d);
		expect(d.sent.map((s) => s.base)).toEqual([`old-${PIC}`, `pushed-${PIC}`]);
	});

	test("on a retry from the queue", async () => {
		const d = edited();
		d.onPush = async () => {
			throw httpError(502);
		};
		await push(d);
		d.onPush = async () => false;
		d.time.advance(10 * 60_000);
		await d.engine.flushQueue();
		expect(d.sent.map((s) => s.base)).toEqual([`old-${PIC}`, `old-${PIC}`]);
	});

	test("a new file names none", async () => {
		const d = track(attachmentDevice([], { [PIC]: EDIT }));
		await push(d);
		expect(d.sent).toEqual([{ path: PIC, bytes: EDIT, base: undefined }]);
	});

	test("the version is the one from before the file was read", async () => {
		const d = edited();
		const read = d.engine.app.vault.readBinary;
		d.engine.app.vault.readBinary = async (f: never) => {
			const bytes = await read(f);
			d.engine.patchSyncedRow(PIC, { serverHash: "landed-meanwhile" });
			return bytes;
		};
		await push(d);
		expect(d.sent[0]?.base).toBe(`old-${PIC}`);
	});

	test("'upload all' replaces the version the server listed, also on its retry", async () => {
		const d = edited();
		d.onPush = async () => {
			throw httpError(502);
		};
		await push(d, true, false, new Map([[PIC, "listed"]]));
		d.onPush = async () => false;
		d.time.advance(10 * 60_000);
		await d.engine.flushQueue();
		expect(d.sent.map((s) => s.base)).toEqual(["listed", "listed"]);
	});
});

describe("a newer version on the server", () => {
	const settled = async (d: Device) => {
		await flush();
		expect(d.disk.get(PIC)).toEqual(SERVER);
		expect(copies(d)).toEqual([EDIT]);
		expect(d.engine.issues.all()).toEqual([]);
		expect(d.engine.queue.size).toBe(0);
		expect(d.engine.pullOwed(PIC)).toBe(false);
		// Settled: nothing is sent again, and a new edit goes through.
		await d.engine.flushQueue();
		expect(d.uploads).toHaveLength(1);
		d.disk.set(PIC, bytesOf("made on the new version"));
		expect(await push(d)).toBe(true);
		expect(d.sent.at(-1)?.base).toBe(`server-${PIC}`);
	};

	test("comes down, and the edit made here is kept as a copy", async () => {
		const d = edited();
		refuseStale(d);
		expect(await push(d)).toBe(false);
		await settled(d);
	});

	test("the same when the upload came from the queue", async () => {
		const d = edited();
		refuseStale(d);
		await queue(d);
		await d.engine.flushQueue();
		await settled(d);
	});

	test("the same for a forced upload", async () => {
		const d = edited();
		refuseStale(d);
		await push(d, true);
		await settled(d);
	});

	test("the wait for it survives a restart", async () => {
		const d = edited();
		refuseStale(d);
		d.refuse.set(PIC, httpError(502));
		await push(d);
		await flush();
		expect(d.disk.get(PIC)).toEqual(EDIT);
		const next = track(d.restart());
		await next.engine.drainPullRetries();
		expect(next.disk.get(PIC)).toEqual(SERVER);
	});

	test("bytes an old queue entry carries are kept too", async () => {
		const d = edited();
		refuseStale(d);
		await queue(d, { contentBase64: btoa("queued long ago"), mimeType: "image/png" });
		await d.engine.flushQueue();
		await flush();
		expect(d.disk.get(PIC)).toEqual(SERVER);
		const kept = copies(d).map((b) => new TextDecoder().decode(b));
		expect(kept.sort()).toEqual(["queued long ago", "the edit made here"]);
	});

	test("without its bytes on the server: the edit stays here and is not sent in a loop", async () => {
		const d = edited();
		refuseStale(d);
		d.refuse.set(PIC, httpError(410, { code: "blob_missing", reason: "unverified" }));
		await push(d);
		for (let i = 0; i < 5; i++) {
			await flush();
			await d.retryDue();
		}
		expect(d.uploads).toHaveLength(1);
		expect(d.gets.length).toBe(1);
		expect(d.disk.get(PIC)).toEqual(EDIT);
		expect(d.engine.issues.get(PIC)?.category).toBe("blob_missing");
		// Healed by the device that has them.
		d.refuse.clear();
		d.time.advance(60 * 60_000);
		await d.engine.drainPullRetries();
		expect(d.disk.get(PIC)).toEqual(SERVER);
		expect(copies(d)).toEqual([EDIT]);
		expect(d.engine.issues.all()).toEqual([]);
	});

	test("an upload that landed and was replaced since: the newer file comes down", async () => {
		const d = edited();
		d.onPush = async () => true;
		await push(d);
		await flush();
		expect(d.disk.get(PIC)).toEqual(SERVER);
		expect(d.uploads).toHaveLength(1);
	});

	test("any other 409 is a failed upload as before", async () => {
		const d = edited();
		d.onPush = async () => {
			throw httpError(409, { error: "upload_not_open" });
		};
		await push(d);
		await flush();
		expect(d.gets).toEqual([]);
		expect(d.disk.get(PIC)).toEqual(EDIT);
		expect(d.engine.issues.get(PIC)).toBeDefined();
	});
});
