// Attachment byte transfer beyond the single-request routes:
//  - direct to storage (Engram spec 2026-12-09, sections 5 and 6): the plugin
//    seals content format v2, or v3 (compressed per segment, Engram spec
//    2026-12-16-attachments-v3-compression.md) when the socket lists it in
//    `attachment_formats`, itself, PUTs the parts to presigned UploadPart URLs
//    and downloads through version-pinned presigned GETs, so attachment bytes
//    stop passing through Phoenix;
//  - the server-sealed chunked parts route (`/api/attachment-uploads`), the
//    fallback for a file over the single-request ceiling. Without it a file
//    over 11 MB never synced from Obsidian.
// Every format rule is the vendored direct-transfer core's (core.ts for the
// protocol, segments.ts for sealing and opening over the wasm core).
// Presigned URLs, file keys and plaintext digests are bearer secrets: nothing
// here logs them, and storage errors leave through `redactSecrets`.
import type { RequestUrlResponse } from "obsidian";
import { arrayBufferToBase64, base64ToArrayBuffer } from "./base64";
import { bytesToHex } from "./content-hash";
import {
	CODES,
	completeTransportRetryMs,
	completeVerdict,
	DIRECT_BATCH_BYTES,
	type Failure,
	fallbackWorthy as fallbackWorthyFailure,
	firstItem,
	type Item,
	itemRefusal,
	nextBatch,
	type PlannedPart,
	partPutOk,
	partsFrom,
	planOf,
	READ_FORMATS,
	segmentGetOk,
	startMayHaveOpened,
	startVerdict,
	str,
	superseded,
	TARGET_ATTEMPTS,
	TARGET_RETRY_MS,
	targetChanged,
	targetFormat,
	targetVerdict,
	urlsByPart,
	writeFormat,
} from "./direct-transfer-core/core";
import {
	type Bytes,
	digestV3,
	importFileKey,
	newFileKey,
	openStored,
	plaintextDigest,
	readSegments,
	SealedLengthChanged,
	type StoredFile,
	sealedLensV3,
	sealPartV3,
	sealSegment,
	uuidBytes,
} from "./direct-transfer-core/segments";
import { errorBody, isVaultNotFound, statusOf } from "./error-util";
import { LimitExceededError, parseLimitExceededError } from "./limit-error";
import { noteRef } from "./note-ref";
import { rlog } from "./remote-log";
import type { AttachmentDetail, AttachmentResponse } from "./types";
import { type SegmentCore, type SegmentLayout, segmentCore } from "./wasm-core";

/** An authenticated Engram API call (EngramApi.request): resolves on 2xx,
 *  rejects with `status`/`text` on an HTTP error, without one on transport. */
export type Send = (method: string, path: string, body?: unknown) => Promise<RequestUrlResponse>;

export interface StorageRequest {
	method: "GET" | "PUT";
	url: string;
	headers: Record<string, string>;
	body?: ArrayBuffer;
}

export interface StorageResponse {
	status: number;
	arrayBuffer: ArrayBuffer;
	text: string;
}

/** One request to a presigned storage URL. Resolves with any HTTP status;
 *  rejects only on transport, with the URL's secrets already redacted. */
export type StorageFetch = (req: StorageRequest) => Promise<StorageResponse>;

/** Direct transfer cannot serve this file now; the caller takes the server
 *  route. Raised only for the spec's fallback triggers (section 8 step 4). */
export class DirectFallback extends Error {
	constructor(readonly reason: string) {
		super(`direct transfer unavailable: ${reason}`);
		this.name = "DirectFallback";
	}
}

export { DIRECT_BATCH_BYTES };

/** A per-file refusal inside a batch reply, as the error the same refusal
 *  of a single-file call throws (status, body, retry-after). */
export function itemError(item: Item): Error {
	const r = itemRefusal(item);
	if (r.limit) return parseLimitExceededError({ json: r.limit });
	const headers: Record<string, string> =
		r.retryAfterS !== undefined ? { "retry-after": String(r.retryAfterS) } : {};
	return Object.assign(new Error(`Request failed, status ${r.status}`), {
		status: r.status,
		headers,
		text: JSON.stringify(item),
	});
}

