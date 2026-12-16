/**
 * Tests: direct-to-storage attachment transfer and the chunked fallback
 * (src/attachment-transfer.ts), against a fake Engram + S3 that enforces what
 * the real ones do: S3 refuses a part whose length is not the signed one
 * (403) or whose SHA-256 is not the signed checksum (400 BadDigest), and the
 * fake server opens every completed object with the file key the client sent
 * and recomputes the plaintext digest, so a pass proves the client's seal
 * and digest, not a self-consistent mock. Fallback triggers per Engram spec
 * 2026-12-09 section 8 step 4.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	importFileKey,
	openObject,
	plaintextDigest,
	segmentCore,
	uuidBytes,
} from "../src/attachment-segments";
import {
	AttachmentTransfer,
	DIRECT_BATCH_BYTES,
	DirectFallback,
	type Send,
	type StorageFetch,
	type StorageRequest,
} from "../src/attachment-transfer";
import { arrayBufferToBase64, base64ToArrayBuffer } from "../src/base64";
import { redactSecrets, scrubLogText } from "../src/error-util";
import { isBlobMissing } from "../src/issue-store";
import { LimitExceededError } from "../src/limit-error";
import { loadWasmCore, resetWasmCore, type SegmentCore } from "../src/wasm-core";

let core: SegmentCore;
beforeAll(async () => {
	await loadWasmCore();
	core = await segmentCore();
});
afterAll(() => resetWasmCore());

const MiB = 1024 * 1024;
type Item = Record<string, unknown>;

function bytesOf(n: number, seed = 7): ArrayBuffer {
	const b = new Uint8Array(n);
	let x = seed;
	for (let i = 0; i < n; i++) {
		x = (x * 1103515245 + 12345) >>> 0;
		b[i] = x >>> 24;
	}
	return b.buffer;
}

const b64 = (b: Uint8Array) => arrayBufferToBase64(b.slice().buffer);
const sha = async (b: ArrayBuffer) => b64(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));

function httpError(status: number, body: Item): Error {
	return Object.assign(new Error(`Request failed, status ${status}`), {
		status,
		headers: {},
		text: JSON.stringify(body),
	});
}

const ok = (json: unknown) =>
	({
		status: 200,
		json,
		text: JSON.stringify(json),
		headers: {},
		arrayBuffer: new ArrayBuffer(0),
	}) as never;

interface Session {
	path: string;
	size: number;
	key: Uint8Array;
	signed: Map<number, string>;
	parts: Map<number, ArrayBuffer>;
}

/** Engram's direct routes, the chunked route and S3, in memory. */
class Fake {
	calls: string[] = [];
	sessions = new Map<string, Session>();
	aborted: string[] = [];
	objects = new Map<
		string,
		{
			plain: Uint8Array;
			sealed: Uint8Array;
			key: Uint8Array;
			uploadId: string;
			version: string;
		}
	>();
	chunked = new Map<
		string,
		{ size: number; partSize: number; parts: Map<number, ArrayBuffer> }
	>();
	storageLog: StorageRequest[] = [];
	/** Override a route's answer: return a reply, throw, or undefined for the default. */
	hook: Partial<Record<string, (body: Item, attempt: number) => unknown>> = {};
	attempts = new Map<string, number>();
	putStatus: ((n: number, attempt: number) => number | undefined) | undefined;
	/** Sealed bytes one start or part-urls call may presign: the server
	 *  refuses more with 413 batch_too_large (Direct.sealed_bound). */
	bound = DIRECT_BATCH_BYTES;

