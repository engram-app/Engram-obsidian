import { expect, setDefaultTimeout, test } from "bun:test";
import { encodeUpdateFrame } from "../src/crdt/wire";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { genesisOf, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(60_000);

/** Notes trade names on the server, and the app closes after `stop` of the renames
 *  that takes here. Nothing in memory says any more whose file is where, and by its
 *  path a file that has not moved is the next note's: an edit in it replaced that
 *  note's text on the server (#961). */
const A = "# A\n\nBook the train.\n";
const B = "# B\n\nWater the plants.\n";
const C = "# C\n\nFeed the cat.\n";
const TWO = { a: "c", c: "a" };
const RIGHT = { a: "b", b: "c", c: "a" };
const LEFT = { a: "c", c: "b", b: "a" };
let nr = 0;

/** `next`: per note the name it gets. `at`: where each note's file is at the stop. */
async function stopped(
	next: Record<string, string>,
	stop: number,
	texts: any = { a: A, b: B, c: C },
) {
	const names = Object.keys(next).sort();
	const server = makeServer(
		`trade-restart${++nr}-`,
		Object.fromEntries(names.map((n) => [`dir/${n}.md`, texts[n]])),
	);
	const first: any = await movingDevice(server, () => 1);
	await tick(60);
	const list = [...server.notes.values()] as any[];
	const notes = Object.fromEntries(
		names.map((n) => [n, list.find((x) => x.path === `dir/${n}.md`)]),
	);
	const files = names.map((n) => [n, first.file(`dir/${n}.md`)]);
	const { vault } = first.app;
	const { rename } = vault;
	let began = 0;
	let done = 0;
	vault.rename = async (f: unknown, to: string) => {
		if (began >= stop) return new Promise(() => undefined); // closed from here on
		began++;
		await rename(f, to);
		done++;
	};
	for (const n of names) server.renameNote(notes[n], `tmp/${n}.md`, false);
	for (const n of names) server.renameNote(notes[n], `dir/${next[n]}.md`, false);
	void first.engine.reconcileNoteIdMapFromManifest();
	await waitFor(() => done === stop, "the renames before the close", 5000);
	const at: Record<string, string> = Object.fromEntries(files.map(([n, f]) => [n, f.path]));
	return { server, first, names, notes, at, texts };
}
type Stopped = Awaited<ReturnType<typeof stopped>>;

async function startAgain(d: any) {
	await d.startupCheck();
	await d.connect(true);
	for (let i = 0; i < 4; i++) {
		await d.catchUp();
		await tick(80);
	}
}

/** Every note has its own text, here and on the server, in one file, and no saved row
 *  names an owner any more. */
async function allHome(
	{ server, names, notes, texts }: Stopped,
	d: any,
	edits: Record<string, string> = {},
) {
	const rows = d.engine.exportSyncState();
	await d.end();
	const want = Object.fromEntries(names.map((n) => [notes[n].path, edits[n] ?? texts[n]]));
	expect(Object.fromEntries(names.map((n) => [notes[n].path, server.text(notes[n])]))).toEqual(
		want,
	);
	expect(Object.fromEntries(d.disk)).toEqual(want);
	expect(Object.values(rows).filter((row: any) => "owner" in row)).toEqual([]);
}

for (const when of ["just before the close", "while the app is closed"])
	test(`edit in the file that has not moved, ${when}: it reaches its own note`, async () => {
		const s = await stopped(TWO, 1);
		const still = s.names.find((n) => s.at[n] === `dir/${n}.md`) as string;
		const mine = `${s.texts[still]}MINE\n`;
		if (when.startsWith("just")) s.first.save(s.at[still], mine);
		const d: any = await s.first.restart(false);
		if (!when.startsWith("just")) d.save(s.at[still], mine, false);
		await startAgain(d);
		await allHome(s, d, { [still]: mine });
	});

for (const [way, next] of [
	["one way", RIGHT],
	["the other way", LEFT],
] as const)
	for (const stop of [1, 2, 3])
		for (const edited of ["a", "b", "c"])
			test(`circle ${way}, closed after rename ${stop}, edit in the file of ${edited}`, async () => {
				const s = await stopped(next, stop);
				const mine = `${s.texts[edited]}MINE\n`;
				const d: any = await s.first.restart(false);
				d.save(s.at[edited], mine, false);
				await startAgain(d);
				await allHome(s, d, { [edited]: mine });
			});

for (const [way, next] of [
	["one way", RIGHT],
	["the other way", LEFT],
] as const)
	for (const stop of [1, 2, 3, 4])
		test(`circle ${way}, crash after rename ${stop}, the last records older than the files`, async () => {
			const s = await stopped(next, stop);
			const mine = `${A}MINE\n`;
			const d: any = await s.first.restart("last save");
			d.save(s.at.a, mine, false);
			await startAgain(d);
			await allHome(s, d, { a: mine });
		});

test("three notes with the same text: the edit reaches its own note", async () => {
	const s = await stopped(RIGHT, 1, { a: A, b: A, c: A });
	const d: any = await s.first.restart(false);
	d.save(s.at.b, `${A}MINE\n`, false);
	await startAgain(d);
	await allHome(s, d, { b: `${A}MINE\n` });
});

test("records of an older version name no owner: the other note keeps its text", async () => {
	const s = await stopped(TWO, 1);
	const still = s.names.find((n) => s.at[n] === `dir/${n}.md`) as string;
	const { engine } = s.first;
	const now = engine.exportSyncState.bind(engine);
	engine.exportSyncState = () =>
		Object.fromEntries(Object.entries(now()).map(([p, { owner: _, ...row }]: any) => [p, row]));
	const d: any = await s.first.restart(false);
	d.save(s.at[still], `${s.texts[still]}MINE\n`, false);
	await startAgain(d);
	await d.end();
	for (const n of s.names) expect(s.server.text(s.notes[n])).toBe(s.texts[n]);
	expect([...d.disk.values()].join("")).toContain("MINE");
	expect([...d.disk.keys()].filter((p: string) => p.includes("(moving"))).toEqual([]);
});

test("the user renames the file that has not moved: its own note gets that name", async () => {
	const s = await stopped(TWO, 1);
	const still = s.names.find((n) => s.at[n] === `dir/${n}.md`) as string;
	const d: any = await s.first.restart(false);
	await d.startupCheck();
	d.rename(s.at[still], "dir/mine.md");
	await tick(20);
	await d.connect(true);
	await startAgain(d);
	expect(s.notes[still].path).toBe("dir/mine.md");
	await allHome(s, d);
});

test("the note whose file has not moved is deleted meanwhile: only that one goes", async () => {
	const s = await stopped(TWO, 1);
	const still = s.names.find((n) => s.at[n] === `dir/${n}.md`) as string;
	const other = s.names.find((n) => n !== still) as string;
	const d: any = await s.first.restart(false);
	s.server.remove(s.notes[still], false);
	await startAgain(d);
	await d.end();
	expect(s.server.text(s.notes[other])).toBe(s.texts[other]);
	expect(Object.fromEntries(d.disk)).toEqual({ [s.notes[other].path]: s.texts[other] });
});

test("another vault: no owner is kept", async () => {
	const s = await stopped(TWO, 1);
	const owners = () =>
		Object.values(s.first.engine.exportSyncState()).filter((row: any) => row.owner).length;
	expect(owners()).toBe(2);
	await s.first.engine.wipePerVaultState();
	s.first.engine.importSyncState({ "dir/a.md": { hash: 1 } });
	expect(owners()).toBe(0);
	await s.first.end();
});

test("home already, but that was not saved: a new file at its old name is not its", async () => {
	const server = makeServer("home-unsaved", { "dir/a.md": A });
	const first: any = await movingDevice(server, () => 1);
	await tick(60);
	const [a] = [...server.notes.values()] as any[];
	const old = first.engine.exportSyncState()["dir/a.md"];
	server.renameNote(a, "dir/x.md", false);
	await first.catchUp();
	await waitFor(() => first.disk.has("dir/x.md"), "the file is home", 5000);
	server.create("another-note", "dir/a.md", encodeUpdateFrame(genesisOf(C)));
	const c = server.notes.get("another-note") as any;
	await first.catchUp();
	await waitFor(() => first.disk.get("dir/a.md") === C, "another note has the name", 5000);
	// The records of the moment before the rename.
	first.engine.exportSyncState = () => ({ "dir/a.md": { ...old, owner: a.id } });
	const d: any = await first.restart(true);
	d.save("dir/a.md", `${C}MINE\n`, false);
	await startAgain(d);
	await d.end();
	expect(server.text(a)).toBe(A);
	expect(d.disk.get("dir/x.md")).toBe(A);
	expect(server.text(c)).toContain("Feed the cat.");
	expect([...d.disk.values()].join("")).toContain("MINE");
});
