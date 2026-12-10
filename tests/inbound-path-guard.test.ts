import { describe, expect, test } from "bun:test";
import { inboundFileProblem, inboundPathProblem } from "../src/inbound-path-guard";

const CFG = ".obsidian";

describe("inboundPathProblem: reserved folders", () => {
	const reserved = [
		".obsidian/plugins/x/main.js",
		".OBSIDIAN/plugins/x/main.js",
		".Obsidian/plugins/x/main.js",
		".Obsidian/",
		"notes/.obsidian/app.json",
		// Fullwidth dot (U+FF0E) and fullwidth letters fold to ".obsidian" under NFKC.
		"\uFF0Eobsidian/plugins/x/main.js",
		"\uFF0E\uFF2F\uFF22\uFF33\uFF29\uFF24\uFF29\uFF21\uFF2E/app.json",
		// A zero-width joiner some filesystems ignore when comparing names.
		".obsi\u200Ddian/app.json",
		".git",
		".git/config",
		".GIT/config",
		"sub/.Git/hooks/pre-commit",
		".hg/hgrc",
		".svn/entries",
		".trash/x.md",
		".Trash/x.md",
	];
	for (const p of reserved) {
		test(`rejects ${JSON.stringify(p)}`, () => {
			expect(inboundPathProblem(p, CFG)).not.toBeNull();
		});
	}

	test("uses the vault's configured config dir, not a hardcoded .obsidian", () => {
		expect(inboundPathProblem(".myconfig/plugins/x/main.js", ".myconfig")).not.toBeNull();
		expect(inboundPathProblem(".MyConfig/app.json", ".myconfig")).not.toBeNull();
		expect(inboundPathProblem(".obsidian-notes/a.md", ".obsidian")).toBeNull();
	});

	test("a host with no reported config dir still protects .obsidian", () => {
		expect(inboundPathProblem(".Obsidian/app.json", undefined)).not.toBeNull();
		expect(inboundPathProblem("notes/a.md", undefined)).toBeNull();
	});

	test("Windows 8.3 short names for a folder are refused", () => {
		expect(inboundPathProblem("OBSIDI~1/plugins/x/main.js", CFG)).not.toBeNull();
		expect(inboundPathProblem("GIT~1/config", CFG)).not.toBeNull();
	});
});

describe("inboundPathProblem: structural", () => {
	const bad = [
		"",
		"a/../.obsidian/app.json",
		"../outside.md",
		"a/./b.md",
		"/etc/passwd",
		"C:/Windows/x.md",
		"c:x.md",
		"a\\b.md",
		"a\u0000.md",
		"a\nb.md",
		".obsidian./plugins/x/main.js",
		".obsidian /app.json",
		"folder./note.md",
		"note.md.",
		"note.md ",
	];
	for (const p of bad) {
		test(`rejects ${JSON.stringify(p)}`, () => {
			expect(inboundPathProblem(p, CFG)).not.toBeNull();
		});
	}

	const ok = [
		"note.md",
		"Folder/Sub/note.md",
		"Folder/",
		"ok//sub",
		".attachments-like/x.png",
		"Ünïcödé/naïve café.md",
		"v1.2/notes.md",
		"draft~1.md",
		"Version~2/a.md",
	];
	for (const p of ok) {
		test(`accepts ${JSON.stringify(p)}`, () => {
			expect(inboundPathProblem(p, CFG)).toBeNull();
		});
	}
});

describe("inboundFileProblem: extension allowlist", () => {
	test("accepts the extensions the plugin itself syncs, any case", () => {
		for (const p of [
			"a.md",
			"a.canvas",
			"img.png",
			"IMG.PNG",
			"doc.pdf",
			"clip.MP4",
			"a.zip",
		]) {
			expect(inboundFileProblem(p, CFG)).toBeNull();
		}
	});

	test("refuses extensions the plugin never uploads", () => {
		for (const p of [
			"main.js",
			"x/tasks.json",
			"workflow.yml",
			"Makefile",
			"run.exe",
			"style.css",
			"img.png.js",
		]) {
			expect(inboundFileProblem(p, CFG)).not.toBeNull();
		}
	});

	test("still applies the path rules", () => {
		expect(inboundFileProblem(".OBSIDIAN/x.png", CFG)).not.toBeNull();
		expect(inboundFileProblem("a/../b.png", CFG)).not.toBeNull();
	});
});
