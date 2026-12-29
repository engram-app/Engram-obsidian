import { describe, expect, it } from "bun:test";
import { LimitExceededError } from "../src/limit-error";
import { matchStrengths, searchEngram } from "../src/search-engine";
import type { SearchResponse } from "../src/types";
import { DEFAULT_SETTINGS } from "../src/types";

describe("search settings", () => {
	it("no longer carries a persisted search mode", () => {
		// Removed, not defaulted. The picker opens on DEFAULT_SEARCH_MODE every
		// time; keeping a settings key nothing reads would be a trap for the next
		// person wiring up a preferences UI.
		expect("searchDefaultMode" in DEFAULT_SETTINGS).toBe(false);
	});
});

describe("matchStrengths", () => {
	it("returns empty for no scores", () => {
		expect(matchStrengths([])).toEqual([]);
	});

	it("gives a single result full strength", () => {
		expect(matchStrengths([0.42])).toEqual([100]);
	});

	it("gives equal scores full strength (no spread to rank)", () => {
		expect(matchStrengths([5, 5, 5])).toEqual([100, 100, 100]);
	});

	it("maps the top score to 100 and floors the weakest into the band", () => {
		const [top, , bottom] = matchStrengths([0.9, 0.5, 0.1]);
		expect(top).toBe(100);
		expect(bottom).toBe(40); // display floor — weakest still matched, never 0%
	});

	it("is purely relative, so negative fuzzy scores rank like any other", () => {
		// Obsidian's prepareSimpleSearch yields negative scores; higher = better.
		expect(matchStrengths([-2, -20])).toEqual([100, 40]);
	});

	it("ranks monotonically with the score", () => {
		const s = matchStrengths([10, 8, 6, 4]);
		expect(s[0]).toBeGreaterThan(s[1]);
		expect(s[1]).toBeGreaterThan(s[2]);
		expect(s[2]).toBeGreaterThan(s[3]);
	});
});

function fakeApi(resp: SearchResponse) {
	return { search: async () => resp } as any;
}
const noApp = {} as any;

describe("searchEngram semantic", () => {
	it("maps backend chunks to unified results", async () => {
		const api = fakeApi({
			query: "omega",
			results: [
				{
					text: "  omega-3 oils help  ",
					title: "Fish",
					heading_path: "Health > Oils",
					source_path: "health/fish.md",
					tags: [],
					wikilinks: [],
					score: 0.8,
					vector_score: 0.8,
					rerank_score: 0.8,
				},
			],
		});
		const { results, degraded } = await searchEngram(
			"semantic",
			"omega",
			{ api, app: noApp },
			{ limit: 5 },
		);
		expect(degraded).toBe(false);
		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({
			source_path: "health/fish.md",
			title: "Fish",
			heading_path: "Health > Oils",
			score: 0.8,
		});
		expect(results[0].text).toBe("omega-3 oils help");
	});

	it("returns empty for blank query", async () => {
		const api = fakeApi({ query: "", results: [] });
		const { results } = await searchEngram("semantic", "   ", { api, app: noApp }, {});
		expect(results).toEqual([]);
	});
});

// Deterministic fuzzy: score = higher when match is earlier; one match range.
const fakeFuzzy = (q: string) => (text: string) => {
	const i = text.toLowerCase().indexOf(q.toLowerCase());
	if (i < 0) return null;
	return { score: 100 - i, matches: [[i, i + q.length] as [number, number]] };
};

function fakeApp(files: { path: string; content: string; tags?: string[] }[]) {
	const byPath = new Map(files.map((f) => [f.path, f]));
	return {
		vault: {
			getMarkdownFiles: () => files.map((f) => ({ path: f.path })),
			cachedRead: async (file: { path: string }) => byPath.get(file.path)!.content,
			getFileByPath: (path: string) => (byPath.has(path) ? { path } : null),
		},
		metadataCache: {
			getFileCache: (file: { path: string }) => {
				const tags = byPath.get(file.path)?.tags ?? [];
				return { tags: tags.map((t) => ({ tag: `#${t}` })), frontmatter: {} };
			},
		},
	} as any;
}

