// Reads changed files on stdin and prints the test files to run: changed
// tests, tests that import a changed file directly, and for a change under src/
// the tests that scan the source text (i18n keys, command ids, store rules).
// The pre-push hook uses it because the full suite is too heavy for a shared
// machine. CI (`build-and-test`) always runs the full suite.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Glob } from "bun";

const IMPORT = /(?:from|import|require|mock\.module)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;
// Reads files and names the src folder, so any source file can break it.
const scansSource = (text: string) =>
	text.includes("readFileSync") && /["'](?:\.\.\/)*src["'/]/.test(text);
const stem = (path: string) => path.replace(/\.(ts|tsx|js|mjs)$/, "").replace(/\/index$/, "");

export function relatedTests(
	changed: string[],
	tests: string[],
	read: (path: string) => string,
): string[] {
	const stems = new Set(changed.map(stem));
	const srcChanged = changed.some((path) => path.startsWith("src/"));
	return tests.filter((test) => {
		if (stems.has(stem(test))) return true;
		const text = read(test);
		return (
			(srcChanged && scansSource(text)) ||
			[...text.matchAll(IMPORT)].some(([, spec]) =>
				stems.has(stem(join(dirname(test), spec))),
			)
		);
	});
}

if (import.meta.main) {
	const root = join(import.meta.dir, "..");
	const changed = (await Bun.stdin.text()).split("\n").filter(Boolean);
	const tests = [...new Glob("tests/**/*.test.ts").scanSync(root)].sort();
	const found = relatedTests(changed, tests, (path) => readFileSync(join(root, path), "utf8"));
	process.stdout.write(found.map((test) => `./${test}\n`).join(""));
}