	send: Send = async (method, path, body) => {
		const route = `${method} ${path.replace(/[0-9a-f-]{36}/, ":id")}`;
		this.calls.push(route);
		const attempt = (this.attempts.get(route) ?? 0) + 1;
		this.attempts.set(route, attempt);
		const hooked = this.hook[route]?.(body as Item, attempt);
		if (hooked !== undefined) return ok(hooked);
		const id = /[0-9a-f-]{36}/.exec(path)?.[0] ?? "";
		switch (route) {
			case "POST /attachment-uploads/direct":
				return ok({
					uploads: [await this.start((body as { uploads: Item[] }).uploads[0]!)],
				});
			case "POST /attachment-uploads/:id/part-urls": {
				const parts = (body as { parts: Item[] }).parts;
				const s = this.sessions.get(id)!;
				const layout = core.layout(s.size, core.partSizeFor(s.size))!;
				const sealed = parts.reduce((a, p) => a + layout.sealedLen(Number(p.n) - 1), 0);
				if (sealed > this.bound) throw httpError(413, { error: "batch_too_large" });
				return ok({ urls: this.presign(id, parts) });
			}
			case "POST /attachment-uploads/complete":
				return ok({
					uploads: [await this.complete((body as { uploads: Item[] }).uploads[0]!)],
				});
			case "DELETE /attachment-uploads/:id":
				this.aborted.push(id);
				this.sessions.delete(id);
				return ok({});
			case "POST /attachments/download-targets":
				return ok({ targets: [this.target((body as { paths: string[] }).paths[0]!)] });
			case "POST /attachment-uploads": {
				const b = body as { size_bytes: number };
				const up = crypto.randomUUID();
				const count = Math.max(1, Math.ceil(b.size_bytes / (8 * MiB)));
				this.chunked.set(up, { size: b.size_bytes, partSize: 8 * MiB, parts: new Map() });
				return ok({ upload_id: up, part_size: 8 * MiB, part_count: count });
			}
		}
		const part = /^PUT \/attachment-uploads\/:id\/parts\/(\d+)$/.exec(route);
		if (part) {
			this.chunked.get(id)!.parts.set(Number(part[1]), body as ArrayBuffer);
			return ok({ part: Number(part[1]) });
		}
		if (route === "POST /attachment-uploads/:id/complete") {
			const s = this.chunked.get(id)!;
			const got = [...s.parts.keys()].sort((a, b) => a - b);
			const plain = new Uint8Array(s.size);
			let at = 0;
			for (const n of got) {
				plain.set(new Uint8Array(s.parts.get(n)!), at);
				at += s.parts.get(n)!.byteLength;
			}
			if (at !== s.size) throw httpError(409, { error: "missing_parts", missing: [] });
			this.objects.set("chunked", {
				plain,
				sealed: new Uint8Array(),
				key: new Uint8Array(),
				uploadId: id,
				version: "1",
			});
			return ok({ attachment: { path: "chunked", content_hash: "server-chunked" } });
		}
		throw new Error(`fake has no route ${route}`);
	};

