/**
 * Tests: SyncStore — the layered view over `filemeta_v0` (#362).
 *
 * The interesting behaviour is not "a map stores things". It is that local
 * state which is true-but-not-yet-agreed stays visible to reads and invisible
 * to peers until commit, and that the rename layer removes the window our
 * folder-rename-mint-resurrection bug lives in.
 */
import { describe, expect, spyOn, test } from "bun:test";
import * as Y from "yjs";
import { NoteIdMap } from "../src/crdt/note-id-map";
import { SyncStore } from "../src/crdt/sync-store";

function store_(): { store: SyncStore; doc: Y.Doc; map: Y.Map<any> } {
	const doc = new Y.Doc();
	const map = doc.getMap<any>("filemeta_v0");
	return { store: new SyncStore(map), doc, map };
}

describe("layered reads", () => {
	test("a staged entry is readable immediately", () => {
		const { store } = store_();
		store.set("a.md", { note_id: "id-a" });

		expect(store.get("a.md")).toBe("id-a");
		expect(store.has("a.md")).toBe(true);
	});

	test("a staged entry is INVISIBLE to the shared doc until commit", () => {
		const { store, map } = store_();
		store.set("a.md", { note_id: "id-a" });

		expect(map.has("a.md")).toBe(false);

		store.commit();
		expect(map.get("a.md")).toEqual({ note_id: "id-a" });
	});

	test("a committed entry from another device is readable", () => {
		const { store, map } = store_();
		map.set("remote.md", { note_id: "id-remote" });

		expect(store.get("remote.md")).toBe("id-remote");
	});

	test("the overlay wins over a committed entry for the same path", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "old" });
		store.set("a.md", { note_id: "new" });

		expect(store.get("a.md")).toBe("new");
	});

	test("a staged delete stops the path resolving straight away", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });
		store.delete("a.md");

		expect(store.get("a.md")).toBeNull();
		expect(store.has("a.md")).toBe(false);
		// ...but the peers have not been told yet.
		expect(map.has("a.md")).toBe(true);

		store.commit();
		expect(map.has("a.md")).toBe(false);
	});

	test("setting a path that is staged for deletion cancels the delete", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });
		store.delete("a.md");
		store.set("a.md", { note_id: "id-a2" });
		store.commit();

		expect(map.get("a.md")).toEqual({ note_id: "id-a2" });
	});
});

describe("the rename layer", () => {
	// The point of the layer: our folder-rename-mint-resurrection bug is a race
	// where the old path stops resolving before the rename is agreed, so anything
	// touching it mints a NEW id and resurrects the path on both devices. Here
	// there is no window to race.
	// The split contract. `get`/`has` mean "is there a note HERE" — a path the
	// user renamed away is gone, and the delete/ignore decisions built on that
	// answer depend on it. Not minting a SECOND id for the old path is a
	// different question, and lives in getOrMint.
	test("get() reports the OLD path as gone, and the new one as present", () => {
		const { store, map } = store_();
		map.set("Old/a.md", { note_id: "id-a" });

		store.rename("Old/a.md", "New/a.md");

		expect(store.get("Old/a.md")).toBeNull();
		expect(store.has("Old/a.md")).toBe(false);
		expect(store.get("New/a.md")).toBe("id-a");
	});

	test("getOrMint on the OLD path after a rename does not mint a second id", () => {
		const { store, map } = store_();
		map.set("Old/a.md", { note_id: "id-a" });
		store.rename("Old/a.md", "New/a.md");

		expect(store.getOrMint("Old/a.md")).toBe("id-a");
		expect(store.getOrMint("New/a.md")).toBe("id-a");
	});

	// The resurrection half: after commit the old key must be GONE from the
	// shared doc, or the next bind replays it and the folder reappears.
	test("commit removes the old path and lands only the new one", () => {
		const { store, map } = store_();
		map.set("Old/a.md", { note_id: "id-a" });
		store.rename("Old/a.md", "New/a.md");
		store.commit();

		expect(map.has("Old/a.md")).toBe(false);
		expect(map.get("New/a.md")).toEqual({ note_id: "id-a" });
	});

	test("a chain of renames before commit resolves to the final path", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });

		store.rename("a.md", "b.md");
		store.rename("b.md", "c.md");

		expect(store.get("a.md")).toBeNull();
		expect(store.getOrMint("a.md")).toBe("id-a");
		expect(store.get("c.md")).toBe("id-a");

		store.commit();
		expect(map.has("a.md")).toBe(false);
		expect(map.get("c.md")).toEqual({ note_id: "id-a" });
	});

	// A folder move renames a path this store has never seen (the descendant was
	// never opened). Both names must still converge on ONE id, or the move mints
	// a duplicate for the same file.
	test("renaming an UNKNOWN path still makes both names converge on one id", () => {
		const { store } = store_();

		store.rename("Old/never-seen.md", "New/never-seen.md");

		const viaNew = store.getOrMint("New/never-seen.md");
		const viaOld = store.getOrMint("Old/never-seen.md");
		expect(viaOld).toBe(viaNew);
	});

	test("renaming to the same path is a no-op", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });
		store.rename("a.md", "a.md");

		expect(store.get("a.md")).toBe("id-a");
		expect(store.dirty).toBe(false);
	});
});

