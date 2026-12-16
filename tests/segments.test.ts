/**
 * Tests: attachment content formats v2 and v3 on the plugin, run through the
 * plugin's own wasm module (wasm/engram_core.wasm, which links Engram's
 * engram_wasm and engram_core at the rev wasm/Cargo.toml pins) and the
 * vendored direct-transfer core (src/direct-transfer-core/segments.ts) plus
 * WebCrypto AES-GCM, against engram_core's golden vectors.
 * tests/fixtures/segment_v2.json and segment_v3.json are byte-for-byte copies
 * of engram-app/Engram native/engram_core/fixtures/ at that rev (lint.yml
 * checks the copies), generated from the server's core. So a client seal that
 * matches here opens on the server, and the reverse. The table-driven tests
 * of segments.ts itself live with its canonical copy (Engram frontend).
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { plaintextDigestHex } from "../src/attachment-transfer";
import { bytesToHex } from "../src/content-hash";
import type { PlannedPart } from "../src/direct-transfer-core/core";
import {
	type Bytes,
	digestV3,
	importFileKey,
	openObject,
	openStored,
	plaintextDigest,
	readSegments,
	SealedLengthChanged,
	sealedLensV3,
	sealPartV3,
	sealSegment,
	sealSegmentV3,
	uuidBytes,
} from "../src/direct-transfer-core/segments";
import {
	loadWasmCore,
	resetWasmCore,
	type SegmentCore,
	SegmentCoreUnavailable,
	segmentCore,
} from "../src/wasm-core";
import v2 from "./fixtures/segment_v2.json";
import v3 from "./fixtures/segment_v3.json";

const hex = (s: string): Bytes =>
	Uint8Array.from(s.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
const sha256 = async (b: Bytes) =>
	bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
/** Plaintext byte i of the v2 fixture's objects and digests. */
const pattern = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);
const MiB = 1024 * 1024;
const none = async () => {};

/** Byte equality without a deep diff (a failing diff of 8 MiB arrays runs
 *  the test worker out of memory). */
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(a, b) === 0;

/** `n` bytes of prose-like text (compresses a few times over, under the 32x
 *  ratio cap, like real notes). */
function text(n: number): Bytes {
	const words = Array.from({ length: 512 }, (_, w) =>
		Array.from({ length: 3 + (w % 7) }, (_, c) =>
			String.fromCharCode(97 + ((w * 31 + c * 7) % 26)),
		).join(""),
	).map((w) => new TextEncoder().encode(`${w} `));
	const out = new Uint8Array(n);
	let seed = 12_345;
	for (let at = 0; at < n; ) {
		seed = (seed * 48_271) % 2_147_483_647;
		const w = words[seed % words.length]!;
		out.set(w.subarray(0, Math.min(w.length, n - at)), at);
		at += w.length;
	}
	return out;
}

/** `n` random bytes (incompressible). */
function noise(n: number): Bytes {
	const out = new Uint8Array(n);
	for (let at = 0; at < n; at += 65_536)
		crypto.getRandomValues(out.subarray(at, Math.min(n, at + 65_536)));
	return out;
}

let core: SegmentCore;
beforeAll(async () => {
	await loadWasmCore();
	core = await segmentCore();
});
afterAll(() => resetWasmCore());

// ── Format v2 (unchanged wire bytes, now opened through the wasm reader) ──

describe("v2 constants come from engram_core", () => {
	test("match the fixture", () => {
		expect(core.overhead).toBe(v2.overhead);
		expect(core.hashChunk).toBe(v2.hash_chunk);
		expect(core.maxParts).toBe(v2.max_parts);
		expect(core.partSizeFor(1)).toBe(v2.part_size);
		expect(bytesToHex(core.aad(new Uint8Array(16), 0, 1).subarray(0, 20))).toBe(v2.aad_prefix);
	});
});

