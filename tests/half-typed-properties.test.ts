/**
 * A property still being typed (`due`, no colon yet) is no YAML, so it never
 * enters the note's doc: the file is the only place that has it. A server
 * update may not write over it (#849).
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(30_000); // a slow CI runner

const BLOCK = "---\nstatus: a\n---\n";
const HALF = ["due", "aliases: [one, two"];
const half = (line: string) => `---\nstatus: a\n${line}\n---\nbody\n`;
const copies = (d: any) =>
	[...d.disk].filter(([p]: [string]) => p !== PATH).map(([, t]: [string, string]) => t);

async function synced(text = `${BLOCK}body\n`, opts = {}) {
	const d: any = await device(text, opts);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(200);
	return d;
}
const body = (d: any) => d.server.getText("content").insert(0, "THEIRS\n");
const status = (d: any) => d.server.getMap("frontmatter").set("status", '"b"');
/** The server's change reaches this device through the note's room. */
async function arrives(d: any, change: (d: any) => void) {
	const { encodeStateAsUpdate } = await import("yjs");
	change(d);
	await d.reg.applyRemoteUpdate(d.id, encodeStateAsUpdate(d.server)).catch(() => {});
	await tick(200);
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
			const theirs = what === "body" ? "THEIRS\n" : "status: b";
			// The fixed wait above gives a second copy time to show; a slow
			// machine may need longer for the server's change itself.
			await waitFor(() => d.disk.get(PATH).includes(theirs), theirs);
			expect([d.disk.get(PATH), ...copies(d)].join("").split(line).length - 1).toBe(1);
			expect(d.disk.get(PATH)).toContain(theirs);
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
}, 20_000);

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

const note = (...props: string[]) => `---\n${props.join("\n")}\n---\nbody\n`;
const otherFiles = (d: any) => [...d.disk.keys()].filter((p: string) => p !== PATH);
test("finished after the write of a server property change failed", async () => {
	const d = await synced();
	await d.save(PATH, note("status: a", "due"));
	await tick(60);
	const { process, modify } = d.app.vault;
	d.app.vault.process = d.app.vault.modify = async () => {
		throw new Error("EIO");
	};
	await arrives(d, status);
	Object.assign(d.app.vault, { process, modify });
	await d.save(PATH, note("status: a", "due: today"));
	await tick(150);
	expect(d.server.getMap("frontmatter").toJSON()).toEqual({ status: '"b"', due: '"today"' });
});

test("finished while that write runs, reads take 15 ms", async () => {
	const d = await synced(undefined, { readMs: 15 });
	await d.save(PATH, note("status: a", "due"));
	await tick(250);
	const news = arrives(d, status);
	await tick(20);
	await d.save(PATH, note("status: a", "due: today"));
	await news;
	await tick(200);
	expect(d.server.getMap("frontmatter").toJSON()).toEqual({ status: '"b"', due: '"today"' });
});

test("finished after a restart", async () => {
	const d = await synced();
	await d.save(PATH, note("status: a", "due"));
	await tick(60);
	await d.restart();
	void d.startup();
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(100);
	await d.save(PATH, note("status: a", "due: today"));
	await tick(150);
	expect(otherFiles(d)).toEqual([]);
	expect(d.server.getMap("frontmatter").get("due")).toBe('"today"');
});

test("an unreadable property the doc holds word for word", async () => {
	const d = await synced(note("tags: [a, b]", "title: Foo: Bar"));
	await arrives(d, ({ server: s }) =>
		s.transact(() => {
			const t = s.getText("content");
			t.delete(0, t.toString().indexOf("body"));
			s.getMap("frontmatter").set("tags", '["a","b"]');
			s.getMap("frontmatter_raw").set("title", "title: Foo: Bar\n");
			s.getArray("frontmatter_order").push(["tags", "title"]);
		}),
	);
	expect(otherFiles(d)).toEqual([]);
});

test("half-typed in an open note, then closed; no server change", async () => {
	const d = await synced();
	const { open, end } = openEditors(d);
	const pane = open(PATH);
	await tick(60);
	pane.type(14, "due\n");
	pane.save();
	await tick(60);
	pane.close();
	await tick(80);
	end();
	expect([...d.disk]).toEqual([[PATH, note("status: a", "due")]]);
});

test("half-typed, then a restart with no server change: the file stays as it is", async () => {
	for (const opened of [false, true]) {
		const d = await synced();
		if (opened) {
			const { open, end } = openEditors(d);
			const pane = open(PATH);
			await tick(60);
			pane.type(BLOCK.length - 4, "due\n");
			pane.save();
			await tick(60);
			pane.close();
			await tick(80);
			end();
		} else await d.save(PATH, half("due"));
		await tick(60);
		d.connect(false);
		await d.restart();
		void d.startup();
		d.connect(true);
		d.reg.enroll(d.id, "test");
		await tick(200);
		expect([...d.disk]).toEqual([[PATH, half("due")]]);
	}
});

test("a server body edit beside a property that never parses: it is kept", async () => {
	const d = await synced(note("title: Foo: Bar"));
	await arrives(d, body);
	expect([d.disk.get(PATH), ...copies(d)].join("")).toContain("title: Foo: Bar");
	expect(d.disk.get(PATH)).toContain("THEIRS");
});

for (const [what, props, edit] of [
	["changed", ["status: mine", "title: Foo: Bar"], "status: mine"],
	["added", ["status: a", "title: Foo: Bar", "due: today"], "due: today"],
] as const)
	test(`a good property ${what} beside one the doc holds word for word is kept`, async () => {
		for (const change of [null, body, status]) {
			const d = await synced();
			await arrives(d, ({ server: s }) =>
				s.transact(() => {
					s.getMap("frontmatter_raw").set("title", "title: Foo: Bar\n");
					s.getArray("frontmatter_order").push(["title"]);
				}),
			);
			await d.save(PATH, note(...props));
			await tick(100);
			if (change) await arrives(d, change);
			expect([...d.disk.values()].join("")).toContain(edit);
		}
	});
