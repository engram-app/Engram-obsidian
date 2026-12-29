import { expect, test } from "bun:test";
import * as Y from "yjs";
import { EarlyEdits, MAX_OURS } from "../../src/crdt/early-edits";
import { projectNoteDoc, shownProperties } from "../../src/crdt/frontmatter-codec";
import { mergeSure } from "../../src/crdt/lca-merge";
import { seedContentInto } from "../../src/crdt/note-seed";
import { mulberry32 } from "../sim/prng";

/** This device's doc and the other's, both at "one two three", and the check. */
function pair() {
	const [doc, other] = [new Y.Doc(), new Y.Doc()];
	doc.getText("content").insert(0, "one\ntwo\nthree\n");
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	const early = new EarlyEdits();
	early.start("n", doc);
	doc.on("update", (u: Uint8Array, origin: unknown) =>
		origin === "remote" ? early.took("n", u) : early.add("n", u),
	);
	const body = (d: Y.Doc) => d.getText("content");
	const put = (d: Y.Doc, before: string, text: string) =>
		body(d).insert(body(d).toString().indexOf(before), text);
	const swap = (d: Y.Doc, old: string, text: string) => {
		const at = body(d).toString().indexOf(old);
		body(d).delete(at, old.length);
		body(d).insert(at, text);
	};
	/** Send `from`'s news to `to`. */
	const send = (from: Y.Doc, to: Y.Doc) => {
		const update = Y.encodeStateAsUpdate(from, Y.encodeStateVector(to));
		if (to === doc) early.receive("n", update);
		Y.applyUpdate(to, update, "remote");
	};
	return { doc, other, early, swap, put, send, text: () => body(doc).toString() };
}

test("a change the other device made in our edit is no mix", () => {
	const { doc, other, early, swap, put, send, text } = pair();
	swap(other, "two", "THEIRS");
	swap(doc, "one", "MINE");
	send(doc, other);
	put(other, "INE", "X");
	send(other, doc);
	expect(text()).toBe("MXINE\nTHEIRS\nthree\n");
	expect(early.mixed("n")).toBeNull();
});

test("typed in their text after the first part, then a second part: no mix", () => {
	const { doc, other, early, swap, put, send, text } = pair();
	swap(doc, "one", "MINE");
	swap(other, "two", "THEIRS");
	send(other, doc);
	expect(early.mixed("n")).toBeNull();
	put(doc, "EIRS", "x");
	swap(other, "three", "FOUR");
	send(other, doc);
	expect(text()).toBe("MINE\nTHxEIRS\nFOUR\n");
	expect(early.mixed("n")).toBeNull();
});

test("a note with no early edit is not checked", () => {
	const { doc, other, early, put, send } = pair();
	early.drop("n");
	put(other, "two", "THEIRS ");
	send(other, doc);
	expect(early.mixed("n")).toBeNull();
});

test("a part that is still to come does not end the check", () => {
	const { doc, other, early, swap, send } = pair();
	const sent: Uint8Array[] = [];
	other.on("update", (u: Uint8Array) => void sent.push(u));
	swap(doc, "two", "MINE");
	swap(other, "three", "FOUR");
	swap(other, "two", "THEIRS");
	const receive = (u: Uint8Array) => {
		early.receive("n", u);
		Y.applyUpdate(doc, u, "remote");
	};
	receive(sent[sent.length - 1] as Uint8Array); // the last one first
	expect(early.mixed("n")).toBeNull();
	for (const u of sent.slice(0, -1)) receive(u);
	expect(early.mixed("n")).not.toBeNull();
	send(other, doc);
});

test("an update that does not decode is left out", () => {
	const { doc, other, early, swap, send } = pair();
	swap(doc, "one", "MINE");
	early.receive("n", new Uint8Array([255, 1, 2]));
	swap(other, "two", "THEIRS");
	send(other, doc);
	expect(early.mixed("n")).toBeNull();
});

