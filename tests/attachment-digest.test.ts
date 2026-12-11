/**
 * Tests: the v2 plaintext digest of an attachment, the unkeyed half of the
 * server's `content_hash` (backend `SegmentedCipher.plaintext_digest/1`):
 * SHA-256(u32be chunk_count || SHA-256(chunk_1) || ...) over 8 MiB chunks.
 *
 * The vectors are the backend's golden set (engram repo,
 * native/engram_core/fixtures/segment_v2.json `digests`), over the pattern
 * byte i = i mod 251. They cover an empty file (chunk_count 0), sizes either
 * side of one chunk, and three chunks, so a client digest that disagrees
 * with the server on any boundary fails here.
 */
import { describe, expect, test } from "bun:test";
import { plaintextDigestHex } from "../src/content-hash";

const GOLDEN: Array<{ size: number; digest: string }> = [
	{ size: 0, digest: "df3f619804a92fdb4057192dc43dd748ea778adc52bc498ce80524c014b81119" },
	{ size: 1, digest: "2399f92e17774fcd6c0f7214a0358cdb7320a4d0b545b27c0e7451716cbd7c22" },
	{ size: 3, digest: "c4e9da9714c7882165ade5d12625dd1909f50f3d7f30908d98449d2e1640e09d" },
	{ size: 8388607, digest: "2fc137075d29b239e0b1a50eefe3de4751074d79f61818e85fbb08fb1796814f" },
	{ size: 8388608, digest: "8d03ead0378c157ec4f08f3cc094b3f2f6bfbe158460b1a1b51e19a88a5684a0" },
	{ size: 8388609, digest: "8216ff3b849305d5c08383940f763c799bffc8e2e4021f1e7ad780de8d395250" },
	{ size: 16777221, digest: "b165e570c039eac54bd0f0b9d7d026123dc2b98657531bc88f15e81f82a9c5ca" },
];

function pattern(size: number): ArrayBuffer {
	const b = new Uint8Array(size);
	for (let i = 0; i < size; i++) b[i] = i % 251;
	return b.buffer;
}

describe("plaintextDigestHex", () => {
	for (const { size, digest } of GOLDEN) {
		test(`matches the server's golden digest for ${size} bytes`, async () => {
			expect(await plaintextDigestHex(pattern(size))).toBe(digest);
		});
	}
});