// These exercise the LOCAL matcher, which is now the offline fallback rather
// than what "keyword" mode runs. `api: {}` has no `search`, so the server leg
// throws and the fallback answers — deliberate, and asserted via `degraded`
// below so the file cannot silently drift back into claiming these test the
// keyword MODE. Server-mode coverage is in "searchEngram server modes".
describe("searchEngram local fallback", () => {
	it("ranks by fuzzy score and builds a highlighted snippet", async () => {
		const app = fakeApp([
			{ path: "a.md", content: "nothing relevant here" },
			{ path: "b.md", content: "the omega story begins" },
			{ path: "c.md", content: "omega up front" },
		]);
		const { results, degraded } = await searchEngram(
			"keyword",
			"omega",
			{ api: {} as any, app },
			{ limit: 10 },
			{ fuzzy: fakeFuzzy },
		);
		expect(degraded).toBe(true);
		expect(results.map((r) => r.source_path)).toEqual(["c.md", "b.md"]);
		expect(results[0].matchType).toBe("keyword");
		expect(results[0].text.toLowerCase()).toContain("omega");
	});

	it("filters by folder prefix", async () => {
		const app = fakeApp([
			{ path: "health/x.md", content: "omega" },
			{ path: "other/y.md", content: "omega" },
		]);
		const { results } = await searchEngram(
			"keyword",
			"omega",
			{ api: {} as any, app },
			{ folder: "health" },
			{ fuzzy: fakeFuzzy },
		);
		expect(results.map((r) => r.source_path)).toEqual(["health/x.md"]);
	});

	it("filters by tag (AND across requested tags)", async () => {
		const app = fakeApp([
			{ path: "a.md", content: "omega", tags: ["health"] },
			{ path: "b.md", content: "omega", tags: ["health", "diet"] },
		]);
		const { results } = await searchEngram(
			"keyword",
			"omega",
			{ api: {} as any, app },
			{ tags: ["health", "diet"] },
			{ fuzzy: fakeFuzzy },
		);
		expect(results.map((r) => r.source_path)).toEqual(["b.md"]);
	});
});

describe("searchEngram server modes", () => {
	const app = fakeApp([{ path: "a.md", content: "omega alpha" }]);

	/** Captures the `mode` argument the engine puts on the wire. */
	function spyApi() {
		const seen: (string | undefined)[] = [];
		return {
			seen,
			api: {
				search: async (
					_q: string,
					_l?: number,
					_t?: string[],
					_f?: string,
					mode?: string,
				) => {
					seen.push(mode);
					return { query: "omega", results: [] };
				},
			} as any,
		};
	}

	it("sends the server's word for each mode, not the plugin's", async () => {
		// The backend reads "keyword" | "vector" | "hybrid" and silently falls
		// back to hybrid for anything else, so sending our own word "semantic"
		// would run the WRONG search and still return 200. Nothing downstream
		// could notice, which is why this is asserted on the wire value.
		for (const [mode, wire] of [
			["keyword", "keyword"],
			["semantic", "vector"],
			["hybrid", "hybrid"],
		] as const) {
			const { seen, api } = spyApi();
			await searchEngram(mode, "omega", { api, app }, {}, { fuzzy: fakeFuzzy });
			expect(seen).toEqual([wire]);
		}
	});

	it("fuses the local vault into keyword and Both, but never into semantic", async () => {
		// Semantic is the one mode that must stay server-only: exact local hits
		// would pollute the mode whose entire job is finding notes that do NOT
		// contain the words you typed.
		const local = fakeApp([{ path: "localonly.md", content: "omega alpha" }]);
		const api = {
			search: async () => ({ query: "omega", results: [] }),
		} as any;

		for (const mode of ["keyword", "hybrid"] as const) {
			const { results } = await searchEngram(
				mode,
				"omega",
				{ api, app: local },
				{},
				{ fuzzy: fakeFuzzy },
			);
			expect(results.map((r) => r.source_path)).toEqual(["localonly.md"]);
		}

		const { results } = await searchEngram(
			"semantic",
			"omega",
			{ api, app: local },
			{},
			{ fuzzy: fakeFuzzy },
		);
		expect(results).toEqual([]);
	});

	it("does not report degraded when the server answers", async () => {
		const { api } = spyApi();
		const { degraded } = await searchEngram(
			"keyword",
			"omega",
			{ api, app },
			{},
			{ fuzzy: fakeFuzzy },
		);
		expect(degraded).toBe(false);
	});

	it("says which plan limit refused the search, on every mode", async () => {
		const refusal = new LimitExceededError(
			"ai_searches_per_day_exceeded",
			null,
			"ai_searches_per_day",
			50,
			50,
		);
		const api = {
			search: async () => {
				throw refusal;
			},
		} as any;
		for (const mode of ["keyword", "semantic", "hybrid"] as const) {
			const outcome = await searchEngram(
				mode,
				"omega",
				{ api, app },
				{},
				{ fuzzy: fakeFuzzy },
			);
			expect(outcome.degraded).toBe(true);
			expect(outcome.limit).toBe(refusal);
			expect(outcome.results.length).toBeGreaterThan(0);
		}
	});

	it("falls back to the local matcher when the server fails, on every mode", async () => {
		// Previously only hybrid degraded; keyword and semantic threw outright,
		// so an offline semantic search surfaced as an error rather than results.
		const api = {
			search: async () => {
				throw new Error("offline");
			},
		} as any;
		for (const mode of ["keyword", "semantic", "hybrid"] as const) {
			const { results, degraded } = await searchEngram(
				mode,
				"omega",
				{ api, app },
				{},
				{ fuzzy: fakeFuzzy },
			);
			expect(degraded).toBe(true);
			expect(results.map((r) => r.source_path)).toEqual(["a.md"]);
		}
	});
});

