/**
 * The user renames a note while the plugin moves its file to follow another device
 * (#911). The two events were told apart by the old path alone: the user's rename
 * passed for the echo of ours, was never sent, and the note had two names for good.
 */
import { expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n";
let runs = 0;

for (const when of ["before the plugin's move starts", "while the plugin's move runs"])
	test(`a rename by the user ${when} is kept and sent`, async () => {
		const server = makeServer(`during${++runs}`, { "dir/a.md": TEXT });
		let slow = 0;
		const d = await movingDevice(server, (what) => (what === "write" ? slow : 1));
		const [note] = [...server.notes.values()] as [Parameters<typeof server.edit>[0]];
		const file = d.file("dir/a.md");
		slow = 60;
		if (when.startsWith("before")) {
			server.renameNote(note, "moved/c.md", true); // its folder is made first
			await waitFor(() => d.map.pathForId(note.id) === "moved/c.md", "the other name");
			expect(d.engine.renaming.has(file)).toBe(false);
		} else {
			server.renameNote(note, "dir/c.md", true);
			await waitFor(() => d.engine.renaming.has(file), "the plugin's move");
		}

		expect(d.rename("dir/a.md", "dir/mine.md")).toBe(true);
		slow = 0;

		await waitFor(() => note.path === "dir/mine.md", "the user's name on the server");
		await d.settled();
		await d.catchUp();
		await d.settled();
		expect(Object.fromEntries(d.disk)).toEqual({ "dir/mine.md": TEXT });
		expect(d.map.pathForId(note.id)).toBe("dir/mine.md");
		expect(server.notes.size).toBe(1);
		await d.end();
	});