	private async start(item: Item): Promise<Item> {
		const id = String(item.client_upload_id);
		if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4/.test(id))
			return { status: 422, error: "invalid_request" };
		const key = new Uint8Array(base64ToArrayBuffer(String(item.file_key)));
		if (key.length !== 32) return { status: 422, error: "invalid_request" };
		const size = Number(item.size_bytes);
		this.sessions.set(id, {
			path: String(item.path),
			size,
			key,
			signed: new Map(),
			parts: new Map(),
		});
		const sums = item.part_sha256 as string[];
		const layout = core.layout(size, core.partSizeFor(size))!;
		return {
			status: 201,
			upload_id: id,
			part_size: layout.partSize,
			part_count: layout.count,
			urls: this.presign(
				id,
				sums.map((s, i) => ({ n: i + 1, sha256: s })),
			),
		};
	}

	private presign(id: string, parts: Item[]): Item[] {
		const s = this.sessions.get(id)!;
		return parts.map((p) => {
			s.signed.set(Number(p.n), String(p.sha256));
			return {
				n: p.n,
				url: `https://s3.test/b/${id}?partNumber=${p.n}&X-Amz-Credential=CRED&X-Amz-Signature=SIG${p.n}`,
			};
		});
	}

	private async complete(item: Item): Promise<Item> {
		const id = String(item.upload_id);
		const s = this.sessions.get(id);
		if (!s) return { status: 404, error: "upload_gone" };
		const layout = core.layout(s.size, core.partSizeFor(s.size))!;
		const missing: number[] = [];
		for (let n = 1; n <= layout.count; n++) if (!s.parts.has(n)) missing.push(n);
		if (missing.length > 0) return { status: 409, error: "missing_parts", missing };
		const sealed = new Uint8Array(layout.sealedSize);
		for (let n = 1; n <= layout.count; n++) {
			sealed.set(new Uint8Array(s.parts.get(n)!), layout.sealedOffset(n - 1));
		}
		// What VerifyAttachment does: open every segment under the key and
		// recompute the digest the client claimed.
		const plain = await openObject(
			core,
			await importFileKey(s.key.slice()),
			uuidBytes(id),
			layout,
			sealed,
		);
		const digest = b64(await plaintextDigest(core, plain.buffer));
		if (digest !== item.plaintext_digest)
			return { status: 500, error: "digest mismatch in test" };
		this.objects.set(s.path, { plain, sealed, key: s.key, uploadId: id, version: "v1" });
		this.sessions.delete(id);
		return {
			status: 200,
			pending: true,
			attachment: { path: s.path, size_bytes: s.size, content_hash: `h-${digest}` },
		};
	}

	private target(path: string): Item {
		const o = this.objects.get(path);
		if (!o) return { status: 404, error: "not_found" };
		return {
			status: 200,
			url: `https://s3.test/get/${o.uploadId}?versionId=${o.version}&X-Amz-Signature=GETSIG`,
			expires_at: "2026-12-12T00:10:00Z",
			file_key: b64(o.key),
			upload_id: o.uploadId,
			segment_size: core.partSizeFor(o.plain.length),
			segment_count: core.layout(o.plain.length, core.partSizeFor(o.plain.length))!.count,
			size_bytes: o.plain.length,
			storage_version_id: o.version,
			content_hash: "h-server",
			mime_type: "application/pdf",
			mtime: 5,
			updated_at: "2026-12-12T00:00:00Z",
		};
	}

	getStatus: ((attempt: number) => number | undefined) | undefined;
	gets = 0;

	storage: StorageFetch = async (req) => {
		this.storageLog.push(req);
		const u = new URL(req.url);
		if (req.method === "PUT") {
			const id = u.pathname.split("/").pop()!;
			const n = Number(u.searchParams.get("partNumber"));
			const s = this.sessions.get(id);
			if (!s)
				return {
					status: 404,
					arrayBuffer: new ArrayBuffer(0),
					text: "<Code>NoSuchUpload</Code>",
				};
			const forced = this.putStatus?.(n, (this.attempts.get(`put${n}`) ?? 0) + 1);
			this.attempts.set(`put${n}`, (this.attempts.get(`put${n}`) ?? 0) + 1);
			if (forced) return { status: forced, arrayBuffer: new ArrayBuffer(0), text: "" };
			const layout = core.layout(s.size, core.partSizeFor(s.size))!;
			const body = req.body!;
			// The signed content-length.
			if (body.byteLength !== layout.sealedLen(n - 1))
				return {
					status: 403,
					arrayBuffer: new ArrayBuffer(0),
					text: "<Code>SignatureDoesNotMatch</Code>",
				};
			// The signed checksum, and the body matching it.
			const sum = req.headers["x-amz-checksum-sha256"];
			if (sum !== s.signed.get(n) || sum !== (await sha(body)))
				return {
					status: 400,
					arrayBuffer: new ArrayBuffer(0),
					text: "<Code>BadDigest</Code>",
				};
			s.parts.set(n, body);
			return { status: 200, arrayBuffer: new ArrayBuffer(0), text: "" };
		}
		this.gets++;
		const forced = this.getStatus?.(this.gets);
		if (forced) return { status: forced, arrayBuffer: new ArrayBuffer(0), text: "" };
		const o = [...this.objects.values()].find((x) => u.pathname.endsWith(x.uploadId))!;
		if (u.searchParams.get("versionId") !== o.version)
			return { status: 404, arrayBuffer: new ArrayBuffer(0), text: "" };
		const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.Range ?? "") ?? [];
		const slice = o.sealed.slice(Number(a), Number(b) + 1);
		return { status: 206, arrayBuffer: slice.buffer, text: "" };
	};
}

function setup(batchBytes?: number) {
	const fake = new Fake();
	if (batchBytes !== undefined) fake.bound = batchBytes;
	return { fake, transfer: new AttachmentTransfer(fake.send, fake.storage, batchBytes) };
}