/** A requestUrl rejection as the core's rules see it. */
const failureOf = (e: unknown): Failure => ({ status: statusOf(e), error: errorBody(e).error });

/** The core's whole-response rule (`fallbackWorthy`). A plan refusal and a
 *  fallback already decided are never fallback-worthy. */
function fallbackWorthy(e: unknown): boolean {
	if (e instanceof LimitExceededError || e instanceof DirectFallback) return false;
	// The server route is in the same vault: it can only refuse the bytes again.
	if (isVaultNotFound(e)) return false;
	return fallbackWorthyFailure(failureOf(e));
}

function b64(bytes: Bytes): string {
	return arrayBufferToBase64(
		bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
	);
}

async function sha256b64(bytes: Bytes): Promise<string> {
	return b64(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/** The file as the Blob the shared core's digest reads a slice at a time,
 *  without copying the whole file into a Blob first (`new Blob([bytes])`
 *  would hold a second copy of a file that may be hundreds of MB, on mobile
 *  too). Only `size` and `slice(..).arrayBuffer()` are read
 *  (segments.ts `plaintextDigest`); each slice copies one chunk. */
function blobOf(bytes: ArrayBuffer): Blob {
	const view = {
		size: bytes.byteLength,
		slice: (start: number, end: number) => ({
			arrayBuffer: () => Promise.resolve(bytes.slice(start, end)),
		}),
	};
	return view as unknown as Blob;
}

/** The v2 plaintext digest as lowercase hex (`POST /attachments/hash-match`);
 *  rejects with SegmentCoreUnavailable without the wasm core. */
export async function plaintextDigestHex(bytes: ArrayBuffer): Promise<string> {
	return bytesToHex(await plaintextDigest(await segmentCore(), blobOf(bytes)));
}

interface SealedPart {
	n: number;
	sealed: Bytes;
	sha256: string;
}

/** Segment `i`'s plaintext, a view of the file at the layout's stride (v2's
 *  part size; v3's 8 MiB segments). */
const plainReader =
	(bytes: ArrayBuffer, layout: SegmentLayout) =>
	(i: number): Promise<Bytes> =>
		Promise.resolve(new Uint8Array(bytes, i * layout.partSize, layout.plainLen(i)));

const partOf = async (n: number, sealed: Bytes): Promise<SealedPart> => ({
	n,
	sealed,
	sha256: await sha256b64(sealed),
});

/** The file's parts sealed on demand under one key and upload id. A part is
 *  sealed once and kept only until its PUT lands (a re-seal draws a new nonce,
 *  so it would not match the checksum already signed into its URL). Format
 *  v2: part n is segment n - 1. Format v3: the plan's parts (`V3Sealer`). */
class Sealer {
	constructor(
		protected readonly core: SegmentCore,
		protected readonly key: CryptoKey,
		protected readonly uploadId: Bytes,
		readonly layout: SegmentLayout,
		protected readonly bytes: ArrayBuffer,
		private readonly batchBytes: number,
	) {}

	/** Parts in the upload. */
	get parts(): number {
		return this.layout.count;
	}

	/** Part n's sealed length. */
	sealedLen(n: number): number {
		return this.layout.sealedLen(n - 1);
	}

	async seal(n: number): Promise<SealedPart> {
		const i = n - 1;
		const plain = await plainReader(this.bytes, this.layout)(i);
		return partOf(
			n,
			await sealSegment(this.core, this.key, this.uploadId, i, this.layout.count, plain),
		);
	}

	/** Seals parts `from..` until the next would pass the batch bound (always
	 *  at least one). */
	batch(from: number): Promise<SealedPart[]> {
		return this.sealWhile(partsFrom(from, this.parts));
	}

	/** `batch` over a list of part numbers, from `ns[at]`. */
	batchOf(ns: readonly number[], at: number): Promise<SealedPart[]> {
		return this.sealWhile((k) => ns[at + k]);
	}

	/** What one part-urls call may presign (the core's `nextBatch`), sealed
	 *  one part at a time. */
	private async sealWhile(next: (k: number) => number | undefined): Promise<SealedPart[]> {
		const out: SealedPart[] = [];
		for (const n of nextBatch(next, (m) => this.sealedLen(m), this.batchBytes))
			out.push(await this.seal(n));
		return out;
	}
}

/** Format v3's pass 2, part by part as the server planned them. Each segment
 *  must seal to pass 1's length (SealedLengthChanged otherwise), and each
 *  segment's plaintext SHA-256 is kept for the digest, so the digest is over
 *  exactly the bytes sealed. */
class V3Sealer extends Sealer {
	private readonly hashes: Bytes;

	constructor(
		core: SegmentCore,
		key: CryptoKey,
		uploadId: Bytes,
		layout: SegmentLayout,
		bytes: ArrayBuffer,
		batchBytes: number,
		private readonly plan: readonly PlannedPart[],
		private readonly sealedLens: readonly number[],
	) {
		super(core, key, uploadId, layout, bytes, batchBytes);
		this.hashes = new Uint8Array(32 * layout.count);
	}

	override get parts(): number {
		return this.plan.length;
	}

	private part(n: number): PlannedPart {
		const p = this.plan[n - 1];
		if (!p) throw new DirectFallback("bad_plan");
		return p;
	}

	override sealedLen(n: number): number {
		return this.part(n).len;
	}

	override async seal(n: number): Promise<SealedPart> {
		const sealed = await sealPartV3(
			this.core,
			this.key,
			this.uploadId,
			this.layout.count,
			this.part(n),
			this.sealedLens,
			plainReader(this.bytes, this.layout),
			this.hashes,
		);
		return partOf(n, sealed);
	}

	/** The plaintext digest, once every part was sealed (the shared v3
	 *  digest rule: a 0-byte file counts no chunk). */
	digest(): string {
		return b64(digestV3(this.core, this.layout.size, this.hashes));
	}
}

/** Times a v3 file restarts as a new session after pass 2 sealed a segment to
 *  another length than pass 1 (the file changed under us, or the core did
 *  across a plugin update); then it falls back to the server route. */
const V3_SEAL_ATTEMPTS = 2;

/** `uploadV3`'s answer when the file goes v2 instead (`format_unsupported`,
 *  or a core whose digest chunk is not its segment size). */
const SEAL_V2 = Symbol("seal_v2");

/** The file changed while it downloaded: restart from this target. */
class TargetChanged extends Error {
	constructor(readonly target: Item) {
		super("attachment changed during download");
		this.name = "TargetChanged";
	}
}

export class AttachmentTransfer {
	/** The socket's `attachment_formats` as sent (the core's `writeFormat`
	 *  reads it): [2] or nothing until the server lists 3. */
	private formats: unknown;

	constructor(
		private readonly send: Send,
		private readonly storage: StorageFetch,
		/** Sealed bytes per start or part-urls call (a test seam; the
		 *  server's bound is the default). */
		private readonly batchBytes = DIRECT_BATCH_BYTES,
	) {}

	/** The formats the server lets this connection seal (`attachment_formats`
	 *  on the user channel's join reply); undefined forgets them (v2). */
	setAttachmentFormats(formats: unknown): void {
		this.formats = formats;
	}

	// ── Direct upload ────────────────────────────────────────────────────

	/** Seal, PUT and complete one file straight to storage: format v3 when
	 *  the server lists it, else (or when the server refuses v3 for this
	 *  file) v2. Resolves with the committed attachment (null when a retried
	 *  complete found the session completed and its row since replaced: done,
	 *  the next pass compares the path). Throws DirectFallback for the spec's
	 *  fallback triggers, after aborting any session it opened; any other
	 *  error is the upload's own. */
	async upload(
		path: string,
		bytes: ArrayBuffer,
		mimeType: string,
		mtime: number,
		/** The version this upload replaces (`EngramApi.pushAttachment`). */
		baseHash?: string,
	): Promise<AttachmentResponse | null> {
		let core: SegmentCore;
		try {
			core = await segmentCore();
		} catch {
			throw new DirectFallback("no_wasm_core");
		}
		const file = { path, bytes, mimeType, mtime, baseHash };
		if (writeFormat(this.formats) === 3) {
			const v3 = await this.uploadV3(core, file);
			if (v3 !== SEAL_V2) return v3;
			rlog().info("api", "Direct upload sealed as v2 | reason=format_unsupported");
		}
		return this.uploadV2(core, file);
	}

	/** Format v2: the first batch's checksums ride on start, which presigns it. */
	private async uploadV2(
		core: SegmentCore,
		file: UploadFile,
	): Promise<AttachmentResponse | null> {
		const { bytes } = file;
		const layout = core.layout(bytes.byteLength, core.partSizeFor(bytes.byteLength));
		// Past the format's ceiling: the server route gives the plan refusal.
		if (!layout) throw new DirectFallback("too_large");
		const uploadId = crypto.randomUUID();
		const { raw, key } = await newFileKey();
		const sealer = new Sealer(core, key, uuidBytes(uploadId), layout, bytes, this.batchBytes);
		// The digest needs every chunk, so it is computed up front: one SHA-256
		// pass, a chunk copy at a time.
		const digest = b64(await plaintextDigest(core, blobOf(bytes)));
		const first = await sealer.batch(1);
		const item = await this.startSession(uploadId, {
			...startFields(file, uploadId, raw),
			part_sha256: first.map((p) => p.sha256),
		});
		const verdict = startVerdict(item);
		if (verdict.kind === "fallback") throw new DirectFallback(verdict.reason);
		if (verdict.kind === "completed")
			return { attachment: item.attachment } as AttachmentResponse;
		if (verdict.kind === "put")
			return this.transfer(
				uploadId,
				sealer,
				{ parts: first, urls: item.urls },
				() => digest,
				file.baseHash,
			);
		if (verdict.kind === "assembled")
			return this.transfer(uploadId, sealer, "assembled", () => digest, file.baseHash);
		throw itemError(item);
	}

	/** Format v3 with its restarts, or SEAL_V2 (`format_unsupported`, or a
	 *  core whose digest chunk is not its segment size). */
	private async uploadV3(
		core: SegmentCore,
		file: UploadFile,
	): Promise<AttachmentResponse | null | typeof SEAL_V2> {
		const size = file.bytes.byteLength;
		const layout = core.layout(size, core.partSizeFor(size));
		if (!layout) throw new DirectFallback("too_large");
		if (layout.partSize !== core.hashChunk) return SEAL_V2;
		for (let attempt = 1; ; attempt++) {
			try {
				return await this.uploadV3Once(core, layout, file);
			} catch (e) {
				if (!(e instanceof SealedLengthChanged)) throw e;
				rlog().info("api", `Direct v3 upload restarts | attempt=${attempt}`);
				if (attempt >= V3_SEAL_ATTEMPTS) throw new DirectFallback("sealed_length_changed");
			}
		}
	}

	/** Format v3, one session: pass 1 measures every segment's sealed length,
	 *  start sends them and answers the server's part plan, pass 2 seals part
	 *  by part as planned. SEAL_V2 when the server answers
	 *  `format_unsupported` (no session opened). A segment sealing to another
	 *  length than pass 1 throws SealedLengthChanged after the session is
	 *  aborted. */
	private async uploadV3Once(
		core: SegmentCore,
		layout: SegmentLayout,
		file: UploadFile,
	): Promise<AttachmentResponse | null | typeof SEAL_V2> {
		const sealedLens = await sealedLensV3(core, layout.count, plainReader(file.bytes, layout));
		const uploadId = crypto.randomUUID();
		const { raw, key } = await newFileKey();
		const item = await this.startSession(uploadId, {
			...startFields(file, uploadId, raw),
			format: 3,
			sealed_lens: sealedLens,
		});
		const verdict = startVerdict(item);
		if (verdict.kind === "fallback") throw new DirectFallback(verdict.reason);
		if (verdict.kind === "completed")
			return { attachment: item.attachment } as AttachmentResponse;
		if (verdict.kind === "v2") return SEAL_V2;
		if (verdict.kind !== "put" && verdict.kind !== "assembled") throw itemError(item);
		const plan = planOf(item, layout.count);
		if (verdict.kind === "put" && !plan) {
			await this.abort(uploadId);
			throw new DirectFallback("bad_plan");
		}
		const sealer = new V3Sealer(
			core,
			key,
			uuidBytes(uploadId),
			layout,
			file.bytes,
			this.batchBytes,
			plan ?? [],
			sealedLens,
		);
		if (verdict.kind === "assembled") {
			// Storage holds every part already: only the digest is missing.
			const digest = b64(await plaintextDigest(core, blobOf(file.bytes)));
			return this.transfer(uploadId, sealer, "assembled", () => digest, file.baseHash);
		}
		return this.transfer(uploadId, sealer, null, () => sealer.digest(), file.baseHash);
	}

	/** A start answer's item, or the error that ends the file. A start lost
	 *  in transport or failed with a 5xx may have opened the session (its id
	 *  is ours, so it can be named): `directCall` aborts it before the
	 *  fallback, or its declared bytes would count against the quota twice. */
	private async startSession(uploadId: string, body: Item): Promise<Item> {
		const start = await this.directCall(
			"/attachment-uploads/direct",
			{ uploads: [body] },
			uploadId,
		);
		return firstItem(start.json, "uploads");
	}

	/** PUTs every part of an opened session (`first`, already presigned by
	 *  start, when given; none when storage already `assembled` it), then
	 *  completes it. Every answer that ends this upload aborts its session:
	 *  the client never resumes one (the next sync starts anew), and an open
	 *  session's declared bytes count against the quota for 24 h, so a retry
	 *  of the same file would see them twice. A no-op on a session that did
	 *  complete. */
	private async transfer(
		uploadId: string,
		sealer: Sealer,
		first: { parts: SealedPart[]; urls: unknown } | null | "assembled",
		digest: () => string,
		baseHash: string | undefined,
	): Promise<AttachmentResponse | null> {
		try {
			// part-urls presigns one batch at a time, so at most one batch is
			// held sealed.
			let next = first === "assembled" ? sealer.parts + 1 : 1;
			if (first && first !== "assembled") {
				await this.putParts(uploadId, first.parts, first.urls);
				next += first.parts.length;
			}
			while (next <= sealer.parts) {
				const batch = await sealer.batch(next);
				await this.putParts(uploadId, batch, await this.partUrls(uploadId, batch));
				next += batch.length;
			}
		} catch (e) {
			await this.abort(uploadId);
			throw e instanceof DirectFallback ||
				e instanceof SealedLengthChanged ||
				!fallbackWorthy(e)
				? e
				: new DirectFallback("transfer");
		}
		try {
			return await this.complete(uploadId, digest(), sealer, baseHash);
		} catch (e) {
			await this.abort(uploadId);
			throw e;
		}
	}

	/** A direct route call; a fallback-worthy failure becomes DirectFallback
	 *  (the caller aborts any session it holds). `opening` names the session
	 *  a start may have opened before failing in transport or with a 5xx: it
	 *  is aborted here, since the caller never learned it exists. */
	private async directCall(
		route: string,
		body: unknown,
		opening?: string,
	): Promise<RequestUrlResponse> {
		try {
			return await this.send("POST", route, body);
		} catch (e) {
			if (!fallbackWorthy(e)) throw e;
			if (opening && startMayHaveOpened(failureOf(e))) await this.abort(opening);
			throw new DirectFallback(`status=${statusOf(e) ?? "none"}`);
		}
	}

	private async partUrls(uploadId: string, parts: SealedPart[]): Promise<unknown> {
		const resp = await this.directCall(`/attachment-uploads/${uploadId}/part-urls`, {
			parts: parts.map((p) => ({ n: p.n, sha256: p.sha256 })),
		});
		return (resp.json as { urls?: unknown }).urls;
	}

	/** PUTs each part to its URL. A refused or dropped PUT (an expired or
	 *  rotated URL, a lost connection) re-asks part-urls for that part once;
	 *  a second failure gives up. */
	private async putParts(uploadId: string, parts: SealedPart[], urls: unknown): Promise<void> {
		const byN = urlsByPart(urls);
		for (const part of parts) {
			let url = byN.get(part.n);
			if (!url) throw new DirectFallback("missing_part_url");
			let status = await this.putPart(url, part);
			if (!partPutOk(status)) {
				url = urlsByPart(await this.partUrls(uploadId, [part])).get(part.n);
				status = url ? await this.putPart(url, part) : 0;
			}
			if (!partPutOk(status)) {
				rlog().warn("api", `Direct part PUT refused | status=${status} part=${part.n}`);
				throw new DirectFallback("part_put");
			}
			// Release the sealed bytes as soon as storage holds them.
			part.sealed = new Uint8Array(0);
		}
	}

	private async putPart(url: string, part: SealedPart): Promise<number> {
		// The URL signs this exact length and checksum: requestUrl sends the
		// body's own Content-Length, and S3 refuses any other size or digest.
		try {
			const resp = await this.storage({
				method: "PUT",
				url,
				headers: { "x-amz-checksum-sha256": part.sha256 },
				body: part.sealed.buffer.slice(
					part.sealed.byteOffset,
					part.sealed.byteOffset + part.sealed.byteLength,
				),
			});
			return resp.status;
		} catch {
			// Storage rejects only on transport. Retried like a refusal: the
			// part is the same bytes under the same checksum, and giving up
			// here would send the whole file through the server route.
			rlog().warn("api", `Direct part PUT lost in transport | part=${part.n}`);
			return 0;
		}
	}

	private async complete(
		uploadId: string,
		digest: string,
		sealer: Sealer,
		baseHash: string | undefined,
	): Promise<AttachmentResponse | null> {
		let resealed = false;
		for (let attempt = 1; ; attempt++) {
			let resp: RequestUrlResponse;
			try {
				resp = await this.sendComplete("/attachment-uploads/complete", {
					uploads: [
						{ upload_id: uploadId, plaintext_digest: digest, ...baseField(baseHash) },
					],
				});
			} catch (e) {
				if (!fallbackWorthy(e)) throw e;
				throw new DirectFallback(`complete status=${statusOf(e) ?? "none"}`);
			}
			const item = firstItem(resp.json, "uploads");
			// The core's complete rules: only 404 upload_superseded is done
			// without a row (the caller aborts the session before any fallback).
			const verdict = completeVerdict(item, attempt, resealed);
			if (verdict.kind === "done")
				return { attachment: item.attachment } as AttachmentResponse;
			if (verdict.kind === "superseded") return null;
			if (verdict.kind === "fallback") throw new DirectFallback(verdict.reason);
			if (verdict.kind === "retry") {
				await sleep(verdict.waitMs);
				continue;
			}
			if (verdict.kind === "reseal") {
				resealed = true;
				const { missing } = verdict;
				try {
					// Batch by batch, as the first pass: one part-urls call for
					// every missing part passes the server's sealed bound (413)
					// past 64 MiB, and sealing them all at once holds the whole
					// file sealed beside its plaintext.
					for (let at = 0; at < missing.length; ) {
						const parts = await sealer.batchOf(missing, at);
						await this.putParts(uploadId, parts, await this.partUrls(uploadId, parts));
						at += parts.length;
					}
				} catch (e) {
					throw e instanceof DirectFallback ? e : new DirectFallback("missing_parts");
				}
				continue;
			}
			throw itemError(item);
		}
	}

	/** A complete call, retried when it fails in transport: the complete may
	 *  have committed or still be running, and both routes' completes are
	 *  idempotent (a replay answers with the committed row), so a retry costs
	 *  one request where an abort would roll a running commit back and send
	 *  the whole file again. Any HTTP answer is the caller's. */
	private async sendComplete(path: string, body?: unknown): Promise<RequestUrlResponse> {
		for (let attempt = 1; ; attempt++) {
			try {
				return await this.send("POST", path, body);
			} catch (e) {
				const wait = statusOf(e) === undefined ? completeTransportRetryMs(attempt) : null;
				if (wait === null) throw e;
				await sleep(wait);
			}
		}
	}

	/** Abort before fallback (spec section 5): frees the session's declared
	 *  bytes before the server route's start counts them. Best effort: the
	 *  24 h sweep reclaims a session this cannot reach. */
	async abort(uploadId: string): Promise<void> {
		try {
			await this.send("DELETE", `/attachment-uploads/${uploadId}`);
		} catch (e) {
			rlog().info(
				"api",
				`Upload abort failed, left to the sweep | status=${statusOf(e) ?? "none"}`,
			);
		}
	}

	// ── Server-sealed chunked upload ─────────────────────────────────────

	/** Upload through the server's parts route: one session, every part PUT
	 *  through Phoenix in order (at most one part's copy held at a time),
	 *  complete. The route for a file over the single-request ceiling when
	 *  direct transfer is off or refused. Null, as from `upload`, when a
	 *  complete whose answer was lost committed and a later write replaced
	 *  the file since (404 upload_superseded): done, the newer write stands. */
	async chunkedUpload(
		path: string,
		bytes: ArrayBuffer,
		mimeType: string,
		mtime: number,
		/** As for `upload`. */
		baseHash?: string,
	): Promise<AttachmentResponse | null> {
		const startResp = await this.send("POST", "/attachment-uploads", {
			path,
			size_bytes: bytes.byteLength,
			mime_type: mimeType,
			mtime,
		});
		const {
			upload_id: id,
			part_size: partSize,
			part_count: count,
		} = startResp.json as {
			upload_id: string;
			part_size: number;
			part_count: number;
		};
		const put = (n: number) =>
			this.send(
				"PUT",
				`/attachment-uploads/${id}/parts/${n}`,
				bytes.slice((n - 1) * partSize, Math.min(n * partSize, bytes.byteLength)),
			);
		// The core's superseded rule, shared with the direct route.
		const complete = async (): Promise<AttachmentResponse | null> => {
			try {
				const resp = await this.sendComplete(
					`/attachment-uploads/${id}/complete`,
					baseHash ? baseField(baseHash) : undefined,
				);
				return resp.json as AttachmentResponse;
			} catch (e) {
				if (superseded(failureOf(e))) return null;
				throw e;
			}
		};
		try {
			for (let n = 1; n <= count; n++) await put(n);
			try {
				return await complete();
			} catch (e) {
				const body = errorBody(e);
				if (statusOf(e) !== 409 || body.error !== CODES.missingParts) throw e;
				for (const n of Array.isArray(body.missing) ? (body.missing as number[]) : [])
					await put(n);
				return await complete();
			}
		} catch (e) {
			await this.abort(id);
			throw e;
		}
	}

	// ── Direct download ──────────────────────────────────────────────────

	/** Download one attachment straight from storage and open it locally,
	 *  format v2 or v3. Throws DirectFallback when the server route should
	 *  serve it (a v1 row, the flag off, a direct failure); a 410
	 *  blob_missing, 503 verify_pending (also `reason: read_busy`) or 404 is
	 *  thrown as the same error `GET ?raw=1` gives. The bytes are only
	 *  returned once every segment opened: nothing reaches the vault from a
	 *  partial or broken download (a failed decrypt or inflate included). */
	async download(path: string): Promise<AttachmentDetail> {
		let core: SegmentCore;
		try {
			core = await segmentCore();
		} catch {
			throw new DirectFallback("no_wasm_core");
		}
		const first = await this.target(path);
		try {
			try {
				return await this.downloadPinned(core, path, first);
			} catch (e) {
				// A changed file restarts from segment 0, once, rather than
				// splicing segments of two versions.
				if (e instanceof TargetChanged)
					return await this.downloadPinned(core, path, e.target);
				throw e;
			}
		} catch (e) {
			if (e instanceof DirectFallback) throw e;
			rlog().warn("pull", `Direct download failed, using the server: ${noteRef(path)}`);
			throw new DirectFallback("open_failed");
		}
	}

	/** The pinned target's stored file, opened for reading (v3: its sealed
	 *  segment index checked and decrypted), or a fallback. */
	private async storedOf(core: SegmentCore, pinned: Item): Promise<StoredFile> {
		const format = targetFormat(pinned);
		const key = await importFileKey(new Uint8Array(base64ToArrayBuffer(str(pinned.file_key))));
		let stored: StoredFile;
		try {
			stored = await openStored(
				core,
				key,
				uuidBytes(str(pinned.upload_id)),
				Number(pinned.size_bytes),
				Number(pinned.segment_size),
				format === 3
					? new Uint8Array(base64ToArrayBuffer(str(pinned.segment_index)))
					: undefined,
			);
		} catch {
			throw new DirectFallback(format === 3 ? "bad_index" : "bad_layout");
		}
		if (stored.reader.count !== pinned.segment_count) {
			stored.reader.free();
			throw new DirectFallback("bad_layout");
		}
		return stored;
	}

	/** One pass over a pinned target: ranged GETs of whole sealed segments
	 *  (v3: runs of adjacent segments), each opened through engram_core's
	 *  reader as it lands, into one buffer of the plaintext size. An expired
	 *  or refused link (403) is re-asked: the same version continues, a
	 *  changed one throws TargetChanged. */
	private async downloadPinned(
		core: SegmentCore,
		path: string,
		pinned: Item,
	): Promise<AttachmentDetail> {
		const stored = await this.storedOf(core, pinned);
		try {
			let url = str(pinned.url);
			const get = async (start: number, end: number): Promise<Bytes> => {
				const headers = { Range: `bytes=${start}-${end - 1}` };
				let resp = await this.storage({ method: "GET", url, headers });
				if (resp.status === 403) {
					const fresh = await this.target(path);
					if (targetChanged(pinned, fresh)) throw new TargetChanged(fresh);
					url = str(fresh.url);
					resp = await this.storage({ method: "GET", url, headers });
				}
				if (!segmentGetOk(resp.status))
					throw new DirectFallback(`storage GET status=${resp.status}`);
				return new Uint8Array(resp.arrayBuffer);
			};
			const out = new Uint8Array(Number(pinned.size_bytes));
			let at = 0;
			await readSegments(core, stored, get, (plain) => {
				out.set(plain, at);
				at += plain.length;
			});
			return {
				path,
				bytes: out.buffer,
				content_hash: pinned.content_hash as string | undefined,
				mime_type: str(pinned.mime_type),
				size_bytes: out.byteLength,
				mtime: Number(pinned.mtime ?? 0),
				updated_at: str(pinned.updated_at),
			};
		} finally {
			stored.reader.free();
		}
	}

	/** download-targets for one path, listing the formats this client reads:
	 *  the servable target, or the per-item refusal thrown as the error
	 *  `?raw=1` would give. An item past the response's segment index cap is
	 *  asked for again, a few times. */
	private async target(path: string): Promise<Item> {
		for (let attempt = 1; ; attempt++) {
			let resp: RequestUrlResponse;
			try {
				resp = await this.send("POST", "/attachments/download-targets", {
					paths: [path],
					formats: READ_FORMATS,
				});
			} catch (e) {
				if (fallbackWorthy(e))
					throw new DirectFallback(`targets status=${statusOf(e) ?? "none"}`);
				throw e;
			}
			const item = firstItem(resp.json, "targets");
			const verdict = targetVerdict(item);
			if (verdict.kind === "fallback") throw new DirectFallback(verdict.reason);
			if (verdict.kind === "refused") throw itemError(item);
			if (verdict.kind === "ok") return item;
			if (attempt >= TARGET_ATTEMPTS) throw new DirectFallback("targets_retry");
			await sleep(TARGET_RETRY_MS);
		}
	}
}

/** One file to upload, as the caller hands it over. */
interface UploadFile {
	path: string;
	bytes: ArrayBuffer;
	mimeType: string;
	mtime: number;
	baseHash?: string;
}

/** `base_hash` where an upload carries it; no field when there is none to send. */
export const baseField = (baseHash: string | undefined): { base_hash?: string } =>
	baseHash ? { base_hash: baseHash } : {};

/** The start fields every format sends. */
const startFields = (file: UploadFile, uploadId: string, raw: Bytes): Item => ({
	client_upload_id: uploadId,
	path: file.path,
	size_bytes: file.bytes.byteLength,
	mime_type: file.mimeType,
	mtime: file.mtime,
	file_key: b64(raw),
});
