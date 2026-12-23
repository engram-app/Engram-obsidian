/**
 * Two devices edit one closed note at random, on and off line (#835).
 *
 * Every edit adds a word of its own, so each one can be found again: once in
 * the note, or in a conflict copy when the two edits had no order. The other
 * device's edit reaches a device as an update, as a catch-up row, or both, in
 * either order; the row used to turn the edit into a copy, once per row.
 *
 * More runs: `RUNS=500 FROM=1 bun test tests/two-devices-one-note-random.test.ts`,
 * with `SLOW=20` for file reads of 20 ms.
 */
import { expect, test } from "bun:test";
import { device, PATH, tick } from "./helpers/room-device";

const LINES = ["# Title", "first line", "second line", "third line"];
const BASE = `${LINES.join("\n")}\n`;
const RUNS = Number(process.env.RUNS ?? 25);
const FROM = Number(process.env.FROM ?? 1);
const readMs = Number(process.env.SLOW ?? 0);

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
		if (r() < 0.6) await row(d);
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
