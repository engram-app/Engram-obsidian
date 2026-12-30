// Shared by the simulator tests of notes past MAX_CRDT_NOTE_BYTES (4 MiB).
//
// `until` waits for real file IO (the 4 MiB bodies), which drain cannot see.
import * as fs from "node:fs";
import * as path from "node:path";
import type { Replica } from "./replica";
import { boot, cleanup, type Topology } from "./scenarios";

export const LINE = `${"x".repeat(1023)}\n`;
export const big = (tag: string) => `${tag}\n${LINE.repeat(4 * 1024 + 8)}end\n`;
export const read = (r: Replica, rel: string) => {
	const p = path.join(r.vaultDir, rel);
	return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
};
export const files = (r: Replica) =>
	fs
		.readdirSync(r.vaultDir)
		.filter((f) => f.endsWith(".md"))
		.sort();
/** Short names for texts of 4 MiB, so a failure can be read. */
export const short = (text: string | null | undefined) =>
	text == null ? text : `${text.slice(0, 30)}|${text.length}`;

export async function until(t: Topology, cond: () => boolean, label: string): Promise<void> {
	for (let i = 0; i < 300; i++) {
		await t.scheduler.drain();
		if (cond()) return;
		await Bun.sleep(5);
	}
	throw new Error(`never reached: ${label}`);
}
export async function settle(t: Topology): Promise<void> {
	for (let i = 0; i < 12; i++) {
		await t.scheduler.drain();
		await Bun.sleep(5);
	}
}

/** Offline, a rename that waits keeps a timer alive: `drain` would not end. */
export async function steps({ t }: Setup): Promise<void> {
	for (let i = 0; i < 60; i++) {
		await t.scheduler.step();
		await Bun.sleep(3);
	}
}

/** A and B hold `n.md` ("v1 body\n") and the server knows it. `posts` are the
 *  POST /notes bodies from here on; `lose` drops the server's own updates to A. */
async function setup(seed: number) {
	const t = await boot(seed, ["A", "B"], { strictRestPath: true });
	const [a, b] = t.replicas;
	await a.createNote("n.md", "v1 body\n");
	await t.scheduler.drain();
	for (const r of t.replicas) {
		await r.goOffline();
		await r.goOnline();
	}
	await until(t, () => read(b, "n.md") === "v1 body\n", "B has the note");
	const posts: any[] = [];
	const server = t.server as any;
	const http = server.http.bind(server);
	server.http = (req: any) => {
		const res = http(req);
		if (req.method === "POST" && /\/notes$/.test(req.url))
			posts.push({ ...JSON.parse(req.body), status: res.status ?? 200 });
		return res;
	};
	const link = { lose: false };
	const deliver = server.deliver.bind(server);
	server.deliver = (id: string, frame: any) => {
		if (link.lose && id === "A" && frame[3] === "note_yjs_update") return;
		deliver(id, frame);
	};
	const text = () => [...t.server.state().notes.values()][0]?.content;
	const everywhere = (want: string) => () =>
		text() === want && read(a, "n.md") === want && read(b, "n.md") === want;
	return { t, a, b, e: a.engine as any, posts, link, text, everywhere };
}

export type Setup = Awaited<ReturnType<typeof setup>>;

export async function run(seed: number, body: (s: Setup) => Promise<void>) {
	const s = await setup(seed);
	try {
		await body(s);
	} finally {
		cleanup(s.t);
	}
}
