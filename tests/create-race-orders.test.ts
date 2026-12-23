/**
 * #804: a note whose first load is undecided holds two texts, this device's in
 * the file and the other device's in the doc. Whatever happens next, in any
 * order: neither text is lost, no text is copied twice, and nothing counts as
 * synced that the doc does not hold.
 *
 * Every single step, and seeded random orders of four (ORDER_PAIRS adds all pairs).
 * ORDER_RUNS and ORDER_FROM widen the random part, ORDER replays one order.
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { fnv1a } from "../src/content-hash";
import {
	frontmatterOf,
	projectNote,
	rawFrontmatterOf,
	sameNoteText,
} from "../src/crdt/frontmatter-codec";
import { seedContentInto } from "../src/crdt/note-seed";
import { toB64 } from "../src/crdt/wire";
import { fmVault } from "./helpers/first-sync-fm";
import { openEditors } from "./helpers/open-editor";

const P = "Race/Order.md";
const THEIRS = "---\nmood: good\ntheirs: one\n---\n# Raced\n\napi-content\n";
const MINE = "---\nmood: bad\nmine: yes\n---\n# Raced\n\nplugin-content\n";
const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

const STEPS = [
	"row", // catch-up lists the note
	"open",
	"type", // in the editor, else in another app
	"outside", // another app adds to the file, open or not
	"mid-copy", // the same, while the next copy is being written
	"save",
	"close",
	"copy fails",
	"copy works",
	"locked", // the file cannot be written
	"unlocked",
	"restart",
	"late", // the server stops answering
	"answer",
	"their edit",
	"edit copy", // the user writes in the newest copy
	"delete copy", // while the note still shows the same text
] as const;
type Step = (typeof STEPS)[number];

async function world() {
	const server = new Y.Doc();
	seedContentInto(server, server.getText("content"), THEIRS, false);
	const serverText = () => {
		const { order, values } = frontmatterOf(server);
		const body = server.getText("content").toString();
		return projectNote(order, values, body, rawFrontmatterOf(server));
	};
	const mine = ["plugin-content", "mood: bad", "mine: yes"];
	const theirs = ["api-content", "mood: good", "theirs: one"];
	const state = { copyFails: false, locked: false, late: false, midCopy: false, seq: 1 };
	const waiting: Array<() => void> = [];
	const answered = async () => {
		if (state.late) await new Promise<void>((r) => waiting.push(r));
	};
	let d: any;
	let id = "";
	let ed: ReturnType<typeof openEditors>;
	let pane: ReturnType<ReturnType<typeof openEditors>["open"]> | null = null;

	const outside = () => {
		pane?.save(); // unsaved typing would overwrite it, whatever we do
		const word = `outside${mine.length}`;
		mine.push(word);
		d.disk.set(P, `${d.disk.get(P)}${word}\n`);
		pane?.fileChanged();
		d.engine.handleModify(d.files.get(P));
	};
	const devices: any[] = [];
	const boot = (vault: any) => {
		devices.push(vault);
		d = vault;
		const live = d;
		const keep = d.engine.writeDriftConflictCopy;
		d.engine.writeDriftConflictCopy = async (...a: any[]) => {
			await settle(2);
			if (d !== live) return new Promise(() => {}); // killed meanwhile
			if (state.midCopy) {
				state.midCopy = false;
				outside();
			}
			if (state.copyFails) throw new Error("disk full");
			return keep(...a);
		};
		const write = d.app.vault.modify;
		d.app.vault.modify = async (f: any, text: string) => {
			if (state.locked && f.path === P) throw new Error("EBUSY");
			await write(f, text);
		};
		const full = () => Y.encodeStateAsUpdate(server);
		const docState = async () => {
			await answered();
			return { b64: toB64(full()), gen: 0, head: `h${state.seq}` };
		};
		d.engine.readServerDocState = docState;
		d.engine.setCrdtPorts({
			live: () => true,
			docState,
			create: async () => {
				await answered();
				return { docId: id, seeded: false, genesisOutcome: "occupied" };
			},
		});
		d.engine.socketConverge = async () => {
			await answered();
			if (d !== live) return;
			await d.reg.applyRemoteUpdate(id, full(), 0).catch(() => {});
			await d.engine.commitCrdtConvergence(id);
		};
		ed = openEditors(d);
	};
	const cold = async () => {
		const file = d.files.get(P);
		if (!d.engine.needsColdReconcile(P, d.disk.get(P))) return;
		if (d.engine.isLoadUndecided(id)) await d.engine.settleUndecided(id);
		else await d.engine.pushFile(file, true);
	};
	const restart = async () => {
		pane = null;
		ed.end();
		const rows = JSON.stringify(d.engine.exportSyncState());
		const old = d;
		boot(fmVault(Object.fromEntries(old.disk), 1000, old.ids));
		d.engine.importSyncState(JSON.parse(rows));
		void cold().catch(() => {});
	};

	const first = fmVault({ [P]: MINE }, Date.now() + 60_000);
	devices.push(first);
	id = first.ids.get(P) as string;
	(first.engine as any).writeDriftConflictCopy = () => new Promise(() => {}); // cut off here
	void (first.engine as any).applyPushedNoteUpdate(id, Y.encodeStateAsUpdate(server), "h", 0);
	for (let i = 0; i < 100 && !(first.engine as any).isLoadUndecided(id); i++) await settle(5);
	await settle(20);
	const rows = JSON.stringify((first.engine as any).exportSyncState());
	boot(fmVault({ [P]: MINE }, 1000, first.ids));
	d.engine.importSyncState(JSON.parse(rows));

	const newestCopy = (): string | undefined =>
		[...d.disk.keys()].filter((p: string) => p.includes(" (conflict ")).at(-1);
	const run: Record<Step, () => unknown> = {
		row: () => {
			const seq = ++state.seq;
			const row = { id, path: P, content: serverText(), content_hash: `h${seq}`, seq };
			void d.engine.applyChange({ ...row, version: seq, deleted: false }).catch(() => {});
		},
		open: () => {
			pane ??= ed.open(P);
		},
		type: () => {
			const word = `typed${mine.length}`;
			mine.push(word);
			if (pane) pane.type(pane.text().length, `${word}\n`);
			else {
				d.disk.set(P, `${d.disk.get(P)}${word}\n`);
				d.engine.handleModify(d.files.get(P));
			}
		},
		outside,
		"mid-copy": () => {
			state.midCopy = true;
		},
		save: () => pane?.save(),
		close: () => {
			pane?.close();
			pane = null;
		},
		"copy fails": () => {
			state.copyFails = true;
		},
		"copy works": () => {
			state.copyFails = false;
		},
		locked: () => {
			state.locked = true;
		},
		unlocked: () => {
			state.locked = false;
		},
		restart,
		late: () => {
			state.late = true;
		},
		answer: () => {
			state.late = false;
			for (const go of waiting.splice(0)) go();
		},
		"their edit": () => {
			const word = `theirs${theirs.length}`;
			theirs.push(word);
			const text = server.getText("content");
			text.insert(text.length, `${word}\n`);
		},
		"edit copy": () => {
			const copy = newestCopy();
			if (!copy) return;
			const word = `copy${mine.length}`;
			mine.push(word);
			d.disk.set(copy, `${d.disk.get(copy)}${word}\n`);
		},
		"delete copy": () => {
			const copy = newestCopy();
			if (copy && d.disk.get(copy) === d.disk.get(P)) d.disk.delete(copy);
		},
	};

	/** What this device has sent, or will: the server merges it. */
	const deliver = () => {
		const doc = d.reg.entries.get(id)?.doc;
		if (doc && !state.late) Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
	};
	const dump = async () =>
		JSON.stringify(
			{
				disk: d.disk.get(P),
				doc: await d.reg.projectedText(id),
				server: serverText(),
				copies: d.copies,
				row: d.engine.syncState.get(P),
				pane: pane?.text(),
				live: pane?.isLive(),
				issue: d.engine.issues.get(P)?.category,
			},
			null,
			1,
		);
	const check = async (): Promise<string[]> => {
		const doc = await d.reg.projectedText(id);
		const disk = d.disk.get(P) as string;
		const bad: string[] = [];
		const kept = [disk, doc, ...d.copies, pane?.text() ?? ""].join("\n");
		for (const x of mine) if (!kept.includes(x)) bad.push(`this device's "${x}" is gone`);
		const there = `${kept}\n${serverText()}`;
		for (const x of theirs) if (!there.includes(x)) bad.push(`the other's "${x}" is gone`);
		const texts: string[] = d.copies;
		if (new Set(texts).size < texts.length) bad.push("one text copied twice");
		// The doc may be ahead (unsaved typing, a locked file), never behind.
		const synced = d.engine.syncState.get(P)?.hash === fnv1a(disk);
		const missing = [...mine, ...theirs].filter((x) => disk.includes(x) && !doc.includes(x));
		if (synced && missing.length) bad.push("synced, not in the doc");
		return bad;
	};
	/** Everything works again: both sides must come together. */
	const finish = async (): Promise<string[]> => {
		for (const s of ["copy works", "unlocked", "answer", "save", "close"] as Step[]) {
			await run[s]();
			await settle();
		}
		await restart();
		await settle(60);
		run.row();
		// A busy machine takes longer; a note that stays apart never gets there.
		for (let i = 0; i < 60; i++) {
			await settle(i < 2 ? 30 : 50);
			deliver();
			const doc = await d.reg.projectedText(id);
			const together = [d.disk.get(P), serverText()].every((t) => sameNoteText(t, doc));
			if (together && !d.engine.isLoadUndecided(id)) break;
		}
		const bad = await check();
		const doc = await d.reg.projectedText(id);
		if (d.engine.isLoadUndecided(id)) bad.push("still undecided at the end");
		if (!sameNoteText(d.disk.get(P), doc)) bad.push("file and doc differ at the end");
		if (!sameNoteText(serverText(), doc)) bad.push("server and doc differ at the end");
		if (d.engine.issues.get(P)) bad.push("the Sync Center entry stays");
		return bad;
	};
	/** Shut down every session, killed ones too: their timers would go on in the
	 *  process this file shares with the other tests. */
	const end = async () => {
		ed.end();
		for (const v of devices) {
			v.engine.destroy();
			await v.reg.destroyAll();
		}
	};
	return { run, check, dump, deliver, finish, end };
}

