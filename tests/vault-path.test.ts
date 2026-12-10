import { describe, expect, test } from "bun:test";
import { isNoteKey, isVaultPath, withoutNonVaultKeys } from "../src/vault-path";

describe("isVaultPath", () => {
	test.each([
		["a.md"],
		["Notes/Sub/deep/n.md"],
		["file/Users/a/n.md"], // the backend's sanitized echo: a real vault path
		["notes/a:b.md"], // ':' mid-segment (legal on Linux vaults)
		["Meeting: notes.md"],
		["todo:list.md"], // root name with ':' and no slash after it
		["日本語/ノート.md"],
		["Ünïcødé/émoji 🧠.md"],
		["..md"],
		["a..b/c.md"],
		[".obsidian/x.md"],
		// Root names that START with a scheme word then ": " are titles, not
		// URLs: rejecting them stopped them syncing and threw in getOrMint.
		["App: ideas.md"],
		["Content: Q3 plan.md"],
		["File: taxes.md"],
		["Obsidian: tips.md"],
	])("accepts %s", (path) => {
		expect(isVaultPath(path)).toBe(true);
	});

	test.each([
		[""],
		["file:///Users/a/n.md"],
		["file:/Users/a/n.md"], // normalizePath of the above
		["file:Users/a/n.md"],
		["FILE:/Users/a/n.md"],
		["obsidian://open?vault=x"],
		["app://local/n.md"],
		["capacitor://localhost/_capacitor_file_/n.md"],
		["content://media/n.md"],
		["C:\\Users\\a\\n.md"],
		["C:/Users/a/n.md"],
		["c:"],
		["/abs/n.md"],
		["\\abs\\n.md"],
		["../x.md"],
		["a/../b.md"],
		["a/.."],
		["a\\..\\b.md"],
	])("rejects %s", (path) => {
		expect(isVaultPath(path)).toBe(false);
	});
});

describe("isNoteKey", () => {
	test("also rejects the stringified-null literals", () => {
		expect(isNoteKey("null")).toBe(false);
		expect(isNoteKey("undefined")).toBe(false);
		expect(isNoteKey("file:/Users/a/n.md")).toBe(false);
		expect(isNoteKey("a.md")).toBe(true);
	});
});

describe("withoutNonVaultKeys", () => {
	test("keeps vault keys, counts what it dropped", () => {
		const { kept, dropped } = withoutNonVaultKeys({
			"a.md": 1,
			"file:/Users/a/n.md": 2,
			"file/Users/a/n.md": 3,
		});
		expect(kept).toEqual({ "a.md": 1, "file/Users/a/n.md": 3 });
		expect(dropped).toBe(1);
	});
});
