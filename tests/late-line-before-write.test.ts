/** #813: a line saved to a synced, closed note while a server update is being
 *  written to it. The write replaces only text the note's doc has taken in;
 *  anything newer is merged first (or kept as a copy), never overwritten. */

import { expect, mock, test } from "bun:test";
import { TFolder } from "obsidian";
import * as Y from "yjs";
import { seedContentInto } from "../src/crdt/note-seed";
import { MAX_CRDT_NOTE_BYTES } from "../src/sync";
import { fmVault } from "./helpers/first-sync-fm";
import { openEditors } from "./helpers/open-editor";
import { times } from "./helpers/times";

const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const BODY = "# Note\n\nfirst\n";
const LATE = "typed late\n";
let seq = 0;

/** One synced, closed note, and a server doc that has moved on. */
async function synced(path = `Late/${++seq}.md`, body = BODY) {
	const d = fmVault({ [path]: body });
	const id = d.ids.get(path) as string;
	const server = new Y.Doc();
	seedContentInto(server, server.getText("content"), body, false);
	const state = () => Y.encodeStateAsUpdate(server);
	d.engine.setCrdtEnrollment({ enroll: mock(), reset: mock() });
	d.engine.setCrdtPorts({
		live: () => true,
		create: async () => {
			throw new Error("no create");
		},
		docState: async () => ({
			b64: Buffer.from(state()).toString("base64"),
			head: "h",
			gen: 0,
		}),
	});
	const file = d.files.get(path) as any;
	/** `edit(n, now)` runs just before the n-th disk write compares or lands. */
	let edit: (n: number, now: string) => string | undefined = () => undefined;
	let writes = 0;
	const before = () => {
		const now = d.disk.get(path) as string;
		const next = edit(++writes, now);
		if (next !== undefined) d.disk.set(path, next);
	};
	const modify = d.app.vault.modify;
	d.app.vault.modify = async (f: any, text: string) => {
		before();
		return modify(f, text);
	};
	d.app.vault.process = async (f: any, fn: (now: string) => string) => {
		before();
		const text = fn(d.disk.get(f.path) as string);
		d.disk.set(f.path, text);
		return text;
	};
	await d.engine.applyPushedNoteUpdate(id, state(), "h", 0);
	await settle();
	writes = 0;
	return {
		...d,
		id,
		path,
		file,
		server,
		onWrite: (fn: typeof edit) => {
			edit = fn;
		},
		writes: () => writes,
		update: (at: number, text: string) => {
			server.getText("content").insert(at, text);
			return d.engine.applyPushedNoteUpdate(id, state(), `h${++seq}`, 0);
		},
		/** The server's text through the note's room, which looks at no file. */
		room: () => d.reg.applyRemoteUpdate(id, state(), 0),
		end: async () => {
			await d.reg.destroyAll();
			d.engine.destroy();
		},
	};
}

test("an update with nothing typed is written once, with no copy", async () => {
	const n = await synced();
	await n.update(0, "from the server\n");
	await settle();
	expect(n.disk.get(n.path)).toBe(`from the server\n${BODY}`);
	expect(n.writes()).toBe(1);
	expect(n.copies).toEqual([]);
	await n.end();
});

for (const when of ["right before the write", "right after the first read"]) {
	for (const event of [true, false]) {
		test(`a line saved ${when} is merged (event: ${event})`, async () => {
			const n = await synced();
			const save = () => {
				n.disk.set(n.path, `${n.disk.get(n.path)}${LATE}`);
				if (event) n.engine.handleModify(n.file);
			};
			if (when === "right before the write") {
				n.onWrite((k, now) => {
					if (k !== 1) return undefined;
					if (event) n.engine.handleModify(n.file);
					return now + LATE;
				});
			} else {
				const read = n.app.vault.cachedRead;
				let reads = 0;
				n.app.vault.cachedRead = async (f: any) => {
					const text = await read(f);
					if (++reads === 1) save();
					return text;
				};
			}
			await n.update(0, "from the server\n");
			await settle(120);
			const want = `from the server\n${BODY}${LATE}`;
			expect(n.disk.get(n.path)).toBe(want);
			// In the doc too, so it reaches the other devices.
			expect(await n.reg.projectedText(n.id)).toBe(want);
			expect(n.copies).toEqual([]);
			await n.end();
		});
	}
}