describe("pendingUpload", () => {
	test("a minted id is pending until the server confirms it", () => {
		const { store } = store_();
		const id = store.getOrMint("fresh.md");

		expect(store.isPendingUpload(id)).toBe(true);

		store.confirmUpload(id);
		expect(store.isPendingUpload(id)).toBe(false);
	});

	// Publishing an id to other devices and the SERVER having stored the note
	// are different facts. Clearing on commit would report the second when only
	// the first happened.
	test("commit does not clear pendingUpload", () => {
		const { store } = store_();
		const id = store.getOrMint("fresh.md");
		store.commit();

		expect(store.isPendingUpload(id)).toBe(true);
	});

	test("an id learned from a peer is not pending", () => {
		const { store, map } = store_();
		map.set("theirs.md", { note_id: "id-theirs" });

		expect(store.isPendingUpload("id-theirs")).toBe(false);
	});
});

describe("commit atomicity", () => {
	// A folder move stages a rename per descendant. Promoting them individually
	// would reach observers as N updates — N chances to see a half-moved folder.
	test("a whole folder move arrives as ONE update", () => {
		const { store, map, doc } = store_();
		map.set("Old/a.md", { note_id: "id-a" });
		map.set("Old/b.md", { note_id: "id-b" });
		map.set("Old/c.md", { note_id: "id-c" });

		let updates = 0;
		doc.on("update", () => updates++);

		store.rename("Old/a.md", "New/a.md");
		store.rename("Old/b.md", "New/b.md");
		store.rename("Old/c.md", "New/c.md");
		store.commit();

		expect(updates).toBe(1);
		expect(map.has("Old/a.md")).toBe(false);
		expect(map.get("New/c.md")).toEqual({ note_id: "id-c" });
	});

	test("a commit with nothing staged produces no update at all", () => {
		const { store, doc } = store_();
		let updates = 0;
		doc.on("update", () => updates++);

		store.commit();

		expect(updates).toBe(0);
	});

	test("rollback discards staged state without publishing it", () => {
		const { store, map } = store_();
		store.set("a.md", { note_id: "id-a" });
		store.rollback();
		store.commit();

		expect(map.has("a.md")).toBe(false);
		expect(store.get("a.md")).toBeNull();
	});
});

