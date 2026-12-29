import type * as Y from "yjs";
import { isNoteKey } from "../vault-path";
import { uuid7 } from "./uuid7";

/** One entry in `filemeta_v0`: what the vault knows about a path.
 *
 * Matches the server's shape (`Engram.Notes.CrdtIndexDoc`) on purpose — the map
 * is the wire format, so a mismatch here is a mismatch with every other
 * client. */
export interface FileMeta {
	note_id: string;
	type?: string;
	hash?: string;
}

/** The newest of `paths` that passes (`findLast`, which ES2021 lacks). */
function lastWhere(paths: readonly string[], ok: (path: string) => boolean): string | undefined {
	for (let i = paths.length - 1; i >= 0; i--) if (ok(paths[i]!)) return paths[i];
	return undefined;
}

/** note_id -> the paths naming it. */
class PathsById {
	private readonly byId = new Map<string, string[]>();

	get(id: string): readonly string[] {
		return this.byId.get(id) ?? [];
	}

	add(id: string, path: string): void {
		const at = this.byId.get(id);
		if (!at) this.byId.set(id, [path]);
		else if (!at.includes(path)) at.push(path);
	}

	remove(id: string, path: string): void {
		const left = this.get(id).filter((p) => p !== path);
		if (left.length > 0) this.byId.set(id, left);
		else this.byId.delete(id);
	}

	clear(): void {
		this.byId.clear();
	}
}

/** Claims by path, also indexed by id, so asking where a note is does not scan
 *  them (a folder move stages one per descendant, a seed one per note). */
class ClaimsByPath extends Map<string, FileMeta> {
	readonly byId = new PathsById();

	override set(path: string, meta: FileMeta): this {
		this.delete(path);
		this.byId.add(meta.note_id, path);
		return super.set(path, meta);
	}

	override delete(path: string): boolean {
		const held = this.get(path);
		if (held) this.byId.remove(held.note_id, path);
		return super.delete(path);
	}

	override clear(): void {
		this.byId.clear();
		super.clear();
	}
}

/** Layered view over the shared `filemeta_v0` map.
 *
 * `NoteIdMap` is a plain `Map<path, id>` plus a reverse index. That cannot
 * express the thing this replaces it for: **local state that is true now but
 * not yet agreed**. Writing it straight into the shared doc publishes a guess
 * to every device; keeping it outside means reads do not see it. The fix is to
 * layer:
 *
 * * `committed` — the Y.Map itself, the only layer other devices can see
 * * `overlay` — locally known meta not yet promoted
 * * `deleteSet` — paths deleted locally, not yet promoted
 * * `renames` — old path -> new path, so the OLD path keeps resolving to the
 *   same id until Obsidian's vault rename event lands
 * * `pendingUpload` — ids minted here that the server has not confirmed
 *
 * Reads (`get` / `getMeta` / `has`) consult every layer, so optimistic local
 * state is visible immediately without polluting the shared doc. `commit()`
 * promotes the lot in ONE Yjs transaction, which is what makes a folder move —
 * N renames — arrive at observers as a single update instead of N.
 *
 * ## Why the rename layer is not a convenience
 *
 * `folder-rename-mint-resurrection` is a documented bug of ours: a folder
 * rename lands as delete+add per descendant, and anything resolving the old
 * path in that window mints a NEW id, resurrecting the old path on both
 * devices. A guard against it is a race with a smaller window. The rename
 * layer removes the window: the old path still resolves, to the same id, until
 * the rename is promoted. There is nothing to re-mint.
 */
export class SyncStore {
	private readonly overlay = new ClaimsByPath();
	private readonly deleteSet = new Set<string>();
	/** old path -> where it went, and WHICH entry moved.
	 *
	 *  Keyed by the moving entry's id, not by path alone. A path-keyed chain
	 *  crosses lineages whenever one rename's new path is another's old path —
	 *  a same-tick rotation (`b->c` then `a->b`) walked a->b->c and resolved
	 *  `a` onto c's id. `id` is null for a redirect recorded on a path this
	 *  store has never seen: that exists only so a folder cascade converges on
	 *  one id, and a chain must stop there rather than guess. */
	private readonly renames = new Map<string, { to: string; id: string | null }>();
	/** note_ids minted locally whose note the server has not acknowledged. */
	private readonly pendingUpload = new Set<string>();
	/** The ids in `pendingUpload` that were not minted here: a known note whose
	 *  rename is held until the server confirms it. The held path is the note's
	 *  only one meanwhile (see `leftBehind`). Cleared by `confirmUpload`. */
	private readonly heldMoves = new Set<string>();

	/** Locally-cached identity from `data.json`. Read-only fallback: consulted
	 *  LAST, never staged, never published.
	 *
	 *  Seeding the cache through `set()` was a data-loss bug. A Y.Map is
	 *  last-write-wins by causality with no notion of "cache" versus "claim", so
	 *  republishing a stale cache on every launch either overwrote a fresher
	 *  claim from another device or — via id-keyed removal — published a DELETE
	 *  of the path that claim lived at. The cache is evidence about the past; it
	 *  is not a claim, and it must not be able to make one. */
	private readonly cache = new ClaimsByPath();

	/** note_ids that have been displaced from their path by a later claim. They
	 *  must stop answering `pathForId`, or a late frame for a dead lineage
	 *  resolves to a live file. Cleared when the id is claimed again. */
	private readonly evicted = new Set<string>();

	/** Paths forgotten LOCALLY. Hidden from reads here, never published, and
	 *  cleared the moment the path is learned again — which is what makes the
	 *  drift self-heal work: the mapping goes away on this device only, and the
	 *  next inbound edit re-learns it. */
	private readonly forgotten = new Set<string>();

	/** Rename sources this store actually held an entry for — the only keys
	 *  `commit()` may delete. A redirect recorded for an unknown path is for
	 *  resolution only and must never publish a deletion. */
	private readonly renamedAway = new Set<string>();

