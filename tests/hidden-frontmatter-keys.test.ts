/**
 * A note an old plugin (1.10.0 to 1.45.0) damaged: the value of a quoted key is
 * still in the doc, its order entry is gone, and the file still has the key.
 * Neither a local ingest nor a remote flush may strip the key from the file.
 */
import { expect, test } from "bun:test";
import { IndexeddbPersistence } from "y-indexeddb";
import { parse } from "yaml";
import * as Y from "yjs";
import {
	CONTENT_KEY,
	FRONTMATTER_KEY,
	frontmatterOf,
	ORDER_KEY,
} from "../src/crdt/frontmatter-codec";
import { seedContentInto } from "../src/crdt/note-seed";
import { fmDevice } from "./helpers/first-sync-fm";

const FILE = '---\nfirst: 1\n"2024": 1\ntitle: T\n---\nbody\n';
const WITHOUT = "---\nfirst: 1\ntitle: T\n---\nbody\n";

function seeded(text: string): Y.Doc {
	const doc = new Y.Doc();
	seedContentInto(doc, doc.getText(CONTENT_KEY), text, false);
	return doc;
}

/** `text`'s doc with the order entry of `2024` dropped, as the old plugin did. */
function damagedDoc(text = FILE): Y.Doc {
	const doc = seeded(text);
	const order = doc.getArray<string>(ORDER_KEY);
	order.delete(order.toArray().indexOf("2024"), 1);
	return doc;
}

/** A device whose persisted doc is `doc` and whose file is `file`. */
async function device(doc: Y.Doc, file: string, baseline: string | null = file) {
	const d = fmDevice("hidden", file);
	const store = new IndexeddbPersistence((d.reg as any).storeName(d.ID), doc);
	await store.whenSynced;
	await store.destroy();
	if (baseline !== null) d.engine.recordCrdtBaseline(d.PATH, baseline);
	const ingest = async (text: string) => {
		d.disk.set(d.PATH, text);
		await d.reg.applyLocalEdit(d.ID, text, undefined, async () => d.disk.get(d.PATH) as string);
	};
	const peerEdit = async (edit: (peer: Y.Doc) => void) => {
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
		edit(peer);
		await d.reg.applyRemoteUpdate(d.ID, Y.encodeStateAsUpdate(peer));
	};
	const state = async () => frontmatterOf(await d.reg.getDoc(d.ID));
	return { ...d, ingest, peerEdit, state, now: () => d.disk.get(d.PATH) as string };
}
const typeInBody = (peer: Y.Doc) => peer.getText(CONTENT_KEY).insert(0, "remote ");

test("closed note: re-reading the unchanged file keeps the key and heals the doc", async () => {
	const d = await device(damagedDoc(), FILE);
	await d.ingest(FILE);
	expect(d.now()).toBe(FILE);
	expect((await d.state()).order).toEqual(["first", "2024", "title"]);
	await d.reg.destroyAll();
});

test("closed note: the user's edits since the damage win, and the key stays", async () => {
	const d = await device(damagedDoc(), FILE);
	await d.ingest(FILE); // records the base
	const edited = FILE.replace('"2024": 1', '"2024": 5').replace("body", "body typed");
	await d.ingest(edited);
	expect(d.now()).toBe(edited);
	expect((await d.state()).values["2024"]).toBe("5");
	expect(d.copies).toEqual([]);
	await d.reg.destroyAll();
});

test("closed note edited before the fixed plugin first reads it keeps the key", async () => {
	const d = await device(damagedDoc(), FILE);
	(await d.reg.getDoc(d.ID)) && (d.reg as any).setMergeBase(d.ID, FILE);
	const edited = FILE.replace("body", "body typed");
	await d.ingest(edited);
	expect(d.now()).toBe(edited);
	expect((await d.state()).order).toEqual(["first", "2024", "title"]);
	await d.reg.destroyAll();
});