describe("pathForId", () => {
	test("finds a committed path", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });

		expect(store.pathForId("id-a")).toBe("a.md");
	});

	test("finds a staged path before commit", () => {
		const { store } = store_();
		store.set("b.md", { note_id: "id-b" });

		expect(store.pathForId("id-b")).toBe("b.md");
	});

	test("follows a staged rename", () => {
		const { store, map } = store_();
		map.set("Old/a.md", { note_id: "id-a" });
		store.rename("Old/a.md", "New/a.md");

		expect(store.pathForId("id-a")).toBe("New/a.md");
	});

	test("a staged delete removes the id from the reverse view", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });
		store.delete("a.md");

		expect(store.pathForId("id-a")).toBeNull();
	});

	// The cache is invalidated by REMOTE updates too, or a path learned from
	// another device answers with a stale value (or nothing).
	test("sees an entry that arrives from a peer after the cache was built", () => {
		const { store, map } = store_();
		map.set("first.md", { note_id: "id-first" });
		expect(store.pathForId("id-first")).toBe("first.md");

		map.set("second.md", { note_id: "id-second" });
		expect(store.pathForId("id-second")).toBe("second.md");
	});

	test("returns null for an unknown id", () => {
		const { store } = store_();
		expect(store.pathForId("nope")).toBeNull();
	});
});

describe("getOrMint", () => {
	test("mints once and is stable across calls", () => {
		const { store } = store_();
		const a = store.getOrMint("a.md");

		expect(store.getOrMint("a.md")).toBe(a);
	});

	test("reuses a committed id rather than minting", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });

		expect(store.getOrMint("a.md")).toBe("id-a");
	});

	// A literal "null" key was found minted and CRDT-enrolled in a prod
	// data.json (2026-07-07). Minting for a phantom path binds a real doc to a
	// file that does not exist, so the caller's bug has to surface here.
	test.each(["", "null", "undefined"])("refuses the garbage path %p", (bad) => {
		const { store } = store_();
		expect(() => store.getOrMint(bad)).toThrow();
	});
});

// #451, observed in prod 2026-08-28: a claimed path stopped resolving
// mid-session, `getOrMint` read that as "new path" and minted a second
// UUIDv7, and every op sent under it was dropped `note_not_found` by a
// backend that never issued it. `forget()` cannot remove a COMMITTED entry
// without publishing, so it hides one — and the hide outranked a live claim.
describe("getOrMint never mints over a live committed claim", () => {
	test("a forgotten path resolves to the committed id instead of minting", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });

		store.forget("a.md");
		expect(store.get("a.md")).toBeNull(); // the hide is still doing its job

		expect(store.getOrMint("a.md")).toBe("id-a");
	});

	test("resolving it clears the local hide, so the reverse index answers again", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });
		store.forget("a.md");

		store.getOrMint("a.md");

		expect(store.pathForId("id-a")).toBe("a.md");
	});

	test("it publishes nothing — no claim, no id-keyed removal", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });
		store.forget("a.md");

		store.getOrMint("a.md");

		expect(store.dirty).toBe(false);
		store.commit();
		expect(map.get("a.md")).toEqual({ note_id: "id-a" });
	});

	// The two local states that ARE verdicts keep their mint.
	test("a DELETED path still mints — a recreate there is a new note", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });

		store.delete("a.md");

		expect(store.getOrMint("a.md")).not.toBe("id-a");
	});

	test("an EVICTED id is stale and still mints", () => {
		const { store, map } = store_();
		map.set("a.md", { note_id: "id-a" });
		// Another path claims id-a, so a.md's committed entry no longer holds it.
		store.set("b.md", { note_id: "id-a" });
		store.forget("a.md");

		expect(store.getOrMint("a.md")).not.toBe("id-a");
	});
});

// NoteIdMap-level behaviour: the coalescing that makes a folder move ONE update.
describe("NoteIdMap publication", () => {
	async function tick() {
		await new Promise<void>((r) => queueMicrotask(() => r()));
		await new Promise<void>((r) => queueMicrotask(() => r()));
	}

	test("N renames in one tick publish as ONE update", async () => {
		const doc = new Y.Doc();
		const store = new SyncStore(doc.getMap<any>("filemeta_v0"));
		const map = new NoteIdMap(store);

		map.batch(() => {
			for (let i = 0; i < 5; i++) map.set(`Old/${i}.md`, `id-${i}`);
		});

		let updates = 0;
		doc.on("update", () => updates++);

		// Exactly what Obsidian does for a folder rename: one event per descendant.
		for (let i = 0; i < 5; i++) map.rename(`Old/${i}.md`, `New/${i}.md`);
		await tick();

		expect(updates).toBe(1);
		expect(map.get("New/3.md")).toBe("id-3");
		expect(map.get("Old/3.md")).toBeNull();
	});

	test("reads do not wait for the publication tick", () => {
		const doc = new Y.Doc();
		const map = new NoteIdMap(new SyncStore(doc.getMap<any>("filemeta_v0")));

		map.set("a.md", "id-a");

		// Deferring publication must not defer visibility to THIS device.
		expect(map.get("a.md")).toBe("id-a");
	});

	test("flushNow publishes without waiting", () => {
		const doc = new Y.Doc();
		const store = new SyncStore(doc.getMap<any>("filemeta_v0"));
		const map = new NoteIdMap(store);

		map.set("a.md", "id-a");
		map.flushNow();

		expect(doc.getMap<any>("filemeta_v0").get("a.md")).toEqual({ note_id: "id-a" });
	});
});

