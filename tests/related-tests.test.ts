import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { relatedTests } from "../scripts/related-tests";

const files: Record<string, string> = {
	"tests/a.test.ts": 'import { x } from "../src/core/core";',
	"tests/b.test.ts": 'import {\n\ty,\n} from "../src/other";',
	"tests/sub/c.test.ts": 'const m = await import("../../src/core/index");',
	"tests/d.test.ts": 'mock.module("../src/other.ts", () => ({}));',
	"tests/scan.test.ts": 'readFileSync(f); new Glob("src/**/*.ts");',
	"tests/folder-named-src.test.ts": 'learn({ name: "src" });',
};
const related = (...changed: string[]) =>
	relatedTests(changed, Object.keys(files), (path) => files[path] ?? "");

describe("relatedTests", () => {
	test("picks tests that import a changed file", () => {
		expect(related("src/core/core.ts")).toEqual(["tests/a.test.ts", "tests/scan.test.ts"]);
	});

	test("sees multi-line imports and mocks with an extension", () => {
		expect(related("src/other.ts")).toEqual([
			"tests/b.test.ts",
			"tests/d.test.ts",
			"tests/scan.test.ts",
		]);
	});

	test("sees dynamic imports of a folder index", () => {
		expect(related("src/core/index.ts")).toEqual(["tests/sub/c.test.ts", "tests/scan.test.ts"]);
	});

	test("picks a changed test itself", () => {
		expect(related("tests/b.test.ts")).toEqual(["tests/b.test.ts"]);
	});

	test("picks tests that scan the source for any src change", () => {
		expect(related("src/unused.ts")).toEqual(["tests/scan.test.ts"]);
	});

	test("picks nothing for a file outside src that no test imports", () => {
		expect(related("scripts/unused.ts", "bun.lock")).toEqual([]);
	});
});

// Runs the real hook script in a throwaway repo.
describe("pre-push hook", () => {
	const root = join(import.meta.dir, "..");
	const hook: string = parse(readFileSync(join(root, "lefthook.yml"), "utf8"))["pre-push"].jobs[0]
		.run;
	let repo = "";
	// Git sets GIT_DIR for hooks, and it would point these commands at the real repo.
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([name]) => !/^(GIT_.*|CI)$/.test(name) && name !== "GITHUB_ACTIONS",
		),
	);
	const run = (...cmd: string[]) => {
		const { exitCode, stdout, stderr } = Bun.spawnSync(cmd, { cwd: repo, env });
		return { exitCode, output: `${stdout}${stderr}` };
	};
	const git = (...args: string[]) => {
		const result = run(
			"git",
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.com",
			"-c",
			"commit.gpgsign=false",
			"-c",
			"core.hooksPath=/dev/null",
			...args,
		);
		if (result.exitCode !== 0) throw new Error(result.output);
	};
	const write = (path: string, text: string) => {
		mkdirSync(dirname(join(repo, path)), { recursive: true });
		writeFileSync(join(repo, path), text);
	};
	const push = () => {
		git("add", "-A");
		git("commit", "-qm", "change");
		return run("sh", "-c", hook);
	};
	const importing = (path: string, want: number) =>
		`import { expect, test } from "bun:test";\nimport { n } from "${path}";\ntest("n", () => expect(n).toBe(${want}));\n`;

	beforeAll(() => {
		repo = mkdtempSync(join(tmpdir(), "pre-push-"));
		// No usable systemd, as on macOS.
		write("bin/systemd-run", "#!/bin/sh\nexit 1\n");
		run("chmod", "+x", "bin/systemd-run");
		env.PATH = `${join(repo, "bin")}:${env.PATH}`;
		mkdirSync(join(repo, "scripts"));
		cpSync(join(root, "scripts/related-tests.ts"), join(repo, "scripts/related-tests.ts"));
		write("src/a.ts", "export const n = 1;\n");
		write("tests/a.test.ts", importing("../src/a", 1));
		write("tests/unrelated.test.ts", importing("../src/missing", 1));
		git("init", "-q");
		git("add", "-A");
		git("commit", "-qm", "base");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
	});
	afterAll(() => rmSync(repo, { recursive: true, force: true }));

	test("passes when the related tests pass, and runs only those", () => {
		write("src/a.ts", "export const n = 1; // same\n");
		const { exitCode, output } = push();
		expect(output).toContain("Ran 1 test across 1 file");
		expect(exitCode).toBe(0);
	});

	test("blocks the push when a related test fails", () => {
		write("src/a.ts", "export const n = 2;\n");
		expect(push().exitCode).not.toBe(0);
	});

	test("blocks a rename that leaves a test importing the old path", () => {
		git("reset", "-q", "--hard", "origin/main");
		git("mv", "src/a.ts", "src/b.ts");
		expect(push().exitCode).not.toBe(0);
	});
});
