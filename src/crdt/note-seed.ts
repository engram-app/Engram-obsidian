// The disk<->Y.Doc seed/diff codec, extracted from CrdtManager so the provider-
// model ProviderRegistry reuses the EXACT same logic (byte-identical CRDT ops
// for the same content — a divergent encoding corrupts a note when two lineages
// merge). This is NOT bespoke cruft: it's the hard-won correctness for syncing
// Obsidian's INDEPENDENT disk files across devices — a design where the doc IS
// the truth never needs it; ours mirror files on disk. Pure,
// no Obsidian imports.
import type * as Y from "yjs";
import { diffIntoYText, seedOnce } from "./bridge";
import { canvasIsEmpty } from "./canvas-codec";
import {
	CONTENT_KEY,
	emitFrontmatter,
	FRONTMATTER_KEY,
	type FrontmatterParse,
	ORDER_KEY,
	type ParsedBlock,
	parseFrontmatterBlock,
	RAW_FRONTMATTER_KEY,
	sameValue,
	splitFrontmatter,
	uniqueKeyOrder,
} from "./frontmatter-codec";
import { toLf } from "./line-endings";
import { placeAfter, readableEdit } from "./readable-properties";

/** True when a body Y.Text already carries CRDT history (non-empty after IDB
 *  rehydration). A history-less doc must adopt server state, never seed disk
 *  drift (that mints a second lineage → the #846 doubling). */
export function textHasHistory(text: Y.Text): boolean {
	return text.length > 0;
}

/** The body had text and every bit of it was deleted. Yjs keeps what was deleted
 *  as tombstones, so this is proof, unlike an empty body: that is also what a doc
 *  shows before its text has come in. Not while an update waits for one that is
 *  missing: that one may bring the text. */
export function bodyWasEmptied(text: Y.Text): boolean {
	return text.length === 0 && text._start !== null && !text.doc?.store.pendingStructs;
}

/** True when either shape already holds content (markdown body OR canvas maps). */
export function docHasHistory(doc: Y.Doc, kind: "note" | "canvas"): boolean {
	return kind === "canvas" ? !canvasIsEmpty(doc) : textHasHistory(doc.getText(CONTENT_KEY));
}

/** Whole-document history check for a RAW `Y.applyUpdate` site (#1409's
 *  genesis local-apply). Unlike `docHasHistory` (body-only — the seed-
 *  strategy `lca` decision `applyLocalEdit`/`seedContentInto` make, which
 *  stays safe regardless of frontmatter state because frontmatter has its
 *  own separate upsert-by-key merge via `applyFrontmatterInto`), a raw
 *  `Y.applyUpdate` has no such per-key merge — it is a concurrent INSERT
 *  into WHATEVER shared types the frame touches, body Y.Text and the
 *  frontmatter ORDER_KEY Y.Array alike. A frontmatter-only note (empty
 *  body) with existing history was passing `docHasHistory` = false,
 *  reaching the raw-apply fast path, and getting its ORDER_KEY entries
 *  doubled by YATA the same way an empty-body check let H1's body double
 *  (round 2 review finding). Do NOT use this for `applyLocalEdit`'s `lca`
 *  decision — it stays body-only there; this predicate exists ONLY for a
 *  raw-apply site's own history gate. */
export function docHasAnyHistory(doc: Y.Doc, kind: "note" | "canvas"): boolean {
	if (docHasHistory(doc, kind)) return true;
	if (kind === "canvas") return false;
	return (
		doc.getArray<string>(ORDER_KEY).length > 0 ||
		doc.getMap<string>(FRONTMATTER_KEY).size > 0 ||
		doc.getMap<string>(RAW_FRONTMATTER_KEY).size > 0
	);
}

/** `parsed` with each number or boolean key under the name `doc` uses for it.
 *  A key the doc does not hold takes its source text (`1.50`), as on the server
 *  and the web. A key it already holds keeps that name, even the parser's
 *  (`1.5`) that plugins up to 1.45.0 wrote: renaming it here would make every
 *  synced note's file and doc disagree, and the merge would then drop the
 *  property or undo an edit beside it. */