const env = process.env;

/** Null when the order is fine, else what went wrong, and after which step. */
async function broken(order: Step[]): Promise<string | null> {
	const w = await world();
	const all = new Map<string, string>();
	try {
		for (const [i, step] of order.entries()) {
			await w.run[step]();
			await settle();
			w.deliver();
			const bad = await w.check();
			if (env.ORDER) process.stdout.write(`-- ${step} ${await w.dump()}\n`);
			for (const b of bad) if (!all.has(b)) all.set(b, `after step ${i + 1}`);
		}
		const last = await w.finish();
		if (env.ORDER) process.stdout.write(`-- end ${await w.dump()}\n`);
		for (const b of last) if (!all.has(b)) all.set(b, "once all works");
		const bad = [...all].map(([what, when]) => `${what} (${when})`);
		return bad.length ? `${order.join(", ")}: ${bad.join("; ")}` : null;
	} finally {
		await w.end();
	}
}

const random = (seed: number) => {
	let a = seed * 0x9e3779b1;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};
const RUNS = Number(env.ORDER_RUNS ?? 60);
const FROM = Number(env.ORDER_FROM ?? 1);
const orders: Step[][] = env.ORDER
	? [env.ORDER.split(",").map((s: string) => s.trim() as Step)]
	: [
			...STEPS.map((a) => [a]),
			// Slow (225 more), so by hand: ORDER_PAIRS=1.
			...(env.ORDER_PAIRS ? STEPS.flatMap((a) => STEPS.map((b) => [a, b])) : []),
			...Array.from({ length: RUNS }, (_, i) => {
				const next = random(FROM + i);
				return Array.from(
					{ length: 4 },
					() => STEPS[Math.floor(next() * STEPS.length)] as Step,
				);
			}),
		];

// The two losses of the review at 7a511721, always tried.
const KNOWN: Step[][] = [
	["row", "type", "type"],
	["copy fails", "open", "save"],
];

test.each(KNOWN.map((o) => [o.join(", "), o] as const))("%s", async (_name, order) => {
	expect(await broken(order)).toBeNull();
});

test(`${orders.length} orders`, async () => {
	const failures: string[] = [];
	for (const order of orders) {
		const bad = await broken(order);
		if (bad) failures.push(bad);
	}
	if (failures.length)
		throw new Error(`ORDERS BROKEN ${failures.length}\n${failures.join("\n")}`);
}, 600_000);
