/** An AI app makes and edits a note on the server while this device only gets the
 *  live messages, some without text, some lost. Then the app restarts, and the note
 *  is opened, edited and reconnected. The text must be there once (Engram#2373), and
 *  no edit may be gone (#953).
 *
 *  SEED=<n> sets the first run, RUNS=<n> how many. A seed does not replay
 *  exactly: the random draws race real timers. The usual runs hold 62 and 87;
 *  before #876, 62 doubled the text in 5 of 5 tries and 87 in 2 of 5. */
import { expect, test } from "bun:test";
import { createdNotes } from "./helpers/created-notes";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick, upsertChange } from "./helpers/room-device";
import { times } from "./helpers/times";
import { mulberry32 } from "./sim/prng";

const FENCE = "---\na: 1\n---\n";
const BODY = "# Title\nfirst line\nsecond line\n";

async function run(seed: number) {
	const rnd = mulberry32(seed);
	const upTo = (n: number) => Math.floor(rnd() * n);
	const fence = rnd() < 0.5 ? FENCE : "";
	const d: any = await device(fence + BODY, { unseen: true });
	const log: string[] = [];
	const marks: string[] = [];
	let seq = 1;
	let up = true;
	const notes = createdNotes(d, () => ++seq);
	const hash = () => notes.state(d.id).head;
	const change = () => upsertChange(d.id, PATH, fence + d.text(), hash(), seq);
	// Each stored update moves the row on, this device's own too.
	d.server.on("update", () => seq++);
	const online = async <T>(answer: () => T): Promise<T> => {
		await tick(upTo(4));
		if (!up) throw new Error("not joined");
		return answer();
	};
	d.engine.setCrdtPorts(notes.ports(online, () => [change(), ...notes.rows()]));
	/** The server's live message about its newest text. */
	const announce = () => {
		if (!up) return;
		const text = rnd() < 0.5;
		log.push(`announce ${text ? "text" : "hash"}`);
		const { content, ...rest } = change();
		void d.engine.handleStreamEvent({
			...rest,
			event_type: "upsert",
			timestamp: Date.now(),
			...(text ? { content } : {}),
		});
	};
	d.server.on("update", (u: Uint8Array, origin: unknown) => {
		if (origin !== "agent" || !up || rnd() < 0.4) return;
		log.push("fan-out");
		setTimeout(() => void d.engine.applyPushedNoteUpdate(d.id, u, hash()).catch(() => {}), 1);
	});
	const agent = () => {
		const mark = `<agent${marks.length}>`;
		marks.push(mark);
		log.push(mark);
		const text = d.server.getText("content");
		const at = rnd() < 0.5 ? text.length : text.toString().indexOf("second");
		d.server.transact(() => text.insert(at, `${mark}\n`), "agent");
		if (rnd() < 0.8) announce();
	};
	/** The rows as the app saved them some steps ago. */
	let saved: Record<string, any> = {};
	const editors = openEditors(d);
	let pane: any = null;
	const close = () => {
		pane?.close();
		pane = null;
	};
	d.connect(true);
	announce();
	await tick(upTo(20));
	for (let step = 0; step < 12; step++) {
		const what = upTo(8);
		if (rnd() < 0.3) saved = structuredClone(d.engine.exportSyncState());
		if (what < 3) agent();
		else if (what === 3) {
			log.push("restart");
			close();
			d.connect(false);
			up = false;
			const rows = [undefined, undefined, saved, {}][upTo(4)];
			const docs = rnd() < 0.3 ? ("gone" as const) : undefined;
			log.push(`rows ${rows ? Object.keys(rows).length : "kept"}, docs ${docs ?? "kept"}`);
			await d.restart({ rows, docs });
			if (rnd() < 0.5) await d.startup();
			if (rnd() < 0.5) agent(); // missed by this device
		} else if (what === 4) {
			up = !up;
			log.push(up ? "online" : "offline");
			d.connect(up);
			if (up) await d.engine.catchupViaSeqReplay().catch(() => {});
		} else if (what === 5 && d.disk.has(PATH)) {
			if (pane) close();
			else pane = editors.open(PATH);
			log.push(pane ? "open" : "close");
			if (pane && up) d.reg.enroll(d.id, "test");
		} else if (what === 6 && pane) {
			const mark = `<typed${marks.length}>`;
			marks.push(mark);
			log.push(mark);
			pane.type(pane.text().length, `${mark}\n`);
			if (rnd() < 0.5) pane.save();
		} else if (what === 7 && !pane && d.disk.has(PATH)) {
			const mark = `<file${marks.length}>`;
			marks.push(mark);
			log.push(mark);
			await d.save(PATH, `${d.disk.get(PATH)}${mark}\n`);
		}
		await tick(upTo(3) * 8);
	}
	close();
	for (let n = 0; n < 2; n++) {
		up = true;
		d.connect(true);
		await d.engine.catchupViaSeqReplay().catch(() => {});
		pane = d.disk.has(PATH) ? editors.open(PATH) : null;
		d.reg.enroll(d.id, "test");
		await tick(60);
		close();
		await tick(30);
	}
	const bad: string[] = [];
	for (const [where, text] of [
		["server", d.text()],
		["file", d.disk.get(PATH) ?? ""],
	] as const)
		for (const part of ["# Title\n", "first line\n", "second line\n", ...marks])
			if (times(text, part) > 1) bad.push(`TWICE ${part.trim()} in ${where}`);
	const kept = [d.text(), ...d.disk.values()].join("\n");
	for (const mark of marks) {
		if (!kept.includes(mark)) bad.push(`GONE ${mark}`);
		else if (mark.startsWith("<agent") && !d.text().includes(mark))
			bad.push(`GONE ${mark} on server`);
	}
	editors.end();
	return { bad, log, copies: d.disk.size - 1 };
}

const RUNS = Number(process.env.RUNS ?? 30);
const FIRST = Number(process.env.SEED ?? 60);

test("a note edited on the server has every edit, once", async () => {
	const failed: string[] = [];
	let copies = 0;
	for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
		const r = await run(seed);
		copies += r.copies;
		if (r.bad.length) failed.push(`seed ${seed}: ${r.bad.join("; ")}\n${r.log.join(", ")}`);
	}
	if (process.env.RUNS)
		process.stderr.write(`#RUNS ${RUNS} failed ${failed.length} copies ${copies}\n`);
	expect(failed).toEqual([]);
}, 600_000);
