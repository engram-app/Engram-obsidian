// Reads changed files on stdin and prints the test files to run: changed
// tests, plus tests that import a changed file directly. The pre-push hook
// uses it because the full suite is too heavy for a shared machine. CI
// (`build-and-test`) always runs the full suite.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Glob } from "bun";

const IMPORT = /(?:from|import|require|mock\.module)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;
const stem = (path: string) => path.replace(/\.(ts|tsx|js|mjs)$/, "").replace(/\/index$/, "");

export function relatedTests(
	changed: string[],
	tests: string[],
	read: (path: string) => string,
): string[] {
	const stems = new Set(changed.map(stem));
	return tests.filter(
		(test) =>
			stems.has(stem(test)) ||
			[...read(test).matchAll(IMPORT)].some(([, spec]) =>
				stems.has(stem(join(dirname(test), spec))),
			),
	);
}

if (import.meta.main) {
	const root = join(import.meta.dir, "..");
	const changed = (await Bun.stdin.text()).split("\n").filter(Boolean);
	const tests = [...new Glob("tests/**/*.test.ts").scanSync(root)].sort();
	const found = relatedTests(changed, tests, (path) => readFileSync(join(root, path), "utf8"));
	process.stdout.write(found.map((test) => `./${test}\n`).join(""));
}