describe("v2 segments (wasm AAD + WebCrypto AES-GCM)", () => {
	for (const s of v2.segments) {
		test(s.name, async () => {
			const key = await importFileKey(hex(s.key));
			const up = uuidBytes(s.upload_id);
			expect(bytesToHex(core.aad(up, s.index, s.count))).toBe(s.aad);
			const sealed = hex(s.sealed);
			// AES-GCM is deterministic given the nonce: the server's exact bytes.
			const ours = await sealSegment(
				core,
				key,
				up,
				s.index,
				s.count,
				hex(s.plain),
				sealed.slice(0, 12),
			);
			expect(bytesToHex(ours)).toBe(s.sealed);
		});
	}

	test("an index at or past the count has no AAD", () => {
		expect(() => core.aad(new Uint8Array(16), 1, 1)).toThrow();
		expect(() => core.aad(new Uint8Array(16), 0, 0)).toThrow();
	});
});

describe("v2 objects follow the reader rules (wasm reader)", () => {
	for (const o of v2.objects) {
		test(`${o.name} ${o.ok ? "opens" : "is refused"}`, async () => {
			const read = async () => {
				const file = await openStored(
					core,
					await importFileKey(hex(o.key)),
					uuidBytes(o.upload_id),
					o.size,
					o.part_size,
				);
				try {
					return await openObject(core, file, hex(o.object));
				} finally {
					file.reader.free();
				}
			};
			if (o.ok) {
				const plain = await read();
				expect(bytesToHex(plain)).toBe(o.plain);
				expect(plain).toEqual(pattern(o.size));
			} else {
				await expect(read()).rejects.toThrow();
			}
		});
	}
});

describe("v2 layouts match the upload rule", () => {
	for (const l of v2.layouts) {
		test(`${l.size} bytes`, () => {
			const layout = core.layout(l.size, core.partSizeFor(l.size));
			if ("error" in l) {
				expect(layout).toBeNull();
				return;
			}
			expect(layout).not.toBeNull();
			expect(layout!.partSize).toBe(l.part_size!);
			expect(layout!.count).toBe(l.count!);
			expect(layout!.plainLen(l.count! - 1)).toBe(l.last_plain!);
			expect(layout!.sealedSize).toBe(l.sealed_size!);
			expect(() => layout!.plainLen(l.count!)).toThrow();
		});
	}

	test("refuses a zero part size and inexact numbers", () => {
		expect(core.layout(1, 0)).toBeNull();
		expect(core.layout(-1, 16)).toBeNull();
		expect(core.layout(0.5, 16)).toBeNull();
		expect(core.layout(2 ** 53 + 2, 16)).toBeNull();
	});
});

describe("plaintext digest (WebCrypto chunk hashes, engram_core framing)", () => {
	for (const d of v2.digests) {
		test(`${d.size} bytes, ${d.chunk_count} chunks`, async () => {
			const bytes = pattern(d.size);
			expect(bytesToHex(await plaintextDigest(core, new Blob([bytes])))).toBe(d.digest);
			expect(await plaintextDigestHex(bytes.buffer)).toBe(d.digest);
		});
	}
});

// ── Format v3 ────────────────────────────────────────────────────────

type V3Segment = (typeof v3.segments)[number] & { plain?: string; fill?: number; sealed?: string };
const v3Plain = (s: V3Segment): Bytes =>
	s.plain === undefined ? new Uint8Array(s.plain_len).fill(s.fill ?? 0) : hex(s.plain);

