// Attachment byte transfer beyond the single-request routes:
//  - direct to storage (Engram spec 2026-12-09, sections 5 and 6): the plugin
//    seals content format v2 itself, PUTs the parts to presigned UploadPart
//    URLs and downloads through version-pinned presigned GETs, so attachment
//    bytes stop passing through Phoenix;
//  - the server-sealed chunked parts route (`/api/attachment-uploads`), the
//    fallback for a file over the single-request ceiling. Without it a file
//    over 11 MB never synced from Obsidian.
// Presigned URLs, file keys and plaintext digests are bearer secrets: nothing
// here logs them, and storage errors leave through `redactSecrets`.
import type { RequestUrlResponse } from "obsidian";
import {
	type Bytes,
	importFileKey,
	newFileKey,
	openSegments,
	plaintextDigest,
	sealSegment,
	segmentCore,
	uuidBytes,
} from "./attachment-segments";
import { arrayBufferToBase64, base64ToArrayBuffer } from "./base64";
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
	partPutOk,
	partsFrom,
	segmentGetOk,
	startMayHaveOpened,
	startVerdict,
	str,
	superseded,
	targetChanged,
	targetVerdict,
	urlsByPart,
} from "./direct-transfer-core/core";
import { errorBody, statusOf } from "./error-util";
import { LimitExceededError, parseLimitExceededError } from "./limit-error";
import { noteRef } from "./note-ref";
import { rlog } from "./remote-log";
import type { AttachmentDetail, AttachmentResponse } from "./types";
import type { SegmentCore, SegmentLayout } from "./wasm-core";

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

interface SealedPart {
	n: number;
	sealed: Bytes;
	sha256: string;
}

/** The file's parts sealed on demand under one key and upload id. A part is
 *  sealed once and kept only until its PUT lands (a re-seal draws a new nonce,
 *  so it would not match the checksum already signed into its URL). */
class Sealer {
	constructor(
		private readonly core: SegmentCore,
		private readonly key: CryptoKey,
		private readonly uploadId: Bytes,
		readonly layout: SegmentLayout,
		private readonly bytes: ArrayBuffer,
		private readonly batchBytes: number,
	) {}

	async seal(n: number): Promise<SealedPart> {
		const i = n - 1;
		const at = i * this.layout.partSize;
		const plain = new Uint8Array(this.bytes, at, this.layout.plainLen(i));
		const sealed = await sealSegment(
			this.core,
			this.key,
			this.uploadId,
			i,
			this.layout.count,
			plain,
		);
		return { n, sealed, sha256: await sha256b64(sealed) };
	}

	/** Seals parts `from..` until the next would pass the batch bound (always
	 *  at least one). */
	batch(from: number): Promise<SealedPart[]> {
		return this.sealWhile(partsFrom(from, this.layout.count));
	}

	/** `batch` over a list of part numbers, from `ns[at]`. */
	batchOf(ns: readonly number[], at: number): Promise<SealedPart[]> {
		return this.sealWhile((k) => ns[at + k]);
	}

	/** What one part-urls call may presign (the core's `nextBatch`), sealed
	 *  one part at a time. */
	private async sealWhile(next: (k: number) => number | undefined): Promise<SealedPart[]> {
		const out: SealedPart[] = [];
		for (const n of nextBatch(next, (m) => this.layout.sealedLen(m - 1), this.batchBytes))
			out.push(await this.seal(n));
		return out;
	}
}

export class AttachmentTransfer {
	constructor(
		private readonly send: Send,
		private readonly storage: StorageFetch,
		/** Sealed bytes per start or part-urls call (a test seam; the
		 *  server's bound is the default). */
		private readonly batchBytes = DIRECT_BATCH_BYTES,
	) {}

	// ── Direct upload ────────────────────────────────────────────────────

