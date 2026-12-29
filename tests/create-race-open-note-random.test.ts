/**
 * Two devices make a note with one name, and this one has it open and is typing
 * (#923). When the server's note takes over here, every word typed is once in the
 * note or in a conflict copy, whatever came first: the create's answer, the
 * server's text, a save or the next key.
 *
 * More runs: `RUNS=500 FROM=1 bun test tests/create-race-open-note-random.test.ts`.
 */
import { expect, test } from "bun:test";
import type { TFile } from "obsidian";
import * as Y from "yjs";
import { seedContentInto } from "../src/crdt/note-seed";
import { toB64 } from "../src/crdt/wire";
import { fmVault } from "./helpers/first-sync-fm";
import { openEditors } from "./helpers/open-editor";
import { rng } from "./helpers/rng";

const PATH = "Race/Open.md";
const THEIRS = "# Raced\n\napi-content\nshared\n";
const RUNS = Number(process.env.RUNS ?? 25);
const FROM = Number(process.env.FROM ?? 1);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const times = (text: string, word: string) => text.split(word).length - 1;

async function scenario(seed: number) {
	const r = rng(seed);
	const upTo = (n: number) => Math.floor(r() * n);
	const id = `create-race-random-${seed}`;
	const server = new Y.Doc();
	seedContentInto(server, server.getText("content"), THEIRS, false);
	const start = r() < 0.5 ? "" : "# Raced\n\nmine-0\nshared\n";
	const words = start ? ["mine-0"] : [];
	const d = fmVault({ [PATH]: start }, Date.now() + 60_000);
	const log: string[] = [];
	for (const name of ["cachedRead", "read"] as const) {
		const read = d.app.vault[name];
		d.app.vault[name] = async (f: TFile) => {
			await wait(upTo(4));
			return read(f);
		};
	}
	d.engine.setCrdtPorts({
		live: () => true,
		create: async () => {
			await wait(upTo(25));
			log.push("created");
			return { docId: id, seeded: false, genesisOutcome: r() < 0.5 ? "occupied" : null };
		},
		docState: async () => {
			await wait(upTo(15));
			log.push("state");
			return { b64: toB64(Y.encodeStateAsUpdate(server)), gen: 0, head: "h1" };
		},
	});
	const { open, end } = openEditors(d);
	const pane = open(PATH);
	const row = async () => {
		log.push("row");
		await d.engine.applySyncChange({
			type: "note",
			id,
			path: PATH,
			title: "t",
			content: THEIRS,
			content_hash: "s1",
			folder: "Race",
			tags: [],
			seq: 3,
			version: 1,
			deleted: false,
			updated_at: new Date(1_800_000_000_000).toISOString(),
		});
	};
	const pushes: Promise<unknown>[] = [];
	const go = (p: Promise<unknown>) => void pushes.push(p.catch((e) => log.push(String(e))));
	if (r() < 0.3) setTimeout(() => go(row()), upTo(40));
	if (r() < 0.4)
		setTimeout(() => {
			log.push("pushed update");
			go(d.engine.applyPushedNoteUpdate(id, Y.encodeStateAsUpdate(server), "h1"));
		}, upTo(40));
	for (let i = 1; i <= 8; i++) {
		if (r() < 0.6) {
			const word = `<${i}>`;
			words.push(word);
			const lines = pane.text().split("\n");
			const line = upTo(lines.length);
			const at = lines.slice(0, line + 1).join("\n").length;
			pane.type(at, r() < 0.5 ? word : `\n${word}`);
			log.push(`type ${word}`);
		}
		if (r() < 0.4) {
			log.push("save");
			pane.save();
		}
		if (i === 2 || r() < 0.2) {
			log.push("push");
			go(d.engine.pushFile(d.files.get(PATH) as TFile, true));
		}
		await wait(upTo(12));
	}
	await Promise.all(pushes);
	await wait(60);
	// An open note joins its room, which sends the note. There is no room here.
	await d.engine.applyPushedNoteUpdate(id, Y.encodeStateAsUpdate(server), "h1");
	await wait(40);
	for (let round = 0; round < 3; round++) {
		pane.save();
		await wait(40);
		await d.engine.pushFile(d.files.get(PATH) as TFile, true);
		await wait(40);
	}
	Y.applyUpdate(server, Y.encodeStateAsUpdate(await d.reg.getDoc(id)));
	const text = server.getText("content").toString();
	const bad: string[] = [];
	if (d.disk.get(PATH) !== text) bad.push("FILE DIFFERS");
	if (pane.text() !== text) bad.push("EDITOR DIFFERS");
	for (const word of words) {
		if (times(text, word) > 1) bad.push(`DOUBLED ${word}`);
		if (times(text, word) === 0 && !d.copies.some((c) => c.includes(word)))
			bad.push(`LOST ${word}`);
	}
	if (times(text, "api-content") !== 1) bad.push("THEIRS");
	if (times(text, "# Raced") !== 1) bad.push("DOUBLED TEXT");
	const out = {
		bad,
		log,
		text,
		file: d.disk.get(PATH),
		pane: pane.text(),
		copies: [...d.copies],
	};
	end();
	await d.reg.destroyAll();
	d.engine.destroy();
	return out;
}

test("no typed word is lost or doubled", async () => {
	const failed: string[] = [];
	for (let seed = FROM; seed < FROM + RUNS; seed++) {
		const { bad, ...rest } = await scenario(seed);
		if (bad.length) failed.push(`${seed}: ${bad.join(", ")}\n${JSON.stringify(rest)}`);
	}
	expect(failed).toEqual([]);
}, 600_000);