describe("v3 golden vectors (wasm frame + WebCrypto AES-GCM)", () => {
	test("constants and AAD prefixes match the fixture", () => {
		const up = hex(v3.upload_id);
		expect(bytesToHex(core.v3Aad(up, 0, 1, 0).subarray(0, v3.aad_prefix.length / 2))).toBe(
			v3.aad_prefix,
		);
		expect(bytesToHex(core.v3IndexAad(up, 1).subarray(0, v3.index_aad_prefix.length / 2))).toBe(
			v3.index_aad_prefix,
		);
		expect(core.partSizeFor(1)).toBe(v3.part_size);
	});

	for (const s of v3.segments as V3Segment[]) {
		test(`${s.name} (codec ${s.codec})`, async () => {
			const key = await importFileKey(hex(v3.key));
			const up = hex(v3.upload_id);
			const plain = v3Plain(s);
			expect(bytesToHex(core.v3Aad(up, s.index, s.count, s.plain_len))).toBe(s.aad);
			// Pass 1 and pass 2 agree with the reference sealer.
			expect(core.v3SealedLen(plain)).toBe(s.sealed_len);
			const sealed = await sealSegmentV3(
				core,
				key,
				up,
				s.index,
				s.count,
				plain,
				hex(s.nonce),
			);
			expect(sealed.length).toBe(s.sealed_len);
			expect(await sha256(sealed)).toBe(s.sealed_sha256);
			if (s.sealed !== undefined) expect(bytesToHex(sealed)).toBe(s.sealed);
		});
	}

	test("the fixture index decrypts and the reader gives its ranges", async () => {
		const ix = v3.index;
		const sealedIndex = hex(ix.sealed);
		expect(sealedIndex.length).toBe(core.v3IndexSealedLen(ix.size));
		const file = await openStored(
			core,
			await importFileKey(hex(v3.key)),
			hex(v3.upload_id),
			ix.size,
			v3.part_size,
			sealedIndex,
		);
		expect(file.format).toBe(3);
		expect(file.reader.count).toBe(ix.lens.length);
		expect(
			Array.from({ length: file.reader.count }, (_, i) => [
				file.reader.offset(i),
				file.reader.sealedLen(i),
			]),
		).toEqual(ix.ranges);
		file.reader.free();
	});

	test("an index of the wrong length is refused before WebCrypto sees it", async () => {
		const ix = v3.index;
		const key = await importFileKey(hex(v3.key));
		const spy = spyOn(crypto.subtle, "decrypt");
		try {
			const short = hex(ix.sealed).subarray(0, -1);
			await expect(
				openStored(core, key, hex(v3.upload_id), ix.size, v3.part_size, short),
			).rejects.toThrow(/wrong length/);
			expect(spy).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});
});

/** A v3 file sealed as the client does (pass 1, then pass 2 one part per
 *  segment), with the segment index the server would seal (test-only). */
async function sealV3(plain: Bytes) {
	const key = await importFileKey(hex(v3.key));
	const up = hex(v3.upload_id);
	const layout = core.layout(plain.length, core.partSizeFor(plain.length))!;
	const plainOf = (i: number) => {
		const at = i * layout.partSize;
		return Promise.resolve(plain.slice(at, at + layout.plainLen(i)));
	};
	const lens = await sealedLensV3(core, layout.count, plainOf, none);
	const hashes = new Uint8Array(32 * layout.count);
	const object = new Uint8Array(lens.reduce((a, b) => a + b, 0));
	let at = 0;
	for (const [i, len] of lens.entries()) {
		const part: PlannedPart = { n: i + 1, first: i, last: i, len };
		object.set(
			await sealPartV3(core, key, up, layout.count, part, lens, plainOf, hashes, none),
			at,
		);
		at += len;
	}
	const index = new DataView(new ArrayBuffer(4 + 4 * lens.length));
	index.setUint32(0, lens.length);
	for (const [i, l] of lens.entries()) index.setUint32(4 + 4 * i, l);
	const nonce = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv: nonce, additionalData: core.v3IndexAad(up, layout.count) },
			key,
			new Uint8Array(index.buffer),
		),
	);
	const sealedIndex = new Uint8Array(12 + ct.length);
	sealedIndex.set(nonce);
	sealedIndex.set(ct, 12);
	return { key, up, lens, object, sealedIndex, digest: digestV3(core, plain.length, hashes) };
}

async function openV3(
	plain: Bytes,
	sealed: Awaited<ReturnType<typeof sealV3>>,
	object = sealed.object,
) {
	const file = await openStored(
		core,
		sealed.key,
		sealed.up,
		plain.length,
		v3.part_size,
		sealed.sealedIndex,
	);
	try {
		return await openObject(core, file, object);
	} finally {
		file.reader.free();
	}
}