	/** Seal, PUT and complete one file straight to storage. Resolves with the
	 *  committed attachment (null when a retried complete found the session
	 *  completed and its row since replaced: done, the next pass compares the
	 *  path). Throws DirectFallback for the spec's fallback triggers, after
	 *  aborting any session it opened; any other error is the upload's own. */
	async upload(
		path: string,
		bytes: ArrayBuffer,
		mimeType: string,
		mtime: number,
	): Promise<AttachmentResponse | null> {
		let core: SegmentCore;
		try {
			core = await segmentCore();
		} catch {
			throw new DirectFallback("no_wasm_core");
		}
		const layout = core.layout(bytes.byteLength, core.partSizeFor(bytes.byteLength));
		// Past the format's ceiling: the server route gives the plan refusal.
		if (!layout) throw new DirectFallback("too_large");
		const uploadId = crypto.randomUUID();
		const { raw, key } = await newFileKey();
		const sealer = new Sealer(core, key, uuidBytes(uploadId), layout, bytes, this.batchBytes);
		// The digest needs every chunk, so it is computed up front: one SHA-256
		// pass, no plaintext copy.
		const digest = b64(await plaintextDigest(core, bytes));
		let first = await sealer.batch(1);

		// A start lost in transport or failed with a 5xx may have opened the
		// session (its id is ours, so it can be named): abort it before the
		// fallback, or its declared bytes count against the quota twice.
		const start = await this.directCall(
			"/attachment-uploads/direct",
			{
				uploads: [
					{
						client_upload_id: uploadId,
						path,
						size_bytes: bytes.byteLength,
						mime_type: mimeType,
						mtime,
						file_key: b64(raw),
						part_sha256: first.map((p) => p.sha256),
					},
				],
			},
			uploadId,
		);
		const item = firstItem(start.json, "uploads");
		const verdict = startVerdict(item);
		if (verdict.kind === "fallback") throw new DirectFallback(verdict.reason);
		if (verdict.kind === "completed")
			return { attachment: item.attachment } as AttachmentResponse;
		if (verdict.kind === "refused") throw itemError(item);
		if (verdict.kind === "put") {
			try {
				// Start presigned the first batch; part-urls presigns the rest,
				// one batch at a time, so at most one batch is held sealed.
				let next = first.length + 1;
				await this.putParts(uploadId, first, item.urls);
				first = [];
				while (next <= layout.count) {
					const batch = await sealer.batch(next);
					const urls = await this.partUrls(uploadId, batch);
					await this.putParts(uploadId, batch, urls);
					next += batch.length;
				}
			} catch (e) {
				await this.abort(uploadId);
				throw e instanceof DirectFallback || !fallbackWorthy(e)
					? e
					: new DirectFallback("transfer");
			}
		}
		try {
			return await this.complete(uploadId, digest, sealer);
		} catch (e) {
			// Every answer that ends this upload aborts its session: the client
			// never resumes one (the next sync starts anew), and an open
			// session's declared bytes count against the quota for 24 h, so a
			// retry of the same file would see them twice. A no-op on a session
			// that did complete.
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
	): Promise<AttachmentResponse | null> {
		let resealed = false;
		for (let attempt = 1; ; attempt++) {
			let resp: RequestUrlResponse;
			try {
				resp = await this.sendComplete("/attachment-uploads/complete", {
					uploads: [{ upload_id: uploadId, plaintext_digest: digest }],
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
				return (await this.sendComplete(`/attachment-uploads/${id}/complete`))
					.json as AttachmentResponse;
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

	/** Download one attachment straight from storage and open it locally.
	 *  Throws DirectFallback when the server route should serve it (a v1 row,
	 *  the flag off, a direct failure); a 410 blob_missing, 503 verify_pending
	 *  or 404 is thrown as the same error `GET ?raw=1` gives. The bytes are
	 *  only returned once every segment opened: nothing reaches the vault
	 *  from a partial or broken download. */
	async download(path: string): Promise<AttachmentDetail> {
		let core: SegmentCore;
		try {
			core = await segmentCore();
		} catch {
			throw new DirectFallback("no_wasm_core");
		}
		let target = await this.target(path);
		for (let restart = 0; ; restart++) {
			const layout = core.layout(Number(target.size_bytes), Number(target.segment_size));
			if (!layout || layout.count !== target.segment_count)
				throw new DirectFallback("bad_layout");
			const key = await importFileKey(
				new Uint8Array(base64ToArrayBuffer(String(target.file_key))),
			);
			const pinned = target;
			let url = String(pinned.url);
			let changed = false;
			try {
				const bytes = await openSegments(
					core,
					key,
					uuidBytes(String(pinned.upload_id)),
					layout,
					async (i) => {
						const at = layout.sealedOffset(i);
						const range = `bytes=${at}-${at + layout.sealedLen(i) - 1}`;
						let resp = await this.storage({
							method: "GET",
							url,
							headers: { Range: range },
						});
						if (resp.status === 403) {
							// Expired or refused link: ask again. The same version
							// continues; a changed file restarts from segment 0.
							const fresh = await this.target(path);
							if (targetChanged(pinned, fresh)) {
								target = fresh;
								changed = true;
								throw new DirectFallback("changed");
							}
							url = String(fresh.url);
							resp = await this.storage({
								method: "GET",
								url,
								headers: { Range: range },
							});
						}
						if (!segmentGetOk(resp.status)) {
							throw new DirectFallback(`storage GET status=${resp.status}`);
						}
						return new Uint8Array(resp.arrayBuffer);
					},
				);
				return {
					path,
					bytes: bytes.buffer,
					content_hash: target.content_hash as string | undefined,
					mime_type: str(target.mime_type),
					size_bytes: bytes.byteLength,
					mtime: Number(target.mtime ?? 0),
					updated_at: str(target.updated_at),
				};
			} catch (e) {
				if (changed && restart === 0) continue;
				if (e instanceof DirectFallback) throw e;
				rlog().warn("pull", `Direct download failed, using the server: ${noteRef(path)}`);
				throw new DirectFallback("open_failed");
			}
		}
	}

	/** download-targets for one path: the servable target, or the per-item
	 *  refusal thrown as the error `?raw=1` would give. */
	private async target(path: string): Promise<Item> {
		let resp: RequestUrlResponse;
		try {
			resp = await this.send("POST", "/attachments/download-targets", { paths: [path] });
		} catch (e) {
			if (fallbackWorthy(e))
				throw new DirectFallback(`targets status=${statusOf(e) ?? "none"}`);
			throw e;
		}
		const item = firstItem(resp.json, "targets");
		const verdict = targetVerdict(item);
		if (verdict.kind === "fallback") throw new DirectFallback(verdict.reason);
		if (verdict.kind === "refused") throw itemError(item);
		return item;
	}
}
