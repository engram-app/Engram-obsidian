import * as Y from "yjs";
import { isNoteKey, logDroppedNonVault, withoutNonVaultKeys } from "../vault-path";
import { FILEMETA_MAP } from "./index-room";
import { SyncStore } from "./sync-store";

/** Path <-> note_id identity for a vault.
 *
 * As of #362 this is an ADAPTER over `SyncStore`, not a pair of Maps. The
 * public surface is unchanged on purpose — every call site (sync engine, live
 * views, main, channel) keeps working — but the truth now lives in the shared
 * `filemeta_v0` doc rather than in `data.json`.
 *
 * That is the whole point of engram-app/Engram#1146. Identity used to live in
 * three places that had to agree — this map, the REST manifest, and the seq
 * cursor — and `sync-pattern-audit.md` traces every drift incident we have had
 * to that split. One CRDT, synced through the same channel as content, has no
 * such class of bug because there is nothing to disagree with.
 *
 * ## Why the API did not change
 *
 * Rewriting ~5 call sites across sync/wiring/main/channel in the same change
 * that moves the storage would make a behaviour regression indistinguishable
 * from a refactor mistake. The layered semantics are additive here: `get` still
 * answers immediately, mutations still take effect immediately, and the only
 * new thing is that they also reach other devices.
 *
 * ## Committing
 *
 * Mutations auto-commit, so a caller that knew nothing about layering behaves
 * as before. `batch(fn)` defers the commit so a folder move — N renames —
 * publishes as ONE update instead of N. Use it wherever a loop mutates.
 */
export class NoteIdMap {
	store: SyncStore;
	private batching = false;

	/** Pass the live index room's store to sync identity with the vault. The
	 *  default is a detached doc: `fromJSON` and any test that just wants a map
	 *  still work, they simply have no peers. */
	constructor(store?: SyncStore) {
		this.store = store ?? new SyncStore(new Y.Doc().getMap(FILEMETA_MAP));
	}

	/** Publish staged state, coalescing everything staged in the same tick.
	 *
	 *  Obsidian fires `rename` ONCE PER DESCENDANT for a folder rename (see
	 *  `SyncEngine.replayFromSeq`: "a folder rename fires N times"), and each one
	 *  arrives as its own `handleRename` call. Committing per call would publish
	 *  a 200-file folder move as 200 updates — 200 chances for a peer to observe
	 *  a half-moved folder, which is the shape of every folder-rename bug we have
	 *  had.
	 *
	 *  A microtask is enough because those N events arrive in one tick. It also
	 *  costs nothing in correctness: reads are served from the layers and are
	 *  already immediate, so deferring only the PUBLICATION changes what peers
	 *  see, not what this device sees. */
	private flush(): void {
		if (this.batching || this.flushScheduled) return;
		this.flushScheduled = true;
		queueMicrotask(() => {
			this.flushScheduled = false;
			if (!this.batching) this.store.commit();
		});
	}

	private flushScheduled = false;

	/** Publish immediately rather than at the end of the tick. For shutdown and
	 *  for any caller that must know the frame has been handed to the wire. */
	flushNow(): void {
		this.flushScheduled = false;
		this.store.commit();
	}

	/** Run `fn` with commits deferred, then publish once.
	 *
	 *  A folder move stages a rename per descendant. Committing each one
	 *  separately reaches observers as N updates — N chances to see a half-moved
	 *  folder — which is the shape of the folder-rename bugs we have had. */
	batch(fn: () => void): void {
		const outer = this.batching;
		this.batching = true;
		try {
			fn();
		} finally {
			this.batching = outer;
			// Synchronous: a caller that asked for a batch is telling us where the
			// unit of work ends, so publishing it is not something to defer.
			if (!this.batching) this.flushNow();
		}
	}

	/** Point this map at a different store — used when the vault changes and the
	 *  index room is REPLACED (a fresh Y.Doc). The instance is captured by the
	 *  sync engine and the live views, so it must be re-pointed in place rather
	 *  than swapped out from under them. */
	rebind(store: SyncStore): void {
		this.store = store;
		this.flushScheduled = false;
		// Re-attach: the handler lives on the STORE, and a vault switch hands us a
		// brand new one. Without this the engine stops following relocations after
		// the first vault change, which is the quiet half of every "works until you
		// switch vaults" bug.
		if (this.relocateHandler) store.onRelocate = this.relocateHandler;
		if (this.replaceHandler) store.onReplace = this.replaceHandler;
		if (this.commitHold) store.holdsCommit = this.commitHold;
		if (this.fileCheck) store.fileAt = this.fileCheck;
	}

	private fileCheck: SyncStore["fileAt"];

	/** See `SyncStore.fileAt`. */
	setFileCheck(fn: NonNullable<SyncStore["fileAt"]>): void {
		this.fileCheck = fn;
		this.store.fileAt = fn;
	}

	private commitHold: ((path: string) => boolean) | null = null;

	/** Keep staged claims at matching paths out of the shared index until the
	 *  predicate stops matching. See `SyncStore.holdsCommit`. */
	setCommitHold(fn: (path: string) => boolean): void {
		this.commitHold = fn;
		this.store.holdsCommit = fn;
	}

	/** Warm the local cache from data.json. Never published — see
	 *  `SyncStore.seed`. */
	seed(ids: Record<string, string> | undefined): void {
		const { kept, dropped } = withoutNonVaultKeys(ids ?? {});
		logDroppedNonVault("the note-id cache", dropped);
		for (const [path, id] of Object.entries(kept)) {
			this.store.seed(path, { note_id: id });
		}
	}