describe("v3 seal then open through the plugin's wasm", () => {
	// The v3 digest of a file is its plaintext digest, the same golden value
	// v2 pins (engram_core's): a 0-byte file's one empty segment counts no
	// chunk, so its digest is df3f..1119, not the hash of one empty chunk.
	for (const d of v2.digests.filter((x) => [0, 1, 8388609].includes(x.size))) {
		test(`the digest of ${d.size} bytes is engram_core's golden`, async () => {
			const sealed = await sealV3(pattern(d.size));
			expect(bytesToHex(sealed.digest)).toBe(d.digest);
		}, 60_000);
	}

	test("a mixed-codec file: text and random bytes across segments", async () => {
		const plain = new Uint8Array(2 * 8 * MiB + 5000);
		plain.set(text(8 * MiB), 0);
		plain.set(noise(8 * MiB), 8 * MiB);
		plain.set(text(5000), 16 * MiB);
		const sealed = await sealV3(plain);
		// Text compressed, random bytes raw-sealed: one codec per segment.
		expect(sealed.lens[0]!).toBeLessThan((8 * MiB) / 2);
		expect(sealed.lens[1]).toBe(8 * MiB + v3.overhead_v3);
		expect(sealed.lens[2]!).toBeLessThan(5000);
		expect(same(await openV3(plain, sealed), plain)).toBe(true);
		// The digest pass 2 took is the plaintext digest of the file.
		expect(same(sealed.digest, await plaintextDigest(core, new Blob([plain])))).toBe(true);
	}, 60_000);

	for (const [name, size] of [
		["0 B", 0],
		["exactly 8 MiB", 8 * MiB],
		["8 MiB + 1", 8 * MiB + 1],
	] as const) {
		test(name, async () => {
			const plain = text(size);
			const sealed = await sealV3(plain);
			expect(sealed.lens).toHaveLength(Math.max(1, Math.ceil(size / (8 * MiB))));
			expect(same(await openV3(plain, sealed), plain)).toBe(true);
		}, 60_000);
	}

	test("a flipped byte or a short object never opens", async () => {
		const plain = new Uint8Array(8 * MiB + 3000);
		plain.set(text(8 * MiB), 0);
		plain.set(noise(3000), 8 * MiB);
		const sealed = await sealV3(plain);
		const flipped = sealed.object.slice();
		flipped[100] = ((flipped[100] ?? 0) + 1) % 256;
		await expect(openV3(plain, sealed, flipped)).rejects.toThrow();
		await expect(openV3(plain, sealed, sealed.object.subarray(0, -1))).rejects.toThrow();
	}, 60_000);

	test("ranged reads: one GET per run of adjacent segments under 8 MiB", async () => {
		const plain = text(2 * 8 * MiB + 100);
		const sealed = await sealV3(plain);
		const file = await openStored(
			core,
			sealed.key,
			sealed.up,
			plain.length,
			v3.part_size,
			sealed.sealedIndex,
		);
		const asked: [number, number][] = [];
		await readSegments(
			core,
			file,
			(a, b) => {
				asked.push([a, b]);
				return Promise.resolve(sealed.object.subarray(a, b));
			},
			() => {},
		);
		expect(asked).toEqual([[0, sealed.object.length]]);
		file.reader.free();
	}, 60_000);

	test("a segment sealing to another length than pass 1 aborts", async () => {
		const plain = text(4096);
		const key = await importFileKey(hex(v3.key));
		const len = core.v3SealedLen(plain);
		const part: PlannedPart = { n: 1, first: 0, last: 0, len: len + 1 };
		await expect(
			sealPartV3(
				core,
				key,
				hex(v3.upload_id),
				1,
				part,
				[len + 1],
				() => Promise.resolve(plain),
				new Uint8Array(32),
				none,
			),
		).rejects.toBeInstanceOf(SealedLengthChanged);
	});
});

describe("without the wasm core", () => {
	test("the client formats refuse to run rather than guess", async () => {
		// A core that failed to load (reset alone would load it lazily again).
		resetWasmCore();
		await loadWasmCore(new Uint8Array([0, 97, 115, 109])).catch(() => undefined);
		try {
			await expect(segmentCore()).rejects.toBeInstanceOf(SegmentCoreUnavailable);
			await expect(plaintextDigestHex(new ArrayBuffer(1))).rejects.toBeInstanceOf(
				SegmentCoreUnavailable,
			);
		} finally {
			await loadWasmCore();
		}
	});
});