describe("direct upload", () => {
	test("a small file: one sealed part, opened by the server to the same bytes", async () => {
		const { fake, transfer } = setup();
		const data = bytesOf(1000);
		const resp = await transfer.upload("img/a.png", data, "image/png", 1);
		expect(resp?.attachment.content_hash).toStartWith("h-");
		expect(fake.objects.get("img/a.png")!.plain).toEqual(new Uint8Array(data));
		expect(fake.calls).toEqual([
			"POST /attachment-uploads/direct",
			"POST /attachment-uploads/complete",
		]);
		expect(fake.storageLog.map((r) => r.method)).toEqual(["PUT"]);
	});

	test("a 0-byte file is one 28-byte part", async () => {
		const { fake, transfer } = setup();
		await transfer.upload("empty.bin", new ArrayBuffer(0), "application/octet-stream", 1);
		expect(fake.storageLog[0]!.body!.byteLength).toBe(28);
		expect(fake.objects.get("empty.bin")!.plain.length).toBe(0);
	});

	test("a file over 11 MB goes direct in batches, presigning the rest with part-urls", async () => {
		// 3 parts; a one-part batch bound makes start presign part 1 and
		// part-urls the other two, one batch at a time.
		const { fake, transfer } = setup(9 * MiB);
		const data = bytesOf(20 * MiB + 3);
		await transfer.upload("big.mov", data, "video/quicktime", 1);
		expect(fake.objects.get("big.mov")!.plain).toEqual(new Uint8Array(data));
		expect(fake.calls).toEqual([
			"POST /attachment-uploads/direct",
			"POST /attachment-uploads/:id/part-urls",
			"POST /attachment-uploads/:id/part-urls",
			"POST /attachment-uploads/complete",
		]);
		expect(fake.storageLog.map((r) => r.body!.byteLength)).toEqual([
			8 * MiB + 28,
			8 * MiB + 28,
			4 * MiB + 3 + 28,
		]);
	});

	test("a refused PUT re-asks part-urls once and retries", async () => {
		const { fake, transfer } = setup();
		fake.putStatus = (_n, attempt) => (attempt === 1 ? 403 : undefined);
		await transfer.upload("a.png", bytesOf(10), "image/png", 1);
		expect(fake.calls).toContain("POST /attachment-uploads/:id/part-urls");
		expect(fake.objects.has("a.png")).toBe(true);
	});

	test("a PUT refused twice aborts the session, then falls back", async () => {
		const { fake, transfer } = setup();
		fake.putStatus = () => 403;
		const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
		expect(fake.aborted).toHaveLength(1);
		expect(fake.calls.at(-1)).toBe("DELETE /attachment-uploads/:id");
	});

	test("missing parts at complete are re-sealed, re-presigned and PUT", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachment-uploads/complete"] = (_b, attempt) => {
			if (attempt > 1) return undefined;
			const s = [...fake.sessions.values()][0]!;
			s.parts.clear();
			return { uploads: [{ status: 409, error: "missing_parts", missing: [1] }] };
		};
		await transfer.upload("a.png", bytesOf(100), "image/png", 1);
		expect(fake.objects.get("a.png")!.plain).toEqual(new Uint8Array(bytesOf(100)));
	});

	test("missing parts past one batch are re-presigned within the batch bound", async () => {
		// 3 parts, one per batch: storage lost all of them, so a single
		// part-urls call for every missing part would pass the server's bound
		// (413) and send the whole file through the server route again.
		const { fake, transfer } = setup(9 * MiB);
		const data = bytesOf(20 * MiB + 3);
		fake.hook["POST /attachment-uploads/complete"] = (_b, attempt) => {
			if (attempt > 1) return undefined;
			const s = [...fake.sessions.values()][0]!;
			s.parts.clear();
			return { uploads: [{ status: 409, error: "missing_parts", missing: [1, 2, 3] }] };
		};
		await transfer.upload("big.mov", data, "video/quicktime", 1);
		expect(fake.aborted).toEqual([]);
		expect(fake.objects.get("big.mov")!.plain).toEqual(new Uint8Array(data));
	});

	test("a PUT dropped in transport re-signs that part and retries it, not the file", async () => {
		const { fake } = setup(9 * MiB);
		let dropped = 0;
		const storage: StorageFetch = async (req) => {
			if (req.method === "PUT" && req.url.includes("partNumber=2") && dropped === 0) {
				dropped++;
				throw new Error("net::ERR_CONNECTION_RESET");
			}
			return fake.storage(req);
		};
		const t = new AttachmentTransfer(fake.send, storage, 9 * MiB);
		const data = bytesOf(20 * MiB + 3);
		await t.upload("big.mov", data, "video/quicktime", 1);
		expect(fake.objects.get("big.mov")!.plain).toEqual(new Uint8Array(data));
		expect(fake.aborted).toEqual([]);
		// Part 1 once; part 2 re-signed and PUT again; part 3 once.
		expect(fake.storageLog.map((r) => new URL(r.url).searchParams.get("partNumber"))).toEqual([
			"1",
			"2",
			"3",
		]);
		expect(fake.calls.filter((c) => c.endsWith("/part-urls"))).toHaveLength(3);
	});

	test("a 404 after a missing-parts retry is a dropped session: abort, fall back", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachment-uploads/complete"] = (_b, attempt) =>
			attempt === 1
				? { uploads: [{ status: 409, error: "missing_parts", missing: [1] }] }
				: { uploads: [{ status: 404, error: "not_found" }] };
		const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
		expect(fake.aborted).toHaveLength(1);
	});

	test("a lost answer then missing parts proves nothing committed: a later 404 falls back", async () => {
		// The 409 shows the session still open after the lost attempt, so a
		// 404 after the re-seal is a dropped session, not a committed one:
		// returning null would mark the file synced with no blob on the server.
		const { fake } = setup();
		const real = fake.send;
		let calls = 0;
		fake.send = async (m, p, b) => {
			if (p === "/attachment-uploads/complete") {
				calls++;
				if (calls === 1) throw new Error("net::ERR_CONNECTION_RESET");
				if (calls === 2)
					return ok({ uploads: [{ status: 409, error: "missing_parts", missing: [1] }] });
				return ok({ uploads: [{ status: 404, error: "not_found" }] });
			}
			return real(m, p, b);
		};
		const t = new AttachmentTransfer(fake.send, fake.storage);
		const e = await t.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
		expect(fake.aborted).toHaveLength(1);
	});

	test("a complete answer lost, then 404 upload_superseded: done", async () => {
		// The lost attempt committed and a later write replaced its row: the
		// server says so, and the file is never written over that newer write.
		const { fake } = setup();
		const real = fake.send;
		let lost = false;
		fake.send = async (m, p, b) => {
			if (p === "/attachment-uploads/complete") {
				if (!lost) {
					lost = true;
					await real(m, p, b);
					throw new Error("net::ERR_CONNECTION_RESET");
				}
				return ok({ uploads: [{ status: 404, error: "upload_superseded" }] });
			}
			return real(m, p, b);
		};
		const t = new AttachmentTransfer(fake.send, fake.storage);
		expect(await t.upload("a.png", bytesOf(5), "image/png", 1)).toBeNull();
		expect(fake.objects.has("a.png")).toBe(true);
	});

	test("404 upload_superseded is done: no fallback, no throw", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachment-uploads/complete"] = () => ({
			uploads: [{ status: 404, error: "upload_superseded" }],
		});
		expect(await transfer.upload("a.png", bytesOf(5), "image/png", 1)).toBeNull();
	});

	test("a terminal refusal answer lost, then 404 not_found: falls back, not done", async () => {
		// The lost answer was a refusal (quota, unverified) that dropped the
		// session: nothing was stored, so the file still needs a home.
		// Counting it done would mark the file synced with no blob anywhere.
		const { fake } = setup();
		const real = fake.send;
		let lost = false;
		fake.send = async (m, p, b) => {
			if (p === "/attachment-uploads/complete") {
				if (!lost) {
					lost = true;
					throw new Error("net::ERR_CONNECTION_RESET");
				}
				return ok({ uploads: [{ status: 404, error: "not_found" }] });
			}
			return real(m, p, b);
		};
		const t = new AttachmentTransfer(fake.send, fake.storage);
		const e = await t.upload("a.png", bytesOf(5), "image/png", 1).catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
		expect(fake.aborted).toHaveLength(1);
		expect(fake.objects.has("a.png")).toBe(false);
	});

	for (const [name, fail] of [
		["lost in transport", () => new Error("net::ERR_CONNECTION_RESET")],
		["answered 502", () => httpError(502, { error: "bad_gateway" })],
	] as const) {
		test(`a start ${name} aborts the session it may have opened, then falls back`, async () => {
			const { fake } = setup();
			const real = fake.send;
			fake.send = async (m, p, b) => {
				if (p === "/attachment-uploads/direct") {
					await real(m, p, b);
					throw fail();
				}
				return real(m, p, b);
			};
			const t = new AttachmentTransfer(fake.send, fake.storage);
			const e = await t.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
			expect(e).toBeInstanceOf(DirectFallback);
			expect(fake.aborted).toHaveLength(1);
			expect(fake.sessions.size).toBe(0);
		});
	}

	test("a start refused with 403 opened nothing: no abort", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachment-uploads/direct"] = () => {
			throw httpError(403, { error: "forbidden" });
		};
		const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
		expect(fake.aborted).toEqual([]);
	});

	test("a transport error at complete retries the complete, not the upload", async () => {
		const { fake } = setup();
		const real = fake.send;
		let failed = false;
		fake.send = async (m, p, b) => {
			if (p === "/attachment-uploads/complete" && !failed) {
				failed = true;
				throw new Error("net::ERR_CONNECTION_RESET");
			}
			return real(m, p, b);
		};
		const t = new AttachmentTransfer(fake.send, fake.storage);
		const resp = await t.upload("a.png", bytesOf(5), "image/png", 1);
		expect(resp?.attachment.path).toBe("a.png");
		expect(fake.aborted).toHaveLength(0);
	});
});

