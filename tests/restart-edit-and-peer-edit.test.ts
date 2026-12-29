/**
 * A note edited offline, the app restarted, and another device edited the same
 * note (#832): once the other device's edit was deleted on the server. With and
 * without the startup check, which a slow channel setup used to skip (#845).
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { TFile } from "obsidian";
import * as Y from "yjs";
import { SyncStore } from "../src/crdt/sync-store";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";

setDefaultTimeout(30_000); // a slow CI runner

const TEXT = "one\ntwo\nthree\n";

for (const history of [true, false])
	for (const check of [true, false])
		for (const rejoins of [1, 2])
			test(`both edits stay (doc history: ${history}, startup check: ${check}, rejoins: ${rejoins})`, async () => {
				const d: any = await device(TEXT, { discovered: !history });
				d.connect(true);
				await tick(20);
				d.connect(false);
				d.disk.set(PATH, `${TEXT}MINE\n`);
				d.server.getText("content").insert(0, "THEIRS\n");
				await d.restart();
				expect(await d.reg.hadHistory(d.id)).toBe(history);
				if (check) await d.startup();
				await tick(30);
				for (let i = 0; i < rejoins; i++) {
					if (i > 0) d.connect(false);
					d.connect(true);
					await d.row(d.text(), "s2", 2);
					d.reg.enroll(d.id, "test");
					await tick(60);
					d.app.vault.getFileByPath(PATH).stat.mtime = Date.now();
					await d.engine.pushModifiedFiles();
					await tick(120);
				}
				const want = `THEIRS\n${TEXT}MINE\n`;
				expect({ files: [...d.disk], server: d.text() }).toEqual({
					files: [[PATH, want]],
					server: want,
				});
			});

/** The note is open, and the check reads a big vault meanwhile: the open note's
 *  own read has to be done before the server's text comes in. */
test("both edits stay in an open note while the check reads 500 others", async () => {
	const d: any = await device(TEXT, { discovered: true });
	d.connect(true);
	await tick(30);
	d.connect(false);
	d.disk.set(PATH, `${TEXT}MINE\n`);
	d.server.getText("content").insert(0, "THEIRS\n");
	await d.restart();
	// A disk that does 4 reads at a time, 2 ms each.
	const queue: (() => void)[] = [];
	let busy = 0;
	const pump = () => {
		while (busy < 4 && queue.length > 0) {
			const done = queue.shift() as () => void;
			busy++;
			setTimeout(() => {
				busy--;
				done();
				pump();
			}, 2);
		}
	};
	d.app.vault.cachedRead = (f: { path: string }) =>
		new Promise<string>((r) => {
			queue.push(() => r(d.disk.get(f.path) ?? ""));
			pump();
		});
	const files = d.app.vault.getMarkdownFiles();
	d.app.vault.getMarkdownFiles = () => [
		...Array.from({ length: 500 }, (_, i) => new TFile(`${i}.md`)),
		...files,
	];
	const check = d.startup();
	const { open, end } = openEditors(d);
	const pane = open(PATH);
	await tick(100);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await check;
	await tick(300);
	pane.save();
	pane.close();
	await tick(100);
	end();
	expect(d.text()).toBe(`THEIRS\n${TEXT}MINE\n`);
});

/** Edited while closed, and by another device; no doc here yet. */
async function edited() {
	const d: any = await device(TEXT, { discovered: true });
	d.map.seed({ [PATH]: d.id });
	d.connect(true);
	await tick(30);
	d.connect(false);
	d.disk.set(PATH, `${TEXT}MINE\n`);
	d.server.getText("content").insert(0, "THEIRS\n");
	await d.restart();
	return d;
}
const noHash = (d: any) =>
	d.engine.syncState.set(PATH, { ...d.engine.syncState.get(PATH), hash: 0 });
const lost = (d: any) =>
	!d.text().includes("THEIRS") || ![...d.disk.values()].join("").includes("MINE");

test("a row that records no text: the other device's edit stays", async () => {
	const bad: string[] = [];
	for (const readMs of [5, 20])
		for (const joinMs of [0, 3, 6, 15, 30]) {
			const d = await edited();
			d.engine.discoveryBases.clear();
			noHash(d);
			const read = async (f: { path: string }) => {
				await tick(readMs);
				return d.disk.get(f.path) ?? "";
			};
			d.app.vault.cachedRead = d.app.vault.read = read;
			const { open, end } = openEditors(d);
			const pane = open(PATH);
			void d.startup();
			await tick(joinMs);
			d.connect(true);
			d.reg.enroll(d.id, "test");
			await tick(150 + 6 * readMs);
			pane.save();
			pane.close();
			await tick(60 + 2 * readMs);
			end();
			if (lost(d)) bad.push(`read ${readMs} join ${joinMs}: ${d.text()}`);
		}
	expect(bad).toEqual([]);
}, 60_000);

test("the other device renamed the note too: its edit stays", async () => {
	const bad: string[] = [];
	for (const wait of [2, 6, 9, 12, 16, 20, 30]) {
		const d = await edited();
		const { cachedRead, read } = d.app.vault;
		d.app.vault.cachedRead = d.app.vault.read = () => new Promise(() => {});
		d.connect(true);
		d.reg.enroll(d.id, "test");
		await tick(wait); // the server's text is stored; the app closes
		d.connect(false);
		await d.restart();
		d.engine.discoveryBases.clear();
		Object.assign(d.app.vault, { cachedRead, read });
		// The id cache has the old path, the shared list the new one.
		const files = new Y.Doc().getMap("files") as any;
		d.map.rebind(new SyncStore(files));
		d.map.seed({ [PATH]: d.id });
		files.set("b.md", { note_id: d.id });
		void d.startup();
		await tick(60);
		d.connect(true);
		d.reg.enroll(d.id, "test");
		await tick(200);
		if (lost(d)) bad.push(`wait ${wait}: ${d.text()}`);
	}
	expect(bad).toEqual([]);
}, 60_000);