describe("searchEngram hybrid", () => {
	const app = fakeApp([
		{ path: "a.md", content: "omega alpha" },
		{ path: "b.md", content: "omega beta" },
	]);

	it("fuses semantic + keyword on source_path and dedupes notes", async () => {
		const api = {
			search: async () => ({
				query: "omega",
				results: [
					{
						text: "semantic chunk for b",
						title: "B",
						heading_path: "Top > B",
						source_path: "b.md",
						tags: [],
						wikilinks: [],
						score: 0.9,
						vector_score: 0.9,
						rerank_score: 0.9,
					},
				],
			}),
		} as any;
		const { results, degraded } = await searchEngram(
			"hybrid",
			"omega",
			{ api, app },
			{ limit: 10 },
			{ fuzzy: fakeFuzzy },
		);
		expect(degraded).toBe(false);
		// b.md appears in both lists → ranked first, exactly once.
		expect(results.map((r) => r.source_path)).toEqual(["b.md", "a.md"]);
		// b.md matched both legs; a.md only the keyword leg.
		const byPath = new Map(results.map((r) => [r.source_path, r]));
		expect(byPath.get("b.md")?.matchType).toBe("both");
		expect(byPath.get("a.md")?.matchType).toBe("keyword");
		// Semantic chunk text preferred for the snippet when a semantic result exists.
		expect(byPath.get("b.md")?.text).toBe("semantic chunk for b");
	});

	it("tags a semantic-only note as matchType 'semantic'", async () => {
		// "gamma" matches no local file via fakeFuzzy → keyword leg empty;
		// the backend returns a.md → fused result is semantic-only.
		const api = {
			search: async () => ({
				query: "gamma",
				results: [
					{
						text: "semantic chunk for a",
						title: "A",
						heading_path: "Top > A",
						source_path: "a.md",
						tags: [],
						wikilinks: [],
						score: 0.9,
						vector_score: 0.9,
						rerank_score: 0.9,
					},
				],
			}),
		} as any;
		const { results } = await searchEngram(
			"hybrid",
			"gamma",
			{ api, app },
			{ limit: 10 },
			{ fuzzy: fakeFuzzy },
		);
		expect(results.map((r) => r.source_path)).toEqual(["a.md"]);
		expect(results[0].matchType).toBe("semantic");
		expect(results[0].text).toBe("semantic chunk for a");
	});

	it("degrades to keyword-only when the backend throws", async () => {
		const api = {
			search: async () => {
				throw new Error("offline");
			},
		} as any;
		const { results, degraded } = await searchEngram(
			"hybrid",
			"omega",
			{ api, app },
			{},
			{ fuzzy: fakeFuzzy },
		);
		expect(degraded).toBe(true);
		expect(results.map((r) => r.source_path).sort()).toEqual(["a.md", "b.md"]);
	});
});

describe("searchEngram hybrid tag consistency", () => {
	it("AND-filters the semantic side client-side (no OR leakage)", async () => {
		const app = fakeApp([
			{ path: "both.md", content: "omega", tags: ["health", "diet"] },
			{ path: "onlyhealth.md", content: "zzz", tags: ["health"] }, // keyword won't match "omega"
		]);
		// Backend (OR) returns onlyhealth.md even though it lacks "diet":
		const api = {
			search: async () => ({
				query: "omega",
				results: [
					{
						text: "semantic",
						title: "OnlyHealth",
						heading_path: "",
						source_path: "onlyhealth.md",
						tags: [],
						wikilinks: [],
						score: 0.9,
						vector_score: 0.9,
						rerank_score: 0.9,
					},
					{
						text: "semantic",
						title: "Both",
						heading_path: "",
						source_path: "both.md",
						tags: [],
						wikilinks: [],
						score: 0.7,
						vector_score: 0.7,
						rerank_score: 0.7,
					},
				],
			}),
		} as any;
		const { results } = await searchEngram(
			"hybrid",
			"omega",
			{ api, app },
			{ tags: ["health", "diet"] },
			{ fuzzy: fakeFuzzy },
		);
		const paths = results.map((r) => r.source_path);
		expect(paths).toContain("both.md");
		expect(paths).not.toContain("onlyhealth.md"); // OR-leaked note excluded
	});
});

describe("searchEngram semantic — backend web-card shape (path/snippet)", () => {
	it("maps path→source_path and snippet→text without throwing", async () => {
		const api = {
			search: async () => ({
				results: [
					{
						id: "n1",
						path: "health/fish.md",
						title: "Fish",
						folder: "health",
						heading_path: "Health > Oils",
						snippet: "  omega-3 oils help  ",
						score: 0.8,
						match_count: 2,
					},
				],
			}),
		} as any;
		const { results, degraded } = await searchEngram(
			"semantic",
			"omega",
			{ api, app: {} as any },
			{ limit: 5 },
		);
		expect(degraded).toBe(false);
		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({
			source_path: "health/fish.md",
			title: "Fish",
			heading_path: "Health > Oils",
			text: "omega-3 oils help",
			score: 0.8,
		});
	});

	it("does not throw when a result has neither text nor snippet", async () => {
		const api = {
			search: async () => ({
				results: [{ path: "a.md", title: "A", score: 0.5 }],
			}),
		} as any;
		const { results, degraded } = await searchEngram(
			"semantic",
			"q",
			{ api, app: {} as any },
			{},
		);
		expect(degraded).toBe(false);
		expect(results[0].text).toBe("");
		expect(results[0].source_path).toBe("a.md");
	});
});
