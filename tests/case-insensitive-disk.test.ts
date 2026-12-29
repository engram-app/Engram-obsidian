/** Two paths that differ only in case are two notes on the server and one file
 *  on macOS and Windows (#764). */
import { expect, test } from "bun:test";
import { TFile, TFolder } from "obsidian";
import { encodeUpdateFrame } from "../src/crdt/wire";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { onCaseInsensitiveDisk } from "./helpers/case-insensitive-disk";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { genesisOf, tick } from "./helpers/room-device";

const MINE = "# Idea\n\nThe text that was here first.\n";
const TWIN = "# idea\n\nAnother note.\n";
let runs = 0;

async function device(notes: Record<string, string>) {
	const server = makeServer(`case${++runs}`, notes);
	const d: any = await movingDevice(server, () => 1);
	const { wrongFolder } = onCaseInsensitiveDisk(d);
	const at = (path: string) => [...server.notes.values()].find((n) => n.path === path)!;
	const alive = () =>
		[...server.notes.values()]
			.filter((n) => !n.deleted)
			.map((n) => [n.path, server.text(n)])
			.sort();
	return { server, d, at, alive, wrongFolder };
}

for (const how of ["live", "at the next connect"] as const) {
	const live = how === "live";
	const during = async (x: Awaited<ReturnType<typeof device>>, act: () => void) => {
		if (!live) await x.d.connect(false);
		act();
		if (!live) await x.d.connect(true);
		await tick(400);
		await x.d.catchUp();
		await tick(200);
	};

	for (const [first, twin] of [
		["Notes/Idea.md", "Notes/idea.md"],
		["Notes/Idea.md", "notes/idea.md"],
		["Notes/Idea.md", "notes/other.md"],
	] as const) {
		test(`${twin} is made elsewhere while ${first} is here, ${how}`, async () => {
			const x = await device({ [first]: MINE });
			await during(x, () => {
				x.server.create(`twin${runs}`, twin, encodeUpdateFrame(genesisOf(TWIN)));
			});
			expect([...x.d.disk]).toEqual([[first, MINE]]);
			expect(x.alive()).toEqual(
				[
					[first, MINE],
					[twin, TWIN],
				].sort(),
			);
			expect(x.wrongFolder).toEqual([]);
			expect(x.d.engine.issues.get(twin)?.category).toBe("name_taken");
			// Not here is not deleted here: a restart must not send that.
			const again: any = await x.d.restart(false);
			onCaseInsensitiveDisk(again);
			await again.connect(true);
			await tick(300);
			await again.catchUp();
			await tick(200);
			expect([...again.disk]).toEqual([[first, MINE]]);
			expect(x.alive()).toEqual(
				[
					[first, MINE],
					[twin, TWIN],
				].sort() as [string, string][],
			);
			await again.end();
		});
	}

	test(`a note is renamed to another case, ${how}`, async () => {
		const x = await device({ "Notes/Idea.md": MINE, "Notes/b.md": TWIN });
		const file = x.d.file("Notes/Idea.md");
		await during(x, () => x.server.renameNote(x.at("Notes/Idea.md"), "Notes/idea.md", live));
		expect([...x.d.disk].sort()).toEqual([
			["Notes/b.md", TWIN],
			["Notes/idea.md", MINE],
		]);
		expect(x.d.file("Notes/idea.md")).toBe(file);
		expect(x.alive()).toEqual([
			["Notes/b.md", TWIN],
			["Notes/idea.md", MINE],
		]);
		await x.d.end();
	});

	test(`a folder is renamed to another case, ${how}`, async () => {
		const x = await device({ "Notes/a.md": MINE, "Notes/Sub/b.md": TWIN });
		const file = x.d.file("Notes/a.md");
		await during(x, () => x.server.renameFolder("Notes", "notes", live));
		const now = [
			["notes/Sub/b.md", TWIN],
			["notes/a.md", MINE],
		];
		expect([...x.d.disk].sort()).toEqual(now);
		expect(x.d.file("notes/a.md")).toBe(file);
		expect(x.alive()).toEqual(now as [string, string][]);
		expect(x.wrongFolder).toEqual([]);
		await x.d.end();
	});

	for (const [from, to] of [
		["b.md", "Notes/idea.md"],
		["b.md", "notes/b.md"],
		["Notes/Idea.md", "notes/Idea.md"],
	] as const) {
		test(`${from} is moved to ${to}, a name this disk has in another case, ${how}`, async () => {
			const x = await device({ "Notes/Idea.md": MINE, "b.md": TWIN });
			const before = [...x.d.disk].sort();
			await during(x, () => x.server.renameNote(x.at(from), to, live));
			for (let i = 0; i < 12; i++) await x.d.catchUp();
			expect([...x.d.disk].sort()).toEqual(before);
			expect(x.alive().map(([p]) => p)).toEqual(
				["Notes/Idea.md", "b.md"].map((p) => (p === from ? to : p)).sort(),
			);
			expect(x.wrongFolder).toEqual([]);
			expect(x.d.engine.issues.get(to)?.category).toBe("name_taken");
			await x.d.end();
		});
	}

	test(`a twin that had no place comes once the first is renamed, ${how}`, async () => {
		const x = await device({ "Notes/Idea.md": MINE });
		await during(x, () =>
			x.server.create(`twin${runs}`, "Notes/idea.md", encodeUpdateFrame(genesisOf(TWIN))),
		);
		x.d.rename("Notes/Idea.md", "Notes/First.md");
		await tick(300);
		await x.d.engine.recheckNameTaken();
		await x.d.catchUp();
		await tick(300);
		expect([...x.d.disk].sort()).toEqual([
			["Notes/First.md", MINE],
			["Notes/idea.md", TWIN],
		]);
		expect(x.alive()).toEqual([...x.d.disk].sort() as [string, string][]);
		expect(x.d.engine.issues.get("Notes/idea.md")).toBeUndefined();
		await x.d.end();
	});

	test(`the twin that had no place is deleted elsewhere, ${how}`, async () => {
		const x = await device({ "Notes/Idea.md": MINE });
		await during(x, () =>
			x.server.create(`twin${runs}`, "Notes/idea.md", encodeUpdateFrame(genesisOf(TWIN))),
		);
		x.server.remove(x.at("Notes/idea.md"), live);
		await tick(300);
		await x.d.catchUp();
		await x.d.engine.recheckNameTaken();
		expect([...x.d.disk]).toEqual([["Notes/Idea.md", MINE]]);
		expect(x.alive()).toEqual([["Notes/Idea.md", MINE]]);
		expect(x.d.engine.issues.get("Notes/idea.md")).toBeUndefined();
		await x.d.end();
	});
}