function inDocNames(doc: Y.Doc, parsed: ParsedBlock): ParsedBlock {
	if (Object.keys(parsed.spellings).length === 0) return parsed;
	const map = doc.getMap<string>(FRONTMATTER_KEY);
	const raws = doc.getMap<string>(RAW_FRONTMATTER_KEY);
	const holds = (k: string) => map.has(k) || raws.has(k);
	const nameOf = (k: string) => {
		const written = parsed.spellings[k];
		return written === undefined || (holds(k) && !holds(written)) ? k : written;
	};
	const renamed = (record: Record<string, string>) =>
		Object.fromEntries(Object.entries(record).map(([k, v]) => [nameOf(k), v]));
	return {
		...parsed,
		order: parsed.order.map(nameOf),
		values: renamed(parsed.values),
		byValue: renamed(parsed.byValue),
	};
}

/** A block read for `doc`: every ingest goes through here. */
function parseForDoc(doc: Y.Doc, fmBlock: string): FrontmatterParse {
	const parsed = parseFrontmatterBlock(fmBlock);
	return parsed.kind === "ok" ? inDocNames(doc, parsed) : parsed;
}

/** `parsed` with the doc's own value for each property that is as it was in
 *  `from`, the block the edit was made on, and that the doc holds as the number an
 *  older plugin or server stored (`1.10` as 1.1). The file still says `1.10`
 *  there, but nobody typed it now: written into the doc, it would undo another
 *  device's change of `1.10` to `1.1`. */
function keepUnedited(doc: Y.Doc, parsed: FrontmatterParse, from: string | null): FrontmatterParse {
	const base = from === null ? null : parseForDoc(doc, from);
	if (parsed.kind !== "ok" || base?.kind !== "ok") return parsed;
	const map = doc.getMap<string>(FRONTMATTER_KEY);
	const values = { ...parsed.values };
	for (const [key, value] of Object.entries(values)) {
		const held = map.get(key);
		if (held === undefined || held === value || base.values[key] !== value) continue;
		const own = parseFrontmatterBlock(emitFrontmatter([key], { [key]: held }));
		const name = own.kind === "ok" ? own.order[0] : undefined;
		if (own.kind === "ok" && name !== undefined && sameValue(own, name, parsed, key))
			values[key] = held;
	}
	return { ...parsed, values };
}

/** Upsert parsed frontmatter into the doc's Y.Map/Y.Array (only changed keys
 *  written, absent keys deleted, order replaced). A locally-parsed good value
 *  supersedes any stale degraded raw span for the same key.
 *
 *  A value whose key is not in the doc's order is kept: no projection ever
 *  showed it, so its absence from the text is not a delete. Plugins 1.10.0 to
 *  1.45.0 left such values when they dropped a quoted key from the order, and
 *  the value can be the last copy. It is not put back in the order here: a
 *  delete racing another device's edit of the key leaves the same shape. */
export function applyFrontmatterInto(
	doc: Y.Doc,
	order: string[],
	values: Record<string, string>,
): void {
	const map = doc.getMap<string>(FRONTMATTER_KEY);
	const arr = doc.getArray<string>(ORDER_KEY);
	const rawMap = doc.getMap<string>(RAW_FRONTMATTER_KEY);
	const current = map.toJSON() as Record<string, string>;
	const shown = new Set(arr.toArray());
	doc.transact(() => {
		for (const [k, v] of Object.entries(values)) {
			if (current[k] !== v) map.set(k, v);
			// A good value supersedes a stale degraded span (else raws-precedence in
			// emitFrontmatter would silently revert the user's edit). Local ingest
			// never produces raws, so this only ever deletes stale entries.
			if (rawMap.has(k)) rawMap.delete(k);
		}
		for (const k of Object.keys(current)) {
			if (!(k in values) && shown.has(k)) map.delete(k);
		}
		// Not one still in the order: that line is all the doc has of it. As on the
		// server and the web, or the old line hides a value set later.
		for (const k of shown) if (!order.includes(k) && rawMap.has(k)) rawMap.delete(k);
		// Guarded like the map upsert above, and for the same reason: a CRDT
		// records ops, not intentions. An unconditional delete+insert of an
		// IDENTICAL order list writes no visible change but still mints ops under
		// THIS device's clientID — and a device that had no ops on this doc
		// becomes a second client, i.e. a second lineage.
		//
		// That is the 2026-08-23 first-sync corruption. `flushFromCrdt` writes the
		// doc's projection back to disk, frontmatter does not round-trip
		// byte-for-byte (`tags: [a, b]` is re-serialised as a block list), so
		// Obsidian fires a real modify; handleModify deliberately skips its
		// recently-flushed guard for CRDT notes on the premise that the echo is "a
		// no-op"; applyLocalEdit then reached here and minted ops. Measured:
		// `textLen 236->236` (body genuinely unchanged) alongside a 31-byte
		// LOCAL-origin update, and the server ended up holding two clients for
		// every note whose YAML did not round-trip — 224 of 316 on a real vault,
		// each note's content stored twice.
		//
		// Order comparison is elementwise: `arr` is a Y.Array of key strings, so
		// `toArray()` is a plain string[] and equality here means "the same keys in
		// the same positions", which is exactly what the delete+insert would have
		// re-established.
		// Deduped like every other reader (`uniqueKeyOrder`): a doc left holding a
		// key twice projects it once, so comparing the raw array would see an
		// edit in every echo of its own projection.
		const currentOrder = uniqueKeyOrder(arr.toArray());
		const orderUnchanged =
			currentOrder.length === order.length && currentOrder.every((k, i) => k === order[i]);
		if (!orderUnchanged) {
			if (arr.length > 0) arr.delete(0, arr.length);
			if (order.length > 0) arr.insert(0, order);
		}
	});
}