test("a late edit of the line the server changed is kept as one copy", async () => {
	const n = await synced();
	n.onWrite((k) => (k === 1 ? "# Note\n\nmine\n" : undefined));
	n.server.getText("content").delete(8, 5);
	await n.update(8, "theirs");
	await settle(120);
	const text = n.disk.get(n.path) as string;
	expect(text).toContain("theirs");
	expect(await n.reg.projectedText(n.id)).toBe(text);
	const all = [text, ...n.copies].join("\n");
	expect(all).toContain("mine");
	expect(n.copies.length).toBeLessThanOrEqual(1);
	await n.end();
});

test("a file that keeps changing is left alone, and the update is not acknowledged", async () => {
	const n = await synced();
	n.onWrite((k, now) => `${now}line ${k}\n`);
	await n.update(0, "from the server\n").catch(() => {});
	await settle(120);
	const typed = n.writes();
	expect(typed).toBeLessThanOrEqual(12); // it gives up
	const all = [n.disk.get(n.path) as string, ...n.copies].join("\n");
	for (let k = 1; k <= typed; k++) expect(times(all, `line ${k}\n`)).toBe(1);
	// Quiet again: the next update brings both sides together.
	n.onWrite(() => undefined);
	await n.update(0, "again\n");
	await settle(120);
	const text = n.disk.get(n.path) as string;
	expect(text).toContain("again\nfrom the server\n");
	for (let k = 1; k <= typed; k++) expect(times(text, `line ${k}\n`)).toBe(1);
	expect(await n.reg.projectedText(n.id)).toBe(text);
	await n.end();
});

test("the last of many edits is taken in while an update is written: the update is written too (#971)", async () => {
	const n = await synced();
	// One edit lands once the update is in the doc, the next two each right before a write.
	const save = (now: string, line: string) => {
		n.engine.handleModify(n.file);
		return `${now}${line}\n`;
	};
	n.onWrite((k, now) => (k <= 2 ? save(now, `line ${k}`) : undefined));
	const reg = n.reg as any;
	const flush = reg.queueFlush.bind(reg);
	reg.queueFlush = (...args: unknown[]) => {
		n.disk.set(n.path, save(n.disk.get(n.path) as string, "line 0"));
		reg.queueFlush = flush;
		flush(...args);
	};
	await n.update(0, "from the server\n").catch(() => {});
	await settle(200);
	const want = `from the server\n${BODY}line 0\nline 1\nline 2\n`;
	expect(await n.reg.projectedText(n.id)).toBe(want);
	expect(n.disk.get(n.path)).toBe(want);
	expect(n.copies).toEqual([]);
	await n.end();
});

test("a late canvas change is kept as a copy", async () => {
	const card = (id: string) => ({ id, type: "text", text: id, x: 0, y: 0, width: 1, height: 1 });
	const canvas = (...ids: string[]) => JSON.stringify({ nodes: ids.map(card), edges: [] });
	const path = `Late/${++seq}.canvas`;
	const d = fmVault({ [path]: canvas("a") });
	const mine = canvas("a", "mine");
	d.engine.recordCrdtBaseline(path, canvas("a"));
	let late = true;
	d.app.vault.process = async (f: any, fn: (now: string) => string) => {
		if (late) d.disk.set(path, mine);
		late = false;
		const text = fn(d.disk.get(f.path) as string);
		d.disk.set(f.path, text);
		return text;
	};
	await d.reg.getDoc(d.ids.get(path) as string);
	await d.engine.flushFromCrdt(path, canvas("a", "theirs"));
	expect(d.disk.get(path)).toContain("theirs");
	expect(d.copies).toEqual([mine]);
	await d.reg.destroyAll();
	d.engine.destroy();
});

test("properties only: a late line does not bring back the old properties", async () => {
	const n = await synced(undefined, "---\nstatus: a\n---\n");
	seedContentInto(n.server, n.server.getText("content"), "---\nstatus: b\n---\n", true);
	n.onWrite((k, now) => (k === 1 ? now + LATE : undefined));
	await n.room();
	await settle(120);
	n.engine.handleModify(n.file);
	await settle(120);
	const want = `---\nstatus: b\n---\n${LATE}`;
	expect(await n.reg.projectedText(n.id)).toBe(want);
	expect(n.disk.get(n.path)).toBe(want);
	await n.end();
});

test("an edit the catch-up already copied is not copied again", async () => {
	const n = await synced();
	n.disk.set(n.path, "# Note\n\nmine\n");
	n.server.getText("content").delete(8, 5);
	n.server.getText("content").insert(8, "theirs");
	await n.engine.applyChange(row(n, "# Note\n\ntheirs\n"));
	expect(n.copies).toEqual(["# Note\n\nmine\n"]);
	await n.room();
	await settle(120);
	expect(n.copies).toEqual(["# Note\n\nmine\n"]);
	expect(n.disk.get(n.path)).toBe("# Note\n\ntheirs\n");
	await n.end();
});

