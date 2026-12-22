import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { arrayBufferToBase64, arrayBufferToBase64Js } from "../src/api";
import { fnv1a, fnv1aBase64, fnv1aBase64Js } from "../src/content-hash";
import { emitFrontmatter } from "../src/crdt/frontmatter-codec";
import { rlog } from "../src/remote-log";
import {
	loadWasmCore,
	resetWasmCore,
	SegmentCoreUnavailable,
	segmentCore,
	WASM_CORE_WAIT_MS,
	wasmCore,
	whenWasmCore,
} from "../src/wasm-core";
import bundledWasm from "../wasm/engram_core.wasm";
import { slowWasm } from "./helpers/slow-wasm";

// Every implementation of the attachment hash and of base64 encode must agree
// byte for byte with an independent oracle (node's Buffer): a hash that drifts
// makes every attachment look locally modified and re-upload.
const oracle = (b: Uint8Array) =>
	Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("base64");

function random(n: number): Uint8Array {
	const out = new Uint8Array(n);
	for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, i + 65536));
	return out;
}

const inputs: [string, Uint8Array][] = [
	["empty", new Uint8Array(0)],
	["all 256 byte values", Uint8Array.from({ length: 256 }, (_, i) => i)],
	// One past a 48 KiB window boundary, so chunking must resume mid-stream.
	["window + 1", random(3 * 16 * 1024 + 1)],
	["1 MB random", random(1 << 20)],
	["10 MB random", random(10 << 20)],
];
for (let n = 1; n <= 8; n++) {
	inputs.push([`padding len ${n}`, new Uint8Array(n).map((_, i) => 250 - i * 31)]);
}

beforeAll(async () => {
	await loadWasmCore();
});
afterAll(() => resetWasmCore());

describe("wasm core loads", () => {
	test("instantiates from the bundled bytes", () => {
		expect(wasmCore()).toBeDefined();
	});
});

/** The committed module, uncompressed (what CI rebuilds byte for byte). */
const rawWasm = new Uint8Array(
	readFileSync(join(import.meta.dir, "..", "wasm", "engram_core.wasm")),
);

describe("the bundle carries the core gzip-compressed", () => {
	test("the inlined bytes are a gzip stream, well under half the module", () => {
		expect([bundledWasm[0], bundledWasm[1]]).toEqual([0x1f, 0x8b]);
		expect(bundledWasm.length).toBeLessThan(rawWasm.length / 2);
	});

	test("they unpack to exactly the committed module", async () => {
		const stream = new Blob([bundledWasm.slice()])
			.stream()
			.pipeThrough(new DecompressionStream("gzip"));
		const out = new Uint8Array(await new Response(stream).arrayBuffer());
		expect(out.length).toBe(rawWasm.length);
		expect(Buffer.compare(out, rawWasm)).toBe(0);
	});
});

describe("lazy load", () => {
	test("nothing instantiates until the first caller asks for the core", async () => {
		resetWasmCore();
		const spy = spyOn(WebAssembly, "instantiate");
		try {
			expect(spy).not.toHaveBeenCalled();
			const core = await whenWasmCore();
			expect(core).toBeDefined();
			expect(spy).toHaveBeenCalledTimes(1);
			// Once: later callers reuse it.
			await whenWasmCore();
			await segmentCore();
			expect(spy).toHaveBeenCalledTimes(1);
		} finally {
			spy.mockRestore();
		}
	});

	test("concurrent first callers share one load", async () => {
		resetWasmCore();
		const spy = spyOn(WebAssembly, "instantiate");
		try {
			const sync = wasmCore();
			const [a, b, c] = await Promise.all([whenWasmCore(), segmentCore(), whenWasmCore()]);
			expect(sync).toBeUndefined();
			expect(a).toBeDefined();
			expect(c).toBe(a);
			expect(b).toBe(a!.segment);
			expect(spy).toHaveBeenCalledTimes(1);
		} finally {
			spy.mockRestore();
		}
	});

	test("a sync caller starts the load and stays on JS until it lands", async () => {
		resetWasmCore();
		expect(wasmCore()).toBeUndefined();
		expect(await whenWasmCore()).toBeDefined();
		expect(wasmCore()).toBeDefined();
	});

	test("without DecompressionStream the core is unavailable: JS hash, server routes", async () => {
		resetWasmCore();
		const saved = globalThis.DecompressionStream;
		// @ts-expect-error simulating a runtime without the Compression Streams API
		delete globalThis.DecompressionStream;
		try {
			await expect(segmentCore()).rejects.toBeInstanceOf(SegmentCoreUnavailable);
			expect(wasmCore()).toBeUndefined();
			const b = Uint8Array.from([1, 2, 3, 4]);
			expect(fnv1aBase64(b.buffer)).toBe(fnv1a(oracle(b)));
		} finally {
			globalThis.DecompressionStream = saved;
			resetWasmCore();
			await loadWasmCore();
		}
	});
});

