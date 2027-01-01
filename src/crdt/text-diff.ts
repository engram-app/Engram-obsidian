import { diff_match_patch } from "diff-match-patch";

/** `[op, text]`: -1 delete, 0 equal, 1 insert. */
export type Diff = [number, string];

/** An emoji is two code units in a JS string, and many share one of them. */
const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
export const startsInsideChar = (s: string) => isLow(s.charCodeAt(0));
export const endsInsideChar = (s: string) => isHigh(s.charCodeAt(s.length - 1));

/** Does `s` hold half an emoji? With `u` a whole pair is one character. */
export const hasHalfChar = (s: string) => /[\ud800-\udfff]/u.test(s);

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

/** Give a half that both texts share to the change beside it, in both of them. */
function wholeChars(diffs: Diff[]): Diff[] {
	const out: Diff[] = [];
	let gone = "";
	let added = "";
	const flush = () => {
		if (gone) out.push([-1, gone]);
		if (added) out.push([1, added]);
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
				out.push([0, same]);
			}
			gone += s.slice(s.length - to);
			added += s.slice(s.length - to);
		}
	});
	flush();
	return out;
}