test("an attachment that differs only in case is not written over the first", async () => {
	const tree = new Map<string, any>([
		["Pics", new TFolder("Pics", [])],
		["Pics/A.png", new TFile("Pics/A.png")],
	]);
	const bytes = new TextEncoder().encode("PNG").buffer as ArrayBuffer;
	const vault: any = {
		configDir: ".obsidian",
		adapter: {},
		getAbstractFileByPath: (p: string) => tree.get(p) ?? null,
		getFileByPath: (p: string) => tree.get(p) ?? null,
		getAllLoadedFiles: () => [...tree.values()],
		getName: () => "Test Vault",
		create: async () => {},
		createFolder: async () => {},
		rename: async () => {},
	};
	onCaseInsensitiveDisk({ app: { vault } });
	vault.createBinary = async (p: string) => {
		if (await vault.adapter.exists(p)) throw new Error("File already exists.");
		tree.set(p, new TFile(p));
	};
	const engine: any = new SyncEngine(
		{ vault, workspace: { getLeavesOfType: () => [] } } as any,
		{ getAttachment: async () => ({ bytes, content_hash: "h" }) } as any,
		{ ...DEFAULT_SETTINGS, vaultId: "v1" },
		async () => {},
	);
	const change = { mime_type: "image/png", size_bytes: 3, mtime: 0, updated_at: "" };
	const inbound = (path: string, deleted = false) =>
		engine.applyAttachmentChange({ ...change, path, deleted });

	expect(await inbound("Pics/a.png")).toBe(false);
	expect(await inbound("pics/b.png")).toBe(false);
	expect([...tree.keys()]).toEqual(["Pics", "Pics/A.png"]);
	expect(engine.syncState.has("Pics/a.png")).toBe(false);
	expect(engine.issues.all().map((i: any) => [i.path, i.category, i.kind])).toEqual([
		["Pics/a.png", "name_taken", "attachment"],
		["pics/b.png", "name_taken", "attachment"],
	]);

	await inbound("pics/b.png", true);
	tree.delete("Pics/A.png");
	await engine.recheckNameTaken();
	expect([...tree.keys()]).toEqual(["Pics", "Pics/a.png"]);
	expect(engine.issues.all()).toEqual([]);
	engine.destroy();
});
