/** A note renamed to a file of another type, `.md` to `.canvas` or back (#974). */
import { afterEach, describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { ProviderRegistry } from "../src/crdt/provider-registry";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { openEditors } from "./helpers/open-editor";
import { rng } from "./helpers/rng";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n\nPack the tent.\n";
const card = (id: string, text = id) => ({ id, type: "text", text, x: 0, y: 0 });
const board = (...cards: ReturnType<typeof card>[]) => JSON.stringify({ nodes: cards, edges: [] });
const BOARD = board(card("a", "Milk"), card("b", "Bread"));

type Device = Awaited<ReturnType<typeof movingDevice>>;
let runs = 0;
const open: Device[] = [];
afterEach(async () => {
	for (const d of open.splice(0)) await d.end();
});

async function start(path: string, text: string, convertsDocs: boolean) {
	const server = makeServer(`type${++runs}`, { [path]: text });
	server.convertsDocs = convertsDocs;
	const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
	const d = await movingDevice(server, () => 0);
	open.push(d);
	// The file as Obsidian wrote it, not as the doc shows it.
	return { server, note, d };
}

async function rest(d: Device) {
	for (let n = 0; n < 4; n++) {
		await tick(20);
		await d.settled();
	}
}

/** The device again after a restart, online. */
async function restarted(d: Device) {
	const next = await d.restart(false);
	open.splice(open.indexOf(d), 1, next);
	await next.startupCheck();
	await next.connect(true);
	await rest(next);
	return next;
}

/** The text, or what a board's JSON says whatever its formatting. */
const shown = (text: string | undefined) => {
	try {
		return JSON.parse(text ?? "");
	} catch {
		return text;
	}
};
const files = (d: Device) => Object.fromEntries([...d.disk].map(([p, t]) => [p, shown(t)]));

for (const converts of [true, false])
	describe(converts ? "a server that converts the doc" : "a server that does not", () => {
		for (const [what, text] of [
			["plain text", TEXT],
			["a board's JSON", BOARD],
		] as const)
			for (const who of ["here", "on another device"] as const)
				for (const loaded of [true, false])
					test(`.md with ${what} renamed to .canvas ${who}, its doc ${loaded ? "" : "not "}loaded: the file keeps its text`, async () => {
						const begun = await start("a.md", text, converts);
						const { server, note } = begun;
						const d = loaded ? begun.d : await restarted(begun.d);
						const keeps = () => expect(files(d)).toEqual({ "a.canvas": shown(text) });
						if (who === "here") d.rename("a.md", "a.canvas");
						else server.renameNote(note, "a.canvas", true);
						await rest(d);
						keeps();
						// The board is opened, and closed.
						d.reg.enroll(note.id, "test");
						await rest(d);
						keeps();
						await d.engine.flushReleased(
							"a.canvas",
							await d.reg.projectedText(note.id),
						);
						keeps();
						await d.catchUp();
						await rest(d);
						keeps();
						const next = await restarted(d);
						next.reg.enroll(note.id, "test");
						await rest(next);
						expect(files(next)).toEqual({ "a.canvas": shown(text) });
					});
	});

test("a board emptied on another device still empties its file", async () => {
	const { server, note, d } = await start("a.canvas", BOARD, true);
	server.saveCanvas(note, board());
	await rest(d);
	expect(files(d)).toEqual({ "a.canvas": { nodes: [], edges: [] } });
});

const other = (path: string) => (path.endsWith(".md") ? "a.canvas" : "a.md");
const with_ = (json: string, id: string) =>
	JSON.stringify({ ...JSON.parse(json), nodes: [...JSON.parse(json).nodes, card(id)] });
type Note = Parameters<Awaited<ReturnType<typeof start>>["server"]["text"]>[0];
type Server = Awaited<ReturnType<typeof start>>["server"];
/** Another device adds a card, in whichever type the note has now. */
function addElsewhere(server: Server, note: Note, id: string) {
	if (note.path.endsWith(".canvas")) server.saveCanvas(note, with_(server.text(note), id));
	else {
		const text = server.text(note);
		const nodes = text.indexOf("[", text.indexOf('"nodes"')) + 1;
		note.doc.getText("content").insert(nodes, `${JSON.stringify(card(id))},`);
	}
}
const cards = (text: string | undefined) =>
	(shown(text).nodes ?? []).map((n: { id: string }) => n.id).sort();

for (const converts of [true, false])
	for (const from of ["a.md", "a.canvas"])
		for (const who of ["here", "elsewhere"] as const)
			for (const net of ["online", "offline"] as const)
				for (const loaded of [true, false])
					describe(`${from} to ${other(from)} ${who}, ${net}, doc ${loaded ? "" : "not "}loaded, ${converts ? "new" : "old"} server`, () => {
						const to = other(from);
						async function renamed() {
							const begun = await start(from, BOARD, converts);
							const { server, note } = begun;
							const d = loaded ? begun.d : await restarted(begun.d);
							if (net === "offline") await d.connect(false);
							if (who === "here") d.rename(from, to);
							else server.renameNote(note, to, true);
							await rest(d);
							if (net === "offline") await d.connect(true);
							await rest(d);
							return { server, note, d };
						}

						test("an edit to the closed file reaches the server", async () => {
							const { server, note, d } = await renamed();
							d.save(to, with_(d.disk.get(to) as string, "mine"));
							await tick(40);
							await rest(d);
							await d.catchUp();
							await rest(d);
							expect(cards(server.text(note))).toEqual(["a", "b", "mine"]);
							expect([...d.disk.keys()]).toEqual([to]);
							expect(cards(d.disk.get(to))).toEqual(["a", "b", "mine"]);
						});

						test("an edit on another device reaches the file", async () => {
							const { server, note, d } = await renamed();
							// An old server has no text in the new type until someone writes it.
							if (!converts) return;
							addElsewhere(server, note, "theirs");
							await rest(d);
							await d.catchUp();
							await rest(d);
							expect([...d.disk.keys()]).toEqual([to]);
							expect(cards(d.disk.get(to))).toEqual(["a", "b", "theirs"]);
						});

						test("renamed back and edited: one copy of each card", async () => {
							const { server, note, d } = await renamed();
							d.save(to, with_(d.disk.get(to) as string, "one"));
							await tick(40);
							await rest(d);
							// An edit that misses the rename back is another case: it may get a copy.
							if (converts)
								await waitFor(
									() => cards(server.text(note)).includes("one"),
									"the first edit is on the server",
									5000,
								);
							if (who === "here") d.rename(to, from);
							else server.renameNote(note, from, true);
							await rest(d);
							d.save(from, with_(d.disk.get(from) as string, "two"));
							await tick(40);
							await rest(d);
							await d.catchUp();
							await rest(d);
							expect([...d.disk.keys()].filter((p) => p === from)).toEqual([from]);
							const all = [...d.disk.values(), server.text(note)].join("\n");
							for (const id of ["one", "two"]) expect(all).toContain(`"${id}"`);
							if (converts) {
								expect([...d.disk.keys()]).toEqual([from]);
								expect(cards(server.text(note))).toEqual(["a", "b", "one", "two"]);
							}
							// Quitting while a copy is still going out is another case (#986).
							const copies = () => [...d.disk.keys()].filter((p) => p !== from);
							await waitFor(
								() =>
									copies().every((p) => {
										const row = d.engine.syncState.get(p);
										return !!row?.hash && !row.unconfirmed;
									}),
								"the copies are on the server",
							);
							await rest(d);
							const next = await restarted(d);
							expect([...next.disk.keys()].sort()).toEqual([...d.disk.keys()].sort());
						});
					});

for (const from of ["a.md", "a.canvas"])
	for (const edited of [false, true])
		test(`an edit made in ${from} while its rename was on its way is kept${edited ? ", with an edit after it" : ""}`, async () => {
			const { server, note, d } = await start(from, BOARD, true);
			// The device's connection is down for the rename: its edit is late.
			await d.connect(false);
			d.save(from, with_(BOARD, "late"));
			await tick(40);
			await d.settled();
			server.renameNote(note, other(from), true);
			if (edited) addElsewhere(server, note, "theirs");
			await d.connect(true);
			await rest(d);
			await d.catchUp();
			await rest(d);
			const all = [...d.disk.values()].join("\n");
			expect(all).toContain('"late"');
			if (edited) expect(all).toContain('"theirs"');
			else {
				expect([...d.disk.keys()]).toEqual([other(from)]);
				expect(cards(server.text(note))).toEqual(["a", "b", "late"]);
			}
		});

test("a rename that keeps the type loads no doc and asks the server nothing more", async () => {
	const begun = await start("a.md", TEXT, true);
	const d = await restarted(begun.d);
	const asked: string[] = [];
	const load = d.engine.loadServerState.bind(d.engine);
	d.engine.loadServerState = (id: string) => {
		asked.push(id);
		return load(id);
	};
	begun.server.renameNote(begun.note, "b.md", true);
	await rest(d);
	expect([...d.disk]).toEqual([["b.md", TEXT]]);
	expect(asked).toEqual([]);
});

for (const from of ["a.md", "a.canvas"])
	test(`an edit the server stored in ${from} just after its rename is kept`, async () => {
		const { server, note, d } = await start(from, BOARD, true);
		// Renamed there; the word has not got here when the edit is sent and confirmed.
		server.renameNote(note, other(from), false);
		d.save(from, with_(BOARD, "late"));
		await tick(40);
		await rest(d);
		await d.catchUp();
		await rest(d);
		await d.catchUp();
		await rest(d);
		expect([...d.disk.keys()]).toEqual([other(from)]);
		expect(cards(d.disk.get(other(from)))).toEqual(["a", "b", "late"]);
		expect(cards(server.text(note))).toEqual(["a", "b", "late"]);
	});

test("plain text to .canvas and back, edited after: the edits go both ways", async () => {
	const { server, note, d } = await start("a.md", TEXT, true);
	d.rename("a.md", "a.canvas");
	await rest(d);
	d.rename("a.canvas", "a.md");
	await rest(d);
	d.save("a.md", TEXT.replace("train.", "train. MINE"));
	await tick(40);
	await rest(d);
	server.edit(note, server.text(note).split("\n").length - 2, " THEIRS");
	await rest(d);
	await d.catchUp();
	await rest(d);
	const text = server.text(note);
	expect(text.match(/MINE/g)).toHaveLength(1);
	expect(text.match(/THEIRS/g)).toHaveLength(1);
	expect(text.match(/# Trip/g)).toHaveLength(1);
	expect([...d.disk]).toEqual([["a.md", text]]);
});

test("edits that met as text and are no board: the board's file stays, the text gets a copy", async () => {
	const { server, note, d } = await start("a.md", BOARD, true);
	await d.connect(false);
	// Another device breaks the JSON, then renames.
	note.doc.getText("content").insert(0, "THEIRS ");
	server.renameNote(note, "a.canvas", true);
	await d.connect(true);
	await rest(d);
	await d.catchUp();
	await rest(d);
	expect(shown(d.disk.get("a.canvas"))).toEqual(JSON.parse(BOARD));
	expect([...d.disk.values()].join("\n")).toContain("THEIRS");
});

test("an offline edit, confirmed after a restart and a rename elsewhere, is kept", async () => {
	const { server, note, d } = await start("a.canvas", BOARD, true);
	await d.connect(false);
	d.save("a.canvas", with_(BOARD, "late"));
	await tick(40);
	await rest(d);
	server.renameNote(note, "a.md", true);
	const next = await restarted(d);
	await next.catchUp();
	await rest(next);
	expect([...next.disk.values()].join("\n")).toContain('"late"');
});

test("an old server's later news does not blank a renamed file", async () => {
	const { server, note, d } = await start("a.canvas", BOARD, false);
	server.renameNote(note, "a.md", true);
	await rest(d);
	server.saveCanvas(note, with_(BOARD, "stale")); // a device that still shows a board
	await rest(d);
	await d.catchUp();
	await rest(d);
	expect(cards(d.disk.get("a.md"))).toEqual(["a", "b"]);
});

for (const converts of [true, false]) {
	const which = converts ? "new" : "old";
	test(`a note open in an editor is renamed to .canvas elsewhere, ${which} server: the typing is kept`, async () => {
		const { server, note, d } = await start("a.md", TEXT, converts);
		const editors = openEditors(d as any);
		d.editors.moved = editors.moved;
		const pane = editors.open("a.md");
		await waitFor(() => pane.isLive(), "the note is loaded", 5000);
		pane.type(TEXT.indexOf("train.") + 6, " MINE");
		server.renameNote(note, "a.canvas", true);
		await rest(d);
		pane.close(); // Obsidian shows a board in another view
		await rest(d);
		await d.catchUp();
		await rest(d);
		editors.end();
		const all = [...d.disk.values()].join("\n");
		expect(all.match(/MINE/g)).toHaveLength(1);
		expect(all.match(/# Trip/g)).toHaveLength(1);
	});

	test(`a board renamed to .md is opened in an editor, ${which} server: typing reaches the server once`, async () => {
		const { server, note, d } = await start("a.canvas", BOARD, converts);
		const editors = openEditors(d as any);
		d.editors.moved = editors.moved;
		d.rename("a.canvas", "a.md");
		await tick(1); // the board's view closes first
		const pane = editors.open("a.md");
		await rest(d);
		await waitFor(() => pane.isLive(), "the note is loaded", 5000);
		pane.type(0, "MINE ");
		await rest(d);
		pane.close();
		await rest(d);
		await d.catchUp();
		await rest(d);
		editors.end();
		const text = server.text(note);
		expect(text.match(/MINE/g)).toHaveLength(1);
		expect(text.match(/"Milk"/g)).toHaveLength(1);
		expect([...d.disk]).toEqual([["a.md", text]]);
	});
}

test("renamed here, then edited offline while another device edits and renames back: the file is the board", async () => {
	const { server, note, d } = await start("a.canvas", BOARD, true);
	d.rename("a.canvas", "a.md");
	await waitFor(() => note.path === "a.md", "the rename on the server");
	await rest(d);
	await d.connect(false);
	d.save("a.md", with_(d.disk.get("a.md") as string, "mine"));
	await tick(30);
	addElsewhere(server, note, "theirs");
	server.renameNote(note, "a.canvas", true);
	await d.connect(true);
	for (let n = 0; n < 3; n++) {
		await rest(d);
		await d.catchUp();
	}
	await rest(d);

	expect(shown(d.disk.get("a.canvas"))).toEqual(shown(server.text(note)));
	expect([...d.disk.values()].join()).toContain('"mine"'); // in a copy
	expect(d.disk.has("a.md")).toBe(false);
});

/** Random orders: edits here and there, renames here and there, offline stretches,
 *  restarts. No card may be gone or be there twice.
 *  More runs: `RUNS=300 FROM=1 bun test tests/type-change-rename.test.ts -t random`. */
async function randomRun(seed: number, converts: boolean) {
	const r = rng(seed);
	const begun = await start(r() < 0.5 ? "a.md" : "a.canvas", BOARD, converts);
	const { server, note } = begun;
	let d = begun.d;
	const log: string[] = [];
	const mine: string[] = [];
	const theirs: string[] = [];
	const fileNow = () => [...d.disk.keys()].find((p) => p === "a.md" || p === "a.canvas");
	for (let step = 0; step < 7; step++) {
		const at = fileNow() as string;
		const what = Math.floor(r() * 7);
		if (what === 0 || what === 1) {
			const text = d.disk.get(at) as string;
			if (!shown(text).nodes) continue; // two texts met and are no board any more
			mine.push(`mine${step}`);
			d.save(at, with_(text, `mine${step}`));
		} else if (what === 2) {
			if (!shown(server.text(note)).nodes) continue;
			theirs.push(`theirs${step}`);
			addElsewhere(server, note, `theirs${step}`);
		} else if (what === 3) d.rename(at, other(at));
		else if (what === 4) server.renameNote(note, other(note.path), true);
		else if (what === 5) await d.connect(!d.net.up);
		else if (!converts || r() < 0.5) await rest(d);
		else {
			await rest(d);
			const next = await d.restart(false);
			open.splice(open.indexOf(d), 1, next);
			d = next;
			await d.startupCheck();
		}
		log.push(["save", "save", "theirs", "rename", "theirs renames", "net", "rest"][what] ?? "");
		if (r() < 0.6) await tick(30);
	}
	await d.connect(true);
	for (let n = 0; n < 3; n++) {
		await tick(30);
		await rest(d);
		await d.catchUp();
	}
	await rest(d);
	const count = (text: string, id: string) => text.split(`"${id}"`).length - 1;
	const once = JSON.stringify(card("x")).split('"x"').length - 1; // id and text
	const note1 = server.text(note);
	const everywhere = [...d.disk.values(), note1].join("\n");
	const problems: string[] = [];
	for (const id of mine) if (!everywhere.includes(`"${id}"`)) problems.push(`lost ${id}`);
	// Not asked of an old server: it does not carry another device's edit over into the
	// new type, so about 1 run in 10 loses one that never reached this device.
	if (converts)
		for (const id of theirs) if (!everywhere.includes(`"${id}"`)) problems.push(`lost ${id}`);
	for (const id of [...mine, ...theirs])
		if (count(note1, id) > once) problems.push(`twice ${id}`);
	const file = d.disk.get(note.path);
	if (file === undefined || d.map.pathForId(note.id) !== note.path)
		problems.push(`${note.path} on the server, here ${d.map.pathForId(note.id)}`);
	// Edits that met as text and are no board now stay out of a board's file.
	const noBoard = note.path === "a.canvas" && !shown(note1).nodes;
	if (
		!noBoard &&
		file !== undefined &&
		JSON.stringify(shown(file)) !== JSON.stringify(shown(note1)) &&
		converts
	)
		problems.push("file and note differ");
	return { problems, log: log.join(", ") };
}

const RUNS = Number(process.env.RUNS ?? 12);
const FROM = Number(process.env.FROM ?? 1);
for (const converts of [true, false])
	test(`random orders, ${converts ? "new" : "old"} server`, async () => {
		const bad: string[] = [];
		for (let seed = FROM; seed < FROM + RUNS; seed++) {
			const run = await randomRun(seed, converts);
			if (run.problems.length) bad.push(`${seed}: ${run.problems.join("; ")} [${run.log}]`);
		}
		expect(bad).toEqual([]);
	}, 600_000);

// 1. The note was retyped before this device had it, so its doc has both halves.
for (const converts of [true, false])
	test(`joined after an earlier retype, renamed back, edited (${converts ? "new" : "old"} server)`, async () => {
		const server = makeServer(`type${++runs}`, { "a.md": BOARD });
		server.convertsDocs = converts;
		const note = [...server.notes.values()][0] as Note;
		server.renameNote(note, "a.canvas", false);
		server.saveCanvas(note, with_(BOARD, "c"));
		const first = await movingDevice(server, () => 0);
		open.push(first);
		const d = await restarted(first);
		d.rename("a.canvas", "a.md");
		if (!converts) await rest(d);
		d.save("a.md", with_(d.disk.get("a.md") as string, "mine"));
		await tick(40);
		await rest(d);
		await d.catchUp();
		await rest(d);
		if (converts) expect(cards(server.text(note))).toEqual(["a", "b", "c", "mine"]);
		const all = [...d.disk.values(), server.text(note)].join("\n");
		for (const id of ["c", "mine"]) expect(all).toContain(`"${id}"`);
	});

// 2. The server's row has no CRDT state: an empty note renamed to a board.
test("a board drawn in a renamed empty note reaches an old server, with no endless reads", async () => {
	const { server, note, d } = await start("a.md", "", false);
	let reads = 0;
	const read = d.engine.readServerDocState.bind(d.engine);
	d.engine.readServerDocState = (...a: unknown[]) => {
		reads++;
		return read(...a);
	};
	d.rename("a.md", "a.canvas");
	await rest(d);
	d.save("a.canvas", board(card("mine")));
	await tick(1000);
	await rest(d);
	expect(reads).toBeLessThan(5);
	expect(cards(server.text(note))).toEqual(["mine"]);
});

// 3. Another note's retype settles while this note's file is being written.
test("a retype does not stop the write of another note", async () => {
	const server = makeServer(`type${++runs}`, { "a.md": BOARD, "n.md": "one\ntwo\n" });
	server.convertsDocs = true;
	const [a, n] = [...server.notes.values()] as [Note, Note];
	const d = await movingDevice(server, () => 0);
	open.push(d);
	const read = d.app.vault.cachedRead;
	d.app.vault.cachedRead = d.app.vault.read = async (f: { path: string }) => {
		const text = await read(f);
		if (f.path === "n.md") await tick(40); // a slow disk
		return text;
	};
	server.edit(n, 0, " THEIRS");
	await tick(15);
	server.renameNote(a, "a.canvas", true);
	await rest(d);
	await tick(500);
	expect(d.disk.get("n.md")).toBe("one THEIRS\ntwo\n");
});

// 4. The file is edited while the server's state is on its way.
test("an edit made during the state read goes out without another event (old server)", async () => {
	const { server, note, d } = await start("a.md", BOARD, false);
	const read = d.engine.readServerDocState.bind(d.engine);
	d.engine.readServerDocState = async (...a: unknown[]) => {
		const state = await read(...a);
		await tick(150);
		return state;
	};
	server.renameNote(note, "a.canvas", true);
	await waitFor(() => d.disk.has("a.canvas"), "the file is renamed");
	d.save("a.canvas", with_(BOARD, "mine"));
	await tick(1000);
	await rest(d);
	expect(cards(server.text(note))).toEqual(["a", "b", "mine"]);
});

// 4b. The state that came in then has another device's card, in the old type only.
test("another device's edit from before the rename is kept in a copy (old server)", async () => {
	const { server, note, d } = await start("a.md", BOARD, false);
	await d.connect(false);
	addElsewhere(server, note, "theirs");
	server.renameNote(note, "a.canvas", true);
	const read = d.engine.readServerDocState.bind(d.engine);
	d.engine.readServerDocState = async (...a: unknown[]) => {
		const state = await read(...a);
		await tick(150);
		return state;
	};
	await d.connect(true);
	await waitFor(() => d.disk.has("a.canvas"), "the file is renamed");
	d.save("a.canvas", with_(BOARD, "mine"));
	await tick(1000);
	await rest(d);
	expect(cards(server.text(note))).toContain("mine");
	const all = [...d.disk.values(), server.text(note)].join("\n");
	for (const id of ["a", "b", "mine", "theirs"]) expect(all).toContain(`"${id}"`);
});

// 5. Another device's card reaches the doc after a save was taken in, and before that
// save is recorded. The doc then has a card the file never had: with the doc's text as
// the base of the file, the card reads as deleted here.
test("a card the file never had is not in the base it is merged from", async () => {
	const server = makeServer(`type${++runs}`, { "a.canvas": BOARD });
	server.convertsDocs = true;
	const note = [...server.notes.values()][0] as Note;
	const saved = with_(BOARD, "one");
	let kind: "canvas" | "note" = "canvas";
	const bases: unknown[] = [];
	const reg = new ProviderRegistry({
		dbPrefix: `type${runs}`,
		send: () => true,
		docKind: () => kind,
		serverHolds: () => true,
		onFlushToDisk: (id, content) => {
			if (kind === "note") bases.push(reg.retypeBase(id, content, with_(saved, "two")));
		},
	});
	const load = () => reg.applyRemoteUpdate(note.id, Y.encodeStateAsUpdate(note.doc));
	try {
		await load();
		await reg.applyLocalEdit(note.id, saved);
		Y.applyUpdate(note.doc, Y.encodeStateAsUpdate(await reg.getDoc(note.id)));
		addElsewhere(server, note, "theirs");
		await load();
		reg.setMergeBase(note.id, saved);
		server.renameNote(note, "a.md", false);
		kind = "note";
		await load();
		await waitFor(() => bases.length > 0, "the first write in the new type");
		expect(cards(server.text(note))).toEqual(["a", "b", "one", "theirs"]);
		expect(JSON.stringify(bases)).not.toContain("theirs");
	} finally {
		await reg.destroyAll();
	}
});

// 6. The feed's row of the rename passed while it did not count here (#992), so the
// server's list is what moves the note. Its doc has to go on in the new type then.
for (const from of ["a.md", "a.canvas"])
	test(`an edit stored in ${from} just after its rename is kept when the server's list tells of it`, async () => {
		const { server, note, d } = await start(from, BOARD, true);
		server.renameNote(note, other(from), false);
		d.save(from, with_(BOARD, "mine"));
		await tick(40);
		await rest(d);
		addElsewhere(server, note, "theirs");
		await rest(d);
		d.engine.setCatchupSeq(server.manifest().change_seq);
		for (let n = 0; n < 2; n++) {
			await d.catchUp();
			await rest(d);
		}
		// On the server too, in the note or in its copy.
		const has = (texts: string[], id: string) => texts.join("\n").includes(`"${id}"`);
		await waitFor(
			() => {
				const there = [...server.notes.values()].map(server.text);
				const here = [...d.disk.values()];
				return [here, there].every((all) => has(all, "mine") && has(all, "theirs"));
			},
			"both edits on both sides",
			3000,
		);
		await rest(d);
		expect(shown(d.disk.get(other(from)))).toEqual(shown(server.text(note)));
	});

// 7. The state from right after the rename is still in line when this device asks for the
// newer one. The feed's text of the edit made since came while the file was on its way to
// the new name, so it is not in the file, and its row does not come again.
for (const when of [
	"before the newer one is asked for",
	"while the newer one is on its way",
	"while the newer one is on its way, and that is lost",
	"while the newer one is on its way, and the app closes before it",
])
	test(`an older state of the renamed note comes in ${when}: the edit made since reaches the file`, async () => {
		const { server, note, d: before } = await start("a.canvas", BOARD, true);
		let d = before;
		await d.connect(false);
		// The doc is in use, so the rename opens it in the new type.
		d.reg.freeStored = () => {};
		await d.reg.getDoc(note.id);
		server.renameNote(note, "a.md", true);
		const older = Y.encodeStateAsUpdate(note.doc);
		const news = { ...server.row(note), kind: "note", event_type: "upsert" };
		addElsewhere(server, note, "theirs");

		const feedIsRead = () =>
			waitFor(() => d.engine.getCatchupSeq() >= note.seq, "the feed is read", 3000);
		const { rename } = d.app.vault;
		d.app.vault.rename = async (...args: unknown[]) => {
			await feedIsRead();
			return rename(...args);
		};
		// The load of the newer state, held at its first step or with its answer in hand.
		const first = when.startsWith("before");
		const [on, name] = first
			? [d.reg as any, "hasAnyHistory"]
			: [d.engine, "readServerDocState"];
		const [step, load] = [on[name].bind(on), d.engine.runServerLoad.bind(d.engine)];
		let starting = false;
		d.engine.runServerLoad = (id: string) => {
			starting = true;
			const done = load(id);
			starting = false;
			return done;
		};
		let held = 0;
		on[name] = async (...args: any[]) => {
			const ofLoad = first ? starting : args[2]?.honorLatch === false;
			if (!ofLoad || ++held > 1) return step(...args);
			const state = first ? null : await step(...args);
			await feedIsRead();
			await d.engine.applyPushedNoteUpdate(note.id, older, "h");
			if (when.endsWith("lost") || when.endsWith("before it")) return null;
			return state ?? step(...args);
		};

		const joined = d.connect(true);
		await d.engine.handleStreamEvent(news);
		await joined;
		await rest(d);
		if (when.endsWith("lost")) {
			await d.connect(false);
			await d.connect(true);
		}
		if (when.endsWith("before it")) d = await restarted(d);
		await d.catchUp();
		await waitFor(
			() => cards(d.disk.get("a.md") ?? "{}").join() === "a,b,theirs",
			"the edit made since is in the file",
			3000,
		);
		expect(held).toBeGreaterThan(0);
		expect([...d.disk.keys()]).toEqual(["a.md"]);
		await rest(d);
		expect(d.engine.syncState.get("a.md").stateOwed).toBeUndefined(); // asked for once
	});

// 8. The first write of the loaded board has just ended when the user saves, and the next
// write finds that save. The doc has nothing but what the file had, so it takes the save.
test("renamed elsewhere to .canvas, then saved here while the board is written: no second file", async () => {
	const begun = await start("a.md", BOARD, true);
	const { server, note } = begun;
	const d = await restarted(begun.d);
	await d.connect(false);
	server.renameNote(note, "a.canvas", true);
	const { process } = d.app.vault;
	let saved = false;
	d.app.vault.process = async (f: { path: string }, next: (s: string) => string) => {
		const text = await process(f, next);
		if (!saved && f.path === "a.canvas") {
			saved = true;
			d.save("a.canvas", with_(text, "mine"));
		}
		return text;
	};
	await d.connect(true);
	await waitFor(() => saved, "the board is written");
	await tick(40);
	await rest(d);
	await d.catchUp();
	await rest(d);
	expect([...d.disk.keys()]).toEqual(["a.canvas"]);
	expect(cards(d.disk.get("a.canvas"))).toEqual(["a", "b", "mine"]);
	expect(cards(server.text(note))).toEqual(["a", "b", "mine"]);
});
