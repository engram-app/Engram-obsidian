/** A folder in the vault that is a link to one outside it: what another device
 *  deletes or renames must leave the user's real files there alone (#763). */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSystemAdapter, Platform, TFile } from "obsidian";
import { fnv1aBase64 } from "../src/content-hash";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { __noticeCapture } from "./__mocks__/obsidian";
import { onCaseInsensitiveDisk } from "./helpers/case-insensitive-disk";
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

/** The linked folder with the texts Obsidian shows. The files must be there too. */
const linkedNow = (x: Awaited<ReturnType<typeof device>>, d: any = x.d) => {
	const files = Object.fromEntries(
		[...d.disk]
			.filter(([p]: [string, string]) => p.startsWith("linked/"))
			.map(([p, text]: [string, string]) => [p.slice("linked/".length), text]),
	);
	expect(Object.keys(x.outsideNow()).sort()).toEqual(Object.keys(files).sort());
	return files;
};
const later = async (d: any) => {
	for (let i = 0; i < 3; i++) await d.catchUp();
	await d.engine.recheckNameTaken();
	await tick(200);
};
const settledAll = async (d: any) => {
	await tick(400);
	await later(d);
};
/** The state `main.ts` saves with the rest, for a restart on the same disk. */
const onSameDisk = (x: Awaited<ReturnType<typeof device>>, more = (_d: any) => {}) => {
	const ignored = x.d.engine.ignoredFiles.serialize();
	return (d: any) => {
		putOnDisk(d, x.base);
		more(d);
		d.engine.ignoredFiles.hydrate(ignored);
	};
};

describe("a change of case only, in a linked folder on a disk that ignores case", () => {
	const renamed = async () => {
		const x = await device({ "linked/a.md": MINE, "b.md": OTHER });
		onCaseInsensitiveDisk(x.d);
		__noticeCapture.notices.length = 0;
		x.server.renameNote(x.at("linked/a.md"), "linked/A.md", true);
		await settledAll(x.d);
		return x;
	};

	test("the file stays, the user is told why, and nothing is sent twice", async () => {
		const x = await renamed();
		x.server.edit(x.at("linked/A.md"), 0, " EDIT");
		await settledAll(x.d);
		await tick(1_600);
		expect(x.outsideNow()).toEqual({ "a.md": MINE });
		expect(alive(x.server)).toEqual(["b.md", "linked/A.md"]);
		const { message, category } = x.d.engine.issues.get("linked/A.md");
		expect(category).toBe("name_taken");
		expect(message).toContain("outside your vault");
		expect(__noticeCapture.notices.map((n) => n.message)).toEqual([message]);
		await x.d.end();
	});

	test("the user renames the file too: it is that note again, with every edit", async () => {
		const x = await renamed();
		x.server.edit(x.at("linked/A.md"), 0, " EDIT");
		await tick(200);
		x.d.save("linked/a.md", `${MINE}my edit\n`);
		await tick(200);
		x.d.rename("linked/a.md", "linked/A.md");
		await settledAll(x.d);
		const text = `${MINE.replace("# Mine", "# Mine EDIT")}my edit\n`;
		expect([...x.d.disk].sort()).toEqual([
			["b.md", OTHER],
			["linked/A.md", text],
		]);
		expect(alive(x.server)).toEqual(["b.md", "linked/A.md"]);
		expect(x.server.text(x.at("linked/A.md"))).toBe(text);
		expect(x.d.engine.issues.all()).toEqual([]);
		await x.d.end();
	});

	test("the note is deleted elsewhere after that: the file stays, and is let go", async () => {
		const x = await renamed();
		x.server.remove(x.at("linked/A.md"), true);
		await settledAll(x.d);
		expect(x.outsideNow()).toEqual({ "a.md": MINE });
		expect(alive(x.server)).toEqual(["b.md"]);
		expect(x.d.engine.ignoredFiles.all()).toEqual(["linked/a.md"]);
		expect(x.d.engine.issues.all()).toEqual([]);
		await x.d.end();
	});
});