for (const [what, mine, theirs, clash] of [
	["a value they set, which we changed and put back", ["w", "v"], ["z"], true],
	["a value we set, which they changed and put back", ["z"], ["w", "v"], true],
	["a value only they set", [], ["z"], false],
] as const)
	test(`properties, ${what}: ${clash ? "kept, or a copy" : "no copy"}`, () => {
		// Which value a doc keeps depends on its random client ids.
		for (let n = 0; n < 20; n++) {
			const { doc, other, early, send } = pair();
			early.drop("n");
			const set = (d: Y.Doc, v: string) =>
				seedContentInto(d, d.getText("content"), `---\nk: ${v}\n---\none\n`, true);
			set(doc, "v");
			Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
			early.start("n", doc);
			for (const v of mine) set(doc, v);
			for (const v of theirs) set(other, v);
			send(other, doc);
			const kept = JSON.stringify(doc.getMap("frontmatter").toJSON()).includes("z");
			expect(early.mixed("n") === null).toBe(clash ? kept : true);
			if (!clash) expect(kept).toBe(true);
		}
	});

test("two properties, one lost by each side, and a line kept word for word: all in the copy", () => {
	for (const ids of [
		[1, 2],
		[2, 1],
	]) {
		const { doc, other, early, send } = pair();
		early.drop("n");
		const set = (d: Y.Doc, fm: string) =>
			seedContentInto(d, d.getText("content"), `---\n${fm}\n---\none\n`, true);
		set(doc, "a: v\nb: v\nc: v");
		Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
		[doc.clientID, other.clientID] = ids as [number, number];
		early.start("n", doc);
		set(doc, "a: mine\nb: mine\nc: v");
		other.getMap("frontmatter").set("a", '"theirs"');
		other.getMap("frontmatter").delete("b");
		other.getMap("frontmatter_raw").set("b", "b: Foo: Bar\n");
		send(other, doc);
		const copy = early.mixed("n");
		expect(copy).not.toBeNull();
		const texts = projectNoteDoc(doc) + projectNoteDoc(copy as Y.Doc);
		for (const line of ["a: mine\n", "a: theirs\n", "b: mine\n", "b: Foo: Bar\n"])
			expect(texts).toContain(line);
	}
});

/** Two devices at `count: 1`, offline to each other. `ids`: the higher one wins. */
function apart(ids: [number, number]) {
	const { doc, other, early } = pair();
	early.drop("n");
	const save = (d: Y.Doc, ...fm: string[]) =>
		seedContentInto(d, d.getText("content"), `---\n${fm.join("\n")}\n---\none\n`, true);
	save(doc, "count: 1");
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	[doc.clientID, other.clientID] = ids;
	early.start("n", doc);
	/** All that `from` has, as a server without our edit, or with it, sends it. */
	const receive = (from = other) => {
		const update = Y.encodeStateAsUpdate(from);
		early.receive("n", update);
		Y.applyUpdate(doc, update, "remote");
	};
	const texts = () => {
		const copy = early.mixed("n");
		return { note: projectNoteDoc(doc), copy: copy && projectNoteDoc(copy) };
	};
	return { doc, other, early, save, receive, texts };
}

for (const [winner, ids] of [
	["ours", [2, 1]],
	["theirs", [1, 2]],
] as const)
	test(`both devices add one new property and ${winner} wins: the copy has the other`, () => {
		const { doc, other, save, receive, texts } = apart([...ids]);
		save(doc, "count: 1", "status: mine");
		save(other, "count: 1", "status: theirs");
		receive();
		const [won, lost] = winner === "ours" ? ["mine", "theirs"] : ["theirs", "mine"];
		expect(texts().note).toContain(`status: ${won}`);
		expect(texts().copy).toContain(`status: ${lost}`);
	});

test("the server took both edits before the first check: the copy has the value that lost", () => {
	const { doc, other, save, receive, texts } = apart([2, 1]);
	save(doc, "count: 1", "status: mine");
	save(other, "count: 1", "status: theirs");
	receive();
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	receive();
	expect(texts().note).toContain("status: mine");
	expect(texts().copy).toContain("status: theirs");
});

test("the server took their value and that we took it out: the copy has the value", () => {
	const { doc, other, save, receive, texts } = apart([2, 1]);
	save(doc, "due: 1");
	save(other, "count: 2");
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	receive();
	expect(texts().note).not.toContain("count");
	expect(texts().copy).toContain("count: 2");
});