// Adversarial-review finding. The mint guard's ONLY production trigger is
// `forget()`, and every production forget is a REMOTE delete -- which also
// calls removeDoc, tombstoning the id for the session. Handing that id back
// resurrects a destroyed doc: residentText throws inside the CM6 attach(),
// enroll no-ops, and applyLocalEdit returns null, so the note cannot sync
// until reload. The repo fixed this shape once already for LOCAL deletes.
describe("the mint guard refuses a tombstoned claim", () => {
	const storeWith = (tombstoned: Set<string>) => {
		const store = new SyncStore(new Y.Doc().getMap("filemeta"));
		store.setTombstoneCheck((id) => tombstoned.has(id));
		return store;
	};

	test("a path forgotten by a REMOTE delete mints fresh once its id is tombstoned", () => {
		const tombstoned = new Set<string>();
		const store = storeWith(tombstoned);
		const original = store.getOrMint("a.md");
		// A committed claim is an ACKED one: claims are held until the ack.
		store.confirmUpload(original);
		store.commit();

		// What sync.ts does on an inbound delete: forget the path, tear the doc down.
		store.forget("a.md");
		tombstoned.add(original);

		const recreated = store.getOrMint("a.md");
		expect(recreated).not.toBe(original);
		expect(tombstoned.has(recreated)).toBe(false);
	});

	// The #451 case the guard exists for is unchanged: a live claim is still
	// reused, so a path whose id merely went missing locally does not re-mint
	// and strand itself as note_not_found.
	test("a LIVE claim is still reused", () => {
		const store = storeWith(new Set());
		const original = store.getOrMint("b.md");
		// A committed claim is an ACKED one: claims are held until the ack.
		store.confirmUpload(original);
		store.commit();
		store.forget("b.md");

		expect(store.getOrMint("b.md")).toBe(original);
	});
});

describe("re-claiming a mapping the doc already holds is a no-op (prod 2026-10-17 index-frame storm)", () => {
	test("setting an identical committed claim stages nothing and publishes no update", () => {
		const { store, doc } = store_();
		store.set("Notes/a.md", { note_id: "id-a" });
		store.commit();
		let updates = 0;
		doc.on("update", () => updates++);

		// The pull feed echoes this device's own create back: same path, same id.
		store.set("Notes/a.md", { note_id: "id-a" });
		store.commit();

		expect(store.dirty).toBe(false);
		expect(updates).toBe(0);
	});

	test("a claim that differs (new id, or extra meta) still stages and publishes", () => {
		const { store, doc } = store_();
		store.set("Notes/a.md", { note_id: "id-a" });
		store.commit();
		let updates = 0;
		doc.on("update", () => updates++);

		store.set("Notes/a.md", { note_id: "id-a", type: "md" });
		store.commit();
		store.set("Notes/a.md", { note_id: "id-b" });
		store.commit();

		expect(updates).toBe(2);
		expect(store.get("Notes/a.md")).toBe("id-b");
	});

	test("re-claiming a FORGOTTEN path is not skipped: it must become visible again", () => {
		const { store } = store_();
		store.set("Notes/a.md", { note_id: "id-a" });
		store.commit();
		store.forget("Notes/a.md");
		expect(store.get("Notes/a.md")).toBeNull();

		store.set("Notes/a.md", { note_id: "id-a" });

		expect(store.get("Notes/a.md")).toBe("id-a");
	});

	test("a forgotten duplicate key for the same id still gets its removal published", () => {
		const { store, map } = store_();
		// Two committed keys naming one note (the duplicate first, so the reverse
		// index answers the real path), then the duplicate hidden locally.
		map.set("Notes/dup.md", { note_id: "id-x" });
		map.set("Notes/a.md", { note_id: "id-x" });
		store.forget("Notes/dup.md");

		store.set("Notes/a.md", { note_id: "id-x" });
		store.commit();

		expect(map.has("Notes/dup.md")).toBe(false);
		expect(map.get("Notes/a.md")).toEqual({ note_id: "id-x" });
	});
});

