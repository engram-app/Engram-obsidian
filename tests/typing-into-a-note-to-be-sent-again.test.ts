/** An edit's frame was dropped, so the note's row waits to be sent again (hash 0).
 *  The note is opened, and the user types before its stored text has loaded. */
import { expect, test } from "bun:test";
import { openEditors } from "./helpers/open-editor";
import { BASE, device, PATH, tick } from "./helpers/room-device";

for (const online of [true, false])
	for (const restart of [true, false])
		for (const after of [0, 1, 2, 4])
			test(`typing ${after} ms after the open stays in the note, ${online ? "online" : "offline"}, ${restart ? "after a restart" : "same session"}`, async () => {
				const d: any = await device();
				d.connect(online);
				d.engine.clearPushedBaselineForId(d.id);
				if (restart) await d.restart();
				else await d.reg.destroy(d.id, false);
				const editors = openEditors(d);
				const pane = editors.open(PATH);
				if (after) await tick(after);
				pane.type(BASE.length, " TYPED");
				await tick(80);
				const shown = pane.text();
				pane.close();
				await tick(60);
				editors.end();
				expect(shown).toBe(`${BASE} TYPED`);
				expect([...d.disk]).toEqual([[PATH, `${BASE} TYPED`]]);
			});