	/** note_id -> every COMMITTED path naming it. Built on first use, then kept
	 *  current from the map's own events, so publishing a claim can drop the
	 *  note's other entries without scanning the vault. */
	private committed: PathsById | null = null;

	/** When each path first entered the shared doc (deleted ones too), built with
	 *  `committed`. Two published claims can name one note for a while; the path
	 *  that is newer to the doc wins, so a stale frame re-asserting a folder
	 *  move's old path does not move the note back. */
	private readonly firstSeen = new Map<string, number>();

	private noteSeen(paths: Iterable<string>): void {
		for (const path of paths) {
			if (!this.firstSeen.has(path)) this.firstSeen.set(path, this.firstSeen.size);
		}
	}

	private committedPaths(id: string): readonly string[] {
		if (!this.committed) {
			const index = new PathsById();
			this.map.forEach((meta, path) => {
				index.add(meta.note_id, path);
			});
			this.committed = index;
			this.noteSeen(this.map._map.keys());
		}
		return this.committed.get(id);
	}

	/** `committedPaths`, the path newest to the doc last. */
	private publishedPaths(id: string): readonly string[] {
		const paths = this.committedPaths(id);
		if (paths.length < 2) return paths;
		const seen = (path: string) => this.firstSeen.get(path) ?? 0;
		return [...paths].sort((a, b) => seen(a) - seen(b));
	}

	/** Claims the shared doc deleted while it still had PENDING structs: the
	 *  opposite of a hiding layer, it keeps a claim visible.
	 *
	 *  A peer's claim that wins a concurrent tie deletes ours, and both travel in
	 *  one update. If that peer's struct cannot integrate yet (this device missed
	 *  an earlier update of theirs), Yjs applies the deletion now and parks the
	 *  replacement, so the path reads as unclaimed and `getOrMint` minted a second
	 *  id for a note the server already knows (CI run 39053943843). Cleared when
	 *  the key is rewritten, and wholesale once no structs are pending. If the gap
	 *  never fills, a real remote delete in that window stays visible here until
	 *  it does; `IndexRoom` re-requests the gap so that window is one round trip. */
	private readonly parked = new ClaimsByPath();

	/** Whether some staged entry already claims `id` at a path.
	 *
	 *  Guards the eviction below. A cross-wire repair (`A→Y, B→X` corrected to
	 *  `A→X, B→Y`) sets both paths in turn, and the second `set` sees B's
	 *  COMMITTED id — `X` — as displaced, even though the first `set` just
	 *  re-claimed `X` at `A.md`. Evicting on that reading dropped `X` entirely,
	 *  so `reconcileNoteIdMapFromManifest`, whose whole purpose is repairing a
	 *  cross-wire, unclaimed one of the two notes it was fixing. */
	private stagedHolds(id: string): boolean {
		return this.overlay.byId.get(id).length > 0;
	}

	/** Notified when a claim MOVES a note: `(from, to, note_id)`. The store owns
	 *  identity, not the filesystem, so it reports the move and lets the engine
	 *  decide what to do about the bytes on disk. Optional so the store stays
	 *  usable headless (tests, the index room before the engine exists). */
	onRelocate?: (from: string, to: string, note_id: string, remote?: boolean) => void;

	/** Notified when a claim takes `path` from another note, before it does. That
	 *  note has no path until its own claim comes, so `onRelocate` cannot tell
	 *  where its file is. */
	onReplace?: (path: string, holder: string) => void;

	/** Paths whose staged state `commit()` must keep LOCAL for now: the paths a
	 *  still-pending folder op touches. This doc is authoritative for paths
	 *  (the server derives note rows from it, peers read their id maps from
	 *  it), so publishing an unacked folder move here moved the server's rows
	 *  one note at a time behind the op and moved peers' maps ahead of their
	 *  files (e2e run 44000240952). Held entries stay readable here and are
	 *  published by the first commit after the predicate stops matching (the
	 *  op left the queue). Optional so the store stays usable headless. */
	holdsCommit?: (path: string) => boolean;

	/** What speaks for a note being at this path: 0 no file, 1 a file, 2 a file
	 *  with a sync record. The engine owns both, so it answers. Asked per note
	 *  and per read: it must be a lookup, never a disk call. */
	fileAt?: (path: string) => 0 | 1 | 2;

	/** Has this note_id been permanently tombstoned by the CRDT manager?
	 *  Injected because the store must not depend on the registry; see the
	 *  aliveness check in `getOrMint`. Absent in tests that do not model it. */
	private isTombstoned: (noteId: string) => boolean = () => false;

	/** Wire the tombstone oracle. Called once, at stack construction. */
	setTombstoneCheck(fn: (noteId: string) => boolean): void {
		this.isTombstoned = fn;
	}

	/** The index doc this store's map lives in (`filemeta_v1` shares it). */
	get doc(): Y.Doc | null {
		return this.map.doc;
	}

	constructor(private readonly map: Y.Map<FileMeta>) {
		// Remote updates keep the id index current just as local ones do. Without
		// this a path learned from another device answers `pathForId` with a stale
		// answer, or none.
		this.map.observe((event) => {
			// A forget is a bridge, not a verdict: every caller forgets a path
			// because some OTHER device has removed or moved it, and is covering
			// the window until that device's frame arrives. When the frame lands
			// and rewrites the key, the bridge has served its purpose — holding
			// it past that point is the permanent-blindness bug `evicted` had, one
			// indirection over: a peer re-claiming the path would never be visible
			// to `getMeta` or `pathForId` again, so `getOrMint` would mint a SECOND
			// id for a note that already has one and publish it over the live claim.
			//
			// `parked` follows the same rule: a rewrite of the key replaces the
			// bridge, and the bridge as a whole comes down once the doc has no
			// pending structs left (the gap filled, so the map is the truth again).
			const pending = this.map.doc?.store.pendingStructs != null;
			if (this.committed) this.noteSeen(event.keysChanged as Set<string>);
			for (const [key, change] of event.changes.keys) {
				this.forgotten.delete(key);
				this.parked.delete(key);
				const was = (change.oldValue as FileMeta | undefined)?.note_id;
				if (was) this.committed?.remove(was, key);
				const now = this.map.get(key)?.note_id;
				if (now) this.committed?.add(now, key);
				if (pending && change.action === "delete" && change.oldValue) {
					this.parked.set(key, change.oldValue as FileMeta);
				}
			}
			if (!pending) this.parked.clear();
			if (!event.transaction.local) this.reportRemoteMoves(event);
		});
	}

