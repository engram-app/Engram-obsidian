import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { relatedTests } from "../scripts/related-tests";

const files: Record<string, string> = {
	"tests/a.test.ts": 'import { x } from "../src/core/core";',
	"tests/b.test.ts": 'import {\n\ty,\n} from "../src/other";',
	"tests/sub/c.test.ts": 'const m = await import("../../src/core/index");',
	"tests/d.test.ts": 'mock.module("../src/other.ts", () => ({}));',
};
const related = (...changed: string[]) =>
	relatedTests(changed, Object.keys(files), (path) => files[path] ?? "");

describe("relatedTests", () => {
	test("picks tests that import a changed file", () => {
		expect(related("src/core/core.ts")).toEqual(["tests/a.test.ts"]);
	});

	test("sees multi-line imports and mocks with an extension", () => {
		expect(related("src/other.ts")).toEqual(["tests/b.test.ts", "tests/d.test.ts"]);
	});

	test("sees dynamic imports of a folder index", () => {
		expect(related("src/core/index.ts")).toEqual(["tests/sub/c.test.ts"]);
	});

	test("picks a changed test itself", () => {
		expect(related("tests/b.test.ts")).toEqual(["tests/b.test.ts"]);
	});

	test("picks nothing for a file no test imports", () => {
		expect(related("src/unused.ts", "bun.lock")).toEqual([]);
	});
});

test("the pre-push hook never runs the full suite", () => {
	const hook = readFileSync(join(import.meta.dir, "../lefthook.yml"), "utf8").split(
		"pre-push:",
	)[1];
	expect(hook).toContain("scripts/related-tests.ts");
	expect(hook).not.toMatch(/^\s*bun test\s*$/m);
});