describe("notes in a linked folder that take each other's names elsewhere", () => {
	const swap = (x: Awaited<ReturnType<typeof device>>) => {
		const [a, b] = [x.at("linked/a.md"), x.at("linked/b.md")];
		x.server.renameNote(a, "linked/t.md", false);
		x.server.renameNote(b, "linked/a.md", false);
		x.server.renameNote(a, "linked/b.md", false);
	};
	const chain = (x: Awaited<ReturnType<typeof device>>) => {
		x.server.renameNote(x.at("linked/b.md"), "linked/c.md", false);
		x.server.renameNote(x.at("linked/a.md"), "linked/b.md", false);
	};
	for (const [name, act] of [
		["swap", swap],
		["chain", chain],
	] as const) {
		test(`a ${name}: the user's files stay as they are, and no new names appear`, async () => {
			const x = await device({ "linked/a.md": MINE, "linked/b.md": OTHER, "x.md": OTHER });
			__noticeCapture.notices.length = 0;
			await x.d.connect(false);
			act(x);
			await x.d.connect(true);
			await settledAll(x.d);
			const files =
				name === "swap"
					? { "a.md": MINE, "b.md": OTHER }
					: { "a.md": MINE, "b.md": OTHER, "c.md": OTHER };
			const onServer = alive(x.server);
			expect(linkedNow(x)).toEqual(files);
			expect(x.d.engine.ignoredFiles.all()).toEqual(["linked/a.md", "linked/b.md"]);
			await tick(1_700);
			expect(__noticeCapture.notices.map((n) => n.message)).toEqual([
				expect.stringContaining("2 files are outside your vault"),
			]);
			// A later edit elsewhere is not written over a file that was let go.
			x.server.edit(x.at("linked/b.md"), 0, " LATER");
			await settledAll(x.d);
			expect(linkedNow(x)).toEqual(files);
			const next: any = await x.d.restart(false, onSameDisk(x));
			await next.connect(true);
			await settledAll(next);
			expect(linkedNow(x, next)).toEqual(files);
			expect(alive(x.server)).toEqual(onServer);
			await next.end();
		});
	}
});

test("what was let go of for one vault syncs in the next, the user's own choice does not", async () => {
	const x = await device({ "linked/a.md": MINE, "b.md": OTHER });
	x.d.engine.ignoredFiles.add("mine.pdf");
	x.server.remove(x.at("linked/a.md"), true);
	await settledAll(x.d);
	const saved = x.d.engine.ignoredFiles.serialize();
	expect(x.d.engine.ignoredFiles.all()).toEqual(["linked/a.md", "mine.pdf"]);
	x.d.engine.wipePerVaultState();
	expect(x.d.engine.ignoredFiles.all()).toEqual(["mine.pdf"]);
	x.d.engine.ignoredFiles.hydrate(saved);
	x.d.engine.wipePerVaultState();
	expect(x.d.engine.ignoredFiles.all()).toEqual(["mine.pdf"]);
	await x.d.end();
});

