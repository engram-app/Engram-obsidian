// Rust core (wasm/), compiled to wasm32 and inlined into main.js gzip-
// compressed (wasm/inline-wasm.mjs): Obsidian installs only
// main.js/manifest.json/styles.css, so a sidecar .wasm file would never reach
// users. Loaded lazily, on the first work that asks for it: the CRDT stack
// awaits it before it starts (main.ts), so every projected note's frontmatter
// is the backend's canonical block; attachment work asks too. The built-in
// DecompressionStream unpacks it, then it compiles.
// Optional by design: until the load resolves, or if it fails (no
// WebAssembly, no DecompressionStream, as on iOS before 16.4, a CSP without
// 'wasm-unsafe-eval', a corrupt build), every caller stays on its JS path, and
// the callers that have no JS path (attachment formats v2 and v3: direct-to-
// storage transfer, the hash-match digest) use the server route instead.
// The frontmatter block falls back to the old `yaml` render in that case
// (frontmatter-codec.ts), which can differ from the server's bytes.

import bundledWasm from "../wasm/engram_core.wasm";
import { type BlockEmitter, useCanonicalEmitter } from "./crdt/frontmatter-codec";
import type {
	Bytes,
	SegmentCore,
	SegmentLayout,
	SegmentReader,
} from "./direct-transfer-core/segments";
import { errMsg } from "./error-util";
import { rlog } from "./remote-log";
import { RequestTimeoutError, withTimeout } from "./with-timeout";

export type { SegmentCore, SegmentLayout, SegmentReader };

interface Exports {
	memory: WebAssembly.Memory;
	// This crate's own (wasm/src/wasm_abi.rs).
	buf_ptr(): number;
	b64_out_ptr(): number;
	fnv1a_b64(h: number, len: number): number;
	b64_encode(len: number): number;
	// engram_wasm's segment ABI, formats v2 and v3 (the web app's module
	// exports the same; Engram native/engram_wasm/src/abi.rs).
	in_ptr(): number;
	out_ptr(): number;
	hashes_ptr(): number;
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
	data_ptr(len: number): number;
	body_ptr(): number;
	v3_overhead(): number;
	v3_sealed_len(len: number): number;
	v3_frame(len: number): number;
	v3_aad(index: number, count: number, plainLen: number): number;
	v3_index_aad(count: number): number;
	v3_index_sealed_len(size: number): number;
	rd_open2(size: number, partSize: number): number;
	rd_open3(size: number, len: number): number;
	rd_count(h: number): number;
	rd_offset(h: number, i: number): number;
	rd_sealed_len(h: number, i: number): number;
	rd_plain_len(h: number, i: number): number;
	rd_admit(h: number, i: number, sealedLen: number): number;
	rd_body(h: number, i: number, len: number): number;
	rd_finish(h: number): number;
	rd_free(h: number): void;
	// Its canonical frontmatter block (engram_core::frontmatter_emit).
	fm_emit(len: number): number;
}

export interface WasmCore {
	/** Same value as fnv1aBase64Js. */
	fnv1aBase64(buffer: ArrayBuffer): number;
	/** Same string as arrayBufferToBase64Js. */
	base64(buffer: ArrayBuffer): string;
	/** Attachment content formats v2 and v3 (engram_core), behind the shared
	 *  direct-transfer core's interface. */
	segment: SegmentCore;
	/** The canonical frontmatter block (engram_core::frontmatter_emit, the
	 *  backend's serializer): same contract as `emitFrontmatter`. */
	frontmatterBlock: BlockEmitter;
}

// Must match BUF_LEN in wasm/src/lib.rs. A multiple of 3, so both the hash and
// the encoding resume across windows with no inner padding.
const WIN = 3 * 16 * 1024;
const HASH_LEN = 32;
const UPLOAD_ID = 16;
// A record's kind in `fm_emit`'s input (engram_wasm's FM_* constants).
const FM_VALUE = 0;
const FM_RAW = 1;
const FM_ABSENT = 2;

let core: WasmCore | undefined;
let loading: Promise<unknown> | undefined;
/** The load as callers wait for it: never rejects, and bounded. One promise
 *  per plugin start, so a stuck load costs the deadline once, not once per
 *  reconnect or attachment. */
