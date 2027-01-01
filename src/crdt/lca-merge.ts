/**
 * Apply a disk edit to a Y.Doc's text WITHOUT reverting remote work.
 *
 * The problem this replaces (#357). `seedContentInto` ends in
 * `diffIntoYText(text, diskBody)` — a TWO-way diff that forces the Y.Text to
 * equal the disk snapshot. Any remote op that landed between reading the file
 * and running the diff is absent from that snapshot, so the diff deletes it.
 * That is the stale-snapshot revert class (e2e test_83), and it is why
 * `applyLocalEdit` carries a 3-attempt retry loop that ticks `remoteSeq` and
 * awaits `pendingFlush` just to detect the race — a workaround for a missing
 * merge base.
 *
 * With a base (the last-synced content, which `BaseStore` already persists —
 * its own docstring calls it "the common ancestor for 3-way merge") the right
 * operation is not "make the doc equal disk" but "apply the disk's delta
 * RELATIVE TO THE BASE onto the doc". Remote ops survive because they exist in
 * the doc and are untouched by that delta.
 *
 * ponytail: `diff-match-patch` is already a dependency and `patch_make` /
 * `patch_apply` is precisely this operation. No node-diff3, no
 * hand-rolled merge.
 */

import { diff_match_patch } from "diff-match-patch";
import { hasHalfChar, textDiff } from "./text-diff";

export interface LcaMergeResult {
	/** Merged text. Usable even when `clean` is false. */
	text: string;
	/** False when at least one hunk could not be applied — overlapping edits to
	 *  the same region. The caller must not treat a dirty merge as authoritative;
	 *  it should fall back to its conflict path rather than silently shipping
	 *  mangled content. */
	clean: boolean;
}

/**
 * Merge the disk-side delta onto the document's current text.
 *
 * @param base    last-synced content (the common ancestor)
 * @param disk    what the file says now
 * @param current what the Y.Doc says now (may already contain remote work)
 */
export function mergeDiskOntoDoc(base: string, disk: string, current: string): LcaMergeResult {
	// Nothing changed on disk relative to the base: there is no delta to apply,
	// and forcing the doc back toward a stale snapshot is exactly the bug.
	if (base === disk) return { text: current, clean: true };
	// The doc has not moved since the base, so the disk content IS the answer.
	// Short-circuited rather than routed through patching, which can fuzz.
	if (base === current) return { text: disk, clean: true };

	const dmp = new diff_match_patch();
	const patches = dmp.patch_make(base, disk);
	const [merged, applied] = dmp.patch_apply(patches, current);
	// Both sides changed one emoji: patched by halves, it is a third one or none.
	return { text: merged, clean: applied.every(Boolean) && !hasHalfChar(merged) };
}

/** One side's change to the base: replace `base[start, end)` with `text`. */
interface Edit {
	start: number;
	end: number;
	text: string;
}

/** Seconds one merge diff may take before dmp settles for a coarser one. */
const MERGE_DIFF_TIMEOUT_S = 0.15;

/** `other`'s edits against `base`. Line level is diff3 granularity: a
 *  character diff's alignment shifts with cleanup, so the same edit on both
 *  sides stops looking identical (duplicated on merge) and same-point inserts
 *  can split a "\r\n". Character level only re-merges one conflicting
 *  region (`merge3`), where both sides' text is short and local. */
function editsFrom(base: string, other: string, granularity: "line" | "char"): Edit[] {
	const dmp = new diff_match_patch();
	// Bound the main-thread cost of a huge rewrite (dmp's default is 1 s). A
	// timed-out diff is still a valid diff, only coarser, which can only turn
	// a clean merge into a conflict, never the reverse.
	dmp.Diff_Timeout = MERGE_DIFF_TIMEOUT_S;
	let diffs: [number, string][];
	if (granularity === "line") {
		const lines = dmp.diff_linesToChars_(base, other);
		diffs = dmp.diff_main(lines.chars1, lines.chars2, false);
		dmp.diff_charsToLines_(diffs, lines.lineArray);
	} else {
		diffs = textDiff(base, other, MERGE_DIFF_TIMEOUT_S * 1000);
	}
	const out: Edit[] = [];
	let pos = 0;
	let cur: Edit | null = null;
	for (const [op, s] of diffs) {
		if (op === 0) {
			if (cur) out.push(cur);
			cur = null;
			pos += s.length;
			continue;
		}
		cur ??= { start: pos, end: pos, text: "" };
		if (op === -1) {
			pos += s.length;
			cur.end = pos;
		} else {
			cur.text += s;
		}
	}
	if (cur) out.push(cur);
	return out;
}