test("a late edit over the size limit goes to a copy, never into the doc", async () => {
	const n = await synced();
	const big = BODY + `${"x".repeat(1023)}\n`.repeat(MAX_CRDT_NOTE_BYTES / 1024 + 10);
	n.disk.set(n.path, big);
	await n.update(0, "from the server\n");
	await settle(120);
	expect(n.copies.map((c) => c === big)).toEqual([true]);
	expect(n.disk.get(n.path)).toBe(`from the server\n${BODY}`);
	expect((await n.reg.projectedText(n.id)).length).toBeLessThan(100);
	await n.end();
});

for (const typed of ["", "mine "]) {
	test(`closed while another device types, its last save not handled yet: no copy (typed: ${typed !== ""})`, async () => {
		const n = await synced(undefined, "# Note\n\nline\n");
		const { open, end } = openEditors(n as any);
		const pane = open(n.path);
		await settle();
		let at = 13;
		if (typed) {
			pane.type(at, typed);
			pane.save();
			await settle();
			Y.applyUpdate(n.server, await n.reg.encodeStateAsUpdate(n.id));
			at += typed.length;
		}
		const more = async (text: string) => {
			await n.update(at, text);
			at += text.length;
		};
		await more("hel");
		pane.save();
		await settle();
		await more("lo");
		n.disk.set(n.path, pane.text()); // the save on close; its event is still to come
		(pane as any).save = () => {};
		await more(" wor");
		pane.close();
		await settle(120);
		n.engine.handleModify(n.file);
		await settle(120);
		end();
		expect(n.disk.get(n.path)).toBe(`# Note\n\nline\n${typed}hello wor`);
		expect(await n.reg.projectedText(n.id)).toBe(n.disk.get(n.path) as string);
		expect(n.copies).toEqual([]);
		await n.end();
	});
}

for (const where of ["start", "end"]) {
	test(`the file put back to what an editor held long ago is kept as a copy (server edits the ${where})`, async () => {
		const n = await synced();
		const { open, end } = openEditors(n as any);
		const pane = open(n.path);
		await settle();
		pane.type(14, "mine\n");
		const held = pane.text();
		pane.save();
		await settle();
		Y.applyUpdate(n.server, await n.reg.encodeStateAsUpdate(n.id));
		await n.update(0, "r1\n");
		await settle();
		pane.close();
		await settle();
		end();
		const entry = (n.reg as any).entries.get(n.id);
		if (entry) entry.localHeadAt = 0; // past the editor's window
		const before = n.writes();
		n.onWrite((k) => (k === before + 1 ? held : undefined));
		await n.update(where === "start" ? 0 : n.server.getText("content").length, "r2\n");
		await settle(120);
		expect(n.copies).toEqual([held]);
		expect(n.disk.get(n.path)).toContain("r1\n");
		expect(n.disk.get(n.path)).toContain("r2\n");
		await n.end();
	});
}

test("a CRLF file takes an update, and a late line", async () => {
	const crlf = await synced(undefined, "# Note\r\n\r\nfirst\r\n");
	crlf.onWrite((k, now) => (k === 1 ? `${now}typed late\r\n` : undefined));
	await crlf.update(0, "from the server\n");
	await settle(120);
	expect(crlf.disk.get(crlf.path)?.replace(/\r/g, "")).toBe(`from the server\n${BODY}${LATE}`);
	expect(crlf.copies).toEqual([]);
	await crlf.end();
});

test("an edit already on disk, with no merge base, goes in before the update", async () => {
	const n = await synced();
	await n.reg.setMergeBase(n.id, null);
	n.disk.set(n.path, "something else\n");
	n.server.getText("content").insert(0, "from the server\n");
	await n.room();
	await settle(120);
	// Read before the merge (#831): the doc holds only the old text then.
	expect(n.copies).toEqual([]);
	expect(n.disk.get(n.path)).toBe("from the server\nsomething else\n");
	await n.end();
});

const row = (n: { id: string; path: string }, content: string, k = 50) => ({
	id: n.id,
	path: n.path,
	title: "x",
	content,
	folder: "Late",
	tags: [],
	mtime: 1,
	updated_at: "2026-01-01T00:00:00Z",
	deleted: false,
	version: 9,
	seq: k,
	content_hash: `new${k}`,
});