	/** Report through `onRelocate` every id a REMOTE update moved off a path.
	 *  A remote claim moves an id as surely as a local `set` does (the server
	 *  re-keys every note of a moved folder: Identity.claim, folder-op C5), and
	 *  only `set` used to report it, so nothing recorded where the note's file
	 *  still is. Reported with `remote` set: the engine records the move but
	 *  does not move the file itself (a folder move follows as ONE rename).
	 *
	 *  Keyed on the DELETE of the old key, the one moment both paths are known
	 *  without a scan: the old path from the event, the new one from the map.
	 *  Same transaction as the add, or a later one (the server's own order),
	 *  both land here (a delete BEFORE the add, or an add still pending behind a
	 *  gap, is not paired: ponytail, keep `id -> from` until the add if the
	 *  server ever orders it that way; the resolver's disk fallback covers
	 *  the folder case). The new path must be a committed claim: a staged
	 *  local claim outranks it and `set` already reported that move. Local
	 *  transactions publish what `set` already reported, so they are skipped.
	 *  O(keys in the update). */
	private reportRemoteMoves(event: Y.YMapEvent<FileMeta>): void {
		if (!this.onRelocate) return;
		for (const [from, change] of event.changes.keys) {
			if (change.action !== "delete") continue;
			const id = (change.oldValue as FileMeta | undefined)?.note_id;
			if (!id) continue;
			const to = this.pathForId(id);
			if (to && to !== from && this.map.get(to)?.note_id === id) {
				this.onRelocate(from, to, id, true);
			}
		}
	}

	/** Follow the rename chain to the path an entry lives at NOW.
	 *
	 *  Chained because two renames can land before either is promoted (a folder
	 *  move followed by a second move of the same subtree). Bounded by the number
	 *  of pending renames, and self-referential input cannot loop it. */
	private resolvePath(path: string): string {
		const first = this.renames.get(path);
		if (!first) return path;

		// The first hop is id-guarded like the rest. A rotation leaves a redirect
		// on a path that a DIFFERENT note has since moved into, and following it
		// resolved the new occupant onto the previous one's id — two paths for one
		// id, the other note unclaimed, and an editor binding opening the wrong
		// doc.
		const occupant = this.overlay.get(path)?.note_id;
		if (occupant && first.id && occupant !== first.id) return path;

		let current = first.to;
		const seen = new Set<string>([path, current]);

		// Follow only while the SAME entry keeps moving. A hop belonging to a
		// different note is someone else's rename that happens to share this key.
		while (true) {
			const next = this.renames.get(current);
			// Stop only when crossing into a DIFFERENT known entry. An unknown
			// hop (id: null) is the folder-cascade case the chain exists for —
			// refusing to follow it minted a fresh id per hop, duplicating every
			// descendant of a twice-moved folder.
			if (!next || (next.id && first.id && next.id !== first.id)) break;
			// The chain closed back on where it started: the entry was moved away
			// and moved back in the same tick, so it is home. Stopping one hop
			// short here reported it at an intermediate path that nothing holds,
			// and the caller minted a second id for a note that already had one.
			if (next.to === path) return path;
			if (seen.has(next.to)) break;
			current = next.to;
			seen.add(current);
		}

		return current;
	}

	/** Meta for `path`, consulting every layer, or null if this store has no
	 *  entry for it (or it is pending deletion). */
	getMeta(path: string): FileMeta | null {
		// A path that has been renamed AWAY is gone, and `get`/`has` must say so.
		// Callers ask this to mean "is there a note here?", and answering yes for
		// a path the user just moved off breaks the delete/ignore decisions built
		// on it.
		//
		// The rename layer is NOT about keeping the old path alive to readers —
		// it is about not MINTING a second id for it. That distinction lives in
		// `getOrMint`, which resolves through the redirect on purpose.
		// Renamed away means gone — UNLESS something has since been staged here.
		// A rotation (`b -> c`, then `a -> b`) makes `b` both a rename source and
		// a rename target in the same tick, and reporting it empty made the
		// second move re-mint for a note that already had an id.
		if (this.renames.has(path) && !this.overlay.has(path)) return null;
		if (this.deleteSet.has(path)) return null;
		if (this.forgotten.has(path) && !this.overlay.has(path)) return null;
		// Cache LAST: anything the shared doc knows outranks a local memory of it.
		const meta = this.overlay.get(path) ?? this.map.get(path) ?? this.parked.get(path);
		if (meta && !this.leftBehind(path, meta.note_id)) return meta;
		// None, or the note left. The cache may know the one made here since.
		return this.cachedAt(path);
	}

	/** What the data.json cache still says of `path`. A claim elsewhere does not
	 *  erase a cached entry: until the file has followed, this is the only record
	 *  of whose file is here. Once it has, the entry named the note a second time,
	 *  so a new note made here passed for it and never reached the server (#686). */
	private cachedAt(path: string): FileMeta | null {
		const cached = this.cache.get(path);
		if (!cached || this.leftBehind(path, cached.note_id)) return null;
		return this.hasArrived(cached.note_id, path) ? null : cached;
	}

