/**
 * A note edited while the app was closed is open at start, and another device
 * edited it too. This device's doc has no history yet, so the editor reads the
 * file while the server's text comes in (#873).
 */
import { expect, test } from "bun:test";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";

const TEXT = "one\ntwo\nthree\n";

/** What every place holds at the end, copies included. A copy too many is fine. */
async function run(
	readMs: number,
	joinMs: number,
	check: "none" | "first" | "after",
	base: boolean,
) {
	const d: any = await device(TEXT, { discovered: true });
	d.connect(true);
	await tick(30);
	d.connect(false);
	d.disk.set(PATH, `${TEXT}MINE\n`);
	d.server.getText("content").insert(0, "THEIRS\n");
	await d.restart();
	// The text discovery wrote is remembered in memory only.
	if (!base) d.engine.discoveryBases.clear();
	const read = async (f: { path: string }) => {
		await tick(readMs);
		return d.disk.get(f.path) ?? "";
	};
	d.app.vault.cachedRead = read;
	d.app.vault.read = read;
	if (check === "first") void d.startup();
	const { open, end } = openEditors(d);
	const pane = open(PATH);
	if (check === "after") void d.startup();
	await tick(joinMs);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(150 + 6 * readMs);
	pane.save();
	pane.close();
	await tick(60 + 2 * readMs);
	// A slow machine needs longer for the last write (#910).
	for (let i = 0; i < 100 && d.disk.get(PATH) !== d.text(); i++) await tick(20);
	end();
	return { server: d.text() as string, files: [...d.disk] as [string, string][] };
}

for (const base of [true, false])
	for (const check of ["none", "first", "after"] as const)
		test(`no edit is lost, startup check: ${check}, common text known: ${base}`, async () => {
			const bad: string[] = [];
			for (const readMs of [5, 20])
				for (const joinMs of [0, 3, 6, 15, 30]) {
					const { server, files } = await run(readMs, joinMs, check, base);
					const all = server + files.map((f) => f[1]).join("");
					const own = files.find((f) => f[0] === PATH)?.[1];
					const right = base
						? server === `THEIRS\n${TEXT}MINE\n` && files.length <= 2
						: server.includes("THEIRS") &&
							all.includes("MINE") &&
							all.split("MINE").length <= 4;
					if (!right || own !== server)
						bad.push(
							`read ${readMs} join ${joinMs}: ${JSON.stringify({ server, files })}`,
						);
				}
			expect(bad).toEqual([]);
		}, 60_000);

for (const open of [true, false])
	test(`no edit is lost when the app closes before the file was looked at, note open: ${open}`, async () => {
		for (const wait of [2, 6, 12, 20]) {
			const d: any = await device(TEXT, { discovered: true });
			d.connect(true);
			await tick(30);
			d.connect(false);
			d.disk.set(PATH, `${TEXT}MINE\n`);
			d.server.getText("content").insert(0, "THEIRS\n");
			await d.restart();
			const { cachedRead, read } = d.app.vault;
			d.app.vault.cachedRead = d.app.vault.read = () => new Promise(() => {});
			d.connect(true);
			d.reg.enroll(d.id, "test");
			await tick(wait); // the server's text is in the doc's store, or not yet
			d.connect(false);
			await d.restart();
			d.engine.discoveryBases.clear();
			Object.assign(d.app.vault, { cachedRead, read });
			void d.startup();
			const editors = openEditors(d);
			const pane = open ? editors.open(PATH) : null;
			await tick(60);
			d.connect(true);
			d.reg.enroll(d.id, "test");
			await tick(200);
			pane?.save();
			pane?.close();
			await tick(60);
			editors.end();
			const all = [...d.disk.values()].join("");
			expect({
				wait,
				theirs: d.text().includes("THEIRS"),
				mine: all.includes("MINE"),
			}).toEqual({
				wait,
				theirs: true,
				mine: true,
			});
		}
	}, 30_000);