/** Take in what can be read of `fmBlock`, a block with a line in it that is no
 *  YAML: only what was changed since `from`. The bad line stays in the file, and
 *  the doc keeps its own value of that property (`readableEdit`). */
function applyReadableInto(
	doc: Y.Doc,
	fmBlock: string,
	from: string,
	stale?: ReadonlySet<string>,
): void {
	const edit = readableEdit(from, fmBlock, (block) => inDocNames(doc, block), stale);
	if (!edit) return;
	const map = doc.getMap<string>(FRONTMATTER_KEY);
	const raws = doc.getMap<string>(RAW_FRONTMATTER_KEY);
	const arr = doc.getArray<string>(ORDER_KEY);
	doc.transact(() => {
		const shown = arr.toArray();
		for (const [key, value] of edit.set) {
			if (map.get(key) !== value) map.set(key, value);
			if (raws.has(key)) raws.delete(key);
		}
		for (const key of edit.gone)
			for (const held of [map, raws])
				if (shown.includes(key) && held.has(key)) held.delete(key);
		for (let i = shown.length - 1; i >= 0; i--) if (edit.gone.has(shown[i]!)) arr.delete(i, 1);
		const now = arr.toArray();
		edit.place(shown).forEach((key, i) => {
			if (!now.includes(key)) arr.insert(i, [key]);
		});
	});
}

/** Keys whose value is in the doc but which no reader shows: in neither the
 *  order nor the raws. The shape plugins 1.10.0 to 1.45.0 left behind when they
 *  dropped a quoted key from the order. */
export function hiddenKeys(doc: Y.Doc): Set<string> {
	const shown = new Set(doc.getArray<string>(ORDER_KEY).toArray());
	const raws = doc.getMap<string>(RAW_FRONTMATTER_KEY);
	const keys = [...doc.getMap<string>(FRONTMATTER_KEY).keys()];
	return new Set(keys.filter((k) => !shown.has(k) && !raws.has(k)));
}

/** Put the doc's hidden `keys` that `raw` (the file) still has back in the
 *  order, at the file's position. A real remote delete removes the value too,
 *  so such a key is damage: projecting without it would strip the property
 *  from a file that has it. A key the file lacks stays hidden. The doc keeps
 *  its own value; the caller's merge settles a value the file changed. */
export function adoptHiddenKeys(
	doc: Y.Doc,
	raw: string,
	keys: ReadonlySet<string>,
	origin: unknown,
): void {
	if (keys.size === 0) return;
	const { fmBlock } = splitFrontmatter(toLf(raw));
	const parsed = fmBlock === null ? null : parseForDoc(doc, fmBlock);
	if (parsed?.kind !== "ok") return;
	const hidden = hiddenKeys(doc);
	const arr = doc.getArray<string>(ORDER_KEY);
	const file = parsed.order.map((key) => [key]);
	doc.transact(() => {
		parsed.order.forEach((key, i) => {
			if (!keys.has(key) || !hidden.has(key)) return;
			arr.insert(placeAfter(arr.toArray(), file, i), [key]);
		});
	}, origin);
}

/** Ingest a disk-content string into a doc's Y.Text + frontmatter shared types
 *  inside ONE transaction (frontmatter split/parse, then the seed-once +
 *  minimal-diff body gate). ONE transaction so bare ops don't ship a truncated
 *  intermediate state (e2e test_83). `lca` = the doc already has history →
 *  diff; otherwise seed once. `from`: the text the edit was made on, when it is
 *  known (`keepUnedited`). */