	/** Does note `id`, cached at `from`, have its file at its current path? The
	 *  file there can be that of a note which has yet to leave it (`a -> b` while
	 *  `b -> c`), so the notes cached there are followed. Not settled within a few
	 *  steps, or in a circle: no, and `from` keeps its entry. */
	private hasArrived(id: string, from: string): boolean {
		for (let step = 0; step < 8; step++) {
			const at = this.pathForId(id);
			if (at === null || at === from || !this.fileAt?.(at)) return false;
			// The file at the old path still has the note's sync record: it has not
			// followed, whatever file is at the new one.
			if (step === 0 && this.fileAt(from) === 2) return false;
			const before = this.cache.get(at)?.note_id;
			if (!before || before === id) return true;
			id = before;
			from = at;
		}
		return false;
	}

	/** Is `path` one a note with a held rename has left? The shared index still
	 *  names it there until the server confirms the rename. Answering that id
	 *  gave a new note made at the old name the renamed note's identity. */
	private leftBehind(path: string, note_id: string): boolean {
		return (
			this.heldMoves.has(note_id) && this.overlay.byId.get(note_id).some((at) => at !== path)
		);
	}

	/** Claim `to` for a note renamed here before a restart, as `rename` did then.
	 *  The shared index is loaded afresh on every start and names the old path
	 *  until the server confirms, so without this the note went back there.
	 *  Held like a mint: published by the create's ack, never before. */
	restoreMove(note_id: string, to: string): void {
		this.forgotten.delete(to);
		this.pendingUpload.add(note_id);
		this.heldMoves.add(note_id);
		this.overlay.set(to, { note_id });
	}

	/** Warm the local cache from `data.json`. Never staged and never published —
	 *  it lets ids resolve offline, before the room has synced, without asserting
	 *  anything to other devices. */
	seed(path: string, meta: FileMeta): void {
		if (!isNoteKey(path) || !meta?.note_id) return;
		this.cache.set(path, meta);
	}

	/** Every path this store has ever associated with `note_id`, newest source
	 *  first, EXCLUDING the one it resolves to now.
	 *
	 *  `pathForId` answers where a note is; this answers where it was. A claim is
	 *  a move, so `set` erases the old key the moment the new one is claimed --
	 *  after which nothing can say a rename happened rather than a note appearing
	 *  from nowhere. The seeded cache (data.json) is not erased by `set`, so it
	 *  outlives the move and can still be asked.
	 *
	 *  Callers must treat the answer as a HINT and verify it against the disk:
	 *  the cache is a snapshot from load time and may name a path that has since
	 *  been deleted, or reused by a different note. */
	priorPathsForId(note_id: string): string[] {
		// Indexed, not scanned: this is asked once per materialized note, on every
		// create of a first sync.
		const now = this.pathForId(note_id);
		const out: string[] = [];
		for (const path of this.cache.byId.get(note_id)) {
			const resolved = this.resolvePath(path);
			if (resolved === now) continue;
			out.push(resolved);
		}
		return out;
	}

	/** The note_id for `path`, or null. The `NoteIdMap.get` replacement. */
	get(path: string): string | null {
		return this.getMeta(path)?.note_id ?? null;
	}

	has(path: string): boolean {
		return this.getMeta(path) !== null;
	}

	/** Resolve `path`'s id, minting one into the OVERLAY if this is the first
	 *  time it has been seen.
	 *
	 *  A minted id is also `pendingUpload`: it exists on this device and nowhere
	 *  else until the server confirms the note. That distinction is what stops a
	 *  second device treating an unacknowledged local id as authoritative.
	 *
	 *  Throws on a garbage path for the same reason `NoteIdMap.getOrMint` does —
	 *  a literal "null" key was found minted and CRDT-enrolled in a prod
	 *  data.json (2026-07-07). Minting for a phantom path binds a real doc to a
	 *  file that does not exist, so the caller's null-path bug must surface here
	 *  rather than downstream. */
	getOrMint(path: string): string {
		if (!isNoteKey(path)) {
			throw new Error(`SyncStore.getOrMint: invalid path ${JSON.stringify(path)}`);
		}

		// Resolve through the rename redirect FIRST. This is the anti-resurrection
		// half: a folder rename fires one event per descendant, and anything that
		// touches an old path mid-cascade must find the SAME id rather than mint a
		// new one and resurrect the old path on every device.
		const resolved = this.resolvePath(path);
		const existing = this.getMeta(resolved)?.note_id ?? null;
		// Deliberately does NOT stage a claim for an id known only from the cache.
		// That was tried and reverted: `set` runs id-keyed removal, so if another
		// device had already moved the note, `pathForId` answered with the LIVE
		// path and that path got staged for deletion — the cache publishing a
		// delete of the claim it was supposed to defer to. `main.ts`'s cold-start
		// loop calls this for EVERY markdown file before the room has synced, so
		// the blast radius was the whole vault on an offline start.
		//
		// The gap it tried to close is real but belongs elsewhere: an id known
		// only locally should be asserted once the room is SYNCED, where the
		// current claim is knowable, not guessed at from a stale cache.
		if (existing) return existing;

		// NEVER MINT OVER A CLAIM THE SHARED DOC STILL HOLDS (#451).
		//
		// `getMeta` returning null means "no local layer answers", which is not
		// the same fact as "this path is unclaimed". `forget()` cannot remove a
		// COMMITTED entry without publishing, so it hides one instead — and that
		// hide used to outrank a live claim here. Minting then puts a SECOND id
		// on a path the shared doc already names: every op goes out under an id
		// the backend never issued, is dropped `note_not_found`, and the note
		// forks. Observed in prod 2026-08-28, twice on one note ten minutes
		// apart; the second mint left a row whose CRDT doc was empty over a
		// non-empty facade and the note vanished from the web app.
		//
		// The class comment above `forgotten` already predicted this ("`getOrMint`
		// would mint a SECOND id for a note that already has one and publish it
		// over the live claim") and relied on `map.observe` clearing the hide when
		// a remote frame rewrites the key. That clearing event does not fire when
		// no frame arrives — offline, room not synced, or a note only this device
		// has touched since. Reaching the same self-heal from a local read closes
		// the window instead of narrowing it.
		//
		// NOT the reverted cache-claim fix: nothing is staged and nothing is
		// published. No `set`, so no id-keyed removal, so no path can be staged
		// for deletion — that revert's whole failure mode is unreachable from
		// here. Clearing `forgotten` is local-only by construction.
		//
		// Two local states ARE verdicts and keep their mint:
		//   * `deleteSet` — the user deleted the note, so a file reappearing at
		//     that path is a NEW note and must get a fresh id.
		//   * `evicted` — a later claim moved the id elsewhere, so the committed
		//     entry naming it here is stale.
		// A staged rename of `resolved` itself is excluded for the same reason:
		// the chain stopped there, so the entry is mid-move and not ours to read.
		if (!this.deleteSet.has(resolved) && !this.renames.has(resolved)) {
			const live = this.map.get(resolved)?.note_id;
			const claimed = live && !this.leftBehind(resolved, live) ? live : null;
			// A TOMBSTONED id is not a live claim, it is a headstone. `forgotten`
			// is this guard's only production trigger, and every production
			// `forget()` is a REMOTE delete — which also calls `removeDoc`, so the
			// id's Y.Doc is destroyed for the rest of the session. Handing it back
			// resurrects it: `residentText` throws NoteDestroyedError inside the
			// CM6 `attach()` (which has no catch, so the binding dies), `enroll`
			// silently no-ops, and every applyLocalEdit returns null. The note is
			// unsyncable until reload, with no invariant watching for it.
			//
			// The repo already fixed this exact shape once, for the LOCAL delete
			// path (index-crdt-regressions "a file recreated at a deleted note's
			// path must mint a FRESH id"), by routing it to `release()`. The remote
			// path still forgets, so the guard has to ask.
			if (claimed && !this.evicted.has(claimed) && !this.isTombstoned(claimed)) {
				this.forgotten.delete(resolved);
				return claimed;
			}
		}

		return this.mint(path);
	}