describe("direct upload falls back to the server route", () => {
	const cases: [string, () => unknown][] = [
		["the flag is off (via: server)", () => ({ uploads: [{ via: "server" }] })],
		[
			"the path failed its read-back (direct_refused_unverified)",
			() => ({
				uploads: [{ status: 409, error: "direct_refused_unverified", via: "server" }],
			}),
		],
		[
			"the rotation drain (503, nothing assembled)",
			() => ({
				uploads: [
					{
						status: 503,
						error: "rotation_in_progress",
						reason: "drain",
						assembled: false,
					},
				],
			}),
		],
		[
			"a credential the direct routes refuse (403)",
			() => {
				throw httpError(403, { error: "forbidden" });
			},
		],
		[
			"a transport error",
			() => {
				throw new Error("net::ERR_FAILED");
			},
		],
	];
	for (const [name, reply] of cases) {
		test(name, async () => {
			const { fake, transfer } = setup();
			fake.hook["POST /attachment-uploads/direct"] = () => reply();
			const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
			expect(e).toBeInstanceOf(DirectFallback);
		});
	}

	test("a 403 at complete aborts the session first", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachment-uploads/complete"] = () => {
			throw httpError(403, { error: "forbidden" });
		};
		const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
		expect(fake.aborted).toHaveLength(1);
	});

	// A session the client gives up on is never resumed (the next sync starts
	// a new one), so it is aborted on every terminal answer, not only before
	// a fallback: its declared bytes count against the quota for 24 h, and a
	// retry of the same file would see them twice (a 402 upgrade card).
	const terminal: Array<[string, () => unknown]> = [
		[
			"a 429 at complete",
			() => {
				throw httpError(429, { error: "rate_limited" });
			},
		],
		[
			"a per-file 409 upload_not_open",
			() => ({ uploads: [{ status: 409, error: "upload_not_open" }] }),
		],
		[
			"missing parts again after the one re-seal",
			() => ({ uploads: [{ status: 409, error: "missing_parts", missing: [1] }] }),
		],
	];
	for (const [name, reply] of terminal) {
		test(`${name} is thrown and aborts the session`, async () => {
			const { fake, transfer } = setup();
			fake.hook["POST /attachment-uploads/complete"] = () => reply();
			const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
			expect(e).toBeInstanceOf(Error);
			expect(e).not.toBeInstanceOf(DirectFallback);
			expect(fake.aborted).toHaveLength(1);
		});
	}

	test("403 read_only_vault is the server route's answer too: thrown, no fallback", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachment-uploads/direct"] = () => {
			throw httpError(403, { error: "read_only_vault" });
		};
		const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
		expect(e).not.toBeInstanceOf(DirectFallback);
		expect((e as { status: number }).status).toBe(403);
	});

	test("a per-file 402 is the plan refusal (LimitExceededError), no fallback", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachment-uploads/direct"] = () => ({
			uploads: [
				{
					status: 402,
					error: "limit_exceeded",
					reason: "file_too_large",
					limit_key: "max_file_bytes",
				},
			],
		});
		const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
		expect(e).toBeInstanceOf(LimitExceededError);
		expect((e as LimitExceededError).reason).toBe("file_too_large");
	});

	test("without the wasm core, nothing is sealed: fallback", async () => {
		const { fake, transfer } = setup();
		resetWasmCore();
		try {
			const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
			expect(e).toBeInstanceOf(DirectFallback);
			expect(fake.calls).toEqual([]);
		} finally {
			await loadWasmCore();
		}
	});
});

