/** Another device's rename lands while a note's first load reads its file (#877):
 *  the file and its row are at the new path when the read ends, and this
 *  device's own edit in it must still be found. */
import { expect, test } from "bun:test";
import { device, PATH, tick } from "./helpers/room-device";

const TEXT = "# Trip\n\nBook the train.\n\nPack the tent.\n";
const MINE = TEXT.replace("train.", "train. <MINE>");
const NEW = "b.md";

/** `nth`: the read the rename lands in. `early`: that read answers what the
 *  file held before it. */
async function renamedInRead(nth: number, early: boolean, line: string) {
	const d: any = await device(TEXT, { discovered: true });
	await tick(10);
	d.disk.set(PATH, MINE);
	d.server.getText("content").insert(TEXT.indexOf(line) + line.length, " <THEIRS>");
	const { vault } = d.app;
	const { cachedRead } = vault;
	let reads = 0;
	vault.cachedRead = async (f: any) => {
		if (++reads !== nth) return cachedRead(f);
		const before = early ? await cachedRead(f) : null;
		d.map.set(NEW, d.id);
		if (f.path === PATH) await vault.rename(f, NEW);
		await tick(5);
		expect([...d.disk.keys()]).toEqual([NEW]);
		return before ?? cachedRead(f);
	};
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(200);
	return { d, reads, all: [d.text(), ...d.disk.values()].join("\n") };
}

for (const line of ["train.", "tent."])
	for (const early of [true, false])
		test(`the rename lands in any read, their edit at "${line}", old text ${early}: both edits are kept`, async () => {
			for (let nth = 1; nth <= 4; nth++) {
				const { d, reads, all } = await renamedInRead(nth, early, line);
				expect(reads).toBeGreaterThanOrEqual(nth);
				expect({ nth, mine: all.includes("<MINE>") }).toEqual({ nth, mine: true });
				expect(d.text()).toContain("<THEIRS>");
				expect(d.disk.has(PATH)).toBe(false);
				// Later reads belong to the copy: the file follows at the next update.
				if (nth <= 2) expect(d.disk.get(NEW)).toBe(d.text());
			}
		});