/** The user's late save took text out; the server typed beside it. */
for (const [name, base, mine, theirs] of [
	["a word", "do not ship it\n", "do ship it\n", "do not ever ship it\n"],
	["a line", "a\nsecret line\nb\n", "a\nb\n", "a\nsecret line, longer\nb\n"],
	["a digit", "price 15 each\n", "price 1 each\n", "price 157 each\n"],
] as const) {
	test(`a late deletion of ${name} the server edited beside is not undone silently`, async () => {
		const n = await synced(undefined, base);
		const text = n.server.getText("content");
		text.delete(0, text.length);
		text.insert(0, theirs);
		n.onWrite((k) => (k === 1 ? mine : undefined));
		await n.room();
		await settle(120);
		const disk = n.disk.get(n.path) as string;
		expect(disk === mine || n.copies.includes(mine)).toBe(true);
		await n.end();
	});
}

test("no merge base: a deletion far from the server's edit is not undone silently", async () => {
	const base =
		"# Note\n\nkeep all of the words here\n\nremove this paragraph\n\nthe very end of it\n";
	const mine = "# Note\n\nkeep all of the words here\n\nthe very end of it\n";
	const n = await synced(undefined, base);
	await n.reg.setMergeBase(n.id, null);
	n.disk.set(n.path, mine);
	n.server.getText("content").insert(0, "from the server\n");
	await n.room();
	await settle(120);
	const disk = n.disk.get(n.path) as string;
	expect(!disk.includes("remove this") || n.copies.includes(mine)).toBe(true);
	await n.end();
});

test("a doc that will not load does not cost the catch-up its converge", async () => {
	const n = await synced();
	n.disk.set(n.path, "# Note\n\nmine\n");
	const entry = (n.reg as any).entry.bind(n.reg);
	(n.reg as any).entry = async () => {
		throw new Error("IndexedDB is not available");
	};
	await n.engine.applyChange(row(n, "# Note\n\ntheirs\n")).catch(() => {});
	const staged = n.engine.pendingConvergence.has(n.id);
	(n.reg as any).entry = entry;
	expect(staged).toBe(true);
	await n.end();
});

test("a catch-up over many diverged notes does not hold a doc for each", async () => {
	const N = 60;
	const notes = Object.fromEntries(
		Array.from({ length: N }, (_, i) => [`Many/${i}.md`, "# Note\n\nmine\n"]),
	);
	const d = fmVault(notes);
	d.engine.setCrdtEnrollment({ enroll: mock(), reset: mock() });
	for (const p of d.ids.keys()) d.engine.recordCrdtBaseline(p, BODY);
	let k = 100;
	for (const [path, id] of d.ids)
		await d.engine.applyChange(row({ id, path }, "# Note\n\ntheirs\n", ++k));
	const held = (d.reg as any).entries.size;
	expect(d.copies.length).toBe(N);
	expect(held).toBeLessThan(N / 2);
	await d.reg.destroyAll();
	d.engine.destroy();
});

/** As Obsidian 1.12.7 does it: `read` drops a byte-order mark, `process` hands
 *  over the raw text and caches what its callback returned, written or not. */
function bomFile(n: Awaited<ReturnType<typeof synced>>) {
	const strip = (t: string) => t.replace(/^\uFEFF/, "");
	let cache: string | null = null;
	n.disk.set(n.path, `\uFEFF${n.disk.get(n.path)}`);
	n.app.vault.read = async (f: any) => {
		cache = strip(n.disk.get(f.path) as string);
		return cache;
	};
	n.app.vault.cachedRead = async (f: any) => cache ?? n.app.vault.read(f);
	const process = n.app.vault.process;
	n.app.vault.process = async (f: any, fn: any) => {
		cache = await process(f, fn);
		return cache;
	};
	return { changed: () => (cache = null) };
}
const FM = "---\nstatus: a\n---\nbody\n";

test("a file with a byte-order mark takes an update, and a late line", async () => {
	const n = await synced(undefined, FM);
	bomFile(n);
	n.onWrite((k, now) => (k === 1 ? now + LATE : undefined));
	await n.update(0, "from the server\n");
	await settle(120);
	const want = `---\nstatus: a\n---\nfrom the server\nbody\n${LATE}`;
	expect(await n.reg.projectedText(n.id)).toBe(want);
	expect(n.disk.get(n.path)).toBe(want);
	expect(n.copies).toEqual([]);
	await n.end();
});

test("a copied catch-up edit the user goes on typing in keeps the new text", async () => {
	const n = await synced();
	const mine = "# Note\n\nmine\n";
	n.disk.set(n.path, mine);
	const t = n.server.getText("content");
	t.delete(8, 5);
	t.insert(8, "theirs");
	await n.engine.applyChange(row(n, "# Note\n\ntheirs\n"));
	n.disk.set(n.path, `${mine}${LATE}`);
	await n.room();
	await settle(120);
	const disk = n.disk.get(n.path) as string;
	// The update's word goes in where "first" was, at the end of the line (#831).
	expect([disk, ...n.copies].join("")).toContain(LATE.trim());
	await n.end();
});

