/**
 * Engram-obsidian#818: `pathForId` rebuilt an index of the whole vault after
 * every write, and `set` asks it each time, so filling 10,000 notes was
 * quadratic. It now looks up one id. The old rebuild lives on here as the
 * reference the lookup must agree with.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { type FileMeta, SyncStore } from "../../src/crdt/sync-store";

setDefaultTimeout(30_000); // a slow CI runner

/** Every id's path, the way the whole-vault rebuild worked it out. `cache` is
 *  the test's own copy of the seeded claims, so a wrong order or a stale entry
 *  in the store's cache cannot leak into the expected answer. */
function rebuild(s: any, cache: Map<string, FileMeta>): Map<string, string> {
	const index = new Map<string, string>();
	for (const [path, meta] of cache) {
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
		const meta = s.map.get(path) ?? cache.get(path);
		if (meta && index.get(meta.note_id) === path) index.delete(meta.note_id);
	}
	for (const id of s.evicted) index.delete(id);
	return index;
}

/** Where the seeded cache says `id` was, the way the whole-vault index did. */
function rebuildPrior(s: any, cache: Map<string, FileMeta>, id: string, now: string | undefined) {
	return [...cache]
		.filter(([, meta]) => meta.note_id === id)
		.map(([path]) => s.resolvePath(path) as string)
		.filter((path) => path !== now);
}

function uncache(cache: Map<string, FileMeta>, id: string | undefined): void {
	for (const [path, meta] of [...cache]) if (meta.note_id === id) cache.delete(path);
}