test("open note: the frontmatter ingest heals the doc", async () => {
	const d = await device(damagedDoc(), FILE);
	await d.reg.ingestFrontmatter(d.ID, FILE);
	expect((await d.state()).order).toEqual(["first", "2024", "title"]);
	await d.reg.destroyAll();
});

test("a remote edit flushed over the file keeps the key", async () => {
	const d = await device(damagedDoc(), FILE);
	await d.peerEdit(typeInBody);
	expect(d.now()).toBe(FILE.replace("body", "remote body"));
	expect((await d.state()).order).toEqual(["first", "2024", "title"]);
	await d.reg.destroyAll();
});

test("a file that lacks the key is left alone, and the value is kept hidden", async () => {
	const d = await device(damagedDoc(), WITHOUT);
	await d.peerEdit(typeInBody);
	await d.ingest(`${d.now()}typed\n`);
	expect(d.now()).not.toContain("2024");
	const { order, values } = await d.state();
	expect(order).toEqual(["first", "title"]);
	expect(values["2024"]).toBe("1");
	await d.reg.destroyAll();
});

test("a real remote delete still removes the property from the file", async () => {
	const d = await device(seeded(FILE), FILE);
	await d.peerEdit((peer) => seedContentInto(peer, peer.getText(CONTENT_KEY), WITHOUT, true));
	expect(d.now()).toBe(WITHOUT);
	expect((await d.state()).values["2024"]).toBeUndefined();
	await d.reg.destroyAll();
});

test("a remote delete racing this device's edit of the value stays deleted", async () => {
	const d = await device(seeded(FILE), FILE);
	await d.ingest(FILE.replace('"2024": 1', '"2024": 2'));
	await d.peerEdit((peer) => seedContentInto(peer, peer.getText(CONTENT_KEY), WITHOUT, true));
	const { order, values } = await d.state();
	expect(order).toEqual(["first", "title"]);
	expect(values["2024"]).toBe("2"); // hidden, not lost
	expect(d.now()).toBe(WITHOUT);
	await d.reg.destroyAll();
});

test("a remote delete of a damaged key removes the value and the property", async () => {
	const d = await device(damagedDoc(), FILE);
	await d.peerEdit((peer) => peer.getMap(FRONTMATTER_KEY).delete("2024"));
	expect(d.now()).not.toContain("2024");
	await d.reg.destroyAll();
});

for (const [name, text] of [
	["unchanged", FILE],
	["edited since the baseline", FILE.replace("body", "body typed")],
] as const) {
	test(`first load of a damaged server doc over a file ${name} keeps the key`, async () => {
		const d = fmDevice("first-load", text); // nothing persisted
		d.engine.recordCrdtBaseline(d.PATH, FILE);
		await d.reg.applyRemoteUpdate(d.ID, Y.encodeStateAsUpdate(damagedDoc()));
		expect(d.disk.get(d.PATH)).toContain('"2024": 1');
		const order = frontmatterOf(await d.reg.getDoc(d.ID)).order;
		expect(order).toEqual(["first", "2024", "title"]);
		await d.reg.destroyAll();
	});
}

// A template placeholder is a map key to YAML; 1.45.0 stored it under the YAML
// library's name for it, with no order entry.
test("a `{{title}}` line survives an edit to another property of a closed note", async () => {
	const file = "---\nfirst: 1\n{{title}}: x\nstatus: a\n---\nbody\n";
	const doc = seeded("---\nfirst: 1\nstatus: a\n---\nbody\n");
	const stored = Object.keys(parse("{{title}}: x"))[0] as string;
	doc.getMap<string>(FRONTMATTER_KEY).set(stored, '"x"');
	const d = await device(doc, file);
	const edited = file.replace("status: a", "status: b");
	await d.ingest(edited);
	expect(d.now()).toBe(edited);
	expect((await d.state()).values.status).toBe('"b"');
	expect(d.copies).toEqual([]);
	await d.reg.destroyAll();
});
