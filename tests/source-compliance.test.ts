/**
 * Compliance test: source-level Obsidian community rules.
 *
 * Mirrors a subset of `eslint-plugin-obsidianmd` rules at the *file-text* level
 * (regex / substring) so that:
 *   1. A misconfigured eslint.config.mts cannot silently disable them.
 *   2. They run in <100ms with `bun test`, not seconds with ESLint.
 *   3. The test suite documents the intent, with rule references.
 *
 * For semantic checks beyond text patterns we still rely on the ESLint rule;
 * these tests are belt-and-suspenders, not a replacement.
 *
 * Rules mirrored (ID = `obsidianmd/<rule>`):
 *   - sample-names                  → no MyPlugin/SampleModal/etc.
 *   - no-sample-code                → no `registerInterval(window.setInterval(...,'setInterval'))`
 *   - hardcoded-config-path         → no bare `.obsidian` path literal
 *   - commands/no-default-hotkey    → no `hotkeys:` key in addCommand
 *   - commands/no-command-in-command-id   → addCommand id/name without 'command'
 *   - commands/no-command-in-command-name
 *   - commands/no-plugin-id-in-command-id
 *   - commands/no-plugin-name-in-command-name
 *   - no-forbidden-elements         → no createElement('style' | 'link')
 *   - platform                      → no navigator.userAgent / .platform
 *   - regex-lookbehind              → no `(?<=` / `(?<!` in regex (mobile)
 *   - no-global-this                → no bare `global` / `globalThis`
 *
 * Plus Developer-policy + Guidelines text-level catches:
 *   - no `innerHTML`, `outerHTML`, `insertAdjacentHTML` (XSS surface)
 *   - no `var ` declarations
 *   - no `app` (bare global) — must use `this.app`
 *   - no plugin self-update mechanism keywords (defensive)
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const repoRoot = join(import.meta.dir, "..");
const srcRoot = join(repoRoot, "src");
const manifest = JSON.parse(readFileSync(join(repoRoot, "manifest.json"), "utf8")) as {
	id: string;
	name: string;
	isDesktopOnly: boolean;
};

type SourceFile = { path: string; rel: string; text: string; lines: string[] };

function walkTsFiles(root: string): SourceFile[] {
	const out: SourceFile[] = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const p = join(root, entry.name);
		if (entry.isDirectory()) out.push(...walkTsFiles(p));
		else if (entry.isFile() && p.endsWith(".ts") && !p.endsWith(".d.ts")) {
			const text = readFileSync(p, "utf8");
			out.push({ path: p, rel: relative(repoRoot, p), text, lines: text.split("\n") });
		}
	}
	return out;
}

const sources = walkTsFiles(srcRoot);

/** Strip line/block comments + string literals while preserving line boundaries. */
function stripCommentsAndStrings(text: string): string {
	const blankExceptNewlines = (m: string) => m.replace(/[^\n]/g, " ");
	return text
		.replace(/\/\*[\s\S]*?\*\//g, blankExceptNewlines)
		.replace(/(^|[^:\\])\/\/[^\n]*/g, "$1") // avoid eating "http://"
		.replace(/`(?:[^`\\]|\\.)*`/g, blankExceptNewlines)
		.replace(/"(?:[^"\\]|\\.)*"/g, '""')
		.replace(/'(?:[^'\\]|\\.)*'/g, "''");
}

type Finding = { file: string; line: number; snippet: string };

function findInSources(
	predicate: (lineText: string, rawText: string) => boolean,
	files: SourceFile[] = sources,
): Finding[] {
	const findings: Finding[] = [];
	for (const f of files) {
		const stripped = stripCommentsAndStrings(f.text);
		const strippedLines = stripped.split("\n");
		for (let i = 0; i < strippedLines.length; i++) {
			if (predicate(strippedLines[i], f.text)) {
				findings.push({ file: f.rel, line: i + 1, snippet: f.lines[i]?.trim() ?? "" });
			}
		}
	}
	return findings;
}

describe("sample-names — no template class/interface names", () => {
	const SAMPLE_NAMES = ["MyPlugin", "MyPluginSettings", "SampleSettingTab", "SampleModal"];
	test.each(SAMPLE_NAMES)("no occurrence of '%s' as a declaration", (name) => {
		const re = new RegExp(`\\b(class|interface)\\s+${name}\\b`);
		const found = findInSources((line) => re.test(line));
		expect(found).toEqual([]);
	});

	test("no `mySetting` property name (sample-names rule)", () => {
		const found = findInSources((line) => /\bmySetting\s*[:?]/.test(line));
		expect(found).toEqual([]);
	});
});

describe("no-sample-code — template snippets removed", () => {
	test("no sample `registerInterval` template call", () => {
		// from eslint-plugin-obsidianmd template: window.setInterval with the literal 'setInterval' log
		const matches = sources.filter((f) =>
			/registerInterval\s*\(\s*window\.setInterval\s*\([^)]*console\.log\(\s*['"]setInterval['"]/.test(
				f.text,
			),
		);
		expect(matches.map((f) => f.rel)).toEqual([]);
	});

	test("no sample `registerDomEvent` template call", () => {
		const matches = sources.filter((f) =>
			/registerDomEvent\s*\(\s*document\s*,\s*['"]click['"][\s\S]*?console\.log\(\s*['"]click['"]/.test(
				f.text,
			),
		);
		expect(matches.map((f) => f.rel)).toEqual([]);
	});
});

describe("hardcoded-config-path — no bare `.obsidian` literal", () => {
	test("no string literal contains `.obsidian` as a path segment", () => {
		// Rule operates on Literal AST nodes; approximate by extracting
		// quoted string literals from each line (after comment-stripping)
		// and checking the upstream rule's regex against each literal.
		const findings: Finding[] = [];
		const re = /(?<![a-zA-Z0-9])\.obsidian(?![a-zA-Z0-9_-])/;
		// Match only "..." and '...' literals; backticks are stripped to spaces
		// by stripCommentsAndStrings to skip JSDoc/Markdown code spans.
		const literalRe = /(['"])(?:\\.|(?!\1).)*\1/g;
		for (const f of sources) {
			const strippedLines = stripCommentsAndStrings(f.text).split("\n");
			strippedLines.forEach((line, i) => {
				const literals = line.match(literalRe) ?? [];
				if (literals.some((l) => re.test(l))) {
					findings.push({ file: f.rel, line: i + 1, snippet: f.lines[i]?.trim() ?? "" });
				}
			});
		}
		expect(findings).toEqual([]);
	});
});

describe("commands/* — addCommand best practices", () => {
	// Parse every `this.addCommand({...})` block once.
	type Cmd = { file: string; line: number; body: string };
	const commandBlocks: Cmd[] = [];
	for (const f of sources) {
		const re = /this\.addCommand\s*\(\s*\{([\s\S]*?)\}\s*\)/g;
		for (const m of f.text.matchAll(re)) {
			const upto = f.text.slice(0, m.index ?? 0);
			commandBlocks.push({
				file: f.rel,
				line: upto.split("\n").length,
				body: m[1],
			});
		}
	}

	const extractField = (body: string, key: string): string | undefined => {
		const m = body.match(new RegExp(`${key}\\s*:\\s*(['"\`])([^'"\`]*)\\1`));
		return m?.[2];
	};

	test("at least one addCommand exists (sanity)", () => {
		expect(commandBlocks.length).toBeGreaterThan(0);
	});

	test("no command id contains the word 'command'", () => {
		const offenders = commandBlocks.filter((c) =>
			extractField(c.body, "id")?.toLowerCase().includes("command"),
		);
		expect(offenders.map((c) => `${c.file}:${c.line}`)).toEqual([]);
	});

	test("no command name contains the word 'command'", () => {
		const offenders = commandBlocks.filter((c) =>
			extractField(c.body, "name")?.toLowerCase().includes("command"),
		);
		expect(offenders.map((c) => `${c.file}:${c.line}`)).toEqual([]);
	});

	test("no command id contains the plugin id", () => {
		const pid = manifest.id.toLowerCase();
		const offenders = commandBlocks.filter((c) =>
			extractField(c.body, "id")?.toLowerCase().includes(pid),
		);
		expect(offenders.map((c) => `${c.file}:${c.line}`)).toEqual([]);
	});

	test("no command name contains the plugin name", () => {
		const pname = manifest.name.toLowerCase();
		const offenders = commandBlocks.filter((c) =>
			extractField(c.body, "name")?.toLowerCase().includes(pname),
		);
		expect(offenders.map((c) => `${c.file}:${c.line}`)).toEqual([]);
	});

	test("no command sets default `hotkeys`", () => {
		const offenders = commandBlocks.filter((c) => /\bhotkeys\s*:/.test(c.body));
		expect(offenders.map((c) => `${c.file}:${c.line}`)).toEqual([]);
	});
});

