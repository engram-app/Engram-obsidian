/**
 * An attachment upload names the version this device last saw, so it cannot
 * replace a newer file from another device (Engram-obsidian#662). Refused, the
 * server's file comes down and this device's bytes are kept beside it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { REPLACED_NOTES_FOLDER } from "../src/replaced-notes-path";
import { attachmentDevice, bytesOf, httpError, row, SERVER } from "./helpers/attachment-device";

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

describe("a version this device made or already had", () => {
	const text = (b?: ArrayBuffer) => (b ? new TextDecoder().decode(b) : undefined);
	const hashOf = (t: string) => `H(${t})`;
	const lost = () => new Error("net::ERR_CONNECTION_RESET");

	/** The device against a server that compares `base_hash` as the real one does. */
	const withServer = (local: string, from?: Device) => {
		const d = track(from ?? attachmentDevice([], { [PIC]: bytesOf("v1") }));
		if (!from) {
			d.synced(PIC, bytesOf("v1"));
			d.engine.patchSyncedRow(PIC, { serverHash: hashOf("v1") });
		}
		d.disk.set(PIC, bytesOf(local));
		const server = {
			text: "v1",
			/** Every upload that arrived, and whether it was taken. */
			log: [] as string[],
			/** Before the server sees the upload; a throw means it never does. */
			arrive: async (_t: string) => {},
			/** The upload is in, its reply is not. */
			reply: async (_t: string) => {},
		};
		d.engine.api.pushAttachment = async (...args: unknown[]) => {
			const content = args[1] as string | (() => string);
			const sent = atob(typeof content === "function" ? content() : content);
			const base = args[6];
			await server.arrive(sent);
			if (base && base !== hashOf(server.text) && sent !== server.text) {
				server.log.push(`refused ${sent}`);
				throw httpError(409, {
					error: "version_conflict",
					server_attachment: { content_hash: hashOf(server.text) },
				});
			}
			server.text = sent;
			server.log.push(`took ${sent}`);
			await server.reply(sent);
			return { attachment: { content_hash: hashOf(sent) } };
		};
		d.engine.api.getAttachment = async (path: string) => ({
			path,
			bytes: bytesOf(server.text),
			content_hash: hashOf(server.text),
		});
		return { d, server };
	};
	/** Save, as the editor does: the file changes and its event follows. */
	const save = (d: Device, t: string) => {
		d.disk.set(PIC, bytesOf(t));
		d.engine.handleModify(d.file(PIC));
	};
	const feedRow = (t: string, seq = 5) => row(PIC, { seq, content_hash: hashOf(t) });
	/** Run every timer that comes due, far longer than any wait. */
	const settle = async (d: Device) => {
		for (let i = 0; i < 12; i++) {
			d.time.advance(60_000);
			await flush();
		}
	};
	const ends = async (d: Device, server: { text: string }, t: string, kept: string[] = []) => {
		await settle(d);
		expect(text(d.disk.get(PIC))).toBe(t);
		expect(server.text).toBe(t);
		expect(copies(d).map(text)).toEqual(kept);
		expect(d.engine.syncState.get(PIC).serverHash).toBe(hashOf(t));
		expect(d.engine.syncState.get(PIC).sentHashes).toBeUndefined();
		expect(d.engine.queue.size).toBe(0);
		expect(d.engine.pullOwed(PIC)).toBe(false);
	};

	test("a save while the queue uploads the one before it is sent after it", async () => {
		const { d, server } = withServer("edit1");
		await queue(d);
		server.reply = async (t) => {
			if (t !== "edit1") return;
			save(d, "edit2");
			d.time.advance(10);
			await flush();
		};
		await d.engine.flushQueue();
		await ends(d, server, "edit2");
		expect(server.log).toEqual(["took edit1", "took edit2"]);
	});

	test("a queued upload waits for the live one of the same file", async () => {
		const { d, server } = withServer("edit1");
		server.reply = async (t) => {
			if (t !== "edit1") return;
			d.disk.set(PIC, bytesOf("edit2"));
			await queue(d);
			await d.engine.flushQueue();
		};
		await push(d);
		await ends(d, server, "edit2");
		expect(server.log).toEqual(["took edit1", "took edit2"]);
	});

	test("its row arrives before the reply, with a newer save on disk", async () => {
		const { d, server } = withServer("edit1");
		server.reply = async (t) => {
			if (t !== "edit1") return;
			d.disk.set(PIC, bytesOf("edit2"));
			await d.engine.applySyncChange(feedRow("edit1"));
			// The next try comes due while this upload still runs.
			d.time.advance(10);
			await flush();
		};
		await push(d);
		await ends(d, server, "edit2");
	});

	test("the reply is lost, then another save", async () => {
		const { d, server } = withServer("edit1");
		server.reply = async (t) => {
			if (t === "edit1") throw lost();
		};
		await push(d);
		d.disk.set(PIC, bytesOf("edit2"));
		await push(d);
		await ends(d, server, "edit2");
		expect(server.log).toEqual(["took edit1", "refused edit2", "took edit2"]);
	});

	test("the reply is lost, and catch-up brings that upload back first", async () => {
		const { d, server } = withServer("edit1");
		server.reply = async (t) => {
			if (t === "edit1") throw lost();
		};
		await push(d);
		d.disk.set(PIC, bytesOf("edit2"));
		await d.engine.applySyncChange(feedRow("edit1"));
		expect(text(d.disk.get(PIC))).toBe("edit2");
		await ends(d, server, "edit2");
	});

	test("a late row for the old version comes during an upload whose reply is lost", async () => {
		const { d, server } = withServer("edit1");
		server.arrive = async (t) => {
			if (t === "edit1") await d.engine.applySyncChange(feedRow("v1"));
		};
		server.reply = async (t) => {
			if (t === "edit1") throw lost();
		};
		await push(d);
		server.arrive = async () => {};
		d.disk.set(PIC, bytesOf("edit2"));
		await push(d);
		await ends(d, server, "edit2");
	});

	/** The upload of edit1 lands with its reply lost; meanwhile the edit was undone
	 *  and a late row for v1 came. */
	const undoneDuringUpload = async () => {
		const { d, server } = withServer("edit1");
		server.arrive = async (t) => {
			if (t !== "edit1") return;
			d.disk.set(PIC, bytesOf("v1"));
			await d.engine.applySyncChange(feedRow("v1"));
		};
		server.reply = async (t) => {
			if (t === "edit1") throw lost();
		};
		await push(d);
		server.arrive = async () => {};
		return { d, server };
	};

	test("an edit undone during its upload stays undone", async () => {
		const { d, server } = await undoneDuringUpload();
		await d.engine.applySyncChange(feedRow("edit1", 6));
		await ends(d, server, "v1");
	});

	test("an edit undone during its upload, then another save", async () => {
		const { d, server } = await undoneDuringUpload();
		d.disk.set(PIC, bytesOf("edit2"));
		await push(d);
		await ends(d, server, "edit2");
	});

	test("an upload older than the version the server showed is no longer ours", async () => {
		const { d, server } = withServer("edit1");
		server.arrive = async () => {
			throw lost();
		};
		await push(d);
		d.disk.set(PIC, bytesOf("edit2"));
		await push(d);
		// edit2 did land. Then another device puts edit1's bytes back.
		server.text = "edit2";
		d.disk.set(PIC, bytesOf("edit3"));
		await d.engine.applySyncChange(feedRow("edit2"));
		server.text = "edit1";
		await d.engine.applySyncChange(feedRow("edit1", 6));
		server.arrive = async () => {};
		await ends(d, server, "edit1", ["edit3"]);
	});

	test("the same, while 'download all' still waits for that catch-up", async () => {
		const { d, server } = withServer("edit1");
		server.reply = async (t) => {
			if (t === "edit1") throw lost();
		};
		await push(d);
		d.disk.set(PIC, bytesOf("edit2"));
		let release = () => {};
		d.engine.seqReplayResult = new Promise<void>((r) => {
			release = r;
		});
		d.engine.seqReplayRunning = true;
		const pull = d.engine.pullAll();
		await d.engine.applySyncChange(feedRow("edit1"));
		expect(text(d.disk.get(PIC))).toBe("edit2");
		d.engine.seqReplayRunning = false;
		release();
		await pull;
	});

	test("several replies in a row are lost, and only the first upload arrived", async () => {
		const { d, server } = withServer("edit1");
		server.reply = async (t) => {
			if (t === "edit1") throw lost();
		};
		server.arrive = async (t) => {
			if (t === "edit2" || t === "edit3") throw lost();
		};
		for (const t of ["edit1", "edit2", "edit3", "edit4"]) {
			d.disk.set(PIC, bytesOf(t));
			await push(d);
		}
		await ends(d, server, "edit4");
	});

	test("the reply is lost, then a restart and another save", async () => {
		const first = withServer("edit1");
		first.server.reply = async () => {
			throw lost();
		};
		await push(first.d);
		await first.d.engine.saveData({});
		const { d, server } = withServer("edit2", first.d.restart());
		server.text = "edit1";
		await push(d);
		await ends(d, server, "edit2");
	});

	test("the reply is lost, but another device replaced that upload: its file wins", async () => {
		const { d, server } = withServer("edit1");
		server.reply = async (t) => {
			if (t === "edit1") throw lost();
		};
		await push(d);
		server.text = "from B";
		d.disk.set(PIC, bytesOf("edit2"));
		await push(d);
		await ends(d, server, "from B", ["edit2"]);
		expect(server.log).toEqual(["took edit1", "refused edit2"]);
	});

	test("'upload all' held by a rate limit, and a newer file is edited meanwhile", async () => {
		const { d, server } = withServer("mine");
		server.arrive = async () => {
			throw httpError(429, { error: "rate_limited" });
		};
		await push(d, true, false, new Map([[PIC, hashOf("v1")]]));
		server.arrive = async () => {};
		server.text = "v2";
		await d.engine.applySyncChange(feedRow("v2"));
		expect(text(d.disk.get(PIC))).toBe("v2");
		d.disk.set(PIC, bytesOf("v2 and my edit"));
		await push(d);
		await ends(d, server, "v2 and my edit", ["mine"]);
		expect(server.log).toEqual(["took v2 and my edit"]);
	});

	test("'upload all' with a listing from before the version edited here", async () => {
		const { d, server } = withServer("v1");
		server.text = "v2";
		await d.engine.applySyncChange(feedRow("v2"));
		d.disk.set(PIC, bytesOf("v2 and my edit"));
		await push(d, true, false, new Map([[PIC, hashOf("v1")]]));
		await ends(d, server, "v2 and my edit");
		expect(server.log).toEqual(["refused v2 and my edit", "took v2 and my edit"]);
	});

	test("bytes an old queue entry carries never replace a newer file", async () => {
		const { d, server } = withServer("v1");
		await queue(d, { contentBase64: btoa("queued long ago"), mimeType: "image/png" });
		server.text = "from B";
		await d.engine.applySyncChange(feedRow("from B"));
		await d.engine.flushQueue();
		await ends(d, server, "from B", ["queued long ago"]);
		expect(server.log).toEqual([]);
	});

	test("the server's hash of the same bytes changed: the edit still wins", async () => {
		const { d, server } = withServer("edit1");
		d.engine.patchSyncedRow(PIC, { serverHash: "under the old key" });
		await push(d);
		await ends(d, server, "edit1");
	});

	test("a server that refuses its own hash is not asked forever", async () => {
		const { d, server } = withServer("edit1");
		d.engine.patchSyncedRow(PIC, { serverHash: "under the old key" });
		let refused = 0;
		d.engine.api.pushAttachment = async () => {
			refused++;
			throw httpError(409, { error: "version_conflict" });
		};
		await push(d);
		await settle(d);
		expect(refused).toBe(2);
		expect(text(d.disk.get(PIC))).toBe(server.text);
		expect(copies(d).map(text)).toEqual(["edit1"]);
	});

	test("'download all' still replaces an edit, and keeps a copy", async () => {
		const { d } = withServer("edit1");
		d.feed.push(feedRow("v1"));
		await d.engine.pullAll();
		expect(text(d.disk.get(PIC))).toBe("v1");
		expect(copies(d).map(text)).toEqual(["edit1"]);
	});
});
