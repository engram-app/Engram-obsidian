/**
 * A note edited offline, the app restarted, and another device edited the same
 * note (#832): once the other device's edit was deleted on the server. With and
 * without the startup check, which a slow channel setup used to skip (#845).
 */
import { expect, test } from "bun:test";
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