	get(path: string): string | null {
		return this.store.get(path);
	}

	/** Resolve `path`'s id, minting a fresh UUIDv7 if this is the first time it
	 *  has been seen. Throws on a garbage path — see `SyncStore.getOrMint`. */
	getOrMint(path: string): string {
		const id = this.store.getOrMint(path);
		this.flush();
		return id;
	}

	/** Mint a fresh id for `path` unconditionally. For callers that already
	 *  asked `get` and decided to mint (pushFile, queue replay). Pending until
	 *  `confirmUpload`, so its claim is not published before then. */
	mint(path: string): string {
		const id = this.store.mint(path);
		this.flush();
		return id;
	}

	/** The server acked `id`'s create. Publishes its held claim at the next
	 *  flush. See `SyncStore.commit`. */
	confirmUpload(id: string): void {
		this.store.confirmUpload(id);
		this.flush();
	}

	/** Forward the store's relocation signal to the engine, which owns the
	 *  vault. Set here rather than on the store directly so callers keep dealing
	 *  with one identity object and a `rebind` (vault switch) cannot silently
	 *  leave the handler attached to the discarded store. */
	private replaceHandler: ((path: string, holder: string) => void) | null = null;

	/** See `SyncStore.onReplace`. */
	setReplaceHandler(fn: (path: string, holder: string) => void): void {
		this.replaceHandler = fn;
		this.store.onReplace = fn;
	}

	setRelocateHandler(fn: (from: string, to: string, id: string, remote?: boolean) => void): void {
		this.relocateHandler = fn;
		this.store.onRelocate = fn;
	}

	private relocateHandler:
		| ((from: string, to: string, id: string, remote?: boolean) => void)
		| null = null;

	/** Where this note used to live. See `SyncStore.priorPathsForId`. */
	priorPathsForId(id: string): string[] {
		return this.store.priorPathsForId(id);
	}

	pathForId(id: string): string | null {
		return this.store.pathForId(id);
	}

	/** Learn a mapping. Unlike `getOrMint` this refuses garbage quietly rather
	 *  than throwing: it arrives from pull feeds and push responses, where one
	 *  bad row must not take down the batch. */
	set(path: string, id: string): void {
		if (!isNoteKey(path) || !id) return;
		const before = this.store.get(path);
		this.store.set(path, { note_id: id });
		this.flush();
		if (before !== null && before !== id) this.onIdChanged?.(path);
	}

	/** Fired when `set` moves `path` off an id it already resolved to (a
	 *  manifest heal replacing a stray local mint, a cross-wire repair). An
	 *  editor binding re-resolves its id only inside a CM update, so an idle
	 *  editor bound under the old id stays on that dead doc while the wire syncs
	 *  the new one: the note looks open and live but never shows a remote edit
	 *  (CI run 39053943843). Relay re-evaluates its live views on every docset
	 *  change for the same reason (`LiveViews.ts`, `fset.on` -> `refresh`). Set
	 *  by main.ts. */
	onIdChanged: ((path: string) => void) | null = null;

	/** Unchanged from `origin/main`: LOCAL only.
	 *
	 *  The remaining callers are local hygiene reacting to something ANOTHER
	 *  device already published — a remote delete, a remote rename's old leg, a
	 *  stale room-id mapping. The peer's frame carries the removal; this side
	 *  only has to stop answering for the path until it lands. Publishing these
	 *  removed the path from every other device's index, which is what broke
	 *  `test_drifted_map_self_heals_on_inbound_edit`: local drift propagated, so
	 *  no healthy peer was left to heal from.
	 *
	 *  The one caller that DOES mean "the note is gone" — the local vault-delete
	 *  in `handleDelete` — uses `release/1`. */
	delete(path: string): void {
		this.store.forget(path);
	}

	/** `delete` for a REMOTE delete that names `deletedId`. Spares a held,
	 *  still-pending entry under another id: see `SyncStore.forgetRemoteDelete`. */
	forgetRemoteDelete(path: string, deletedId: string | null): void {
		this.store.forgetRemoteDelete(path, deletedId);
	}

	/** Publish a claim release. For a note the user actually deleted. */
	release(path: string): void {
		this.store.delete(path);
		this.flush();
	}

	rename(oldPath: string, newPath: string): void {
		// Unchanged contract: renaming a path this map has never seen is a no-op
		// for the CALLER's purposes. The store still records the redirect, which
		// is what stops a folder move minting a second id for the same file.
		this.store.rename(oldPath, newPath);
		this.flush();
	}

	/** See `SyncStore.restoreMove`. */
	restoreMove(id: string, to: string): void {
		this.store.restoreMove(id, to);
	}

	/** Called when `clear()` runs, so the vault-change backstop replaces the
	 *  index room rather than only dropping local layers. Set by main.ts. */
	onReset: (() => void) | null = null;

	clear(): void {
		this.store.clear();
		this.onReset?.();
	}

	toJSON(): Record<string, string> {
		return Object.fromEntries(this.store.entries().map(([path, meta]) => [path, meta.note_id]));
	}

	static fromJSON(o: Record<string, string> | undefined): NoteIdMap {
		const m = new NoteIdMap();
		m.seed(o);
		return m;
	}
}
