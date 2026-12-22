/**
 * Engram-obsidian#818: `pathForId` rebuilt an index of the whole vault after
 * every write, and `set` asks it each time, so filling 10,000 notes was
 * quadratic. It now looks up one id. The old rebuild lives on here as the
 * reference the lookup must agree with.
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { type FileMeta, SyncStore } from "../../src/crdt/sync-store";

/** Every id's path, the way the whole-vault rebuild worked it out. */
function rebuild(s: any): Map<string, string> {
	const index = new Map<string, string>();
	for (const [path, meta] of s.cache) {
		if (s.deleteSet.has(path)) continue;
		const live = s.overlay.get(path)?.note_id ?? s.map.get(path)?.note_id;
		if (live && live !== meta.note_id) continue;
		index.set(meta.note_id, path);
	}
	for (const layer of [s.parked, s.map, s.overlay]) {
		layer.forEach((meta: FileMeta, path: string) => {
			if (!s.deleteSet.has(path)) index.set(meta.note_id, path);
		});
	}
	for (const path of [...s.renames.keys(), ...s.forgotten]) {
		const meta = s.map.get(path) ?? s.cache.get(path);
		if (meta && index.get(meta.note_id) === path) index.delete(meta.note_id);
	}
	for (const id of s.evicted) index.delete(id);
	return index;
}

test("looking up one id agrees with a whole-vault rebuild after any operations", () => {
	const paths = ["a.md", "b.md", "c.md", "d/e.md", "d/f.md"];
	const ids = ["1", "2", "3", "4"];
	let compared = 0;
	let parked = 0;
	for (let seed = 1; seed <= 400; seed++) {
		let r = seed * 7919;
		const pick = <T>(from: readonly T[]): T => {
			r = (r * 1103515245 + 12345) & 0x7fffffff;
			return from[(r >> 8) % from.length]!;
		};
		const docs = [new Y.Doc(), new Y.Doc()];
		docs.forEach((d, i) => {
			d.clientID = i + 1;
		});
		const stores = docs.map((d) => new SyncStore(d.getMap<FileMeta>("m")));
		// One update per transaction, delivered in any order, so claims also get
		// parked behind a gap.
		const late: { to: number; update: Uint8Array }[] = [];
		docs.forEach((d, i) => {
			d.on("update", (update: Uint8Array, origin: unknown) => {
				if (origin !== "peer") late.push({ to: 1 - i, update });
			});
		});
		let held = "";
		for (const s of stores) s.holdsCommit = (path) => path === held;
		const log: string[] = [];
		for (let step = 0; step < 40; step++) {
			const at = pick([0, 1]);
			const s = stores[at]!;
			const [p, q, id] = [pick(paths), pick(paths), pick(ids)];
			const ops: Record<string, () => void> = {
				set: () => s.set(p, { note_id: id }),
				seed: () => s.seed(p, { note_id: id }),
				rename: () => s.rename(p, q),
				delete: () => s.delete(p),
				forget: () => s.forget(p),
				mint: () => void s.getOrMint(p),
				hold: () => {
					held = pick(["", p]);
				},
				commit: () => s.commit(),
				rollback: () => s.rollback(),
				receive: () => {
					const [next] = late.splice(pick([0, late.length - 1]), 1);
					if (next) Y.applyUpdate(docs[next.to]!, next.update, "peer");
				},
			};
			const op = pick([...Object.keys(ops), "set", "commit", "rename", "receive", "receive"]);
			ops[op]!();
			log.push(`${at}:${op} ${p} ${q} ${id}`);
			for (const store of stores) {
				const want = rebuild(store);
				parked += (store as any).parked.size;
				for (const each of new Set([...ids, ...want.keys()])) {
					compared++;
					const got = store.pathForId(each);
					if (got !== (want.get(each) ?? null)) {
						throw new Error(
							`seed ${seed} id ${each}: ${got}, want ${want.get(each)}\n${log.join("\n")}`,
						);
					}
				}
			}
		}
	}
	expect(compared).toBeGreaterThan(50_000);
	expect(parked).toBeGreaterThan(0);
});

test("claims, renames and lookups never walk the vault once per note", () => {
	const map = new Y.Doc().getMap<FileMeta>("m");
	const store = new SyncStore(map);
	for (let i = 0; i < 500; i++) store.seed(`old/${i}.md`, { note_id: `id-${i}` });
	let walks = 0;
	const forEach = map.forEach.bind(map);
	map.forEach = (fn) => {
		walks++;
		forEach(fn);
	};
	const layers = store as any;
	for (const layer of [layers.cache, layers.overlay, layers.forgotten]) {
		const each = layer[Symbol.iterator].bind(layer);
		layer[Symbol.iterator] = () => {
			walks++;
			return each();
		};
	}
	for (let i = 0; i < 500; i++) {
		store.set(`old/${i}.md`, { note_id: `id-${i}` });
		store.priorPathsForId(`id-${i}`);
		store.rename(`old/${i}.md`, `new/${i}.md`);
		store.forget(`gone/${i}.md`);
		expect(store.pathForId(`id-${i}`)).toBe(`new/${i}.md`);
	}
	expect(walks).toBeLessThanOrEqual(1); // the published index, built once
});