describe("a load that does not settle", () => {
	const quoted = () => emitFrontmatter(["yes"], { yes: "1" });
	const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

	test("callers go on without the core at the deadline, logged once", async () => {
		expect(WASM_CORE_WAIT_MS).toBe(5_000);
		const slow = slowWasm();
		const warn = spyOn(rlog(), "warn");
		try {
			const waiting = whenWasmCore();
			await slow.expire();
			expect(await waiting).toBeUndefined();
			await expect(segmentCore()).rejects.toBeInstanceOf(SegmentCoreUnavailable);
			expect(await whenWasmCore()).toBeUndefined();
			expect(await slow.loads()).toBe(1);
			const lines = warn.mock.calls.filter((c) => String(c[1]).includes("wasm core"));
			expect(lines.length).toBe(1);
			expect(String(lines[0]![1])).toContain("not ready after 5000 ms");
			expect(quoted()).toBe("yes: 1\n");
		} finally {
			warn.mockRestore();
			slow.restore();
			await loadWasmCore();
		}
	});

	test("one that lands late serves attachments, never the frontmatter render", async () => {
		const slow = slowWasm();
		try {
			const waiting = whenWasmCore();
			await slow.expire();
			expect(await waiting).toBeUndefined();
			slow.release();
			for (let i = 0; i < 200 && !wasmCore(); i++) await later(10);
			expect(await segmentCore()).toBeDefined();
			expect(quoted()).toBe("yes: 1\n");
		} finally {
			slow.restore();
			await loadWasmCore();
		}
		// The next start (a fresh load) uses the canonical render again.
		expect(quoted()).toBe("'yes': 1\n");
	});

	test("one that lands before the deadline is used for both", async () => {
		const slow = slowWasm();
		try {
			const waiting = whenWasmCore();
			slow.release();
			expect(await waiting).toBeDefined();
			expect(quoted()).toBe("'yes': 1\n");
		} finally {
			slow.restore();
			await loadWasmCore();
		}
	});
});

describe("module shape", () => {
	const mod = new WebAssembly.Module(rawWasm);

	test("imports nothing from its host (zstd and ring linked in)", () => {
		expect(WebAssembly.Module.imports(mod)).toEqual([]);
	});

	test("exports engram_wasm's segment ABI for formats v2 and v3", () => {
		const names = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
		for (const n of [
			"in_ptr",
			"out_ptr",
			"hashes_ptr",
			"data_ptr",
			"body_ptr",
			"seg_aad",
			"seg_digest",
			"v3_sealed_len",
			"v3_frame",
			"v3_aad",
			"v3_index_aad",
			"v3_index_sealed_len",
			"rd_open2",
			"rd_open3",
			"rd_body",
			"rd_finish",
			"rd_free",
			"buf_ptr",
			"b64_out_ptr",
			"fnv1a_b64",
			"b64_encode",
		])
			expect(names.has(n)).toBe(true);
	});

	test("exports the canonical frontmatter ABI", () => {
		const names = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
		for (const n of ["data_ptr", "fm_emit", "body_ptr"]) expect(names.has(n)).toBe(true);
	});
});

for (const [impl, hash] of [
	["js", fnv1aBase64Js],
	["wasm", (b: ArrayBuffer) => wasmCore()!.fnv1aBase64(b)],
	["dispatch", fnv1aBase64],
] as const) {
	describe(`fnv1aBase64 (${impl})`, () => {
		for (const [name, bytes] of inputs) {
			test(name, () => {
				expect(hash(bytes.buffer as ArrayBuffer)).toBe(fnv1a(oracle(bytes)));
			});
		}
	});
}

for (const [impl, encode] of [
	["js", arrayBufferToBase64Js],
	["wasm", (b: ArrayBuffer) => wasmCore()!.base64(b)],
	["dispatch", arrayBufferToBase64],
] as const) {
	describe(`arrayBufferToBase64 (${impl})`, () => {
		for (const [name, bytes] of inputs) {
			test(name, () => {
				expect(encode(bytes.buffer as ArrayBuffer)).toBe(oracle(bytes));
			});
		}
	});
}

describe("fallback", () => {
	test("bad bytes reject and leave the JS path in charge", async () => {
		resetWasmCore();
		await expect(loadWasmCore(new Uint8Array([0, 97, 115, 109]))).rejects.toThrow();
		expect(wasmCore()).toBeUndefined();
		const b = Uint8Array.from([1, 2, 3, 4]);
		expect(fnv1aBase64(b.buffer)).toBe(fnv1a(oracle(b)));
		expect(arrayBufferToBase64(b.buffer)).toBe(oracle(b));
		await loadWasmCore();
	});
});
