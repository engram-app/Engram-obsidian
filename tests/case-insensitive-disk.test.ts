/** Two paths that differ only in case are two notes on the server and one file
 *  on macOS and Windows (#764). */
import { describe, expect, test } from "bun:test";
import { TFile, TFolder } from "obsidian";
import { fnv1aBase64 } from "../src/content-hash";
import { encodeUpdateFrame } from "../src/crdt/wire";
import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";
import { __noticeCapture } from "./__mocks__/obsidian";
import { onCaseInsensitiveDisk } from "./helpers/case-insensitive-disk";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { genesisOf, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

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

/** An engine with `files` of attachments, on such a disk. */
const withAttachments = (files: string[]) => {
	const folders = new Set(files.map((p) => p.slice(0, p.lastIndexOf("/"))));
	const tree = new Map<string, any>([
		...[...folders].map((p) => [p, new TFolder(p, [])] as [string, any]),
		...files.map((p) => [p, new TFile(p)] as [string, any]),
	]);
	const bytes = new TextEncoder().encode("PNG").buffer as ArrayBuffer;
	const trashed: string[] = [];
	const vault: any = {
		configDir: ".obsidian",
		adapter: {},
		getAbstractFileByPath: (p: string) => tree.get(p) ?? null,
		getFileByPath: (p: string) => (tree.get(p) instanceof TFile ? tree.get(p) : null),
		getAllLoadedFiles: () => [...tree.values()],
		getName: () => "Test Vault",
		readBinary: async () => bytes,
		create: async () => {},
		createFolder: async () => {},
		rename: async (file: any, to: string) => {
			tree.delete(file.path);
			file.path = to;
			tree.set(to, file);
		},
	};
	onCaseInsensitiveDisk({ app: { vault } });
	vault.createBinary = async (p: string) => {
		if (await vault.adapter.exists(p)) throw new Error("File already exists.");
		tree.set(p, new TFile(p));
	};
	const engine: any = new SyncEngine(
		{
			vault,
			workspace: { getLeavesOfType: () => [] },
			fileManager: {
				trashFile: async (file: any) => {
					trashed.push(file.path);
					tree.delete(file.path);
				},
			},
		} as any,
		{ getAttachment: async () => ({ bytes, content_hash: "h" }) } as any,
		{ ...DEFAULT_SETTINGS, vaultId: "v1" },
		async () => {},
	);
	const change = { mime_type: "image/png", size_bytes: 3, mtime: 0, updated_at: "" };
	const inbound = (path: string, deleted = false) =>
		engine.applyAttachmentChange({ ...change, path, deleted });
	return { tree, engine, inbound, trashed, bytes };
};

test("an attachment that differs only in case is not written over the first", async () => {
	const { tree, engine, inbound } = withAttachments(["Pics/A.png"]);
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

const stuckNote = async () => {
	const x = await device({ "Notes/Idea.md": MINE, "b.md": TWIN });
	x.server.renameNote(x.at("b.md"), "Notes/idea.md", true);
	await tick(400);
	return x;
};
const again = async (d: any) => {
	for (let i = 0; i < 3; i++) {
		await d.catchUp();
		await d.engine.recheckNameTaken();
		await tick(200);
	}
};

test("a note stuck at a twin stays put after a day without a retry", async () => {
	const x = await stuckNote();
	for (const r of x.d.engine.stuckMoves.values()) r.since -= 25 * 3_600_000;
	await again(x.d);
	expect([...x.d.disk.keys()].sort()).toEqual(["Notes/Idea.md", "b.md"]);
	expect(x.alive().map(([p]) => p)).toEqual(["Notes/Idea.md", "Notes/idea.md"]);
	await x.d.end();
});

test("a note stuck at a twin and edited while off is not sent as a new note", async () => {
	const x = await stuckNote();
	x.d.save("b.md", `${TWIN}my edit\n`);
	for (const r of x.d.engine.stuckMoves.values()) r.restored = true; // as after a restart
	await again(x.d);
	expect(x.alive().map(([p]) => p)).toEqual(["Notes/Idea.md", "Notes/idea.md"]);
	await x.d.end();
});

test("a note stuck at a twin and deleted elsewhere does not come back", async () => {
	const x = await stuckNote();
	x.server.remove(x.at("Notes/idea.md"), true);
	await tick(300);
	await again(x.d);
	expect(x.alive().map(([p]) => p)).toEqual(["Notes/Idea.md"]);
	await x.d.end();
});

test("a stuck note gets the server's text and loses its issue once the name is free", async () => {
	const x = await stuckNote();
	x.server.edit(x.at("Notes/idea.md"), 2, " EDIT");
	await tick(300);
	x.d.rename("Notes/Idea.md", "Notes/First.md");
	await tick(300);
	await again(x.d);
	expect(x.d.disk.get("Notes/idea.md")).toContain(" EDIT");
	expect(x.d.engine.issues.get("Notes/idea.md")).toBeUndefined();
	await x.d.end();
});

/** Quit and start again, on the same kind of disk from the first moment. */
describe("another note or attachment took the file of a waiting one", () => {
	const oldPathTaken = async (text: string, live = false) => {
		const x = await stuckNote();
		if (!live) await x.d.connect(false);
		x.server.create(`other${runs}`, "b.md", encodeUpdateFrame(genesisOf(text)));
		if (!live) await x.d.connect(true);
		await tick(400);
		await again(x.d);
		expect(x.d.disk.get("b.md")).toBe(text);
		return x;
	};

	for (const how of ["at the next connect", "live"] as const) {
		const live = how === "live";
		for (const [name, text] of [
			["other text", "# Other\n"],
			["the same text", TWIN],
		]) {
			test(`the waiting note is deleted elsewhere: the file stays (${name}, ${how})`, async () => {
				const x = await oldPathTaken(text, live);
				x.server.remove(x.at("Notes/idea.md"), true);
				await tick(400);
				await again(x.d);
				expect(x.d.disk.get("b.md")).toBe(text);
				await x.d.end();
			});

			test(`an edit of the file goes to the note that has it now (${name}, ${how})`, async () => {
				const x = await oldPathTaken(text, live);
				x.d.save("b.md", `${text}typed\n`);
				await tick(400);
				await again(x.d);
				expect(x.at("b.md").id).toBe(`other${runs}`);
				expect(x.server.text(x.at("b.md"))).toBe(`${text}typed\n`);
				expect(x.server.text(x.at("Notes/idea.md"))).toBe(TWIN);
				await x.d.end();
			});

			test(`the user renames the file: the note that has it now is renamed (${name}, ${how})`, async () => {
				const x = await oldPathTaken(text, live);
				x.d.rename("b.md", "c.md");
				await tick(400);
				await again(x.d);
				expect(x.d.map.pathForId(`other${runs}`)).toBe("c.md");
				expect(x.d.map.pathForId(x.at("Notes/idea.md").id)).toBe("Notes/idea.md");
				await x.d.end();
			});
		}
	}

	test("a new note at a waiting path while online arrives and survives a restart, and the waiting note still comes home", async () => {
		const x = await oldPathTaken("# Other\n", true);
		expect(x.d.engine.issues.get("Notes/idea.md")?.category).toBe("name_taken");
		// Previous text of the waiting file is kept locally in replaced notes, not uploaded as a conflict copy.
		const replaced = [...x.d.disk.keys()].filter((p) => p.startsWith("Engram replaced notes/"));
		expect(replaced).toHaveLength(1);
		expect(x.d.disk.get(replaced[0])).toBe(TWIN);
		expect([...x.d.disk.keys()].filter((p) => p.includes("(conflict"))).toEqual([]);

		// Free the taken name and restart: both notes have their own files.
		x.d.rename("Notes/Idea.md", "Notes/First.md");
		await tick(300);
		await again(x.d);
		expect(x.d.disk.get("Notes/idea.md")).toBe(TWIN);
		expect(x.d.disk.get("b.md")).toBe("# Other\n");
		expect(x.d.engine.issues.all()).toEqual([]);

		const next = await restarted(x);
		expect(next.disk.get("Notes/idea.md")).toBe(TWIN);
		expect(next.disk.get("b.md")).toBe("# Other\n");
		expect(next.engine.issues.all()).toEqual([]);
		await next.end();
	});

	test("a new note at a waiting path while online after a restart arrives cleanly", async () => {
		const x = await stuckNote();
		const d = await restarted(x);
		expect(d.engine.stuckMoves.has("b.md")).toBe(true);
		x.server.create(`other${runs}`, "b.md", encodeUpdateFrame(genesisOf("# Other\n")));
		await tick(400);
		await again(d);
		expect(d.disk.get("b.md")).toBe("# Other\n");
		expect(d.engine.stuckMoves.has("b.md")).toBe(false);
		expect(d.engine.issues.get("Notes/idea.md")?.category).toBe("name_taken");
		await d.end();
	});

	test("a new empty note at a waiting path while online gets its file once edited", async () => {
		const x = await stuckNote();
		x.server.create(`other${runs}`, "b.md", encodeUpdateFrame(genesisOf("")));
		await tick(400);
		await again(x.d);
		x.server.edit(x.at("b.md"), 0, "# Other\n");
		await tick(400);
		await again(x.d);
		expect(x.d.disk.get("b.md")).toBe("# Other\n");
		expect(x.d.engine.stuckMoves.has("b.md")).toBe(false);
		expect([...x.d.disk.keys()].filter((p) => p.includes("(conflict"))).toEqual([]);
		const replaced = [...x.d.disk.keys()].filter((p) => p.startsWith("Engram replaced notes/"));
		expect(replaced).toHaveLength(1);
		expect(x.d.disk.get(replaced[0])).toBe(TWIN);
		await x.d.end();
	});

	test("a waiting file's local edit is kept in replaced notes when a new note takes its path online", async () => {
		const x = await stuckNote();
		const edited = `${TWIN}my edit\n`;
		x.d.save("b.md", edited);
		await tick(100);
		x.server.create(`other${runs}`, "b.md", encodeUpdateFrame(genesisOf("# Other\n")));
		await tick(400);
		await again(x.d);
		expect(x.d.disk.get("b.md")).toBe("# Other\n");
		const replaced = [...x.d.disk.keys()].filter((p) => p.startsWith("Engram replaced notes/"));
		expect(replaced).toHaveLength(1);
		expect(x.d.disk.get(replaced[0])).toBe(edited);
		await x.d.end();
	});

	test("another note renamed onto a waiting file's path online gets that file", async () => {
		const x = await device({ "Notes/Idea.md": MINE, "b.md": TWIN, "c.md": "# Other\n" });
		x.server.renameNote(x.at("b.md"), "Notes/idea.md", true);
		await tick(400);
		x.server.renameNote(x.at("c.md"), "b.md", true);
		await tick(400);
		await again(x.d);
		expect(x.d.disk.has("c.md")).toBe(false);
		expect(x.d.disk.get("b.md")).toBe("# Other\n");
		expect(x.d.engine.stuckMoves.has("b.md")).toBe(false);
		expect(x.d.engine.issues.get("Notes/idea.md")?.category).toBe("name_taken");
		const replaced = [...x.d.disk.keys()].filter((p) => p.startsWith("Engram replaced notes/"));
		expect(replaced).toHaveLength(1);
		expect(x.d.disk.get(replaced[0])).toBe(TWIN);
		await x.d.end();
	});

	test("a waiting attachment is deleted elsewhere: the file stays", async () => {
		const x = withAttachments(["Pics/A.png", "Old/a.png"]);
		x.engine.app.vault.modifyBinary = async () => {}; // the mock has none
		x.engine.syncState.set("Pics/a.png", { hash: fnv1aBase64(x.bytes), serverHash: "h" });
		await x.engine.renameFollowingIdentity("Old/a.png", "Pics/a.png");
		await x.inbound("Old/a.png"); // another attachment got that path
		expect(x.engine.syncState.has("Old/a.png")).toBe(true);
		await x.inbound("Pics/a.png", true);
		expect(x.trashed).toEqual([]);
		x.engine.destroy();
	});
});

const restarted = async (x: Awaited<ReturnType<typeof device>>, whileOff = () => {}) => {
	const next: any = await x.d.restart(false, (d: any) => {
		onCaseInsensitiveDisk(d);
	});
	whileOff();
	await next.startupCheck();
	await next.connect(true);
	await tick(300);
	await again(next);
	return next;
};

for (const freed of [false, true]) {
	test(`an edit of a stuck note and a restart, the name ${freed ? "free by then" : "still taken"}`, async () => {
		const x = await stuckNote();
		x.d.save("b.md", `${TWIN}my edit\n`, false);
		x.server.edit(x.at("Notes/idea.md"), 0, " EDIT");
		await tick(300);
		if (freed) x.d.rename("Notes/Idea.md", "First.md");
		const d = await restarted(x);
		const mine = `${TWIN.replace("# idea", "# idea EDIT")}my edit\n`;
		if (!freed) {
			expect(d.disk.get("b.md")).toBe(`${TWIN}my edit\n`);
			expect(x.alive().map(([p]) => p)).toEqual(["Notes/Idea.md", "Notes/idea.md"]);
			d.rename("Notes/Idea.md", "First.md");
			await tick(300);
			await again(d);
		}
		expect([...d.disk].sort()).toEqual([
			["First.md", MINE],
			["Notes/idea.md", mine],
		]);
		expect(x.alive()).toEqual([...d.disk].sort() as [string, string][]);
		expect(d.engine.issues.all()).toEqual([]);
		await d.end();
	});
}

for (const how of ["live", "at the next connect", "during a restart"] as const) {
	for (const edited of [false, true]) {
		test(`a stuck note ${edited ? "with an edit " : ""}is deleted elsewhere, ${how}`, async () => {
			const x = await stuckNote();
			const mine = `${TWIN}my edit\n`;
			if (edited) x.d.save("b.md", mine);
			await tick(100);
			let { d } = x;
			if (how === "live") x.server.remove(x.at("Notes/idea.md"), true);
			else {
				await d.connect(false);
				x.server.remove(x.at("Notes/idea.md"), false);
				if (how === "during a restart") d = await restarted(x);
				else await d.connect(true);
			}
			await tick(400);
			await again(d);
			expect(d.disk.has("b.md")).toBe(false);
			expect(d.disk.get("Notes/Idea.md")).toBe(MINE);
			const others = [...d.disk].filter(([p]) => p !== "Notes/Idea.md");
			expect(others.map(([, text]) => text)).toEqual(edited ? [mine] : []);
			for (const [p] of others) expect(p).toContain("(conflict");
			expect(x.at("Notes/idea.md").deleted).toBe(true);
			expect(d.engine.stuckMoves.size).toBe(0);
			expect(d.engine.issues.all()).toEqual([]);
			await d.end();
		});
	}
}

for (const edited of [false, true]) {
	const mine = edited ? `${TWIN}my edit\n` : TWIN;

	test(`the user renames a stuck note${edited ? " with an edit" : ""}: it stays one note`, async () => {
		const x = await stuckNote();
		if (edited) x.d.save("b.md", mine);
		await tick(100);
		x.d.rename("b.md", "c.md");
		await tick(400);
		await again(x.d);
		expect([...x.d.disk].sort()).toEqual([
			["Notes/Idea.md", MINE],
			["c.md", mine],
		]);
		expect(x.alive()).toEqual([...x.d.disk].sort() as [string, string][]);
		expect(x.d.engine.issues.all()).toEqual([]);
		await x.d.end();
	});

	test(`a stuck note${edited ? " with an edit" : ""} is renamed elsewhere to a free name`, async () => {
		const x = await stuckNote();
		if (edited) x.d.save("b.md", mine);
		await tick(100);
		x.server.renameNote(x.at("Notes/idea.md"), "c.md", true);
		await tick(400);
		await again(x.d);
		expect([...x.d.disk].sort()).toEqual([
			["Notes/Idea.md", MINE],
			["c.md", mine],
		]);
		expect(x.alive()).toEqual([...x.d.disk].sort() as [string, string][]);
		expect(x.d.engine.issues.all()).toEqual([]);
		await x.d.end();
	});
}

test("a waiting note deleted while its file is being made does not come back", async () => {
	const x = await stuckNote();
	await x.d.connect(false);
	x.server.create(`other${runs}`, "b.md", encodeUpdateFrame(genesisOf("# Other\n")));
	await x.d.connect(true);
	await tick(400);
	await again(x.d);
	const note = x.at("Notes/idea.md");
	const { engine } = x.d;
	const recheck = engine.recheckNameTaken;
	engine.recheckNameTaken = async () => {}; // only the call below makes the file
	x.d.rename("Notes/Idea.md", "Notes/First.md");
	await tick(300);
	const { projectedText } = engine.crdt;
	engine.crdt.projectedText = async function (id: string) {
		const text = await projectedText.call(this, id);
		if (id === note.id && !note.deleted) {
			x.server.remove(note, true);
			await x.d.settled();
		}
		return text;
	};
	engine.recheckNameTaken = recheck;
	await engine.recheckNameTaken();
	expect(note.deleted).toBe(true);
	expect(x.d.disk.has("Notes/idea.md")).toBe(false);
	await x.d.end();
});

test("many names taken at once give one notice", async () => {
	const x = await device({ "Notes/Idea.md": MINE });
	__noticeCapture.notices.length = 0;
	for (let i = 0; i < 40; i++)
		x.server.create(`many${i}`, `notes/n${i}.md`, encodeUpdateFrame(genesisOf(`${TWIN}${i}`)));
	await tick(400);
	await again(x.d);
	await waitFor(() => x.d.engine.issues.all().length === 40, "40 stuck notes", 10_000);
	await waitFor(() => __noticeCapture.notices.length > 0, "the notice", 10_000);
	// Past the notice's delay once more: a second one would show by now.
	await tick(1_700);
	expect(__noticeCapture.notices.map((n) => n.message)).toEqual([
		expect.stringContaining("40 files"),
	]);
	await x.d.end();
}, 30_000);

test("the folder of a stuck note is renamed, here or elsewhere: it stays one note", async () => {
	for (const here of [true, false]) {
		const x = await device({ "Notes/Idea.md": MINE, "Old/b.md": TWIN, "Old/c.md": TWIN });
		x.server.renameNote(x.at("Old/b.md"), "Notes/idea.md", true);
		await tick(400);
		if (here) x.d.rename("Old", "New");
		else x.server.renameFolder("Old", "New", true);
		await tick(400);
		await again(x.d);
		expect([...x.d.disk.keys()].sort()).toEqual(["New/b.md", "New/c.md", "Notes/Idea.md"]);
		// This server does not answer the folder move of the device itself.
		const at = here ? "New/b.md" : "Notes/idea.md";
		expect(x.d.map.pathForId(x.at("Notes/idea.md").id)).toBe(at);
		expect(x.server.notes.size).toBe(3);
		await x.d.end();
	}
});

test("the user gives a stuck note the name it waited for", async () => {
	const x = await stuckNote();
	x.d.save("b.md", `${TWIN}my edit\n`);
	x.server.edit(x.at("Notes/idea.md"), 0, " EDIT");
	await tick(300);
	x.d.rename("Notes/Idea.md", "First.md");
	x.d.rename("b.md", "Notes/idea.md");
	await tick(400);
	await again(x.d);
	expect([...x.d.disk].sort()).toEqual([
		["First.md", MINE],
		["Notes/idea.md", `${TWIN.replace("# idea", "# idea EDIT")}my edit\n`],
	]);
	expect(x.alive()).toEqual([...x.d.disk].sort() as [string, string][]);
	expect(x.d.engine.issues.all()).toEqual([]);
	await x.d.end();
});

describe("an attachment whose folder move stopped at a twin", () => {
	const stuckAttachment = async () => {
		const x = withAttachments(["Pics/A.png", "Old/a.png"]);
		const row = { hash: fnv1aBase64(x.bytes), serverHash: "h" };
		x.engine.syncState.set("Pics/a.png", { ...row });
		await x.engine.renameFollowingIdentity("Old/a.png", "Pics/a.png");
		expect([...x.engine.stuckMoves.keys()]).toEqual(["Old/a.png"]);
		return x;
	};

	test("it waits for days, also over a restart, and moves once the name is free", async () => {
		const x = await stuckAttachment();
		const rec = x.engine.stuckMoves.get("Old/a.png");
		Object.assign(rec, { since: rec.since - 3 * 86_400_000, tries: 99 });
		x.engine.restoreFolderIndex(x.engine.exportFolderIndex());
		expect(x.engine.stuckMoves.get("Old/a.png").restored).toBe(true);
		await x.engine.retryStuckMoves();
		expect([...x.tree.keys()]).toEqual(["Pics", "Old", "Pics/A.png", "Old/a.png"]);
		x.tree.delete("Pics/A.png");
		await x.engine.recheckNameTaken();
		await tick(50);
		expect([...x.tree.keys()].filter((p) => p.endsWith(".png"))).toEqual(["Pics/a.png"]);
		expect(x.engine.stuckMoves.size).toBe(0);
		expect(x.engine.issues.all()).toEqual([]);
		x.engine.destroy();
	});

	test("it is deleted elsewhere: the waiting file goes, the other one stays", async () => {
		const x = await stuckAttachment();
		await x.inbound("Pics/a.png", true);
		expect(x.trashed).toEqual(["Old/a.png"]);
		expect(x.tree.has("Pics/A.png")).toBe(true);
		expect(x.engine.stuckMoves.size).toBe(0);
		expect(x.engine.issues.all()).toEqual([]);
		x.engine.destroy();
	});
});
