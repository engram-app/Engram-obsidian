/**
 * Engram#3228: a board the server sent with no CRDT ops (only its stored body
 * holds the cards) looks empty here, and its first save goes out as a create.
 * The server answers `occupied` under the note's own id. The text there is not
 * what this device sent, so the added card is a local edit: it must end up in
 * the doc or in a conflict copy, whatever the server's state is when it is read.
 */
import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { fnv1a } from "../src/content-hash";
import { seedCanvasInto } from "../src/crdt/canvas-codec";
import { toB64 } from "../src/crdt/wire";
import { fmVault } from "./helpers/first-sync-fm";

const PATH = "Boards/Board.canvas";
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const board = (...ids: string[]) =>
	JSON.stringify({
		nodes: ids.map((id, i) => ({
			id,
			type: "text",
			text: id,
			x: i * 300,
			y: 0,
			width: 200,
			height: 90,
		})),
		edges: [],
	});
const cards = (json: string): string[] =>
	JSON.parse(json)
		.nodes.map((n: { id: string }) => n.id)
		.sort();
const stateOf = (json: string | null) => {
	const doc = new Y.Doc();
	if (json) seedCanvasInto(doc, json);
	return Y.encodeStateAsUpdate(doc);
};
const REPAIRED = stateOf(board("a", "b", "c"));

/** Saves `disk` over the empty board the server sent; `state` is what the
 *  server's doc holds when the create asks (null: it cannot be read). Then the
 *  repaired board arrives. */
async function saveThenRepair(state: Uint8Array | null, inSession: boolean, disk = board("mine")) {
	const d = fmVault({ [PATH]: disk }, inSession ? Date.now() + 60_000 : 1_000);
	const id = d.ids.get(PATH) as string;
	d.engine.stampSyncedRow(PATH, { hash: fnv1a(board()) });
	d.engine.setCrdtPorts({
		create: async () => ({ docId: id, seeded: false, genesisOutcome: "occupied" }),
		docState: async () => state && { b64: toB64(state), head: "h", gen: 0 },
	});
	await d.engine.pushFile(d.files.get(PATH), true);
	await settle();
	await d.engine.applyPushedNoteUpdate(id, REPAIRED, "h2", 0);
	await settle();
	return {
		disk: cards(d.disk.get(PATH) as string),
		doc: cards(await d.reg.projectedText(id)),
		copies: d.copies.map(cards),
	};
}

describe.each([
	["arrived in this session", true],
	["from an earlier session", false],
])("a card added to a board that looks empty, file %s", (_name, inSession) => {
	test("server doc still blank: the card joins the repaired board", async () => {
		const all = ["a", "b", "c", "mine"];
		expect(await saveThenRepair(stateOf(null), inSession)).toEqual({
			disk: all,
			doc: all,
			copies: [],
		});
	});

	test.each([
		["already repaired", REPAIRED],
		["not readable", null],
	])("server doc %s: the board wins, the card is kept in one copy", async (_s, state) => {
		expect(await saveThenRepair(state, inSession)).toEqual({
			disk: ["a", "b", "c"],
			doc: ["a", "b", "c"],
			copies: [["mine"]],
		});
	});

	test("nothing added: no copy", async () => {
		const r = await saveThenRepair(null, inSession, board());
		expect(r).toEqual({ disk: ["a", "b", "c"], doc: ["a", "b", "c"], copies: [] });
	});
});