test("looking up one id agrees with a whole-vault rebuild after any operations", () => {
	const paths = ["a.md", "b.md", "c.md", "d/e.md", "d/f.md"];
	const ids = ["1", "2", "3", "4"];
	let compared = 0;
	const reached = { parked: 0, twoPublished: 0, evicted: 0, prior: 0, replaced: 0 };
	const seeds = Number(process.env.SYNC_STORE_SEEDS ?? 400);
	for (let seed = 1; seed <= seeds; seed++) {
		let r = seed * 7919;
		const pick = <T>(from: readonly T[]): T => {
			r = (r * 1103515245 + 12345) & 0x7fffffff;
			return from[(r >> 8) % from.length]!;
		};
		const docs: Y.Doc[] = [];
		const stores: SyncStore[] = [];
		const caches: Map<string, FileMeta>[] = [];
		// One update per transaction, delivered in any order, so claims also get
		// parked behind a gap.
		const late: { to: number; update: Uint8Array }[] = [];
		let held = "";
		let clients = 0;
		/** A new device, or a device whose vault switch replaced the index doc. */
		const open = (i: number, from?: Y.Doc) => {
			const d = new Y.Doc();
			d.clientID = ++clients;
			// Loaded before the store sees it: the index is built from a full map.
			if (from) Y.applyUpdate(d, Y.encodeStateAsUpdate(from));
			d.on("update", (update: Uint8Array, origin: unknown) => {
				if (origin !== "peer") late.push({ to: 1 - i, update });
			});
			docs[i] = d;
			stores[i] = new SyncStore(d.getMap<FileMeta>("m"));
			stores[i].holdsCommit = (path) => path === held;
			caches[i] = new Map();
		};
		open(0);
		open(1);
		const log: string[] = [];
		for (let step = 0; step < 40; step++) {
			const at = pick([0, 1]);
			const s = stores[at]!;
			const cache = caches[at]!;
			const [p, q, id] = [pick(paths), pick(paths), pick(ids)];
			const ops: Record<string, () => void> = {
				set: () => s.set(p, { note_id: id }),
				seed: () => {
					s.seed(p, { note_id: id });
					cache.delete(p);
					cache.set(p, { note_id: id });
				},
				rename: () => s.rename(p, q),
				delete: () => {
					// The note is gone, so is every path the cache had for it (#686).
					const at = (s as any).resolvePath(p) as string;
					const { overlay, map } = s as any;
					const gone =
						(overlay.get(at) ?? map.get(at))?.note_id ?? s.getMeta(at)?.note_id;
					s.delete(p);
					uncache(cache, gone);
				},
				forget: () => {
					s.forget(p);
					cache.delete(p);
				},
				remoteDelete: () => {
					const { overlay, pendingUpload } = s as any;
					const mine = overlay.get(p)?.note_id;
					const here = s.pathForId(id) === p;
					s.forgetRemoteDelete(p, id);
					if (mine && mine !== id && pendingUpload.has(mine)) return;
					if (here) uncache(cache, id);
					cache.delete(p);
				},
				mint: () => void s.getOrMint(p),
				hold: () => {
					held = pick(["", p]);
				},
				confirm: () => {
					for (const mine of [...(s as any).pendingUpload]) s.confirmUpload(mine);
				},
				commit: () => s.commit(),
				rollback: () => s.rollback(),
				clear: () => {
					s.clear();
					cache.clear();
				},
				// Another client's writes: two claims for one id, and a key set,
				// removed and set again inside one transaction.
				raw: () => {
					const map = docs[at]!.getMap<FileMeta>("m");
					docs[at]!.transact(() => {
						map.set(p, { note_id: id });
						map.delete(q);
						map.set(q, { note_id: id });
					});
				},
				merge: () => Y.applyUpdate(docs[at]!, Y.encodeStateAsUpdate(docs[1 - at]!), "peer"),
				replace: () => {
					open(at, pick([docs[1 - at], undefined]));
					reached.replaced++;
				},
				receive: () => {
					const [next] = late.splice(pick([0, late.length - 1]), 1);
					if (next) Y.applyUpdate(docs[next.to]!, next.update, "peer");
				},
			};
			const op = pick([...Object.keys(ops), "set", "commit", "rename", "receive", "receive"]);
			ops[op]!();
			log.push(`${at}:${op} ${p} ${q} ${id}`);
			// Not after every step: the lookup index is built on first use, so when
			// that happens has to vary too.
			if (pick([0, 1, 2]) > 0) continue;
			for (const [i, store] of stores.entries()) {
				const state = store as any;
				const want = rebuild(state, caches[i]!);
				reached.parked += state.parked.size;
				reached.evicted += state.evicted.size;
				for (const each of new Set([...ids, ...want.keys()])) {
					compared++;
					const wantPath = want.get(each);
					const wantPrior = rebuildPrior(state, caches[i]!, each, wantPath);
					reached.prior += wantPrior.length;
					const got = [store.pathForId(each), store.priorPathsForId(each)];
					if (state.committedPaths(each).length > 1) reached.twoPublished++;
					if (JSON.stringify(got) !== JSON.stringify([wantPath ?? null, wantPrior])) {
						throw new Error(
							`seed ${seed} store ${i} id ${each}: ${got}, want ${wantPath}, ${wantPrior}\n${log.join("\n")}`,
						);
					}
				}
			}
		}
	}
	expect(compared).toBeGreaterThan(seeds * 50);
	for (const [state, times] of Object.entries(reached)) {
		expect(times, state).toBeGreaterThan(0);
	}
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

test("an old name is judged by a few file lookups, not by a walk", () => {
	const store = new SyncStore(new Y.Doc().getMap<FileMeta>("m"));
	const files = new Set<string>();
	for (let i = 0; i < 500; i++) {
		store.seed(`old/${i}.md`, { note_id: `id-${i}` });
		files.add(`old/${i}.md`);
	}
	let asked = 0;
	store.fileAt = (path) => {
		asked++;
		return files.has(path) ? 1 : 0;
	};
	expect(store.entries().length).toBe(500);
	expect(asked).toBe(0); // no note moved: nothing to ask
	for (let i = 0; i < 500; i++) store.set(`new/${i}.md`, { note_id: `id-${i}` });
	store.commit();
	asked = 0;
	// The files have yet to follow: the old names still say whose they are.
	for (let i = 0; i < 500; i++) expect(store.get(`old/${i}.md`)).toBe(`id-${i}`);
	for (let i = 0; i < 500; i++) files.add(`new/${i}.md`);
	for (let i = 0; i < 500; i++) expect(store.get(`old/${i}.md`)).toBeNull();
	expect(store.entries().length).toBe(500);
	expect(asked).toBeLessThanOrEqual(2500);
});

test("a chain of moves: a name is free only when the file there is its own", () => {
	const store = new SyncStore(new Y.Doc().getMap<FileMeta>("m"));
	const files = new Set(["a.md", "b.md"]);
	store.fileAt = (path) => (files.has(path) ? 1 : 0);
	store.seed("a.md", { note_id: "1" });
	store.seed("b.md", { note_id: "2" });
	store.set("c.md", { note_id: "2" });
	store.set("b.md", { note_id: "1" });
	store.commit();
	expect(store.get("a.md")).toBe("1"); // the file at b.md is still note 2's
	files.add("c.md");
	files.delete("a.md");
	expect(store.get("a.md")).toBeNull();
});

test("a remote delete drops the note's old names too", () => {
	const store = new SyncStore(new Y.Doc().getMap<FileMeta>("m"));
	const files = new Set(["c.md"]);
	store.fileAt = (path) => (files.has(path) ? 2 : 0);
	store.seed("a.md", { note_id: "1" });
	store.set("c.md", { note_id: "1" });
	store.commit();
	store.forgetRemoteDelete("c.md", "1");
	files.delete("c.md");
	expect(store.get("a.md")).toBeNull();
});