/** Line-level edits that cannot both apply as lines. Like git's merge, any
 *  edits that overlap or TOUCH conflict: with repeated lines (blank lines,
 *  list items) the line diff can pin an edit to the wrong copy, and touching
 *  edits are where that loses one side's line. The one exception is two pure
 *  insertions at the same point (both appended a line, the concurrent-edit
 *  case): both are kept, remote first, as a CRDT would, unless one contains
 *  the other (the same edit extended on one side; keeping both duplicates it)
 *  or either leaves a line open (no trailing newline; keeping both joins two
 *  lines). A conflict here is only a candidate: `merge3` re-merges it at
 *  character level. */
function conflicts(a: Edit, b: Edit): boolean {
	if (a.start > b.end || b.start > a.end) return false;
	const sameInsertPoint = a.start === a.end && b.start === b.end && a.start === b.start;
	if (!sameInsertPoint) return true;
	if (a.text.includes(b.text) || b.text.includes(a.text)) return true;
	return !a.text.endsWith("\n") || !b.text.endsWith("\n");
}

/** Character-level edits that truly overlap: replaced ranges that share a
 *  character, two insertions at one point (their order is unknowable), or an
 *  insertion inside or AT EITHER END of the other side's replaced range
 *  (which side of a deleted "\n" it lands on decides whether two lines join,
 *  so that is ambiguous too). Two replacements that only touch are fine. */
function overlaps(a: Edit, b: Edit): boolean {
	const aIns = a.start === a.end;
	const bIns = b.start === b.end;
	if (aIns && bIns) return a.start === b.start;
	if (aIns) return b.start <= a.start && a.start <= b.end;
	if (bIns) return a.start <= b.start && b.start <= a.end;
	return a.start < b.end && b.start < a.end;
}

const same = (a: Edit, b: Edit) => a.start === b.start && a.end === b.end && a.text === b.text;

/** Apply non-overlapping edits from both sides to `base`. Remote before
 *  local at the same start; at one start an insertion (empty range) goes
 *  before a replacement so the replacement still finds its base text. */
function apply(base: string, edits: { e: Edit; side: number }[]): string {
	const all = [...edits].sort(
		(x, y) =>
			x.e.start - y.e.start ||
			Number(x.e.end > x.e.start) - Number(y.e.end > y.e.start) ||
			x.side - y.side,
	);
	let out = "";
	let pos = 0;
	for (const { e } of all) {
		out += base.slice(pos, e.start) + e.text;
		pos = Math.max(pos, e.end);
	}
	return out + base.slice(pos);
}

/** Largest region (chars, either side) re-merged at character level. A
 *  character diff of a whole-file rewrite (a CRLF normalisation, a formatter)
 *  took 2.2 s on a 1 MB note; past this a clashing region stays a conflict. */
export const CHAR_MERGE_MAX = 64 * 1024;

/** Merge one conflicting region at character level; null on a true overlap
 *  or a region past CHAR_MERGE_MAX. */
function mergeRegion(base: string, local: string, remote: string): string | null {
	if (Math.max(base.length, local.length, remote.length) > CHAR_MERGE_MAX) return null;
	const mine = editsFrom(base, local, "char");
	const theirs = editsFrom(base, remote, "char").filter((r) => !mine.some((m) => same(m, r)));
	if (mine.some((m) => theirs.some((r) => overlaps(m, r)))) return null;
	return apply(base, [
		...theirs.map((e) => ({ e, side: 0 })),
		...mine.map((e) => ({ e, side: 1 })),
	]);
}

