// "Push all, delete remote" waits for a running catch-up (#929). What the user
// renames or writes meanwhile, or while the files upload, is not a remote extra;
// a note another device sent through the opened gate still is (e2e test_86).
import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { Replica } from "./replica";
import { boot, cleanup, type Topology } from "./scenarios";

afterAll(() => Replica.restoreGlobals());

const live = (t: Topology): string[] =>
	[...(t.server as any).byId.values()].filter((n: any) => !n.deleted).map((n: any) => n.path);
const onDisk = (r: Replica, p: string) => fs.existsSync(path.join(r.vaultDir, p));

/** Replace-remote on A while a catch-up runs; `act` happens at 20 s. Every
 *  server page takes 60 s, so a note B sends then lands on A at 60 s, and the
 *  replace reads its own list until 180 s. */
async function replaceWhile(
	t: Topology,
	act: (a: Replica, b: Replica | undefined) => unknown,
): Promise<Replica> {
	const [a, b] = t.replicas as [Replica, Replica | undefined];
	const engine = a.engine as any;
	const real = engine.crdtCatchupSince;
	engine.setCrdtCatchupSince(async (...args: any[]) => {
		await new Promise((r) => setTimeout(r, 60_000));
		return real(...args);
	});
	const localSnapshot = engine.beginReplaceRemote();
	void engine.catchupViaSeqReplay();
	const push = engine.pushAll({ replaceRemote: true, localSnapshot });
	setTimeout(() => void act(a, b), 20_000);
	await t.scheduler.drain();
	await push;
	return a;
}

/** What the next sync does with it: a row deleted on the server is trashed here. */
async function syncAgain(t: Topology, a: Replica): Promise<void> {
	void (a.engine as any).catchupViaSeqReplay();
	await t.scheduler.drain();
	void a.engine.fullSync();
	await t.scheduler.drain();
}

async function start(ids: string[]): Promise<Topology> {
	const t = await boot(934, ids);
	await t.replicas[0]!.createNote("Keep.md", "keep");
	await t.replicas[0]!.createNote("Old.md", "old");
	await t.replicas[0]!.createNote("Dir/In.md", "in");
	await t.scheduler.drain();
	return t;
}

for (const [name, act, file] of [
	["renamed", (a: Replica) => a.renameNote("Old.md", "New.md"), "New.md"],
	["written", (a: Replica) => a.createNote("Typed.md", "typed"), "Typed.md"],
	[
		"moved with its folder",
		(a: Replica) => a.renameFolder("Dir", "Dir2", "folder-first" as any),
		"Dir2/In.md",
	],
	[
		"written and then renamed",
		async (a: Replica) => {
			await a.createNote("Typed.md", "typed");
			setTimeout(() => void a.renameNote("Typed.md", "Typed 2.md"), 10_000);
		},
		"Typed 2.md",
	],
] as const)
	test(`replace-remote keeps a note ${name} while it waits`, async () => {
		const t = await start(["A"]);
		try {
			const a = await replaceWhile(t, act);
			expect((a.engine as any).replaceProblem).toBeNull();
			await syncAgain(t, a);
			expect(live(t)).toContain(file);
			expect(onDisk(a, file)).toBe(true);
		} finally {
			cleanup(t);
		}
	});

test("a create that leaves through the durable queue is this device's own", async () => {
	const t = await start(["A"]);
	try {
		const [a] = t.replicas as [Replica];
		const engine = a.engine as any;
		// The live create fails once, so the note goes out through the op queue.
		const direct = engine.crdtCreate;
		engine.setCrdtCreate(async () => {
			throw new Error("sendRequest timeout: crdt_create");
		});
		await replaceWhile(t, (r) => r.createNote("Queued.md", "queued"));
		engine.setCrdtCreate(direct);
		expect(engine.replaceProblem).toBeNull();
		await syncAgain(t, a);
		expect(live(t)).toContain("Queued.md");
		expect(onDisk(a, "Queued.md")).toBe(true);
	} finally {
		cleanup(t);
	}
});

test("a note another device sends during the wait is still a remote extra", async () => {
	const t = await start(["A", "B"]);
	try {
		let arrived = false;
		const a = await replaceWhile(t, (r, b) => {
			void b!.createNote("FromB.md", "from b");
			setTimeout(() => {
				arrived = onDisk(r, "FromB.md");
			}, 60_000);
		});
		expect(arrived).toBe(true);
		expect((a.engine as any).replaceProblem).toBeNull();
		expect(live(t)).not.toContain("FromB.md");
		expect(live(t)).toContain("Keep.md");
	} finally {
		cleanup(t);
	}
});

for (const [name, change, file] of [
	["edits", (a: Replica) => a.editNote("FromB.md", "from b, and mine"), "FromB.md"],
	["renames", (a: Replica) => a.renameNote("FromB.md", "Mine.md"), "Mine.md"],
] as const)
	test(`a note from another device that the user ${name} here is kept`, async () => {
		const t = await start(["A", "B"]);
		try {
			const a = await replaceWhile(t, (r, b) => {
				void b!.createNote("FromB.md", "from b");
				setTimeout(() => void change(r), 60_000);
			});
			await syncAgain(t, a);
			expect(live(t)).toContain(file);
			expect(onDisk(a, file)).toBe(true);
		} finally {
			cleanup(t);
		}
	});
