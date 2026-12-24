// tests/sim/machine-folder-synced-content.test.ts
//
// A folder can turn machine-made after its notes synced (a `Cargo.toml` appears
// next to `target`), or an update can start to recognise one. Nothing already
// synced may be deleted by that: not here, not on the server, not on the other
// device. Only files that never synced stay local.
import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SimClock } from "./clock";
import { ModelServer } from "./model-server";
import { Replica } from "./replica";
import { Scheduler } from "./scheduler";

afterAll(() => Replica.restoreGlobals());

test("synced notes in a folder that turns machine-made keep syncing, new ones stay local", async () => {
	const clock = new SimClock();
	const scheduler = new Scheduler(77, clock);
	const server = new ModelServer({ scheduler });
	const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "sim-machine-"));
	const live = async (r: Replica): Promise<string[]> => {
		const p = (
			r.engine as unknown as {
				enumerateServerState: () => Promise<{ notes: Map<string, { deleted: boolean }> }>;
			}
		).enumerateServerState();
		await scheduler.drain();
		return [...(await p).notes]
			.filter(([, v]) => !v.deleted)
			.map(([k]) => k)
			.sort();
	};
	const sync = async (r: Replica) => {
		const p = r.fullSync();
		await scheduler.drain();
		await p;
		await scheduler.drain();
	};
	try {
		const a = await Replica.boot({ id: "A", server, scheduler, clock, rootDir });
		const b = await Replica.boot({ id: "B", server, scheduler, clock, rootDir });
		await scheduler.drain();
		await a.createNote("app/target/plan.md", "v1\n");
		await a.createNote("keep.md", "kept\n");
		await scheduler.drain();
		const synced = ["app/target/plan.md", "keep.md"];
		expect(await live(a)).toEqual(synced);

		await a.createNote("app/Cargo.toml", "[package]\n");
		await a.createNote("app/target/doc/README.md", "generated\n");
		await scheduler.drain();
		await sync(a);
		await sync(b);
		await sync(a);

		expect(await live(a)).toEqual(synced);
		for (const r of [a, b]) {
			expect(r.trashed()).toEqual([]);
			expect(fs.readFileSync(path.join(rootDir, r.id, "app/target/plan.md"), "utf8")).toBe(
				"v1\n",
			);
		}
		expect(fs.existsSync(path.join(rootDir, "A", "app/target/doc/README.md"))).toBe(true);
		expect(fs.existsSync(path.join(rootDir, "B", "app/target/doc/README.md"))).toBe(false);

		// An edit from the other device still arrives in the skipped folder.
		await b.openNote("app/target/plan.md");
		await scheduler.drain();
		await b.editNote("app/target/plan.md", "v2\n");
		await scheduler.drain();
		await sync(a);
		expect(fs.readFileSync(path.join(rootDir, "A", "app/target/plan.md"), "utf8")).toBe("v2\n");
	} finally {
		fs.rmSync(rootDir, { recursive: true, force: true });
	}
});