describe("the system call for a real path fails", () => {
	const eisdir = () => {
		throw Object.assign(new Error("EISDIR: illegal operation"), { code: "EISDIR" });
	};
	const act = async () => {
		const x = await device({ "a.md": MINE, "b.md": OTHER, "linked/c.md": MINE });
		x.server.remove(x.at("a.md"), true);
		x.server.renameNote(x.at("b.md"), "new.md", true);
		x.server.remove(x.at("linked/c.md"), true);
		await settledAll(x.d);
		return x;
	};

	test("Node's own way is used, and tells inside from outside", async () => {
		const native = spyOn(fs.realpathSync, "native").mockImplementation(eisdir as any);
		const x = await act();
		native.mockRestore();
		expect(fs.readdirSync(x.base).sort()).toEqual(["linked", "new.md"]);
		expect(linkedNow(x)).toEqual({ "c.md": MINE });
		expect(x.d.engine.issues.all()).toEqual([]);
		await x.d.end();
	});

	test("that fails too: every file stays, and the Sync Center says so", async () => {
		const own = fs.realpathSync;
		const failing = Object.assign(eisdir, { native: eisdir });
		const both = spyOn(fs, "realpathSync").mockImplementation(failing as any);
		(fs.realpathSync as any).native = eisdir;
		const x = await act();
		both.mockRestore();
		expect(fs.realpathSync).toBe(own);
		expect(fs.readFileSync(join(x.base, "a.md"), "utf8")).toBe(MINE);
		expect(linkedNow(x)).toEqual({ "c.md": MINE });
		expect(x.d.engine.issues.get("a.md").message).toContain("could not check");
		expect(x.d.engine.issues.get("linked/c.md").message).toContain("could not check");
		await x.d.end();
	});
});

/** When `path`'s file was made: before this session, or in it by the first sync. */
const madeAt = (x: Awaited<ReturnType<typeof device>>, path: string, when: string) => {
	const file = x.d.app.vault.getFileByPath(path);
	file.stat.ctime = when === "earlier" ? 1 : Date.now() + 1000;
};

for (const [typed, when] of [
	["", "earlier"],
	["", "this session"],
	["my edit\n", "earlier"],
	["my edit\n", "this session"],
]) {
	test(`its note is renamed there and back, then the file ${typed && "with an edit "}is restored, made ${when}: it syncs at once`, async () => {
		const x = await device({ "linked/a.md": MINE, "b.md": OTHER });
		madeAt(x, "linked/a.md", when);
		const note = x.at("linked/a.md");
		x.server.renameNote(note, "new.md", true);
		await settledAll(x.d);
		if (typed) x.d.save("linked/a.md", `${MINE}${typed}`);
		x.server.edit(note, 0, " EDIT");
		await settledAll(x.d);
		x.server.renameNote(note, "linked/a.md", true);
		await settledAll(x.d);
		expect(linkedNow(x)).toEqual({ "a.md": `${MINE}${typed}` });
		await x.d.engine.syncAgain("linked/a.md");
		await settledAll(x.d);
		const server = MINE.replace("# Mine", "# Mine EDIT");
		expect(linkedNow(x)).toEqual({ "a.md": server });
		const kept = [...x.d.disk].filter(([p]) => p.startsWith("Engram replaced notes/"));
		expect(kept.map(([, text]) => text)).toEqual([`${MINE}${typed}`]);
		x.d.save("linked/a.md", `${server}typed later\n`);
		await settledAll(x.d);
		expect(x.server.text(note)).toBe(`${server}typed later\n`);
		expect(alive(x.server).filter((p) => p.startsWith("linked/"))).toEqual(["linked/a.md"]);
		await x.d.end();
	});
}

for (const when of ["earlier", "this session"]) {
	test(`the restored file, made ${when}, reads as its note does: no copy, and the next edit is sent`, async () => {
		const x = await device({ "linked/a.md": MINE, "b.md": OTHER });
		madeAt(x, "linked/a.md", when);
		const note = x.at("linked/a.md");
		x.server.renameNote(note, "new.md", true);
		await settledAll(x.d);
		x.server.renameNote(note, "linked/a.md", true);
		await settledAll(x.d);
		await x.d.engine.syncAgain("linked/a.md");
		await settledAll(x.d);
		expect(linkedNow(x)).toEqual({ "a.md": MINE });
		x.d.save("linked/a.md", `${MINE}typed later\n`);
		await settledAll(x.d);
		expect(x.server.text(note)).toBe(`${MINE}typed later\n`);
		expect(linkedNow(x)).toEqual({ "a.md": `${MINE}typed later\n` });
		expect([...x.d.disk.keys()].filter((p) => p.startsWith("Engram replaced"))).toEqual([]);
		await x.d.end();
	});
}