test("a late line merged and written, then undone by the user: that undo counts", async () => {
	const n = await synced();
	n.onWrite((k, now) => (k === 1 ? now + LATE : undefined));
	await n.update(0, "one\n");
	await settle(120);
	const undone = BODY + LATE; // the text merged above, now without the server's line
	expect(n.disk.get(n.path)).toBe(`one\n${undone}`);
	n.onWrite(() => undefined);
	n.disk.set(n.path, undone);
	n.server.getText("content").insert(n.server.getText("content").length, "two\n");
	await n.room(); // looks at no file first
	await settle(120);
	const text = n.disk.get(n.path) as string;
	expect(text).toContain("two\n");
	expect(!text.includes("one\n") || n.copies.includes(undone)).toBe(true);
	expect(await n.reg.projectedText(n.id)).toBe(text);
	await n.end();
});

test("a late line taken back between two tries of the write stays gone", async () => {
	const n = await synced();
	n.onWrite((k, now) => (k === 1 ? now + LATE : k === 2 ? BODY : undefined));
	await n.update(0, "from the server\n");
	await settle(120);
	n.engine.handleModify(n.file);
	await settle(120);
	const disk = n.disk.get(n.path) as string;
	expect({ back: disk.includes(LATE), copies: n.copies.length }).toEqual({
		back: false,
		copies: 0,
	});
	await n.end();
});

test("a late line taken back after the write failed stays gone", async () => {
	const n = await synced();
	n.onWrite((k, now) => {
		if (k === 1) return now + LATE;
		if (k === 2) throw new Error("EBUSY");
		return undefined;
	});
	await n.update(0, "from the server\n").catch(() => {});
	await settle(120);
	expect(n.disk.get(n.path)).toBe(BODY + LATE); // write failed, file as the user left it
	n.disk.set(n.path, BODY); // the user takes the line out and saves
	n.engine.handleModify(n.file);
	await settle(200);
	await n.update(0, "again\n");
	await settle(200);
	expect((n.disk.get(n.path) as string).includes(LATE)).toBe(false);
	await n.end();
});

test("frontmatter the codec rewrites: closed while another device types, no copy", async () => {
	const fm = '---\ntags: [a, b]\ntitle: "Hello"\n---\n';
	const n = await synced(undefined, `${fm}line\n`);
	const { open, end } = openEditors(n as any);
	const pane = open(n.path);
	await settle();
	await n.update(4, "hel");
	pane.save();
	await settle();
	await n.update(7, "lo");
	n.disk.set(n.path, pane.text());
	(pane as any).save = () => {};
	await n.update(9, " wor");
	pane.close();
	await settle(120);
	n.engine.handleModify(n.file);
	await settle(120);
	end();
	expect(n.disk.get(n.path)).toContain("linehello wor");
	expect(n.copies.length).toBe(0);
	await n.end();
});

test("a mark does not outlive a baseline moved without a base (quiet record)", async () => {
	const n = await synced();
	const mine = "# Note\n\nmine\n";
	n.disk.set(n.path, mine);
	n.reg.markTakenIn(n.id, mine);
	n.engine.patchSyncedRow(n.path, { hash: 12345 });
	expect(n.reg.hasTakenIn(n.id, mine)).toBe(false);
	await n.end();
});

test("the put-back text is not overwritten without a new copy", async () => {
	const n = await synced();
	const mine = "# Note\n\nmine\n";
	const theirs = "# Note\n\ntheirs\n";
	n.engine.syncState.set(n.path, { ...n.engine.syncState.get(n.path), serverHash: undefined });
	n.disk.set(n.path, mine);
	await n.engine.applyChange(row(n, theirs, 50));
	n.disk.set(n.path, theirs);
	await n.engine.applyChange(row(n, theirs, 51));
	n.copies.length = 0; // conflict settled: the user deleted the copy
	n.disk.set(n.path, mine);
	const t = n.server.getText("content");
	t.delete(8, 5);
	t.insert(8, "theirs");
	await n.room();
	await settle(120);
	n.engine.handleModify(n.file);
	await settle(120);
	expect([n.disk.get(n.path), ...n.copies].join("")).toContain("mine");
	await n.end();
});

