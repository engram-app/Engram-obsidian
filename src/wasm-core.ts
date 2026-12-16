// Rust core (wasm/), compiled to wasm32 and inlined into main.js by esbuild's
// binary loader: Obsidian installs only main.js/manifest.json/styles.css, so a
// sidecar .wasm file would never reach users. Optional by design: until
// loadWasmCore() resolves, or if it rejects (no WebAssembly, a CSP without
// 'wasm-unsafe-eval', a corrupt build), every caller stays on its JS path, and
// the callers that have no JS path (attachment format v2: direct-to-storage
// transfer, the hash-match digest) use the server route instead.
import bundledWasm from "../wasm/engram_core.wasm";

interface Exports {
	memory: WebAssembly.Memory;
	buf_ptr(): number;
	out_ptr(): number;
	hashes_ptr(): number;
	fnv1a_b64(h: number, len: number): number;
	b64_encode(len: number): number;
	seg_overhead(): number;
	seg_hash_chunk(): number;
	seg_max_parts(): number;
	seg_part_size_for(size: number): number;
	seg_count(size: number, partSize: number): number;
	seg_sealed_size(size: number, partSize: number): number;
	seg_plain_len(size: number, partSize: number, index: number): number;
	seg_sealed_len(size: number, partSize: number, index: number): number;
	seg_sealed_offset(size: number, partSize: number, index: number): number;
	seg_aad(index: number, count: number): number;
	seg_digest(n: number): number;
}

/** Where each segment of a stored or new attachment lies, plain and sealed
 *  (engram_core `segment::Layout`). */
export interface SegmentLayout {
	readonly size: number;
	readonly partSize: number;
	readonly count: number;
	readonly sealedSize: number;
	plainLen(index: number): number;
	sealedLen(index: number): number;
	sealedOffset(index: number): number;
}

/** Attachment content format v2, from engram_core (`wasm/src/segment.rs`).
 *  The plugin holds no copy of these rules: AES-GCM runs in WebCrypto, and
 *  only the bytes it needs (AAD, offsets, the digest framing) come from here. */
export interface SegmentCore {
	/** Bytes a sealed segment adds: nonce(12) + tag(16). */
	readonly overhead: number;
	/** Plaintext chunk of the v2 digest; fixed, unrelated to the part size. */
	readonly hashChunk: number;
	/** Most segments one file may have (S3's part ceiling). */
	readonly maxParts: number;
	/** The part size a new upload of `size` bytes uses. */
	partSizeFor(size: number): number;
	/** `null` when the format refuses it (over `maxParts` segments, a zero
	 *  part size, or a number that is not a whole byte count). */
	layout(size: number, partSize: number): SegmentLayout | null;
	/** Segment `index` of `count`'s AAD for a 16-byte upload id; throws on an
	 *  index past the count. */
	aad(uploadId: Uint8Array, index: number, count: number): Uint8Array<ArrayBuffer>;
	/** The v2 plaintext digest from concatenated 32-byte chunk SHA-256s. */
	digest(chunkHashes: Uint8Array): Uint8Array<ArrayBuffer>;
}

export interface WasmCore {
	/** Same value as fnv1aBase64Js. */
	fnv1aBase64(buffer: ArrayBuffer): number;
	/** Same string as arrayBufferToBase64Js. */
	base64(buffer: ArrayBuffer): string;
	segment: SegmentCore;
}

// Must match BUF_LEN in wasm/src/lib.rs. A multiple of 3, so both the hash and
// the encoding resume across windows with no inner padding.
const WIN = 3 * 16 * 1024;
const HASH_LEN = 32;

let core: WasmCore | undefined;
let loading: Promise<unknown> | undefined;

export function wasmCore(): WasmCore | undefined {
	return core;
}

/** The core once a load that is under way settles (undefined if it fails or
 *  none was started). For callers with no JS path, so the first sync after
 *  plugin load does not route around a core that is a few ms from ready. */
export async function whenWasmCore(): Promise<WasmCore | undefined> {
	if (core || !loading) return core;
	await loading.catch(() => undefined);
	return core;
}

/** Test seam: back to the JS paths. */
export function resetWasmCore(): void {
	core = undefined;
	loading = undefined;
}

/** Instantiate the core and return the time it took (ms). Async on purpose:
 *  Chromium refuses synchronous compiles of modules over 4 KB on the main
 *  thread, and this keeps that limit irrelevant as the core grows. Rejects
 *  (leaving the JS paths in charge) if the module fails to compile or fails
 *  its known-answer self-check. */
export function loadWasmCore(bytes: Uint8Array = bundledWasm): Promise<number> {
	const p = instantiate(bytes);
	loading = p;
	return p;
}

