import { wasmCore } from "./wasm-core";

/** Fast string hash (FNV-1a 32-bit). Not cryptographic — just for content
 *  change detection.
 *
 *  Lives in its own module rather than in sync.ts so a consumer that needs only
 *  a content hash (the debug snapshot, and shortly the LCA record) does not pull
 *  the entire sync engine into its import graph. `sync.ts` re-exports it, so
 *  existing importers are unaffected. */
export function fnv1a(s: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

// Char codes of the standard base64 alphabet. A typed-array table measured
// 10-20% faster than String#charCodeAt in this loop (JSC and V8).
const B64 = Uint8Array.from(
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/",
	(c) => c.charCodeAt(0),
);
const PAD = 61; // "="

/** `fnv1a(base64(bytes))` without building the base64 string. Runs in the
 *  Rust core when it has loaded (1.0-1.4x faster: FNV is one serial multiply
 *  chain, so the JIT is already near the floor), else in JS. */
export function fnv1aBase64(buffer: ArrayBuffer): number {
	return wasmCore()?.fnv1aBase64(buffer) ?? fnv1aBase64Js(buffer);
}

/** JS implementation of `fnv1aBase64`. The attachment
 *  sync hash has always been fnv1a over the padded standard base64 (what the
 *  push side hashes), so a raw download must produce the same number; building
 *  the string first costs ~65 ms/MB in `arrayBufferToBase64` (bun), this ~3 ms/MB. */
export function fnv1aBase64Js(buffer: ArrayBuffer): number {
	const b = new Uint8Array(buffer);
	const full = b.length - (b.length % 3);
	let h = 0x811c9dc5;
	let i = 0;
	for (; i < full; i += 3) {
		const v = (b[i]! << 16) | (b[i + 1]! << 8) | b[i + 2]!;
		h = Math.imul(h ^ B64[v >>> 18]!, 0x01000193);
		h = Math.imul(h ^ B64[(v >>> 12) & 63]!, 0x01000193);
		h = Math.imul(h ^ B64[(v >>> 6) & 63]!, 0x01000193);
		h = Math.imul(h ^ B64[v & 63]!, 0x01000193);
	}
	const rest = b.length - full;
	if (rest > 0) {
		const v = (b[i]! << 16) | (rest === 2 ? b[i + 1]! << 8 : 0);
		h = Math.imul(h ^ B64[v >>> 18]!, 0x01000193);
		h = Math.imul(h ^ B64[(v >>> 12) & 63]!, 0x01000193);
		h = Math.imul(h ^ (rest === 2 ? B64[(v >>> 6) & 63]! : PAD), 0x01000193);
		h = Math.imul(h ^ PAD, 0x01000193);
	}
	return h >>> 0;
}

/** Lowercase hex of a byte array. The one byte-to-hex mapper — this loop was
 *  re-implemented in four modules before landing here. */
export function bytesToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Plaintext chunk size of the v2 attachment digest. Fixed by the server
 *  (`HASH_CHUNK` in engram_core), independent of any transfer part size. */
const DIGEST_CHUNK = 8 * 1024 * 1024;

/** The v2 plaintext digest of an attachment, lowercase hex: SHA-256 over the
 *  4-byte big-endian chunk count followed by each 8 MiB chunk's SHA-256 (an
 *  empty file has count 0 and no chunks). The server keys it into the row's
 *  `content_hash`, which this client cannot compute; sending the digest lets
 *  the server compare for us (`POST /attachments/hash-match`).
 *
 *  Web Crypto, not the wasm core: SHA-256 is native there and runs per chunk,
 *  which is the whole reason the format hashes chunks (spec 2026-12-09
 *  section 4); only the 4-byte framing is ours. Pinned to the server's golden
 *  vectors in tests/attachment-digest.test.ts. */
export async function plaintextDigestHex(buffer: ArrayBuffer): Promise<string> {
	const count = Math.ceil(buffer.byteLength / DIGEST_CHUNK);
	const framed = new Uint8Array(4 + 32 * count);
	new DataView(framed.buffer).setUint32(0, count, false);
	for (let i = 0; i < count; i++) {
		const start = i * DIGEST_CHUNK;
		const end = Math.min(start + DIGEST_CHUNK, buffer.byteLength);
		const chunk = await crypto.subtle.digest(
			"SHA-256",
			new Uint8Array(buffer, start, end - start),
		);
		framed.set(new Uint8Array(chunk), 4 + 32 * i);
	}
	return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", framed)));
}

/** SHA-256 of a UTF-8 string as lowercase hex (Web Crypto). */
export async function sha256Hex(input: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
	return bytesToHex(new Uint8Array(digest));
}