/** Every read takes `ms`, as on a phone or a network drive. */
function slowReads(n: Awaited<ReturnType<typeof synced>>, ms = 20) {
	for (const name of ["cachedRead", "read"] as const) {
		const read = n.app.vault[name];
		n.app.vault[name] = async (f: any) => {
			const text = await read(f);
			await settle(ms);
			return text;
		};
	}
}

/** The server's doc once it has what this device's doc holds. */
async function onServer(n: Awaited<ReturnType<typeof synced>>) {
	Y.applyUpdate(n.server, await n.reg.encodeStateAsUpdate(n.id));
	return n.server.getText("content").toString();
}

for (const event of [true, false]) {
	test(`slow reads: a line saved at any moment of an update is kept once (event: ${event})`, async () => {
		for (let at = 0; at <= 200; at += 10) {
			const n = await synced();
			slowReads(n);
			const update = n.update(0, "from the server\n").catch(() => {});
			await settle(at);
			n.disk.set(n.path, `${n.disk.get(n.path)}${LATE}`);
			if (event) n.engine.handleModify(n.file);
			await update;
			await settle(150);
			// Saved after the write: an ordinary edit, sent by its own event.
			if (!event) n.engine.handleModify(n.file);
			await settle(150);
			const want = `from the server\n${BODY}${LATE}`;
			// A busy machine sends later, never not at all.
			for (let ms = 0; ms < 5_000 && (await onServer(n)) !== want; ms += 50) await settle(50);
			expect({ at, disk: n.disk.get(n.path) }).toEqual({ at, disk: want });
			expect({ at, server: await onServer(n) }).toEqual({ at, server: want });
			expect({ at, copies: n.copies }).toEqual({ at, copies: [] });
			await n.end();
		}
	}, 60_000);
}

test("two saves in a row, each during a try of the write, are both merged", async () => {
	const n = await synced();
	n.onWrite((k, now) => (k <= 2 ? `${now}line ${k}\n` : undefined));
	await n.update(0, "from the server\n");
	await settle(120);
	const want = `from the server\n${BODY}line 1\nline 2\n`;
	expect(n.disk.get(n.path)).toBe(want);
	expect(await onServer(n)).toBe(want);
	expect(n.copies).toEqual([]);
	await n.end();
});

test("typing on in a line the server changed makes one copy, not one per save", async () => {
	const n = await synced();
	const words = ["m", "mi", "min", "mine"].map((w) => `# Note\n\n${w}\n`);
	n.onWrite((k) => words[k - 1]);
	n.server.getText("content").delete(8, 5);
	await n.update(8, "theirs").catch(() => {});
	await settle(150);
	n.engine.handleModify(n.file);
	await settle(150);
	const all = [n.disk.get(n.path) as string, ...n.copies].join("\n");
	expect(all).toContain("mine");
	expect(all).toContain("theirs");
	expect(n.copies.length).toBeLessThanOrEqual(1);
	expect(await n.reg.projectedText(n.id)).toBe(n.disk.get(n.path) as string);
	await n.end();
});

test("another sync tool replaces the file: seen past Obsidian's cache, and merged", async () => {
	const n = await synced();
	let cache = n.disk.get(n.path) as string; // refreshed by Obsidian's watcher only
	n.app.vault.cachedRead = async () => cache;
	n.app.vault.read = async (f: any) => (cache = n.disk.get(f.path) as string);
	n.disk.set(n.path, BODY + LATE);
	await n.update(0, "from the server\n");
	await settle(120);
	const want = `from the server\n${BODY}${LATE}`;
	expect(n.disk.get(n.path)).toBe(want);
	expect(await onServer(n)).toBe(want);
	expect(n.copies).toEqual([]);
	await n.end();
});

test("a sync tool that puts its own text back every time does not loop", async () => {
	const n = await synced();
	const tool = BODY + LATE;
	n.onWrite(() => tool);
	await n.update(0, "from the server\n").catch(() => {});
	await settle(300);
	const writes = n.writes();
	expect(writes).toBeLessThanOrEqual(12);
	await settle(300);
	expect(n.writes()).toBe(writes); // quiet: nobody writes on their own
	const doc = await n.reg.projectedText(n.id);
	expect(times(doc, LATE)).toBe(1);
	expect(times(doc, "from the server\n")).toBe(1);
	expect(n.copies.length).toBeLessThanOrEqual(1);
	await n.end();
});

