/**
 * Tests: direct-to-storage attachment transfer and the chunked fallback
 * (src/attachment-transfer.ts), against a fake Engram + S3 that enforces what
 * the real ones do: S3 refuses a part whose length is not the signed one
 * (403) or whose SHA-256 is not the signed checksum (400 BadDigest), and the
 * fake server opens every completed object with the file key the client sent
 * and recomputes the plaintext digest, so a pass proves the client's seal
 * and digest, not a self-consistent mock. Fallback triggers per Engram spec
 * 2026-12-09 section 8 step 4; format v3 (plan, two passes, index reads) per
 * Engram spec 2026-12-16-attachments-v3-compression.md sections 4, 5 and 8.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import {
	AttachmentTransfer,
	DIRECT_BATCH_BYTES,
	DirectFallback,
	type Send,
	type StorageFetch,
	type StorageRequest,
} from "../src/attachment-transfer";
import { arrayBufferToBase64, base64ToArrayBuffer } from "../src/base64";
import {
	type Bytes,
	importFileKey,
	openObject,
	openStored,
	plaintextDigest,
	uuidBytes,
} from "../src/direct-transfer-core/segments";
import { redactSecrets, scrubLogText } from "../src/error-util";
import { isBlobMissing, isVerifyPending, isVersionConflict } from "../src/issue-store";
import { LimitExceededError } from "../src/limit-error";
import { loadWasmCore, resetWasmCore, type SegmentCore, segmentCore } from "../src/wasm-core";

setDefaultTimeout(30_000); // a slow CI runner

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

interface PlanPart {
	n: number;
	first_seg: number;
	last_seg: number;
	len: number;
}

interface Session {
	path: string;
	size: number;
	key: Uint8Array;
	signed: Map<number, string>;
	parts: Map<number, ArrayBuffer>;
	/** Format 3: the plan over pass 1's lengths. */
	v3?: { plan: PlanPart[]; lens: number[] };
}

/** The server's segment index for a v3 session (`count:u32 || len_i:u32 ..`,
 *  sealed under the file key), built as engram_core's Index does. */
async function sealIndex(key: Uint8Array, uploadId: string, lens: number[]): Promise<Bytes> {
	const plain = new DataView(new ArrayBuffer(4 + 4 * lens.length));
	plain.setUint32(0, lens.length);
	for (const [i, l] of lens.entries()) plain.setUint32(4 + 4 * i, l);
	const nonce = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{
				name: "AES-GCM",
				iv: nonce,
				additionalData: core.v3IndexAad(uuidBytes(uploadId), lens.length),
			},
			await importFileKey(key.slice()),
			new Uint8Array(plain.buffer),
		),
	);
	const out = new Uint8Array(12 + ct.length);
	out.set(nonce);
	out.set(ct, 12);
	return out;
}

/** What VerifyAttachment does: open every segment of the stored object under
 *  the key the client sent, either format. */