export function seedContentInto(
	doc: Y.Doc,
	text: Y.Text,
	raw: string,
	lca: boolean,
	from?: string,
	stale: ReadonlySet<string> = new Set(),
): void {
	// Where markdown enters the doc: LF only from here on (line-endings.ts).
	const content = toLf(raw);
	const { fmBlock, body: splitBody } = splitFrontmatter(content);
	const read: FrontmatterParse = fmBlock === null ? { kind: "empty" } : parseForDoc(doc, fmBlock);
	const base = from === undefined ? null : (splitFrontmatter(toLf(from)).fmBlock ?? "");
	const parsed = keepUnedited(doc, read, base);

	// Three cases, and the first fix for #483 defect 2 collapsed two of them.
	//
	//   no fence / empty   the note has no properties, or the user just removed
	//                      them. Clearing every key is correct, or frontmatter
	//                      could never be removed at all.
	//   ok                 apply it.
	//   degraded           YAML we cannot model. Clearing would destroy the
	//                      user's properties over a block they are still typing.
	//                      What was changed in the lines that can be read goes in
	//                      (`applyReadableInto`), if the text before it is known.
	//
	// Originally ALL of these cleared, so one unparseable block wiped the lot.
	// The first fix made all three inert instead, which fixed the wipe and broke
	// removal: `---\n\n---` — how you empty a properties block in Source mode —
	// parses to nothing, so every key came back on the next flush, forever.
	// `parseFrontmatterBlock` separates "holds no mapping" from "cannot be read".
	//
	// On a degraded block the raw text has to survive somewhere. If the doc
	// already holds frontmatter, that is the last good version and the block
	// heals from it. If it holds NONE — first sight of a note whose frontmatter
	// is malformed — dropping to `splitBody` would delete the block from the
	// file on the first flush, so the raw text rides in the body instead. That
	// is the fence-in-body shape the server's normalize_doc exists to heal:
	// ugly, and lossless, which beats tidy and destructive.
	const degraded = parsed.kind === "degraded";
	const body = degraded && !hasFrontmatter(doc) ? content : splitBody;

	doc.transact(() => {
		if (parsed.kind !== "degraded") {
			const { order, values } = withDocsOwn(doc, parsed, null, stale);
			applyFrontmatterInto(doc, order, values);
		} else if (body === splitBody && fmBlock !== null && base !== null)
			applyReadableInto(doc, fmBlock, base, stale);
		if (!seedOnce(text, body, lca)) diffIntoYText(text, body);
	});
}

/** Does the doc hold any frontmatter of its own to fall back on? */
function hasFrontmatter(doc: Y.Doc): boolean {
	return doc.getMap(FRONTMATTER_KEY).size > 0 || doc.getArray(ORDER_KEY).length > 0;
}

/** Ingest ONLY the frontmatter half of a disk read, leaving the body Y.Text
 *  untouched.
 *
 *  For the live-bound path. `sync.ts` skips the whole disk-driven CRDT route
 *  while a note is open, because the binding forwards every keystroke into the
 *  Y.Text and re-diffing the file each autosave would churn the doc. Correct
 *  for the body, and it also skipped the FRONTMATTER, which the binding drops
 *  (`classifyEditSpan` -> "frontmatter"). Between the two, frontmatter typed
 *  into an open note reached the doc by no route at all (#483 defect 1,
 *  outbound half; e2e: obsidian -> web passes closed, fails open).
 *
 *  Deliberately NOT `seedContentInto` with a body guard bolted on: the body
 *  belongs to the binding while bound, and the narrow entry point makes that
 *  ownership explicit at the call site instead of implicit in a flag.
 *
 *  Same three-way split as above, and it matters MORE here: this runs on every
 *  autosave while the user is mid-keystroke, so a line still being typed must be
 *  inert, and an emptied block must still clear, or properties could never be
 *  deleted from an open note.
 *
 *  `from`: the block the file had before this save, null if not known. See
 *  `keepUnedited` and `applyReadableInto`. `stale`: the properties this save has as
 *  they were before a write the user has not seen: the doc keeps its own.
 *  True when the doc kept something of its own that a readable block lacks, so
 *  the file is behind. */
export function seedFrontmatterInto(
	doc: Y.Doc,
	content: string,
	from: FileProperties | null = null,
	stale: ReadonlySet<string> = new Set(),
): boolean {
	const { fmBlock } = splitFrontmatter(toLf(content));
	const parsed: FrontmatterParse =
		fmBlock === null
			? { kind: "empty" }
			: keepUnedited(doc, parseForDoc(doc, fmBlock), from?.block ?? null);
	if (parsed.kind === "degraded") {
		if (fmBlock !== null && from !== null && !holdsBlockInBody(doc))
			applyReadableInto(doc, fmBlock, from.block, stale);
		return false;
	}
	const { order, values, kept } = withDocsOwn(doc, parsed, from, stale);
	applyFrontmatterInto(doc, order, values);
	return kept;
}

