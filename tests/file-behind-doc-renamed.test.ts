/** The app was closed with a write waiting: the saved doc has the server's text and
 *  the file does not. The next catch-up brings the file up to date, also when the
 *  note is renamed while that reads the server's state (#975). Else the row says
 *  synced, and the file keeps the old text for good. */
import { expect, setDefaultTimeout, test } from "bun:test";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

const TEXT = "# Day\n\nfirst line here\n\nlast line here\n";
const A = "dir/a.md";
let runs = 0;
setDefaultTimeout(30_000); // a slow CI runner

const RENAMES: Record<string, { to: string; go: (server: any, note: any) => void }> = {
	"not renamed": { to: A, go: () => {} },
	"the note is renamed": { to: "dir/b.md", go: (s, n) => s.renameNote(n, "dir/b.md", true) },
	"its folder is renamed": { to: "up/a.md", go: (s) => s.renameFolder("dir", "up", true) },
};

for (const [what, { to, go }] of Object.entries(RENAMES))
	test(`the file gets the text it missed: ${what}`, async () => {
		const server = makeServer(`behind${++runs}`, { [A]: TEXT });
		const note = [...server.notes.values()][0] as Parameters<typeof server.edit>[0];
		const first = await movingDevice(server, () => 1);
		await tick(60);
		let writes = 0;
		first.app.vault.process = () => {
			writes++;
			return new Promise(() => {}); // the app closes before the disk gets to it
		};
		server.edit(note, 4, " THEIRS");
		await waitFor(() => writes > 0, "the write is waiting", 5000);
		const d = await first.restart(true);
		expect(d.disk.get(A)).toBe(TEXT);
		const read = d.engine.readServerDocState.bind(d.engine);
		let reads = 0;
		d.engine.readServerDocState = async (...args: unknown[]) => {
			const state = await read(...args);
			if (reads++ === 0) {
				go(server, note);
				await waitFor(() => d.disk.has(to), "the file moved", 5000);
			}
			return state;
		};
		await d.connect(true);
		await waitFor(() => d.disk.get(to) === server.text(note), "written", 3000).catch(() => {});
		await tick(50);
		const files = Object.fromEntries(d.disk);
		await d.end();
		expect(reads).toBeGreaterThan(0);
		expect(files).toEqual({ [to]: server.text(note) });
		expect(server.text(note)).toContain("THEIRS");
	});