	/** Stage a fresh UUIDv7 for `path`, PENDING until `confirmUpload`. The
	 *  claim stays local until then: see `commit()`.
	 *
	 *  TWO DEVICES, ONE NEW PATH. With claims held until ack, a staggered first
	 *  sync of the same vault on two devices has each device mint its OWN id
	 *  for a path neither has published yet: neither can see the other's
	 *  claim, because there is none until a create is acked. That is expected,
	 *  and it is not a fork. The server's create decides: the first create
	 *  creates the row; the second device's create for the same path is
	 *  ADOPTED, and its ack carries the first device's id, which
	 *  `adoptCreateAck` sets (published as the only claim) while the losing
	 *  mint is never published. Before claim-after-ack the race was the same,
	 *  only both mints were published to the index first. */
	mint(path: string): string {
		if (!isNoteKey(path)) {
			throw new Error(`SyncStore.mint: invalid path ${JSON.stringify(path)}`);
		}
		const note_id = uuid7();
		this.set(path, { note_id });
		this.pendingUpload.add(note_id);
		return note_id;
	}

	/** Stage `meta` for `path`. Visible to reads immediately, invisible to other
	 *  devices until `commit()`. */
	set(path: string, meta: FileMeta): void {
		const resolved = this.resolvePath(path);
		if (this.alreadyCommitted(resolved, meta)) return;

		// ID-KEYED REMOVAL. An entry naming this note at some OTHER path is stale
		// the moment we claim it here — a claim is a MOVE, not a copy. This is the
		// same rule the server applies in `Identity.mutate`, and it has to hold on
		// both sides or the two disagree about what a claim means.
		//
		// Without it, two paths resolve to one id and `pathForId` answers with
		// whichever was written last, which is how inbound CRDT content for a note
		// gets flushed onto the wrong file.
		const holder = this.get(resolved);
		if (holder && holder !== meta.note_id) this.onReplace?.(resolved, holder);
		const prior = this.pathForId(meta.note_id);
		if (prior && prior !== resolved) {
			this.overlay.delete(prior);
			this.deleteSet.add(prior);
			// THE RENAME, observed at the one moment both halves are known.
			//
			// A claim is a move, and this is where the store learns it: the note
			// was at `prior`, it is at `resolved` now. Nothing downstream can
			// reconstruct that pair -- once this returns, the map answers only
			// `resolved`, so every later consumer sees a note that has "always"
			// been there and a file that was never moved to match.
			//
			// That gap is what made a remote rename land as delete + recreate. The
			// map is moved early (the doc-ready announce, discovery), so by the
			// time the rename's upsert arrives `pathForId` already reports the new
			// location, the relocation check concludes there is nothing to do, and
			// the create branch -- finding the target empty -- makes a new file
			// while the rename's delete leg trashes the old one. The note keeps its
			// id and loses its file: open tabs, backlinks and creation date all
			// reset.
			//
			// Emit here: derive one `rename` op from the same observation rather
			// than reconciling a delete against a create.
			this.onRelocate?.(prior, resolved, meta.note_id);
		}

		// A forgotten path is hidden from `pathForId`, so the removal above cannot
		// see a committed claim for this id sitting there — and the doc would keep
		// BOTH, two paths naming one note, which is the wrong-mint cross-file
		// overwrite shape on the client and an unconvergeable fixpoint on the
		// server. Claiming the id here is a genuine move, so publishing the old
		// key's removal is correct; it is not the local-hygiene case `forget()`
		// exists to protect.
		for (const path of this.committedPaths(meta.note_id)) {
			if (path === resolved || !this.forgotten.has(path)) continue;
			this.deleteSet.add(path);
			this.forgotten.delete(path);
		}

		// The OTHER eviction, which `origin/main`'s NoteIdMap had and the first
		// version of this store dropped: if `resolved` currently holds a
		// DIFFERENT id, that id no longer lives anywhere and must stop
		// resolving. Without it `pathForId(displaced)` kept answering `resolved`,
		// so a late frame for the dead lineage resolved to a real file and
		// flushed the wrong content onto it — and `reconcileNoteIdMapFromManifest`,
		// whose whole job is repairing a cross-wire, became a way to publish a
		// delete of a path it had just claimed.
		const displaced = this.overlay.get(resolved)?.note_id ?? this.map.get(resolved)?.note_id;
		if (displaced && displaced !== meta.note_id && !this.stagedHolds(displaced)) {
			this.evicted.add(displaced);
		}
		this.evicted.delete(meta.note_id);

		this.forgotten.delete(resolved);
		this.overlay.set(resolved, meta);
		// A set UNDOES a pending delete of the same path: staging both and
		// promoting delete-then-set would otherwise depend on commit order.
		this.deleteSet.delete(resolved);
	}

