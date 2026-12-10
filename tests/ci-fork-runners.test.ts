// Guards the rule that pull_request code from a fork never lands on the
// shared self-hosted runner pool: every job in a workflow that triggers on
// pull_request must route fork PRs to a GitHub-hosted runner.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const WORKFLOWS = join(import.meta.dir, "..", ".github", "workflows");

// The one accepted shape: forks -> ubuntu-latest, everything else -> the pool.
const FORK_ROUTED =
	/^\$\{\{\s*github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.repo\.full_name != github\.repository && 'ubuntu-latest' \|\| fromJSON\('.*self-hosted.*'\)\s*\}\}$/;

function triggers(on: unknown): string[] {
	if (typeof on === "string") return [on];
	if (Array.isArray(on)) return on as string[];
	return Object.keys((on as Record<string, unknown>) ?? {});
}

function selfHostedForkLeaks(doc: {
	on?: unknown;
	true?: unknown;
	jobs?: Record<string, { "runs-on"?: unknown }>;
}): string[] {
	// YAML 1.1 parsers read a bare `on:` key as boolean true; `yaml` (1.2) does not, but be safe.
	const on = doc.on ?? doc.true;
	if (!triggers(on).includes("pull_request")) return [];
	const leaks: string[] = [];
	for (const [name, job] of Object.entries(doc.jobs ?? {})) {
		const runsOn = job["runs-on"];
		if (typeof runsOn === "string" && FORK_ROUTED.test(runsOn)) continue;
		if (typeof runsOn === "string" && runsOn.startsWith("ubuntu-")) continue;
		leaks.push(name);
	}
	return leaks;
}

describe("fork PRs never run on self-hosted runners", () => {
	const files = readdirSync(WORKFLOWS).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));

	for (const file of files) {
		test(file, () => {
			const doc = parse(readFileSync(join(WORKFLOWS, file), "utf8"));
			expect(selfHostedForkLeaks(doc)).toEqual([]);
		});
	}

	test("a literal self-hosted list on a pull_request job is flagged", () => {
		const doc = {
			on: { pull_request: {} },
			jobs: { build: { "runs-on": ["self-hosted", "linux", "x64", "isolated"] } },
		};
		expect(selfHostedForkLeaks(doc)).toEqual(["build"]);
	});

	test("push-only workflows may use the pool", () => {
		const doc = { on: { push: {} }, jobs: { build: { "runs-on": ["self-hosted"] } } };
		expect(selfHostedForkLeaks(doc)).toEqual([]);
	});
});
