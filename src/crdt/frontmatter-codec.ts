// Pure codec between a note's YAML frontmatter and the CRDT Y.Map form. Mirrors
// the backend Elixir Engram.Notes.Frontmatter. No Obsidian imports so it is
// unit-testable under bun and reusable.

import {
	type Document,
	isMap,
	isNode,
	isScalar,
	parseDocument,
	type ScalarTag,
	visit,
	stringify as yamlStringify,
} from "yaml";
import type * as Y from "yjs";
import { toLf } from "./line-endings";

// ---------------------------------------------------------------------------
// Y.Doc shared-type keys + accessors — the single source of truth (was
// duplicated across CrdtManager and the provider-model registry). The keys must
// match the backend CrdtBridge exactly so IndexedDB stores and wire frames stay
// compatible.
// ---------------------------------------------------------------------------

/** Y.Doc shared-type key for the frontmatter key-value map. */
export const FRONTMATTER_KEY = "frontmatter";
/** Y.Doc shared-type key for the out-of-band degraded-key raw-passthrough map
 *  (keys the backend could not parse as YAML → verbatim source spans). */
export const RAW_FRONTMATTER_KEY = "frontmatter_raw";
/** Y.Doc shared-type key for the ordered list of frontmatter keys. */
export const ORDER_KEY = "frontmatter_order";
/** Y.Doc shared-type key for the note body text. */
export const CONTENT_KEY = "content";

/** The frontmatter key order as every reader must see it: each key once, at
 *  its first position. `frontmatter_order` is a Y.Array, so two concurrent
 *  lifts of one key (the server's normalize_doc and a plugin seed) both
 *  survive a merge; values are a Y.Map and already one per key. Y.Array order
 *  is identical on every replica, so first-position-wins agrees everywhere.
 *  The duplicate stays in the Y.Array, harmless, until a real order change
 *  rewrites it. Same rule as the canvas `orderedElements`. */
export function uniqueKeyOrder(order: readonly string[]): string[] {
	return [...new Set(order)];
}

/** Read the frontmatter structure from a Y.Doc ({order:[],values:{}} when empty). */
export function frontmatterOf(doc: Y.Doc): { order: string[]; values: Record<string, string> } {
	const order = uniqueKeyOrder(doc.getArray<string>(ORDER_KEY).toArray());
	const values = doc.getMap<string>(FRONTMATTER_KEY).toJSON() as Record<string, string>;
	return { order, values };
}

/** Read the out-of-band degraded-key raw spans from a Y.Doc ({} when none). */
export function rawFrontmatterOf(doc: Y.Doc): Record<string, string> {
	return doc.getMap<string>(RAW_FRONTMATTER_KEY).toJSON();
}

/** One property as a reader sees it: its JSON value, or the line kept word for
 *  word (`raw`), which hides a value. */
export interface ShownProperty {
	raw: boolean;
	text: string;
}

export const sameShown = (a: ShownProperty | undefined, b: ShownProperty | undefined): boolean =>
	a?.raw === b?.raw && (a?.text === b?.text || (!a?.raw && !isValueEdit(a!.text, b!.text)));

/** The properties the note's text shows: those in the order (`emitFrontmatter`). */
export function shownProperties(doc: Y.Doc): Map<string, ShownProperty> {
	// From the maps: a plain object also has a `constructor`, which is no property.
	const values = doc.getMap<string>(FRONTMATTER_KEY);
	const raws = doc.getMap<string>(RAW_FRONTMATTER_KEY);
	const shown = new Map<string, ShownProperty>();
	for (const key of uniqueKeyOrder(doc.getArray<string>(ORDER_KEY).toArray())) {
		const raw = raws.get(key);
		const text = raw ?? values.get(key);
		if (text !== undefined) shown.set(key, { raw: raw !== undefined, text });
	}
	return shown;
}

/** Make the note's text show `property`. */
export function showProperty(doc: Y.Doc, key: string, { raw, text }: ShownProperty): void {
	const raws = doc.getMap<string>(RAW_FRONTMATTER_KEY);
	const order = doc.getArray<string>(ORDER_KEY);
	if (raw) raws.set(key, text);
	else {
		raws.delete(key);
		doc.getMap<string>(FRONTMATTER_KEY).set(key, text);
	}
	if (!order.toArray().includes(key)) order.push([key]);
}