test("a copy that failed takes their newer value, and never one in place of ours", () => {
	const { doc, other, save, receive, texts } = apart([2, 1]);
	save(doc, "count: 1", "status: mine");
	save(other, "count: 1", "status: first");
	receive();
	expect(texts().copy).toContain("status: first");
	save(other, "count: 1", "status: second");
	receive();
	expect(texts().copy).toContain("status: second");
	save(other, "count: 1");
	receive();
	const { note, copy } = texts();
	expect([note, copy].join()).toContain("status: mine");
});

test("theirs ends as a line kept word for word: the copy keeps ours", () => {
	const { doc, other, save, receive, texts } = apart([1, 2]);
	save(doc, "count: 1", "title: mine");
	save(other, "count: 1", "title: Foo");
	other.getMap("frontmatter_raw").set("title", "title: Foo: Bar\n");
	receive();
	const { note, copy } = texts();
	expect(note).toContain("title: Foo: Bar");
	expect(copy).toContain("title: mine");
});

test("until the copy is written it is asked for again, whatever comes in", () => {
	const { doc, other, early, save, receive, texts } = apart([2, 1]);
	save(doc, "count: 1", "status: mine");
	save(other, "count: 1", "status: theirs");
	receive();
	expect(texts().copy).toContain("status: theirs");
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	other.getText("content").insert(0, "more ");
	receive();
	early.keepOnly(() => false);
	expect(texts().copy).toContain("status: theirs");
	early.drop("n");
	expect(texts().copy).toBeNull();
});

/** What the other device did itself is no loss. */
for (const [what, then] of [
	["replaced", ["count: 1", "status: mine", "due: 2"]],
	["took out again", ["count: 1", "status: mine"]],
] as const)
	test(`a value the other device ${what}: no copy with it`, () => {
		const { doc, other, save, receive, texts } = apart([2, 1]);
		save(doc, "count: 1", "status: mine", "due: 2");
		save(other, "count: 1", "status: mine", "due: 1");
		receive();
		save(other, ...then);
		receive();
		expect(texts().copy ?? "").not.toContain("due: 1");
	});

test("a value the other device set on top of ours, and we on top of theirs: no copy", () => {
	const { doc, other, save, receive, texts } = apart([2, 1]);
	save(doc, "count: 1", "status: mine");
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	save(other, "count: 1", "status: theirs");
	receive();
	expect(texts()).toEqual({ note: expect.stringContaining("status: theirs"), copy: null });
	save(doc, "count: 1", "status: again");
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	receive();
	expect(texts()).toEqual({ note: expect.stringContaining("status: again"), copy: null });
});

test("a long offline session keeps few updates, and they are the same edit", () => {
	const { doc, other, early, save, receive, texts } = apart([2, 1]);
	const ours = () => (early as any).edits.get("n").ours.length;
	save(doc, "count: 1", "status: mine");
	let most = 0;
	for (let n = 0; n < 5 * MAX_OURS; n++) {
		doc.getText("content").insert(n, "x");
		most = Math.max(most, ours());
	}
	expect(most).toBeLessThan(MAX_OURS);
	save(other, "count: 1", "status: theirs");
	receive();
	expect(texts().copy).toContain("status: theirs");
	expect(texts().copy).toContain("x".repeat(5 * MAX_OURS));
});

test("a property named like an Object member is one", () => {
	const { doc, other, save, receive, texts } = apart([2, 1]);
	expect(shownProperties(doc).get("constructor")).toBeUndefined();
	save(doc, "count: 1", "constructor: mine", "toString: a");
	expect(shownProperties(doc).get("constructor")).toEqual({ raw: false, text: '"mine"' });
	save(other, "count: 1", "constructor: theirs");
	receive();
	expect(texts().copy).toContain("constructor: theirs");
});

