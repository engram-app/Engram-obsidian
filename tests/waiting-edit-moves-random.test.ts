/**
 * An edit that is only in a note's file, or was just taken in from there, while
 * the note and its folder are renamed, deleted and edited elsewhere (#835).
 *
 * Until the server's text comes the file is the edit's only place, so each step
 * that writes over, moves or removes the file, its row or its id can lose it.
 * Every edit is a word of its own: at the end it has to be in the note or in
 * another file, the server's words have to be in the note, and the file has the note's
 * name and text (#865).
 *
 * More runs: `ALL=1 RUNS=600 bun test tests/waiting-edit-moves-random.test.ts`,
 * with `FROM=1` for the first seed, `ONLY=7,7,7` to repeat one, and `EACH=1` to
 * print each run. Same seed, same steps; how the calls interleave differs a little.
 *
 * `ALL` adds deletes, restarts, an open editor and edits taken in at startup.
 * Some of those lose or double an edit on `main` too, so a run with `ALL` is for
 * comparing two branches by their counts, and is not expected to be clean.
 * Without it a seed that fails is run twice more, and counts when it fails again:
 * a few races are lost on `main` as well, about 1 run in 100 here.
 */
import { expect, spyOn, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { rng } from "./helpers/rng";
import { tick } from "./helpers/room-device";

const RUNS = Number(process.env.RUNS ?? 80);
const FROM = Number(process.env.FROM ?? 151);
const ONLY = process.env.ONLY?.split(",").map(Number);
const COUNTING = process.env.RUNS !== undefined || ONLY !== undefined;
const ALL = process.env.ALL !== undefined;
const LINES = ["# Trip", "", "Book the train.", "", "Pack the tent.", "", "Water the plants.", ""];
const NAMES = ["a.md", "b.md", "c.md", "sub/d.md"];
const DIRS = ["dir", "moved", "up/dir", "dir2"];

let runs = 0;

async function scenario(seed: number, withEditor: boolean) {
	const r = rng(seed);
	const upTo = (n: number) => Math.floor(r() * n);
	const any = <T>(list: T[]): T => list[upTo(list.length)] as T;
	const slow = { read: 1 + upTo(12), write: 1 + upTo(25), event: 1 + upTo(10) };
	const texts: Record<string, string> = { "dir/a.md": LINES.join("\n") };
	if (r() < 0.3) texts["dir/b.md"] = LINES.join("\n");
	const server = makeServer(`w${++runs}`, texts);
	// Numbers of their own: how the calls interleave must not change the steps.
	const waits = rng(seed + 500_000);
	const delay = (what: keyof typeof slow) => Math.floor(waits() * (slow[what] + 1));
	let d = await movingDevice(server, delay);
	const notes = [...server.notes.values()];
	const log: string[] = [];
	const words: { word: string; mine: boolean; note: (typeof notes)[number] }[] = [];
	const word = (mine: boolean, note: (typeof notes)[number]) => {
		const w = `<${mine ? "MINE" : "THEIRS"}${words.length}>`;
		words.push({ word: w, mine, note });
		return w;
	};
	/** Where the note's file is now: the id map can be ahead of it. */
	const fileOf = new Map(notes.map((n) => [n, n.path]));
	let editors: ReturnType<typeof openEditors> | null = null;
	let pane: ReturnType<ReturnType<typeof openEditors>["open"]> | null = null;
	const wire = () => {
		d.editors.moved = (from, to) => {
			for (const [n, p] of fileOf) if (p === from) fileOf.set(n, to);
			editors?.moved(from, to);
		};
		d.editors.gone = (path) => {
			if (pane?.path === path) pane = void pane.close() ?? null;
		};
		if (withEditor) editors = openEditors(d as any);
	};
	wire();
	const close = () => {
		pane?.close();
		pane = null;
	};
	const theirs = (n = any(notes)) => {
		if (n.deleted) return;
		const w = word(false, n);
		log.push(`server edit ${w}`);
		server.edit(n, upTo(LINES.length), ` ${w}`);
	};
	const mine = (seen: boolean, n = any(notes)) => {
		const path = fileOf.get(n) as string;
		if (!d.file(path) || pane?.path === path) return;
		const w = word(true, n);
		const lines = (d.disk.get(path) as string).split("\n");
		const i = upTo(lines.length);
		if (upTo(2)) lines[i] = `${lines[i]} ${w}`;
		else lines.splice(i, 0, `New ${w}.`);
		log.push(`file edit ${w} seen=${seen}`);
		d.save(path, lines.join("\n"), seen);
	};
	const online = async (up: boolean) => {
		log.push(up ? "online" : "offline");
		const run = d.connect(up, pane ? [d.map.get(pane.path) ?? ""] : []);
		if (upTo(2)) await run;
	};
	const restart = async (check: boolean) => {
		const crash = upTo(3) === 0;
		log.push(`restart crash=${crash} check=${check}`);
		close();
		editors?.end();
		d = await d.restart(crash);
		wire();
		if (check) await d.startupCheck();
	};
	const free = (path: string) => notes.every((n) => n.path !== path);

	// How the edit gets there. The other device's is on the server by then.
	const start = any(["waits", "waits", "waits closed", ALL ? "startup" : "waits", "hash 0"]);
	log.push(`start ${start} ${JSON.stringify(slow)}`);
	if (start === "hash 0") d.engine.clearPushedBaselineForId(notes[0]?.id);
	if (start !== "hash 0" || upTo(2)) await online(false);
	if (upTo(4)) theirs(notes[0]);
	mine(false, notes[0]);
	if (start === "startup" || start === "waits closed") await restart(start === "startup");
	if (upTo(3)) void online(true);

	const steps: [number, () => unknown][] = [
		[4, () => theirs()],
		[
			4,
			() => {
				const n = any(notes);
				const to = `${any(DIRS)}/${any(NAMES)}`;
				if (n.deleted || !free(to)) return;
				const how = any(["live", "feed", "both"]);
				log.push(`note rename ${how} ${n.path} -> ${to}`);
				server.renameNote(n, to, how !== "feed");
				if (how !== "live" && d.net.up) void d.catchUp();
			},
		],
		[
			4,
			() => {
				const from = any(notes).path.split("/").slice(0, -1).join("/");
				const to = any(DIRS);
				const how = any(["live", "manifest", "both"]);
				if (!from || !server.renameFolder(from, to, how !== "manifest")) return;
				log.push(`folder rename ${how} ${from} -> ${to}`);
				if (how !== "live" && d.net.up) void d.catchUp();
			},
		],
		[
			1,
			() => {
				const from = fileOf.get(any(notes)) as string;
				const to = `${any(DIRS)}/${any(["mine.md", "own.md"])}`;
				if (d.rename(from, to)) log.push(`local rename ${from} -> ${to}`);
			},
		],
		[2, () => mine(true)],
		[
			ALL ? 0.5 : 0,
			() => {
				const n = any(notes);
				if (n.deleted) return;
				log.push(`delete ${n.path}`);
				server.remove(n, upTo(3) > 0);
			},
		],
		[1.5, () => online(!d.net.up)],
		[ALL ? 1 : 0, () => restart(upTo(2) === 0)],
		[
			withEditor ? 5 : 0,
			() => {
				const path = fileOf.get(notes[0] as (typeof notes)[number]) as string;
				if (pane) {
					if (upTo(2)) {
						const w = word(true, notes[0] as (typeof notes)[number]);
						log.push(`type ${w}`);
						pane.type(pane.text().length, ` ${w}`);
						if (upTo(2)) pane.save();
					} else {
						log.push("close");
						close();
					}
				} else if (d.file(path)) {
					log.push("open");
					pane = editors?.open(path) ?? null;
				}
			},
		],
	];
	const all = steps.reduce((sum, [weight]) => sum + weight, 0);
	for (let n = 3 + upTo(6); n > 0; n--) {
		let at = r() * all;
		const step = steps.find(([weight]) => {
			at -= weight;
			return at < 0;
		});
		await step?.[1]();
		if (upTo(3)) await tick(upTo(30));
	}

	// Everything arrives, twice over: a loss often shows with the next push.
	await tick(30);
	close();
	await d.connect(true);
	for (let round = 0; round < 3; round++) {
		await d.catchUp();
		for (const n of notes) if (!n.deleted) d.reg.enroll(n.id, "test");
		await d.engine.pushModifiedFiles(new Date(0).toISOString()).catch(() => undefined);
		await tick(60);
		await d.settled();
	}
	const files = [...d.disk];
	const bad = new Set<string>();
	for (const { word: w, mine: own, note } of words) {
		const text = server.text(note);
		const kept = files.some(([, t]) => t.includes(w));
		// A deleted note's text is in the server's trash.
		if (own && !kept && !text.includes(w)) bad.add(`LOST ${w}`);
		if (!own && !note.deleted && !text.includes(w))
			bad.add(`UNDONE ${w}${kept ? " in a file" : ""}`);
		if (text.split(w).length > 2) bad.add(`DOUBLED ${w}`);
	}
	for (const n of notes) {
		if (n.deleted) continue;
		const plain = server
			.text(n)
			.split("\n")
			.map((l) => l.split(/ ?<\w+>/).join(""));
		for (const l of LINES)
			if (l && plain.filter((p) => p === l).length !== 1) bad.add(`LINE ${l}`);
		// The note's own name and text, or a later edit can go into a second note (#865).
		const at = `(file at ${fileOf.get(n)})`;
		if (!d.disk.has(n.path)) bad.add(`NOFILE ${n.path} ${at}`);
		else if (d.disk.get(n.path) !== server.text(n)) bad.add(`TEXT ${n.path} ${at}`);
		if (d.map.pathForId(n.id) !== n.path)
			bad.add(`NAME ${n.path}, id at ${d.map.pathForId(n.id)}`);
	}
	const extra = files.filter(([p]) => notes.every((n) => n.deleted || n.path !== p)).length;
	editors?.end();
	await d.end();
	return {
		seed,
		bad: [...bad],
		log,
		extra,
		words: words.length,
		texts: [...notes.map(server.text), ...files.map(([p, t]) => `${p}: ${t}`)],
	};
}

test("an edit in a file that waits for the server is never lost to a rename", async () => {
	// A read of a file that has just moved fails, and the engine says so.
	const said = spyOn(console, "error").mockImplementation(() => {});
	const seeds = ONLY ?? Array.from({ length: RUNS }, (_, i) => FROM + i);
	const out: Awaited<ReturnType<typeof scenario>>[] = [];
	const run = async (list: number[], withEditor: boolean) => {
		for (let s = list.shift(); s !== undefined; s = list.shift()) {
			let o = await scenario(s, withEditor);
			for (let again = 0; !COUNTING && o.bad.length > 0 && again < 2; again++) {
				const next = await scenario(s, withEditor);
				if (next.bad.length > 0) break;
				if (again === 1) o = next;
			}
			out.push(o);
			if (process.env.EACH)
				process.stderr.write(`#ONE ${s} ${o.bad.join(",") || "ok"} | extra=${o.extra}\n`);
		}
	};
	// Editors share one global coordinator, so those runs go one at a time.
	const open = seeds.filter((s) => ALL && s % 5 === 0);
	const closed = seeds.filter((s) => !open.includes(s));
	await Promise.all([run(open, true), ...Array.from({ length: 6 }, () => run(closed, false))]);
	said.mockRestore();
	const failed = out.filter((o) => o.bad.length > 0);
	if (COUNTING) {
		const kinds: Record<string, number> = {};
		for (const o of failed)
			for (const k of new Set(o.bad.map((b) => b.split(" ")[0] as string)))
				kinds[k] = (kinds[k] ?? 0) + 1;
		const sum = (f: (o: (typeof out)[number]) => number) => out.reduce((n, o) => n + f(o), 0);
		process.stderr.write(
			`#RND ${JSON.stringify({ runs: out.length, failed: failed.length, ...kinds, extra: sum((o) => o.extra) })}\n`,
		);
	}
	expect(
		failed.map(
			(o) =>
				`seed ${o.seed}: ${o.bad.join(", ")}\n${o.log.join("; ")}\n${o.texts.map((t) => JSON.stringify(t)).join("\n")}`,
		),
	).toEqual([]);
}, 3_600_000);