describe("a deletion whose replacement is still pending is not a vacancy (CI run 39053943843)", () => {
	// The shape: this device (B) is missing one of a peer's (A's) earlier index
	// updates. A and B both claim P concurrently; the server integrates A's claim,
	// which wins and deletes B's item, and fans out ONE update carrying A's
	// struct AND the deletion of B's. On B, Yjs applies the deletion at once but
	// parks A's struct as pending (its predecessor never arrived), so P reads as
	// unclaimed until the gap fills. getOrMint then minted a second id for a note
	// the server already knows, and pathForId lost the real one.
	function lostClaim() {
		const P = "E2E/x.md";
		const X = "server-id";
		const S = new Y.Doc();
		const A = new Y.Doc();
		const B = new Y.Doc();
		// Yjs breaks a concurrent same-key tie by clientID: A must outrank B for
		// A's claim to be the one that deletes B's.
		S.clientID = 1;
		A.clientID = 3;
		B.clientID = 2;
		const store = new SyncStore(B.getMap("filemeta_v0"));
		A.getMap("filemeta_v0").set("other.md", { note_id: "o" });
		Y.applyUpdate(S, Y.encodeStateAsUpdate(A)); // B never receives this one
		store.set(P, { note_id: X });
		store.commit();
		Y.applyUpdate(S, Y.encodeStateAsUpdate(B));
		let fanout: Uint8Array | null = null;
		S.on("update", (u: Uint8Array) => {
			fanout = u;
		});
		const sv = Y.encodeStateVector(A);
		A.getMap("filemeta_v0").set(P, { note_id: X });
		Y.applyUpdate(S, Y.encodeStateAsUpdate(A, sv));
		if (!fanout) throw new Error("server emitted no update");
		Y.applyUpdate(B, fanout);
		return { store, S, B, P, X };
	}

	test("getOrMint returns the live claim instead of minting", () => {
		const { store, B, P, X } = lostClaim();
		expect(B.store.pendingStructs).not.toBeNull(); // precondition: the gap is real
		expect(store.getOrMint(P)).toBe(X);
		expect(store.pathForId(X)).toBe(P);
	});

	test("the bridge comes down once the gap fills", () => {
		const { store, S, B, P, X } = lostClaim();
		Y.applyUpdate(B, Y.encodeStateAsUpdate(S));
		expect(B.store.pendingStructs).toBeNull();
		expect(store.get(P)).toBe(X);
		// A real delete after the gap filled is a vacancy again.
		S.getMap("filemeta_v0").delete(P);
		Y.applyUpdate(B, Y.encodeStateAsUpdate(S));
		expect(store.get(P)).toBeNull();
		expect(store.pathForId(X)).toBeNull();
	});

	test("a real delete that landed during the gap is honoured once it fills", () => {
		const { store, S, B, P, X } = lostClaim();
		// While B is still pending, the server genuinely releases a claim B holds.
		B.getMap("filemeta_v0").set("q.md", { note_id: "id-q" });
		Y.applyUpdate(S, Y.encodeStateAsUpdate(B));
		const sv = Y.encodeStateVector(S);
		S.getMap("filemeta_v0").delete("q.md");
		Y.applyUpdate(B, Y.encodeStateAsUpdate(S, sv));
		expect(B.store.pendingStructs).not.toBeNull();
		expect(store.get("q.md")).toBe("id-q"); // bridged: cannot yet tell it from the tie case
		Y.applyUpdate(B, Y.encodeStateAsUpdate(S));
		expect(store.get("q.md")).toBeNull();
		expect(store.get(P)).toBe(X);
	});
});

