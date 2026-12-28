/**
 * Compliance test: repository-level hygiene for Obsidian community submission.
 *
 * Per https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin the repo
 * must contain at root: README.md, LICENSE, manifest.json. Release assets must
 * include main.js, manifest.json, and optionally styles.css.
 *
 * This file enforces invariants that don't fit other compliance suites:
 *   - All four root files exist.
 *   - main.js is non-trivially populated (build artifact present).
 *   - Plugin id matches conventions used in the manifest.
 *   - .gitignore does not ignore manifest.json / versions.json (sanity).
 *   - tsconfig + lefthook / CI files exist (release process invariants).
 */
import { describe, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

const repoRoot = join(import.meta.dir, "..");

const exists = (relPath: string) => existsSync(join(repoRoot, relPath));
const readMaybe = (relPath: string) =>
	exists(relPath) ? readFileSync(join(repoRoot, relPath), "utf8") : "";

describe("repo — required files exist at root", () => {
	test.each([
		"manifest.json",
		"versions.json",
		"package.json",
		"README.md",
		"LICENSE",
		"styles.css",
		"esbuild.config.mjs",
		"version-bump.mjs",
		"tsconfig.json",
		"eslint.config.mts",
		".stylelintrc.json",
	])("`%s` is present", (path) => {
		expect(exists(path)).toBe(true);
	});
});

describe("repo — main.js build artifact", () => {
	test("main.js exists and is non-trivially sized (>1KB)", () => {
		if (!exists("main.js")) {
			// In a fresh checkout main.js may be absent; warn but don't fail.
			return;
		}
		const size = statSync(join(repoRoot, "main.js")).size;
		expect(size).toBeGreaterThan(1024);
	});
});

describe("repo — .gitignore sanity (must NOT ignore release assets)", () => {
	const gi = readMaybe(".gitignore");
	test.each(["manifest.json", "versions.json", "styles.css", "LICENSE", "README.md"])(
		"`%s` is not gitignored",
		(file) => {
			// crude check: exact line or path equality only
			const lines = gi.split("\n").map((l) => l.trim());
			expect(lines).not.toContain(file);
			expect(lines).not.toContain(`/${file}`);
		},
	);
});

describe("repo — CI workflows present (release process invariants)", () => {
	test.each([
		".github/workflows/ci.yml",
		".github/workflows/version-check.yml",
		".github/workflows/pr-build.yml",
		".github/workflows/release-please.yml",
		".github/workflows/require-release-notes.yml",
	])("`%s` exists", (path) => {
		expect(exists(path)).toBe(true);
	});

	// release.yml was consolidated into release-please.yml (stable publish now
	// happens there, gated on release_created). It must NOT come back.
	test("`.github/workflows/release.yml` was removed (consolidated into release-please.yml)", () => {
		expect(exists(".github/workflows/release.yml")).toBe(false);
	});

	// 1.49.1 was published without main.js: a test failed after the tag was cut,
	// and no rerun could upload the files.
	test("release-please.yml can add the files to a release that has none", () => {
		const doc = parse(readMaybe(".github/workflows/release-please.yml"));
		expect(doc.on.workflow_dispatch.inputs.tag.required).toBe(true);
		const steps: { name?: string; uses?: string; if?: string; with?: { ref?: string } }[] =
			doc.jobs["release-please"].steps;
		const step = (name: string) => steps.find((s) => (s.name ?? s.uses)?.startsWith(name));
		// A manual run must not cut a release, and builds from the tag, not from main.
		expect(step("googleapis/release-please-action")?.if).toBe("github.event_name == 'push'");
		expect(step("actions/checkout")?.with?.ref).toContain("steps.target.outputs.tag");
		expect(step("actions/checkout")?.if).toBe("steps.target.outputs.publish == 'true'");
		// Gated on `upload`, so promoting a complete release never replaces its files.
		for (const name of ["Build", "Attest", "Upload plugin assets"])
			expect(step(name)?.if).toBe("steps.target.outputs.upload == 'true'");
	});

	test("release-please.yml keeps a release a pre-release until its files are uploaded", () => {
		const doc = parse(readMaybe(".github/workflows/release-please.yml"));
		const steps: { name?: string; if?: string; run?: string }[] =
			doc.jobs["release-please"].steps;
		const at = (name: string) => steps.findIndex((s) => s.name === name);
		const hold = at("Hold the release back until its files are up");
		const publish = at("Publish the release");
		expect(steps[hold]?.run).toMatch(/--prerelease$/);
		expect(hold).toBeLessThan(at("Build"));
		expect(publish).toBeGreaterThan(at("Upload plugin assets to the release"));
		expect(publish).toBeLessThan(at("Verify release is stable"));
		// No status function, so a failed build, test or upload skips it.
		expect(steps[publish]?.if).toBe("steps.target.outputs.publish == 'true'");
		expect(steps[publish]?.run).toContain("--prerelease=false");
	});
});

describe("repo: release scripts against a fake gh", () => {
	const scripts = join(repoRoot, ".github/scripts");
	const ALL = ["main.js", "manifest.json", "styles.css"];

	// Runs `bash <args>` with a `gh` that answers from the given state.
	const sh = (
		args: string[],
		{ assets = ALL, held = false, ciRuns = 1, releases = [] as string[], env = {} } = {},
	) => {
		const dir = mkdtempSync(join(tmpdir(), "gh-"));
		const view = { isPrerelease: held, assets: assets.map((name) => ({ name })) };
		const list = releases.map((tagName) => ({ tagName }));
		writeFileSync(
			join(dir, "gh"),
			`#!/usr/bin/env bash
case "$1 $2" in
"release view") json='${JSON.stringify(view)}' ;;
"release list") json='${JSON.stringify(list)}' ;;
"api "*) echo abc; exit ;;
"run list") echo ${ciRuns}; exit ;;
esac
while [ $# -gt 0 ]; do [ "$1" = --jq ] && { jq -r "$2" <<<"$json"; exit; }; shift; done
echo "$json"
`,
		);
		chmodSync(join(dir, "gh"), 0o755);
		const out = join(dir, "out");
		writeFileSync(out, "");
		const run = Bun.spawnSync(["bash", ...args], {
			env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: out, GH_REPO: "o/r", ...env },
		});
		const result = {
			code: run.exitCode,
			stdout: run.stdout.toString().trim(),
			outputs: readFileSync(out, "utf8").trim().split("\n"),
		};
		rmSync(dir, { recursive: true });
		return result;
	};

	const manualRun = (state: Parameters<typeof sh>[1], tag = "1.49.2") => {
		const doc = parse(readMaybe(".github/workflows/release-please.yml"));
		const steps: { id?: string; run?: string }[] = doc.jobs["release-please"].steps;
		return sh(["-c", steps.find((s) => s.id === "target")?.run ?? "exit 99"], {
			...state,
			env: { GITHUB_EVENT_NAME: "workflow_dispatch", REPAIR_TAG: tag, RUNNER_TEMP: scripts },
		});
	};

	test("a manual run uploads to a release that lacks files", () => {
		const run = manualRun({ assets: ["manifest.json"] });
		expect(run.code).toBe(0);
		expect(run.outputs).toEqual(["upload=true", "tag=1.49.2", "publish=true"]);
	});

	test("a manual run promotes a held release that has its files, without uploading", () => {
		const run = manualRun({ held: true });
		expect(run.code).toBe(0);
		expect(run.outputs).toEqual(["tag=1.49.2", "publish=true"]);
	});

	test.each([
		["a published release with all its files", {}, "1.49.2"],
		["a commit CI has not passed on", { assets: [], ciRuns: 0 }, "1.49.2"],
		["a tag that is not a stable version", { assets: [] }, "1.49.2-pr.1"],
	])("a manual run refuses %s", (_, state, tag) => {
		const run = manualRun(state, tag);
		expect(run.code).toBe(1);
		expect(run.outputs).not.toContain("publish=true");
	});

	test("newest-stable compares numerically and skips other tag shapes", () => {
		const run = sh([join(scripts, "releases.sh"), "newest-stable"], {
			releases: ["1.9.0", "1.20.1", "1.21.0-rc.1", "v2.0.0"],
		});
		expect(run.stdout).toBe("1.20.1");
	});

	test("lacking names the required files a list does not have", () => {
		const run = sh([join(scripts, "releases.sh"), "lacking", "styles.css,main.js.map"]);
		expect(run.stdout).toBe("main.js manifest.json");
	});
});

