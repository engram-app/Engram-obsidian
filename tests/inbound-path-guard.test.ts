import { describe, expect, test } from "bun:test";
import {
	ignoredPathProblem,
	inboundFileProblem,
	inboundPathProblem,
} from "../src/inbound-path-guard";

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
		expect(inboundPathProblem("obsidian-notes/a.md", ".obsidian")).toBeNull();
	});

	test("a host with no reported config dir refuses every write", () => {
		expect(inboundPathProblem(".Obsidian/app.json", undefined)).not.toBeNull();
		expect(inboundPathProblem("notes/a.md", undefined)).not.toBeNull();
		expect(inboundPathProblem("notes/a.md", "")).not.toBeNull();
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
		".obsidian... /app.json",
		// An NTFS stream suffix names the folder itself on Windows.
		".obsidian::$INDEX_ALLOCATION/plugins/x/main.js",
		".git:$i30:$INDEX_ALLOCATION/config",
		// Dot-and-space-only names have no Windows name once trimmed.
		".../x.md",
		". /x.md",
		"a/.. /x.md",
		"a/ ./x.md",
		// Full-width forms fold to the same dots and spaces.
		"a/\u3000/x.md",
		"a/\uff0e\uff0e/x.md",
		// Any dot-led root folder may be some device's config dir
		// (Obsidian requires config dirs to be dot-named at the root).
		".obsidian.bak/a.md",
		".obsidian-mobile/icons/a.svg",
		".attachments-like/x.png",
		"\uff0eobsidian/a.svg",
		// Obsidian forbids ":" in names; on Windows it names an NTFS stream.
		"a/:x/y.md",
		".a/:x/y.md",
		"Caf\u00e9/:x/y.md",
		"notes/a:b.md",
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
		"Ünïcödé/naïve café.md",
		"v1.2/notes.md",
		"draft~1.md",
		"Version~2/a.md",
		// Legal folder names on macOS, Linux, iOS and Android; the server keeps them.
		"folder./note.md",
		"Acme Inc./Plan.md",
		"Draft /a.md",
		// A dot-led folder below the root is not a config dir.
		"notes/.archive/a.md",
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

	test("refuses a file name that ends in a dot or space", () => {
		expect(inboundFileProblem("note.md.", CFG)).not.toBeNull();
		expect(inboundFileProblem("note.md ", CFG)).not.toBeNull();
		expect(inboundFileProblem("payload.exe.", CFG)).not.toBeNull();
	});

	test("still applies the path rules", () => {
		expect(inboundFileProblem(".OBSIDIAN/x.png", CFG)).not.toBeNull();
		expect(inboundFileProblem("a/../b.png", CFG)).not.toBeNull();
	});
});

describe("ignoredPathProblem: local ignore", () => {
	test("a local file with ':' still syncs (renamed on push), but no server path may carry one", () => {
		expect(ignoredPathProblem("Notes/What? Why: How*.md", CFG)).toBeNull();
		expect(inboundPathProblem("Notes/What? Why: How*.md", CFG)).not.toBeNull();
	});
});

describe("inboundFileProblem: fullwidth colon", () => {
	// U+FF1A is an ordinary name character on every filesystem (no NTFS
	// stream), Obsidian allows it, and the server keeps it. It is the usual
	// stand-in for ":" in titles, so refusing it strands notes on one device.
	test("accepts a server path whose name holds U+FF1A", () => {
		expect(inboundFileProblem("会议：周一.md", CFG)).toBeNull();
		expect(inboundFileProblem("Notes/Q1： plan.md", CFG)).toBeNull();
		expect(inboundPathProblem("Meetings：2026/a.md", CFG)).toBeNull();
	});

	test("still refuses a reserved folder spelled with it", () => {
		expect(inboundFileProblem(".git：x/a.md", CFG)).not.toBeNull();
		expect(inboundFileProblem("．obsidian：x/a.png", CFG)).not.toBeNull();
	});
});

describe("ignoredPathProblem agrees with isVaultPath (vault-path.ts)", () => {
	// A one-letter name before ":" is a title, not a drive (macOS Finder
	// writes "Q/A" as "Q:A"). vault-path.ts syncs it; the local ignore must too.
	test("a local 'Q:A' note is not ignored as a drive letter", () => {
		expect(ignoredPathProblem("Q:A session.md", CFG)).toBeNull();
		expect(ignoredPathProblem("x:y.md", CFG)).toBeNull();
	});

	test("real drive paths stay refused both ways", () => {
		for (const p of ["C:/Windows/x.md", "c:", "C:\\x.md"]) {
			expect(ignoredPathProblem(p, CFG)).not.toBeNull();
		}
		expect(inboundPathProblem("c:x.md", CFG)).not.toBeNull();
	});
});