	/** The shared doc already holds exactly this claim and nothing staged or
	 *  hidden touches the path, so re-setting it would publish an identical
	 *  entry. Yjs emits an update for every `Y.Map.set`, equal value or not, so
	 *  the pull feed echoing a device's own creates back cost one index frame
	 *  per note: about 3 per create on a prod first sync, enough to exhaust the
	 *  per-device edit rate limit (2026-10-17). */
	private alreadyCommitted(resolved: string, meta: FileMeta): boolean {
		if (
			this.overlay.has(resolved) ||
			this.deleteSet.has(resolved) ||
			this.forgotten.has(resolved) ||
			this.renamedAway.has(resolved) ||
			this.evicted.has(meta.note_id)
		) {
			return false;
		}
		// A forgotten key elsewhere naming this id is a second committed claim
		// that `set()` publishes the removal of (its loop over the committed paths).
		// `pathForId` hides it, so it would otherwise survive the skip.
		if (this.committedPaths(meta.note_id).some((path) => this.forgotten.has(path))) {
			return false;
		}
		const held = this.map.get(resolved);
		return (
			held !== undefined &&
			held.note_id === meta.note_id &&
			held.type === meta.type &&
			held.hash === meta.hash &&
			this.pathForId(meta.note_id) === resolved
		);
	}

	/** Forget a mapping LOCALLY, without telling anyone.
	 *
	 *  `delete()` stages a deletion and publishes it, which is right when the
	 *  user deleted the note and wrong for local hygiene — dropping a stale
	 *  room-id mapping, or a reconcile clearing a bad entry. On `origin/main`
	 *  `NoteIdMap.delete` was purely local, so routing every caller through the
	 *  publishing variant silently upgraded local bookkeeping into a claim that
	 *  removed the path from every other device's index.
	 *
	 *  That is what broke `test_drifted_map_self_heals_on_inbound_edit`: the
	 *  drift injected on one device propagated to the other, so there was no
	 *  healthy peer left to heal from. */
	/** `forget`, for a REMOTE delete of `path` carrying `deletedId` (null when
	 *  the feed does not say). A held, still-pending entry at `path` under a
	 *  DIFFERENT id is not what was deleted: the server has never seen that id,
	 *  so it cannot be deleting it, and forgetting it re-minted the note. Narrow
	 *  on purpose: only a held pending entry is spared; any other entry is
	 *  forgotten exactly as before (the path-keyed delete itself is #630). */
	forgetRemoteDelete(path: string, deletedId: string | null): void {
		const held = this.overlay.get(path);
		if (held && held.note_id !== deletedId && this.pendingUpload.has(held.note_id)) {
			return;
		}
		// Not for a rename's old leg: that note is at another path by now.
		if (deletedId && this.pathForId(deletedId) === path) this.uncache(deletedId);
		this.forget(path);
	}

	forget(path: string): void {
		// LITERAL path, deliberately unresolved. `delete()` resolves because it
		// publishes and the entry really did move; a forget that resolved reached
		// through a staged rename and dropped the overlay entry at the TARGET,
		// while `renamedAway` still had the source armed for removal — so
		// `commit()` published a bare deletion and every other device lost the
		// claim. That is the exact failure this method exists to prevent, so
		// resolving here made it violate its own invariant.
		this.overlay.delete(path);
		this.cache.delete(path);
		// The committed entry cannot be removed without publishing, so hide it.
		this.forgotten.add(path);
	}

	/** Stage a delete AND publish it. For a note the user actually deleted. */
	delete(path: string): void {
		const resolved = this.resolvePath(path);
		// The NOTE is gone, not just this path: `commit()` may have kept its old
		// claim published while the new one was held. The id never comes from the
		// data.json cache: a stale one could unclaim a live note.
		const id = (this.overlay.get(resolved) ?? this.map.get(resolved))?.note_id;
		// The cache forgets it too, or its old names come back with the next commit.
		const gone = id ?? this.getMeta(resolved)?.note_id;
		if (gone) this.uncache(gone);
		if (id) {
			for (const at of this.overlay.byId.get(id)) this.overlay.delete(at);
			// Another note may be staged at one of them by now.
			for (const at of this.committedPaths(id)) {
				if (!this.overlay.has(at)) this.deleteSet.add(at);
			}
		}
		this.deleteSet.add(resolved);
		this.overlay.delete(resolved);
	}