const FENCE = "---";
// Matches a closing fence line: --- with optional trailing spaces/tabs + optional CR.
const CLOSE_MID = /\n---[ \t]*\r?\n/;
const CLOSE_EOF = /\n---[ \t]*\r?$/;

// Length of an opening fence (`---` then LF or CRLF) at the start of `s`, else 0.
function openFence(s: string): number {
	if (s.startsWith(`${FENCE}\r\n`)) return FENCE.length + 2;
	return s.startsWith(`${FENCE}\n`) ? FENCE.length + 1 : 0;
}

/** The one frontmatter fence rule in the plugin; every caller routes here. A
 *  copy of the backend's (engram_core::frontmatter::split) and the web app's
 *  splitFrontmatter: opens at byte 0 on a bare `---` line (LF or CRLF), closes
 *  on `---` plus optional spaces/tabs, or at end of text. `---foo`/`----` never
 *  close; a leading BOM is NOT skipped. tests/frontmatter-fence-table.test.ts
 *  asserts the backend's shared fixture table. */
export function splitFrontmatter(raw: string): { fmBlock: string | null; body: string } {
	const start = openFence(raw);
	if (start === 0) return { fmBlock: null, body: raw };
	const rest = raw.slice(start);
	// Empty frontmatter fast path: rest begins with the closing fence.
	const empty = openFence(rest);
	if (empty > 0) return { fmBlock: "", body: rest.slice(empty) };
	const mid = rest.match(CLOSE_MID);
	if (mid && mid.index !== undefined) {
		const block = `${rest.slice(0, mid.index)}\n`;
		const body = rest.slice(mid.index + mid[0].length);
		return { fmBlock: block, body };
	}
	const eof = rest.match(CLOSE_EOF);
	if (eof && eof.index !== undefined) {
		return { fmBlock: `${rest.slice(0, eof.index)}\n`, body: "" };
	}
	return { fmBlock: null, body: raw };
}

export function canonicalJson(value: unknown): string {
	return JSON.stringify(sortDeep(value));
}

function sortDeep(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(sortDeep);
	if (v !== null && typeof v === "object") {
		const rec = v as Record<string, unknown>;
		const out: Record<string, unknown> = {};
		for (const k of Object.keys(rec).sort()) {
			out[k] = sortDeep(rec[k]);
		}
		return out;
	}
	return v;
}

/** JSON for a value read by `numbersAsTyped`: a bigint is an integer (every
 *  digit kept), so any `number` here is a float. */