let settled: Promise<void> | undefined;
/** The deadline passed: frontmatter keeps the JS render until the plugin next
 *  starts, even if the core lands later. A session never changes formats. */
let jsRender = false;

/** How long callers wait for the core. The module is inlined, so only a stalled
 *  decompress or compile takes this long; sync must start regardless. */
export const WASM_CORE_WAIT_MS = 5_000;

/** The core if it has loaded. The first call starts the lazy load and
 *  answers undefined, so a sync caller (the attachment hash, base64) stays on
 *  JS until the core lands. */
export function wasmCore(): WasmCore | undefined {
	if (!core) void startWasmCore();
	return core;
}

/** The lazy load, started once. A failure or a passed deadline is logged once
 *  and leaves every caller on its JS path or the server route. */
function startWasmCore(): Promise<void> {
	settled ??= withTimeout(loading ?? loadWasmCore(), WASM_CORE_WAIT_MS).then(
		() => undefined,
		(e: unknown) => {
			if (!(e instanceof RequestTimeoutError)) {
				rlog().warn("lifecycle", `wasm core unavailable, using JS: ${errMsg(e)}`);
				return;
			}
			jsRender = true;
			rlog().warn(
				"lifecycle",
				`wasm core not ready after ${WASM_CORE_WAIT_MS} ms, using the JS frontmatter render until the next start`,
			);
		},
	);
	return settled;
}

/** The core once its load settles, or undefined if it failed or is still not
 *  there at the deadline (a later call sees a core that landed since). For callers with no JS path, so the first sync after
 *  plugin load does not route around a core that is a few ms from ready. */
export async function whenWasmCore(): Promise<WasmCore | undefined> {
	if (core) return core;
	await startWasmCore();
	return core;
}

/** Test seam: forget the core; the next caller loads it again. */
export function resetWasmCore(): void {
	core = undefined;
	loading = undefined;
	settled = undefined;
	jsRender = false;
	useCanonicalEmitter(null);
}

/** The wasm core is missing (no WebAssembly, a CSP, a failed self-check):
 *  no client-sealed format can run, so the caller takes the server route. */
export class SegmentCoreUnavailable extends Error {
	constructor() {
		super("attachment format core unavailable");
		this.name = "SegmentCoreUnavailable";
	}
}

/** The attachment format core once loaded; rejects with
 *  SegmentCoreUnavailable when it cannot load. */
export async function segmentCore(): Promise<SegmentCore> {
	const loaded = await whenWasmCore();
	if (!loaded) throw new SegmentCoreUnavailable();
	return loaded.segment;
}

/** Unpack, instantiate and self-check the core; resolves with the time it
 *  took (ms). Callers use `whenWasmCore`/`segmentCore`, which start it
 *  lazily; this is the test seam (bytes may be gzip or a raw module). Async
 *  on purpose: Chromium refuses synchronous compiles of modules over 4 KB on
 *  the main thread. Rejects (leaving the JS paths in charge) if the bytes do
 *  not unpack, the module fails to compile, or it fails its known-answer
 *  self-check. */
export function loadWasmCore(bytes: Uint8Array = bundledWasm): Promise<number> {
	const p = instantiate(bytes);
	loading = p;
	return p;
}

/** The module's bytes: gzip (the bundle's form) unpacked by the built-in
 *  DecompressionStream, or a raw module as is. */