	/** Stage a rename. `oldPath` keeps resolving — to the same id — until this
	 *  is promoted and Obsidian's own rename event has landed.
	 *
	 *  A rename of a path this store has never seen is NOT a no-op: it records
	 *  the redirect anyway, so a subsequent `getOrMint(oldPath)` and
	 *  `getOrMint(newPath)` converge on ONE id instead of minting two. That
	 *  convergence is the whole point of the layer. */
	rename(oldPath: string, newPath: string): void {
		if (oldPath === newPath) return;

		// A real note is moving INTO the target, so a local forget of it is now
		// stale — and left standing it hides the note from every read, which makes
		// `getOrMint` mint a duplicate id for a file that already has one. Cleared
		// on BOTH branches below (known and unknown source): the target becomes
		// occupied either way.
		this.forgotten.delete(newPath);

		const meta = this.getMeta(oldPath);
		const from = this.resolvePath(oldPath);
		// Known ONLY from the data.json cache: nothing says the server has this
		// note. Staging it at the new path would publish the cache as a claim
		// (the cache is evidence, never a claim; see `cache`). Hold it as pending
		// instead: the rename's create-at-new-path ack publishes it.
		if (
			meta &&
			!this.overlay.has(oldPath) &&
			!this.map.has(oldPath) &&
			!this.parked.has(oldPath) &&
			this.cache.get(oldPath) === meta
		) {
			this.pendingUpload.add(meta.note_id);
			this.heldMoves.add(meta.note_id);
		}

		// An unknown path still records the REDIRECT — that is what stops a folder
		// cascade minting a second id for a descendant this device never opened.
		// What it must NOT do is schedule a delete: `commit()` used to remove
		// every rename key unconditionally, so renaming a path this store had
		// never seen published a bare DELETE of it and claimed nothing at the new
		// path, silently unclaiming a note that exists on other devices.
		if (!meta) {
			this.renames.set(from, { to: newPath, id: null });
			// The target may be staged for deletion; leaving it there makes the
			// destination read as unclaimed and anything resolving it re-mints.
			this.deleteSet.delete(newPath);
			return;
		}

		// A claim is a MOVE: this note is staged at one path only. Its COMMITTED
		// entries elsewhere (`oldPath` can be a stale cached path) go when this
		// claim is published, see `commit()`. Not before: the claim may be held.
		for (const path of this.overlay.byId.get(meta.note_id)) {
			if (path !== newPath) this.overlay.delete(path);
		}

		// Only a rename we actually hold an entry for removes the old key.
		this.renamedAway.add(from);

		// The target may be staged for deletion (rename-over-an-existing-file, or
		// a delete+rename pair in one batch). Leaving it there made the
		// destination read as unclaimed, so anything resolving it re-minted — the
		// resurrection window this layer exists to remove, on the target side.
		this.deleteSet.delete(newPath);

		// The id displaced from the target is no longer anywhere.
		const displaced = this.overlay.get(newPath)?.note_id ?? this.map.get(newPath)?.note_id;
		if (displaced && displaced !== meta.note_id && !this.stagedHolds(displaced)) {
			this.evicted.add(displaced);
		}

		this.overlay.set(newPath, meta);
		this.renames.set(from, { to: newPath, id: meta.note_id });
		// The old path must not also be staged for deletion — `commit()` removes
		// it via the rename, and a deleteSet entry would race the set of the new
		// path if the two ever shared a key.
		this.deleteSet.delete(from);
		this.overlay.delete(from);
	}

	/** Whether the claim of `note_id` waits for the server's confirmation. */
	isPendingUpload(note_id: string): boolean {
		return this.pendingUpload.has(note_id);
	}

	/** Whether that claim is a rename of a note known before, not a mint. */
	isHeldMove(note_id: string): boolean {
		return this.heldMoves.has(note_id);
	}

	/** The server has acknowledged the note, so the id is no longer provisional,
	 *  and its held claim becomes publishable at the next `commit()`.
	 *  NOT cleared by `commit()`: committing publishes the id to other devices,
	 *  which is a different fact from the server having stored the note. */
	confirmUpload(note_id: string): void {
		this.pendingUpload.delete(note_id);
		this.heldMoves.delete(note_id);
	}

	/** Where `note_id` lives now. Asked on every `set`, so it looks only at the
	 *  paths naming this id: an index over the whole vault, dropped by each
	 *  write, made every claim cost a pass over all notes (#818). */
	pathForId(note_id: string): string | null {
		if (this.evicted.has(note_id)) return null;
		const last = (paths: readonly string[]) =>
			lastWhere(paths, (path) => !this.deleteSet.has(path));
		const path =
			// Newest truth first: staged, then committed, then a claim the doc only
			// lost to a pending struct.
			last(this.overlay.byId.get(note_id)) ??
			last(this.publishedPaths(note_id)) ??
			last(this.parked.byId.get(note_id)) ??
			// The cache last, and only where nothing newer holds that path: a stale
			// id would otherwise resolve onto the note that has since taken its
			// path, the wrong-mint cross-file overwrite shape. Of several, the one
			// its file is at: data.json can name a path the note left (#686).
			lastWhere(this.byFile(this.cache.byId.get(note_id)), (at) => {
				if (this.deleteSet.has(at)) return false;
				const live = this.overlay.get(at)?.note_id ?? this.map.get(at)?.note_id;
				return !live || live === note_id;
			});
		if (path === undefined) return null;
		// A path renamed away, or forgotten, no longer holds its id at that key.
		if (this.renames.has(path) || this.forgotten.has(path)) {
			if ((this.map.get(path) ?? this.cache.get(path))?.note_id === note_id) return null;
		}
		return path;
	}

	/** `paths` with the likeliest home of a file last. */
	private byFile(paths: readonly string[]): readonly string[] {
		const { fileAt } = this;
		if (!fileAt || paths.length < 2) return paths;
		return [...paths].sort((a, b) => fileAt(a) - fileAt(b));
	}

	/** The note is gone: no path it ever had may answer with its id. */
	private uncache(note_id: string): void {
		for (const at of this.cache.byId.get(note_id)) this.cache.delete(at);
	}

	/** Every live entry, committed + staged, with deletions applied. The
	 *  snapshot `data.json` persistence and any full-vault reconcile read. */
	entries(): [string, FileMeta][] {
		const out = new Map<string, FileMeta>();
		// Cache first, so committed/overlay outrank it — same precedence as reads.
		for (const path of this.cache.keys()) {
			const meta = this.deleteSet.has(path) ? null : this.cachedAt(path);
			if (meta) out.set(path, meta);
		}
		// (committed/overlay below overwrite by PATH, which is the right key here)
		this.map.forEach((meta, path) => {
			if (!this.deleteSet.has(path) && !this.leftBehind(path, meta.note_id)) {
				out.set(path, meta);
			}
		});
		for (const [path, meta] of this.overlay) {
			if (!this.deleteSet.has(path)) out.set(path, meta);
		}
		// A path renamed away is gone; enumerating it would cache two paths for
		// one id, which the next launch would republish as two claims.
		for (const from of this.renames.keys()) out.delete(from);
		for (const path of this.forgotten) if (!this.overlay.has(path)) out.delete(path);
		return [...out];
	}

