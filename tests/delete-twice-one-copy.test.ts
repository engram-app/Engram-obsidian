/** Another device deletes a note with an edit that is only here, and the delete comes
 *  twice at once, by the feed and live. Each keeps the edit in a copy (#980). */
import { expect, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Trip\n\nBook the train.\n";

for (const path of ["dir/a.md", "a.md"])
	test(`${path}: the later one finds the copy, also when the file is gone by then`, async () => {
		const server = makeServer(`copy-${path}`, { [path]: TEXT });
		const d = await movingDevice(server, () => 1);
		const note = [...server.notes.values()][0] as Parameters<typeof server.text>[0];
		const keep = d.engine.keepHeldText.bind(d.engine);
		let asked = 0;
		d.engine.keepHeldText = async (...args: unknown[]) => {
			if (++asked === 2) await waitFor(() => !d.disk.has(path), "the file removed");
			return keep(...args);
		};
		d.save(path, `${TEXT}MINE\n`, false);
		server.remove(note, true);
		await d.catchUp();
		await waitFor(() => asked === 2, "both deletes");
		await d.settled();
		await tick(20);

		const files = [...d.disk];
		await d.end();
		expect(files.map(([, text]) => text)).toEqual([`${TEXT}MINE\n`]);
		expect(files[0]?.[0]).toContain("(conflict ");
	});
