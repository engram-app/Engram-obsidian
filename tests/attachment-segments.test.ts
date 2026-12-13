/**
 * Tests: attachment content format v2 on the client, run through the real
 * wasm core (engram_core) plus WebCrypto AES-GCM, against engram_core's own
 * golden vectors. tests/fixtures/segment_v2.json is a byte-for-byte copy of
 * engram-app/Engram native/engram_core/fixtures/segment_v2.json at the rev
 * wasm/Cargo.toml pins (lint.yml checks the copy), generated from the
 * server's SegmentedCipher. So a client seal that opens here opens on the
 * server, and the reverse.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	importFileKey,
	openObject,
	openSegment,
	plaintextDigest,
	plaintextDigestHex,
	SegmentCoreUnavailable,
	sealSegment,
	segmentCore,
	uuidBytes,
} from "../src/attachment-segments";
import { bytesToHex } from "../src/content-hash";
import { loadWasmCore, resetWasmCore, type SegmentCore } from "../src/wasm-core";
import fixture from "./fixtures/segment_v2.json";

const hex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (b) => Number.parseInt(b, 16));
/** Plaintext byte i of the fixture's objects and digests. */
const pattern = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);

let core: SegmentCore;
beforeAll(async () => {
	await loadWasmCore();
	core = await segmentCore();
});
afterAll(() => resetWasmCore());

describe("constants come from engram_core", () => {
	test("match the fixture", () => {
		expect(core.overhead).toBe(fixture.overhead);
		expect(core.hashChunk).toBe(fixture.hash_chunk);
		expect(core.maxParts).toBe(fixture.max_parts);
		expect(core.partSizeFor(1)).toBe(fixture.part_size);
		expect(bytesToHex(core.aad(new Uint8Array(16), 0, 1).subarray(0, 20))).toBe(
			fixture.aad_prefix,
		);
	});
});

describe("segments (wasm AAD + WebCrypto AES-GCM)", () => {
	for (const s of fixture.segments) {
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
				sealed.subarray(0, 12),
			);
			expect(bytesToHex(ours)).toBe(s.sealed);
			// Opens what the server sealed.
			const opened = await openSegment(core, key, up, s.index, s.count, sealed);
			expect(bytesToHex(opened)).toBe(s.plain);
			// Bound to index, count and upload id.
			await expect(
				openSegment(core, key, up, s.index, s.count + 1, sealed),
			).rejects.toThrow();
			if (s.index > 0)
				await expect(
					openSegment(core, key, up, s.index - 1, s.count, sealed),
				).rejects.toThrow();
			const other = up.slice();
			other[15]! ^= 1;
			await expect(openSegment(core, key, other, s.index, s.count, sealed)).rejects.toThrow();
		});
	}

	test("an index at or past the count has no AAD", () => {
		expect(() => core.aad(new Uint8Array(16), 1, 1)).toThrow();
		expect(() => core.aad(new Uint8Array(16), 0, 0)).toThrow();
	});
});

describe("objects follow the reader rules", () => {
	for (const o of fixture.objects) {
		test(`${o.name} ${o.ok ? "opens" : "is refused"}`, async () => {
			const layout = core.layout(o.size, o.part_size)!;
			const read = async () =>
				openObject(
					core,
					await importFileKey(hex(o.key)),
					uuidBytes(o.upload_id),
					layout,
					hex(o.object),
				);
			if (o.ok) {
				const plain = await read();
				expect(bytesToHex(plain)).toBe(o.plain);
				expect(plain).toEqual(pattern(o.size));
			} else {
				await expect(read()).rejects.toThrow();
			}
		});
	}

	test("a client-sealed object round-trips", async () => {
		const key = await importFileKey(crypto.getRandomValues(new Uint8Array(32)));
		const up = crypto.getRandomValues(new Uint8Array(16));
		const plain = pattern(40);
		const layout = core.layout(40, 16)!;
		const parts: Uint8Array[] = [];
		for (let i = 0; i < layout.count; i++) {
			const at = i * layout.partSize;
			parts.push(
				await sealSegment(
					core,
					key,
					up,
					i,
					layout.count,
					plain.subarray(at, at + layout.plainLen(i)),
				),
			);
		}
		const object = new Uint8Array(layout.sealedSize);
		for (const [i, p] of parts.entries()) object.set(p, layout.sealedOffset(i));
		expect(await openObject(core, key, up, layout, object)).toEqual(plain);
	});
});

describe("layouts match the upload rule", () => {
	for (const l of fixture.layouts) {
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
	for (const d of fixture.digests) {
		test(`${d.size} bytes, ${d.chunk_count} chunks`, async () => {
			const bytes = pattern(d.size);
			expect(bytesToHex(await plaintextDigest(core, bytes.buffer))).toBe(d.digest);
			expect(await plaintextDigestHex(bytes.buffer)).toBe(d.digest);
		});
	}
});

describe("without the wasm core", () => {
	test("format v2 refuses to run rather than guess", async () => {
		resetWasmCore();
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
