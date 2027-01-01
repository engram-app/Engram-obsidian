import { diff_match_patch } from "diff-match-patch";

/** `[op, text]`: -1 delete, 0 equal, 1 insert. */
export type Diff = [number, string];

/** An emoji is two code units in a JS string, and many share one of them. */
const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
const startsInsideChar = (s: string) => isLow(s.charCodeAt(0));
const endsInsideChar = (s: string) => isHigh(s.charCodeAt(s.length - 1));

const PAIR = /[\ud800-\udbff][\udc00-\udfff]/g;
/** Units no standard character has; a font may use some (icons). */
const PRIVATE = /[\ue000-\uf8ff]/g;

const dmp = new diff_match_patch();

/** The smallest edit from `before` to `after`, in UTF-16 units, as Y.Text and CM6
 *  count them. It never cuts a character in two: dmp compares units, so for one
 *  emoji changed into another it replaces half of it, and Y.Text turns both halves
 *  of a character that is cut into U+FFFD, on every device.
 *  `limitMs`: stop looking for the smallest edit after this long; else dmp's limit. */
export function textDiff(before: string, after: string, limitMs?: number): Diff[] {
	const diffs = dmp.diff_main(before, after, undefined, limitMs && Date.now() + limitMs);
	dmp.diff_cleanupSemantic(diffs);
	return diffs.some(([op, s]) => op === 0 && (startsInsideChar(s) || endsInsideChar(s)))
		? wholeChars(diffs)
		: diffs;
}

/** Give a half that both texts share to the change beside it, in both of them.
 *  Whole characters that both then hold go back: an emoji added between two others
 *  must stay an addition (`holdsAllOf`). */
function wholeChars(diffs: Diff[]): Diff[] {
	const out: Diff[] = [];
	let gone = "";
	let added = "";
	const keep = (s: string) => {
		const last = out[out.length - 1];
		if (last?.[0] === 0) last[1] += s;
		else if (s) out.push([0, s]);
	};
	const flush = () => {
		const [g, a] = [[...gone], [...added]];
		const most = Math.min(g.length, a.length);
		let head = 0;
		while (head < most && g[head] === a[head]) head++;
		let tail = 0;
		while (tail < most - head && g[g.length - 1 - tail] === a[a.length - 1 - tail]) tail++;
		keep(g.slice(0, head).join(""));
		const del = g.slice(head, g.length - tail).join("");
		const ins = a.slice(head, a.length - tail).join("");
		if (del) out.push([-1, del]);
		if (ins) out.push([1, ins]);
		keep(g.slice(g.length - tail).join(""));
		gone = "";
		added = "";
	};
	diffs.forEach(([op, s], i) => {
		if (op < 0) gone += s;
		else if (op > 0) added += s;
		else {
			const from = (gone || added) && startsInsideChar(s) ? 1 : 0;
			const to = s.length > from && i < diffs.length - 1 && endsInsideChar(s) ? 1 : 0;
			gone += s.slice(0, from);
			added += s.slice(0, from);
			const same = s.slice(from, s.length - to);
			if (same) {
				flush();
				keep(same);
			}
			gone += s.slice(s.length - to);
			added += s.slice(s.length - to);
		}
	});
	flush();
	return out;
}

/** Patch `onto` with the change from `base` to `other`, fuzzily (`patcher`'s limits).
 *  Each emoji counts as one unit meanwhile: patched by halves, one changed on both
 *  sides comes out as half of one, or as a third that nobody typed. */
export function patchWhole(
	patcher: InstanceType<typeof diff_match_patch>,
	base: string,
	other: string,
	onto: string,
): { text: string; clean: boolean } {
	const patch = (from: string, to: string, text: string) => {
		const [merged, applied] = patcher.patch_apply(patcher.patch_make(from, to), text);
		return { text: merged, clean: applied.every(Boolean) };
	};
	const all = base + other + onto;
	const emoji = new Set(all.match(PAIR));
	if (emoji.size === 0) return patch(base, other, onto);
	const used = new Set(all.match(PRIVATE));
	const unitOf = new Map<string, string>();
	const emojiOf = new Map<string, string>();
	let code = 0xe000;
	for (const e of emoji) {
		while (used.has(String.fromCharCode(code))) code++;
		// Thousands of different ones: the edit still lands, as a doubtful merge.
		if (code > 0xf8ff) return { ...patch(base, other, onto), clean: false };
		const unit = String.fromCharCode(code++);
		unitOf.set(e, unit);
		emojiOf.set(unit, e);
	}
	const pack = (s: string) => s.replace(PAIR, (e) => unitOf.get(e) ?? e);
	const m = patch(pack(base), pack(other), pack(onto));
	return { ...m, text: m.text.replace(PRIVATE, (u) => emojiOf.get(u) ?? u) };
}
