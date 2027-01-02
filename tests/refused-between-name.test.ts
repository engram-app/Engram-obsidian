/**
 * Two notes trade names offline, so one first takes a name in between on the server.
 * Refused for good, that name was asked for again at every queue tick, without end and
 * without a word to the user (#1001).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __noticeCapture } from "obsidian";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const ONE = "# One\n\nBook the train.\n";
const TWO = "# Two\n\nPack the bags.\n";
let runs = 0;
let open: { end: () => Promise<void> } | null = null;
beforeEach(() => {
	__noticeCapture.notices.length = 0;
});
afterEach(async () => {
	await open?.end();
	open = null;
});

const notices = () => __noticeCapture.notices.map((n) => String(n.message)).sort();
const taken = (path: string) => `A note with that name already exists: ${path}`;

/** Two notes trade names offline, then the device joins. `answer`: what the server says
 *  to the name in between, an error's text or null to take it. */
async function traded(
	answer: (between: string) => string | null,
	a = "a.md",
	b = "b.md",
	before: (engine: any) => void = () => {},
) {
	const server = makeServer(`between${++runs}`, { [a]: ONE, [b]: TWO });
	const d = await movingDevice(server, () => 1);
	open = d;
	const asked: string[] = [];
	const send = d.engine.crdtCreate;
	d.engine.crdtCreate = async (...args: any[]) => {
		if (!args[1].includes("(moving")) return send(...args);
		asked.push(args[1]);
		const error = answer(args[1]);
		if (error) throw new Error(error);
		return send(...args);
	};
	before(d.engine);
	await d.connect(false);
	for (const [from, to] of [
		[a, "x.md"],
		[b, a],
		["x.md", b],
	] as const) {
		d.rename(from, to);
		await waitFor(() => d.engine.crdtHasPendingOp(d.map.get(to)), `${to} is queued`);
		await waitFor(() => d.engine.pushing.size === 0, "its push is over");
	}
	await d.connect(true);
	const issues = () => d.engine.issues.all().map((i: any) => `${i.category} ${i.path}`);
	const onServer = () =>
		Object.fromEntries([...server.notes.values()].map((n) => [n.path, server.text(n)]));
	/** The checks and queue ticks of a device that stays connected. */
	const goesOn = async (times = 4) => {
		for (let n = 0; n < times; n++) {
			await tick(20);
			await d.settled();
			await d.catchUp();
		}
	};
	return { server, d, asked, issues, onServer, goesOn };
}

const refusal = (reason: string) => `request failed: ${JSON.stringify({ reason })}`;
const STUCK = ["name_taken a.md", "name_taken b.md"];

for (const reason of ["id_conflict", "bad_doc_id"])
	test(`the name in between is refused for good (${reason}): asked once, both notes show as name taken`, async () => {
		const { d, asked, issues, onServer, goesOn } = await traded(() => refusal(reason));
		await goesOn(6);

		expect(asked.length).toBe(1);
		expect(issues().sort()).toEqual(STUCK);
		expect(notices()).toEqual([taken("a.md"), taken("b.md")]);
		expect(Object.fromEntries(d.disk)).toEqual({ "b.md": ONE, "a.md": TWO });
		expect(onServer()).toEqual({ "a.md": ONE, "b.md": TWO });
	});

test("the push of the last rename runs only once both are stuck: the files keep their new names", async () => {
	let late: Promise<unknown> | undefined;
	const { d, asked, issues, goesOn } = await traded(
		() => refusal("id_conflict"),
		"a.md",
		"b.md",
		(engine) => {
			const push = engine.pushFile.bind(engine);
			engine.pushFile = (file: { path: string }, ...args: unknown[]) => {
				if (late || file.path !== "b.md") return push(file, ...args);
				late = waitFor(() => engine.issues.all().length === 2, "both are stuck").then(() =>
					push(file, ...args),
				);
				return late;
			};
		},
	);
	await late;
	await goesOn();
	expect(Object.fromEntries(d.disk)).toEqual({ "b.md": ONE, "a.md": TWO });
	expect(issues().sort()).toEqual(STUCK);
	expect(asked.length).toBe(1);
});

test("stuck, then one of them renamed: both get their names at once, with what was typed meanwhile", async () => {
	const { d, asked, issues, onServer, goesOn } = await traded(() => refusal("id_conflict"));
	await goesOn();
	d.save("b.md", `${ONE}\nAnd a seat.\n`);
	d.save("a.md", `${TWO}\nAnd shoes.\n`);
	await goesOn();
	expect(issues().sort()).toEqual(STUCK);

	d.rename("b.md", "c.md");
	const want = { "c.md": `${ONE}\nAnd a seat.\n`, "a.md": `${TWO}\nAnd shoes.\n` };
	await waitFor(
		() => Object.keys(onServer()).sort().join() === "a.md,c.md",
		"both new names on the server, without another check",
	);
	await goesOn();
	expect(issues()).toEqual([]);
	expect(Object.fromEntries(d.disk)).toEqual(want);
	expect(onServer()).toEqual(want);
	expect(asked.length).toBeLessThanOrEqual(2);
});

test("stuck, then quit and started again: still stuck, and a rename still ends it", async () => {
	const first = await traded(() => refusal("id_conflict"));
	await first.goesOn();
	const issues = first.d.engine.issues.serialize();
	const d = await first.d.restart(false);
	open = d;
	for (const issue of issues) d.engine.issues.record(issue);
	await d.startupCheck();
	await d.connect(true);
	await d.settled();
	expect(Object.fromEntries(d.disk)).toEqual({ "b.md": ONE, "a.md": TWO });

	d.rename("a.md", "c.md");
	await waitFor(
		() => Object.keys(first.onServer()).sort().join() === "b.md,c.md",
		"both new names on the server",
	);
	await waitFor(() => d.engine.issues.all().length === 0, "no issue is left");
	expect(first.onServer()).toEqual({ "b.md": ONE, "c.md": TWO });
	expect(Object.fromEntries(d.disk)).toEqual({ "b.md": ONE, "c.md": TWO });
});