describe("S3 enforces the signed length and checksum (fake)", () => {
	test("the client's PUTs carry exactly the signed length and checksum", async () => {
		const { fake, transfer } = setup();
		await transfer.upload("a.png", bytesOf(3000), "image/png", 1);
		const put = fake.storageLog[0]!;
		expect(put.headers["x-amz-checksum-sha256"]).toBe(await sha(put.body!));
		expect(put.body!.byteLength).toBe(3000 + 28);
	});
});

describe("chunked parts route (server-sealed)", () => {
	test("PUTs every part in order and completes", async () => {
		const { fake, transfer } = setup();
		const data = bytesOf(12_000_000);
		const resp = await transfer.chunkedUpload("big.pdf", data, "application/pdf", 1);
		expect(resp.attachment.content_hash).toBe("server-chunked");
		expect(fake.calls).toEqual([
			"POST /attachment-uploads",
			"PUT /attachment-uploads/:id/parts/1",
			"PUT /attachment-uploads/:id/parts/2",
			"POST /attachment-uploads/:id/complete",
		]);
		expect(fake.objects.get("chunked")!.plain).toEqual(new Uint8Array(data));
	});

	test("a failed part aborts the session and rethrows", async () => {
		const { fake, transfer } = setup();
		fake.hook["PUT /attachment-uploads/:id/parts/2"] = () => {
			throw httpError(502, { error: "failed to upload to storage backend" });
		};
		const e = await transfer
			.chunkedUpload("big.pdf", bytesOf(9 * MiB), "application/pdf", 1)
			.catch((x) => x);
		expect((e as { status: number }).status).toBe(502);
		expect(fake.calls.at(-1)).toBe("DELETE /attachment-uploads/:id");
	});

	// The server's complete is idempotent so a timed-out one can be retried
	// (Uploads.complete/4). Aborting instead drops the session, rolls back a
	// complete still running on the server, and re-sends the whole file.
	test("a complete lost in transport retries the complete: no abort, no re-PUT", async () => {
		const { fake } = setup();
		const real = fake.send;
		let failed = false;
		fake.send = async (m, p, b) => {
			if (/^\/attachment-uploads\/[0-9a-f-]{36}\/complete$/.test(p) && !failed) {
				failed = true;
				throw new Error("net::ERR_CONNECTION_RESET");
			}
			return real(m, p, b);
		};
		const t = new AttachmentTransfer(fake.send, fake.storage);
		const resp = await t.chunkedUpload("big.pdf", bytesOf(9 * MiB), "application/pdf", 1);
		expect(resp.attachment.content_hash).toBe("server-chunked");
		expect(fake.calls).toEqual([
			"POST /attachment-uploads",
			"PUT /attachment-uploads/:id/parts/1",
			"PUT /attachment-uploads/:id/parts/2",
			"POST /attachment-uploads/:id/complete",
		]);
		expect(fake.calls).not.toContain("DELETE /attachment-uploads/:id");
	});

	// The first complete committed, its answer was lost, and another device
	// overwrote the file before the retry: the server proves it with 404
	// upload_superseded, the direct route's rule. Done, not a failure (it was
	// one extra sync attempt and an error). Engram#2977.
	test("a complete lost in transport, then 404 upload_superseded: done, no abort", async () => {
		const { fake } = setup();
		const real = fake.send;
		let completes = 0;
		fake.send = async (m, p, b) => {
			if (/^\/attachment-uploads\/[0-9a-f-]{36}\/complete$/.test(p)) {
				completes += 1;
				if (completes === 1) throw new Error("net::ERR_CONNECTION_RESET");
				throw httpError(404, { error: "upload_superseded" });
			}
			return real(m, p, b);
		};
		const t = new AttachmentTransfer(fake.send, fake.storage);
		const resp = await t.chunkedUpload("big.pdf", bytesOf(9 * MiB), "application/pdf", 1);
		expect(resp).toBeNull();
		expect(completes).toBe(2);
		expect(fake.calls).not.toContain("DELETE /attachment-uploads/:id");
	});

	test("a complete answered 404 not_found is still a failure: abort, rethrow", async () => {
		const { fake } = setup();
		const real = fake.send;
		fake.send = async (m, p, b) => {
			if (/^\/attachment-uploads\/[0-9a-f-]{36}\/complete$/.test(p)) {
				throw httpError(404, { error: "not_found" });
			}
			return real(m, p, b);
		};
		const t = new AttachmentTransfer(fake.send, fake.storage);
		const e = await t
			.chunkedUpload("big.pdf", bytesOf(9 * MiB), "application/pdf", 1)
			.catch((x) => x);
		expect((e as { status: number }).status).toBe(404);
		expect(fake.calls.at(-1)).toBe("DELETE /attachment-uploads/:id");
	});
});

