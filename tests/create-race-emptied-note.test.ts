import { expect, test } from "bun:test";
import * as Y from "yjs";
import { seedContentInto } from "../src/crdt/note-seed";
import { fmVault } from "./helpers/first-sync-fm";
import { openEditors } from "./helpers/open-editor";
import { waitFor } from "./helpers/wait-for";

const PATH = "Race/Open.md";
const MINE = "# Raced\n\nmine\n";
let runs = 0;

// Two devices make a note with this name, and the other one then deletes all its text.
for (const arrives of ["before", "after"])
	for (const typed of ["", "typed\n"])
		test(`a create answered with an emptied note, its state ${arrives} the answer${typed && ", typed in"}: the text made here goes into a copy`, async () => {
			const d: any = fmVault({ [PATH]: MINE }, Date.now() + 60_000);
			const id = `create-race-emptied-${++runs}`;
			const server = new Y.Doc();
			const text = server.getText("content");
			seedContentInto(server, text, "theirs\n", false);
			text.delete(0, text.length);
			const state = () => d.reg.applyRemoteUpdate(id, Y.encodeStateAsUpdate(server), 0);
			if (arrives === "before") await state();
			const { open, end } = openEditors(d);
			const pane = open(PATH);
			await new Promise((r) => setTimeout(r, 20));
			if (typed) pane.type(pane.text().length, typed);
			d.map.set(PATH, id); // the create's answer
			pane.poke();
			if (arrives === "after") {
				await new Promise((r) => setTimeout(r, 20));
				await state();
			}
			await waitFor(() => pane.isLive(), "live", 3000);
			expect({ editor: pane.text(), copies: d.copies }).toEqual({
				editor: "",
				copies: [MINE + typed],
			});
			end();
			await d.reg.destroyAll();
			d.engine.destroy();
		});
