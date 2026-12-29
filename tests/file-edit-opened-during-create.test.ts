import { expect, test } from "bun:test";
import { createdNotes } from "./helpers/created-notes";
import { openEditors } from "./helpers/open-editor";
import { BASE, device, PATH, tick } from "./helpers/room-device";

// The rows are lost, so the edit goes out as a create, which reads the file when it
// is answered. An editor that opened meanwhile had saved the note's older text over
// it. The edit must be in the note or in a copy (#953).
for (const up of [false, true])
	for (const after of [0, 2, 4, 5, 6, 7, 8, 10, 20])
		test(`an edit stays when its note opens ${after} ms later, ${up ? "online" : "offline"}`, async () => {
			const d: any = await device();
			let seq = 2;
			let answers = up;
			const notes = createdNotes(d, () => ++seq);
			d.engine.setCrdtPorts(
				notes.ports(async (answer) => {
					await tick(20);
					if (!answers) throw new Error("not joined");
					return answer();
				}),
			);
			d.connect(false);
			await d.restart({ rows: {} });
			if (up) d.connect(true);
			const editors = openEditors(d);
			await d.save(PATH, `${BASE} <file>`);
			await tick(after);
			const pane = editors.open(PATH);
			await tick(60);
			pane.close();
			await tick(60);
			answers = true;
			d.connect(true);
			await tick(60);
			editors.end();
			expect([...d.disk.values()].join()).toContain("<file>");
		});