/** The server has our edit already: its whole state, or what the doc lacks of it. */
for (const [what, mine, theirs, now] of [
	["both added words to one line", "one X\ntwo\n", "one Y\ntwo\n", /^one( X Y| Y X)\ntwo\n$/],
	[
		"we set a property, they edited a line",
		"---\nk: z\n---\none\ntwo\n",
		"one\ntwo Y\n",
		/two Y/,
	],
	["they deleted a word of ours", "one MINE\ntwo\n", "one\ntwo Y\n", /^one\ntwo Y\n$/],
] as const)
	for (const whole of [true, false])
		test(`the server has our edit, ${what}${whole ? ", whole state" : ""}: no copy`, () => {
			const [doc, other] = [new Y.Doc(), new Y.Doc()];
			const save = (d: Y.Doc, t: string) => seedContentInto(d, d.getText("content"), t, true);
			const fm = mine.startsWith("---") ? "---\nk: v\n---\n" : "";
			save(doc, `${fm}one\ntwo\n`);
			Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
			const early = new EarlyEdits();
			early.start("n", doc);
			doc.on("update", (u: Uint8Array, origin: unknown) =>
				origin === "remote" ? early.took("n", u) : early.add("n", u),
			);
			save(doc, mine);
			save(other, `${fm}${theirs}`);
			Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
			const body = other.getText("content");
			if (what.includes("deleted")) body.delete(body.toString().indexOf(" MINE"), 5);
			const update = Y.encodeStateAsUpdate(
				other,
				whole ? undefined : Y.encodeStateVector(doc),
			);
			early.receive("n", update);
			Y.applyUpdate(doc, update, "remote");
			expect(doc.getText("content").toString()).toMatch(now);
			expect(early.mixed("n")).toBeNull();
		});

test("both sides add another empty task, and change nothing else: no copy", () => {
	const { doc, other, early, put, send } = pair();
	put(doc, "two", "- [ ] \nmine\n");
	put(other, "three", "- [ ] \ntheirs\n- [ ] \n");
	send(other, doc);
	expect(early.mixed("n")).toBeNull();
});

/** How the other device's updates come in, once both sides have saved. `parts`: one
 *  by one. The server has our edit too in the last three, and its deletions then
 *  include ours: its whole state, what the doc lacks of it, and that with another
 *  change made on top of both. */
const ROUTES = ["at once", "parts", "state", "diff", "on top"] as const;

type Kind = "several" | "plain";

/** Both sides save a list of paragraphs 1 to 3 times (`several`: moved, edited, added,
 *  taken out, put back) or edit a line of their own once. More runs: `RUNS=20000`. */
