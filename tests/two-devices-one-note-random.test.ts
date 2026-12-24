/**
 * Two devices edit one closed note at random, on and off line (#835).
 *
 * Every edit adds a word of its own, so each one can be found again: once in
 * the note, or in a conflict copy when the two edits had no order. The other
 * device's edit reaches a device as an update, as a catch-up row, or both, in
 * either order; the row used to turn the edit into a copy, once per row.
 *
 * More runs: `RUNS=500 FROM=1 bun test tests/two-devices-one-note-random.test.ts`,
 * with `SLOW=20` for file reads of 20 ms, `COLD=1` for docs that are only on disk
 * at the start, as after Obsidian opened.
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { merge3 } from "../src/crdt/lca-merge";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const LINES = ["# Title", "first line", "second line", "third line"];
const BASE = `${LINES.join("\n")}\n`;
const RUNS = Number(process.env.RUNS ?? 25);
const FROM = Number(process.env.FROM ?? 1);
const readMs = Number(process.env.SLOW ?? 0);

const cold = process.env.COLD === "1";

type Device = Awaited<ReturnType<typeof device>>;

/** mulberry32 */
function rng(seed: number) {
	let a = seed * 7919;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const times = (text: string, word: string) => text.split(word).length - 1;
const copiesOf = (d: Device) => [...d.disk].filter(([p]) => p !== PATH).map(([, t]) => t);

async function scenario(seed: number) {
	const r = rng(seed);
	const upTo = (n: number) => Math.floor(r() * n);
	const a = await device(BASE, { discovered: r() < 0.3, readMs });
	const b = await device(BASE, { discovered: r() < 0.3, readMs, peer: a });
	const devices = [a, b];
	if (cold) for (const d of devices) await d.reg.destroyAll();
	const up = new Map(devices.map((d) => [d, true]));
	const log: string[] = [];
	const words: string[] = [];
	let seq = 1;

	// The server sends each update to every device that is online, late or not.
	a.server.on("update", (update: Uint8Array) => {
		for (const d of devices) {
			const late = upTo(4) === 0 ? 30 : upTo(4);
			setTimeout(() => {
				if (up.get(d)) void d.engine.applyPushedNoteUpdate(d.id, update, "h");
			}, late);
		}
	});
	const row = async (d: Device) => {
		if (up.get(d)) await d.row(d.text(), `s${seq}`, seq);
	};
	const online = async (d: Device) => {
		up.set(d, true);
		d.connect(true);
		const news = r() < 0.6;
		if (news) await row(d);
		// The end of a complete catch-up.
		if (news) d.reg.markCaughtUp?.((id: string) => d.engine.serverChanged(id));
		await d.engine.flushQueue();
	};

	for (let step = 0; step < 10; step++) {
		const d = devices[upTo(2)] as Device;
		const name = d === a ? "A" : "B";
		const what = r();
		if (what < 0.55) {
			const word = `<${name}${step}>`;
			const lines = (d.disk.get(PATH) ?? "").split("\n");
			const at = upTo(lines.length);
			const how = upTo(3);
			if (how === 0) lines.splice(at, 0, word);
			else if (how === 1) lines[at] = `${lines[at]}${word}`;
			else lines[at] = `${word}${lines[at]}`;
			words.push(word);
			log.push(`${name} edits ${word} line ${at} how ${how}`);
			await d.save(PATH, lines.join("\n"));
		} else if (what < 0.75) {
			seq++;
			log.push(`row ${seq} to ${name}`);
			await row(d);
		} else if (up.get(d)) {
			log.push(`${name} offline`);
			up.set(d, false);
			d.connect(false);
		} else {
			log.push(`${name} online`);
			await online(d);
		}
		await tick(upTo(3) === 0 ? 25 : upTo(5));
	}
	for (let round = 0; round < 3; round++) {
		for (const d of devices) {
			await online(d);
			d.reg.enroll(d.id, "test");
			await d.engine.pushModifiedFiles(new Date(0).toISOString());
		}
		await tick(60);
		seq++;
		for (const d of devices) await row(d);
		await tick(60);
	}

	const text = a.text();
	const copies = devices.map(copiesOf);
	const bad: string[] = [];
	for (const [i, d] of devices.entries())
		if (d.disk.get(PATH) !== text) bad.push(`DIFFERS ${i === 0 ? "A" : "B"}`);
	for (const word of words) {
		if (times(text, word) > 1) bad.push(`DOUBLED ${word}`);
		if (times(text, word) === 0 && !copies.flat().some((c) => c.includes(word)))
			bad.push(`LOST ${word}`);
	}
	for (const line of LINES) if (times(text, line) !== 1) bad.push(`BASE ${line}`);
	for (const list of copies) if (new Set(list).size !== list.length) bad.push("SAMECOPY");
	const onlyInCopy = words.filter((w) => times(text, w) === 0).length;
	for (const d of devices) await d.reg.destroyAll();
	return { bad, log, text, copies: copies.flat(), onlyInCopy, edits: words.length };
}

test("no edit is lost or doubled, and no text is copied twice", async () => {
	const failed: string[] = [];
	const sum = { edits: 0, copies: 0, onlyInCopy: 0 };
	const kinds: Record<string, number> = {};
	for (let seed = FROM; seed < FROM + RUNS; seed++) {
		const o = await scenario(seed);
		sum.edits += o.edits;
		sum.copies += o.copies.length;
		sum.onlyInCopy += o.onlyInCopy;
		for (const k of new Set(o.bad.map((x) => x.split(" ")[0] as string)))
			kinds[k] = (kinds[k] ?? 0) + 1;
		if (o.bad.length)
			failed.push(
				`seed ${seed}: ${o.bad.join(", ")} | ${o.log.join("; ")} | ${JSON.stringify(o.text)} | ${JSON.stringify(o.copies)}`,
			);
		if (process.env.EACH)
			process.stderr.write(
				`#ONE ${seed} ${o.bad.join(",") || "ok"} copies=${o.copies.length} only=${o.onlyInCopy}\n`,
			);
	}
	if (process.env.RUNS)
		process.stderr.write(
			`#RND ${JSON.stringify({ RUNS, failed: failed.length, kinds, ...sum })}\n`,
		);
	expect(failed).toEqual([]);
}, 600_000);

/** What the offline device did with its file's edit before the server's news.
 *  `none`: nothing. `check`: Obsidian started, and the startup check took it into
 *  the doc. `push`: that, and the startup push, which records it as synced. */
type Start = "none" | "check" | "push";
interface Variant {
	start: Start;
	/** What brings the other device's edit first. */
	first: "row" | "update";
	/** Open the note in an editor for a while, and type in it or not. */
	open: boolean;
	/** `one` save per side. `several`: each side also takes lines out, puts them
	 *  back and goes back to an older text. `hash 0`: the server answered that it
	 *  does not know the note, so no text is recorded for the file. `plain`: one
	 *  edit per side, on different lines. */
	kind: "one" | "several" | "hash 0" | "plain";
	/** Obsidian closes and opens again before the first news. */
	restart?: true;
}

/** Both devices move, swap and edit paragraphs of one note, one of them offline.
 *  More runs: `MOVES=300`; one variant: `ONLY=check/row/closed`. */
async function moves(seed: number, how: Variant) {
	const r = rng(seed + 100_000);
	const upTo = (n: number) => Math.floor(r() * n);
	const word = () => ["ocean", "zipper", "candle", "ladder", "summer", "needle"][upTo(6)];
	const gap = upTo(2) === 0 ? "\n" : "\n\n";
	const base = Array.from({ length: 4 + upTo(4) }, (_, i) => `- p${i} ${word()} ${word()}`);
	const change = (tag: string) => {
		const list = [...base];
		for (let n = 1 + upTo(3); n > 0; n--) {
			const [at, to, what] = [upTo(list.length), upTo(list.length), upTo(4)];
			if (what < 2) list.splice(to, 0, ...list.splice(at, 1));
			else if (what === 2) [list[at], list[to]] = [list[to] as string, list[at] as string];
			else list[at] = `${list[at]} <${tag}${n}>`;
		}
		return `${list.join(gap)}\n`;
	};
	const text = `${base.join(gap)}\n`;
	const edited = (tag: string): string => {
		const t = change(tag);
		return t === text ? edited(tag) : t;
	};
	/** Texts saved one after another. The last may be the first again. */
	const several = (tag: string): string[] => {
		const past = [[...base]];
		for (let n = 2 + upTo(3); n > 0; n--) {
			const list = [...(past[past.length - 1] as string[])];
			const [at, to, what] = [upTo(list.length), upTo(list.length), upTo(6)];
			if (what === 0) list.splice(to, 0, ...list.splice(at, 1));
			else if (what === 1) list[at] = `${list[at]} <${tag}${n}>`;
			else if (what === 2 && list.length > 2) list.splice(at, 1);
			else if (what === 3) list[at] = "";
			else list.splice(0, list.length, ...(past[upTo(past.length)] as string[]));
			past.push(list);
		}
		return past.slice(1).map((l) => `${l.join(gap)}\n`);
	};
	const plain = (tag: string, at: number): string => {
		const list = [...base];
		const line = list[at] as string;
		list[at] = [`${line} <${tag}1>`, `${line} ${tag}`, line.replace(/\w+$/, tag)][
			upTo(3)
		] as string;
		return `${list.join(gap)}\n`;
	};
	const savesOf = (tag: string): string[] => {
		if (how.kind === "several") return several(tag);
		if (how.kind === "plain") return [plain(tag, upTo(2) + (tag === "A" ? 0 : 2))];
		return [edited(tag)];
	};
	const [saves, others] = [savesOf("A"), savesOf("B")];
	const [mine, theirs] = [saves[saves.length - 1] as string, others[others.length - 1] as string];
	const a = await device(text, { readMs });
	const b = await device(text, { readMs, peer: a });
	if (seed % 2 === 0) for (const d of [a, b]) await d.reg.destroyAll(); // docs only on disk
	if (how.kind === "hash 0") {
		(a.app.vault.getFileByPath(PATH) as any).stat = { ctime: 1, mtime: 1, size: 1 };
		a.engine.clearPushedBaselineForId(a.id);
	}
	a.connect(false);
	b.connect(true);
	// Only a device whose startup is through saves again.
	const early = how.start === "push" ? (saves[0] as string) : mine;
	a.disk.set(PATH, early);
	const parts: Uint8Array[] = [];
	const part = (u: Uint8Array) => void parts.push(u);
	a.server.on("update", part);
	for (const t of others) {
		await b.save(PATH, t);
		await waitFor(() => a.text() === t, "sent by the other device");
	}
	a.server.off("update", part);
	a.server.on("update", (u: Uint8Array) => void b.engine.applyPushedNoteUpdate(b.id, u, "h"));

	// Where the editor opens and closes, among the steps below.
	const [opens, closes] = [upTo(4), upTo(3)];
	const { open, end } = openEditors(a as any);
	let pane: ReturnType<typeof open> | null = null;
	let typed = "";
	const editor = async (step: number) => {
		if (!how.open) return;
		if (step === opens) {
			pane = open(PATH);
			if (upTo(2) === 0) await tick(upTo(12));
			if (upTo(2) === 0) {
				typed = "<typed>";
				pane.type(pane.text().length, typed);
				if (upTo(2) === 0) pane.save();
			}
		}
		if (pane && step === opens + 1 + closes) {
			pane.close();
			pane = null;
		}
		await tick(upTo(3) * 4);
	};

	if (how.start !== "none") await a.startup();
	// Startup's push runs before the socket has joined.
	if (how.start === "push") await a.engine.pushFile(a.app.vault.getFileByPath(PATH), true);
	// Saved while Obsidian runs, still offline.
	if (how.start === "push")
		for (const t of saves.slice(1)) {
			await a.save(PATH, t);
			await tick(25);
		}
	if (how.restart) {
		await a.restart();
		await a.startup();
	}
	await editor(0);
	if (how.first === "update") {
		const whole = how.kind !== "several" || upTo(2) === 0;
		for (const u of whole ? [Y.encodeStateAsUpdate(a.server)] : parts)
			await a.engine.applyPushedNoteUpdate(a.id, u, "h");
		await editor(1);
	}
	await a.row(theirs, "s2", 2);
	const last = how.first === "update" ? 2 : 1;
	await editor(last);
	a.connect(true);
	a.reg.enroll(a.id, "test");
	for (let step = last + 1; step <= 6; step++) await editor(step);
	// The end of a catch-up, for an edit no row or update led to.
	if (how.kind === "several") await a.engine.pushModifiedFiles(new Date(0).toISOString());
	pane = null;
	// A run that never settles is judged as it is, and fails.
	await waitFor(
		() => a.disk.get(PATH) === a.text() && b.disk.get(PATH) === a.text(),
		"settled",
	).catch(() => {});
	await tick(40 + readMs * 5);
	end();

	const [got, copies] = [a.disk.get(PATH) as string, copiesOf(a)];
	// Typing goes on top of the merge, wherever the last line went.
	const plainOf = (t: string) => t.replaceAll("<typed>", "");
	const want = merge3(text, mine, theirs);
	const linesOf = (t: string) => plainOf(t).split("\n");
	// A copy made after a first part of their edit came in has that part too.
	const changed = linesOf(mine).filter((l) => ![text, got].some((t) => linesOf(t).includes(l)));
	const kept = copies.some((c) =>
		how.kind === "several" ? changed.every((l) => linesOf(c).includes(l)) : plainOf(c) === mine,
	);
	const bad: string[] = [];
	if (got !== a.text() || got !== b.disk.get(PATH)) bad.push("DIFFERS");
	// Words added on both sides to paragraphs that nobody moved: in any order.
	const bare = (t: string) => plainOf(t).replace(/ <\w\d>/g, "");
	const unmoved = [mine, theirs, got].every((t) => bare(t) === text);
	// Several saves arrive in parts, each merged on its own. `merge3` of the last
	// texts is no measure then: every line must be one that a side wrote.
	const written = new Set([text, mine, theirs].flatMap((t) => bare(t).split("\n")));
	const whole =
		how.kind === "several" &&
		bare(got)
			.split("\n")
			.every((l) => written.has(l));
	if (!kept && !unmoved && !whole && !(want.clean && plainOf(got) === want.text))
		bad.push("WRONG");
	if (typed && times([got, ...copies].join("\n"), typed) === 0) bad.push("TYPED");
	if (typed && times(got, typed) > 1) bad.push("TYPED2");
	// Not by `merge3`: each paragraph is there once, with the words added to it.
	if (!kept) {
		const lines = plainOf(got).split("\n");
		const plain = lines.map((l) => l.replace(/ <\w\d>/g, ""));
		for (const p of base) {
			const n = plain.filter((l) => l === p).length;
			if (n === 0 && [mine, theirs].every((t) => bare(t).split("\n").includes(p)))
				bad.push("LOST");
			if (n > 1) bad.push("DOUBLED");
		}
		for (const l of `${mine}${theirs}`.split("\n"))
			for (const w of l.match(/<\w\d>/g) ?? [])
				if (!lines.some((g) => g.includes(w) && g.startsWith(l.slice(0, 5))))
					bad.push("AWAY");
	}
	await a.reg.destroyAll();
	await b.reg.destroyAll();
	return { bad, copies: copies.length, text, mine, theirs, got, all: copies };
}

const nameOf = (v: Variant) =>
	`${v.start}/${v.first}/${v.open ? "open" : "closed"}${v.kind === "one" ? "" : `/${v.kind}`}${v.restart ? "/restart" : ""}`;
const VARIANTS = (["one", "several", "hash 0", "plain"] as const)
	.flatMap((kind) =>
		(["none", "check", "push"] as const).flatMap((start) =>
			(["row", "update"] as const).flatMap((first) =>
				(kind === "plain" ? [false] : [false, true]).map(
					(open): Variant => ({ start, first, open, kind }),
				),
			),
		),
	)
	.flatMap((v): Variant[] => (v.start === "none" || v.open ? [v] : [v, { ...v, restart: true }]))
	.filter((v) => !process.env.ONLY || nameOf(v) === process.env.ONLY);

for (const v of VARIANTS)
	test(`paragraphs moved on both sides, ${nameOf(v)}: the three-way merge, or a copy`, async () => {
		const runs = Number(process.env.MOVES ?? 8);
		const kinds: Record<string, number> = {};
		const failed: string[] = [];
		let copies = 0;
		for (let seed = FROM; seed < FROM + runs; seed++) {
			const o = await moves(seed, v);
			copies += o.copies;
			for (const k of new Set(o.bad)) kinds[k] = (kinds[k] ?? 0) + 1;
			if (v.kind === "plain" && o.copies > 0) o.bad.push("COPY");
			if (o.bad.length) failed.push(`seed ${seed}: ${JSON.stringify(o)}`);
		}
		if (process.env.MOVES)
			process.stderr.write(
				`#MOV ${nameOf(v)} ${JSON.stringify({ runs, wrong: failed.length, kinds, copies })}\n`,
			);
		expect(failed).toEqual([]);
	}, 600_000);
