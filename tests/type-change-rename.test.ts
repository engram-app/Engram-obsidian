/** A note renamed to a file of another type, `.md` to `.canvas` or back (#974). */
import { afterEach, describe, expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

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