	/** Drop everything, staged and committed.
	 *
	 *  LOCAL ONLY, deliberately. Deleting the committed keys published a wipe of
	 *  the vault's entire authoritative index to whichever room the socket was
	 *  still joined to — the OLD vault on a switch, or the NEW one if the frame
	 *  was buffered and flushed after the rejoin. Neither vault asked for it.
	 *
	 *  Dropping a vault's identity state is done by REPLACING the room (a fresh
	 *  Y.Doc), not by emptying the shared one: a doc nobody is looking at emits
	 *  nothing, and reusing one across vaults strands every later claim as a
	 *  pending struct anyway (its clock is ahead of the new room's). See
	 *  `IndexRoom` and main.ts's vault-change teardown. */
	clear(): void {
		this.overlay.clear();
		this.deleteSet.clear();
		this.renames.clear();
		this.renamedAway.clear();
		this.pendingUpload.clear();
		this.heldMoves.clear();
		this.cache.clear();
		this.forgotten.clear();
		this.evicted.clear();
		this.parked.clear();
	}

	/** True when there is staged state that `commit()` would publish. An
	 *  overlay entry held back as pending does not count. */
	get dirty(): boolean {
		if (this.deleteSet.size > 0 || this.renames.size > 0 || this.renamedAway.size > 0) {
			return true;
		}
		for (const meta of this.overlay.values()) {
			if (!this.pendingUpload.has(meta.note_id)) return true;
		}
		return false;
	}

	/** Promote every staged layer into the shared doc in ONE transaction.
	 *
	 *  One transaction, not N: a folder move stages a rename per descendant, and
	 *  promoting them individually would reach observers as N separate updates —
	 *  N chances for another device to observe a half-moved folder. The server
	 *  fold and every peer see the move whole or not at all.
	 *
	 *  Removals are applied BEFORE additions so that a path which is both
	 *  deleted and re-added (delete then create, same tick) ends up present.
	 *  `pendingUpload` deliberately survives — see `confirmUpload`.
	 *
	 *  A CLAIM IS A MOVE: publishing one drops every other committed entry for
	 *  its note in the same transaction, the server's rule (`Identity.mutate`).
	 *  Decided here and not when staged, because the room can deliver an entry
	 *  while the claim is held; two entries for one id made the server's
	 *  projection skip the note on every pass (Engram#3216).
	 *
	 *  CLAIM AFTER ACK: an overlay entry whose id is still `pendingUpload` is
	 *  NOT promoted. It stays staged (reads, `getOrMint`, `entries()` and so
	 *  data.json still see it) and is published by the first commit after
	 *  `confirmUpload`. Publishing it before the create was acked put ~7.8k
	 *  claims for notes the server never got into the shared index; the server
	 *  released them, and every release re-minted (prod 2026-10-22).
	 *
	 *  ponytail: walks the overlay once per commit, so a first sync holding N
	 *  pending entries costs O(N) per commit. Move held entries to their own
	 *  map if that ever shows up in a profile. */
	commit(origin?: unknown): void {
		if (!this.dirty) return;
		const held = this.holdsCommit ?? (() => false);
		const keep = (path: string, meta: FileMeta) =>
			this.pendingUpload.has(meta.note_id) || held(path);
		// A note whose new claim is held keeps its published one until then:
		// removing it now unclaimed the note on every device, for good if the
		// ack never came.
		const remove = (path: string) => {
			if (held(path)) return;
			const meta = this.map.get(path);
			if (meta && this.overlay.byId.get(meta.note_id).some((at) => keep(at, meta))) return;
			this.map.delete(path);
		};

		this.map.doc?.transact(() => {
			for (const from of this.renamedAway) remove(from);
			for (const path of this.deleteSet) remove(path);
			for (const [path, meta] of this.overlay) {
				if (keep(path, meta)) continue;
				for (const other of this.committedPaths(meta.note_id)) {
					// Id-checked: another note may live there by now.
					if (other !== path && this.map.get(other)?.note_id === meta.note_id) {
						this.map.delete(other);
					}
				}
				this.map.set(path, meta);
			}
		}, origin);

		for (const [path, meta] of this.overlay) {
			if (!keep(path, meta)) this.overlay.delete(path);
		}
		for (const path of this.deleteSet) if (!held(path)) this.deleteSet.delete(path);
		for (const [from, r] of this.renames) {
			if (!held(from) && !held(r.to)) this.renames.delete(from);
		}
		for (const from of this.renamedAway) if (!held(from)) this.renamedAway.delete(from);
		// Eviction is bookkeeping for the STAGED window only. Once the commit
		// lands, a displaced id genuinely has no entry anywhere, so the set is
		// redundant — and keeping it is pure blindness: a peer that re-claims
		// that id at another path would never be visible to `pathForId` again,
		// leaving inbound frames for the note with no disk path to resolve to.
		//
		// EXCEPT where a held pending entry still covers the path: nothing was
		// published there, so the displaced id is still committed at it, and
		// clearing its eviction let `pathForId` answer it with the held note's
		// file (a tombstoned lineage resurrected at a live path). Those stay
		// evicted until the held entry is published.
		const shadowed = new Set<string>();
		for (const path of this.overlay.keys()) {
			const committed = this.map.get(path)?.note_id;
			if (committed) shadowed.add(committed);
		}
		for (const id of this.evicted) if (!shadowed.has(id)) this.evicted.delete(id);
	}

	/** Drop all staged state without publishing it. For a failed operation the
	 *  caller has already rolled back on disk. */
	rollback(): void {
		this.overlay.clear();
		this.deleteSet.clear();
		this.renames.clear();
		this.renamedAway.clear();
		// Nothing was published, so nothing was displaced.
		this.evicted.clear();
	}
}