async function instantiate(bytes: Uint8Array): Promise<number> {
	const t0 = performance.now();
	const { instance } = await WebAssembly.instantiate(bytes);
	const ex = instance.exports as unknown as Exports;
	// The core allocates on none of these paths, so memory should never grow;
	// if it ever did, the old views would detach, so they are rebuilt then.
	let buffer: ArrayBuffer | undefined;
	let input!: Uint8Array<ArrayBuffer>;
	let output!: Uint8Array<ArrayBuffer>;
	let hashes!: Uint8Array<ArrayBuffer>;
	const views = () => {
		if (buffer !== ex.memory.buffer) {
			buffer = ex.memory.buffer;
			input = new Uint8Array(buffer, ex.buf_ptr(), WIN);
			output = new Uint8Array(buffer, ex.out_ptr(), (WIN / 3) * 4);
			hashes = new Uint8Array(buffer, ex.hashes_ptr(), HASH_LEN * ex.seg_max_parts());
		}
	};
	views();
	// Base64 is ASCII, so UTF-8 decodes it exactly, and V8's UTF-8 ASCII fast
	// path is ~17x quicker than its latin1 decoder (node 22).
	const ascii = new TextDecoder();
	// -1 is every size export's refusal.
	const size = (n: number, what: string): number => {
		if (n < 0) throw new RangeError(`attachment format refuses ${what}`);
		return n;
	};

	const segment: SegmentCore = {
		overhead: ex.seg_overhead(),
		hashChunk: ex.seg_hash_chunk(),
		maxParts: ex.seg_max_parts(),
		partSizeFor: (n) => size(ex.seg_part_size_for(n), "this size"),
		layout(n, partSize) {
			const count = ex.seg_count(n, partSize);
			if (count < 0) return null;
			return {
				size: n,
				partSize,
				count,
				sealedSize: size(ex.seg_sealed_size(n, partSize), "this size"),
				plainLen: (i) => size(ex.seg_plain_len(n, partSize, i), `segment ${i}`),
				sealedLen: (i) => size(ex.seg_sealed_len(n, partSize, i), `segment ${i}`),
				sealedOffset: (i) => size(ex.seg_sealed_offset(n, partSize, i), `segment ${i}`),
			};
		},
		aad(uploadId, index, count) {
			if (uploadId.length !== 16) throw new RangeError("upload id must be 16 bytes");
			views();
			input.set(uploadId);
			const len = size(ex.seg_aad(index >>> 0, count >>> 0), `segment ${index} of ${count}`);
			return output.slice(0, len);
		},
		digest(chunkHashes) {
			if (chunkHashes.length % HASH_LEN !== 0) throw new RangeError("not whole hashes");
			views();
			if (chunkHashes.length > hashes.length) throw new RangeError("file too large");
			hashes.set(chunkHashes);
			const len = size(ex.seg_digest(chunkHashes.length / HASH_LEN), "these hashes");
			return output.slice(0, len);
		},
	};

	const candidate: WasmCore = {
		fnv1aBase64(buf) {
			const b = new Uint8Array(buf);
			views();
			let h = 0x811c9dc5;
			for (let i = 0; i < b.length; i += WIN) {
				const chunk = b.subarray(i, i + WIN);
				input.set(chunk);
				h = ex.fnv1a_b64(h, chunk.length);
			}
			return h >>> 0;
		},
		base64(buf) {
			const b = new Uint8Array(buf);
			views();
			const parts: string[] = [];
			for (let i = 0; i < b.length; i += WIN) {
				const chunk = b.subarray(i, i + WIN);
				input.set(chunk);
				parts.push(ascii.decode(output.subarray(0, ex.b64_encode(chunk.length))));
			}
			return parts.join("");
		},
		segment,
	};
	// Known answers: "hello" -> "aGVsbG8=", and fnv1a("aGVsbG8="); an empty
	// file's v2 digest (SHA-256 of a zero u32) and a one-segment AAD's tail.
	const hello = new TextEncoder().encode("hello").buffer;
	if (candidate.base64(hello) !== "aGVsbG8=" || candidate.fnv1aBase64(hello) !== 0x9c39cc4e) {
		throw new Error("wasm core failed its self-check");
	}
	const empty = segment.digest(new Uint8Array(0));
	const aad = segment.aad(new Uint8Array(16), 0, 1);
	if (
		empty[0] !== 0xdf ||
		empty[31] !== 0x19 ||
		aad.length !== 45 ||
		aad[44] !== 1 ||
		segment.overhead !== 28
	) {
		throw new Error("wasm core failed its segment self-check");
	}
	core = candidate;
	return performance.now() - t0;
}