for (const who of ["the user", "another program"]) {
	test(`open in a pane: a line ${who} saves while new properties are written is kept`, async () => {
		const n = await synced(undefined, FM);
		const { open, end } = openEditors(n as any);
		const pane = open(n.path);
		await settle();
		const before = n.writes();
		let late = false;
		n.onWrite((k, now) => {
			if (k !== before + 1) return undefined;
			late = true;
			if (who === "the user") {
				pane.type(pane.text().length, LATE);
				pane.save();
				return n.disk.get(n.path);
			}
			setTimeout(() => {
				pane.fileChanged(); // Obsidian loads what changed on disk
				n.engine.handleModify(n.file);
			}, 20);
			return now + LATE;
		});
		seedContentInto(n.server, n.server.getText("content"), FM.replace("a\n", "b\n"), true);
		await n.room();
		await settle(500);
		pane.save();
		await settle(120);
		expect(late).toBe(true);
		const want = FM.replace("a\n", "b\n") + LATE;
		expect(n.disk.get(n.path)).toBe(want);
		expect(await n.reg.projectedText(n.id)).toBe(want);
		expect(pane.text()).toBe(want);
		expect(n.copies).toEqual([]);
		pane.close();
		end();
		await n.end();
	});
}

test("a file no sync has recorded: text that lands under the write is kept", async () => {
	const n = await synced();
	n.engine.syncState.delete(n.path);
	n.onWrite((k, now) => (k === 1 ? now + LATE : undefined));
	await n.engine.flushFromCrdt(n.path, "x");
	await n.room();
	await settle(120);
	n.server.getText("content").insert(0, "from the server\n");
	n.engine.syncState.delete(n.path);
	const next = n.writes() + 1;
	n.onWrite((k, now) => (k === next ? `${now}again\n` : undefined));
	await n.room();
	await settle(120);
	expect([n.disk.get(n.path), ...n.copies].join("")).toContain("again\n");
	expect(n.disk.get(n.path)).toContain("from the server\n");
	await n.end();
});

/** The writes that do not come from `writeCrdtNote`'s own read of the file. */
test("a note sync keeps without a doc (REST only): a late line gets one copy", async () => {
	const n = await synced();
	n.engine.isCrdtEligiblePath = () => false;
	n.onWrite((k, now) => (k === 1 ? now + LATE : undefined));
	await n.engine.applyChange(row(n, "theirs\n"));
	expect(n.disk.get(n.path)).toBe("theirs\n");
	expect(n.copies).toEqual([BODY + LATE]);
	await n.end();
});

test("a file that appears under the create of a new note is kept as one copy", async () => {
	const n = await synced();
	const path = `Late/${++seq}.md`;
	n.map.set(path, `raced-${seq}`);
	const create = n.app.vault.create;
	n.app.vault.create = async (p: string, text: string) => {
		if (p === path && !n.disk.has(path)) await create(path, "made by hand\n");
		return create(p, text);
	};
	await n.engine.flushFromCrdt(path, "theirs\n");
	expect(n.disk.get(path)).toBe("theirs\n");
	expect(n.copies).toEqual(["made by hand\n"]);
	await n.end();
});

test("a file our own folder move carried away: a late line is merged", async () => {
	const n = await synced();
	const old = "Old/gone.md";
	n.engine.fileMovedByPendingOp = (p: string) => (p === old ? n.file : null);
	n.server.getText("content").insert(0, "from the server\n");
	n.engine.syncBlocked = true; // the update is in the doc, its write is not done
	await n.room().catch(() => {});
	n.engine.syncBlocked = false;
	const next = n.writes() + 1;
	n.onWrite((k, now) => (k === next ? now + LATE : undefined));
	const wrote = await n.engine.createFileWithFolders(old, "x", () => n.reg.projectedText(n.id));
	const want = `from the server\n${BODY}${LATE}`;
	expect(wrote?.disk).toBe(want);
	expect(n.disk.get(n.path)).toBe(want);
	expect(n.copies).toEqual([]);
	await n.end();
});

test("a file that follows its note's new name: a late line is kept", async () => {
	const n = await synced();
	const next = n.writes() + 1;
	n.onWrite((k, now) => (k === next ? now + LATE : undefined));
	const mine = `${BODY}mine\n`;
	n.disk.set(n.path, mine);
	n.engine.baseStore = { get: () => ({ content: BODY }), rename() {}, delete() {}, set() {} };
	const kept = await n.engine.keepUnpushedEditOnMove(
		n.path,
		n.path,
		n.file,
		`from the server\n${BODY}`,
		mine,
	);
	expect(kept).toBe(`from the server\n${mine}${LATE}`);
	expect(n.disk.get(n.path)).toBe(kept);
	await n.end();
});