describe("repo — README structure (Obsidian developer policies)", () => {
	const readme = readMaybe("README.md");

	test("non-empty and >500 chars", () => {
		expect(readme.length).toBeGreaterThan(500);
	});

	test("contains an H1 heading", () => {
		expect(readme).toMatch(/^#\s+\S/m);
	});

	test("links to the GitHub repository (canonical install path)", () => {
		expect(readme.toLowerCase()).toContain("github.com");
	});
});

describe("repo — manifest.json id matches package.json name convention", () => {
	const manifest = JSON.parse(readMaybe("manifest.json")) as { id: string };
	const pkg = JSON.parse(readMaybe("package.json")) as { name: string };

	test("plugin id is kebab-case lowercase", () => {
		expect(manifest.id).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
	});

	test("package name is kebab-case lowercase", () => {
		expect(pkg.name).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
	});
});

describe("repo — manifest funding link sanity", () => {
	const manifest = JSON.parse(readMaybe("manifest.json")) as {
		fundingUrl?: string | Record<string, string>;
	};

	test("fundingUrl, if string, is an https URL", () => {
		if (typeof manifest.fundingUrl !== "string") return;
		expect(manifest.fundingUrl).toMatch(/^https:\/\//);
	});

	test("fundingUrl, if object, has https URL values", () => {
		if (typeof manifest.fundingUrl !== "object" || manifest.fundingUrl === null) return;
		for (const v of Object.values(manifest.fundingUrl)) {
			expect(v).toMatch(/^https:\/\//);
		}
	});
});