function typedJson(v: unknown): string {
	if (typeof v === "bigint") return v.toString();
	if (typeof v === "number") return floatText(v);
	if (Array.isArray(v)) return `[${v.map(typedJson).join(",")}]`;
	if (v !== null && typeof v === "object") {
		const parts = Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}:${typedJson(x)}`);
		return `{${parts.join(",")}}`;
	}
	return JSON.stringify(v ?? null);
}

/** A float as the canonical emitter writes it (engram_core's `erlang_float`;
 *  the web app asks the wasm, which can be missing here): the shortest digits, as a decimal or
 *  with an exponent, whichever is shorter. */
function floatText(n: number): string {
	if (!Number.isFinite(n)) return "null";
	const sign = n < 0 || Object.is(n, -0) ? "-" : "";
	const [mantissa = "0", power = "0"] = Math.abs(n).toExponential().split("e");
	const digits = mantissa.replace(".", "");
	const exponent = Number(power);
	const scientific = `${digits[0]}.${digits.slice(1) || "0"}e${exponent}`;
	const point = exponent + 1;
	let decimal = `${digits.slice(0, point)}.${digits.slice(point)}`;
	if (point <= 0) decimal = `0.${"0".repeat(-point)}${digits}`;
	else if (point >= digits.length) decimal = `${digits.padEnd(point, "0")}.0`;
	const wholeAndBig = Number.isInteger(n) && Math.abs(n) >= 2 ** 53;
	return sign + (wholeAndBig || scientific.length < decimal.length ? scientific : decimal);
}

const PLAIN_INTEGER = /^(?:0|-?[1-9]\d*)$/;

/** Give each number of `parsed` the value the server and the web read: a number
 *  only if it would be written back with the same characters, else text, its
 *  source (Engram#3392). `01234` is a postcode and `1.10` a version: there the
 *  characters are the value. A nested key is always its source, or `1.0` would
 *  be named `1`; a top-level one is not touched: see `spellings`. Returns whether
 *  there was a number. */
function numbersAsTyped(parsed: Document.Parsed, topKeys: ReadonlySet<unknown>): boolean {
	let found = false;
	visit(parsed, {
		Scalar(at, node) {
			const { value, source } = node;
			if (typeof value !== "number" || source === undefined || topKeys.has(node)) return;
			found = true;
			if (at === "key") node.value = source;
			else if (PLAIN_INTEGER.test(source)) node.value = BigInt(source);
			else if (floatText(value) !== source) node.value = source;
		},
	});
	return found;
}

/** Whether a map inside a property has two keys with one name (`01` and `"01"`):
 *  one of their values would be lost. The server keeps such a property as text. */
function namesTwice(parsed: Document.Parsed): boolean {
	let twice = false;
	visit(parsed, {
		Map(_at, node) {
			if (node === parsed.contents) return;
			const names = node.items.map(({ key }) =>
				isScalar<string | number | bigint | boolean | null>(key)
					? String(key.value ?? "")
					: key,
			);
			twice ||= new Set(names).size !== names.length;
		},
	});
	return twice;
}

/** A frontmatter block is one of three things, and they need OPPOSITE handling.
 *
 *  `parseFrontmatter` collapses all three into `null`, which is what made #483
 *  defect 2 possible and then, in its first fix, reintroduced the same class in
 *  reverse: treating every null as "leave the keys alone" meant EMPTYING a
 *  properties block (`---\n\n---`, the ordinary way to clear one in Source
 *  mode) silently resurrected every key from the doc.
 *
 *    empty     the block holds no mapping -- blank, whitespace, comments only.
 *              The user removed their properties. Clearing is correct.
 *    ok        a mapping, possibly with zero keys. Apply it.
 *    degraded  YAML we cannot model: a syntax error mid-typing, or a valid
 *              document that is not a mapping (a list, a bare scalar). Keep
 *              what the doc already has; the user is mid-edit and the block
 *              will parse again in a moment. */
export type FrontmatterParse =
	| {
			kind: "ok";
			order: string[];
			values: Record<string, string>;
			/** A plain number or boolean key's source text (`1.50`), by the name
			 *  the parser gave it (`1.5`), where they differ. The server and the
			 *  web keep the source text; see `inDocNames` (note-seed.ts). */
			spellings: Record<string, string>;
			/** Each value with its numbers as plugins up to 1.49.0 read them
			 *  (`1.10` as 1.1), where that differs from `values`. */
			byValue: Record<string, string>;
	  }
	| { kind: "empty" }
	| { kind: "degraded" };

export function parseFrontmatterBlock(fmBlock: string): FrontmatterParse {
	if (fmBlock.trim() === "") return { kind: "empty" };
	let doc: unknown;
	let typed: unknown;
	let keys: string[];
	const spellings: Record<string, string> = {};
	try {
		const parsed = parseDocument(fmBlock);
		if (parsed.errors.length > 0) return { kind: "degraded" };
		doc = parsed.toJS();
		keys = [];
		const topKeys = new Set<unknown>();
		for (const { key } of isMap(parsed.contents) ? parsed.contents.items : []) {
			topKeys.add(key);
			const known = isScalar<string | number | boolean | null>(key) ? key : null;
			const name = String(known?.value ?? "");
			keys.push(name);
			if (known && typeof known.value !== "string" && known.value !== null) {
				if (known.source && known.source !== name) spellings[name] = known.source;
			}
		}
		typed = numbersAsTyped(parsed, topKeys) ? parsed.toJS() : doc;
		if (namesTwice(parsed)) return { kind: "degraded" };
	} catch {
		return { kind: "degraded" };
	}
	// yaml returns null/undefined for a block that is only comments or blank
	// lines. That is an EMPTY mapping, not a broken one.
	if (doc === null || doc === undefined) return { kind: "empty" };
	if (typeof doc !== "object" || Array.isArray(doc)) return { kind: "degraded" };
	const map = doc as Record<string, unknown>;
	const order = sourceKeyOrder(keys, map);
	const values: Record<string, string> = {};
	const byValue: Record<string, string> = {};
	for (const k of Object.keys(map)) {
		values[k] = typedJson(sortDeep((typed as Record<string, unknown>)[k]));
		const old = canonicalJson(map[k]);
		if (old !== values[k]) byValue[k] = old;
	}
	// Two source keys that meet in one name are not renamed: `1.50` beside a
	// quoted `"1.50"` (the spelling is taken), or beside `"1.5"` (the value kept
	// for `1.5` is the quoted key's, not `1.50`'s).
	for (const [k, written] of Object.entries(spellings)) {
		if (order.includes(written) || keys.indexOf(k) !== keys.lastIndexOf(k)) delete spellings[k];
	}
	return { kind: "ok", order, values, spellings, byValue };
}

/** Back-compat shape for callers that only need "did it give me a mapping".
 *  Prefer `parseFrontmatterBlock`: this cannot tell empty from broken. */
export function parseFrontmatter(
	fmBlock: string,
): { order: string[]; values: Record<string, string> } | null {
	const result = parseFrontmatterBlock(fmBlock);
	if (result.kind === "ok") return { order: result.order, values: result.values };
	if (result.kind === "empty") return { order: [], values: {} };
	return null;
}

// Source order from the parsed nodes, not the text: `"yes": 1` and `k : 1` must
// keep their place. Every key of the map is in the result, because a key missing
// from the order is never projected, which deletes the property everywhere.
function sourceKeyOrder(keys: string[], map: Record<string, unknown>): string[] {
	const present = Object.keys(map);
	const known = new Set(present);
	return uniqueKeyOrder([...keys.filter((k) => known.has(k)), ...present]);
}

function ensureTrailingNewline(s: string): string {
	if (s === "") return "";
	return s.endsWith("\n") ? s : `${s}\n`;
}

/** Renders a frontmatter block (no fences) from the doc's key order, each good
 *  key's JSON value and each degraded key's verbatim span. Null when the input
 *  is too large for it (8 MiB): the `yaml` render takes that one. */
export type BlockEmitter = (
	order: readonly string[],
	values: Record<string, string>,
	raws: Record<string, string>,
) => string | null;

// The canonical block: engram_core::frontmatter_emit, the backend's own
// serializer, run as wasm (wasm-core.ts registers it once the module loads
// and passes its self-check). Injected rather than imported so this codec
// stays pure. Its contract is tests/fixtures/frontmatter_canonical.json,
// generated from the Rust module (tests/frontmatter-canonical.test.ts).
let canonicalEmit: BlockEmitter | null = null;

/** wasm-core.ts's seam: the canonical emitter, or null to forget it. */
export function useCanonicalEmitter(emit: BlockEmitter | null): void {
	canonicalEmit = emit;
}

// FALLBACK ONLY, for a host where the wasm core cannot load (no WebAssembly
// or DecompressionStream, a CSP): the `yaml` package's render, which matches
// the canonical block in keys and values but not always in quoting, so the
// server's text and this one can differ in bytes there. keepDiskFrontmatter
// keeps such a difference off disk when the meaning matches.
function emitKey(key: string, valueJson: string): string {
	return ensureTrailingNewline(
		yamlStringify({ [key]: jsonValue(valueJson) }, { customTags: (tags) => [FLOAT, ...tags] }),
	);
}

/** A float in the canonical spelling: `yaml`'s own would write 1.0 as `1`. */
const FLOAT: ScalarTag = {
	tag: "tag:yaml.org,2002:float",
	identify: (v) => typeof v === "number",
	default: true,
	// `yaml` passes over a tag without one; it is only for reading, unused here.
	test: /(?!)/,
	resolve: Number,
	stringify: ({ value }) => floatText(value as number),
};

/** JSON's value with integers as bigints: JSON is YAML, and `JSON.parse` would
 *  round a long one. */
function jsonValue(json: string): unknown {
	const value: unknown = JSON.parse(json);
	return typeof value === "string" ? value : parseDocument(json, { intAsBigInt: true }).toJS();
}

// `raws` holds DEGRADED keys the backend could not parse as YAML, mapped to
// their verbatim source spans (stored out-of-band from `values` in the note's
// `frontmatter_raw` Y.Map). A degraded key is in `order` but NOT in `values`,
// so it must be re-rendered verbatim here or it is silently dropped. Mirrors
// the backend Engram.Notes.Frontmatter.emit/3.
export function emitFrontmatter(
	order: string[],
	values: Record<string, string>,
	raws: Record<string, string> = {},
): string {
	const canonical = canonicalEmit?.(order, values, raws);
	if (canonical != null) return canonical;
	const has = (m: Record<string, string>, k: string) =>
		// biome-ignore lint/suspicious/noPrototypeBuiltins: Object.hasOwn needs lib ES2022, we target ES2021
		Object.prototype.hasOwnProperty.call(m, k);
	const present = uniqueKeyOrder(order).filter((k) => has(raws, k) || has(values, k));
	if (present.length === 0) return "";
	let out = "";
	for (const key of present) {
		// A degraded key re-renders from its verbatim span (never via the YAML
		// emitter, which would canonicalize/lose it). Raws take precedence so a
		// stale good-value shadow can never override the source-of-truth span.
		out += has(raws, key) ? ensureTrailingNewline(raws[key]!) : emitKey(key, values[key]!);
	}
	return ensureTrailingNewline(out);
}

export function projectNote(
	order: string[],
	values: Record<string, string>,
	body: string,
	raws: Record<string, string> = {},
): string {
	const block = emitFrontmatter(order, values, raws);
	return withFrontmatter(block === "" ? null : block, body);
}

/** A note doc as its file's text. LF even while the doc still holds CRs the room
 *  has not healed yet (line-endings.ts): every merge guard and disk flush reads
 *  this. */
export function projectNoteDoc(doc: Y.Doc): string {
	const { order, values } = frontmatterOf(doc);
	return projectNote(
		order,
		values,
		toLf(doc.getText(CONTENT_KEY).toJSON()),
		rawFrontmatterOf(doc),
	);
}

/** `body` under a properties block as `splitFrontmatter` gives it. */
export function withFrontmatter(fmBlock: string | null, body: string): string {
	return fmBlock === null ? body : `${FENCE}\n${fmBlock}${FENCE}\n${body}`;
}

/** Do two frontmatter blocks (`splitFrontmatter`'s `fmBlock`) MEAN the same?
 *  Parsed with `parseFrontmatterBlock`, so YAML formatting (flow vs block
 *  lists, spacing, quoting, comments) does not count: same keys in the same
 *  order with the same canonical values. No block and an empty one match.
 *  A block that does not parse only matches itself byte for byte.
 *
 *  A file's `1.10` also matches a doc's number 1.1: that is what an older plugin
 *  or server stored for it. If it did not, every such note would read as edited
 *  after the upgrade, and the doc's 1.1 would be written over the file. An edit
 *  of that property stores the text (`keepUnedited`, note-seed.ts). `1.10` and
 *  `1.100` are both typed, so they differ. Not for `a`'s keys in
 *  `edited`, whose number is known to be an edit. */
export function sameFrontmatterMeaning(
	a: string | null,
	b: string | null,
	edited?: ReadonlySet<string>,
): boolean {
	if (a === b) return true;
	const pa = a === null ? ({ kind: "empty" } as const) : parseFrontmatterBlock(a);
	const pb = b === null ? ({ kind: "empty" } as const) : parseFrontmatterBlock(b);
	if (pa.kind === "empty" || pb.kind === "empty") return pa.kind === pb.kind;
	if (pa.kind !== "ok" || pb.kind !== "ok") return false;
	// A number key has two names (`spellings`), and a doc may hold either: the
	// file's `1.50` is the doc's `1.5` (an old plugin wrote it) or `1.50`.
	return (
		pa.order.length === pb.order.length &&
		pa.order.every((a, i) => {
			const b = pb.order[i]!;
			const as = pa.spellings[a] ?? a;
			const bs = pb.spellings[b] ?? b;
			const sameKey = a === b || as === bs || a === bs || as === b;
			return (
				sameKey &&
				(edited?.has(as) || edited?.has(a)
					? pa.values[a] === pb.values[b]
					: sameValue(pa, a, pb, b))
			);
		})
	);
}

export type ParsedBlock = Extract<FrontmatterParse, { kind: "ok" }>;

/** Is `pa`'s value of `a` `pb`'s of `b`, or the number an older plugin or server
 *  stored for it? See `sameFrontmatterMeaning`. */
export function sameValue(pa: ParsedBlock, a: string, pb: ParsedBlock, b: string): boolean {
	const [va, vb] = [pa.values[a]!, pb.values[b]!];
	if (va === vb) return true;
	const [na, nb] = [pa.byValue[a] ?? va, pb.byValue[b] ?? vb];
	// One side must hold numbers only, or two typed texts would be compared.
	return na === nb && (onlyNumbers(va, na) || onlyNumbers(vb, nb));
}

/** Whether changing `from` to `to` (both JSON) is an edit, not one number spelled
 *  another way (`1` and `1.0`). `"1.10"` to `1.1` is one. A doc can hold a value
 *  that is not JSON; that one is compared as it is. */
export function isValueEdit(from: string, to: string): boolean {
	if (from === to) return false;
	try {
		return canonicalJson(JSON.parse(from)) !== canonicalJson(JSON.parse(to));
	} catch {
		return true;
	}
}

/** Whether `value` is `byValue` with no number kept as text: they then hold the
 *  same data, spelled `1.0` and `1`. */
function onlyNumbers(value: string, byValue: string): boolean {
	return value === byValue || canonicalJson(JSON.parse(value)) === byValue;
}

/** What must go between a properties block and body text put after it. A closing
 *  fence that ends the text has no line break of its own, and `---body` is no
 *  longer a fence: the note would lose its properties. */
export function fenceGap(block: string, body: string): string {
	return block !== "" && body !== "" && !block.endsWith("\n") ? "\n" : "";
}

/** `next` carrying `disk`'s own frontmatter bytes when the two blocks mean the
 *  same (see `sameFrontmatterMeaning`); otherwise `next` unchanged. A write
 *  built from the doc's projection then never rewrites YAML the user wrote
 *  (comments, flow lists, spacing) that the doc only re-serialised.
 *
 *  When they differ, `next` still keeps disk's lines of each property that did
 *  not change (#921). For a number in a note that an older plugin synced, the
 *  file has the only copy of what was typed (`01234` for the doc's 1234).
 *  `edited`: the keys whose number another device typed, never kept from disk. */
export function keepDiskFrontmatter(
	rawNext: string,
	rawDisk: string,
	edited?: ReadonlySet<string>,
): string {
	// Compare and keep in LF, the doc's form, so a CRLF file never comes back
	// as a CRLF block over an LF body (line-endings.ts).
	const next = toLf(rawNext);
	const disk = toLf(rawDisk);
	if (next === disk) return next;
	const n = splitFrontmatter(next);
	const d = splitFrontmatter(disk);
	if (!sameFrontmatterMeaning(n.fmBlock, d.fmBlock, edited))
		return withFrontmatter(keepUntouchedLines(n.fmBlock, d.fmBlock, edited), n.body);
	const block = disk.slice(0, disk.length - d.body.length);
	return block + fenceGap(block, n.body) + n.body;
}

/** `next` with `disk`'s own lines for each property whose value is the same
 *  (see `keepDiskFrontmatter`). `next` itself when there is none, or when those
 *  lines do not stand on their own (a flow block, an anchor). */
function keepUntouchedLines(
	next: string | null,
	disk: string | null,
	edited?: ReadonlySet<string>,
): string | null {
	if (next === null || disk === null) return next;
	const [pn, pd] = [parseFrontmatterBlock(next), parseFrontmatterBlock(disk)];
	if (pn.kind !== "ok" || pd.kind !== "ok") return next;
	const lines = propertyLines(disk);
	const kept: Record<string, string> = {};
	for (const key of pn.order) {
		const typed = pd.order.find((k) => k === key || pd.spellings[k] === key);
		const own = typed === undefined ? undefined : lines[typed];
		if (typed === undefined || own === undefined) continue;
		const same = pn.values[key] === pd.values[typed];
		if (same || (!edited?.has(key) && sameValue(pn, key, pd, typed))) kept[key] = own;
	}
	if (Object.keys(kept).length === 0) return next;
	const block = emitFrontmatter(pn.order, pn.values, kept);
	return sameFrontmatterMeaning(next, block, edited) ? block : next;
}

/** The source lines of each property of a readable block, by the parser's name. */
function propertyLines(fmBlock: string): Record<string, string> {
	const { contents } = parseDocument(fmBlock);
	const lines: Record<string, string> = {};
	for (const { key, value } of isMap(contents) ? contents.items : []) {
		if (
			!isScalar<string | number | boolean | null>(key) ||
			!isNode(value) ||
			!key.range ||
			!value.range
		)
			continue;
		lines[String(key.value ?? "")] = fmBlock.slice(key.range[0], value.range[2]).trimEnd();
	}
	return lines;
}

/** What a flush of `projection` leaves on disk, and the projection itself.
 *  The ONE owner of that answer (`writeCrdtNote`, the registry write-back and
 *  the create-ack baselines all ask it): a CRDT write keeps disk's own
 *  frontmatter bytes when they mean the same, so `onDisk` is the projection
 *  with disk's block, or the bare projection when disk is unknown (`null`)
 *  or means something else. Callers pick by use: `projection` is what the
 *  doc holds (a merge's "expected" text), `onDisk` is what disk holds (a
 *  baseline, a merge base). Mixing them is how a baseline names bytes no
 *  file holds, or a merge refuses its own doc. */
export function flushTarget(
	projection: string,
	disk: string | null,
	edited?: ReadonlySet<string>,
): { projection: string; onDisk: string } {
	return {
		projection,
		onDisk: disk === null ? projection : keepDiskFrontmatter(projection, disk, edited),
	};
}

/** Do two note texts mean the same: identical bodies and frontmatter that
 *  differs only in YAML formatting? */
export function sameNoteMeaning(a: string, b: string): boolean {
	return keepDiskFrontmatter(a, b) === toLf(b);
}

/** Does `disk` hold a properties block that the doc behind `text` could not read
 *  (YAML still being typed)? Seeding skips such a line, so the file is the only
 *  place that has it. `raws`: the lines the doc keeps word for word because the
 *  server could not read them (`title: Foo: Bar`). Those it does have. */
export function holdsRefusedProperties(
	text: string,
	disk: string,
	raws: readonly string[] = [],
): boolean {
	const { fmBlock } = splitFrontmatter(toLf(disk));
	const known = splitFrontmatter(toLf(text)).fmBlock;
	if (fmBlock === null || fmBlock === known) return false;
	if (parseFrontmatterBlock(fmBlock).kind !== "degraded") return false;
	// By meaning, not "does the rest parse": an edit to a good property beside such
	// a line can be in the file only (`readableEdit` could not tell what changed).
	return !sameBesideRaws(fmBlock, known, raws);
}

/** `sameFrontmatterMeaning`, for blocks that may both have `raws` in them. */
export function sameBesideRaws(
	a: string | null,
	b: string | null,
	raws: readonly string[],
): boolean {
	if (a === b) return true;
	let [mine, theirs] = [`\n${a ?? ""}`, `\n${b ?? ""}`];
	for (const raw of raws) {
		const line = `\n${toLf(raw).trimEnd()}\n`;
		if (line === "\n\n" || !mine.includes(line) || !theirs.includes(line)) continue;
		mine = mine.replace(line, () => "\n");
		theirs = theirs.replace(line, () => "\n");
	}
	return sameFrontmatterMeaning(mine, theirs);
}

/** Is such a block all that sets `disk` apart from the doc's `text`? */
export function differsInRefusedProperties(
	text: string,
	disk: string,
	raws: readonly string[] = [],
): boolean {
	const bodyOf = (t: string) => splitFrontmatter(toLf(t)).body.trimEnd();
	return holdsRefusedProperties(text, disk, raws) && bodyOf(text) === bodyOf(disk);
}

/** `sameNoteMeaning`, also ignoring line endings on both sides and blank
 *  space at the end: nothing a reader would call a different text. */
export function sameNoteText(a: string, b: string): boolean {
	return sameNoteMeaning(`${toLf(a).trimEnd()}\n`, `${toLf(b).trimEnd()}\n`);
}