/** The properties of a note's file. `partial`: it also has a line that is no YAML,
 *  which `block` lacks. */
export interface FileProperties {
	block: string;
	partial: boolean;
}

/** `parsed` with the doc's own for each property the user did not change: one in
 *  `stale`, or, once a line that was no YAML is repaired, one that is as it was
 *  beside that line. The doc may have a newer value of it, which could not be
 *  written to the file without taking the line away. */
function withDocsOwn(
	doc: Y.Doc,
	parsed: Exclude<FrontmatterParse, { kind: "degraded" }>,
	from: FileProperties | null,
	stale: ReadonlySet<string>,
): { order: string[]; values: Record<string, string>; kept: boolean } {
	const now = parsed.kind === "ok" ? parsed : { order: [], values: {} as Record<string, string> };
	const base = from?.partial ? parseForDoc(doc, from.block) : null;
	const was = base?.kind === "ok" ? base.values : {};
	const own = doc.getMap<string>(FRONTMATTER_KEY).toJSON() as Record<string, string>;
	const raws = doc.getMap<string>(RAW_FRONTMATTER_KEY);
	const shown = uniqueKeyOrder(doc.getArray<string>(ORDER_KEY).toArray());
	const keep = (k: string) =>
		stale.has(k) || (base !== null && !raws.has(k) && was[k] === now.values[k]);
	const order = now.order.filter((k) => !keep(k) || shown.includes(k));
	const lines = shown.map((k) => [k]);
	for (const [i, k] of shown.entries())
		if (!order.includes(k) && keep(k)) order.splice(placeAfter(order, lines, i), 0, k);
	const values: Record<string, string> = {};
	for (const k of order) {
		const value = keep(k) ? own[k] : now.values[k];
		if (value !== undefined) values[k] = value;
	}
	const kept =
		order.length !== now.order.length || order.some((k) => values[k] !== now.values[k]);
	return { order, values, kept };
}

/** Did the block go into the body, because the doc had no properties when it was
 *  first read (`seedContentInto`)? Its lines are in the doc already then. */
function holdsBlockInBody(doc: Y.Doc): boolean {
	if (hasFrontmatter(doc)) return false;
	return splitFrontmatter(doc.getText(CONTENT_KEY).toJSON()).fmBlock !== null;
}

/** Heal a doc whose body Y.Text starts with a frontmatter fence (the shape an
 *  old plugin or a pre-#1645 server left): lift the block's keys into the
 *  frontmatter map and strip the fence from the body, in ONE transaction. The
 *  plugin twin of the server's `CrdtBridge.normalize_doc`, same rules: the map
 *  wins on a key both hold, fence-only keys are appended to the order, a block
 *  that is not a readable mapping is left alone (no strip, nothing lost), and
 *  stacked fences heal in one call. A lift racing the server's appends the
 *  same key twice to the order; every reader dedupes it (`uniqueKeyOrder`).
 *  It never touches the body's other CRs: only the server room removes CRs
 *  already in a doc (one healer, ./line-endings.ts). Returns whether it
 *  changed the doc. */
export function liftBodyFence(doc: Y.Doc, origin: unknown): boolean {
	const text = doc.getText(CONTENT_KEY);
	let healed = false;
	doc.transact(() => {
		for (;;) {
			const body = text.toJSON();
			const { fmBlock, body: rest } = splitFrontmatter(body);
			if (fmBlock === null) return;
			const parsed = parseForDoc(doc, fmBlock);
			if (parsed.kind === "degraded") return;
			const map = doc.getMap<string>(FRONTMATTER_KEY);
			const raws = doc.getMap<string>(RAW_FRONTMATTER_KEY);
			const arr = doc.getArray<string>(ORDER_KEY);
			if (parsed.kind === "ok") {
				const fresh = parsed.order.filter((k) => !map.has(k) && !raws.has(k));
				for (const k of fresh) {
					const v = parsed.values[k];
					if (v !== undefined) map.set(k, v);
				}
				const known = new Set(arr.toArray());
				const append = fresh.filter((k) => !known.has(k));
				if (append.length > 0) arr.insert(arr.length, append);
			}
			text.delete(0, body.length - rest.length);
			healed = true;
		}
	}, origin);
	return healed;
}
