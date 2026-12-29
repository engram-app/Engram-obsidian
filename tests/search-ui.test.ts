/**
 * Smoke test for the shared SearchPanel UI.
 *
 * SearchPanel renders via Obsidian's HTMLElement extensions (createDiv /
 * createEl / addClass …). This repo does NOT patch real jsdom/happy-dom
 * elements with those extensions (the existing render tests build their own
 * FakeEl tree adapters instead), and Bun's runtime has no `document` global
 * at all. So this smoke test self-skips when those extensions are unavailable;
 * the panel is fully exercised by the Obsidian E2E suite.
 */
import { describe, expect, it, type Mock } from "bun:test";
import { requestUrl, TFile } from "obsidian";
import { EngramApi } from "../src/api";
import { SearchPanel } from "../src/search-ui";
import { __noticeCapture } from "./__mocks__/obsidian";

const canRender =
	typeof document !== "undefined" &&
	typeof (document.createElement("div") as unknown as { createDiv?: unknown }).createDiv ===
		"function";

(canRender ? describe : describe.skip)("SearchPanel", () => {
	it("puts the search input first and tucks filters behind the settings toggle", () => {
		const parent = document.createElement("div");
		const ctx = {
			api: { search: async () => ({ query: "", results: [] }) } as never,
			app: {} as never,
		};
		const panel = new SearchPanel(parent, ctx, {
			// "keyword" is no longer a user-facing mode; it must fall back gracefully.
			defaultMode: "keyword",
		});
		// Search row is the first child; the filters panel is hidden by default.
		expect(parent.firstElementChild?.classList.contains("engram-search-row")).toBe(true);
		expect(parent.querySelector('.engram-search-row input[type="search"]')).not.toBeNull();
		expect(
			parent.querySelector(".engram-search-filters")?.classList.contains("is-hidden"),
		).toBe(true);
		panel.destroy();
	});
});

const mockRequestUrl = requestUrl as unknown as Mock<() => Promise<unknown>>;

/** `run()` needs no DOM beyond the fields it reads, so it runs on a bare panel. */
describe("a search the server did not answer", () => {
	const searchWith = async (mode: "keyword" | "semantic" | "hybrid", failure: unknown) => {
		mockRequestUrl.mockImplementation(async () => {
			throw failure;
		});
		const note = new TFile("omega.md");
		const shown: string[][] = [];
		const panel = Object.assign(Object.create(SearchPanel.prototype), {
			ctx: {
				api: new EngramApi("https://engram.test", "key"),
				app: {
					vault: { getMarkdownFiles: () => [note], cachedRead: async () => "omega" },
					metadataCache: { getFileCache: () => null },
				},
			},
			mode,
			runGeneration: 0,
			inputEl: { value: "omega" },
			folderEl: { value: "" },
			parseTags: () => undefined,
			renderResults() {
				shown.push(this.results.map((r: { source_path: string }) => r.source_path));
			},
		});
		__noticeCapture.notices.length = 0;
		try {
			await panel.run();
		} finally {
			mockRequestUrl.mockReset();
		}
		expect(shown).toEqual([["omega.md"]]);
		return __noticeCapture.notices.map((n) => n.message);
	};

	for (const mode of ["keyword", "semantic", "hybrid"] as const) {
		it(`names the daily limit, not the connection (${mode})`, async () => {
			const refused = Object.assign(new Error("Request failed, status 402"), {
				status: 402,
				json: { error: "limit_exceeded", reason: "ai_searches_per_day_exceeded" },
			});
			const notices = await searchWith(mode, refused);
			expect(notices).toHaveLength(1);
			expect(notices[0]).toContain("Daily AI search limit reached.");
		});

		it(`still reports a lost connection (${mode})`, async () => {
			expect(await searchWith(mode, new Error("net::ERR_INTERNET_DISCONNECTED"))).toEqual([
				"Engram unreachable. Showing matches from this device only.",
			]);
		});
	}
});