async function openStoredObject(
	key: Uint8Array,
	uploadId: string,
	size: number,
	sealed: Uint8Array,
	index?: Bytes,
): Promise<Uint8Array> {
	const file = await openStored(
		core,
		await importFileKey(key.slice()),
		uuidBytes(uploadId),
		size,
		core.partSizeFor(size),
		index,
	);
	try {
		return await openObject(core, file, sealed.slice());
	} finally {
		file.reader.free();
	}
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
			/** Format 3's sealed segment index. */
			index?: Bytes;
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
	/** Segments per planned v3 part (the server's packer, simplified). */
	segmentsPerPart = 1;
	/** Every start item and download-targets body, as sent. */
	starts: Item[] = [];
	targetBodies: Item[] = [];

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
				const sealed = parts.reduce((a, p) => a + this.signedLen(s, Number(p.n)), 0);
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
				this.targetBodies.push(body as Item);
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

	/** The length part n's URL is signed for: v2's layout, v3's plan. */
	signedLen(s: Session, n: number): number {
		if (s.v3) return s.v3.plan[n - 1]!.len;
		return core.layout(s.size, core.partSizeFor(s.size))!.sealedLen(n - 1);
	}

	private async start(item: Item): Promise<Item> {
		this.starts.push(item);
		const id = String(item.client_upload_id);
		if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4/.test(id))
			return { status: 422, error: "invalid_request" };
		const key = new Uint8Array(base64ToArrayBuffer(String(item.file_key)));
		if (key.length !== 32) return { status: 422, error: "invalid_request" };
		const size = Number(item.size_bytes);
		if (item.format === 3) {
			// A v3 start: the plan over `sealed_lens`, no URLs.
			const lens = item.sealed_lens as number[];
			const plan: PlanPart[] = [];
			for (let first = 0; first < lens.length; first += this.segmentsPerPart) {
				const last = Math.min(lens.length, first + this.segmentsPerPart) - 1;
				const len = lens.slice(first, last + 1).reduce((a, b) => a + b, 0);
				plan.push({ n: plan.length + 1, first_seg: first, last_seg: last, len });
			}
			this.sessions.set(id, {
				path: String(item.path),
				size,
				key,
				signed: new Map(),
				parts: new Map(),
				v3: { plan, lens },
			});
			return { status: 201, upload_id: id, format: 3, part_count: plan.length, parts: plan };
		}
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
		const count = s.v3
			? s.v3.plan.length
			: core.layout(s.size, core.partSizeFor(s.size))!.count;
		const missing: number[] = [];
		for (let n = 1; n <= count; n++) if (!s.parts.has(n)) missing.push(n);
		if (missing.length > 0) return { status: 409, error: "missing_parts", missing };
		// The parts in order are the object (v2: one segment each; v3: the
		// plan's runs of segments).
		const total = [...s.parts.values()].reduce((a, p) => a + p.byteLength, 0);
		const sealed = new Uint8Array(total);
		let at = 0;
		for (let n = 1; n <= count; n++) {
			sealed.set(new Uint8Array(s.parts.get(n)!), at);
			at += s.parts.get(n)!.byteLength;
		}
		const index = s.v3 ? await sealIndex(s.key, id, s.v3.lens) : undefined;
		// What VerifyAttachment does: open every segment under the key and
		// recompute the digest the client claimed.
		const plain = await openStoredObject(s.key, id, s.size, sealed, index);
		const digest = b64(await plaintextDigest(core, new Blob([plain])));
		if (digest !== item.plaintext_digest)
			return { status: 500, error: "digest mismatch in test" };
		this.objects.set(s.path, {
			plain,
			sealed,
			key: s.key,
			uploadId: id,
			version: "v1",
			index,
		});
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
			...(o.index ? { format: 3, segment_index: b64(o.index) } : {}),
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
			const body = req.body!;
			// The signed content-length (v3: the planned part's).
			if (body.byteLength !== this.signedLen(s, n))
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

function setup(batchBytes?: number, formats?: unknown) {
	const fake = new Fake();
	if (batchBytes !== undefined) fake.bound = batchBytes;
	const transfer = new AttachmentTransfer(fake.send, fake.storage, batchBytes);
	transfer.setAttachmentFormats(formats);
	return { fake, transfer };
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

	/** What each complete call carried, over a fake that may answer for it. */
	const completes = (fake: Fake, answer?: (n: number) => unknown) => {
		const bodies: Item[] = [];
		const real = fake.send;
		fake.send = async (m, p, b) => {
			if (!p.endsWith("/complete")) return real(m, p, b);
			bodies.push((b as { uploads?: Item[] } | undefined)?.uploads?.[0] ?? (b as Item));
			const own = answer?.(bodies.length);
			if (own instanceof Error) throw own;
			return own ? ok(own) : real(m, p, b);
		};
		return bodies;
	};
	const conflict = {
		status: 409,
		error: "version_conflict",
		server_attachment: { id: "x", path: "a.png", content_hash: "NEWER" },
	};

	for (const formats of [[2], [2, 3]])
		test(`formats ${formats}: the complete names the version it replaces, a retry the same`, async () => {
			const { fake } = setup(undefined, formats);
			const bodies = completes(fake, (n) => (n === 1 ? new Error("net::ERR") : undefined));
			const t = new AttachmentTransfer(fake.send, fake.storage);
			t.setAttachmentFormats(formats);
			await t.upload("a.png", bytesOf(5), "image/png", 1, "SEEN");
			expect(bodies.map((b) => b.base_hash)).toEqual(["SEEN", "SEEN"]);
		});

	test("a chunked complete names the version it replaces; without one it has no body", async () => {
		const { fake } = setup();
		const bodies = completes(fake);
		const t = new AttachmentTransfer(fake.send, fake.storage);
		await t.chunkedUpload("big.pdf", bytesOf(5), "application/pdf", 1, "SEEN");
		await t.chunkedUpload("big.pdf", bytesOf(5), "application/pdf", 1);
		expect(bodies).toEqual([{ base_hash: "SEEN" }, undefined]);
	});

	test("a newer version on the server refuses the upload: no fallback, session freed", async () => {
		const { fake } = setup();
		completes(fake, () => ({ uploads: [conflict] }));
		const t = new AttachmentTransfer(fake.send, fake.storage);
		const e = await t.upload("a.png", bytesOf(5), "image/png", 1, "SEEN").catch((x) => x);
		expect(e).not.toBeInstanceOf(DirectFallback);
		expect(isVersionConflict(e)).toBe(true);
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
		// A core that failed to load (reset alone would load it lazily again).
		resetWasmCore();
		await loadWasmCore(new Uint8Array([0, 97, 115, 109])).catch(() => undefined);
		try {
			const e = await transfer.upload("a.png", bytesOf(10), "image/png", 1).catch((x) => x);
			expect(e).toBeInstanceOf(DirectFallback);
			expect(fake.calls).toEqual([]);
		} finally {
			await loadWasmCore();
			// A fresh instance: later tests (and their spies) use this one.
			core = await segmentCore();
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

// ── Format v3 (Engram attachments v3 spec, sections 4, 5 and 8) ─────

/** Prose-like text (compresses a few times, under the 32x cap), then random
 *  bytes (raw-sealed): a mixed-codec file. */
function mixedFile(textBytes: number, noiseBytes: number): ArrayBuffer {
	const bytes = new Uint8Array(textBytes + noiseBytes);
	let seed = 7;
	const enc = new TextEncoder();
	for (let at = 0; at < textBytes; ) {
		seed = (seed * 48_271) % 2_147_483_647;
		const w = enc.encode(`w${(seed % 700).toString(36)} `);
		bytes.set(w.subarray(0, Math.min(w.length, textBytes - at)), at);
		at += w.length;
	}
	for (let at = textBytes; at < bytes.length; at += 65_536)
		crypto.getRandomValues(bytes.subarray(at, Math.min(bytes.length, at + 65_536)));
	return bytes.buffer;
}

/** Byte equality without a deep diff (a failing diff of megabytes runs the
 *  test worker out of memory). */
const same = (a: ArrayBuffer | Uint8Array, b: ArrayBuffer | Uint8Array) => {
	const [x, y] = [new Uint8Array(a), new Uint8Array(b)];
	return x.length === y.length && Buffer.compare(x, y) === 0;
};

const v3Setup = () => setup(undefined, [2, 3]);

describe("format v3 upload", () => {
	test("two passes, the server's plan, ranged reads by the index: a round trip", async () => {
		const { fake, transfer } = v3Setup();
		const data = mixedFile(8 * MiB, 1000);
		const resp = await transfer.upload("m.bin", data, "application/octet-stream", 1);
		expect(resp?.attachment.content_hash).toStartWith("h-");
		const start = fake.starts[0]!;
		expect(start.format).toBe(3);
		expect(start).not.toHaveProperty("part_sha256");
		const lens = start.sealed_lens as number[];
		expect(lens).toHaveLength(2);
		// The text segment compressed; the random tail is raw (1000 + 29).
		expect(lens[0]!).toBeLessThan(8 * MiB);
		expect(lens[1]).toBe(1029);
		// Parts follow the plan: presigned by part-urls, signed for its length.
		expect(fake.calls.filter((c) => c.endsWith("part-urls"))).toHaveLength(1);
		expect(same(fake.objects.get("m.bin")!.plain, data)).toBe(true);
		fake.storageLog = [];
		const got = await transfer.download("m.bin");
		expect(same(got.bytes!, data)).toBe(true);
		expect(fake.targetBodies.at(-1)).toMatchObject({ formats: [2, 3] });
		// Both segments together stay under 8 MiB sealed: one ranged GET.
		expect(fake.storageLog.filter((r) => r.method === "GET")).toHaveLength(1);
	}, 60_000);

	test("parts span the segments the plan names", async () => {
		const { fake, transfer } = v3Setup();
		fake.segmentsPerPart = 2;
		const data = mixedFile(8 * MiB + 10, 0);
		await transfer.upload("m.bin", data, "application/octet-stream", 1);
		const put = fake.storageLog.filter((r) => r.method === "PUT");
		const lens = fake.starts[0]!.sealed_lens as number[];
		expect(put.map((r) => r.body!.byteLength)).toEqual([lens[0]! + lens[1]!]);
		expect(same((await transfer.download("m.bin")).bytes!, data)).toBe(true);
	}, 60_000);

	for (const [name, size] of [
		["0 B", 0],
		["exactly 8 MiB of random bytes", 8 * MiB],
		["8 MiB + 1", 8 * MiB + 1],
	] as const) {
		test(`${name} round-trips`, async () => {
			const { fake, transfer } = v3Setup();
			const data = mixedFile(0, size);
			await transfer.upload("e.bin", data, "application/octet-stream", 1);
			expect(fake.starts[0]!.sealed_lens).toHaveLength(
				Math.max(1, Math.ceil(size / (8 * MiB))),
			);
			expect(same((await transfer.download("e.bin")).bytes!, data)).toBe(true);
		}, 60_000);
	}

	test("the digest is the plaintext digest of the bytes sealed (v2 and v3 agree)", async () => {
		const data = mixedFile(3000, 3000);
		const digests: unknown[] = [];
		for (const formats of [[2, 3], [2]]) {
			const { fake, transfer } = setup(undefined, formats);
			fake.hook["POST /attachment-uploads/complete"] = (body) => {
				digests.push((body as { uploads: Item[] }).uploads[0]!.plaintext_digest);
				return undefined;
			};
			await transfer.upload("m.bin", data, "application/octet-stream", 1);
		}
		expect(digests).toHaveLength(2);
		expect(digests[0]).toBe(digests[1]);
	});

	test("format_unsupported: the file is sealed again as v2, no session to abort", async () => {
		const { fake, transfer } = v3Setup();
		fake.hook["POST /attachment-uploads/direct"] = (body) => {
			const u = (body as { uploads: Item[] }).uploads[0]!;
			if (u.format !== 3) return undefined;
			fake.starts.push(u);
			return { uploads: [{ status: 409, error: "format_unsupported", formats: [2] }] };
		};
		const data = mixedFile(1000, 0);
		const resp = await transfer.upload("m.bin", data, "application/octet-stream", 1);
		expect(resp?.attachment.content_hash).toStartWith("h-");
		expect(fake.aborted).toEqual([]);
		expect(fake.starts.map((u) => u.format)).toEqual([3, undefined]);
		expect(fake.starts[1]!.part_sha256).toHaveLength(1);
		expect(same((await transfer.download("m.bin")).bytes!, data)).toBe(true);
	});

	test("resume after a lost part re-seals and re-PUTs only that part", async () => {
		const { fake, transfer } = v3Setup();
		let dropped = false;
		fake.hook["POST /attachment-uploads/complete"] = (body) => {
			if (dropped) return undefined;
			dropped = true;
			const id = String((body as { uploads: Item[] }).uploads[0]!.upload_id);
			fake.sessions.get(id)!.parts.delete(2);
			return { uploads: [{ status: 409, error: "missing_parts", missing: [2] }] };
		};
		const data = mixedFile(8 * MiB + 500, 0);
		await transfer.upload("m.bin", data, "application/octet-stream", 1);
		const puts = fake.storageLog
			.filter((r) => r.method === "PUT")
			.map((r) => Number(new URL(r.url).searchParams.get("partNumber")));
		expect(puts).toEqual([1, 2, 2]);
		expect(same((await transfer.download("m.bin")).bytes!, data)).toBe(true);
	}, 60_000);

	test("a pass-2 length that differs from pass 1 (a plugin update between passes) aborts and restarts the file", async () => {
		const { fake, transfer } = v3Setup();
		const real = core.v3SealedLen;
		let calls = 0;
		const spy = spyOn(core, "v3SealedLen").mockImplementation((p) => {
			calls++;
			// The first pass 1 measures a length pass 2 will not reproduce.
			return calls === 1 ? real(p) + 1 : real(p);
		});
		try {
			const data = mixedFile(2000, 0);
			const resp = await transfer.upload("m.bin", data, "application/octet-stream", 1);
			expect(resp?.attachment.content_hash).toStartWith("h-");
			const ids = fake.starts.map((u) => String(u.client_upload_id));
			expect(ids).toHaveLength(2);
			expect(fake.aborted).toContain(ids[0]!);
			expect(same(fake.objects.get("m.bin")!.plain, data)).toBe(true);
		} finally {
			spy.mockRestore();
		}
	});

	test("a length that never reproduces falls back to the server route", async () => {
		const { fake, transfer } = v3Setup();
		const real = core.v3SealedLen;
		const spy = spyOn(core, "v3SealedLen").mockImplementation((p) => real(p) + 1);
		try {
			const e = await transfer
				.upload("m.bin", mixedFile(2000, 0), "application/octet-stream", 1)
				.catch((x) => x);
			expect(e).toBeInstanceOf(DirectFallback);
			expect((e as DirectFallback).reason).toBe("sealed_length_changed");
			expect(fake.aborted).toHaveLength(2);
		} finally {
			spy.mockRestore();
		}
	});

	test("a plan that does not cover the file aborts and falls back", async () => {
		const { fake, transfer } = v3Setup();
		fake.hook["POST /attachment-uploads/direct"] = (body) => {
			const u = (body as { uploads: Item[] }).uploads[0]!;
			return {
				uploads: [
					{
						status: 201,
						upload_id: u.client_upload_id,
						format: 3,
						parts: [{ n: 1, first_seg: 0, last_seg: 0, len: 10 }],
					},
				],
			};
		};
		const e = await transfer
			.upload("m.bin", mixedFile(8 * MiB + 10, 0), "application/octet-stream", 1)
			.catch((x) => x);
		expect((e as DirectFallback).reason).toBe("bad_plan");
		expect(fake.aborted).toHaveLength(1);
	}, 60_000);

	test("the server lists only [2]: start, parts and reads are v2's, unchanged", async () => {
		const { fake, transfer } = setup(undefined, [2]);
		const data = bytesOf(17 * MiB);
		await transfer.upload("big.bin", data, "application/octet-stream", 1);
		expect(Object.keys(fake.starts[0]!).sort()).toEqual(
			[
				"client_upload_id",
				"file_key",
				"mime_type",
				"mtime",
				"part_sha256",
				"path",
				"size_bytes",
			].sort(),
		);
		expect(
			fake.storageLog.filter((r) => r.method === "PUT").map((r) => r.body!.byteLength),
		).toEqual([8 * MiB + 28, 8 * MiB + 28, 1 * MiB + 28]);
	});

	test("no advert at all (an older server) is v2 too", async () => {
		const { fake, transfer } = setup();
		await transfer.upload("a.bin", bytesOf(10), "application/octet-stream", 1);
		expect(fake.starts[0]).not.toHaveProperty("format");
		expect(fake.starts[0]).toHaveProperty("part_sha256");
	});
});

describe("format v3 download", () => {
	async function uploadedV3(data: ArrayBuffer) {
		const s = v3Setup();
		await s.transfer.upload("m.bin", data, "application/octet-stream", 1);
		expect(s.fake.objects.get("m.bin")!.index).toBeDefined();
		s.fake.storageLog = [];
		return s;
	}

	test("a v3 target whose index has the wrong length is read by the server", async () => {
		const { fake, transfer } = await uploadedV3(mixedFile(1000, 0));
		const o = fake.objects.get("m.bin")!;
		o.index = o.index!.slice(0, -1);
		const e = await transfer.download("m.bin").catch((x) => x);
		expect((e as DirectFallback).reason).toBe("bad_index");
		expect(fake.storageLog).toHaveLength(0);
	});

	test("a segment that decrypts but fails to inflate places nothing and falls back", async () => {
		const { fake, transfer } = await uploadedV3(mixedFile(4000, 0));
		const o = fake.objects.get("m.bin")!;
		// A hand-built segment under the right key and AAD, codec 1 with a
		// broken zstd frame of the same sealed length: only the inflate fails.
		const body = new Uint8Array(o.sealed.length - 28);
		body[0] = 1;
		body.fill(0xab, 1);
		const ct = new Uint8Array(
			await crypto.subtle.encrypt(
				{
					name: "AES-GCM",
					iv: new Uint8Array(12),
					additionalData: core.v3Aad(uuidBytes(o.uploadId), 0, 1, 4000),
				},
				await importFileKey(o.key.slice()),
				body,
			),
		);
		const sealed = new Uint8Array(12 + ct.length);
		sealed.set(ct, 12);
		o.sealed = sealed;
		const e = await transfer.download("m.bin").catch((x) => x);
		expect(e).toBeInstanceOf(DirectFallback);
		expect((e as DirectFallback).reason).toBe("open_failed");
		expect(fake.storageLog.filter((r) => r.method === "GET")).toHaveLength(1);
	});

	test("an item past the index cap is asked for again", async () => {
		const { fake, transfer } = await uploadedV3(mixedFile(1000, 0));
		let n = 0;
		fake.hook["POST /attachments/download-targets"] = () =>
			++n === 1 ? { targets: [{ retry: true }] } : undefined;
		expect((await transfer.download("m.bin")).size_bytes).toBe(1000);
		expect(n).toBe(2);
	});

	test("503 verify_pending with reason read_busy comes back as the retryable 503", async () => {
		const { fake, transfer } = await uploadedV3(mixedFile(1000, 0));
		fake.hook["POST /attachments/download-targets"] = () => ({
			targets: [{ status: 503, code: "verify_pending", reason: "read_busy", retry_after: 5 }],
		});
		const e = await transfer.download("m.bin").catch((x) => x);
		expect(e).not.toBeInstanceOf(DirectFallback);
		expect(isVerifyPending(e)).toBe(true);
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