/**
 * Three-way merge of two texts that both descend from `base`, at line
 * granularity like diff3: every edit from both sides applies; distinct
 * insertions at the same point are both kept (`remote` first); an edit made
 * identically on both sides applies once. Line edits that overlap or touch
 * (see `conflicts`) are grouped into regions, and each region is re-merged at
 * character level, so edits on adjacent lines, or to different words of one
 * line, still merge. Not clean only when character edits truly overlap
 * (`overlaps`); `text` is then `remote` unchanged, so a caller that ignores
 * `clean` loses nothing remote.
 *
 * Unlike `mergeDiskOntoDoc` this never fuzzy-matches: diff-match-patch's
 * patch_apply reports a same-word conflict as clean and drops one side.
 */
export function merge3(base: string, local: string, remote: string): LcaMergeResult {
	const mine = editsFrom(base, local, "line");
	const theirs = editsFrom(base, remote, "line").filter((r) => !mine.some((m) => same(m, r)));
	type Side = { e: Edit; side: number };
	// Group clashing edits into regions. Each side's edits are disjoint and
	// sorted, so a chain of clashes is a run of consecutive edits by start.
	const sorted: Side[] = [
		...theirs.map((e) => ({ e, side: 0 })),
		...mine.map((e) => ({ e, side: 1 })),
	].sort((x, y) => x.e.start - y.e.start || x.e.end - y.e.end);
	const regions: Side[][] = [];
	for (const x of sorted) {
		const last: Side[] | undefined = regions[regions.length - 1];
		if (last?.some((m) => m.side !== x.side && conflicts(m.e, x.e))) last.push(x);
		else regions.push([x]);
	}
	const out: Side[] = [];
	for (const members of regions) {
		if (members.every((m) => m.side === members[0]?.side)) {
			out.push(...members);
			continue;
		}
		const start = Math.min(...members.map((m) => m.e.start));
		const end = Math.max(...members.map((m) => m.e.end));
		const region = base.slice(start, end);
		const shift = (side: number) =>
			members
				.filter((m) => m.side === side)
				.map((m) => ({
					e: { ...m.e, start: m.e.start - start, end: m.e.end - start },
					side,
				}));
		const text = mergeRegion(region, apply(region, shift(1)), apply(region, shift(0)));
		if (text === null) return { text: remote, clean: false };
		out.push({ e: { start, end, text }, side: 0 });
	}
	return { text: apply(base, out), clean: true };
}

const linesOf = (text: string) => text.split("\n").filter((l) => l.trim() !== "");

type Count = Map<string, number>;

function countOf(lines: string[]): Count {
	const n: Count = new Map();
	for (const l of lines) n.set(l, (n.get(l) ?? 0) + 1);
	return n;
}

const moreIn = (now: Count, a: Count, b: Count) =>
	[...now].some(([l, n]) => n > Math.max(1, a.get(l) ?? 0, b.get(l) ?? 0));

/** Did `line` become another line, not an edited one: most of its text gone? */
function rewritten(line: string, now: string): boolean {
	const gone = editsFrom(line, now, "char").reduce((n, e) => n + e.end - e.start, 0);
	return gone * 2 > line.length;
}

/** Is `line`, new on a side that has the lines `side`, closer to another line that
 *  side no longer has than to `from`? */
function madeOfAnother(line: string, from: string, base: string[], side: Count): boolean {
	const apart = (l: string) =>
		editsFrom(l, line, "char").reduce((n, e) => n + e.end - e.start + e.text.length, 0);
	const mine = apart(from);
	return base.some((l) => l !== from && !side.has(l) && apart(l) < mine);
}

/** Is `merged`, a clean merge of two sides made from `base`, perhaps not what
 *  both meant? Paragraphs moved on both sides are the usual reason. In doubt when
 *  - it has more lines than the two changes add up to, or one line more often
 *    than either side: text stands in two places;
 *  - nothing is left, though each side kept some text: neither emptied the note;
 *  - a line made of both sides' words is not surely one base line that both
 *    edited (a side that also dropped a line may have edited that one): the
 *    words may have gone to another line.
 *  Texts in LF. */