test("stuck, and the name in between is free later: the next full sync ends the trade", async () => {
	let answer: string | null = refusal("id_conflict");
	const { d, asked, issues, onServer, goesOn } = await traded(() => answer);
	await goesOn();
	await d.engine.recheckNameTaken();
	await waitFor(() => asked.length === 2, "asked once more");
	await goesOn();
	expect(asked.length).toBe(2);
	expect(issues().sort()).toEqual(STUCK);
	expect(notices().length).toBe(2);

	answer = null;
	await d.engine.recheckNameTaken();
	await goesOn();
	expect(issues()).toEqual([]);
	expect(onServer()).toEqual({ "b.md": ONE, "a.md": TWO });
	expect(Object.fromEntries(d.disk)).toEqual({ "b.md": ONE, "a.md": TWO });
});

for (const error of [
	"timeout",
	"not joined",
	refusal("rate_limited"),
	refusal("create_failed"),
	refusal("notes_cap_reached"),
])
	test(`the name in between fails for now (${error}): asked again until it works, no word to the user`, async () => {
		let fails = 3;
		const { d, asked, issues, onServer, goesOn } = await traded(() =>
			fails-- > 0 ? error : null,
		);
		await goesOn(8);
		expect(asked.length).toBe(4);
		expect(issues()).toEqual([]);
		expect(notices()).toEqual([]);
		expect(onServer()).toEqual({ "b.md": ONE, "a.md": TWO });
		expect(Object.fromEntries(d.disk)).toEqual({ "b.md": ONE, "a.md": TWO });
	});

test("one of them was deleted elsewhere: the other gets its name, and nothing shows as taken", async () => {
	let gone = () => {};
	const { server, d, asked, issues, goesOn } = await traded(() => {
		gone();
		return refusal("recently_deleted");
	});
	gone = () => {
		const note = [...server.notes.values()].find((n) => asked[0]?.includes(n.id.slice(-6)));
		if (note && !note.deleted) server.remove(note, true);
	};
	await goesOn(6);
	expect(issues()).toEqual([]);
	const left = [...server.notes.values()].filter((n) => !n.deleted);
	expect(left.length).toBe(1);
	expect(Object.fromEntries(d.disk)).toEqual(
		Object.fromEntries(left.map((n) => [n.path, server.text(n)])),
	);
});

for (const [what, letter] of [
	["letters", "n"],
	["emoji", "\u{1F682}"],
] as const)
	test(`a long name of ${what}: the name in between still fits a file name, with its extension`, async () => {
		const long = (end: string) =>
			`dir/${letter.repeat(240 / Buffer.byteLength(letter))}${end}.md`;
		const [a, b] = [long("1"), long("2")];
		const { d, asked, issues, onServer, goesOn } = await traded(
			(between) => {
				const name = between.slice("dir/".length);
				return Buffer.byteLength(name) > 255 ? refusal("bad_doc_id") : null;
			},
			a,
			b,
		);
		await goesOn();
		expect(asked.length).toBe(1);
		expect(asked[0]).toMatch(/^dir\/[^/\uFFFD]+ \(moving [^()]{6}\)\.md$/);
		expect(asked[0]?.isWellFormed()).toBe(true);
		expect(issues()).toEqual([]);
		expect(onServer()).toEqual({ [b]: ONE, [a]: TWO });
		expect(Object.fromEntries(d.disk)).toEqual({ [b]: ONE, [a]: TWO });
	});

for (const how of ["live", "while offline"])
	test(`stuck for minutes, then both are edited elsewhere (${how}): each file keeps its note's text`, async () => {
		const { server, d, issues, onServer, goesOn } = await traded(() => refusal("id_conflict"));
		await goesOn();
		// Past the time after which news of an old name counts again.
		for (const move of d.engine.pendingLocalMoves.values()) move.at -= 200_000;
		if (how !== "live") await d.connect(false);
		for (const note of server.notes.values()) server.edit(note, 2, " <THEIRS>");
		if (how !== "live") await d.connect(true);
		await goesOn();
		const [one, two] = [ONE, TWO].map((text) => text.replace(/\n$/, " <THEIRS>\n"));
		expect(Object.fromEntries(d.disk)).toEqual({ "b.md": one, "a.md": two });
		expect(onServer()).toEqual({ "a.md": one, "b.md": two });
		expect(issues().sort()).toEqual(STUCK);
	});

for (const [edited, dismissed] of [
	[0, ["b.md"]],
	[1, ["a.md"]],
	[0, ["a.md", "b.md"]],
] as const)
	test(`stuck, dismissed (${dismissed}), then offline for minutes while note ${edited} is edited elsewhere: no text is lost`, async () => {
		const { server, d, onServer, goesOn } = await traded(() => refusal("id_conflict"));
		await goesOn();
		for (const path of dismissed) d.engine.issues.clear(path); // Sync Center "Dismiss"
		await d.connect(false);
		for (const move of d.engine.pendingLocalMoves.values()) move.at -= 200_000;
		server.edit([...server.notes.values()][edited] as any, 2, " <THEIRS>");
		await d.connect(true);
		await goesOn();
		const [one, two] = [ONE, TWO].map((text, n) =>
			n === edited ? text.replace(/\n$/, " <THEIRS>\n") : text,
		);
		expect(onServer()).toEqual({ "a.md": one, "b.md": two });
		expect(Object.fromEntries(d.disk)).toEqual({ "b.md": one, "a.md": two });
	});