test("a note deleted between two tries of the write does not come back", async () => {
	const n = await synced();
	n.onWrite((k, now) => {
		if (k !== 1) return undefined;
		// Saved, then deleted before the write looks again.
		queueMicrotask(() => n.disk.delete(n.path));
		return now + LATE;
	});
	await n.update(0, "from the server\n").catch(() => {});
	await settle(120);
	expect(n.disk.has(n.path)).toBe(false);
	await n.end();
});

for (const half of ["due", "aliases: [one, two"]) {
	test(`a late save with a property still being typed is kept as one copy (${half})`, async () => {
		const n = await synced(undefined, FM);
		const mine = `---\nstatus: a\n${half}\n---\nbody\n`; // no YAML the codec can read
		n.onWrite((k) => (k === 1 ? mine : undefined));
		await n.update(0, "from the server\n");
		await settle(120);
		expect(n.copies).toEqual([mine]);
		expect(n.disk.get(n.path)).toBe("---\nstatus: a\n---\nfrom the server\nbody\n");
		expect(await onServer(n)).toContain("from the server\n");
		await n.end();
	});
}

test("a block that was unreadable before too: a late line in the body is merged", async () => {
	const broken = "---\nstatus: a\ndue\n---\nbody\n";
	const n = await synced(undefined, broken);
	n.onWrite((k, now) => (k === 1 ? now + LATE : undefined));
	await n.update(n.server.getText("content").length, "from the server\n").catch(() => {});
	await settle(120);
	expect([n.disk.get(n.path), ...n.copies].join("\n")).toContain(LATE);
	await n.end();
});

/** Rename the note's file as Obsidian does: the file object follows. */
async function rename(n: Awaited<ReturnType<typeof synced>>, to: string) {
	n.disk.set(to, n.disk.get(n.path) as string);
	n.disk.delete(n.path);
	n.file.path = to;
	n.files.set(to, n.file);
	n.files.delete(n.path);
	await n.engine.handleRename(n.file, n.path).catch(() => {});
}

test("slow reads: a line saved just before a rename, during an update, is kept once", async () => {
	for (let at = 0; at <= 90; at += 6) {
		const n = await synced();
		slowReads(n, 10);
		const update = n.update(0, "from the server\n").catch(() => {});
		await settle(at);
		const to = `Renamed/${seq}.md`;
		n.disk.set(n.path, `${n.disk.get(n.path)}${LATE}`);
		await settle(4);
		await rename(n, to);
		await update;
		await settle(150);
		// The save's own event, which Obsidian sends for the file's new path.
		n.engine.handleModify(n.file);
		await settle(150);
		expect({ at, late: times([...n.disk.values()].join("\n"), LATE) }).toEqual({ at, late: 1 });
		// The update may have been refused under the rename: the next brings it.
		n.server.getText("content").insert(0, "next\n");
		const state = Y.encodeStateAsUpdate(n.server);
		await n.engine.applyPushedNoteUpdate(n.id, state, `h${++seq}`, 0);
		await settle(100);
		const want = `next\nfrom the server\n${BODY}${LATE}`;
		expect({ at, text: n.disk.get(to) }).toEqual({ at, text: want });
		expect({ at, server: await onServer(n) }).toEqual({ at, server: want });
		await n.end();
	}
}, 60_000);

test("slow reads: our own folder move during an update: the moved file gets it", async () => {
	for (let at = 0; at <= 60; at += 3) {
		const n = await synced();
		n.engine.setCrdtPorts({ folderOp: async () => ({ kind: "retry" }) });
		n.engine.learnFolders([{ id: "f1", parent_id: null, name: "Late" }]);
		await n.engine.setFolderOpsEnabled(true);
		slowReads(n, 10);
		const update = n.update(0, "from the server\n");
		await settle(at);
		const to = n.path.replace("Late/", "Moved/");
		n.disk.set(to, n.disk.get(n.path) as string);
		n.disk.delete(n.path);
		n.file.path = to;
		n.files.set(to, n.file);
		n.files.delete(n.path);
		await n.engine.handleRename(new TFolder("Moved", [n.file]), "Late");
		await update;
		await settle(150);
		expect({ at, files: [...n.disk] }).toEqual({
			at,
			files: [[to, `from the server\n${BODY}`]],
		});
		await n.end();
	}
}, 60_000);

test("a late line merged while the note channel is down is queued", async () => {
	const n = await synced();
	n.engine.crdtLive = () => false;
	const queued: string[] = [];
	n.engine.enqueueCrdtEdit = async (_f: unknown, id: string) => void queued.push(id);
	n.onWrite((k, now) => (k === 1 ? now + LATE : undefined));
	await n.update(0, "from the server\n").catch(() => {});
	await settle(120);
	expect(queued).toContain(n.id);
	await n.end();
});