function mergeInDoubt(base: string, local: string, remote: string, merged: string): boolean {
	// One edit, made twice, or a side that already has all of the other's edit: a
	// merge that was sent, and cut off before the file was written.
	if (merged === remote || merged === local) return false;
	const [was, mine, theirs, now] = [
		linesOf(base),
		linesOf(local),
		linesOf(remote),
		linesOf(merged),
	];
	if (now.length === 0 && mine.length > 0 && theirs.length > 0) return true;
	const [b, m, t, x] = [was, mine, theirs, now].map(countOf) as [Count, Count, Count, Count];
	const addedTwice = [...m.keys()].filter((l) => !b.has(l) && t.has(l) && x.get(l) === 1).length;
	if (now.length > mine.length + theirs.length - was.length - addedTwice) return true;
	if (moreIn(x, m, t)) return true;
	const mixed = now.filter((l) => !m.has(l) && !t.has(l));
	const used = (side: string[]) => side.filter((l) => !b.has(l) && !x.has(l));
	if (mixed.length === 0) return false;
	if (Math.min(mine.length, theirs.length) < was.length) return true;
	const from = was.filter((l) => !m.has(l) && !t.has(l));
	const [ours, others] = [used(mine), used(theirs)];
	return mixed.some((l, i) => {
		const [f, o, r] = [from[i], ours[i], others[i]];
		if (f === undefined || o === undefined || r === undefined) return true;
		if (madeOfAnother(o, f, was, m) || madeOfAnother(r, f, was, t)) return true;
		return rewritten(f, o) || rewritten(f, r) || merge3(f, o, r).text !== l;
	});
}

/** THE merge of a local text with the server's, both made from `base`: null when
 *  they overlap, or when a clean merge may not be what both meant
 *  (`mergeInDoubt`). The local text then needs a copy. All three in LF. */
export function mergeSure(base: string, local: string, remote: string): string | null {
	const { text, clean } = merge3(base, local, remote);
	return clean && !mergeInDoubt(base, local, remote, text) ? text : null;
}

/** Does `now`, a doc that took in both sides as concurrent changes, hold what both
 *  meant? Yes when it reads as the merge of the texts (`mergeSure`), or when the
 *  order is all that is open: both only added text, or one side only whole lines.
 *  Every yes is about the text of `now`: two texts that are alike do not say that
 *  their characters are, since a line taken out and typed again is a new one.
 *  `kept`: not null when `remote` may still show text that both sides deleted. It is
 *  then the part of `base` that `local` never deleted. */
export function keptBothSides(
	base: string,
	local: string,
	remote: string,
	now: string,
	kept: string | null = null,
): boolean {
	const [r, b, l] = [remote, base, local].map((t) => countOf(linesOf(t))) as [
		Count,
		Count,
		Count,
	];
	// A paragraph that both moved is then still at its old place in `remote`: it
	// stands there twice.
	const twice = moreIn(r, b, l);
	if (kept !== null && (twice || movedByBoth(base, l, remote, countOf(linesOf(kept)))))
		return false;
	if (local === base || remote === base) return now === (local === base ? remote : local);
	return (
		(!twice && mergeSure(base, local, remote) === now) ||
		isBothAdditions(base, local, remote, now) ||
		addsLinesTo(base, local, remote, now) ||
		addsLinesTo(base, remote, local, now)
	);
}

/** Most line pairs `movedByBoth` looks at, and most work its character diffs may do
 *  (one costs up to the product of the two lengths): past either, a copy. */
const MOVED_PAIRS_MAX = 2000;
const MOVED_DIFF_WORK_MAX = 1_000_000;
/** From this length on a line is compared by its words before its characters. */
const LONG_LINE = 100;

const NO_SPACES =
	"\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}";
const WORD = new RegExp(`[${NO_SPACES}]|(?:(?![${NO_SPACES}])[\\p{L}\\p{N}\\p{M}])+`, "gu");

/** The words of a line, and each letter of a script that has no spaces. So one
 *  changed letter in a Chinese sentence leaves most of it alike. */
const wordsOf = (line: string): string[] => line.match(WORD) ?? [];
/** One changed letter makes a word this long (a link, a token) another one: it
 *  counts as shared, and the character diff decides. */
