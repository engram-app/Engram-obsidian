/** Settings show which folders are not uploaded and why, with a per-folder
 *  override. */
import { beforeEach, expect, test } from "bun:test";
import { __settingCapture, makeEl, TFile, TFolder } from "obsidian";
import { machineFolderOf } from "../src/machine-folders";
import { renderAdvancedTab } from "../src/tabs/advanced-tab";
import type { TabContext } from "../src/tabs/types";
import { DEFAULT_SETTINGS } from "../src/types";

const files = ["node_modules/a/i.js", "node_modules/b.js", "app/Cargo.toml", "app/target/x.o"];
let settings: typeof DEFAULT_SETTINGS;
let saves: number;

function render(): void {
	for (const list of Object.values(__settingCapture)) list.length = 0;
	const folder = (path: string, children: unknown[]) => new TFolder(path, children as TFile[]);
	const root = folder("/", [
		folder("node_modules", [
			folder("node_modules/a", [new TFile("node_modules/a/i.js")]),
			new TFile("node_modules/b.js"),
		]),
		folder("app", [
			new TFile("app/Cargo.toml"),
			folder("app/target", [new TFile("app/target/x.o")]),
		]),
		folder("build", [new TFile("build/plan.md")]),
	]);
	const plugin = {
		settings,
		manifest: { version: "0" },
		saveSettings: async () => void saves++,
		syncEngine: {
			shouldIgnore: (p: string) =>
				settings.ignorePatterns.split("\n").some((i) => i !== "" && p.startsWith(i)),
			machineFolder: (p: string) =>
				machineFolderOf(p, (f) => files.includes(f), settings.syncAnywayFolders),
		},
	};
	const app = {
		vault: {
			configDir: ".obsidian",
			getRoot: () => root,
			getFolderByPath: (p: string) => root.children.find((c) => c.path === p) ?? null,
		},
	};
	renderAdvancedTab({
		containerEl: makeEl(),
		app,
		plugin,
		redisplay: render,
	} as unknown as TabContext);
}
const buttons = (text: string) => __settingCapture.buttons.filter((b) => b.text === text);
const click = async (text: string, nth = 0) => {
	buttons(text)[nth]?.clickCb?.();
	await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
	settings = { ...DEFAULT_SETTINGS };
	saves = 0;
	render();
});

test("lists skipped folders at any depth with the reason", () => {
	expect(__settingCapture.names.some((n) => n.includes("node_modules/ (2 files)"))).toBe(true);
	expect(__settingCapture.names.some((n) => n.includes("app/target/ (1 file"))).toBe(true);
	expect(__settingCapture.descs.some((d) => d.includes("app/Cargo.toml"))).toBe(true);
	// `build` has no evidence: it syncs, so it is only a suggestion.
	expect(__settingCapture.names.some((n) => n.includes("build/"))).toBe(true);
	expect(buttons("Sync anyway")).toHaveLength(2);
	expect(buttons("Add to ignores")).toHaveLength(3);
});

test("Sync anyway is saved per folder and can be taken back", async () => {
	await click("Sync anyway", 0);
	expect(settings.syncAnywayFolders).toEqual(["node_modules"]);
	expect(DEFAULT_SETTINGS.syncAnywayFolders).toEqual([]);
	expect(saves).toBe(1);
	expect(buttons("Sync anyway")).toHaveLength(1);
	await click("Skip new files");
	expect(settings.syncAnywayFolders).toEqual([]);
	expect(buttons("Sync anyway")).toHaveLength(2);
});

test("Add to ignores adds the folder pattern and drops the row", async () => {
	await click("Add to ignores", 0);
	expect(settings.ignorePatterns).toBe("node_modules/");
	expect(buttons("Sync anyway")).toHaveLength(1);
});