describe("no-forbidden-elements — no createElement('style'|'link')", () => {
	test.each(["style", "link"])("no document.createElement('%s')", (tag) => {
		const found = findInSources((line) =>
			new RegExp(`document\\.createElement\\s*\\(\\s*['"\`]${tag}['"\`]`).test(line),
		);
		expect(found).toEqual([]);
	});

	test.each(["style", "link"])("no .createEl('%s', ...)", (tag) => {
		const found = findInSources((line) =>
			new RegExp(`\\.createEl\\s*\\(\\s*['"\`]${tag}['"\`]`).test(line),
		);
		expect(found).toEqual([]);
	});
});

describe("platform — no navigator.userAgent / .platform", () => {
	test.each(["userAgent", "platform"])("no navigator.%s access", (prop) => {
		const re = new RegExp(`(?:^|[^.\\w])(?:window\\.)?navigator\\.${prop}\\b`);
		const found = findInSources((line) => re.test(line));
		expect(found).toEqual([]);
	});
});

describe("regex-lookbehind — not allowed when isDesktopOnly=false", () => {
	test("no `(?<=` or `(?<!` regex pattern in source", () => {
		if (manifest.isDesktopOnly) return;
		const re = /\(\?<[=!]/;
		const found = findInSources((line) => re.test(line));
		expect(found).toEqual([]);
	});
});

describe("no-global-this — no bare `global` / `globalThis`", () => {
	test("no top-level `globalThis.` or `global.` reference", () => {
		// member expressions like `foo.globalThis` are OK; bare ones are not.
		const found = findInSources((line) =>
			/(?:^|[^.\w])(globalThis|global)\.[A-Za-z_]/.test(line),
		);
		expect(found).toEqual([]);
	});
});

describe("Developer policy — no innerHTML / outerHTML / insertAdjacentHTML", () => {
	test.each(["innerHTML", "outerHTML", "insertAdjacentHTML"])(
		"no `.%s` assignment / call",
		(api) => {
			const re = new RegExp(`\\.${api}\\b`);
			const found = findInSources((line) => re.test(line));
			expect(found).toEqual([]);
		},
	);
});

describe("Plugin guidelines — no `var ` declarations", () => {
	test("no `var ` keyword in src/*.ts", () => {
		const found = findInSources((line) => /(^|[\s;{])var\s+[A-Za-z_]/.test(line));
		expect(found).toEqual([]);
	});
});

describe("Plugin guidelines — no plugin self-update mechanism", () => {
	test("no obvious self-update keywords", () => {
		// Defensive: catches "checkForUpdate", "selfUpdate", "downloadPlugin" etc.
		const re = /\b(selfUpdate|checkForUpdate|autoUpdatePlugin|downloadPlugin)\b/;
		const found = findInSources((line) => re.test(line));
		expect(found).toEqual([]);
	});
});

describe("Plugin guidelines — never use the global `app` object", () => {
	test("no `window.app` reference", () => {
		// https://docs.obsidian.md/Plugins/Releasing/Plugin+guidelines#Avoid+the+global+%60app%60+object
		// The guideline specifically forbids the GLOBAL `app` (and `window.app`).
		// Function parameters named `app` are fine (used by helper utilities).
		const found = findInSources((line) => /\bwindow\.app\b/.test(line));
		expect(found).toEqual([]);
	});
});

/**
 * Privacy invariant: nothing in the plugin may retain note content for export.
 *
 * A CRDT wire frame or Yjs update is NOT opaque — the note body is recoverable
 * from it, base64 or not. The sync recorder stored whole inbound frames in a
 * 5,000-entry buffer that `__engramDebug.timeline()` serialized to a string a
 * user could paste into a public issue. It was removed for that reason.
 *
 * These are text-level guards, so they cannot catch every reintroduction — but
 * they catch the shapes that actually occurred, and a deliberate new capture
 * has to edit this file, which is the point.
 */

/** The inside of every `${...}` in a template, brace-balanced.
 *
 *  A `\$\{[^{}]*\}` regex cannot cross a nested brace, so `${f({ k: v })}` and
 *  a nested template were skipped entirely — not flagged, not inspected. An
 *  expression the guard never looks at is indistinguishable from a safe one. */
function interpolations(text: string): string[] {
	const out: string[] = [];
	for (let i = 0; i < text.length - 1; i++) {
		if (text[i] !== "$" || text[i + 1] !== "{") continue;
		let depth = 1;
		let j = i + 2;
		for (; j < text.length && depth > 0; j++) {
			if (text[j] === "{") depth++;
			else if (text[j] === "}") depth--;
		}
		if (depth !== 0) continue;
		out.push(text.slice(i + 2, j - 1));
		i = j - 1;
	}
	return out;
}

describe("privacy — no content retention for export", () => {
	// Matched on the IDENTIFIER, not the module string. findInSources runs its
	// predicate against stripCommentsAndStrings(), which blanks every string
	// literal — so a regex looking for `from "../sync-recorder"` was testing
	// `from ""` and could never fail. It passed against the pre-removal source,
	// which is the definition of a guard that does not guard.
	test("the sync recorder stays deleted", () => {
		const found = findInSources((line) => /\bSyncRecorder\b|\bserializeTimeline\b/.test(line));
		expect(found).toEqual([]);
	});

	// The content escape hatch on the debug snapshot. Nothing else stops it
	// coming back, and its whole failure mode is that it looks harmless.
	test("the debug snapshot has no content opt-in", () => {
		const found = findInSources((line) => /\bincludeContent\b|\bSnapshotOpts\b/.test(line));
		expect(found).toEqual([]);
	});

	// The offending shape: a whole frame or update handed to a buffer. Sibling
	// seams recorded a length or a hash and were fine; this is the one that
	// carried the body.
	//
	// WHAT THIS CATCHES — an object or array literal, on ONE line or across
	// several, holding `b64` / `frameB64` / a `frame:`-style key, anywhere
	// except the single real wire send.
	//
	// WHAT IT DOES NOT — and this list is the point of writing it down, because
	// a text guard whose comment overstates its reach is worse than no guard:
	// the next reviewer trusts it.
	//   * an ALIAS: `const payload = b64; buf.push({ ts, payload })`
	//   * two statements: `const r = {}; r.b64 = b64; buf.push(r)`
	//   * a stash nested INSIDE the exempt wire send's payload
	//   * string building: `this.log += docId + ":" + b64`
	// Catching those needs dataflow, not regex. The runtime seam
	// (`safeSlug` / the `anomaly()` argument validation in remote-log.ts) is
	// where enforcement that cannot be evaded by rewriting belongs; this guard
	// is the cheap first net. An earlier version of this comment pointed at
	// `redactPathLike`, which was deleted with the redactor it belonged to —
	// a guard whose comment cites a function that does not exist reads as
	// stronger than it is.
	test("no frame or update is stashed in a payload object", () => {
		// Token-level, not literal-level. `[^{}]*` cannot cross a nested brace,
		// so `{ ts, meta: {}, b64 }` and `[Date.now(), ids[0], b64]` both walked
		// past the previous version. Matching `b64` in shorthand POSITION —
		// preceded by `{`, `,` or `[`, followed by `,`, `}` or `]` — needs no
		// span at all, so nesting cannot defeat it.
		// One level of nesting allowed inside the literal — `[^{}]*` alone could
		// not cross `{ ts, meta: {}, b64 }` or `[Date.now(), ids[0], b64]`, which
		// are ordinary shapes, not contrived ones.
		//
		// ONE level, not "all of them". This is a hand-rolled depth-1 matcher, so
		// `{ ts, m: { a: { b: 1 } }, b64 }` is NOT caught, and neither are a
		// spread (`{ ...{ b64 } }`), a getter, or a nested subscript
		// (`[a[b[0]], b64]`). Raising the constant does not close the class; only
		// a parser would. Stated plainly because the previous version of this
		// comment claimed the bypass set was closed when it had merely grown by
		// one — and a guard trusted beyond its reach is worse than none.
		//
		// Still anchored on literal POSITION (`[([=:,]` before the brace). A bare
		// token match like `, b64,` cannot tell an object literal from a call
		// argument, and flagged `this.onNoteYjsUpdate?.(noteId, b64, head, seq)`.
		// A guard that cries wolf gets deleted.
		const shapes = [
			/\b(frame|frameB64|update|content|text|body)\s*:\s*(frameB64|frame|update|b64)\b/g,
			/[([=:,]\s*\{(?:[^{}]|\{[^{}]*\})*?\b(frameB64|b64)\s*[,}]/g,
			/[([=:,]\s*\[(?:[^[\]]|\[[^[\]]*\])*?\b(frameB64|b64)\s*[,\]]/g,
		];
		// The one legitimate wire send, matched as a WHOLE STATEMENT rather than
		// by an anchor within it. A statement-scoped `wireSend.test(...)` let a
		// stash hide inside the exempt call:
		//
		//   this.send([this.crdtJoinRef, t, "crdt_msg",
		//             { doc_id: docId, b64: this.record({ b64 }) }]);
		//
		// Requiring the entire statement to equal the known-good form means any
		// wrapper, extra argument or reordering stops matching and is caught.
		// Two accommodations, both for the FORMATTER, not for semantics:
		// an optional `return` prefix (sendCrdt must honour whether the frame
		// reached the transport, and wiring.ts keys the provider buffer on that
		// boolean), and an optional trailing comma, because biome breaks a
		// wire send that crosses the line width into a multi-line array and
		// appends one. Neither loosens what is pinned: the payload object shape,
		// the argument list and their order still have to match exactly.
		const wireStatement =
			/^(?:return)?this\.send\(\[this\.crdtJoinRef,[^{}]*\{\s*doc_id:\s*docId,\s*b64,\s*gen,\s*\.\.\.this\.editTimes\(docId,b64\)\s*\},?\]\);$/;

		// The per-vault index room's wire send (#362). A SECOND exact form rather
		// than a loosened first one: it differs only by having no doc_id — there
		// is one index room per vault, so the topic is the address — and widening
		// the original to make doc_id optional would exempt any `{ b64 }` object
		// reachable from a `this.send([this.crdtJoinRef, ...])` call, which is
		// most of what this check exists to catch.
		// The optional `const <name> =` prefix is the ONLY widening: `send` reports
		// whether the frame reached the transport (#433), and an index frame must
		// honour that to re-buffer on a half-open socket. It still pins the exact
		// wire shape, so a wrapper around the payload, an extra argument or a
		// reordering is caught as before — the result is read, never the frame
		// rewritten. Deliberately not applied to `wireStatement`: no note-frame
		// caller needs the boolean, so widening it too would exempt more for free.
		const indexWireStatement =
			/^(?:const[A-Za-z_$][\w$]*=)?this\.send\(\[this\.crdtJoinRef,[^{}]*\{\s*b64\s*\},?\]\);$/;

		// The THIRD legitimate wire send (#1409): `NoteChannel.crdtCreate`'s
		// genesis-frame create. It is a plain `sendRequest` call, not a
		// `this.send([this.crdtJoinRef, ...])` frame like the two above, so it
		// gets its own exact form rather than being folded into either. Because
		// no `;` separates the preceding method from this one in the stripped
		// source (a class member has no statement terminator), the extracted
		// "statement" includes the whole `crdtCreate` signature up to its own
		// closing `;` — matched here as one literal block, same "exact text,
		// not a loosened anchor" principle as the other two.
		const crdtCreateWireStatement =
			/^asynccrdtCreate\(docId:string,path:string,b64\?:string,onlyNew\?:boolean,\):Promise<CrdtCreateResult>\{constres=\(awaitthis\.sendRequest\("",\{doc_id:docId,path,\.\.\.\(b64===undefined\?\{\}:\{b64\}\),\.\.\.\(onlyNew\?\{new:true\}:\{\}\),\.\.\.this\.fileTimes\(docId,path\),\}\)\)asCrdtCreateReply;$/;

		// The FOURTH legitimate wire send (#1493): `NoteChannel.crdtDocUpdate`'s
		// room-free delivery of a queued edit. Like `crdtCreate` it is a plain
		// `sendRequest`, so it gets its own exact form for the same reason —
		// widening `crdtCreateWireStatement` to cover both would exempt any
		// `sendRequest` carrying a `b64`, which is most of what this check is
		// for. Same "whole statement, literal text" principle: a wrapper around
		// the payload, an extra argument or a reordering all stop matching.
		//
		// It ends at `as{head:string;` rather than a closing brace because the
		// extractor slices to the next `;`, and the first one here is INSIDE the
		// return type literal. Same reason `crdtCreateWireStatement` swallows a
		// whole method signature: the forms are transcriptions of what the
		// extractor actually produces, not of what the source looks like.
		const crdtDocUpdateWireStatement =
			/^asynccrdtDocUpdate\(docId:string,b64:string,updateId:string,gen=0,\):Promise<\{head:string\}>\{return\(awaitthis\.sendRequest\("",\{doc_id:docId,b64,update_id:updateId,gen,\.\.\.this\.fileTimes\(docId\),\}\)\)as\{head:string;$/;

		// The FIFTH (lineage generation): `NoteChannel.crdtRebase` sends the
		// whole old-lineage doc once so the server can merge its unsynced ops.
		// Same exact-statement principle as the two `sendRequest` forms above.
		const crdtRebaseWireStatement =
			/^asynccrdtRebase\(docId:string,gen:number,b64:string\):Promise<CrdtRebaseReply>\{return\(awaitthis\.sendRequest\("",\{doc_id:docId,gen,b64\},30000,\)\)asCrdtRebaseReply;$/;

		// Not a wire send: a room frame held in the registry (`inbox`, then
		// `merging`) until its note's turn merges it. Memory only and private;
		// the turn, the next one if a file read hangs, a delete of the note and
		// a teardown empty both, and nothing logs or exports them. Pinned to its
		// file as well as its exact text, so the same shape elsewhere is caught.
		const inboxStatement = /^constitem=\{frame:frameB64,gen,resolve,reject\};$/;

		const findings: Finding[] = [];
		for (const f of sources) {
			const stripped = stripCommentsAndStrings(f.text);
			for (const shape of shapes) {
				shape.lastIndex = 0;
				let m: RegExpExecArray | null = shape.exec(stripped);
				while (m !== null) {
					const from = stripped.lastIndexOf(";", m.index) + 1;
					const to = stripped.indexOf(";", shape.lastIndex - 1);
					// Leading `}` / `{` from the enclosing block survive the slice
					// (the previous statement's `;` is further back than the
					// block close), and they broke the `^` anchor — so the
					// exemption never matched and the real wire send was flagged.
					const statement = stripped
						.slice(from, to === -1 ? undefined : to + 1)
						.replace(/\s+/g, "")
						.replace(/^[^A-Za-z_$]*/, "");
					if (
						!wireStatement.test(statement) &&
						!indexWireStatement.test(statement) &&
						!crdtCreateWireStatement.test(statement) &&
						!crdtDocUpdateWireStatement.test(statement) &&
						!crdtRebaseWireStatement.test(statement) &&
						!(
							f.rel === "src/crdt/provider-registry.ts" &&
							inboxStatement.test(statement)
						)
					) {
						findings.push({
							file: f.rel,
							line: stripped.slice(0, m.index).split("\n").length,
							snippet: m[0].replace(/\s+/g, " ").trim(),
						});
					}
					m = shape.exec(stripped);
				}
			}
		}
		expect(findings).toEqual([]);
	});

	// A vault path is the most revealing thing this plugin knows: `Medical/`,
	// `Divorce 2026/`, `Job search/` give up the sensitive fact without anyone
	// reading the note. Bodies, titles and paths are encrypted at rest with
	// per-user keys — logging the path in clear puts it in client_logs,
	// CloudWatch and Loki, outside that boundary.
	//
	// Anchored on `rlog()` and reading ALL of its arguments, not on the first
	// one. A guard anchored on an argument that is already safe reports healthy
	// while blind — that is exactly how the anomaly() guard failed review.
	test("no rlog() call interpolates a path", () => {
		// Anything whose NAME says "path", plus the specific carriers this
		// codebase uses. The previous version enumerated only nine names and was
		// green while `copy`, `canonical`, `canonicalPath`, `priorPath` and
		// `relocatedPath` printed in clear on nine lines — a hand-listed guard
		// covers the sites you already remembered, which are not the ones that
		// leak. `/path/i` now catches every `*Path` / `path*` name without an
		// edit, and the rest are named because their names do not say "path".
		// Case-INSENSITIVE, and the flag lives on the RegExp rather than on the
		// pieces. `/path/i.source` is the plain string "path" — `.source` drops
		// the flag — so an earlier version of this line matched lowercase only
		// and walked straight past `canonicalPath`, `priorPath` and
		// `relocatedPath`, which are three of the nine leaks it was written to
		// catch. Verified by reverting each shape and watching this test go red.
		const NAMEY_RE =
			/path|\b(normalized|canonical|copy|basename|dirname|folder|folders|dest|destination|src|link|wikilink|title|query)\b/i;

		// A count of paths is exactly what we want kept — `${paths.length}` names
		// no folder, and a guard that flags counts gets deleted. Anchored on the
		// WHOLE expression: `${a.length}` is a count, `${a.length} of ${b.path}`
		// is two expressions (each checked), and `${dir.length + p.path}` is not
		// a count at all and must not slip through on its `.length` suffix.
		const COUNT_ONLY = /^[\w.?[\]()]*\.(length|size)$/;

		// `noteRef(x)` alone is sanctioned. `noteRef(x) + copy` is not — the
		// previous `includes("noteRef(")` test exempted the whole expression on
		// the strength of one safe call inside it, so concatenating a raw path
		// onto a wrapped one was a free pass.
		//
		// `errMsg` is here because its SECOND argument is a path handed over to
		// be redacted: `errMsg(e, path)` removes that exact string from the
		// error text. Passing a path there is the fix, not the violation, and a
		// guard that flags the fix gets switched off. Still whole-expression,
		// so `errMsg(e) + path` is caught.
		const WRAPPED_ONLY = /^(noteRef|beaconRoute|errMsg)\((?:[^()]|\([^()]*\))*\)$/;

		const findings: Finding[] = [];
		let inspected = 0;

		for (const f of sources) {
			if (f.rel.endsWith("note-ref.ts")) continue;
			for (const m of f.text.matchAll(/rlog\(\)\.(error|warn|info|diag)\(/g)) {
				let depth = 1;
				let i = (m.index ?? 0) + m[0].length;
				const start = i;
				for (; i < f.text.length && depth > 0; i++) {
					if (f.text[i] === "(") depth++;
					else if (f.text[i] === ")") depth--;
				}
				if (depth !== 0) continue;
				inspected += 1;

				const args = f.text.slice(start, i - 1);
				for (const inner of interpolations(args)) {
					const expr = inner.trim();
					if (WRAPPED_ONLY.test(expr)) continue;
					if (COUNT_ONLY.test(expr)) continue;
					if (NAMEY_RE.test(expr)) {
						findings.push({
							file: f.rel,
							line: f.text.slice(0, m.index).split("\n").length,
							snippet: `\${${expr}}`,
						});
					}
				}
			}
		}

		// Vacuity: this file has shipped a guard over zero call sites before.
		expect(inspected).toBeGreaterThan(0);
		expect(findings).toEqual([]);
	});

	// `record(...)` was the recorder's entry point. If a timeline ever comes
	// back, it comes back through a review that reads this test.
	test("no recorder-style record() calls survive", () => {
		const found = findInSources((line) => /recorder\??\.\s*record\s*\(/.test(line));
		expect(found).toEqual([]);
	});

	// `anomaly()` is the ONE rlog path that ships with diagnostics OFF (it
	// passes force=true, bypassing both `enabled` and the level threshold).
	// Every other rlog call is gated behind a setting the user opted into, so
	// paths travelling through those are consented telemetry. Anomaly lines
	// are not consented, and remote-log.ts states the contract in a comment:
	// "counts and reasons ONLY. Never a path, a title, or note content."
	// A comment is not a control. This is.
	//
	// Only INTERPOLATED expressions are inspected, never the literal prose:
	// the existing call site legitimately reads "replay produced no files:",
	// and a guard that matched author-written words would fire on that and
	// get deleted. Runtime values are the thing that can carry user data.
	// `anomaly(category, code, counts)` carries no free text: `counts` holds
	// numbers and booleans, and BOTH strings are slug-validated at runtime, so a
	// path is not expressible in any argument. That is the enforcement. This
	// guard exists so the codes stay greppable — a computed argument becomes
	// `invalid_code` / `invalid_category` at runtime, which is a dead telemetry
	// line rather than a disclosure, but a dead line is still a bug.
	//
	// Anchored on `.anomaly(` and reading BOTH string arguments. The previous
	// version anchored on a literal FIRST argument (`/\.anomaly\(\s*"[a-z]+"/`),
	// which meant a call site with a computed category — the leaking shape —
	// simply did not match and was never inspected. It reported healthy while
	// blind, and its anti-vacuity count was satisfied by the two well-formed
	// call sites.
	test("anomaly() is called with literal slug category and code", () => {
		const findings: Finding[] = [];
		let inspected = 0;

		for (const f of sources) {
			for (const m of f.text.matchAll(/\.anomaly\(([^)]*)/g)) {
				inspected += 1;
				const args = (m[1] ?? "").split(",");
				const line = f.text.slice(0, m.index).split("\n").length;
				for (const [i, label] of [
					[0, "category"],
					[1, "code"],
				] as const) {
					const arg = (args[i] ?? "").trim();
					if (!/^"[a-z0-9_]+"$/.test(arg)) {
						findings.push({
							file: f.rel,
							line,
							snippet: `${label}: ${arg || "(missing)"}`,
						});
					}
				}
			}
		}

		// Vacuity: a guard over zero call sites proves nothing, and this file
		// has shipped exactly that before.
		expect(inspected).toBeGreaterThan(0);
		expect(findings).toEqual([]);
	});
});