const LONG_WORD = 20;

/** May `remote` have moved a line that `local` moved or typed again, and edited it?
 *  It then shows that line as a new one, beside the old one it no longer has. */
function movedByBoth(base: string, local: Count, remote: string, kept: Count): boolean {
	const again = [...countOf(linesOf(base))]
		.filter(([l, n]) => local.has(l) && (kept.get(l) ?? 0) < n)
		.map(([l]) => l);
	const added = editsFrom(base, remote, "line")
		.filter((e) => e.start === e.end)
		.flatMap((e) => linesOf(e.text));
	if (again.length * added.length > MOVED_PAIRS_MAX) return true;
	const words = added.map((a) => new Set(wordsOf(a)));
	let work = 0;
	return again.some((l) => {
		const own = l.length < LONG_LINE ? [] : wordsOf(l);
		return added.some((a, i) => {
			// A character diff of two unlike paragraphs takes tens of ms.
			const shared = own
				.filter((w) => w.length > LONG_WORD || words[i]?.has(w))
				.join("").length;
			if (shared * 3 < own.join("").length) return false;
			work += l.length * a.length;
			return work > MOVED_DIFF_WORK_MAX || !rewritten(l, a);
		});
	});
}

/** `text` before and after `other`, and at each line break in it. */
function around(text: string, other: string): string[] {
	const at = [0, other.length];
	for (let i = other.indexOf("\n"); i !== -1; i = other.indexOf("\n", i + 1)) at.push(i, i + 1);
	return at.map((i) => other.slice(0, i) + text + other.slice(i));
}

/** Did both sides only add text, and not the same text, and is `now` the base with
 *  each addition in it, whole and at its place? */
function isBothAdditions(base: string, local: string, remote: string, now: string): boolean {
	if (Math.max(base.length, local.length, remote.length) > CHAR_MERGE_MAX) return false;
	const [mine, theirs] = [editsFrom(base, local, "char"), editsFrom(base, remote, "char")];
	if (
		[...mine, ...theirs].some((e) => e.start !== e.end) ||
		mine.some((m) => theirs.some((t) => m.text.includes(t.text) || t.text.includes(m.text)))
	)
		return false;
	const all = [...mine, ...theirs].sort((x, y) => x.start - y.start);
	let rest = now;
	let pos = 0;
	const take = (text: string) => {
		const ok = rest.startsWith(text);
		if (ok) rest = rest.slice(text.length);
		return ok;
	};
	for (let i = 0; i < all.length; i++) {
		const [e, next] = [all[i] as Edit, all[i + 1]];
		if (!take(base.slice(pos, e.start))) return false;
		pos = e.start;
		// At one place, either may come first, or stand between lines of the other.
		if (next?.start === e.start) {
			const both = [...around(e.text, next.text), ...around(next.text, e.text)];
			if (!both.some(take)) return false;
			i++;
		} else if (!take(e.text)) return false;
	}
	return rest === base.slice(pos);
}

/** Is `now` made of `other`'s lines and the new ones `side` put between those of
 *  `base`, each of them whole, and each side's in its order? */
function addsLinesTo(base: string, side: string, other: string, now: string): boolean {
	const edits = editsFrom(base, side, "line");
	if (!edits.every((e) => e.start === e.end && e.text.endsWith("\n"))) return false;
	const added = edits.flatMap((e) => linesOf(e.text));
	const has = countOf(linesOf(other));
	if (added.some((l) => has.has(l))) return false;
	const [isNew, lines] = [new Set(added), linesOf(now)];
	return (
		lines.filter((l) => isNew.has(l)).join("\n") === added.join("\n") &&
		lines.filter((l) => !isNew.has(l)).join("\n") === linesOf(other).join("\n")
	);
}

/** The text `disk` holds that `doc` lacks, line by line, in order: what a
 *  keep-both must preserve when no conflict copy can be written. */
export function diskOnlyText(doc: string, disk: string): string {
	return editsFrom(doc, disk, "line")
		.map((e) => e.text)
		.join("");
}
