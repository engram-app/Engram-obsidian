// What can be read of a properties block with a line in it that is no YAML
// (`due`, `title: Foo: Bar`). The parser gives such a block up as a whole; here
// each property is read on its own, so an edit to a good one still syncs (#888).
// Pure, on top of `parseFrontmatterBlock`: no second YAML reader.
import { parseDocument } from "yaml";
import { type ParsedBlock, parseFrontmatterBlock } from "./frontmatter-codec";

/** One property, from its key to the next key. `names`: the parser's name and,
 *  for a number key, the text as written. Empty when no key can be read. */
interface Line {
	names: string[];
	text: string;
	read: ParsedBlock | null;
}

interface Lines {
	/** Comments above the first property. */
	head: string;
	lines: Line[];
	/** All readable ones, as one block. */
	good: ParsedBlock;
	/** Names whose value cannot be read, or that are there twice. */
	bad: ReadonlySet<string>;
	/** Is there a line that names no property? It can be any of the others, with
	 *  its colon just taken out. */
	unnamed: boolean;
}

/** A line at the left edge that belongs to the property above it. */
const CONTINUES = /^(?:\s|#|$|-(?:\s|$)|[\]}])/;
/** YAML in which a line's place does not say which property it is part of. */
const NOT_BY_LINE = /^(?:---|\.\.\.|\?(?:\s|$)|%|[[{])/;
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^"'].*?)\s*:(?:\s|$)/;
/** Errors of a value that has no end: the lines after it may be its text. */
const UNFINISHED: ReadonlySet<string> = new Set(["MISSING_CHAR", "BAD_INDENT"]);

function namesOf(block: ParsedBlock): string[] {
	return block.order.flatMap((k) => (block.spellings[k] ? [k, block.spellings[k]] : [k]));
}

/** One property's own lines. Null when it is not exactly one readable property. */
function readOne(text: string): ParsedBlock | null {
	const read = parseFrontmatterBlock(text);
	return read.kind === "ok" && read.order.length === 1 ? read : null;
}

/** The properties of `fmBlock`, or null when it cannot be cut up for certain. */
function readLines(fmBlock: string): Lines | null {
	let head = "";
	const texts: string[] = [];
	for (const line of fmBlock.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
		if (NOT_BY_LINE.test(line)) return null;
		if (!CONTINUES.test(line)) texts.push(line);
		else if (texts.length > 0) texts[texts.length - 1] += line;
		else if (line.trim() === "" || line.startsWith("#")) head += line;
		else return null;
	}
	const lines: Line[] = [];
	for (const [i, text] of texts.entries()) {
		const read = readOne(text);
		if (read) {
			lines.push({ names: namesOf(read), text, read });
			continue;
		}
		const { errors } = parseDocument(text);
		if (i < texts.length - 1 && errors.some((e) => UNFINISHED.has(e.code))) return null;
		const key = KEY.exec(text)?.[1];
		const named = key === undefined ? null : readOne(`${key}:\n`);
		lines.push({ names: named ? namesOf(named) : [], text, read: null });
	}
	const count = new Map<string, number>();
	for (const name of lines.flatMap((l) => l.names)) count.set(name, (count.get(name) ?? 0) + 1);
	const good: ParsedBlock = { kind: "ok", order: [], values: {}, spellings: {}, byValue: {} };
	const bad = new Set<string>();
	for (const { names, read } of lines) {
		if (!read || names.some((n) => count.get(n) !== 1)) {
			for (const n of names) bad.add(n);
			continue;
		}
		good.order.push(...read.order);
		Object.assign(good.values, read.values);
		Object.assign(good.spellings, read.spellings);
		Object.assign(good.byValue, read.byValue);
	}
	return { head, lines, good, bad, unnamed: lines.some((l) => l.names.length === 0) };
}

/** What was changed from one block to the next, as far as it can be read. */
export interface ReadableEdit {
	/** The new or changed properties, by name. */
	set: ReadonlyMap<string, string>;
	/** Names that were taken out. */
	gone: ReadonlySet<string>;
	/** `order` after the edit. A property that is only moved stays where it was:
	 *  that syncs once the whole block can be read. */
	place(order: readonly string[]): string[];
}

/** The edit that made `now` from `from`, or null when it cannot be told. Only
 *  what the user changed: `now` can hold old values beside the bad line, and
 *  another device may have changed those. A bad line's own property is neither
 *  changed nor gone, nor is one in `stale`: `now` has it as it was before a write
 *  the user has not seen. `named` gives a block's keys the names the reader uses. */
export function readableEdit(
	from: string,
	now: string,
	named: (block: ParsedBlock) => ParsedBlock = (block) => block,
	stale: ReadonlySet<string> = new Set(),
): ReadableEdit | null {
	const [a, b] = [readLines(from), readLines(now)];
	if (!a || !b) return null;
	const [was, is] = [named(a.good), named(b.good)].map((x) => new Map(Object.entries(x.values)));
	const set = new Map([...is!].filter(([k, v]) => was!.get(k) !== v && !stale.has(k)));
	const left = b.unnamed ? [] : [...was!.keys(), ...a.bad];
	const gone = new Set(left.filter((k) => !is!.has(k) && !b.bad.has(k) && !stale.has(k)));
	return {
		set,
		gone,
		place(order) {
			const next = order.filter((k) => !gone.has(k));
			const names = b.lines.map((l) => l.names);
			for (const [i, own] of names.entries()) {
				const key = own.find((k) => set.has(k));
				if (key !== undefined && !next.includes(key))
					next.splice(placeAfter(next, names, i), 0, key);
			}
			return next;
		},
	};
}

/** Where property `i` of `file` goes in `order`: after the nearest one above it
 *  in the file that is there. */
export function placeAfter(
	order: readonly string[],
	file: ReadonlyArray<readonly string[]>,
	i: number,
): number {
	for (let above = i - 1; above >= 0; above--) {
		const at = order.findIndex((k) => file[above]!.includes(k));
		if (at !== -1) return at + 1;
	}
	return 0;
}

/** The properties of a block by the parser's name, one read at a time where a
 *  line in it is no YAML. */
export interface PropertyValues {
	values: ReadonlyMap<string, string>;
	spellings: Readonly<Record<string, string>>;
	/** Names that are there, but whose value cannot be read. */
	unread: ReadonlySet<string>;
	/** Is there a line that names no property? It can be any that is missing. */
	unnamed: boolean;
}

/** Null when the block cannot be cut up for certain. */
export function readValues(fmBlock: string): PropertyValues | null {
	const whole = parseFrontmatterBlock(fmBlock);
	if (whole.kind === "empty")
		return { values: new Map(), spellings: {}, unread: new Set(), unnamed: false };
	const lines = whole.kind === "ok" ? null : readLines(fmBlock);
	const good = whole.kind === "ok" ? whole : lines?.good;
	if (!good) return null;
	return {
		values: new Map(Object.entries(good.values)),
		spellings: good.spellings,
		unread: lines?.bad ?? new Set(),
		unnamed: lines?.unnamed ?? false,
	};
}

/** The block a reader has who had `from` and took in what can be read of `now`. */
export function readableBlock(from: string | null, now: string): string | null {
	const edit = readableEdit(from ?? "", now);
	const [a, b] = [readLines(from ?? ""), readLines(now)];
	if (!edit || !a || !b || (edit.set.size === 0 && edit.gone.size === 0)) return from;
	const textIn = (lines: Line[], key: string) => lines.find((l) => l.names.includes(key))?.text;
	const order = edit.place(a.lines.flatMap((l) => l.names.slice(0, 1)));
	const texts = order.map((k) => textIn(edit.set.has(k) ? b.lines : a.lines, k) ?? "");
	return order.length === 0 ? null : a.head + texts.join("");
}
