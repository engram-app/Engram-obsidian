/** A folder in the vault that is a link to one outside it: what another device
 *  deletes or renames must leave the user's real files there alone (#763). */
import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSystemAdapter, Platform, TFile } from "obsidian";
import { fnv1aBase64 } from "../src/content-hash";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { makeServer, movingDevice, type Server } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

const MINE = "# Mine\n\nKept in a folder of its own, outside the vault.\n";
const OTHER = "# Other\n\nAnother note.\n";
const EDIT = "# Mine\n\nWritten on another device.\n";
const dirs: string[] = [];
let runs = 0;

afterEach(() => {
	Object.assign(Platform, { isDesktop: true, isMobile: false });
});
afterAll(() => {
	for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

/** The disk under a vault: `vault/linked` is a link to `outside`. */
function realDisk(texts: Record<string, string>) {
	const dir = fs.mkdtempSync(join(tmpdir(), "engram-linked-"));
	dirs.push(dir);
	const base = join(dir, "vault");
	const outside = join(dir, "outside");
	fs.mkdirSync(base);
	fs.mkdirSync(outside);
	fs.symlinkSync(outside, join(base, "linked"));
	for (const [path, text] of Object.entries(texts)) {
		fs.mkdirSync(join(base, path, ".."), { recursive: true });
		fs.writeFileSync(join(base, path), text);
	}
	const outsideNow = () =>
		Object.fromEntries(
			fs
				.readdirSync(outside, { recursive: true, withFileTypes: true })
				.filter((e) => e.isFile())
				.map((e) => {
					const at = join(e.parentPath, e.name);
					return [at.slice(outside.length + 1), fs.readFileSync(at, "utf8")];
				}),
		);
	return { base, outsideNow };
}

/** The device's vault is on that disk: what it moves, trashes and makes happens there. */
function putOnDisk(d: any, base: string) {
	const { vault, fileManager } = d.app;
	Object.setPrototypeOf(vault.adapter, FileSystemAdapter.prototype);
	vault.adapter.getBasePath = () => base;
	const { rename, create, createFolder } = vault;
	const { trashFile } = fileManager;
	vault.rename = async (f: any, to: string) => {
		fs.renameSync(join(base, f.path), join(base, to));
		return rename(f, to);
	};
	vault.create = async (p: string, text: string) => {
		const made = await create(p, text);
		fs.writeFileSync(join(base, p), text);
		return made;
	};
	vault.createFolder = async (p: string) => {
		fs.mkdirSync(join(base, p));
		return createFolder(p);
	};
	vault.readBinary = async (f: TFile) =>
		new TextEncoder().encode(await vault.read(f)).buffer as ArrayBuffer;
	vault.createBinary = (p: string, bytes: ArrayBuffer) =>
		vault.create(p, new TextDecoder().decode(bytes));
	fileManager.trashFile = async (f: any) => {
		fs.rmSync(join(base, f.path), { recursive: true });
		return trashFile(f);
	};
}

async function device(texts: Record<string, string>) {
	const server = makeServer(`link${++runs}`, texts);
	const disk = realDisk(texts);
	const d: any = await movingDevice(server, () => 1);
	putOnDisk(d, disk.base);
	const at = (path: string) => [...server.notes.values()].find((n) => n.path === path)!;
	return { server, d, at, ...disk };
}

const alive = (server: Server) =>
	[...server.notes.values()]
		.filter((n) => !n.deleted)
		.map((n) => n.path)
		.sort();

for (const how of ["live", "at the next connect"] as const) {
	const live = how === "live";
	const during = async (x: Awaited<ReturnType<typeof device>>, act: () => void) => {
		if (!live) await x.d.connect(false);
		act();
		if (!live) await x.d.connect(true);
		await tick(400);
		for (let i = 0; i < 3; i++) await x.d.catchUp();
		await tick(200);
	};
	/** Nothing comes of the file left behind: not now, not after a restart. */
	const staysQuiet = async (x: Awaited<ReturnType<typeof device>>, paths: string[]) => {
		expect(alive(x.server)).toEqual(paths);
		const ignored = x.d.engine.ignoredFiles.serialize();
		const again: any = await x.d.restart(false);
		putOnDisk(again, x.base);
		again.engine.ignoredFiles.hydrate(ignored);
		await again.connect(true);
		await tick(300);
		await again.catchUp();
		await tick(200);
		expect(alive(x.server)).toEqual(paths);
		await again.end();
	};

	test(`a note in a linked folder is deleted elsewhere, ${how}`, async () => {
		const x = await device({ "linked/a.md": MINE, "b.md": OTHER });
		await during(x, () => x.server.remove(x.at("linked/a.md"), live));
		expect(x.outsideNow()).toEqual({ "a.md": MINE });
		expect(x.d.engine.ignoredFiles.all()).toEqual(["linked/a.md"]);
		expect(x.d.engine.syncState.has("linked/a.md")).toBe(false);
		await staysQuiet(x, ["b.md"]);
	});

	for (const to of ["linked/new.md", "new.md"]) {
		test(`a note in a linked folder is renamed to ${to} elsewhere, ${how}`, async () => {
			const x = await device({ "linked/a.md": MINE, "b.md": OTHER });
			await during(x, () => x.server.renameNote(x.at("linked/a.md"), to, live));
			expect(x.outsideNow()["a.md"]).toBe(MINE);
			expect(x.d.disk.get(to)).toBe(MINE);
			expect(x.d.engine.ignoredFiles.all()).toEqual(["linked/a.md"]);
			expect(Object.fromEntries(x.d.disk)).toEqual({
				"linked/a.md": MINE,
				[to]: MINE,
				"b.md": OTHER,
			});
			await staysQuiet(x, ["b.md", to].sort());
		});
	}

	test(`a folder in a linked folder is renamed elsewhere, ${how}`, async () => {
		const x = await device({ "linked/Sub/a.md": MINE, "linked/Sub/c.md": OTHER });
		await during(x, () => x.server.renameFolder("linked/Sub", "linked/New", live));
		expect(x.outsideNow()).toEqual({
			"Sub/a.md": MINE,
			"Sub/c.md": OTHER,
			"New/a.md": MINE,
			"New/c.md": OTHER,
		});
		expect(x.d.engine.ignoredFiles.all()).toEqual(["linked/Sub/a.md", "linked/Sub/c.md"]);
		await staysQuiet(x, ["linked/New/a.md", "linked/New/c.md"]);
	});

	test(`the linked folder itself is renamed elsewhere: only the link is, ${how}`, async () => {
		const x = await device({ "linked/a.md": MINE });
		await during(x, () => x.server.renameFolder("linked", "Work", live));
		expect(x.outsideNow()).toEqual({ "a.md": MINE });
		expect(fs.lstatSync(join(x.base, "Work")).isSymbolicLink()).toBe(true);
		expect(x.d.engine.ignoredFiles.all()).toEqual([]);
		await staysQuiet(x, ["Work/a.md"]);
	});
}

test("a note in a folder of the vault is still deleted and renamed", async () => {
	const x = await device({ "in/a.md": MINE, "in/b.md": OTHER });
	x.server.remove(x.at("in/a.md"), true);
	x.server.renameNote(x.at("in/b.md"), "c.md", true);
	await tick(400);
	expect([...x.d.disk]).toEqual([["c.md", OTHER]]);
	expect(fs.readdirSync(x.base).sort()).toEqual(["c.md", "linked"]);
	expect(x.d.engine.ignoredFiles.all()).toEqual([]);
	await x.d.end();
});

test("a note made again where the file was left does not overwrite it", async () => {
	const x = await device({ "linked/a.md": MINE });
	x.server.remove(x.at("linked/a.md"), true);
	await tick(300);
	const { encodeUpdateFrame } = await import("../src/crdt/wire");
	const { genesisOf } = await import("./helpers/room-device");
	x.server.create("again", "linked/a.md", encodeUpdateFrame(genesisOf(EDIT)));
	await tick(300);
	await x.d.catchUp();
	expect(x.outsideNow()).toEqual({ "a.md": MINE });
	expect(alive(x.server)).toEqual(["linked/a.md"]);
	await x.d.end();
});

/** An engine over one attachment, on the disk of `realDisk`. */
function withAttachment(desktop = true) {
	const { base, outsideNow } = realDisk({ "linked/pic.png": "PNG" });
	const file = new TFile("linked/pic.png");
	const bytes = new TextEncoder().encode("PNG").buffer as ArrayBuffer;
	const trashed: string[] = [];
	const adapter: any = Object.assign(new FileSystemAdapter(), { getBasePath: () => base });
	const app: any = {
		vault: {
			configDir: ".obsidian",
			adapter,
			getAbstractFileByPath: (p: string) => (p === file.path ? file : null),
			getFileByPath: (p: string) => (p === file.path ? file : null),
			getFiles: () => [file],
			getName: () => "Test Vault",
			readBinary: async () => bytes,
		},
		fileManager: {
			trashFile: async (f: TFile) => {
				trashed.push(f.path);
			},
		},
		workspace: { getActiveViewOfType: () => null, getLeavesOfType: () => [] },
	};
	Object.assign(Platform, { isDesktop: desktop, isMobile: !desktop });
	const engine: any = new SyncEngine(
		app,
		{} as any,
		{ ...DEFAULT_SETTINGS, vaultId: "v1" },
		async () => {},
	);
	engine.syncState.set("linked/pic.png", { hash: fnv1aBase64(bytes) });
	const remove = () =>
		engine.applyAttachmentChange({
			path: "linked/pic.png",
			mime_type: "image/png",
			size_bytes: 3,
			mtime: 0,
			updated_at: "",
			deleted: true,
		});
	return { engine, remove, trashed, outsideNow };
}

test("an attachment in a linked folder is deleted elsewhere", async () => {
	const { engine, remove, trashed, outsideNow } = withAttachment();
	await remove();
	expect(trashed).toEqual([]);
	expect(outsideNow()).toEqual({ "pic.png": "PNG" });
	expect(engine.ignoredFiles.all()).toEqual(["linked/pic.png"]);
	engine.destroy();
});

test("on mobile the delete goes through, and no real path is asked for", async () => {
	const real = spyOn(fs.realpathSync, "native");
	const { engine, remove, trashed } = withAttachment(false);
	await remove();
	expect(trashed).toEqual(["linked/pic.png"]);
	expect(real).not.toHaveBeenCalled();
	real.mockRestore();
	engine.destroy();
});
