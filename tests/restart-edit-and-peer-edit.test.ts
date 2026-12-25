/**
 * A note edited offline, the app restarted, and another device edited the same
 * note (#832): once the other device's edit was deleted on the server. With and
 * without the startup check, which a slow channel setup used to skip (#845).
 */
import { expect, test } from "bun:test";
import { TFile } from "obsidian";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";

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
