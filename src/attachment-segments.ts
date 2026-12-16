// Attachment content format v2 on the client: seal and open AES-256-GCM
// segments with WebCrypto (hardware AES everywhere, mobile included), using
// the AAD, framing and layout of engram_core through the wasm core. Nothing
// here defines a format rule; spec: Engram
// docs/superpowers/specs/2026-12-09-direct-s3-attachments.md section 4.
import { bytesToHex } from "./content-hash";
import { type SegmentCore, type SegmentLayout, whenWasmCore } from "./wasm-core";

const NONCE = 12;

/** Bytes WebCrypto accepts (a view over a plain ArrayBuffer). */
export type Bytes = Uint8Array<ArrayBuffer>;

/** The wasm core is missing (no WebAssembly, a CSP, a failed self-check):
 *  nothing in format v2 can run, so the caller takes the server route. */
export class SegmentCoreUnavailable extends Error {
	constructor() {
		super("attachment format core unavailable");
		this.name = "SegmentCoreUnavailable";
	}
}

/** A segment failed to open or the object broke a reader rule (wrong
 *  length, index, upload or key). Never retried as is: the bytes are wrong. */
export class SegmentOpenError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SegmentOpenError";
	}
}

export async function segmentCore(): Promise<SegmentCore> {
	const core = await whenWasmCore();
	if (!core) throw new SegmentCoreUnavailable();
	return core.segment;
}

/** A UUID's 16 raw bytes (the AAD binds the upload id in this form). */
export function uuidBytes(uuid: string): Bytes {
	const hex = uuid.replace(/-/g, "");
	if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new RangeError("not a UUID");
	const out = new Uint8Array(16);
	for (let i = 0; i < 16; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return out;
}

export function importFileKey(raw: Bytes): Promise<CryptoKey> {
	if (raw.length !== 32) throw new RangeError("file key must be 32 bytes");
	return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** A fresh random 256-bit file key: the raw bytes (sent once, at start, over
 *  TLS) and the WebCrypto key that seals with them. */
export async function newFileKey(): Promise<{ raw: Bytes; key: CryptoKey }> {
	const raw = crypto.getRandomValues(new Uint8Array(32));
	return { raw, key: await importFileKey(raw) };
}

/** Segment `index` of `count`, sealed: `nonce(12) || ciphertext || tag(16)`.
 *  `nonce` is for the golden-vector tests only; real seals draw a fresh one. */
export async function sealSegment(
	core: SegmentCore,
	key: CryptoKey,
	uploadId: Bytes,
	index: number,
	count: number,
	plain: Bytes,
	nonce: Bytes = crypto.getRandomValues(new Uint8Array(NONCE)),
): Promise<Bytes> {
	const additionalData = core.aad(uploadId, index, count);
	const ct = new Uint8Array(
		await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData }, key, plain),
	);
	const out = new Uint8Array(NONCE + ct.length);
	out.set(nonce);
	out.set(ct, NONCE);
	return out;
}

/** Opens one segment as segment `index` of `count` of this upload (random
 *  access, as engram_core `segment::open`). A whole-file read goes through
 *  `openSegments`, which adds the reader rules. */
export async function openSegment(
	core: SegmentCore,
	key: CryptoKey,
	uploadId: Bytes,
	index: number,
	count: number,
	sealed: Bytes,
): Promise<Bytes> {
	try {
		if (sealed.length < core.overhead) throw new Error("short");
		const additionalData = core.aad(uploadId, index, count);
		return new Uint8Array(
			await crypto.subtle.decrypt(
				{ name: "AES-GCM", iv: sealed.subarray(0, NONCE), additionalData },
				key,
				sealed.subarray(NONCE),
			),
		);
	} catch {
		throw new SegmentOpenError(`segment ${index} of ${count} failed to open`);
	}
}

/** Opens a whole file segment by segment into one buffer of its plaintext
 *  size. `segment(i)` yields segment i's sealed bytes (a ranged GET, or a
 *  slice of an object in memory), so at most one sealed segment is held next
 *  to the output. Reader rules by construction: every index once, in order,
 *  each exactly its layout length, the final one last, and (for an object
 *  in memory) nothing trailing. */
export async function openSegments(
	core: SegmentCore,
	key: CryptoKey,
	uploadId: Bytes,
	layout: SegmentLayout,
	segment: (index: number) => Promise<Bytes>,
): Promise<Bytes> {
	const out = new Uint8Array(layout.size);
	let at = 0;
	for (let i = 0; i < layout.count; i++) {
		const sealed = await segment(i);
		if (sealed.length !== layout.sealedLen(i)) {
			throw new SegmentOpenError(`segment ${i} has the wrong length`);
		}
		const plain = await openSegment(core, key, uploadId, i, layout.count, sealed);
		out.set(plain, at);
		at += plain.length;
	}
	if (at !== layout.size) throw new SegmentOpenError("plaintext size mismatch");
	return out;
}

/** `openSegments` over a whole sealed object already in memory. */
export function openObject(
	core: SegmentCore,
	key: CryptoKey,
	uploadId: Bytes,
	layout: SegmentLayout,
	object: Bytes,
): Promise<Bytes> {
	if (object.length !== layout.sealedSize) {
		return Promise.reject(new SegmentOpenError("sealed object has the wrong length"));
	}
	return openSegments(core, key, uploadId, layout, async (i) => {
		const at = layout.sealedOffset(i);
		return object.subarray(at, at + layout.sealedLen(i));
	});
}

/** SHA-256 of each `hashChunk` plaintext chunk (WebCrypto, native), framed
 *  into the v2 digest by engram_core. A 0-byte file has no chunks. */
export async function plaintextDigest(core: SegmentCore, bytes: ArrayBuffer): Promise<Bytes> {
	const count = Math.ceil(bytes.byteLength / core.hashChunk);
	const hashes = new Uint8Array(32 * count);
	for (let i = 0; i < count; i++) {
		const start = i * core.hashChunk;
		const end = Math.min(start + core.hashChunk, bytes.byteLength);
		const h = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes, start, end - start));
		hashes.set(new Uint8Array(h), 32 * i);
	}
	return core.digest(hashes);
}

/** The v2 plaintext digest as lowercase hex (`POST /attachments/hash-match`). */
export async function plaintextDigestHex(bytes: ArrayBuffer): Promise<string> {
	return bytesToHex(await plaintextDigest(await segmentCore(), bytes));
}
