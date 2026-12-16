/**
 * The direct-transfer core is vendored from engram-app/Engram
 * (frontend/src/api/direct-transfer-core), where its table-driven tests live.
 * A copy edited here fails; edit the canonical copy and run
 * `make direct-transfer-core-sync`. The nightly drift check compares it with
 * the backend's main.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hash } from "../src/i18n/core/core";

describe("direct-transfer core header", () => {
	for (const name of ["core.ts", "segments.ts"]) {
		test(`${name} matches its content`, () => {
			const text = readFileSync(
				join(import.meta.dir, "..", "src", "direct-transfer-core", name),
				"utf8",
			);
			const nl = text.indexOf("\n");
			expect(text.slice(0, nl)).toBe(`// direct-transfer-core ${hash(text.slice(nl + 1))}`);
		});
	}
});
