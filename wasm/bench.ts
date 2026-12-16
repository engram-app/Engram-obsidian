// Before/after bench for the attachment hash and base64 encode, min of 5 runs:
//   bun --preload ./wasm/bun-plugin.ts wasm/bench.ts
//   node --experimental-transform-types --import ./wasm/node-hooks.mjs wasm/bench.ts
//   (Node 22.18+, V8; the vendored segments.ts uses parameter properties,
//   which strip-only mode refuses)
import { fnv1aBase64Js } from "../src/content-hash";
import { loadWasmCore, wasmCore } from "../src/wasm-core";

// Copy of arrayBufferToBase64Js: src/api.ts imports "obsidian", which only
// exists inside the app.
function toBase64Js(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	const parts: string[] = [];
	for (let i = 0; i < bytes.length; i += 0x8000) {
		parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
	}
	return btoa(parts.join(""));
}

const loadMs = await loadWasmCore();
const core = wasmCore()!;
const runtime = typeof Bun !== "undefined" ? `bun ${Bun.version}` : `node ${process.version}`;
console.log(`${runtime}  wasm load ${loadMs.toFixed(2)} ms`);
for (const mb of [1, 10]) {
	const data = new Uint8Array(mb * 1024 * 1024);
	for (let i = 0; i < data.length; i++) data[i] = (i * 2654435761) >>> 24;
	const buf = data.buffer;
	if (core.fnv1aBase64(buf) !== fnv1aBase64Js(buf)) throw new Error("hash parity");
	if (core.base64(buf) !== toBase64Js(buf)) throw new Error("base64 parity");
	const cases: [string, () => unknown][] = [
		["ts fnv1aBase64", () => fnv1aBase64Js(buf)],
		["wasm fnv1a_b64", () => core.fnv1aBase64(buf)],
		["ts arrayBufferToBase64", () => toBase64Js(buf)],
		["wasm b64_encode", () => core.base64(buf)],
	];
	const native = (data as { toBase64?: () => string }).toBase64;
	if (native) cases.push(["native toBase64", () => native.call(data)]);
	for (const [name, fn] of cases) {
		for (let w = 0; w < 3; w++) fn(); // warm the JIT tiers
		let wall = Infinity;
		let cpu = Infinity;
		let heap = 0;
		for (let r = 0; r < 5; r++) {
			const h0 = process.memoryUsage().heapUsed;
			const c0 = process.cpuUsage();
			const t0 = performance.now();
			fn();
			wall = Math.min(wall, performance.now() - t0);
			const c = process.cpuUsage(c0);
			cpu = Math.min(cpu, (c.user + c.system) / 1000);
			heap = Math.max(heap, process.memoryUsage().heapUsed - h0);
		}
		console.log(
			`${mb} MB  ${name.padEnd(24)} wall ${wall.toFixed(2)} ms  cpu ${cpu.toFixed(2)} ms  heap +${(heap / 1048576).toFixed(2)} MB`,
		);
	}
}

// Attachment formats v2 and v3 (engram_core via wasm): the plaintext digest's
// framing moved from TS onto the core, and direct uploads seal per 8 MiB
// segment with WebCrypto AES-GCM (v3: framed and zstd-compressed by the core
// first). Before = the old TS framing (removed from content-hash.ts), after =
// WebCrypto chunk hashes + engram_core's `of_chunk_hashes`.
const { plaintextDigest, sealSegment, sealSegmentV3 } = await import(
	"../src/direct-transfer-core/segments"
);
async function digestTsBefore(buffer: ArrayBuffer): Promise<Uint8Array> {
	const chunk = 8 * 1024 * 1024;
	const count = Math.ceil(buffer.byteLength / chunk);
	const framed = new Uint8Array(4 + 32 * count);
	new DataView(framed.buffer).setUint32(0, count, false);
	for (let i = 0; i < count; i++) {
		const start = i * chunk;
		const end = Math.min(start + chunk, buffer.byteLength);
		framed.set(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(buffer, start, end - start))), 4 + 32 * i);
	}
	return new Uint8Array(await crypto.subtle.digest("SHA-256", framed));
}
const seg = core.segment;
const key = await crypto.subtle.importKey("raw", new Uint8Array(32), "AES-GCM", false, ["encrypt"]);
for (const mb of [10, 50]) {
	const data = new Uint8Array(mb * 1024 * 1024);
	for (let i = 0; i < data.length; i++) data[i] = (i * 2654435761) >>> 24;
	const before = await digestTsBefore(data.buffer);
	// Built once, outside the timing: the plugin hands the core a view of the
	// file it already holds (attachment-transfer.ts `blobOf`), not a copy.
	const blob = new Blob([data]);
	const after = await plaintextDigest(seg, blob);
	if (before.join() !== after.join()) throw new Error("digest parity");
	const layout = seg.layout(data.length, seg.partSizeFor(data.length))!;
	const up = new Uint8Array(16);
	const cases: [string, () => Promise<unknown>][] = [
		["ts digest framing (before)", () => digestTsBefore(data.buffer)],
		["wasm digest framing (after)", () => plaintextDigest(seg, blob)],
		[
			"seal all segments (webcrypto)",
			async () => {
				for (let i = 0; i < layout.count; i++) {
					const at = i * layout.partSize;
					await sealSegment(seg, key, up, i, layout.count, data.subarray(at, at + layout.plainLen(i)));
				}
			},
		],
		[
			"seal all segments v3 (zstd + webcrypto)",
			async () => {
				for (let i = 0; i < layout.count; i++) {
					const at = i * layout.partSize;
					await sealSegmentV3(seg, key, up, i, layout.count, data.subarray(at, at + layout.plainLen(i)));
				}
			},
		],
	];
	for (const [name, fn] of cases) {
		await fn();
		let wall = Infinity;
		for (let r = 0; r < 5; r++) {
			const t0 = performance.now();
			await fn();
			wall = Math.min(wall, performance.now() - t0);
		}
		console.log(`${mb} MB  ${name.padEnd(30)} wall ${wall.toFixed(2)} ms`);
	}
}