async function moduleBytes(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
	if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new Uint8Array(bytes);
	if (typeof DecompressionStream !== "function")
		throw new Error("no DecompressionStream to unpack the wasm core");
	const stream = new Blob([new Uint8Array(bytes)])
		.stream()
		.pipeThrough(new DecompressionStream("gzip"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function instantiate(bytes: Uint8Array): Promise<number> {
	const t0 = performance.now();
	const { instance } = await WebAssembly.instantiate(await moduleBytes(bytes));
	const ex = instance.exports as unknown as Exports;
	// Format v3's exports allocate (a segment's plaintext and its zstd frame,
	// up to 8 MiB each), so any call may grow memory, which detaches the old
	// buffer: the fixed windows are rebuilt whenever the buffer changed, and
	// the DATA and BODY views are made fresh right after the call that placed
	// them.
	let buffer: ArrayBuffer | undefined;
	let input!: Uint8Array<ArrayBuffer>;
	let b64Out!: Uint8Array<ArrayBuffer>;
	let idIn!: Uint8Array<ArrayBuffer>;
	let output!: Uint8Array<ArrayBuffer>;
	let hashes!: Uint8Array<ArrayBuffer>;
	const views = () => {
		if (buffer !== ex.memory.buffer) {
			buffer = ex.memory.buffer;
			input = new Uint8Array(buffer, ex.buf_ptr(), WIN);
			b64Out = new Uint8Array(buffer, ex.b64_out_ptr(), (WIN / 3) * 4);
			idIn = new Uint8Array(buffer, ex.in_ptr(), UPLOAD_ID);
			output = new Uint8Array(buffer, ex.out_ptr(), 64);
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
	const setUploadId = (uploadId: Uint8Array) => {
		if (uploadId.length !== UPLOAD_ID) throw new RangeError("upload id must be 16 bytes");
		views();
		idIn.set(uploadId);
	};
	/** `len` bytes of OUT after a call that wrote them. */
	const out = (len: number): Bytes => {
		views();
		return output.slice(0, len);
	};
	/** Copies `chunk` into DATA (refused past 8 MiB + 1); returns its length. */
	const data = (chunk: Uint8Array): number => {
		const ptr = ex.data_ptr(chunk.length);
		if (ptr === 0) throw new RangeError("attachment format refuses this segment size");
		new Uint8Array(ex.memory.buffer, ptr, chunk.length).set(chunk);
		return chunk.length;
	};
	/** A copy of BODY's first `len` bytes after `v3_frame`, `rd_body` or `fm_emit`. */
	const body = (len: number): Bytes =>
		new Uint8Array(ex.memory.buffer, ex.body_ptr(), len).slice();
	const utf8In = new TextEncoder();
	// A leading U+FEFF is the block's text, not an encoding mark.
	const utf8Out = new TextDecoder("utf-8", { ignoreBOM: true });
	// One record per key of the order, repeats included (Rust dedupes, so no
	// rule is copied here): `len | key | kind | len | payload`, u32 BE lengths.
	const frontmatterBlock: BlockEmitter = (order, values, raws) => {
		const own = (m: Record<string, string>, k: string) =>
			// biome-ignore lint/suspicious/noPrototypeBuiltins: Object.hasOwn needs lib ES2022, we target ES2021
			Object.prototype.hasOwnProperty.call(m, k) ? m[k] : undefined;
		let len = 0;
		const recs = order.map((k) => {
			const raw = own(raws, k);
			const value = own(values, k);
			const kind = raw !== undefined ? FM_RAW : value !== undefined ? FM_VALUE : FM_ABSENT;
			const rec = { key: utf8In.encode(k), kind, payload: utf8In.encode(raw ?? value ?? "") };
			len += 9 + rec.key.length + rec.payload.length;
			return rec;
		});
		const ptr = ex.data_ptr(len);
		if (ptr === 0) return null;
		// data_ptr may have grown memory: take the buffer after it.
		const bytes = new Uint8Array(ex.memory.buffer, ptr, len);
		const dv = new DataView(ex.memory.buffer, ptr, len);
		let at = 0;
		const put = (s: Uint8Array) => {
			dv.setUint32(at, s.length);
			bytes.set(s, at + 4);
			at += 4 + s.length;
		};
		for (const { key, kind, payload } of recs) {
			put(key);
			bytes[at++] = kind;
			put(payload);
		}
		return utf8Out.decode(body(size(ex.fm_emit(len), "this frontmatter")));
	};

	const reader = (h: number): SegmentReader | null => {
		if (h < 0) return null;
		const count = size(ex.rd_count(h), "this reader");
		return {
			count,
			offset: (i) => size(ex.rd_offset(h, i), `segment ${i}`),
			sealedLen: (i) => size(ex.rd_sealed_len(h, i), `segment ${i}`),
			plainLen: (i) => size(ex.rd_plain_len(h, i), `segment ${i}`),
			admit: (i, sealedLen) => ex.rd_admit(h, i, sealedLen) === 0,
			body(i, decrypted) {
				const n = ex.rd_body(h, i, data(decrypted));
				return n < 0 ? null : body(n);
			},
			finish: () => ex.rd_finish(h) === 0,
			free: () => ex.rd_free(h),
		};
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
			setUploadId(uploadId);
			return out(size(ex.seg_aad(index >>> 0, count >>> 0), `segment ${index} of ${count}`));
		},
		digest(chunkHashes) {
			if (chunkHashes.length % HASH_LEN !== 0) throw new RangeError("not whole hashes");
			views();
			if (chunkHashes.length > hashes.length) throw new RangeError("file too large");
			hashes.set(chunkHashes);
			return out(size(ex.seg_digest(chunkHashes.length / HASH_LEN), "these hashes"));
		},
		v3SealedLen: (plain) => size(ex.v3_sealed_len(data(plain)), "this segment"),
		v3Frame: (plain) => body(size(ex.v3_frame(data(plain)), "this segment")),
		v3Aad(uploadId, index, count, plainLen) {
			setUploadId(uploadId);
			return out(
				size(ex.v3_aad(index >>> 0, count >>> 0, plainLen), `segment ${index} of ${count}`),
			);
		},
		v3IndexAad(uploadId, count) {
			setUploadId(uploadId);
			return out(size(ex.v3_index_aad(count >>> 0), "this index"));
		},
		v3IndexSealedLen: (n) => size(ex.v3_index_sealed_len(n), "this size"),
		reader2: (n, partSize) => reader(ex.rd_open2(n, partSize)),
		reader3: (n, indexPlain) => reader(ex.rd_open3(n, data(indexPlain))),
	};

	const candidate: WasmCore = {
		fnv1aBase64(buf) {
			const b = new Uint8Array(buf);
			let h = 0x811c9dc5;
			for (let i = 0; i < b.length; i += WIN) {
				const chunk = b.subarray(i, i + WIN);
				views();
				input.set(chunk);
				h = ex.fnv1a_b64(h, chunk.length);
			}
			return h >>> 0;
		},
		base64(buf) {
			const b = new Uint8Array(buf);
			const parts: string[] = [];
			for (let i = 0; i < b.length; i += WIN) {
				const chunk = b.subarray(i, i + WIN);
				views();
				input.set(chunk);
				const len = ex.b64_encode(chunk.length);
				parts.push(ascii.decode(b64Out.subarray(0, len)));
			}
			return parts.join("");
		},
		segment,
		frontmatterBlock,
	};
	// Known answers: "hello" -> "aGVsbG8=", and fnv1a("aGVsbG8="); an empty
	// file's v2 digest (SHA-256 of a zero u32), a one-segment AAD's final flag
	// in each format, and v3's overhead (a module without the v3 exports
	// fails here instead of mid-upload).
	const hello = new TextEncoder().encode("hello").buffer;
	if (candidate.base64(hello) !== "aGVsbG8=" || candidate.fnv1aBase64(hello) !== 0x9c39cc4e) {
		throw new Error("wasm core failed its self-check");
	}
	const empty = segment.digest(new Uint8Array(0));
	const aad = segment.aad(new Uint8Array(UPLOAD_ID), 0, 1);
	const aad3 = segment.v3Aad(new Uint8Array(UPLOAD_ID), 0, 1, 0);
	if (
		empty[0] !== 0xdf ||
		empty[31] !== 0x19 ||
		aad.length !== 45 ||
		aad[44] !== 1 ||
		segment.overhead !== 28 ||
		aad3.length !== 52 ||
		aad3[47] !== 1 ||
		ex.v3_overhead() !== 29
	) {
		throw new Error("wasm core failed its segment self-check");
	}
	// A repeated key written once, as a dash list (a module without the
	// frontmatter exports fails here, before any note is projected).
	if (frontmatterBlock(["t", "t"], { t: '["a"]' }, {}) !== "t:\n  - a\n") {
		throw new Error("wasm core failed its frontmatter self-check");
	}
	core = candidate;
	if (!jsRender) useCanonicalEmitter(frontmatterBlock);
	return performance.now() - t0;
}