// e2e test_108 (backend run 44533055015): a REST folder move re-keys the
// server's index (Identity.claim, folder-op condition C5), so the moved note's
// id reaches this device as a REMOTE add at the new path plus a delete at the
// old one. Only a local `set` reported the move, so the map moved and the file
// stayed behind for good on a plugin that gets no moved-folder feed.
describe("a remote re-key of an id reports the move", () => {
	function pair() {
		const { store, doc, map } = store_();
		const server = new Y.Doc();
		const sm = server.getMap<any>("filemeta_v0");
		const pull = () =>
			Y.applyUpdate(doc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(doc)), "remote");
		const moves: [string, string, string, boolean | undefined][] = [];
		store.onRelocate = (from, to, id, remote) => moves.push([from, to, id, remote]);
		return { store, doc, map, sm, pull, moves };
	}

	test("one remote transaction moving the claim", () => {
		const { sm, pull, moves } = pair();
		sm.set("src/n.md", { note_id: "n1" });
		pull();
		sm.doc!.transact(() => {
			sm.delete("src/n.md");
			sm.set("dst/n.md", { note_id: "n1" });
		});
		pull();
		expect(moves).toEqual([["src/n.md", "dst/n.md", "n1", true]]);
	});

	test("the add and the delete arriving as separate updates, add first", () => {
		const { store, sm, pull, moves } = pair();
		sm.set("src/n.md", { note_id: "n1" });
		pull();
		sm.set("dst/n.md", { note_id: "n1" });
		pull();
		sm.delete("src/n.md");
		pull();
		expect(moves).toEqual([["src/n.md", "dst/n.md", "n1", true]]);
		expect(store.pathForId("n1")).toBe("dst/n.md");
	});

	test("an id known here only from the data.json cache is not moved", () => {
		const { store, sm, pull, moves } = pair();
		store.seed("src/n.md", { note_id: "n1" });
		sm.set("dst/n.md", { note_id: "n1" });
		pull();
		expect(moves).toEqual([]);
	});

	test("a new remote claim and our own commit report nothing", () => {
		const { store, sm, pull, moves } = pair();
		sm.set("a.md", { note_id: "n1" });
		pull();
		store.set("b.md", { note_id: "n2" });
		store.commit();
		expect(moves).toEqual([]);
	});

	test("a staged local claim outranks the remote one", () => {
		const { store, sm, pull, moves } = pair();
		sm.set("src/n.md", { note_id: "n1" });
		pull();
		store.set("mine/n.md", { note_id: "n1" });
		moves.length = 0;
		sm.doc!.transact(() => {
			sm.delete("src/n.md");
			sm.set("dst/n.md", { note_id: "n1" });
		});
		pull();
		expect(moves).toEqual([]);
	});
});

