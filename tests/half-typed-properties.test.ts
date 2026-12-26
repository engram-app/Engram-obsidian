/**
 * A property still being typed (`due`, no colon yet) is no YAML, so it never
 * enters the note's doc: the file is the only place that has it. A server
 * update may not write over it (#849).
 */
import { expect, test } from "bun:test";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";

const BLOCK = "---\nstatus: a\n---\n";
const HALF = ["due", "aliases: [one, two"];
const half = (line: string) => `---\nstatus: a\n${line}\n---\nbody\n`;
const copies = (d: any) =>
	[...d.disk].filter(([p]: [string]) => p !== PATH).map(([, t]: [string, string]) => t);

async function synced() {
	const d: any = await device(`${BLOCK}body\n`);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(40);
	return d;
}
const body = (d: any) => d.server.getText("content").insert(0, "THEIRS\n");
const status = (d: any) => d.server.getMap("frontmatter").set("status", '"b"');
/** The server's change reaches this device through the note's room. */
async function arrives(d: any, change: (d: any) => void) {
	const { encodeStateAsUpdate } = await import("yjs");
	change(d);
	await d.reg.applyRemoteUpdate(d.id, encodeStateAsUpdate(d.server)).catch(() => {});
	await tick(80);
}

for (const line of HALF)
	for (const [what, change] of [
		["body", body],
		["properties", status],
	] as const) {
		test(`closed note, server changes the ${what}: "${line}" is kept once`, async () => {
			const d = await synced();
			await d.save(PATH, half(line));
			await tick(60);
			await arrives(d, change);
			expect([d.disk.get(PATH), ...copies(d)].join("").split(line).length - 1).toBe(1);
			expect(d.disk.get(PATH)).toContain(what === "body" ? "THEIRS\n" : "status: b");
			// Nor does a second update make another copy.
			await arrives(d, (x) => x.server.getText("content").insert(0, "MORE\n"));
			expect([d.disk.get(PATH), ...copies(d)].join("").split(line).length - 1).toBe(1);
			expect(d.disk.get(PATH)).toContain("MORE\n");
			expect(d.text()).not.toContain(line);
		});

		test(`restart in between, server changes the ${what}: "${line}" is kept once`, async () => {
			const d = await synced();
			await d.save(PATH, half(line));
			await tick(60);
			d.connect(false);
			await d.restart();
			change(d);
			void d.startup();
			await tick(20);
			d.connect(true);
			d.reg.enroll(d.id, "test");
			await tick(200);
			expect([d.disk.get(PATH), ...copies(d)].join("").split(line).length - 1).toBe(1);
			expect(d.disk.get(PATH)).toContain(what === "body" ? "THEIRS\n" : "status: b");
		});
	}

for (const line of HALF)
	test(`open note, server changes the properties: "${line}" is kept`, async () => {
		const d = await synced();
		const { open, end } = openEditors(d);
		const pane = open(PATH);
		await tick(60);
		pane.type(BLOCK.length - 4, `${line}\n`);
		pane.save();
		await tick(60);
		await arrives(d, status);
		pane.save();
		pane.close();
		await tick(80);
		end();
		expect([d.disk.get(PATH), ...copies(d)].join("")).toContain(line);
		expect(d.server.getMap("frontmatter").get("status")).toBe('"b"');
	});

for (const line of HALF)
	test(`closed note, no server change: "${line}" stays in the file`, async () => {
		const d = await synced();
		await d.save(PATH, half(line));
		await tick(80);
		expect([...d.disk]).toEqual([[PATH, half(line)]]);
	});

test("finished while a server change to the properties comes in: neither is lost", async () => {
	for (let at = 0; at <= 24; at += 3) {
		const d = await synced();
		await d.save(PATH, half("due"));
		await tick(60);
		const news = arrives(d, status);
		await tick(at);
		if ((d.disk.get(PATH) as string).includes("due")) await d.save(PATH, half("due: today"));
		await news;
		await tick(80);
		expect([d.disk.get(PATH), ...copies(d)].join("")).toContain("due");
		expect(d.server.getMap("frontmatter").get("status")).toBe('"b"');
	}
});

test("the finished property is an ordinary edit, with no copy", async () => {
	const d = await synced();
	await d.save(PATH, half("due"));
	await tick(60);
	await d.save(PATH, half("due: today"));
	await tick(60);
	await arrives(d, body);
	expect(d.disk.get(PATH)).toBe("---\nstatus: a\ndue: today\n---\nTHEIRS\nbody\n");
	expect(copies(d)).toEqual([]);
});