function saves(seed: number, route: (typeof ROUTES)[number], kind: Kind, weAreFirst: boolean) {
	const r = mulberry32(seed * 7919);
	const upTo = (n: number) => Math.floor(r() * n);
	const word = () => ["ocean", "zipper", "candle", "ladder"][upTo(4)];
	const base = Array.from({ length: 4 + upTo(3) }, (_, i) => `- p${i} ${word()} ${word()}`);
	const gap = upTo(2) ? "\n" : "\n\n";
	const textOf = (l: string[]) => `${l.join(gap)}\n`;
	const change = (line: string, tag: string, how: number) =>
		[line.replace(/ocean|zipper|candle|ladder/, tag), `${line} <${tag}>`, `<${tag}> ${line}`][
			how
		] as string;
	const edits = (side: "A" | "B"): string[] => {
		const past = [[...base]];
		if (kind === "plain") {
			const at = upTo(2) + (side === "A" ? 0 : 2);
			return [textOf(base.map((l, i) => (i === at ? change(l, side, upTo(3)) : l)))];
		}
		for (let n = 1 + upTo(3); n > 0; n--) {
			let l = [...(past[past.length - 1] as string[])];
			const [at, to, what] = [upTo(l.length), upTo(l.length), upTo(6)];
			if (what === 0) l.splice(to, 0, ...l.splice(at, 1));
			else if (what === 1) l.splice(at, 0, `- new ${side}${n}`);
			else if (what === 2 && l.length > 1) l.splice(at, 1);
			else if (what === 3) l = [...(past[upTo(past.length)] as string[])];
			else if (l.length) l[at] = change(l[at] as string, side + n, what === 4 ? 0 : 1);
			past.push(l);
		}
		return past.slice(1).map(textOf);
	};
	const [ours, others] = [edits("A"), edits("B")];

	const [doc, other, server] = [new Y.Doc(), new Y.Doc(), new Y.Doc()];
	// Where both typed at one place, Yjs orders the two by client id.
	[doc.clientID, other.clientID, server.clientID] = [weAreFirst ? 1 : 3, 2, 4];
	const save = (d: Y.Doc, t: string) => seedContentInto(d, d.getText("content"), t, true);
	save(doc, textOf(base));
	for (const d of [other, server]) Y.applyUpdate(d, Y.encodeStateAsUpdate(doc));
	const early = new EarlyEdits();
	early.start("n", doc);
	doc.on("update", (u: Uint8Array, origin: unknown) =>
		origin === "remote" ? early.took("n", u) : early.add("n", u),
	);
	let mixed = false;
	const receive = (u: Uint8Array) => {
		early.receive("n", u);
		Y.applyUpdate(doc, u, "remote");
		mixed ||= early.mixed("n") !== null;
	};
	const parts: Uint8Array[] = [];
	other.on("update", (u: Uint8Array) => void parts.push(u));
	for (const t of ours) save(doc, t);
	for (const t of others) save(other, t);
	const theirs = other.getText("content").toString();
	const lacks = (from: Y.Doc) => Y.encodeStateAsUpdate(from, Y.encodeStateVector(doc));
	const top = "- on top\n";
	if (route === "at once") receive(lacks(other));
	else if (route === "parts") for (const u of parts.slice()) receive(u);
	else {
		for (const d of [other, doc]) Y.applyUpdate(server, Y.encodeStateAsUpdate(d));
		if (route === "on top") server.getText("content").insert(0, top);
		receive(route === "state" ? Y.encodeStateAsUpdate(server) : lacks(server));
	}
	const now = doc.getText("content").toString().replace(top, "");
	const mine = ours[ours.length - 1] as string;

	// By paragraph, not by the check's own rules: is each line one that a side wrote,
	// or the merge of one, and no paragraph there more often than on either side?
	const lines = (t: string) => t.split("\n").filter((l) => l !== "");
	const bare = (l: string) => l.replace(/ <[AB]\d?>/g, "");
	const merged = mergeSure(textOf(base), mine, theirs);
	const written = new Set([textOf(base), mine, theirs, merged ?? ""].flatMap(lines).map(bare));
	const count = (t: string, p: string) => lines(t).filter((l) => l.includes(p)).length;
	const wrong =
		lines(now).some((l) => !written.has(bare(l))) ||
		base.some(
			(_, i) =>
				count(now, `p${i}`) > Math.max(1, count(mine, `p${i}`), count(theirs, `p${i}`)),
		);
	return { mixed, wrong, right: now === merged, ours, others, now, base: textOf(base) };
}

/** Seeds of mixes that a check let through once, with either side first. */
const FOUND = [355, 610, 937, 1158, 1836, 2226, 4733];

for (const kind of ["several", "plain"] as const)
	for (const route of ROUTES)
		test(`random saves on both sides (${kind}), ${route}: no mix without a copy`, () => {
			const runs = Number(process.env.RUNS ?? 500);
			const sum = { runs: runs + 2 * FOUND.length, kept: 0, wrong: 0, copyOfRight: 0 };
			const failed: string[] = [];
			const all = Array.from({ length: runs }, (_, i) => [i + 1, i % 2 === 0] as const);
			for (const seed of FOUND) all.push([seed, true], [seed, false]);
			for (const [seed, weAreFirst] of all) {
				const o = saves(seed, route, kind, weAreFirst);
				if (o.mixed && o.right) sum.copyOfRight++;
				if (!o.mixed) sum.kept++;
				if (!o.mixed && o.wrong) {
					sum.wrong++;
					failed.push(JSON.stringify({ seed, ...o }));
				}
			}
			if (process.env.RUNS)
				process.stderr.write(`#EARLY ${kind}/${route} ${JSON.stringify(sum)}\n`);
			expect(failed.slice(0, 3)).toEqual([]);
			if (kind === "plain") expect(sum.kept).toBe(sum.runs);
		}, 600_000);