// Engram#3216: after folder moves the shared index held two paths for one note,
// and the server's projection then skipped that note on every pass.
describe("a note never ends up claimed at two paths (Engram#3216)", () => {
	/** A session started from data.json, with the room's state landed. */
	const reloaded = (cache: Record<string, string>, claims: Record<string, string>) => {
		const { store, map } = store_();
		for (const [path, id] of Object.entries(claims)) map.set(path, { note_id: id });
		const ids = new NoteIdMap(store);
		ids.seed(cache);
		return { ids, map };
	};
	/** Any later create ack for the note publishes what was held for it. */
	const ack = (ids: NoteIdMap, id: string) => {
		ids.confirmUpload(id);
		ids.flushNow();
	};

	test("renaming a stale cached path moves the claim, never copies it", () => {
		const { ids, map } = reloaded({ "P/n.md": "n" }, { "Q/n.md": "n" });
		ids.batch(() => ids.rename("P/n.md", "R/n.md"));
		ack(ids, "n");
		expect(map.toJSON()).toEqual({ "R/n.md": { note_id: "n" } });
	});

	test("a rename made before the room's state lands still removes the old path", () => {
		const { ids, map } = reloaded({ "A/n.md": "n" }, {});
		ids.batch(() => ids.rename("A/n.md", "B/n.md"));
		map.set("A/n.md", { note_id: "n" }); // the room's state lands
		ack(ids, "n");
		expect(map.toJSON()).toEqual({ "B/n.md": { note_id: "n" } });
	});

	test("that late removal spares another note now at the old path", () => {
		const { ids, map } = reloaded({ "A/n.md": "n" }, {});
		ids.batch(() => ids.rename("A/n.md", "B/n.md"));
		map.set("A/n.md", { note_id: "other" });
		ack(ids, "n");
		expect(map.toJSON()).toEqual({
			"A/n.md": { note_id: "other" },
			"B/n.md": { note_id: "n" },
		});
	});

	test("the live claim stays until the claim replacing it is published", () => {
		const { ids, map } = reloaded({ "P/n.md": "n" }, { "Q/n.md": "n" });
		ids.batch(() => ids.rename("P/n.md", "R/n.md"));
		// No ack yet: with neither path claimed, peers lose the note's id.
		expect(map.toJSON()).toEqual({ "Q/n.md": { note_id: "n" } });
		ack(ids, "n");
		expect(map.toJSON()).toEqual({ "R/n.md": { note_id: "n" } });
	});

	test("the same while a pending folder op holds the new claim", () => {
		const { ids, map } = reloaded({ "P/n.md": "n" }, { "Q/n.md": "n" });
		let held = true;
		ids.setCommitHold((p) => held && /^[PR]\//.test(p));
		ids.batch(() => ids.rename("P/n.md", "R/n.md"));
		ack(ids, "n");
		expect(map.toJSON()).toEqual({ "Q/n.md": { note_id: "n" } });
		held = false;
		ids.flushNow();
		expect(map.toJSON()).toEqual({ "R/n.md": { note_id: "n" } });
	});

	test("renaming a note already claimed twice clears the duplicate, whichever path moved", () => {
		for (const moved of ["A/n.md", "Q/n.md"]) {
			const { ids, map } = reloaded({}, { "A/n.md": "n", "Q/n.md": "n" });
			ids.batch(() => ids.rename(moved, "B/n.md"));
			expect(map.toJSON()).toEqual({ "B/n.md": { note_id: "n" } });
		}
	});

	test("a folder move scans the index a fixed number of times, not once per note", () => {
		const scans = (notes: number) => {
			const claims: Record<string, string> = {};
			for (let i = 0; i < notes; i++) claims[`P/${i}.md`] = `id${i}`;
			const { ids, map } = reloaded({}, claims);
			const scan = spyOn(map, "forEach");
			ids.batch(() => {
				for (let i = 0; i < notes; i++) ids.rename(`P/${i}.md`, `R/${i}.md`);
			});
			return scan.mock.calls.length;
		};
		expect(scans(100)).toBe(scans(2));
	});

	test("deleting a note whose new claim is held also releases its published one", () => {
		const { ids, map } = reloaded({}, { "X/n.md": "n" });
		let held = true;
		ids.setCommitHold((p) => held && /^[PR]\//.test(p));
		ids.batch(() => ids.rename("X/n.md", "R/n.md"));
		ids.release("R/n.md");
		held = false;
		ids.flushNow();
		expect(map.toJSON()).toEqual({});
		expect(ids.getOrMint("X/n.md")).not.toBe("n");
	});

	test("that release spares another note staged at the old path", () => {
		const { ids, map } = reloaded({}, { "X/n.md": "n", "Y/m.md": "m" });
		let held = true;
		ids.setCommitHold((p) => held && /^[PR]\//.test(p));
		ids.batch(() => ids.rename("X/n.md", "R/n.md"));
		ids.batch(() => {
			ids.rename("Y/m.md", "X/n.md");
			ids.release("R/n.md");
		});
		held = false;
		ids.flushNow();
		expect(map.toJSON()).toEqual({ "X/n.md": { note_id: "m" } });
	});
});