describe("direct download", () => {
	async function uploaded(size: number) {
		const s = setup(9 * MiB);
		await s.transfer.upload("doc.pdf", bytesOf(size), "application/pdf", 1);
		s.fake.storageLog = [];
		return s;
	}

	test("ranged GETs per segment, opened locally to the uploaded bytes", async () => {
		const { fake, transfer } = await uploaded(17 * MiB);
		const got = await transfer.download("doc.pdf");
		expect(new Uint8Array(got.bytes!)).toEqual(new Uint8Array(bytesOf(17 * MiB)));
		expect(got.content_hash).toBe("h-server");
		expect(fake.storageLog.map((r) => r.headers.Range)).toEqual([
			`bytes=0-${8 * MiB + 27}`,
			`bytes=${8 * MiB + 28}-${16 * MiB + 55}`,
			`bytes=${16 * MiB + 56}-${17 * MiB + 83}`,
		]);
	});

	test("an expired link re-asks download-targets and continues on the same version", async () => {
		const { fake, transfer } = await uploaded(17 * MiB);
		fake.getStatus = (n) => (n === 2 ? 403 : undefined);
		const got = await transfer.download("doc.pdf");
		expect(new Uint8Array(got.bytes!)).toEqual(new Uint8Array(bytesOf(17 * MiB)));
		expect(fake.calls.filter((c) => c.includes("download-targets"))).toHaveLength(2);
	});

	test("a version changed mid-download restarts from segment 0", async () => {
		const { fake, transfer } = await uploaded(17 * MiB);
		fake.getStatus = (n) => {
			if (n !== 2) return undefined;
			// The file was overwritten: a new version under a new upload.
			const o = fake.objects.get("doc.pdf")!;
			fake.objects.set("doc.pdf", { ...o, version: "v2" });
			return 403;
		};
		const got = await transfer.download("doc.pdf");
		expect(new Uint8Array(got.bytes!)).toEqual(new Uint8Array(bytesOf(17 * MiB)));
		const ranges = fake.storageLog.map((r) => r.headers.Range?.split("-")[0]);
		expect(ranges.lastIndexOf("bytes=0")).toBeGreaterThan(0);
	});

	test("a segment that fails to open places nothing and falls back", async () => {
		const { fake, transfer } = await uploaded(17 * MiB);
		fake.objects.get("doc.pdf")!.sealed[8 * MiB + 40]! ^= 1;
		const e = await transfer.download("doc.pdf").catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
	});

	test("410 blob_missing comes back as the error ?raw=1 gives", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachments/download-targets"] = () => ({
			targets: [
				{ status: 410, code: "blob_missing", reason: "unverified", content_hash: "H" },
			],
		});
		const e = await transfer.download("doc.pdf").catch((x) => x);
		expect(isBlobMissing(e)).toBe(true);
	});

	test("503 verify_pending comes back as a retryable 503", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachments/download-targets"] = () => ({
			targets: [{ status: 503, code: "verify_pending", retry_after: 30 }],
		});
		const e = await transfer.download("doc.pdf").catch((x) => x);
		expect((e as { status: number }).status).toBe(503);
		expect((e as { headers: Record<string, string> }).headers["retry-after"]).toBe("30");
	});

	test("an older (v1) row or the flag off: the server route", async () => {
		const { fake, transfer } = setup();
		fake.hook["POST /attachments/download-targets"] = () => ({ targets: [{ via: "server" }] });
		const e = await transfer.download("doc.pdf").catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
	});
});

describe("redaction", () => {
	test("presigned secrets and key material never reach a log line", () => {
		const line =
			'PUT https://s3.test/b/x?X-Amz-Credential=AKIA%2F1&X-Amz-Security-Token=TOK&X-Amz-Signature=abc123 failed {"file_key":"SECRETKEY=","plaintext_digest":"DIGEST="}';
		for (const out of [redactSecrets(line), scrubLogText(line)]) {
			expect(out).not.toContain("abc123");
			expect(out).not.toContain("AKIA");
			expect(out).not.toContain("TOK");
			expect(out).not.toContain("SECRETKEY");
			expect(out).not.toContain("DIGEST=");
			expect(out).toContain("X-Amz-Signature=<redacted>");
		}
	});
});
