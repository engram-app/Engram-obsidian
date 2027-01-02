// The provider-model engine: one persistent NoteProvider (+ IndexeddbPersistence)
// per note, keyed by the bare note_id. Replaces CrdtManager + CrdtChannel +
// CrdtEnrollment. The registry OUTLIVES the socket — a reconnect calls
// setConnected(true), which re-advertises every resident doc via syncStep1 (a
// state-vector diff, NEVER a full re-push, so no lineage doubling). Convergence
// is the provider's readSyncMessage; there is NO text-verify gate.
//
// It exposes the CrdtManager/CrdtEnrollment/CrdtChannel call surface (getDoc,
// applyLocalEdit, applyRemoteUpdate, projectedText, closeDoc, enroll, receive,
// …) so the SyncEngine + CrdtLiveViews route through it unchanged. Methods that
// only made sense for the old churny lifecycle (hibernation, flatten, gap
// re-handshake) become no-ops the persistent doc doesn't need.
import * as decoding from "lib0/decoding";
import { IndexeddbPersistence } from "y-indexeddb";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { RequestTimeoutError, withTimeout } from "../api";
import { fnv1a } from "../content-hash";
import { ECHO_COOLDOWN_MS } from "../echo-window";
import { errMsg } from "../error-util";
import type { DocKind } from "../file-kind";
import { Lifetime } from "../lifetime";
import { rlog } from "../remote-log";
import { sameCanvas, seedCanvasInto } from "./canvas-codec";
import { DocReopenedError, isDestroyedError, NoteDestroyedError } from "./destroyed-error";
import { DISK_LIMIT_MS } from "./disk-limit";
import { EarlyEdits } from "./early-edits";
import {
	CONTENT_KEY,
	differsInRefusedProperties,
	FRONTMATTER_KEY,
	holdsRefusedProperties,
	isValueEdit,
	keepDiskFrontmatter,
	parseFrontmatterBlock,
	projectNoteDoc,
	sameBesideRaws,
	sameFrontmatterMeaning,
	sameNoteMeaning,
	sameShown,
	shownProperties,
	splitFrontmatter,
	withFrontmatter,
} from "./frontmatter-codec";
import { diskOnlyText, merge3, mergeDiskOntoDoc, mergeSure } from "./lca-merge";
import { toLf } from "./line-endings";
import { retryUntilKept } from "./live/keep-shown-text";
import { holdsAllOf } from "./live/live-binding-decisions";
import { type FrameKind, NoteProvider } from "./note-provider";
import {
	adoptHiddenKeys,
	docHasAnyHistory,
	docHasHistory,
	type FileProperties,
	hiddenKeys,
	seedContentInto,
	seedFrontmatterInto,
} from "./note-seed";
import { OverwrittenProperties } from "./overwritten-properties";
import { readableBlock } from "./readable-properties";
import {
	boardIsText,
	differingOldHalf,
	markedAs,
	markId,
	neverFilled,
	otherKind,
	projectKind,
	sameEither,
} from "./retype";
import { fromB64, MESSAGE_SYNC, toB64 } from "./wire";
import { type DeleteRanges, dsCovers, svCovers } from "./yjs-covers";

/** Applied to remote merges so the provider suppresses re-send AND the registry
 *  flush listener writes them to disk. The NoteProvider stamps itself as the
 *  origin on readSyncMessage; a raw applyRemoteUpdate (vault-channel fan-out)
 *  uses this shared marker so the same listener fires. */
const REMOTE = Symbol("remote");
/** Origin of a disk ingest's seed: a local change, but not an editor's, so
 *  it never arms the editor-echo window (`localHead`). */
const DISK = Symbol("disk");
/** IndexedDB key, in the doc's own store, of the note's merge base. */
const MERGE_BASE_KEY = "merge-base";
/** IndexedDB key, same store: the doc's state from before a file edit that is not
 *  yet checked against the server's changes (`EarlyEdits`). */
const EARLY_EDIT_KEY = "early-edit";
/** Same store, beside it: set when only the properties are to be checked. */
const EARLY_PROPERTIES_KEY = "early-edit-properties";
/** The note's lineage generation (`notes.crdt_generation`, wire `gen`), kept
 *  in the doc's own IndexedDB database so it is cleared together with the doc
 *  state and can never outlive it (docs/context/crdt-lineage-generation.md).
 *  A missing record is generation 0. */
const GEN_KEY = "lineage-gen";
/** Change the record store of a doc that is not loaded, in one transaction.
 *  Best effort; a doc that has no store gets none. */
function editStored(dbName: string, change: (store: IDBObjectStore) => void): Promise<void> {
	return new Promise((resolve) => {
		let req: IDBOpenDBRequest;
		try {
			req = indexedDB.open(dbName);
		} catch {
			resolve();
			return;
		}
		req.onupgradeneeded = () => req.transaction?.abort(); // no such doc: create nothing
		req.onerror = () => resolve();
		req.onblocked = () => resolve();
		req.onsuccess = () => {
			const db = req.result;
			const done = () => {
				db.close();
				resolve();
			};
			try {
				if (!db.objectStoreNames.contains("custom")) {
					done();
					return;
				}
				const tx = db.transaction("custom", "readwrite");
				change(tx.objectStore("custom"));
				tx.oncomplete = done;
				tx.onerror = done;
				tx.onabort = done;
			} catch {
				done();
			}
		};
	});
}

const forgetEarlyEdit = (store: IDBObjectStore) => {
	store.delete(EARLY_EDIT_KEY);
	store.delete(EARLY_PROPERTIES_KEY);
};

/** Mark a non-resident note's stored base invalid when it does not hash to
 *  `hash`, in one IndexedDB transaction on y-indexeddb's `custom` store,
 *  without loading the doc. A missing database is never created: the
 *  upgrade is aborted. Best effort; any failure leaves the record as it is. */
function invalidateStoredBase(dbName: string, hash: number): Promise<void> {
	return editStored(dbName, (store) => {
		const get = store.get(MERGE_BASE_KEY);
		get.onsuccess = () => {
			try {
				const raw: unknown = get.result;
				const rec: unknown = typeof raw === "string" ? JSON.parse(raw) : null;
				const text = (rec as { text?: unknown } | null)?.text;
				if (typeof text === "string" && fnv1a(text) !== hash) {
					const { kind, kindMark, late, fileBase } = rec as Record<string, unknown>;
					store.put(
						JSON.stringify({
							text: null,
							invalid: true,
							kind,
							kindMark,
							late,
							fileBase,
						}),
						MERGE_BASE_KEY,
					);
				}
			} catch {
				// unreadable record: leave it; loadMergeBase ignores it
			}
		};
	});
}

/** The mark of the base recorded after the one with mark `last`: `<line>:<n>`. The
 *  numbers of one line only grow. A base whose record was lost starts a new line. */
function nextBaseMark(last: string | undefined): string {
	const [line, n] = last?.split(":") ?? [];
	return line && n ? `${line}:${Number(n) + 1}` : `${Math.random().toString(36).slice(2, 10)}:1`;
}

/** Did the base marked `base` come after the one marked `row`? False when either
 *  has no mark or they are not of one line: nothing shows which is newer. */
function baseReplaced(base: string | undefined, row: string | undefined): boolean {
	const [line, n] = base?.split(":") ?? [];
	const [rowLine, rowN] = row?.split(":") ?? [];
	return line !== undefined && line === rowLine && Number(rowN) < Number(n);
}

/** An edit made in a note's old type this long before the doc is opened in the new
 *  one may have reached the server after its rename. */
const LATE_EDIT_MS = 60_000;
/** How many of a note's texts from before such edits are kept. */
const MAX_BEFORE = 10;

/** Heads disk's text when a conflict is kept in the doc (no copy possible). */
const IN_DOC_CONFLICT_MARKER = "<!-- Engram kept both: the conflicting disk version follows -->";

function eqBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** y-indexeddb custom-store key prefix for the server-acked snapshot. Same
 *  store Relay uses for its `serverSync` mark; scoped by `ackScope` so a mark
 *  from one server or vault never vouches for another. */
const ACKED_KEY = "acked";

/** Trailing debounce for persisting the acked mark. */
const ACKED_PERSIST_MS = 2_000;

/** No structs: nothing this doc could owe the server. */
function isEmptyDoc(doc: Y.Doc): boolean {
	return doc.store.clients.size === 0;
}

/** Where the resend list persists: Obsidian's vault-scoped
 *  `app.loadLocalStorage` / `saveLocalStorage` (JSON values). */
export interface ResendStore {
	load(key: string): unknown;
	save(key: string, value: unknown): void;
}

/** The handshake half of an inbound frame: a syncStep1's state vector or a
 *  syncStep2's delete set. Null for anything else or a frame that won't
 *  decode (the provider reports those). */
function readHandshakeFrame(
	frameB64: string,
): { step: 1; vector: Map<number, number> } | { step: 2; deletes: DeleteRanges } | null {
	try {
		const decoder = decoding.createDecoder(fromB64(frameB64));
		if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) return null;
		const type = decoding.readVarUint(decoder);
		const payload = decoding.readVarUint8Array(decoder);
		if (type === syncProtocol.messageYjsSyncStep1) {
			return { step: 1, vector: Y.decodeStateVector(payload) };
		}
		if (type === syncProtocol.messageYjsSyncStep2) {
			return { step: 2, deletes: Y.decodeUpdate(payload).ds.clients };
		}
	} catch {
		// Not a well-formed handshake frame: no proof either way.
	}
	return null;
}

/** The Yjs update inside a room frame, or null for one that carries none (a
 *  syncStep1 only asks) or won't decode (the provider reports it). */
function updateInFrame(frameB64: string): Uint8Array | null {
	try {
		const decoder = decoding.createDecoder(fromB64(frameB64));
		if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) return null;
		if (decoding.readVarUint(decoder) === syncProtocol.messageYjsSyncStep1) return null;
		return decoding.readVarUint8Array(decoder);
	} catch {
		return null;
	}
}

/** Would merging `update` change `doc`? The same bytes often arrive twice (a
 *  fan-out and the room), and an up-to-date note's handshake brings none. */
function changesDoc(doc: Y.Doc, update: Uint8Array): boolean {
	try {
		if (!svCovers(Y.decodeStateVector(Y.encodeStateVector(doc)), Y.parseUpdateMeta(update).to))
			return true;
		const deletes = Y.decodeUpdate(update).ds.clients;
		return deletes.size > 0 && !dsCovers(Y.snapshot(doc).ds.clients, deletes);
	} catch {
		return false; // malformed: the merge itself throws and writes nothing
	}
}

/** Run `run` while `count` says that one more of these is running for the note. */
async function during<T>(
	count: Map<string, number>,
	noteId: string,
	run: () => Promise<T>,
): Promise<T> {
	count.set(noteId, (count.get(noteId) ?? 0) + 1);
	try {
		return await run();
	} finally {
		const left = (count.get(noteId) ?? 1) - 1;
		if (left > 0) count.set(noteId, left);
		else count.delete(noteId);
	}
}

function snapshotOf(doc: Y.Doc): Uint8Array {
	return Y.encodeSnapshot(Y.snapshot(doc));
}

interface Entry {
	doc: Y.Doc;
	/** Lineage generation of this doc's bytes (`GEN_KEY`). Every frame the
	 *  provider sends carries it, and bytes of any other generation are never
	 *  applied to this doc. Loaded before the provider activates. */
	gen: number;
	provider: NoteProvider;
	persistence: IndexeddbPersistence;
	text: Y.Text;
	kind: DocKind;
	ready: Promise<void>;
	/** `ready` has resolved. */
	loaded: boolean;
	/** Ticks on every remote merge — the stale-snapshot guard in applyLocalEdit
	 *  uses it to detect a merge that interleaved a disk reread. */
	remoteSeq: number;
	/** The frontmatter block as of the last flush, so the next one can say
	 *  whether the frontmatter CHANGED. `null` means "no block". */
	lastFlushedFm: string | null;
	/** The last properties block the file had, as the doc read it: without a line it
	 *  could not (`readableBlock`). The file's next edit of them is made from it, also when the merge base has a property
	 *  still being typed. Undefined when unknown. Saved with the merge base. */
	readFm?: string | null;
	/** While a flush with new properties runs: the block it replaces in the file.
	 *  An open editor still has that one, so a save with it is no edit of them.
	 *  Undefined when no such flush runs. */
	replacedFm: string | null | undefined;
	/** What flushes changed under an open editor that may not show it yet: one with
	 *  unsaved typing has the old values. */
	overwritten: OverwrittenProperties;
	/** The block an open editor started with, while no merge base says what the file
	 *  has. */
	shownFm?: string;
	/** The properties of an open editor's last save, when they are not the merge
	 *  base's: the doc has newer ones, or a line it could not read. */
	savedFm?: FileProperties;
	/** The properties whose value another device edited since the last flush. For
	 *  these it takes the doc's 1.1 over the file's `1.10`: someone typed it, it is
	 *  not what an older plugin stored for the file. Replaced, never changed. */
	remoteEdits: ReadonlySet<string>;
	/** Editor-echo window (Engram#2480 B3). Hash of the doc's text right before
	 *  the first remote merge after an EDITOR edit (any local origin but a disk
	 *  ingest or the IndexedDB replay): what an open editor's buffer held. Disk
	 *  equal to it soon after is that editor's late save, a buffer the doc
	 *  already absorbed; ingesting it would only delete the remote work.
	 *  `localDirty` defers the hash to that merge, so a keystroke costs nothing.
	 *  Clears on the FIRST disk ingest after it is set, match or not, and
	 *  matches only within ECHO_COOLDOWN_MS of `localHeadAt`. If no ingest
	 *  comes, it stops matching at the deadline and the next ingest drops it,
	 *  so a later deliberate revert (git checkout, external undo) always wins. */
	localHead: number | null;
	localHeadAt: number;
	localDirty: boolean;
	/** The note's merge base (Relay's LCA): the last text disk and doc agreed
	 *  on, set by the engine (`setMergeBase`) and PERSISTED in the doc's own
	 *  IndexedDB store as one `{ text, hash }` record per note, rewritten when
	 *  it changes. Self-validating: it never consults the lazily saved
	 *  sync-state hash, so a crash cannot make the two disagree. A baseline
	 *  that moves WITHOUT a base (a hash-only claim) clears it instead. */
	mergeBase: string | null;
	/** Names the last base recorded, saved with it. The note's row keeps the mark of
	 *  the base recorded with its hash, which tells which of the two is newer. */
	baseMark: string | undefined;
	/** `setMergeBase` ran this session, so the persisted record is older. */
	mergeBaseTouched: boolean;
	/** A hash-only baseline cleared the base (persisted as a tombstone), so
	 *  disk at the baseline is NOT known to be in the doc: `seedMergeBase`
	 *  must not trust it. Only a real base (`setMergeBase(text)`) lifts it. */
	mergeBaseCleared: boolean;
	/** The baseline moved to a text the base is NOT (a writer that records a
	 *  hash without a base: `invalidateMergeBase`), so the base was not an
	 *  ancestor of disk any more. Persisted. Until a real base is set, a disk
	 *  ingest that differs from the doc is a keep-both, never a merge or a
	 *  two-way diff: no caller can hand `merge3` a base it cannot vouch for. */
	mergeBaseInvalid: boolean;
	/** Keys already hidden (`hiddenKeys`) when the doc loaded (from
	 *  IndexedDB, or its first server state): damage an
	 *  old plugin left, as opposed to a delete racing an edit that arrives in
	 *  this session. A remote flush may adopt only these, once each, so an old
	 *  device that drops the key again cannot start a loop. */
	hiddenAtLoad: Set<string>;
	/** The last baseline this doc took in: its hash, and the doc's snapshot
	 *  then. Saved in the merge base's record, beside the doc. After a load it
	 *  tells whether the doc still has that text (`holdsText`). `whole`: the doc said
	 *  just that then, and not also another device's edit the file lacks. */
	held: { hash: number; snap: string; whole?: boolean } | null;
	/** The loaded doc lacks what `held` says it took: its last writes, or its
	 *  whole store, were lost. */
	heldLost: boolean;
	/** A baseline was recorded since the load. A doc in memory loses nothing,
	 *  so only a loaded doc can lack the row's text. */
	agreedSinceLoad: boolean;
	/** `loadMergeBase` has run (or there is nothing to load). */
	mergeBaseLoaded: boolean;
	/** The in-flight write of `mergeBase`; awaited before the store closes. */
	mergeBaseWrite: Promise<void> | null;
	/** The same for `EARLY_EDIT_KEY`. */
	earlyEditWrite: Promise<void> | null;
	/** Snapshot (state vector + delete set) of state the server is known to
	 *  hold: the last `crdt_doc_update` ack (#1493), advanced by every remote
	 *  merge into a doc that held nothing beyond it. PERSISTED in the doc's own
	 *  IndexedDB store, so it survives a restart and a disconnect, unlike the
	 *  handshake `synced` flag (Engram#2242). A snapshot rather than a vector
	 *  because a vector cannot see deletions. Undefined until known. */
	deliveredReceipt?: Uint8Array;
	/** The mark equals the doc's CURRENT state (advanced by a remote merge) and
	 *  is materialized lazily: a snapshot is only computed when it is persisted,
	 *  or just before the first local change would move the doc past it. */
	ackedIsDoc: boolean;
	/** The mark changed and is not yet in IndexedDB. */
	ackedDirty: boolean;
	ackedTimer: number | null;
	/** IndexedDB key for the mark, fixed when the entry LOADS, so a vault switch
	 *  mid-session never files it under the new vault. */
	ackedKey: string;
	/** A local change may have landed since `deliveredReceipt` was taken. Set
	 *  on every non-remote update; recomputed exactly against the snapshot on
	 *  hydration and on each ack. While true a remote merge does not advance
	 *  the receipt, because the doc holds work the server may lack. */
	localSinceAck: boolean;
	/** Local changes since the server last confirmed the whole doc, and how many
	 *  of their live frames it replied it stored. Equal: the server has them all
	 *  (`opStored`). A lost frame, or work from before this load (counted as one
	 *  change with no frame), keeps them apart until a full-state ack. */
	opsSinceConfirm: number;
	opsStored: number;
	/** The part of `opsSinceConfirm` that has no live frame to be answered: work
	 *  from before the load, or a dropped confirmation. Only a full-state ack
	 *  settles it, asked for once all live frames are answered. */
	opsWithoutFrame: number;
	settleAsked: boolean;
	/** Bumped on each confirmation, so a late reply cannot count twice. */
	confirmEra: number;
	/** The delete set of the peer's last syncStep2, held until its syncStep1
	 *  arrives so the pair can prove coverage (`ackIfPeerCovers`). */
	peerDeletes?: DeleteRanges;
	/** In-flight disk-flush from the last remote merge; applyRemoteUpdate awaits
	 *  it so a write failure can leave crdtHead unadvanced (#235). */
	pendingFlush: Promise<void> | null;
	/** The last write of the doc to the file failed or was refused: the file is behind. */
	flushOwed?: boolean;
	/** `flushUntilCopied` runs. */
	awaitsCopy?: boolean;
	/** A flush is waiting behind the running one (`queueFlush`). */
	flushWaiting: boolean;
	/** The first server state is not on disk yet: the next flush must still
	 *  resolve local input held there. */
	firstLoadOpen: boolean;
	/** The hung-write warning was logged for this note. */
	flushHungLogged: boolean;
	/** Ownership window for this doc. Ended the instant removeDoc/destroy begins
	 *  (before doc.destroy()), so an in-flight operation that captured this entry
	 *  across an await is ABANDONED rather than resuming onto a dead doc
	 *  (delete-note resurrection). `lifetime.guard(...)` races the await against
	 *  the end; `lifetime.active` is the cheap synchronous check. */
	lifetime: Lifetime;
	/** The server's state was read and holds no lineage (a row with no CRDT
	 *  state yet), so a local seed cannot rival anything: the load gate is
	 *  open. Set by `openLoadGate`; moot once the doc has history. */
	serverEmpty?: boolean;
	/** The type the doc was last in step with the server in, when it is known. Another
	 *  one than `kind`: the note was renamed to another type and the server's state
	 *  from after that is not in yet (`awaitsRetype`). Saved with the merge base. */
	settledKind?: DocKind;
	/** The server's mark (`markId`) that settled it. */
	settledMark?: string;
	/** The half of the old type may hold an edit the server's conversion missed. */
	lateEdit?: boolean;
	/** The server's mark the doc had when it was opened. */
	loadedMark?: string;
	/** Until the file has the server's text in the new type: the text it had, as the old
	 *  type's half had it. */
	fileBase?: string | null;
	/** The same for the editor that waited for the retype (`loadMergeBase`). */
	editorBase?: string | null;
	/** That state had the text in the old type only: the note goes on from its file. */
	oldTypeOnly?: boolean;
	/** The old type's text with what the open editor added to it last: the editor has
	 *  it, and saves it to the file. */
	typedText?: string;
	/** The next state was asked for when the server knew of the rename. */
	stateIsNew?: boolean;
	/** The doc has integrated anything at all (IndexedDB replay, a local seed,
	 *  a remote merge). The remote merge that flips it is the doc's FIRST server
	 *  state: its flush is told so (`firstLoad`), so disk drift is merged, not
	 *  overwritten. */
	hadHistory: boolean;
	/** Its first text came from the server, and no base is recorded since: the file
	 *  may lack some of it. Saved, for an app closed right then. A doc with neither
	 *  is an older plugin's, which the file was synced with. */
	filledByServer: boolean;
	/** All its text was typed since it was opened: the server's comes in on top of
	 *  that, and the file may lack it (`filledByServer`) just the same (#923). */
	typedFirst?: boolean;
	/** Asked for again since it was loaded: whoever did may still use it. */
	shared?: true;
	/** Bindings waiting for `openLoadGate` (an empty server state). Fired and
	 *  cleared when the gate opens; dropped with the entry. */
	gateWaiters: Set<() => void>;
}

/** Ship the room-open counts every this many opens (and on teardown). */
const ROOM_OPEN_REPORT_EVERY = 50;

export interface ProviderRegistryOpts {
	dbPrefix?: string;
	/** Tests only: a shorter `DISK_LIMIT_MS`. */
	flushLimitMs?: number;
	/** Transport: base64 frame → wire for `noteId`. False when the socket isn't
	 *  joined (provider buffers + flushes on rejoin). Read the CURRENT socket at
	 *  call time so a reconnect is transparent. `kind` separates peer-vouched
	 *  `"handshake"` traffic from an originated `"op"` so the create-ack gate
	 *  holds ops only. */
	/** `onStored` must be called when the server replies that it STORED this
	 *  frame, and never on a mere send. */
	send: (
		noteId: string,
		frame: string,
		kind: FrameKind,
		gen: number,
		onStored: () => void,
	) => boolean;
	/** The server confirmed everything this doc holds (true), or a local edit
	 *  went past that (false). Fired on each such event, not only on a change. */
	onConfirmed?: (noteId: string, confirmed: boolean) => void;
	/** A doc finished loading, before anyone can read or change it. */
	onLoaded?: (noteId: string) => void;
	/** Every live edit is stored, but older work is not known to be: send the
	 *  whole doc once. */
	onUnsettled?: (noteId: string) => void;
	/** Server bytes of ANOTHER generation reached this note (dropped). Newer:
	 *  this doc is an old lineage. Older: a late frame, or a server restored
	 *  from before a compaction. `LineageRecovery` tells which and recovers. */
	onLineageMismatch?: (noteId: string, gen: number) => void;
	/** Write a REMOTE-merged doc back to disk (echo-suppressed). Returns false /
	 *  throws on a real write failure so applyRemoteUpdate can propagate it. */
	onFlushToDisk: (
		noteId: string,
		content: string,
		/** Did THIS update change the frontmatter block, as opposed to the body?
		 *  The bound-path flush needs it: while a note is open the editor owns
		 *  the body, but nothing in the editor represents frontmatter, so only a
		 *  frontmatter change justifies writing under a live editor. */
		fmChanged: boolean,
		/** This is the doc's first server state (it had no history before). Disk
		 *  may hold input the load gate held; the write must not overwrite it. */
		firstLoad: boolean,
	) => Promise<boolean | undefined> | boolean | undefined;
	/** Adopt-first gate: content byte-identical to the last-synced content must
	 *  NOT seed (would fork a second lineage → #846 doubling). */
	isUnchangedSynced?: (noteId: string, content: string) => boolean;
	/** The note's first server text and this device's own are not settled yet
	 *  (`SyncEngine.isLoadUndecided`): a diff of disk would delete the server's. */
	loadUndecided?: (noteId: string) => boolean;
	/** The server has a change of this closed note that is not in the doc yet
	 *  (`SyncEngine.serverChanged`). */
	serverChanged?: (noteId: string) => boolean;
	/** Is the file's recorded text another one than `text`
	 *  (`SyncEngine.baselineDiffers`)? */
	baselineDiffers?: (noteId: string, text: string) => boolean;
	/** The mark of the base recorded with that text (`SyncEngine.baselineMark`). */
	baselineMark?: (noteId: string) => string | undefined;
	/** The text the note's file was made from, asked when the doc has no merge base
	 *  (`SyncEngine.baseOfFile`). Null: not known, so both texts are kept. Always
	 *  wired in the plugin; a registry on its own diffs the two. */
	baseOfFile?: (noteId: string, docText: string) => string | null;
	/** Is the note open in an editor? */
	isOpen?: (noteId: string) => boolean;
	/** The server holds this note. With an empty doc that means this device has
	 *  not loaded the server's state yet, so local input must wait (see
	 *  `awaitsServerState`). */
	serverHolds?: (noteId: string) => boolean;
	/** A local edit was held because the doc awaits the server's state: load it.
	 *  The edit stays where it is (disk, or the editor buffer) until then. */
	onAwaitingServer?: (noteId: string) => void;
	/** Fired on the first inbound syncStep2 for a note. */
	onSynced?: (noteId: string) => void;
	/** Fired when the first inbound syncStep2 leaves the doc EMPTY — the server's
	 *  authoritative "genuinely empty note" signal (materialize off the handshake,
	 *  #547). */
	onEmptyStep2?: (noteId: string) => void;
	/** The type of the note's file, asked on every use of its doc. Undefined while the
	 *  note has no path: an open doc keeps the type it has. */
	docKind?: (noteId: string) => DocKind | undefined;
	onPersistError?: (noteId: string, err: unknown) => void;
	/** Identity of the server + vault this stack syncs with. Scopes the
	 *  persisted acked mark, so a relink to another (or a restored) server never
	 *  inherits a mark this one earned. */
	ackScope?: () => string;
	/** Override for the merge base (#357), tests only. Omitted = the base the
	 *  engine records through `setMergeBase`. Null = the pre-LCA path. */
	lcaFor?: (noteId: string) => string | null;
	/** Called when a merge could not apply every hunk. The content is still
	 *  written, but the caller may want to record an issue — a dirty merge is the
	 *  honest conflict signal that the two-way diff never produced. */
	onDirtyMerge?: (noteId: string) => void;
	/** A disk edit and the doc's edit overlap (a dirty `merge3`): keep disk's
	 *  text as a conflict copy beside the note. True when the copy was written;
	 *  the doc then keeps its text and is written back to disk. */
	onMergeConflict?: (noteId: string, diskText: string) => Promise<boolean>;
	/** `SyncEngine.holdText`: keep trying until `text`, which is nowhere else, is in
	 *  a conflict copy. */
	holdText?: (noteId: string, text: string) => Promise<void>;
	/** Write `text` (the doc after a disk merge) over disk ONLY if disk still
	 *  holds `expectedDisk`, through the engine's single guarded write
	 *  (`SyncEngine.writeNoteIfDiskStill`). Returns the bytes written, their
	 *  baseline already recorded, or null when nothing was written: disk moved
	 *  (that edit's own modify ingests it), the write failed (logged), or an
	 *  open editor owns the note. Absent: write-backs never write. */
	writeIfDiskStill?: (
		noteId: string,
		expectedDisk: string,
		text: string,
	) => Promise<string | null>;
	/** Where the resend set persists (#658); typically window.localStorage.
	 *  Absent = in memory for the session. */
	resendStore?: ResendStore;
}

/** What the engine does around ANY remote bytes merging into a doc, whatever
 *  brought them (a fan-out, a room frame, a room-free state read). The merge
 *  writes the doc over the note's file, so an edit only the file holds must be
 *  in the doc, or in a copy, first. Installed by `SyncEngine.setCrdtPorts`. */
export interface MergeGuard {
	/** Take the file's unsent edit in. False: it is kept nowhere but the file,
	 *  so the bytes are refused and nothing is written. */
	keepDiskEdit: (noteId: string) => Promise<boolean>;
	/** Run in the note's lane, so a room frame never interleaves with a push
	 *  or a fan-out of the same note (fan-outs already run in it). */
	inLane: <T>(noteId: string, fn: () => Promise<T>) => Promise<T>;
}

interface InboundFrame {
	frame: string;
	gen: number;
	resolve: () => void;
	reject: (err: unknown) => void;
}

/** The property lines a doc keeps word for word (`frontmatter_raw`). */
const rawsOf = (e: Entry): string[] => [...e.doc.getMap<string>("frontmatter_raw").values()];

export class ProviderRegistry {
	private mergeGuard: MergeGuard | null = null;
	/** Bumped by `destroyAll`: work queued before it must not reopen a doc. */
	private epoch = 0;
	/** Room frames waiting for their note's lane, oldest first. The first turn
	 *  takes them all, so a burst costs one look at the file, not one each. */
	private readonly inbox = new Map<string, InboundFrame[]>();
	/** The frames of the turn now looking at the file. A turn whose file read
	 *  hangs is passed by the lane (its stall limit); the next one takes these
	 *  over, ahead of its own, and the hung one finds them gone. */
	private readonly merging = new Map<string, InboundFrame[]>();
	private readonly entries = new Map<string, Entry>();
	/** Tombstones for notes torn down via removeDoc (delete). A late fan-out
	 *  update or a stray edit for a deleted note must NOT re-materialize + re-flush
	 *  it (resurrection). Cleared by `revive` (the server re-announced the id as
	 *  live: a restore) and by destroyAll (stack teardown). Never revived, an id
	 *  just stays dead, which is the delete's intent. */
	private readonly removed = new Set<string>();
	/** Baseline hashes an `invalidateMergeBase` asked for while the note's
	 *  stored base was not loaded yet (doc hydrating, or not resident while
	 *  its IndexedDB record is being marked). `loadMergeBase` applies the
	 *  latest one to whatever it reads, so a stale base never resurrects.
	 *  Cleared by that load; for a non-resident note, also when the direct
	 *  IndexedDB mark finishes. */
	private readonly pendingInvalidation = new Map<string, number>();
	/** The seq fence for each tombstone: the delete's seq, or the newest seq this
	 *  device knew for the note when it deleted. Only a row NEWER than it can
	 *  revive the id; anything at or below it is history from before the delete.
	 *  Kept beside `removed` (not instead of it) so `removedIds` stays a Set. */
	private readonly removedAtSeq = new Map<string, number>();
	/** The path each tombstoned id was deleted AT, when known. An upsert at a
	 *  different path is the other leg of a rename (see `reviveRelocated`). */
	private readonly removedAtPath = new Map<string, string>();
	/** Generation a re-created doc starts at, set by `resetLineage` after the
	 *  old doc's data is cleared, consumed once the new doc persisted it. */
	private readonly forcedGen = new Map<string, number>();
	/** Notes whose old-lineage doc is being cleared (`resetLineage`). No entry
	 *  may open on the store while its database is being deleted. */
	private readonly resetting = new Set<string>();
	private connected = false;
	/** note_ids with an OPEN room — those advertising syncStep1 (the down-sync
	 *  pull). Only enroll/startSync adds; a cold SEND or fan-out RECEIVE never
	 *  does. Mirrors the old CrdtEnrollment.enrolled set; exposed via `enrolled`
	 *  so the e2e introspection (get_enrolled_note_ids) reads it unchanged. */
	private readonly enrolledIds = new Set<string>();
	/** Room opens since the last report, by the caller that asked (#658). */
	private readonly roomOpens = new Map<string, number>();
	private roomOpensUnreported = 0;

	/** Notes with local edits past the server-acked mark (#658), PERSISTED in
	 *  `resendStore` so an unloaded doc or a restart keeps them. Added by a
	 *  local edit; removed only when the acked mark covers the doc (a receipt,
	 *  or the stored mark on hydration) or the note is deleted. Keyed by
	 *  note_id, which a rename does not change. */
	private readonly resendIds: Set<string>;
	/** Fixed at construction, like the acked mark's key: scoped to the server +
	 *  vault, so a relink or vault switch never inherits another's list. */
	private readonly resendKey: string;
	/** The list changed and is not yet stored; written on the acked mark's
	 *  debounce, so a bulk edit is one write, not one per note. */
	private resendTimer: number | null = null;

	constructor(private readonly opts: ProviderRegistryOpts) {
		// `||`: an empty scope (vault not set yet) must not share one key.
		const scope = opts.ackScope?.() || opts.dbPrefix || "";
		this.resendKey = `engram-crdt-resend/${scope}`;
		const stored = opts.resendStore?.load(this.resendKey);
		this.resendIds = new Set(
			Array.isArray(stored)
				? stored.filter((id): id is string => typeof id === "string")
				: [],
		);
	}

	private trackResend(noteId: string, pending: boolean): void {
		if (pending === this.resendIds.has(noteId)) return;
		if (pending) this.resendIds.add(noteId);
		else {
			this.resendIds.delete(noteId);
			this.markLocal(noteId); // confirmed only now: the server can have it that late
		}
		if (this.resendTimer !== null || !this.opts.resendStore) return;
		this.resendTimer = window.setTimeout(() => this.flushResendIds(), ACKED_PERSIST_MS);
	}

	private flushResendIds(): void {
		if (this.resendTimer === null) return;
		window.clearTimeout(this.resendTimer);
		this.resendTimer = null;
		this.opts.resendStore?.save(this.resendKey, [...this.resendIds]);
	}

	/** Drop a resend entry that can no longer be delivered: its id maps to no
	 *  path any more (deleted, or out of sync scope). */
	forgetResend(noteId: string): void {
		if (!this.entries.has(noteId)) this.trackResend(noteId, false);
	}

	/** The set of note_ids holding an open CRDT room (STEP1-advertised). Read by
	 *  the e2e `get_enrolled_note_ids` helper — a note absent here is room-free. */
	get enrolled(): Set<string> {
		return this.enrolledIds;
	}

	/** Resident docs by note_id. `.has(id)` is the e2e `is_crdt_doc_resident`
	 *  probe; the persistent-doc model never frees an entry on reconnect, so this
	 *  only drops on a true delete/rename (removeDoc) or unload (destroyAll). */
	get docs(): Map<string, Entry> {
		return this.entries;
	}

	/** note_ids tombstoned by removeDoc. Exposed for the invariant checker, which
	 *  asserts a removed note holds neither a resident doc nor an open room. */
	get removedIds(): ReadonlySet<string> {
		return this.removed;
	}

	/** Wire key == note_id (matches the backend's bare-UUID crdt_msg). */
	docId(noteId: string): string {
		return noteId;
	}

	private storeName(noteId: string): string {
		return this.opts.dbPrefix ? `${this.opts.dbPrefix}/${noteId}` : noteId;
	}

	private project(e: Entry): string {
		return projectKind(e.doc, e.kind);
	}

	/** Liveness: a tombstoned note is dead until the server brings the same id
	 *  back (`revive`) or the stack is torn down (destroyAll). */
	private assertAlive(noteId: string): void {
		if (this.removed.has(noteId) || this.resetting.has(noteId))
			throw new NoteDestroyedError(noteId);
	}

	/** Ingest ONLY the frontmatter of a disk read into `noteId`'s doc.
	 *
	 *  The live-bound path (#483 defect 1, outbound half). `sync.ts` skips the
	 *  disk-driven CRDT route entirely while a note is open, so the binding owns
	 *  the body — and the binding drops frontmatter keystrokes, so frontmatter
	 *  typed into an open note reached the doc by no route at all.
	 *
	 *  Awaits `entry()`, never `ensureEntrySync`: writing into a doc that has not
	 *  finished its IndexedDB replay mints ops on an empty doc and forks the
	 *  lineage, which is the trap the pre-handshake seed gate exists for.
	 *
	 *  `from`: the properties the file had before this save (`knownProperties`). */
	async ingestFrontmatter(
		noteId: string,
		content: string,
		from: FileProperties | null = null,
	): Promise<void> {
		const e = await this.entry(noteId);
		if (this.awaitsServerState(noteId)) return; // the binding's load resolves it
		// Saved under the write of another device's change to the properties.
		if (e.replacedFm !== undefined && splitFrontmatter(content).fmBlock === e.replacedFm)
			return;
		const fmBlock = splitFrontmatter(toLf(content)).fmBlock ?? "";
		const stale = e.overwritten.staleIn(fmBlock);
		const unseen = e.overwritten.names();
		// The flush's own write is seen here too, and says nothing about the editor.
		if (e.pendingFlush === null && !sameFrontmatterMeaning(fmBlock, e.lastFlushedFm))
			e.overwritten.shows(fmBlock);
		this.startEarlyEdit(noteId, e, true);
		const behind = this.keepUnseen(noteId, e, unseen, () =>
			seedFrontmatterInto(e.doc, content, from, stale),
		);
		this.noteSaved(noteId, e, fmBlock, from);
		if (!behind) return;
		// The file has the old values now: write the doc's.
		e.lastFlushedFm = fmBlock;
		this.queueFlush(noteId, e);
	}

	/** An open editor saved `block`: what the next save is compared with, also
	 *  after a restart. */
	private noteSaved(noteId: string, e: Entry, block: string, from: FileProperties | null): void {
		const known = this.knownProperties(noteId);
		if (known?.block === block && !known.partial) return;
		const partial = parseFrontmatterBlock(block).kind === "degraded";
		const read = partial ? (readableBlock(from?.block ?? "", block) ?? "") : block;
		const saved = { block: read, partial };
		if (known?.block === read && known.partial === partial) return;
		e.savedFm = saved;
		this.persistMergeBase(noteId, e);
	}

	/** The properties the file had at the last baseline or save, for the next save's
	 *  `ingestFrontmatter`. Take it before that save is recorded as the baseline.
	 *  Null when they are not known. */
	knownProperties(noteId: string): FileProperties | null {
		const e = this.entries.get(noteId);
		if (!e) return null;
		if (e.savedFm) return e.savedFm;
		const { mergeBase, readFm } = e;
		const inFile = mergeBase ? splitFrontmatter(toLf(mergeBase)).fmBlock : null;
		if (readFm !== undefined)
			return { block: readFm ?? "", partial: inFile !== null && inFile !== readFm };
		return mergeBase ? { block: inFile ?? "", partial: false } : null;
	}

	/** The note's open editor has this text now, by a load of the file or a change
	 *  that is not typing. `before`: what it had. When that is a merge of the file, it
	 *  can take away a value that was typed and not saved: that goes to a copy. */
	editorShows(noteId: string, text: string, before?: string): void {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || e.kind !== "note") return;
		const [was, block] = [before, text].map((t) =>
			t === undefined ? null : (splitFrontmatter(toLf(t)).fmBlock ?? ""),
		) as [string | null, string];
		if (e.overwritten.took(was, block, shownProperties(e.doc)) && before !== undefined)
			this.holdText(noteId, before);
		if (this.knownProperties(noteId) === null) e.shownFm ??= block;
	}

	/** The user types in the note's open editor, which had the text `shown`. */
	editorTypes(noteId: string, shown: () => string): void {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || e.kind !== "note") return;
		const block = () => splitFrontmatter(toLf(shown())).fmBlock ?? "";
		e.overwritten.typedOver(block, e.lastFlushedFm ?? "");
	}

	/** See `Entry.remoteEdits`. */
	remotelyEdited(noteId: string): ReadonlySet<string> | undefined {
		return this.entries.get(noteId)?.remoteEdits;
	}

	/** True while `noteId`'s doc must accept no local input: the server holds
	 *  the note but this device has none of its history (catch-up wrote the body
	 *  to disk, never to the doc). Any write now mints a rival lineage that the
	 *  server unions with its own copy, doubling the body. Relay's System
	 *  Invariant #3 is the same rule: consult the server before merging.
	 *
	 *  Ends the moment the server's state lands in the doc, by any route (room
	 *  handshake, `crdt_doc_state`, fan-out). Not resident or not yet hydrated
	 *  reads false: callers check after `entry()`/`ready`. */
	awaitsServerState(noteId: string): boolean {
		const e = this.entries.get(noteId);
		if (!e || e.serverEmpty || !this.opts.serverHolds?.(noteId)) return false;
		return this.retypeOpen(e) || !docHasAnyHistory(e.doc, e.kind);
	}

	private isOfKind(noteId: string, e: Entry): boolean {
		return (this.opts.docKind?.(noteId) ?? e.kind) === e.kind;
	}

	private readonly settledCount = new Map<string, number>();

	/** How often this note's retype was settled: a text read across one can be from
	 *  before it. */
	retypesSettled(noteId: string): number {
		return this.settledCount.get(noteId) ?? 0;
	}

	private retypeOpen(e: Entry): boolean {
		return e.settledKind !== undefined && e.settledKind !== e.kind;
	}

	/** Does the note's doc wait for the server's state from after a rename to another
	 *  type? The server writes the text into the half of the new type then, so a
	 *  local edit put there first would have it twice. */
	awaitsRetype(noteId: string): boolean {
		const e = this.entries.get(noteId);
		return !!e && this.retypeOpen(e) && this.opts.serverHolds?.(noteId) === true;
	}

	/** The server's state from after the rename is in, with no text in the new type. */
	retypedWithoutText(noteId: string): boolean {
		const e = this.entries.get(noteId);
		return !!e?.serverEmpty && e.settledKind === e.kind && !docHasAnyHistory(e.doc, e.kind);
	}

	/** The next state applied was asked for after the server did the rename, so it
	 *  ends the wait also without the server's mark (a server without Engram#3500). */
	expectRetyped(noteId: string): void {
		const e = this.entries.get(noteId);
		if (e) e.stateIsNew = true;
	}

	/** Server state came in: is it the one a rename to another type waits for? */
	private settleRetype(noteId: string, e: Entry): void {
		if (!this.retypeOpen(e)) return;
		const marked = markedAs(e.doc, e.kind) && markId(e.doc) !== e.settledMark;
		if (!marked && !e.stateIsNew) return;
		e.stateIsNew = false;
		this.settledCount.set(noteId, this.retypesSettled(noteId) + 1);
		e.settledKind = e.kind;
		e.settledMark = markId(e.doc);
		this.persistMergeBase(noteId, e);
		if (!docHasAnyHistory(e.doc, e.kind)) {
			e.oldTypeOnly = true;
			this.queueFlush(noteId, e);
			this.releaseLoadGate(e);
			this.opts.onAwaitingServer?.(noteId); // an edit that waited goes on
			return;
		}
		e.hadHistory = true;
		e.firstLoadOpen = true; // the file may hold an edit that waited
		e.editorBase = e.fileBase ?? null;
		this.queueFlush(noteId, e);
		this.wakeGateWaiters(e);
	}

	/** What another device added to the note's old type before the rename can be there
	 *  only: kept in a copy when the file never had it. */
	private async keepOldType(noteId: string, e: Entry): Promise<void> {
		const text = projectKind(e.doc, otherKind(e.kind));
		const ours = text === e.typedText || e.fileBase == null || sameEither(e.fileBase, text);
		if (!ours)
			if ((await this.opts.onMergeConflict?.(noteId, text)) !== true)
				throw new Error("no copy for the text of the note's old type");
		e.oldTypeOnly = false;
	}

	/** What the file's text `disk` may be merged from into the doc that `awaitsRetype`
	 *  waited for, whose text is `server`. `late`: it has an edit the server's rename
	 *  missed, also when it is recorded as synced. Null: an ordinary load.
	 *
	 *  A base is a text the file had: what `server` has more is another device's, and
	 *  must not read as deleted here. */
	retypeBase(
		noteId: string,
		server: string,
		disk: string,
		editor = false,
	): { late: boolean; base: string | null } | null {
		const e = this.entries.get(noteId);
		if (!e || e.settledKind === undefined) return null;
		// The write for an open editor is nothing but its own save: it asks later.
		if (!e.firstLoadOpen && !(editor && e.editorBase !== undefined)) return null;
		const fileBase = e.fileBase ?? (editor ? e.editorBase : null) ?? null;
		const had = [fileBase, ...(this.localEdits.get(noteId)?.before ?? [])];
		// Without the mark the server did not convert: this half is from before.
		const late =
			(e.lateEdit === true || !markedAs(e.doc, e.kind)) &&
			differingOldHalf(e.doc, e.kind) !== null &&
			!(e.kind === "note" && holdsAllOf(toLf(server), toLf(disk)));
		if (had.some((text) => text !== null && sameEither(text, server)))
			return { late, base: server };
		return { late, base: late || e.kind === "canvas" ? null : fileBase };
	}

	/** True while the loaded doc is known to have lost its last writes and no
	 *  server state has come in since. Disk may hold remote text the doc lost:
	 *  merged now, it goes out as a new local edit beside the server's own copy
	 *  of it. So a disk edit waits, as for an empty doc (`awaitsServerState`). */
	awaitsLostText(noteId: string): boolean {
		if (this.awaitsRetype(noteId)) return true;
		const e = this.entries.get(noteId);
		if (!e?.heldLost || e.hadHistory || e.serverEmpty) return false;
		return this.opts.serverHolds?.(noteId) === true;
	}

	/** The doc as it loaded without its last writes: what disk was made from,
	 *  so the base for merging disk with the server's text. Null otherwise. */
	lostTextBase(noteId: string): string | null {
		const e = this.entries.get(noteId);
		return e?.heldLost && !e.agreedSinceLoad ? e.mergeBase : null;
	}

	/** The loaded server state `update` carries no lineage: open the gate so
	 *  the held edit seeds. False (gate stays shut) when it does carry one. */
	async openLoadGate(noteId: string, update: Uint8Array): Promise<boolean> {
		if (Y.decodeUpdate(update).structs.length > 0) return false;
		const e = await this.entry(noteId);
		this.settleRetype(noteId, e); // a row with no CRDT state answers that wait too
		this.releaseLoadGate(e);
		return true;
	}

	/** The server's state is known to hold nothing (a struct-less
	 *  `crdt_doc_state`, or a room's first syncStep2 that left the doc with no
	 *  history): open the gate and fire the waiting bindings, once. */
	private releaseLoadGate(e: Entry): void {
		e.serverEmpty = true;
		this.wakeGateWaiters(e);
	}

	private wakeGateWaiters(e: Entry): void {
		const waiters = [...e.gateWaiters];
		e.gateWaiters.clear();
		for (const w of waiters) w();
	}

	/** Run `cb` once when `openLoadGate` opens `noteId`'s gate (the open
	 *  editor's way out of waiting for a seed that will never come). Returns
	 *  the unsubscribe. A no-op when the doc is not resident. */
	onLoadGateOpen(noteId: string, cb: () => void): () => void {
		const e = this.entries.get(noteId);
		if (!e) return () => {};
		e.gateWaiters.add(cb);
		return () => e.gateWaiters.delete(cb);
	}

	private async entry(noteId: string): Promise<Entry> {
		const e = this.ensureEntrySync(noteId);
		// Guarded, not a bare await: a removeDoc landing DURING IndexedDB
		// hydration abandons this continuation immediately (rejects with
		// NoteDestroyedError) instead of resuming to hand back a dead entry.
		try {
			await e.lifetime.guard(e.ready);
		} catch (err) {
			if (!(err instanceof DocReopenedError)) throw err;
			return this.entry(noteId);
		}
		// Renamed to another type meanwhile.
		return this.isOfKind(noteId, e) ? e : this.entry(noteId);
	}

	/** Synchronously get-or-create the resident entry WITHOUT awaiting IndexedDB
	 *  hydration. The Y.Doc + Y.Text exist immediately (empty until hydrated);
	 *  `entry.ready` resolves once hydration completes and the provider activates.
	 *  Lets the live-editor ViewPlugin bind instantly and paint as the doc loads. */
	private ensureEntrySync(noteId: string): Entry {
		const cached = this.entries.get(noteId);
		if (cached && this.isOfKind(noteId, cached)) {
			cached.shared = true;
			return cached;
		}
		// The contract: a destroyed doc is not
		// re-creatable — touching it throws — until a sequenced server row newer
		// than its delete revives the id (`revive`, a restore keeps the id). This is the ONE choke point where a
		// doc comes into existence, so refusing here makes "a deleted note's room
		// silently rebuilt by a late frame" unrepresentable, rather than something
		// each inbound path has to remember to guard.
		this.assertAlive(noteId);
		// The note was renamed to another type: closed, and opened again in that one.
		const enrolled = this.enrolledIds.has(noteId);
		if (cached) void this.destroy(noteId, false, new DocReopenedError(noteId));
		const doc = new Y.Doc();
		const persistence = new IndexeddbPersistence(this.storeName(noteId), doc);
		this.guardStore(noteId, doc, persistence);
		const kind = this.opts.docKind?.(noteId) ?? "note";
		const text = doc.getText(CONTENT_KEY);
		const provider = new NoteProvider(doc, {
			// Start MUTED until IndexedDB replay finishes (activate() below): the
			// replayed persisted state must NOT be re-broadcast as a fresh local edit
			// (it forks the lineage → non-converging storm → the file-switch wedge).
			// syncStep1 on connect advertises the hydrated state instead.
			deferActivation: true,
			// The registry owns NO gate of its own. The create-before-edit gate lives
			// in exactly ONE place — the `send` closure in wiring.ts, which is what
			// production runs and what tests/crdt/wiring.test.ts pins. A duplicate
			// here could silently drift from the shipped one (it did: the suite
			// exercised only the duplicate, so #1130 could regress green).
			// The frame is this doc's bytes, so it carries this doc's generation.
			send: (frame, kind, era) =>
				this.opts.send(noteId, frame, kind, entry.gen, () => {
					if (kind === "op") this.opStored(noteId, entry, era);
				}),
			// Taken when the edit is made: a frame held back past a full-state ack
			// was covered by that ack and must not count for newer edits.
			era: () => entry.confirmEra,

			onSynced: () => {
				this.opts.onSynced?.(noteId);
				// A first syncStep2 that left the doc empty = the server's "genuinely
				// empty note" signal (materialize off the handshake, #547).
				if (this.awaitsRetype(noteId)) this.opts.onAwaitingServer?.(noteId);
				else if (text.length === 0) {
					// The same proof opens the load gate for an open editor waiting
					// on a seed that will never come (the room's only loader).
					if (this.awaitsServerState(noteId)) this.releaseLoadGate(entry);
					this.opts.onEmptyStep2?.(noteId);
				}
			},
		});
		persistence.on("error", (err: unknown) => this.opts.onPersistError?.(noteId, err));
		const entry: Entry = {
			doc,
			gen: this.forcedGen.get(noteId) ?? 0,
			provider,
			persistence,
			text,
			kind,
			ready: Promise.resolve(),
			loaded: false,
			remoteSeq: 0,
			lastFlushedFm: null,
			replacedFm: undefined,
			overwritten: new OverwrittenProperties(),
			remoteEdits: new Set(),
			localHead: null,
			localHeadAt: 0,
			localDirty: false,
			mergeBase: null,
			baseMark: undefined,
			mergeBaseTouched: false,
			mergeBaseCleared: false,
			mergeBaseInvalid: false,
			mergeBaseLoaded: false,
			held: null,
			heldLost: false,
			agreedSinceLoad: false,
			hiddenAtLoad: new Set(),
			mergeBaseWrite: null,
			earlyEditWrite: null,
			pendingFlush: null,
			flushWaiting: false,
			firstLoadOpen: false,
			flushHungLogged: false,
			lifetime: new Lifetime(),
			hadHistory: false,
			filledByServer: false,
			gateWaiters: new Set(),
			localSinceAck: true,
			opsSinceConfirm: 1,
			opsStored: 0,
			opsWithoutFrame: 1,
			settleAsked: false,
			confirmEra: 0,
			ackedIsDoc: false,
			ackedDirty: false,
			ackedTimer: null,
			ackedKey: this.ackedKey(),
		};
		const notTyped = new Set<unknown>([provider, persistence, REMOTE, DISK]);
		// Before a LOCAL change moves the doc past a lazily held mark, pin the
		// mark to the state it described.
		doc.on("beforeTransaction", (tr: Y.Transaction) => {
			// Typing: the note may be closed, and its doc freed, before the server's
			// news is here (#1002).
			if (tr.origin && !notTyped.has(tr.origin)) this.startEarlyEdit(noteId, entry, true);
			if (entry.localDirty && (tr.origin === provider || tr.origin === REMOTE)) {
				entry.localDirty = false;
				entry.localHead = kind === "note" ? fnv1a(this.project(entry)) : null;
				entry.localHeadAt = Date.now();
			}
			if (!entry.ackedIsDoc || tr.origin === provider || tr.origin === REMOTE) return;
			entry.deliveredReceipt = snapshotOf(doc);
			entry.ackedIsDoc = false;
		});
		if (kind === "note") {
			doc.getMap<string>(FRONTMATTER_KEY).observe((event, tr) => {
				if (tr.origin !== provider && tr.origin !== REMOTE) return;
				for (const [key, change] of event.changes.keys) {
					const now = event.target.get(key);
					if (change.action === "update" && now !== undefined)
						if (isValueEdit(change.oldValue as string, now))
							entry.remoteEdits = new Set([...entry.remoteEdits, key]);
				}
			});
		}
		// Disk-flush listener: a REMOTE merge (origin === provider from
		// readSyncMessage, or REMOTE from applyRemoteUpdate) writes back to disk.
		// Local edits (editor/default origin) and IndexedDB replay do NOT flush.
		doc.on("update", (_u: Uint8Array, origin: unknown) => {
			if (!entry.lifetime.active) return; // deleted mid-flight — never flush a dead doc
			const firstLoad = !entry.hadHistory && docHasAnyHistory(doc, kind);
			if (firstLoad) entry.hadHistory = true;
			if (origin !== provider && origin !== REMOTE) {
				if (firstLoad && origin !== persistence && origin !== DISK) entry.typedFirst = true;
				entry.localSinceAck = true;
				if (origin !== persistence) {
					this.earlyEdits.add(noteId, _u);
					this.markLocal(noteId);
				}
				// Not the IndexedDB replay: loadAcked decides that one against the mark.
				if (origin !== persistence) {
					entry.opsSinceConfirm += 1;
					this.trackResend(noteId, true);
					this.opts.onConfirmed?.(noteId, false);
					if (origin !== DISK) entry.localDirty = true;
				}
				return;
			}
			this.earlyEdits.took(noteId, _u);
			this.settleRetype(noteId, entry);
			// A first load can bring a doc that is already damaged. If it is a
			// delete that raced an edit instead, a file that still has the key
			// brings it back: once, and nothing is lost.
			if (firstLoad && kind === "note") entry.hiddenAtLoad = hiddenKeys(doc);
			// The server sent this, so the merged doc is still all server state
			// when nothing local was outstanding before it.
			if (!entry.localSinceAck && entry.lifetime.active) {
				entry.ackedIsDoc = true;
				entry.deliveredReceipt = undefined;
				this.markAckedDirty(noteId, entry);
			}
			entry.remoteSeq += 1;
			if (firstLoad) entry.firstLoadOpen = true;
			if (firstLoad || entry.typedFirst) this.markFilledByServer(noteId, entry);
			entry.typedFirst = false;
			this.queueFlush(noteId, entry);
		});
		entry.ready = persistence.whenSynced.then(async () => {
			// The generation first: the provider's first frame carries it.
			await this.loadGeneration(noteId, entry);
			if (kind === "note") entry.hiddenAtLoad = hiddenKeys(doc);
			// IndexedDB replay is done: the doc holds the persisted state and the
			// replay updates were dropped (provider was muted). NOW start broadcasting
			// local edits, then connect — setConnected sends syncStep1 (the state
			// vector of the hydrated doc), so the server returns only the diff.
			provider.activate();
			if (this.connected) provider.setConnected(true);
			// The base first: a confirmation asks what the loaded doc holds.
			await this.loadMergeBase(noteId, entry);
			if (this.awaitsRetype(noteId)) this.opts.onAwaitingServer?.(noteId);
			await this.loadAcked(noteId, entry);
			await this.loadEarlyEdit(noteId, entry);
			entry.loaded = true;
			if (entry.lifetime.active) this.opts.onLoaded?.(noteId);
		});
		this.entries.set(noteId, entry);
		if (cached) this.carryOver(noteId, cached, entry, enrolled);
		return entry;
	}

	/** What an entry keeps when its doc is opened again in another type. */
	private carryOver(noteId: string, from: Entry, to: Entry, enrolled: boolean): void {
		to.shared = true;
		to.settledKind = from.settledKind ?? from.kind;
		to.settledMark = from.settledMark ?? from.loadedMark;
		to.lateEdit = from.lateEdit === true || this.editedLately(noteId);
		const text = projectKind(from.doc, from.kind);
		if (from.localDirty ? !from.pendingFlush : from.localHead === fnv1a(text))
			to.typedText = text;
		if (from.loaded)
			to.fileBase = this.retypeOpen(from) ? from.fileBase : this.fileBaseOf(from, from.kind);
		// Typed before its stored state was in: nothing has stored that yet.
		else if (from.doc.store.clients.size > 0)
			Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc));
		if (enrolled) this.enroll(noteId, "retyped");
	}

	/** The text the file had when it last agreed with the doc's half of type `kind`, or
	 *  null when nothing shows that. */
	private fileBaseOf(e: Entry, kind: DocKind): string | null {
		if (e.heldLost || e.mergeBaseInvalid) return null;
		if (kind === "note" && e.mergeBase !== null) return e.mergeBase;
		const text = projectKind(e.doc, kind);
		const { held } = e;
		if (!held) return null;
		if (held.hash === fnv1a(text)) return text;
		return this.isAsHeld(e) ? text : null;
	}

	/** The last local change of each note changed within `LATE_EDIT_MS`, and the texts
	 *  its file edits were made on: a doc is freed when its edit is confirmed. Oldest
	 *  first. */
	private readonly localEdits = new Map<string, { at: number; before: string[] }>();
	private localEditsTimer: number | null = null;

	/** A file edit is about to go into the doc, made on `text`. */
	private noteBefore(noteId: string, text: string): void {
		const known = this.localEdits.get(noteId)?.before ?? [];
		this.markLocal(noteId, known.includes(text) ? known : [...known, text].slice(-MAX_BEFORE));
	}

	private markLocal(noteId: string, before = this.localEdits.get(noteId)?.before ?? []): void {
		this.localEdits.delete(noteId);
		this.localEdits.set(noteId, { at: Date.now(), before });
		this.sweepLocalEdits();
	}

	/** Frees the texts of old edits, also when no edit follows them. */
	private sweepLocalEdits(): void {
		const now = Date.now();
		for (const [id, { at }] of this.localEdits) {
			if (now - at < LATE_EDIT_MS) break;
			this.localEdits.delete(id);
		}
		if (this.localEdits.size === 0 || this.localEditsTimer !== null) return;
		this.localEditsTimer = window.setTimeout(() => {
			this.localEditsTimer = null;
			this.sweepLocalEdits();
		}, LATE_EDIT_MS);
	}

	private editedLately(noteId: string): boolean {
		const at = this.localEdits.get(noteId)?.at;
		return this.needsResend(noteId) || (at !== undefined && Date.now() - at < LATE_EDIT_MS);
	}

	/** The note may have been renamed to another type elsewhere: open its doc in that one
	 *  now when it is in use, or when an edit made here can have missed the rename.
	 *  Any other is opened so when it is next used. */
	followKind(noteId: string, retyped: boolean): void {
		const e = this.entries.get(noteId);
		const kind = this.opts.docKind?.(noteId);
		if (this.removed.has(noteId) || kind === undefined || e?.kind === kind) return;
		if (!e && !(retyped && this.editedLately(noteId))) return;
		void this.entry(noteId).catch(() => undefined);
	}

	/** The store listens to the doc before this registry and the provider do. With
	 *  its database closed under it (storage cleared, or iOS drops the connection)
	 *  it throws, and Yjs then tells no one else: the edit was neither sent nor
	 *  marked as unsent, and the next start took the file's text for synced. */
	private guardStore(noteId: string, doc: Y.Doc, persistence: IndexeddbPersistence): void {
		const store = persistence._storeUpdate;
		doc.off("update", store);
		persistence._storeUpdate = (update: Uint8Array, origin: unknown) => {
			try {
				store(update, origin);
			} catch (err) {
				this.opts.onPersistError?.(noteId, err);
			}
		};
		doc.on("update", persistence._storeUpdate);
	}

	/** Write the doc to disk after a remote merge: one flush at a time, in order,
	 *  each projecting afresh, so the text the doc held last is the one disk
	 *  holds last (#804). A failed flush never blocks the next.
	 *
	 *  A disk call that never settles counts as failed after `DISK_LIMIT_MS`.
	 *  If it lands after all, it may have put an older text over a newer one, so
	 *  the doc is flushed once more behind it. */
	private queueFlush(noteId: string, entry: Entry): void {
		const write = async (): Promise<void> => {
			// Closed while it waited its turn. Deleted: nothing to write. Unloaded:
			// disk is behind the doc, so it must not count as written.
			if (this.removed.has(noteId)) return;
			if (!entry.lifetime.active) throw new NoteDestroyedError(noteId);
			// Its text in this type is not in yet, or is no board: the file keeps its own.
			if (this.retypeOpen(entry) && this.opts.serverHolds?.(noteId)) return;
			if (entry.oldTypeOnly) await this.keepOldType(noteId, entry);
			const isText =
				entry.kind === "canvas" && markedAs(entry.doc, "canvas") && boardIsText(entry.doc);
			if (isText || neverFilled(entry.doc, entry.kind)) {
				// Text that is no board stays out of the file.
				if (isText) await this.keepOldType(noteId, entry);
				entry.fileBase = undefined;
				entry.firstLoadOpen = false;
				this.persistMergeBase(noteId, entry);
				return;
			}
			const projected = this.project(entry);
			// Before the file is written: it may be the only place that text is.
			const mine = this.earlyEdits.mixed(noteId);
			if (mine !== null) {
				if ((await this.opts.onMergeConflict?.(noteId, projectNoteDoc(mine))) !== true) {
					this.flushUntilCopied(noteId, entry);
					throw new Error(`no copy for the mixed-up edit of ${noteId}`);
				}
				this.earlyEdits.drop(noteId);
				return write(); // the doc may have moved on meanwhile
			}
			// Nothing else is on its way: later changes are made knowing the edit.
			if (!this.awaitsNews(noteId)) this.earlyEdits.drop(noteId);
			// Compare the BLOCK against what the last flush projected, not against
			// the editor. The editor is the wrong oracle: in Live Preview the CM
			// document is body-only, so it never carries a fence, and comparing
			// against it reported "frontmatter differs" for EVERY note that has
			// any, turning the bound-path nudge into a direct write under a live
			// editor on Obsidian's default mode.
			const fmBlock = splitFrontmatter(projected).fmBlock;
			const fmChanged = fmBlock !== entry.lastFlushedFm;
			const before = entry.mergeBase ?? null;
			const replaced = before ? splitFrontmatter(before).fmBlock : entry.lastFlushedFm;
			entry.replacedFm = fmChanged ? replaced : undefined;
			if (fmChanged) {
				const old = this.knownProperties(noteId)?.block ?? entry.shownFm;
				if (this.opts.isOpen?.(noteId) !== true) entry.overwritten.clear();
				else if (old !== undefined) entry.overwritten.wrote(old, fmBlock ?? "");
			}
			const shownFm = entry.lastFlushedFm;
			entry.lastFlushedFm = fmBlock;
			// Still open when the first load's own flush failed or hung: disk may
			// hold the input it was resolving, so this one resolves it too.
			const firstLoad = entry.firstLoadOpen;
			const edits = entry.remoteEdits;
			let landed = false;
			try {
				landed =
					(await this.opts.onFlushToDisk(noteId, projected, fmChanged, firstLoad)) !==
					false;
			} finally {
				entry.replacedFm = undefined;
				entry.flushOwed = !landed;
				// The file has the old block still. Else the next write of an open note is
				// left to its editor, whose save puts that one back.
				if (!landed && entry.lastFlushedFm === fmBlock) entry.lastFlushedFm = shownFm;
			}
			if (!landed) throw new Error(`flushFromCrdt write failure for ${noteId}`);
			entry.firstLoadOpen = false;
			if (entry.fileBase !== undefined && !this.retypeOpen(entry)) {
				entry.fileBase = undefined;
				this.persistMergeBase(noteId, entry);
			}
			// Not one that came in during the write: its own flush follows.
			if (entry.remoteEdits === edits) entry.remoteEdits = new Set();
		};
		const limited = async (): Promise<void> => {
			const writing = write();
			let settled = false;
			const done = writing
				.catch(() => undefined)
				.then(() => {
					settled = true;
				});
			try {
				await withTimeout(writing, this.opts.flushLimitMs ?? DISK_LIMIT_MS);
			} catch (err) {
				if (!settled && err instanceof RequestTimeoutError) {
					if (!entry.flushHungLogged) {
						entry.flushHungLogged = true;
						rlog().warn(
							"crdt",
							`disk write for ${noteId} still running at its limit; later writes go on`,
						);
					}
					void done.then(() => {
						if (entry.lifetime.active) this.queueFlush(noteId, entry);
					});
				}
				throw err;
			}
		};
		// One running, one waiting: the waiting write projects when it starts, so
		// it covers every update that arrives before then.
		if (entry.flushWaiting) return;
		const prior = entry.pendingFlush;
		if (prior) entry.flushWaiting = true;
		const flush = prior
			? prior
					.catch(() => undefined)
					.then(() => {
						entry.flushWaiting = false;
						return limited();
					})
			: limited();
		entry.pendingFlush = flush;
		// Clear pendingFlush once it SETTLES (success or failure) so it only ever
		// reflects an in-flight flush. The room path (readSyncMessage) has no
		// applyRemoteUpdate caller to consume it, so without this a single
		// rejected room-path flush would stay pending forever and poison every
		// later applyLocalEdit's stale-snapshot guard (test_83 poison case).
		// Guarded by identity so a newer flush wins.
		void flush
			.catch(() => undefined)
			.finally(() => {
				if (entry.pendingFlush === flush) entry.pendingFlush = null;
			});
	}

	/** Write the doc to the file once more: its last write failed. Rejects when this
	 *  one does too. */
	async flushAgain(noteId: string): Promise<void> {
		if (this.removed.has(noteId)) return;
		const entry = await this.entry(noteId);
		this.queueFlush(noteId, entry);
		await entry.pendingFlush;
	}

	/** The copy of a mixed-up edit failed, so nothing was written. The next change may
	 *  never come: flush again until the copy is there. */
	private flushUntilCopied(noteId: string, entry: Entry): void {
		if (entry.awaitsCopy) return;
		entry.awaitsCopy = true;
		retryUntilKept(async () => {
			if (entry.lifetime.active && this.earlyEdits.has(noteId)) {
				this.queueFlush(noteId, entry);
				await entry.pendingFlush;
			}
			entry.awaitsCopy = false;
			return true;
		});
	}

	/** Sync handle for the live-editor ViewPlugin: the resident Y.Text now (empty
	 *  until hydrated) + a ready promise that resolves after IndexedDB hydration.
	 *  The editor binds immediately and the doc paints in as it loads — the async
	 *  model, where the open never blocks on the doc. */
	residentText(noteId: string): { text: Y.Text; ready: Promise<void> } {
		const e = this.ensureEntrySync(noteId);
		return { text: e.text, ready: e.ready };
	}

	// --- Doc access (editor + sync engine) --------------------------------------

	async getDoc(noteId: string): Promise<Y.Doc> {
		return (await this.entry(noteId)).doc;
	}

	/** Note body as a string (frontmatter excluded) — matches CrdtManager.getText. */
	async getText(noteId: string): Promise<string> {
		return (await this.entry(noteId)).text.toJSON();
	}

	/** Full reconstructed file (frontmatter + body, or canvas JSON). */
	async projectedText(noteId: string): Promise<string> {
		return this.project(await this.entry(noteId));
	}

	/** `projectedText` for an ALREADY-RESIDENT doc, synchronously.
	 *
	 *  Teardown only. `CrdtLiveViews.destroy()` must capture content BEFORE it
	 *  returns, because its caller may destroy the manager immediately after —
	 *  an awaited projection would then run `toJSON()` on a dead doc. Callers
	 *  must gate on `hasDoc(noteId)`: this uses `ensureEntrySync`, which would
	 *  otherwise materialize a fresh EMPTY doc and flush "" over the file. */
	residentProjection(noteId: string): string {
		return this.project(this.ensureEntrySync(noteId));
	}

	async hasHistory(noteId: string): Promise<boolean> {
		const e = await this.entry(noteId);
		return docHasHistory(e.doc, e.kind);
	}

	/** Whole-document (body + frontmatter) history check — see
	 *  `docHasAnyHistory`'s docstring. Only for a raw `Y.applyUpdate` site's own
	 *  history gate (#1409's genesis local-apply); `hasHistory` above stays
	 *  the one every other caller (the `lca` seed-strategy decision) uses. */
	async hasAnyHistory(noteId: string): Promise<boolean> {
		const e = await this.entry(noteId);
		return docHasAnyHistory(e.doc, e.kind);
	}

	/** `hasAnyHistory` that leaves residency exactly as it found it.
	 *
	 *  `entry()` is the choke point where a doc COMES INTO EXISTENCE, and this
	 *  registry has no LRU (see `protect`/`unprotect` below) — a doc is resident
	 *  until an idle hibernate or a delete frees it. That is fine for every
	 *  caller that goes on to USE the doc, and a leak for a caller that only
	 *  wants the predicate: #1409's genesis gate asks this about every note in a
	 *  first sync, so on a large vault the plain `hasAnyHistory` pinned one
	 *  Y.Doc + one open IndexedDB connection PER NOTE and OOM'd the renderer.
	 *
	 *  A doc that was already resident is answered in place and left alone
	 *  (it may be live-bound). One materialized here is torn down with
	 *  `clearData: false`, which frees the doc/provider/IndexedDB handle while
	 *  leaving the persisted bytes untouched — the next `entry()` rehydrates
	 *  the identical state, so this is observationally pure.
	 *
	 *  Someone else asking for it meanwhile (`shared`), such as an editor that
	 *  opens the note, keeps it: freed under an editor, the edit it had just
	 *  taken in was in a doc that nothing read any more (#953). */
	async hasAnyHistoryTransient(noteId: string): Promise<boolean> {
		const wasResident = this.entries.has(noteId);
		const e = await this.entry(noteId);
		// Of either type: a text sent beside it would be there twice.
		const has = docHasAnyHistory(e.doc, "note") || docHasAnyHistory(e.doc, "canvas");
		if (!wasResident && !e.shared) await this.destroy(noteId, false);
		return has;
	}

	hasDoc(noteId: string): boolean {
		return this.entries.has(noteId);
	}

	// --- Local edits (disk → doc) -----------------------------------------------

	/** Ingest disk content into the doc (frontmatter + body). Returns the content
	 *  the doc consumed, or null when NOT consumed (caller's REST path owns it).
	 *  Ports CrdtManager.applyLocalEdit: stale-snapshot guard + adopt-first gate +
	 *  the shared seedContentInto codec. */
	applyLocalEdit(
		noteId: string,
		diskContent: string,
		hasLca?: boolean,
		reread?: () => Promise<string>,
	): Promise<string | null> {
		return this.keepLoaded(noteId, () =>
			this.takeInLocalEdit(noteId, diskContent, hasLca, reread),
		);
	}

	private async takeInLocalEdit(
		noteId: string,
		diskContent: string,
		hasLca?: boolean,
		reread?: () => Promise<string>,
	): Promise<string | null> {
		if (this.removed.has(noteId)) return null; // deleted — don't resurrect
		const e = await this.entry(noteId);
		if (!e.lifetime.active) return null; // destroyed while we awaited hydration
		let content = diskContent;

		// The load gate (`awaitsServerState`). Disk unchanged since sync is no
		// input at all. Anything else is held on disk, unconsumed, while the
		// engine loads the server state and merges it.
		if (this.opts.loadUndecided?.(noteId) && docHasAnyHistory(e.doc, e.kind)) return null;
		if (this.awaitsServerState(noteId) || this.awaitsLostText(noteId)) {
			if (this.opts.isUnchangedSynced?.(noteId, diskContent)) return diskContent;
			this.opts.onAwaitingServer?.(noteId);
			return null;
		}

		// Disk as it IS before the merge-base path (real-Obsidian pairing
		// 40253955588). `diskContent` was read before this resolved: our own flush
		// may still be writing over it, and the LCA branch would merge that
		// pre-flush snapshot against a base that already holds the flush, reading
		// the flushed remote lines as user deletes. A flush that finished while
		// this waited for the doc or the note's lane did the same, so always
		// re-read (#818): wait out any flush, read, and go again if disk (or a new
		// flush) moved meanwhile, up to 3 times.
		if (reread) {
			for (let attempt = 0; attempt < 3; attempt++) {
				const flush = e.pendingFlush;
				if (flush !== null) {
					try {
						await e.lifetime.guard(flush);
					} catch {
						// a failed flush left disk as it was; the re-read still tells us
					}
				}
				let fresh: string;
				try {
					fresh = await e.lifetime.guard(reread());
				} catch {
					return null; // unreadable / cap exceeded / note destroyed
				}
				const moved = fresh !== content;
				content = fresh;
				if (!moved && e.pendingFlush === null) break;
			}
			diskContent = content;
		}

		// The server's text in the note's new type is not in the file yet: this edit was
		// made without it, and what it lacks is not deleted. That write takes it in.
		if (e.firstLoadOpen && e.settledKind !== undefined) {
			this.queueFlush(noteId, e);
			await e.lifetime.guard(e.pendingFlush ?? Promise.resolve()).catch(() => undefined);
			if (!e.lifetime.active || e.firstLoadOpen) return null;
			if (!reread || (await reread()) !== content) return null;
		}

		// LCA path (#357). With a merge base we apply the disk's delta RELATIVE TO
		// THE BASE, so a remote op that landed after the disk read survives by
		// construction. That removes the reason for the retry loop below: there is
		// no stale-snapshot race left to detect, because we are no longer forcing
		// the doc to equal the snapshot.
		//
		// Gated on the doc HAVING history. A history-less doc holds no remote work
		// for the merge to protect, and routing it here would bypass the adopt-first
		// gate below: `mergeDiskOntoDoc` short-circuits base===disk to the doc's own
		// projection, which for a fresh doc is empty — and the caller records
		// fnv1a(returned) as the last-synced baseline, so an empty return poisons
		// isUnchangedSynced for a note that actually has content (#846 doubling).
		//
		// An editor's late save of a buffer the doc already absorbed (see
		// `localHead`) is its own base: the merge keeps the doc.
		//
		// Past its window the same save is a keep-both, never a fast-forward:
		// no timing (a suspended app, a slow disk, a sleeping laptop) may let a
		// stale buffer delete remote work.
		const history = hasLca ?? docHasHistory(e.doc, e.kind);
		// The file's text, not the doc's: that can have more, which would read as deleted.
		const had = history ? this.fileBaseOf(e, e.kind) : null;
		if (had !== null) this.noteBefore(noteId, had);
		const echo = this.takeEditorEcho(e, diskContent);
		// Before any merge: a hidden key the file still has reads as a remote
		// delete there, and the write-back would strip it from the file.
		if (history && e.kind === "note")
			adoptHiddenKeys(e.doc, diskContent, hiddenKeys(e.doc), DISK);
		// First launch after upgrade: no base yet, but disk at the baseline is one.
		if (this.opts.isUnchangedSynced?.(noteId, diskContent))
			this.seedMergeBase(noteId, diskContent);
		if (history && echo === "late" && e.kind === "note") {
			// Disk already equals the doc: nothing to keep twice.
			if (sameNoteMeaning(this.project(e), diskContent)) return diskContent;
			return this.keepBoth(noteId, e, diskContent);
		}
		if (
			history &&
			this.baseIsStale(noteId, e, diskContent) &&
			e.kind === "note" &&
			echo !== "echo"
		) {
			if (sameNoteMeaning(this.project(e), diskContent)) return diskContent;
			return this.keepBoth(noteId, e, diskContent);
		}
		let base = history ? (echo === "echo" ? diskContent : this.diskBaseFor(noteId, e)) : null;
		// The doc took in this very text before, so what it has more is newer: typing
		// that is not saved yet, which a two-way diff would delete (#923).
		const taken = !e.heldLost && e.held?.hash === fnv1a(diskContent);
		if (history && base === null && taken && e.kind === "note") base = diskContent;
		// The server's text came in as the doc's first, while this edit was read
		// from disk (#873): a two-way diff would delete the other device's lines.
		const { baseOfFile } = this.opts;
		if (history && base === null && e.filledByServer && e.kind === "note" && baseOfFile) {
			const now = this.project(e);
			base = baseOfFile(noteId, now);
			// A create whose reply was lost: the file only adds to what the server has,
			// so no line of another device can be deleted by it.
			if (base === null && holdsAllOf(toLf(diskContent), now)) base = now;
			// A file with no text yet has nothing to add, and nothing to keep.
			if (base === null && diskContent.trim() === "") base = diskContent;
			if (base === null && !sameNoteMeaning(now, diskContent))
				return this.keepBoth(noteId, e, diskContent);
		}
		if (base !== null && e.kind === "note") {
			if (this.mergeDiskFrom(noteId, e, base, diskContent)) {
				return this.writeBack(noteId, e, diskContent);
			}
			this.opts.onDirtyMerge?.(noteId);
			return this.keepBoth(noteId, e, diskContent);
		}

		// Stale-snapshot revert guard (e2e test_83): diskContent was read before
		// this resolved; a remote merge in that window is absent from it, and
		// diffing would DELETE the remote ops. Re-read across a doc-stable window.
		// Still the path when no base is recorded yet, the doc is a canvas, or the
		// merge came back dirty.
		if (reread) {
			let stable = false;
			for (let attempt = 0; attempt < 3 && !stable; attempt++) {
				const seq = e.remoteSeq;
				let flushOk = true;
				if (e.pendingFlush) {
					try {
						// Guarded: a removeDoc landing mid-flush abandons this edit
						// instead of resuming to seed a destroyed doc.
						await e.lifetime.guard(e.pendingFlush);
					} catch {
						flushOk = false;
					}
				}
				try {
					// Guarded for the same reason — reread() is caller-supplied disk
					// I/O and is exactly where a delete has time to land.
					content = await e.lifetime.guard(reread());
				} catch {
					// Cap-exceeded / unreadable / note destroyed — REST owns it, and a
					// dead doc must never be diffed against stale disk content.
					return null;
				}
				stable = flushOk && e.remoteSeq === seq;
			}
			if (!stable) return null; // live remote storm — skip the stale diff
		}

		const lca = hasLca ?? docHasHistory(e.doc, e.kind);

		// Adopt-first: history-less doc whose disk bytes == last-synced content has
		// nothing local to preserve; leave it empty and let STEP2 populate it on the
		// server's lineage (avoids the #846 doubling). "Consumed, nothing to push".
		if (!lca && this.opts.isUnchangedSynced?.(noteId, content)) return content;

		// `lca` decides the seed strategy — history vs no history — and getting
		// that wrong is the #846 lineage-doubling class.

		if (e.kind === "canvas") {
			if (!seedCanvasInto(e.doc, content)) return null;
			this.markTakenIn(noteId, content);
			return content;
		}
		this.seedFromDisk(noteId, e, content, lca);
		this.markTakenIn(noteId, content);
		return content;
	}

	/** Merge disk text made from `base` into the doc. False, and nothing done,
	 *  when there is no sure merge (`mergeSure`). */
	private mergeDiskFrom(noteId: string, e: Entry, from: string, disk: string): boolean {
		const base = this.withReadProperties(e, from);
		// The doc re-serialises YAML: when its frontmatter means what the
		// base's does, merge from the base's bytes, so formatting alone is
		// never a doc-side edit that clashes with a disk edit to the block.
		const current = keepDiskFrontmatter(this.project(e), base);
		// diff3, never fuzzy: a conflicting region is re-merged by character
		// and only a true overlap is dirty (see `mergeSure`). All three in LF,
		// the doc's form: a CRLF base reads every line as changed.
		const [b, d, c] = [toLf(base), toLf(disk), toLf(current)];
		const merged = mergeSure(b, d, c);
		if (merged === null) return false;
		this.seedFromDisk(noteId, e, merged, docHasHistory(e.doc, e.kind), base);
		const whole = sameNoteMeaning(this.project(e), merged);
		this.markTakenIn(noteId, disk, whole ? disk : undefined);
		return true;
	}

	/** `base` as the doc took it in: a block with a line it could not read gives way
	 *  to what it could (`readFm`), or the finished property would clash with the
	 *  half-typed one. Not to the doc's own: the file may not have a remote change
	 *  to them yet, and its old value would then read as the user's edit. */
	private withReadProperties(e: Entry, base: string): string {
		if (e.readFm === undefined || !this.refuses(e, base)) return base;
		return withFrontmatter(e.readFm, splitFrontmatter(toLf(base)).body);
	}

	/** Seed disk text into the doc under the DISK origin (see `localHead`). */
	private seedFromDisk(
		noteId: string,
		e: Entry,
		content: string,
		lca: boolean,
		from?: string,
	): void {
		this.startEarlyEdit(noteId, e, false);
		// The last save of an editor that is gone: it never showed these.
		const stale = e.overwritten.staleIn(splitFrontmatter(toLf(content)).fmBlock ?? "");
		const unseen = e.overwritten.names();
		e.overwritten.clear();
		this.keepUnseen(noteId, e, unseen, () =>
			e.doc.transact(() => seedContentInto(e.doc, e.text, content, lca, from, stale), DISK),
		);
	}

	/** The server may have changes this device has not seen: see `EarlyEdits`. */
	private startEarlyEdit(noteId: string, e: Entry, propertiesOnly: boolean): void {
		if (this.awaitsNews(noteId) && e.kind === "note" && docHasAnyHistory(e.doc, e.kind))
			this.earlyEdits.start(noteId, e.doc, propertiesOnly);
	}

	/** Take in a save (`seed`) of an editor that was not showing another device's
	 *  values of `unseen`. One that the save replaces was replaced by a user who did
	 *  not know of it, so the note as it was goes to a conflict copy (#909). */
	private keepUnseen<T>(noteId: string, e: Entry, unseen: string[], seed: () => T): T {
		if (unseen.length === 0) return seed();
		const [was, text] = [shownProperties(e.doc), this.project(e)];
		const done = seed();
		const now = shownProperties(e.doc);
		if (unseen.some((key) => was.has(key) && !sameShown(was.get(key), now.get(key))))
			this.holdText(noteId, text);
		return done;
	}

	private holdText(noteId: string, text: string): void {
		void this.opts
			.holdText?.(noteId, text)
			.catch((err) =>
				rlog().warn("crdt", `conflict copy failed for ${noteId}: ${errMsg(err)}`),
			);
	}

	/** After a merge seeded the doc: if the doc kept work disk lacks (a failed
	 *  or deferred flush, a keep-both), write it to disk, so disk stops holding
	 *  the stale text. Returns what disk holds, which the caller stamps as the
	 *  baseline (and so the merge base). Not written when disk moved since it
	 *  was read (an external write mid-ingest: its own modify ingests it), or
	 *  when the write fails; disk then still holds `diskContent`. */
	private async writeBack(noteId: string, e: Entry, diskContent: string): Promise<string> {
		const docText = this.project(e);
		// Equal by meaning (only YAML formatting differs): disk keeps its bytes.
		if (sameNoteMeaning(docText, diskContent)) return diskContent;
		try {
			// The engine's one guarded write: nothing is written if disk moved
			// since `diskContent` was read, and only the bytes that landed come
			// back (their baseline recorded by the write itself).
			const write = this.opts.writeIfDiskStill?.(noteId, diskContent, docText);
			const written = write ? await e.lifetime.guard(write) : null;
			return written ?? diskContent;
		} catch (err) {
			rlog().warn(
				"crdt",
				`write-back after a disk merge failed for ${noteId}: ${errMsg(err)}`,
			);
			return diskContent;
		}
	}

	/** Keep both sides of a disk edit the doc cannot take: the doc keeps its
	 *  text, and disk's goes to a conflict copy beside the note. With no copy
	 *  (no handler, or the write failed: a file-system error, an unknown path)
	 *  the lines only disk holds are kept IN the doc under a marker, so the
	 *  fallback never reverts either side. Refusing the ingest instead would
	 *  not be safer: the next remote flush overwrites disk. The block holds
	 *  only disk-only lines, so a retry after a write-back adds nothing (no
	 *  nesting), and the next ingest tries the copy again. Then the doc is
	 *  written back to disk. */
	private async keepBoth(noteId: string, e: Entry, diskContent: string): Promise<string> {
		let copied = false;
		try {
			copied = (await this.opts.onMergeConflict?.(noteId, diskContent)) === true;
		} catch (err) {
			rlog().warn("crdt", `conflict copy failed for ${noteId}: ${errMsg(err)}`);
		}
		if (!e.lifetime.active) return diskContent;
		if (!copied) {
			const current = this.project(e);
			const only = diskOnlyText(current, toLf(diskContent));
			if (only !== "") {
				rlog().error(
					"crdt",
					`conflict copy unavailable for ${noteId}: kept ${only.length} chars of disk in the note`,
				);
				// One block per note: a later round appends to it, never nests.
				const at = current.lastIndexOf(IN_DOC_CONFLICT_MARKER);
				const kept =
					at === -1
						? `${current.replace(/\n*$/, "")}\n\n${IN_DOC_CONFLICT_MARKER}\n${only}`
						: `${current.replace(/\n*$/, "")}\n${only}`;
				this.seedFromDisk(noteId, e, kept, true);
			}
			this.markTakenIn(noteId, diskContent);
		}
		return this.writeBack(noteId, e, diskContent);
	}

	/** The doc's text just reached disk through a write that is not a remote
	 *  flush (a merge write-back, a create-time merge): record its frontmatter
	 *  block as flushed, in the projection's form the flush compares against,
	 *  so the next remote flush does not report a block change that did not
	 *  happen (which would turn a bound note's save nudge into a direct write
	 *  under its editor). Called by `SyncEngine.writeNoteIfDiskStill`. */
	markWritten(noteId: string): void {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || e.kind !== "note") return;
		e.lastFlushedFm = splitFrontmatter(this.project(e)).fmBlock;
	}

	/** Take the editor-echo window. `"echo"`: `disk` is the editor's late save
	 *  inside the window. `"late"`: the same save past it. Every ingest clears
	 *  the window, match or not. */
	private takeEditorEcho(e: Entry, disk: string): "echo" | "late" | null {
		if (e.localHead === null) return null;
		const match = e.localHead === fnv1a(disk);
		const inWindow = Date.now() - e.localHeadAt <= ECHO_COOLDOWN_MS;
		e.localHead = null;
		if (!match) return null;
		return inWindow ? "echo" : "late";
	}

	/** The merge base, or null when none: `lcaFor` when the caller supplies
	 *  one, else the persisted base. */
	private mergeBaseFor(noteId: string, e: Entry): string | null {
		if (this.opts.lcaFor) return this.opts.lcaFor(noteId);
		return e.mergeBase;
	}

	/** The merge base is no ancestor of the file. Invalidated, or another text than
	 *  the recorded baseline:
	 *  - the row is newer: server text was written to the file while the doc could
	 *    not take it in (topic refused). A merge would send it as the user's own
	 *    edit, and it doubles once the doc catches up;
	 *  - the vault folder went back to an older state (a backup) while the doc and
	 *    its base, in IndexedDB, did not. A merge would read what the older file
	 *    lacks as deleted by the user (#835);
	 *  - the app closed after the base was saved and before the row was (#959).
	 *  Only the last may merge: the base is proven newer (`baseReplaced`), and the
	 *  edit in `disk`, the file's text, lacks nothing of it, so deletes nothing. */
	private baseIsStale(noteId: string, e: Entry, disk?: string): boolean {
		if (e.mergeBaseInvalid) return true;
		if (e.mergeBase === null || !this.opts.baselineDiffers?.(noteId, e.mergeBase)) return false;
		if (disk === undefined || this.opts.isUnchangedSynced?.(noteId, disk)) return true;
		return !(
			baseReplaced(e.baseMark, this.opts.baselineMark?.(noteId)) &&
			holdsAllOf(toLf(disk), toLf(e.mergeBase))
		);
	}

	/** The text a closed note's file may be merged from; null when none can be
	 *  trusted, undefined when the doc is still empty. A doc loaded only to ask
	 *  is freed again: a catch-up asks this about every note changed on both
	 *  sides, and must not hold them all.
	 *  Null as well when the doc took in `disk`, the file's text, in an earlier
	 *  session: the server's change would meet it there with nothing to check the
	 *  result, if `EarlyEdits` could not save its state. Not when it was typed in an
	 *  editor since that state was saved: the body is then judged as well (#1002). */
	async mergeBaseOf(noteId: string, disk?: string): Promise<string | null | undefined> {
		const loaded = !this.entries.has(noteId);
		const e = await this.entry(noteId);
		const earlier =
			disk !== undefined &&
			!this.earlyEdits.onlyTyped(noteId) &&
			!this.hasTakenIn(noteId, disk) &&
			sameNoteMeaning(this.project(e), disk);
		const base =
			earlier || this.baseIsStale(noteId, e, disk) ? null : this.mergeBaseFor(noteId, e);
		const answer = docHasAnyHistory(e.doc, e.kind) ? base : undefined;
		// The row is let through on the strength of that check.
		if (disk !== undefined && typeof answer === "string") this.earlyEdits.judgeBody(noteId);
		if (loaded && !e.shared) void this.destroy(noteId, false);
		return answer;
	}

	/** Record the note's merge base: a text disk and doc now agree on, or null
	 *  when the baseline moved without one (the base is stale from then on).
	 *  Kept only for a resident doc (every caller just flushed, ingested or
	 *  saved it), and written to the doc's own IndexedDB store at once, text
	 *  and hash in one record, so a crash or a force-quit keeps them together. */
	setMergeBase(
		noteId: string,
		text: string | null,
		/** The file's text, when the doc took in all of it that it can hold. */
		held = text,
	): void {
		const e = this.entries.get(noteId);
		this.takenIn.delete(noteId); // the baseline moved: that text would be a new edit
		if (!e?.lifetime.active) return;
		e.agreedSinceLoad = true;
		const newlyHeld = held !== null && (e.heldLost || e.held?.hash !== fnv1a(held));
		if (held !== null && newlyHeld) {
			const whole = sameEither(held, this.project(e));
			e.held = { hash: fnv1a(held), snap: toB64(snapshotOf(e.doc)), whole };
			e.heldLost = false;
		}
		if (e.kind !== "note") {
			if (newlyHeld) this.persistMergeBase(noteId, e);
			return;
		}
		e.mergeBaseTouched = true;
		if (text !== null) {
			// A real base supersedes any invalidation asked for before it.
			this.pendingInvalidation.delete(noteId);
			e.filledByServer = false; // the file has that text now
		}
		const wasInvalid = e.mergeBaseInvalid;
		// A cleared base stays invalid; only a real base lifts it.
		if (text !== null) e.mergeBaseInvalid = false;
		const unchanged =
			e.mergeBase === text &&
			e.mergeBaseCleared === (text === null) &&
			e.mergeBaseInvalid === wasInvalid;
		const marked = text === null || e.baseMark !== undefined;
		if (unchanged && marked && !newlyHeld && (text === null || !e.savedFm)) return;
		if (text !== null) {
			const block = splitFrontmatter(toLf(text)).fmBlock;
			if (block === null || !this.refuses(e, text)) e.readFm = block;
			else if (e.readFm !== undefined) e.readFm = readableBlock(e.readFm, block);
			e.savedFm = undefined;
		}
		if (text !== null && (e.mergeBase !== text || !marked))
			e.baseMark = nextBaseMark(e.baseMark);
		e.mergeBase = text;
		e.mergeBaseCleared = text === null;
		this.persistMergeBase(noteId, e);
	}

	/** The mark of the note's merge base, when that is `text`. */
	baseMark(noteId: string, text: string): string | undefined {
		const e = this.entries.get(noteId);
		return e?.lifetime.active && e.mergeBase === text ? e.baseMark : undefined;
	}

	private markFilledByServer(noteId: string, e: Entry): void {
		e.filledByServer = true;
		// Still loading the record: that comes first (`loadMergeBase`).
		if (e.kind === "note" && e.mergeBaseLoaded && e.mergeBase === null)
			this.persistMergeBase(noteId, e);
	}

	/** Write the entry's base state as one record. Issued at once, never queued
	 *  behind a write in flight: IndexedDB runs them in order, and a doc freed
	 *  now (idle, right after a merge) closes its store, so a write still
	 *  waiting its turn was lost and the reopened doc loaded the base before
	 *  it, merging the next disk edit from a stale text. Not lifetime-gated. */
	private persistMergeBase(noteId: string, e: Entry): void {
		const text = e.mergeBase;
		const held = e.held;
		const { readFm, savedFm } = e;
		const kind = {
			kind: e.settledKind,
			kindMark: e.settledMark,
			late: (this.retypeOpen(e) && e.lateEdit) || undefined,
			fileBase: e.fileBase,
		};
		const base =
			text !== null
				? { text, hash: fnv1a(text), mark: e.baseMark, held, readFm, savedFm }
				: e.mergeBaseInvalid
					? { text, invalid: true, held, readFm, savedFm }
					: {
							text,
							held,
							readFm,
							savedFm,
							cleared: e.mergeBaseCleared,
							filled: e.filledByServer,
						};
		const write = e.persistence
			.set(MERGE_BASE_KEY, JSON.stringify({ ...base, ...kind }))
			.then(() => undefined)
			.catch(async (err: unknown) => {
				this.opts.onPersistError?.(noteId, err);
				// The older record is self-consistent and would load after a
				// restart as a STALE base: drop it (best effort), so no base
				// (the two-way path, or a later seed) is used instead. Unless a
				// newer write already replaced it.
				if (e.mergeBase === text && e.held === held)
					await e.persistence.del(MERGE_BASE_KEY).catch(() => undefined);
			});
		e.mergeBaseWrite = write;
		void write.finally(() => {
			if (e.mergeBaseWrite === write) e.mergeBaseWrite = null;
		});
	}

	/** The baseline for this note just moved to `hash` through a writer that
	 *  records no base (a catch-up quiet record, a REST path). A base that
	 *  does not hash to it is no longer an ancestor of disk: mark it invalid
	 *  (see `mergeBaseInvalid`). A non-resident note is marked straight in its
	 *  IndexedDB record, without hydrating the doc. */
	invalidateMergeBase(noteId: string, hash: number): void {
		this.takenIn.delete(noteId);
		const e = this.entries.get(noteId);
		if (e && !e.mergeBaseLoaded) {
			this.pendingInvalidation.set(noteId, hash); // applied when the load lands
			return;
		}
		if (e) {
			if (e.kind !== "note" || e.mergeBase === null || fnv1a(e.mergeBase) === hash) return;
			this.dropInvalidBase(noteId, e);
			return;
		}
		// A load may start before this mark commits: it applies the pending hash.
		this.pendingInvalidation.set(noteId, hash);
		void invalidateStoredBase(this.storeName(noteId), hash).finally(() => {
			if (this.pendingInvalidation.get(noteId) === hash && !this.entries.has(noteId)) {
				this.pendingInvalidation.delete(noteId);
			}
		});
	}

	/** An open editor's autosave: a merge base only if the doc holds exactly
	 *  that text (the binding forwards every keystroke, so it normally does);
	 *  otherwise the save is a claim about disk the doc may lack, and the base
	 *  is cleared. One O(n) compare per autosave. */
	recordEditorSave(noteId: string, text: string): void {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active) return;
		if (e.kind !== "note") {
			this.setMergeBase(noteId, fnv1a(this.project(e)) === fnv1a(text) ? text : null);
			return;
		}
		// By meaning: the doc re-serialises the user's YAML, and the RAW text is
		// what later disk edits are diffed against.
		// Properties still being typed are in the file only, and the doc has the
		// rest: no base, but nothing the doc lost either (`holdsText`).
		const now = this.project(e);
		const base = sameNoteMeaning(now, text) ? text : null;
		const has =
			differsInRefusedProperties(now, text, rawsOf(e)) || this.holdsEditorSave(noteId, text);
		this.setMergeBase(noteId, base, has ? text : base);
	}

	/** Does the resident doc hold keys that were hidden when it loaded and that
	 *  no flush has checked against the file yet (`Entry.hiddenAtLoad`)? */
	hasHiddenAtLoad(noteId: string): boolean {
		return (this.entries.get(noteId)?.hiddenAtLoad.size ?? 0) > 0;
	}

	/** Before a flush over `disk`: put back those of them the file still has, so
	 *  the projection does not strip them from it. Once per load. */
	adoptHiddenFromDisk(noteId: string, disk: string): void {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active) return;
		const keys = e.hiddenAtLoad;
		e.hiddenAtLoad = new Set();
		adoptHiddenKeys(e.doc, disk, keys, DISK);
	}

	/** Adopt `disk` as the merge base when the note has never had one (the
	 *  first launch after upgrade) and the caller knows disk is at the synced
	 *  baseline. Never over a real base, and never after a hash-only baseline
	 *  cleared it: that baseline is a claim about disk, not proof the doc holds
	 *  it (an offline editor save the doc may lack). */
	seedMergeBase(noteId: string, disk: string): void {
		const e = this.entries.get(noteId);
		if (!e || e.mergeBase !== null || e.mergeBaseCleared || e.mergeBaseInvalid) return;
		this.setMergeBase(noteId, disk);
	}

	/** Read the persisted merge base after hydration. A set this session is
	 *  newer and wins. A record whose hash does not match its text (a torn or
	 *  foreign write) is ignored. A failed read leaves none (the two-way path). */
	private async loadMergeBase(noteId: string, e: Entry): Promise<void> {
		try {
			await this.readMergeBase(noteId, e);
		} finally {
			e.mergeBaseLoaded = true;
			this.loadKind(noteId, e);
			if (e.filledByServer && e.lifetime.active) this.markFilledByServer(noteId, e);
			const pending = this.pendingInvalidation.get(noteId);
			this.pendingInvalidation.delete(noteId);
			if (pending !== undefined && e.lifetime.active)
				this.invalidateMergeBase(noteId, pending);
		}
	}

	/** Was the doc last used in another type? Then nothing merges until the server's
	 *  state from after the rename is in, and no text from before is a base. */
	private loadKind(noteId: string, e: Entry): void {
		if (!e.lifetime.active) return;
		e.loadedMark = markId(e.doc);
		// With both halves too: it can have been renamed before this device had it.
		const old = otherKind(e.kind);
		if (e.settledKind === undefined && docHasAnyHistory(e.doc, old) && !markedAs(e.doc, e.kind))
			e.settledKind = old;
		if (!this.retypeOpen(e)) {
			// Renamed back before the server's state came in, or closed before the file
			// had it: what came into this half meanwhile is not in the file.
			if (e.fileBase === undefined || !docHasAnyHistory(e.doc, e.kind)) return;
			e.hadHistory = true;
			e.firstLoadOpen = true;
			this.queueFlush(noteId, e);
			return;
		}
		e.lateEdit ||= this.editedLately(noteId);
		if (e.fileBase === undefined) e.fileBase = this.fileBaseOf(e, e.settledKind as DocKind);
		e.hadHistory = false;
		e.mergeBase = null;
		e.mergeBaseCleared = false;
		e.mergeBaseInvalid = false;
		this.persistMergeBase(noteId, e);
	}

	private async readMergeBase(noteId: string, e: Entry): Promise<void> {
		try {
			const stored: unknown = await e.persistence.get(MERGE_BASE_KEY);
			if (!e.lifetime.active || e.agreedSinceLoad || typeof stored !== "string") return;
			const rec: unknown = JSON.parse(stored);
			if (typeof rec !== "object" || rec === null) return;
			this.readHeld(e, (rec as { held?: unknown }).held);
			const savedKind = rec as { kind?: unknown; kindMark?: unknown; late?: unknown };
			if (savedKind.kind === "note" || savedKind.kind === "canvas")
				e.settledKind ??= savedKind.kind;
			if (typeof savedKind.kindMark === "string") e.settledMark ??= savedKind.kindMark;
			if (savedKind.late === true) e.lateEdit = true;
			const { fileBase } = rec as { fileBase?: unknown };
			if (typeof fileBase === "string" || fileBase === null) e.fileBase ??= fileBase;
			if (e.kind !== "note" || e.mergeBaseTouched) return;
			if (e.heldLost) {
				// The base text is not in this doc, so it is no ancestor of it. The
				// doc as loaded is: disk was made from it plus what was lost.
				e.mergeBase = docHasAnyHistory(e.doc, e.kind) ? this.project(e) : null;
				// The next server state is a first load again: what was lost may be
				// the server's own text (`awaitsLostText`).
				e.hadHistory = false;
				return;
			}
			const { text, hash, mark, readFm, savedFm } = rec as Record<string, unknown>;
			if (typeof readFm === "string" || readFm === null) e.readFm = readFm;
			const saved = (savedFm ?? {}) as Partial<FileProperties>;
			if (typeof saved.block === "string")
				e.savedFm = { block: saved.block, partial: saved.partial === true };
			if (text === null) {
				const was = rec as { invalid?: unknown; cleared?: unknown; filled?: unknown };
				e.mergeBaseCleared = was.cleared !== false;
				e.mergeBaseInvalid = was.invalid === true;
				e.filledByServer ||= was.filled === true;
			} else if (typeof text === "string" && hash === fnv1a(text)) {
				e.mergeBase = text;
				if (typeof mark === "string") e.baseMark = mark;
			}
		} catch (err) {
			this.opts.onPersistError?.(noteId, err);
		}
	}

	/** Has the doc changed in nothing since the file had all of its text? */
	private isAsHeld({ held, heldLost, doc }: Entry): boolean {
		return !heldLost && held?.whole === true && held.snap === toB64(snapshotOf(doc));
	}

	/** Take the saved `held` and check it against the doc as loaded. */
	private readHeld(e: Entry, held: unknown): void {
		const { hash, snap, whole } = (held ?? {}) as Record<string, unknown>;
		if (typeof hash !== "number" || typeof snap !== "string") return;
		const took = Y.decodeSnapshot(fromB64(snap));
		const doc = Y.snapshot(e.doc);
		e.held = { hash, snap, whole: whole === true };
		e.heldLost = !(svCovers(doc.sv, took.sv) && dsCovers(doc.ds.clients, took.ds.clients));
	}

	/** Does the doc have the text that hashes to `hash`, a row's baseline?
	 *  `yes`: now, or it took it and moved on. `behind`: the doc lost it, and is
	 *  itself an older state that text was made from (it is the merge base).
	 *  `no`: it lacks it, or nothing shows it does. Undefined: not loaded, or
	 *  not a question (a baseline was recorded since the load). */
	holdsText(noteId: string, hash: number): "yes" | "behind" | "no" | undefined {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || !e.mergeBaseLoaded) return undefined;
		if (e.held?.hash === hash && !e.heldLost) return "yes";
		const now = fnv1a(this.project(e));
		if (now === hash) return "yes";
		if (e.agreedSinceLoad) return undefined;
		if (!docHasAnyHistory(e.doc, e.kind)) return "no";
		return e.held && (e.heldLost || e.held.hash === now) ? "behind" : "no";
	}

	/** Nothing shows what the loaded doc and disk last agreed on: the next disk
	 *  edit that differs from the doc is kept beside it, never merged. */
	distrustMergeBase(noteId: string): void {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || e.kind !== "note" || !docHasAnyHistory(e.doc, e.kind)) return;
		this.dropInvalidBase(noteId, e);
	}

	private dropInvalidBase(noteId: string, e: Entry): void {
		e.mergeBaseTouched = true;
		e.mergeBase = null;
		e.mergeBaseCleared = true;
		e.mergeBaseInvalid = true;
		this.persistMergeBase(noteId, e);
	}

	/** Has the doc already taken in `disk`: is it the merge base, was it merged
	 *  since the baseline moved, or is it an editor's late save of text the doc
	 *  held? A write may then replace it. Never with properties the doc could
	 *  not read: those went into no doc, whatever was recorded. */
	hasTakenIn(noteId: string, disk: string): boolean {
		if (this.holdsRefusedProperties(noteId, disk)) return false;
		const e = this.entries.get(noteId);
		const hash = fnv1a(disk);
		if (this.takenIn.get(noteId)?.hash === hash || e?.mergeBase === disk) return true;
		return e?.localHead === hash && Date.now() - e.localHeadAt <= ECHO_COOLDOWN_MS;
	}

	/** Per note, the hash of the disk text last merged into the doc since the
	 *  baseline moved, and the text when the doc holds all of it. Text kept in a copy is not in here: the copy can be edited
	 *  or deleted, so the engine reads it again (`copiedDisk`). */
	private readonly takenIn = new Map<string, { hash: number; text?: string }>();

	private markTakenIn(noteId: string, disk: string, text?: string): void {
		if (!this.removed.has(noteId)) this.takenIn.set(noteId, { hash: fnv1a(disk), text });
	}

	/** What the file's next edit is made from: the text the doc took in last, when
	 *  no row records it yet (the startup check). From the older base its lines
	 *  would come in a second time. */
	private diskBaseFor(noteId: string, e: Entry): string | null {
		const base = this.mergeBaseFor(noteId, e);
		return base === null ? null : (this.takenIn.get(noteId)?.text ?? base);
	}

	/** Take in disk text the doc has never seen, when the doc already holds a
	 *  remote change disk lacks (#813): merged from the base. A two-way diff here
	 *  would read the remote change as deleted by the user.
	 *  `clash`: the doc cannot hold both, the caller keeps `disk` in a copy.
	 *  Null when there is no doc to merge into: nothing may be written. */
	async takeInUnderFlush(noteId: string, disk: string): Promise<"merged" | "clash" | null> {
		if (this.removed.has(noteId)) return null;
		const e = await this.entry(noteId);
		if (!e.lifetime.active) return null;
		if (e.kind === "canvas") {
			// A board has no text merge: diffing it in would remove remote cards. None
			// are new when the doc is still as it was when the file had its text.
			const asFile =
				!this.retypeOpen(e) && docHasAnyHistory(e.doc, e.kind) && this.isAsHeld(e);
			if (!asFile || !seedCanvasInto(e.doc, disk)) return "clash";
			this.markTakenIn(noteId, disk);
			return "merged";
		}
		if (!docHasAnyHistory(e.doc, e.kind)) return null;
		// An editor's old text (`takeEditorEcho`, past its window) is no edit of
		// the base: keep both.
		const stale = e.localHead === fnv1a(disk);
		const base =
			stale || this.baseIsStale(noteId, e, disk) ? null : this.diskBaseFor(noteId, e);
		adoptHiddenKeys(e.doc, disk, hiddenKeys(e.doc), DISK);
		if (base === null) return "clash";
		// Properties the codec cannot read (a key still being typed) never reach
		// the doc: seeding skips the block, and the merge would look complete.
		// Asked of the doc, not the base: a save records the file as the base with
		// such a block in it (#849).
		if (this.holdsRefusedProperties(noteId, disk)) return "clash";
		// An overlap needs no copy when the save only added text, and the doc has
		// it all (an editor's last save, then more from another device). Without a
		// base, or with text taken out, the doc winning would undo it unseen.
		const merged =
			this.mergeDiskFrom(noteId, e, base, disk) ||
			(holdsAllOf(toLf(disk), toLf(base)) &&
				holdsAllOf(keepDiskFrontmatter(this.project(e), disk), toLf(disk)));
		if (!merged) return "clash";
		// Its lines are in the doc now: what the file gains from here on is merged
		// from this text, or each round would bring them again.
		this.setMergeBase(noteId, disk);
		this.markTakenIn(noteId, disk);
		return "merged";
	}

	/** Does `disk` hold properties the resident doc could not read? */
	holdsRefusedProperties(noteId: string, disk: string): boolean {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || e.kind !== "note") return false;
		return this.refuses(e, disk);
	}

	private refuses(e: Entry, text: string): boolean {
		return holdsRefusedProperties(this.project(e), text, rawsOf(e));
	}

	/** The property lines the note's doc keeps word for word. */
	rawProperties(noteId: string): string[] {
		const e = this.entries.get(noteId);
		return e?.lifetime.active && e.kind === "note" ? rawsOf(e) : [];
	}

	/** Does `disk` differ from the doc only in properties the doc could not read?
	 *  Not after a remote change to the others: that has to reach the file. */
	lacksOnlyRefused(noteId: string, disk: string): boolean {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || e.kind !== "note") return false;
		const { readFm } = e;
		if (readFm === undefined) return false;
		const [now, raws] = [this.project(e), rawsOf(e)];
		if (!differsInRefusedProperties(now, disk, raws)) return false;
		const own = splitFrontmatter(now).fmBlock;
		// Or it has just taken in what the file has: that is no news for it either.
		const taken = readableBlock(readFm, splitFrontmatter(toLf(disk)).fmBlock ?? "");
		return [readFm, taken].some((block) => sameBesideRaws(own, block, raws));
	}

	/** Is `disk` what the note's open editor saved? The doc then holds its body.
	 *  Its properties do not count when they are still the merge base's: the
	 *  editor does not see a remote change to them. Another program's text is in
	 *  the doc only once Obsidian has loaded it. */
	holdsEditorSave(noteId: string, disk: string): boolean {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || e.kind !== "note") return true;
		const doc = splitFrontmatter(this.project(e));
		const file = splitFrontmatter(toLf(disk));
		const base = this.mergeBaseFor(noteId, e);
		const known = base === null ? file.fmBlock : splitFrontmatter(toLf(base)).fmBlock;
		return (
			holdsAllOf(doc.body, file.body) &&
			(file.fmBlock === known || file.fmBlock === doc.fmBlock)
		);
	}

	/** Merge a disk edit made FROM `base` onto the doc, with no await between
	 *  the check and the seed. The doc must still project `expected` (what the
	 *  caller just applied); if a fan-out or autosave moved it since, return
	 *  null so the caller keeps both rather than merging against a doc it never
	 *  saw. Otherwise `mergeSure(base, disk, doc)`; `base === expected` is the
	 *  fast-forward and seeds `disk` as a minimal diff. Overlapping edits are
	 *  null too. `force` skips both refusals, possibly dirty or duplicated, for
	 *  when no copy can be written. Null when the note is gone or not a note. */
	async mergeLocalEditFromBase(
		noteId: string,
		base: string,
		expected: string,
		disk: string,
		force = false,
	): Promise<string | null> {
		if (this.removed.has(noteId)) return null;
		const e = await this.entry(noteId);
		if (!e.lifetime.active) return null;
		if (e.kind === "canvas") {
			// No merge of two boards: only when the doc has nothing of its own.
			if (!sameCanvas(this.project(e), base) || !seedCanvasInto(e.doc, disk)) return null;
			this.markTakenIn(noteId, disk);
			return this.project(e);
		}
		const current = this.project(e);
		if (current !== toLf(expected) && !force) return null;
		// In LF, the doc's form (line-endings.ts).
		const [b, d] = [toLf(base), toLf(disk)];
		const merged = mergeSure(b, d, current);
		if (merged === null && !force) return null;
		// Forced: a doubtful merge, or the fuzzy patch, at least lands the disk edit.
		const m = merge3(b, d, current);
		const text = merged ?? (m.clean ? m : mergeDiskOntoDoc(b, d, current)).text;
		this.seedFromDisk(noteId, e, text, true);
		this.markTakenIn(noteId, disk);
		return text;
	}

	/** Apply a raw Yjs update (vault-channel fan-out) as a remote merge, awaiting
	 *  its disk flush so a write failure can be surfaced (#235).
	 *
	 *  Returns whether the update actually reached a doc. The two refusals below
	 *  are correct but were INVISIBLE, and two callers read the resolved promise
	 *  as proof of a merge: `adoptServerLineage` then reported "adopted server
	 *  lineage" for a doc that never received it and pushed the body into an
	 *  empty doc — the #476 rival mint — while `convergeColdNoteRoomFree`
	 *  called `markSynced` and recorded a note as converged that had merged
	 *  nothing, so every later catch-up compared equal hashes and skipped it
	 *  forever. A dropped update is not a failure worth throwing over; it just
	 *  cannot be reported as success. */
	async applyRemoteUpdate(noteId: string, update: Uint8Array, gen = 0): Promise<boolean> {
		if (this.removed.has(noteId)) return false; // deleted — a late fan-out must not resurrect
		if (this.resetting.has(noteId)) return false; // the adopt that follows carries it
		const epoch = this.epoch;
		let e = await this.entry(noteId);
		if (this.guardsMerge(e, gen, update)) e = await this.keepDiskEdit(noteId, e, epoch);
		if (this.resetting.has(noteId)) return false;
		if (!e.lifetime.active) return false; // destroyed while we awaited hydration
		// Never merge bytes of one lineage into a doc of another (#958).
		if (!this.sameGeneration(noteId, e, gen)) return false;
		// Apply with the PROVIDER as origin (NOT a distinct REMOTE symbol): the
		// provider's update handler suppresses its own origin, so a fanned-out update
		// is NOT re-broadcast to the server. Applying it as a foreign origin (the old
		// REMOTE symbol) made the handler re-send every received update -> the server
		// fanned it back -> an infinite echo storm. The disk-flush listener fires for
		// the provider origin too, so the merge still writes to disk. (Invariant:
		// everything the sync machinery applies uses the provider as origin.)
		this.earlyEdits.receive(noteId, update);
		Y.applyUpdate(e.doc, update, e.provider);
		this.settleRetype(noteId, e); // an update that brought nothing new can end it too
		const flush = e.pendingFlush;
		// Left set until it settles (the listener clears it, also on failure): a
		// local edit arriving meanwhile must wait for it, or the write lands over
		// the text the doc just took (#804).
		if (flush) await flush;
		return true;
	}

	setMergeGuard(guard: MergeGuard): void {
		this.mergeGuard = guard;
	}

	/** The entry remote bytes may merge into now: its file holds no edit the
	 *  merge would write over (`MergeGuard`). Throws when it does, so no caller
	 *  reads a refused merge as one that needed no work. */
	private async keepDiskEdit(noteId: string, e: Entry, epoch: number): Promise<Entry> {
		const kept = await during(this.meeting, noteId, async () =>
			this.mergeGuard?.keepDiskEdit(noteId),
		);
		if (!kept)
			throw new Error(`remote update refused for ${noteId}: disk holds an edit kept nowhere`);
		if (epoch !== this.epoch) throw new NoteDestroyedError(noteId);
		// Freed while idle during the capture: load it again.
		return e.lifetime.active ? e : this.entry(noteId);
	}

	/** Whether `keepDiskEdit` must run first: only for bytes that will change
	 *  the doc, and so the file. Not for the doc's first server state, nor
	 *  until that is on disk: `resolveDriftOnLoad` resolves the file's edit
	 *  there, on a retry too, and later flushes queue behind it. Asked inline, so
	 *  with no guard a merge lands before any read queued after it. */
	private guardsMerge(e: Entry, gen: number, update: Uint8Array): boolean {
		if (this.mergeGuard === null || !e.hadHistory || e.firstLoadOpen || gen !== e.gen)
			return false;
		return changesDoc(e.doc, update);
	}

	/** Has the doc held anything since it was opened (`Entry.hadHistory`)? True
	 *  for one that is empty again, whose next merge is not a first load. */
	async hadHistory(noteId: string): Promise<boolean> {
		return (await this.entry(noteId)).hadHistory;
	}

	/** Resolves once no disk flush is in flight for the note, landed or not. The
	 *  room path fires `onSynced` while its flush is still writing. */
	async flushSettled(noteId: string): Promise<void> {
		for (let f = this.entries.get(noteId)?.pendingFlush; f; ) {
			await f.catch(() => undefined);
			const next = this.entries.get(noteId)?.pendingFlush;
			f = next === f ? null : next;
		}
	}

	// --- Yjs encoding helpers (handshake / genesis) -----------------------------

	async encodeStateVector(noteId: string): Promise<Uint8Array> {
		return Y.encodeStateVector((await this.entry(noteId)).doc);
	}

	/** The receipt for a room-free delivery (`markDelivered`) — a SNAPSHOT, which
	 *  is the state vector PLUS the delete set.
	 *
	 *  Not `encodeStateVector`, and this is the whole correctness argument. A
	 *  state vector encodes `clientID -> clock` of structs a client CREATED;
	 *  deletions advance no clock, so `Y.Text.delete` leaves it byte-identical
	 *  (measured). That is why `encodeStateAsUpdate` ships the full delete set
	 *  regardless of the vector handed to it. Using a vector as a completeness
	 *  receipt inherits the blindness: a delete-only edit after a delivery reads
	 *  as still-covered, the note takes the read-only converge path, and the
	 *  deletion is stamped in-sync and never transmitted. A snapshot flips on a
	 *  pure delete (also measured), so any local mutation invalidates it — which
	 *  is also the receipt's expiry, since nothing else clears it.
	 *
	 *  Capture it BEFORE the state you send, never after: taken first, the update
	 *  that follows is a superset, so an edit landing between the two makes the
	 *  receipt UNDER-claim (one wasted room). Taken after, it would cover an op
	 *  that was never sent, and strand it silently. */
	async encodeDeliveryReceipt(noteId: string): Promise<Uint8Array> {
		return snapshotOf((await this.entry(noteId)).doc);
	}

	async encodeStateAsUpdate(noteId: string, sv?: Uint8Array): Promise<Uint8Array> {
		return Y.encodeStateAsUpdate((await this.entry(noteId)).doc, sv);
	}

	/** Record that the server acknowledged everything `sv` describes.
	 *
	 *  This is the UPWARD half of what `synced` means, on its own. It must never
	 *  touch `synced` or fire `onSynced`: those carry the DOWNWARD claim (we hold
	 *  the server's state), which a room-free write never earns, and committing
	 *  convergence on it is the deaf-note class.
	 *
	 *  `receipt` must come from `encodeDeliveryReceipt`, captured before the
	 *  state was encoded. Any local mutation invalidates it, and a remote one
	 *  does too (conservatively — an inbound edit needs no sending back, but it
	 *  moves the snapshot, so the note pays one room). Eviction also drops it
	 *  with the entry: a receipt-bearing note is an ordinary resident doc, and
	 *  opening it in the editor enrolls it, so a syncStep2 can set `synced` and
	 *  make it evictable. Every one of those is the safe direction. */
	markDelivered(noteId: string, receipt: Uint8Array): void {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active) return;
		e.deliveredReceipt = receipt;
		e.ackedIsDoc = false;
		this.markAckedDirty(noteId, e);
		// An edit (or a merge) may have landed between the receipt and the ack.
		const covered = eqBytes(snapshotOf(e.doc), receipt);
		this.settleAck(noteId, e, covered);
		if (covered) return;
		// It still proves the work that had no frame, all older than the receipt.
		e.opsSinceConfirm -= e.opsWithoutFrame;
		e.opsWithoutFrame = 0;
		this.settleIfAllStored(noteId, e);
	}

	/** The one place that decides "the server holds this whole doc" (or not),
	 *  after an ack or the stored mark was compared with it. */
	private settleAck(noteId: string, e: Entry, covered: boolean): void {
		e.localSinceAck = !covered;
		this.trackResend(noteId, !covered);
		if (!covered) return;
		e.opsSinceConfirm = 0;
		e.opsStored = 0;
		e.opsWithoutFrame = 0;
		e.settleAsked = false;
		e.confirmEra += 1;
		this.opts.onConfirmed?.(noteId, true);
	}

	/** The server stored one live edit frame. Once it stored every local change
	 *  since the last confirmed state, it holds the whole doc: what else the doc
	 *  has came from the server. */
	private opStored(noteId: string, e: Entry, era: number): void {
		if (!e.lifetime.active || e.confirmEra !== era) return;
		e.opsStored += 1;
		this.settleIfAllStored(noteId, e);
	}

	private settleIfAllStored(noteId: string, e: Entry): void {
		if (e.opsStored !== e.opsSinceConfirm) {
			if (!e.settleAsked && e.opsStored === e.opsSinceConfirm - e.opsWithoutFrame) {
				e.settleAsked = true;
				this.opts.onUnsettled?.(noteId);
			}
			return;
		}
		e.ackedIsDoc = true;
		e.deliveredReceipt = undefined;
		this.markAckedDirty(noteId, e);
		this.settleAck(noteId, e, true);
	}

	/** Does the server hold everything this note's doc does? Undefined when
	 *  nothing says either way (a doc not loaded, or one with no stored mark). */
	confirmed(noteId: string): boolean | undefined {
		if (this.resendIds.has(noteId)) return false;
		return this.entries.get(noteId)?.localSinceAck === false ? true : undefined;
	}

	/** The acked mark as a snapshot, or undefined when none is known. */
	private ackedSnapshot(e: Entry): Uint8Array | undefined {
		return e.ackedIsDoc ? snapshotOf(e.doc) : e.deliveredReceipt;
	}

	private ackedKey(): string {
		const scope = this.opts.ackScope?.();
		return scope ? `${ACKED_KEY}:${scope}` : ACKED_KEY;
	}

	/** Whether `serverUpdate` (the server's FULL state, from the room-free
	 *  read) still holds everything the acked mark claims. False after a server
	 *  rollback (a restore, a doc reset, a relink): the caller must treat the
	 *  note as undelivered and re-send. True when no mark is held. */
	ackedCoveredBy(noteId: string, serverUpdate: Uint8Array): boolean {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active) return true;
		const markBytes = this.ackedSnapshot(e);
		if (!markBytes) return true;
		const mark = Y.decodeSnapshot(markBytes);
		const scratch = new Y.Doc();
		try {
			Y.applyUpdate(scratch, serverUpdate);
			const server = Y.snapshot(scratch);
			return svCovers(server.sv, mark.sv) && dsCovers(server.ds.clients, mark.ds.clients);
		} finally {
			scratch.destroy();
		}
	}

	private markAckedDirty(noteId: string, e: Entry): void {
		e.ackedDirty = true;
		if (e.ackedTimer) return;
		e.ackedTimer = window.setTimeout(() => {
			e.ackedTimer = null;
			void this.persistAcked(noteId, e);
		}, ACKED_PERSIST_MS);
	}

	/** Write the mark if it changed. A failed write leaves an older mark (or
	 *  none), which only ever reads as undelivered. */
	private async persistAcked(noteId: string, e: Entry): Promise<void> {
		if (e.ackedTimer) {
			window.clearTimeout(e.ackedTimer);
			e.ackedTimer = null;
		}
		if (!e.ackedDirty || !e.lifetime.active) return;
		e.ackedDirty = false;
		const snapshot = this.ackedSnapshot(e);
		try {
			if (snapshot) await e.persistence.set(e.ackedKey, snapshot.slice().buffer);
			else await e.persistence.del(e.ackedKey);
		} catch (err) {
			this.opts.onPersistError?.(noteId, err);
		}
	}

	/** Persist every pending acked mark now (app backgrounded, shutdown). */
	async flushAcked(): Promise<void> {
		this.flushResendIds();
		await Promise.all([...this.entries].map(([id, e]) => this.persistAcked(id, e)));
	}

	/** Read the persisted acked snapshot after hydration. The local flag is
	 *  decided by comparing it with the doc AS HYDRATED, so an edit that reached
	 *  IndexedDB but never the server reads as undelivered. An empty doc holds
	 *  nothing to deliver, so it starts with no local work. A failed
	 *  read leaves the conservative default (undelivered: a room-free write
	 *  first, never a lost edit). */
	private async loadAcked(noteId: string, e: Entry): Promise<void> {
		let stored: unknown;
		try {
			stored = await e.persistence.get(e.ackedKey);
		} catch (err) {
			this.opts.onPersistError?.(noteId, err);
			return;
		}
		if (!e.lifetime.active) return;
		if (stored instanceof ArrayBuffer) {
			const acked = new Uint8Array(stored);
			e.deliveredReceipt = acked;
			this.settleAck(noteId, e, eqBytes(snapshotOf(e.doc), acked));
		} else if (isEmptyDoc(e.doc)) {
			this.settleAck(noteId, e, true);
		}
	}

	/** The state vector of the last ACKED delivery: a lower bound of what the
	 *  server holds, so `encodeStateAsUpdate(noteId, it)` carries only what the
	 *  server can lack. This is syncStep2's rule (diff against the peer's
	 *  vector), with the handshake's advertised vector replaced by the one the
	 *  ack proved. The diff still ships the FULL delete set, so the vector's
	 *  blindness to deletions loses nothing here.
	 *
	 *  Undefined when no delivery was acked on this entry (first push, a doc
	 *  rehydrated after eviction, a reload): send the full state.
	 *
	 *  A server that DROPS a lineage it acked (the checkpoint flatten, a lost
	 *  doc) cannot apply the diff. Backend 0.59.0 refuses it, the refusal
	 *  calls `clearDelivered`, and the retry is full state; older backends ack
	 *  it unapplied, so SyncEngine only diffs once the server is known to be
	 *  >= 0.59.0 (`docUpdateDiffs`). */
	deliveredStateVector(noteId: string): Uint8Array | undefined {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active) return undefined;
		if (e.ackedIsDoc) return Y.encodeStateVector(e.doc);
		if (!e.deliveredReceipt) return undefined;
		return Y.encodeStateVector(Y.decodeSnapshot(e.deliveredReceipt).sv);
	}

	/** Forget the acked delivery: a refused write may mean the server lacks the
	 *  base, so the next push falls back to the full state. Also voids the
	 *  receipt for `hasCurrentDeliveryReceipt`, which costs at most a room. */
	clearDelivered(noteId: string): void {
		const e = this.entries.get(noteId);
		if (!e) return;
		e.deliveredReceipt = undefined;
		e.ackedIsDoc = false;
		e.localSinceAck = true;
		// Whatever was stored may be gone: only a full-state ack settles it now.
		e.opsSinceConfirm += 1;
		e.opsWithoutFrame += 1;
		e.settleAsked = false;
		this.trackResend(noteId, true);
		this.opts.onConfirmed?.(noteId, false);
		// The safety-direction write goes out now, not on the debounce.
		e.ackedDirty = true;
		void this.persistAcked(noteId, e);
	}

	/** Encode brand-new content as a standalone genesis update (throwaway doc, no
	 *  persistence / listeners) — byte-identical to a live seed via seedContentInto. */
	encodeGenesisUpdate(content: string, kind: DocKind = "note"): Uint8Array {
		const doc = new Y.Doc();
		try {
			if (kind === "canvas") seedCanvasInto(doc, content);
			else seedContentInto(doc, doc.getText(CONTENT_KEY), content, false);
			return Y.encodeStateAsUpdate(doc);
		} finally {
			doc.destroy();
		}
	}

	/** Create-ack flush: re-attempt the frames the create-gate (the `canSendLive`
	 *  check inside wiring.ts's `send` closure) held while the note had no server
	 *  row, now that it does. This is a SEND, not an enroll — a
	 *  newly-created note stays room-free (no syncStep1) exactly like a cold send;
	 *  it opens a room only when the editor binds it (enroll). setConnected re-runs
	 *  the buffered-frame flush without advertising. */
	async flushHeldState(noteId: string): Promise<void> {
		const e = await this.entry(noteId);
		if (this.connected) e.provider.setConnected(true);
	}

	// --- Sync lifecycle (was CrdtChannel + CrdtEnrollment) ----------------------

	/** Route an inbound wire frame to its provider (creating it if a fan-out
	 *  announced a note this device hasn't opened). */
	async receive(noteId: string, frameB64: string, gen = 0): Promise<void> {
		const guard = this.mergeGuard;
		if (!guard) return this.receiveNow(noteId, await this.entryFor(noteId), frameB64, gen);
		return new Promise((resolve, reject) => {
			const waiting = this.inbox.get(noteId);
			const item = { frame: frameB64, gen, resolve, reject };
			if (waiting) {
				waiting.push(item);
				return;
			}
			this.inbox.set(noteId, [item]);
			void guard.inLane(noteId, () => this.drainInbox(noteId));
		});
	}

	/** Merge every room frame waiting for the note, in order, behind one
	 *  `keepDiskEdit`. Never throws: each frame settles its own `receive`. */
	private async drainInbox(noteId: string): Promise<void> {
		const waiting = this.inbox.get(noteId);
		if (!waiting) return; // dropped by a teardown
		this.inbox.delete(noteId);
		const batch = [...(this.merging.get(noteId) ?? []), ...waiting];
		this.merging.set(noteId, batch);
		let e: Entry | null = null;
		let refused: unknown = null;
		try {
			const loaded = await this.entryFor(noteId);
			e = loaded;
			if (loaded && batch.some((f) => this.guardsFrame(loaded, f)))
				e = await this.keepDiskEdit(noteId, loaded, this.epoch);
		} catch (err) {
			refused = err;
		}
		// No await from here on: nothing moves between the check and the merge.
		if (this.merging.get(noteId) !== batch) return; // taken over, or dropped
		this.merging.delete(noteId);
		for (const f of batch) {
			// Refused bytes must not land, but a syncStep1 is still answered: it
			// writes nothing here, and its reply uploads this device's work.
			if (refused !== null && (!e?.lifetime.active || this.guardsFrame(e, f))) {
				f.reject(refused);
				continue;
			}
			try {
				this.receiveNow(noteId, e, f.frame, f.gen);
				f.resolve();
			} catch (err) {
				f.reject(err);
			}
		}
	}

	/** Give up a note's held frames: its doc is going away for good. */
	private dropFrames(noteId: string): void {
		for (const held of [this.merging, this.inbox]) {
			for (const f of held.get(noteId) ?? []) f.reject(new NoteDestroyedError(noteId));
			held.delete(noteId);
		}
	}

	private guardsFrame(e: Entry, f: InboundFrame): boolean {
		const update = updateInFrame(f.frame);
		return update !== null && this.guardsMerge(e, f.gen, update);
	}

	/** The entry a room frame goes to; null while the note's lineage is being
	 *  reset (the adopt that follows carries the frame's bytes). */
	private entryFor(noteId: string): Promise<Entry | null> {
		return this.resetting.has(noteId) ? Promise.resolve(null) : this.entry(noteId);
	}

	private receiveNow(noteId: string, e: Entry | null, frameB64: string, gen: number): void {
		if (!e || this.resetting.has(noteId)) return;
		// A frame of another lineage is dropped whole (#958), handshake or not.
		if (!this.sameGeneration(noteId, e, gen)) return;
		// Only a doc not known to be on the server needs the coverage proof (its
		// own edits, or one with no stored mark); skip the decode (a whole STEP2 update) for every other frame.
		const peer = e.localSinceAck ? readHandshakeFrame(frameB64) : null;
		if (peer?.step === 2) e.peerDeletes = peer.deletes;
		const update = this.earlyEdits.has(noteId) ? updateInFrame(frameB64) : null;
		if (update) this.earlyEdits.receive(noteId, update);
		e.provider.receive(frameB64);
		if (peer?.step === 1) this.ackIfPeerCovers(noteId, e, peer.vector);
	}

	/** A handshake is a VERIFIED ack when the peer's own state covers this doc:
	 *  its syncStep1 vector holds every struct and its syncStep2's delete set
	 *  (a full one: y_ex encodes it whole) every deletion. Then the server
	 *  provably has it, so the acked mark advances, through `markDelivered`,
	 *  the same one definition a room-free receipt uses (#658). Our reply to
	 *  that syncStep1 is NOT proof (unacked; a half-open socket drops it), so a
	 *  doc that only the reply would complete stays marked. */
	private ackIfPeerCovers(noteId: string, e: Entry, vector: Map<number, number>): void {
		const deletes = e.peerDeletes;
		e.peerDeletes = undefined;
		if (!deletes) return;
		const local = Y.snapshot(e.doc);
		if (svCovers(vector, local.sv) && dsCovers(deletes, local.ds.clients)) {
			this.markDelivered(noteId, Y.encodeSnapshot(local));
		}
	}

	/** Enroll: OPEN a room for this note — advertise syncStep1 (the down-sync
	 *  pull) now and on every reconnect. Only open/live-bound notes call this; a
	 *  cold SEND or fan-out RECEIVE stays room-free. (CrdtChannel.startSync +
	 *  CrdtEnrollment.enroll collapse to this.) */
	async startSync(noteId: string, source = "unlabeled"): Promise<void> {
		// Liveness FIRST, before any state mutation: a deleted note must not even
		// appear enrolled. Throws NoteDestroyedError — enroll()
		// below is the fire-and-forget wrapper that absorbs it.
		this.assertAlive(noteId);
		this.countRoomOpen(noteId, source);
		this.enrolledIds.add(noteId);
		const e = await this.entry(noteId);
		e.provider.setAdvertised(true);
		if (this.connected) e.provider.setConnected(true);
	}

	enroll(noteId: string, source = "unlabeled"): void {
		if (this.removed.has(noteId)) return; // deleted — nothing to open
		this.countRoomOpen(noteId, source);
		this.enrolledIds.add(noteId); // sync mark so the room shows immediately
		// Fire-and-forget: absorb the destroyed-note rejection (a delete racing an
		// enroll is expected), but let any OTHER failure surface as it did before.
		void this.startSync(noteId, source).catch((e) => {
			if (!isDestroyedError(e)) throw e;
		});
	}

	/** Close the room: stop advertising syncStep1 on reconnect. SEND/RECEIVE of
	 *  ops still work (the note converges over the fan-out); the server room idles
	 *  out. reset+enroll = a fresh re-handshake. */
	reset(noteId: string): void {
		this.enrolledIds.delete(noteId);
		const e = this.entries.get(noteId);
		if (!e) return;
		e.provider.setAdvertised(false);
		// Invalidate the synced mark so a FOLLOWING re-handshake (enroll) re-fires
		// onSynced when its syncStep2 lands. The provider fires onSynced only on the
		// FIRST syncStep2 of a session; the diverged-cold-note heal (socketConverge
		// = reset+enroll) depends on that fire to run commitCrdtConvergence ->
		// releaseHealRoom, so without clearing it the transient heal room would
		// never release (e2e wait_for_room_free times out). The old CrdtChannel
		// fired convergence on every inbound frame, so this restores that behavior.
		e.provider.synced = false;
	}

	resetSync(noteId: string): void {
		this.reset(noteId);
	}

	resetAll(): void {
		for (const id of [...this.enrolledIds]) this.reset(id);
	}

	/** Room open with a caller label, for the per-caller counts. The engine's
	 *  enrollment port calls this when present (#658). */
	enrollAs(noteId: string, source: string): void {
		this.enroll(noteId, source);
	}

	/** Does this note hold local edits the server has not ACKED (#658)? The
	 *  persisted `resendIds`, which mirrors `localSinceAck` transitions so it
	 *  outlives the doc. A room handshake never clears it: the reply carrying our
	 *  ops is not acked, and a half-open socket drops it. A covering receipt does. */
	needsResend(noteId: string): boolean {
		return this.resendIds.has(noteId);
	}

	/** Every note for which `needsResend` holds, resident or not. */
	needsResendIds(): string[] {
		return [...this.resendIds];
	}

	/** #658 backstop: count every room this registry opens by the caller that
	 *  asked, so a path opening rooms outside the heal pool shows up by name.
	 *  A re-enroll of a room already open is not an open. Counts only. */
	private countRoomOpen(noteId: string, source: string): void {
		if (this.enrolledIds.has(noteId)) return;
		this.roomOpens.set(source, (this.roomOpens.get(source) ?? 0) + 1);
		if (++this.roomOpensUnreported >= ROOM_OPEN_REPORT_EVERY) this.flushRoomOpenCounts();
	}

	flushRoomOpenCounts(): void {
		if (this.roomOpens.size === 0) return;
		const counts = Object.fromEntries(this.roomOpens);
		this.roomOpens.clear();
		this.roomOpensUnreported = 0;
		rlog().anomaly("crdt", "room_opens", counts);
	}

	/** Socket (re)connected/dropped: fan out to every resident provider. On
	 *  connect each re-advertises via syncStep1 — the reason the doc layer
	 *  outlives the socket. */
	setConnected(connected: boolean): void {
		this.connected = connected;
		if (!connected) this.caughtUp = false;
		for (const e of this.entries.values()) e.provider.setConnected(connected);
	}

	/** Run `fn` once the note's handshake is answered from both sides (see
	 *  `NoteProvider.afterPeerStep1`); at once for a note with no resident doc. */
	afterPeerStep1(noteId: string, fn: () => void): void {
		const e = this.entries.get(noteId);
		if (e) e.provider.afterPeerStep1(fn);
		else fn();
	}

	// --- Synced bookkeeping -----------------------------------------------------
	// `markSynced` is NOT the setter for `isSynced` and never has been, whatever
	// the pairing suggests: `synced` is the provider's own flag, set on syncStep2,
	// and `isSynced` reads it. What `markSynced` does is fire `onSynced` ->
	// `commitCrdtConvergence`, which COMMITS a staged catch-up episode. That makes
	// it valid only for a caller that has already APPLIED the server's state
	// (`convergeColdNoteRoomFree`), and wrong for one that merely delivered its
	// own (see the note at the room-free write in `sync.ts`). Calling it "a no-op
	// kept for call-surface compatibility" — as this comment used to — is what
	// makes it look safe to call, or safe to delete.

	markSynced(noteId: string): void {
		this.opts.onSynced?.(noteId);
	}

	isSynced(noteId: string): boolean {
		return this.entries.get(noteId)?.provider.synced ?? false;
	}

	clearSynced(): void {
		for (const e of this.entries.values()) e.provider.synced = false;
	}

	/** True when the doc holds Yjs pending structs — a delta whose causal deps are
	 *  missing. The syncStep1/2 handshake never leaves this set (it reconciles the
	 *  full state vector), but the vault-fan-out path (applyPushedNoteUpdate)
	 *  applies RAW incremental deltas outside that handshake, so an "incremental
	 *  delta arrived before its base" gap can still occur there. The caller defers
	 *  + fires a re-handshake so syncStep1/2 delivers the base and the pended ops
	 *  integrate (history-less fan-out convergence). */
	/** What `update` alone reconstructs for `noteId`, on a scratch doc that
	 *  touches nothing: the projected text, or null when it pends (an
	 *  incremental delta with no causal base). Lets a caller decide how to
	 *  apply an update BEFORE the apply's disk flush runs. */
	async previewUpdate(noteId: string, update: Uint8Array): Promise<string | null> {
		const e = await this.entry(noteId);
		const doc = new Y.Doc();
		try {
			Y.applyUpdate(doc, update);
			if ((doc.store as unknown as { pendingStructs: unknown }).pendingStructs != null) {
				return null;
			}
			return this.project({ ...e, doc, text: doc.getText(CONTENT_KEY) });
		} finally {
			doc.destroy();
		}
	}

	/** `content` as this registry would project it back: seeded into a scratch
	 *  doc and projected through the frontmatter codec, which can re-emit a
	 *  fence or key differently from the bytes on disk. The base of a three-way
	 *  merge against a projection has to be in the projection's form. */
	canonicalText(content: string): string {
		const doc = new Y.Doc();
		try {
			const text = doc.getText(CONTENT_KEY);
			seedContentInto(doc, text, content, false);
			return this.project({ kind: "note", doc, text } as unknown as Entry);
		} finally {
			doc.destroy();
		}
	}

	async hasPendingGap(noteId: string): Promise<boolean> {
		const e = this.entries.get(noteId);
		if (!e) return false;
		const store = e.doc.store as unknown as { pendingStructs: unknown };
		return store.pendingStructs != null;
	}

	/** True when this doc holds local work the server has NOT received — the
	 *  handshake never completed, or frames sit in the provider's offline
	 *  buffer. The positive signal a destructive path needs before deciding
	 *  whether tearing the room down would lose anything.
	 *
	 *  NOT `hasPendingGap`: that is a RECEIVE-side causal gap (a delta landed
	 *  before its base), which says nothing about undelivered local edits.
	 *  NOT `!isFullySynced` either — that also demands a CURRENTLY-connected
	 *  transport, so a plain offline window would read as data-at-risk.
	 *
	 *  No resident entry → false: nothing is held locally, so nothing is at risk.
	 *  Conservative by construction — a never-handshook doc reads as
	 *  undelivered, so a caller preserving data errs toward preserving it. */
	hasUndeliveredOps(noteId: string): boolean {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active) return false;
		return e.provider.hasUndeliveredWork();
	}

	/** Whether a room-free delivery receipt still covers everything this doc
	 *  holds (#1493) — the UPWARD half of `synced`, which a `crdt_doc_update`
	 *  earns and the handshake flag cannot express.
	 *
	 *  SEPARATE from `hasUndeliveredOps` on purpose, rather than folded into it.
	 *  That predicate has three callers and two are DESTRUCTIVE: it is what
	 *  decides whether a drift teardown keeps a conflict copy, and whether an
	 *  empty placeholder may be overwritten wholesale. For those "would tearing
	 *  this down destroy something" is the question, and a receipt does not
	 *  answer it — the doc still holds the only copy of state the room path
	 *  would need to re-advertise. The room-free READ gate consults it, where
	 *  relaxing it can cost a wasted room and never a file. The delete
	 *  keep-both gate (`shouldKeepDriftCopy`) consults it too, but only
	 *  together with "disk holds exactly the doc's text": a server delete makes
	 *  re-advertising moot, and with both true nothing local exists to lose.
	 *
	 *  A buffered frame vetoes the receipt: `buffer.length > 0` is a hard fact
	 *  about frames that never reached the transport, not a handshake proxy. */
	hasCurrentDeliveryReceipt(noteId: string): boolean {
		const e = this.entries.get(noteId);
		if (!e?.lifetime.active || e.provider.hasBufferedFrames()) return false;
		if (e.ackedIsDoc) return true;
		// An empty doc has nothing to deliver.
		if (!e.deliveredReceipt) return isEmptyDoc(e.doc);
		return eqBytes(snapshotOf(e.doc), e.deliveredReceipt);
	}

	/** Resident docs holding state the server has not acked
	 *  (`hasCurrentDeliveryReceipt` false). A live `crdt_msg` is fire-and-forget:
	 *  one that went out on a socket that was already dead (an iOS resume)
	 *  leaves exactly this, with nothing else to re-send it. */
	unackedDocIds(): string[] {
		return [...this.entries.keys()].filter((id) => {
			const e = this.entries.get(id);
			return e?.lifetime.active === true && !this.hasCurrentDeliveryReceipt(id);
		});
	}

	// --- Lifecycle no-ops the persistent doc doesn't need -----------------------

	/** Did this note's doc and file last agree on exactly `text`? False when
	 *  unknown: a baseline alone only says what the file held. */
	isMergeBase(noteId: string, text: string): boolean {
		const e = this.entries.get(noteId);
		return e?.lifetime.active === true && this.mergeBaseFor(noteId, e) === text;
	}

	/** Has a remote update been applied and written since this doc was loaded? False
	 *  also when that write failed. Undefined when it isn't resident. */
	flushedSinceLoad(noteId: string): boolean | undefined {
		const e = this.entries.get(noteId);
		return e?.lifetime.active ? e.remoteSeq > 0 && !e.flushOwed : undefined;
	}

	/** The doc is NEVER closed on a transport reconnect (that was the
	 *  re-mint/re-push doubling). */
	/** Idle eviction: free the Y.Doc + provider + its open IndexedDB connection
	 *  WITHOUT clearing the persisted data, so ensureEntrySync rehydrates the full
	 *  prior state on next access (no data loss, no re-push doubling). Best-effort +
	 *  fire-and-forget: the caller (hibernateIfIdle) guards on !isLiveBound, so this
	 *  never frees a doc an editor is bound to. Bounds memory over a long session /
	 *  bulk cold-delta catch-up (the previously-neutered hibernate contract).
	 *
	 *  Evicts ONLY a fully-synced doc (provider.isFullySynced): a doc with unsent
	 *  offline edits, or one that never handshook, stays resident so a reconnect
	 *  re-advertises it — evicting such a doc would reintroduce the switch-away
	 *  data-loss class ("moving between files, only some make it"). */
	closeDoc(noteId: string): void {
		const e = this.entries.get(noteId);
		// A write or an edit still on its way needs the doc: closing now would drop it.
		if (
			e?.lifetime.active &&
			!e.pendingFlush &&
			!this.inUse.has(noteId) &&
			e.provider.isFullySynced()
		)
			void this.destroy(noteId, false);
	}

	/** File edits taken in before this device had the server's changes. */
	private readonly earlyEdits = new EarlyEdits((noteId, before, propertiesOnly) => {
		const e = this.entries.get(noteId);
		if (!e) {
			if (!before) void editStored(this.storeName(noteId), forgetEarlyEdit);
			return;
		}
		// A failed write: a restart then does not check this edit, as before.
		const write = Promise.all([
			propertiesOnly
				? e.persistence.set(EARLY_PROPERTIES_KEY, 1)
				: e.persistence.del(EARLY_PROPERTIES_KEY),
			before
				? e.persistence.set(EARLY_EDIT_KEY, before.slice().buffer)
				: e.persistence.del(EARLY_EDIT_KEY),
		]).then(
			() => undefined,
			(err: unknown) => this.opts.onPersistError?.(noteId, err),
		);
		const prior = e.earlyEditWrite;
		e.earlyEditWrite = prior ? prior.then(() => write) : write;
	});

	/** Take up a check that an earlier session left open. Not when the server has
	 *  all of the doc: then there is nothing left to check. */
	private async loadEarlyEdit(noteId: string, e: Entry): Promise<void> {
		if (e.kind !== "note" || this.earlyEdits.has(noteId)) return;
		try {
			const saved: unknown = await e.persistence.get(EARLY_EDIT_KEY);
			if (!(saved instanceof ArrayBuffer) || !e.lifetime.active) return;
			const propertiesOnly = (await e.persistence.get(EARLY_PROPERTIES_KEY)) !== undefined;
			if (!e.lifetime.active) return;
			if (e.localSinceAck)
				this.earlyEdits.resume(noteId, new Uint8Array(saved), e.doc, propertiesOnly);
			else await e.persistence.del(EARLY_EDIT_KEY);
		} catch (err) {
			this.opts.onPersistError?.(noteId, err);
		}
	}
	/** This device has seen every server change since it last connected. */
	private caughtUp = false;

	/** Notes with a server update waiting while the file's edit is taken in. */
	private readonly meeting = new Map<string, number>();

	/** May the server have a change of this note that the doc lacks? */
	private awaitsNews(noteId: string): boolean {
		return (
			!this.caughtUp || this.meeting.has(noteId) || this.opts.serverChanged?.(noteId) === true
		);
	}

	/** A complete catch-up ended. Only notes still `waiting` for the server's
	 *  state can yet meet changes made before it. */
	markCaughtUp(waiting: (noteId: string) => boolean): void {
		if (!this.connected) return;
		this.caughtUp = true;
		this.earlyEdits.keepOnly(waiting);
	}

	/** The note's doc has the server's state, and its file has been written. */
	dropEarlyEdit(noteId: string): void {
		this.earlyEdits.drop(noteId);
	}

	/** Free a closed note's doc whose edits are stored, sent or not: they are in
	 *  IndexedDB, and on the resend list until the server acks them. A doc in an
	 *  open room is freed when that closes (`closeDoc`). */
	freeStored(noteId: string): void {
		const e = this.entries.get(noteId);
		// Still loading: someone is waiting for it, and would get an error.
		if (!e?.loaded || e.pendingFlush || this.enrolledIds.has(noteId)) return;
		if (this.inUse.has(noteId)) this.freeLater.add(noteId);
		else void this.destroy(noteId, false);
	}

	/** Notes whose doc is taking in a file's edit: freeing it would drop that. */
	private readonly inUse = new Map<string, number>();
	/** Notes to free once that is done. */
	private readonly freeLater = new Set<string>();

	private async keepLoaded<T>(noteId: string, run: () => Promise<T>): Promise<T> {
		try {
			return await during(this.inUse, noteId, run);
		} finally {
			if (!this.inUse.has(noteId) && this.freeLater.delete(noteId)) this.freeStored(noteId);
		}
	}

	/** No LRU eviction — the doc is persistent; protect/unprotect are no-ops. */
	protect(_noteId: string): void {}
	unprotect(_noteId: string): void {}

	/** No structural flatten — the syncStep1 diff keeps the wire bounded
	 *  without re-pushing full state. */
	async flattenIfBloated(_noteId: string): Promise<boolean> {
		return false;
	}

	// --- Lineage generation (docs/context/crdt-lineage-generation.md) ----------

	/** False when `gen` is not this doc's generation: the bytes must be
	 *  dropped, and the caller is told (`onLineageMismatch`). A NEWER one
	 *  means this doc is an old lineage; an older one is a late frame from
	 *  before a compaction this device adopted, or a restored server. */
	private sameGeneration(noteId: string, e: Entry, gen: number): boolean {
		if (gen === e.gen) return true;
		rlog().info(
			"crdt",
			`lineage: dropped gen ${gen} bytes for ${noteId} (doc is gen ${e.gen})`,
		);
		this.opts.onLineageMismatch?.(noteId, gen);
		return false;
	}

	/** The generation of `noteId`'s local doc (hydrates it). */
	async generation(noteId: string): Promise<number> {
		return (await this.entry(noteId)).gen;
	}

	/** The generation of a RESIDENT doc, else of the doc a reset is opening,
	 *  else 0. For synchronous callers (the live binding) that only ask about
	 *  resident docs; anything that sends or applies bytes uses `generation`. */
	generationSync(noteId: string): number {
		return this.entries.get(noteId)?.gen ?? this.forcedGen.get(noteId) ?? 0;
	}

	/** A server frame or reply named a generation other than this device's
	 *  doc (lineage_stale, a pushed frame): start recovery. */
	noteLineageMismatch(noteId: string, gen: number): void {
		this.opts.onLineageMismatch?.(noteId, gen);
	}

	/** The doc's full state, its generation, its projected text and a
	 *  snapshot (state vector + delete set), all read in one synchronous step,
	 *  so they describe the same state. `crdt_rebase` sends `update`;
	 *  `resetLineage` refuses if the doc moved past `snapshot`. */
	async encodeLineage(
		noteId: string,
	): Promise<{ gen: number; update: Uint8Array; snapshot: Uint8Array; text: string }> {
		const e = await this.entry(noteId);
		return {
			gen: e.gen,
			update: Y.encodeStateAsUpdate(e.doc),
			snapshot: snapshotOf(e.doc),
			text: this.project(e),
		};
	}

	/** Record `gen` for a doc the server says is ALREADY of that generation
	 *  (`crdt_rebase` answered `lineage_current`: the doc is an adopted newer
	 *  lineage whose record was lost). Keeps the doc. */
	async setGeneration(noteId: string, gen: number): Promise<void> {
		const e = await this.entry(noteId);
		e.gen = gen;
		await e.persistence.set(GEN_KEY, gen);
	}

	/** Drop `noteId`'s old-lineage doc and start an EMPTY doc of generation
	 *  `gen`, for the caller to fill from the server's state (adopt). Not a
	 *  delete: no tombstone, so the note stays alive.
	 *
	 *  Refuses (false, nothing touched) when the doc moved past `expected`
	 *  (a snapshot from `encodeLineage`): an edit made after the state the
	 *  server merged would be lost with the doc. The check and the end of the
	 *  doc's lifetime run with no await between them.
	 *
	 *  Order (#958): the old database is deleted FIRST, and the new generation
	 *  is written only into the new database. A crash in between leaves no
	 *  doc (recovers as an empty gen-0 doc), never the old doc tagged with the
	 *  new generation, which would merge the old lineage into the new one. */
	async resetLineage(noteId: string, gen: number, expected: Uint8Array): Promise<boolean> {
		const e = await this.entry(noteId);
		if (!e.lifetime.active) return false;
		if (!Y.equalSnapshots(Y.snapshot(e.doc), Y.decodeSnapshot(expected))) return false;
		this.resetting.add(noteId);
		try {
			await this.destroy(noteId, true);
		} finally {
			this.resetting.delete(noteId);
		}
		this.forcedGen.set(noteId, gen);
		try {
			await this.entry(noteId);
		} catch (err) {
			// The generation could not be stored: never use this doc.
			await this.destroy(noteId, false);
			throw err;
		}
		return true;
	}

	/** Read the stored generation, or store the one a reset asked for. A failed
	 *  write of a forced generation rejects `ready`, so the doc is never used
	 *  without its generation on record. */
	private async loadGeneration(noteId: string, e: Entry): Promise<void> {
		const forced = this.forcedGen.get(noteId);
		if (forced !== undefined) {
			e.gen = forced;
			await e.persistence.set(GEN_KEY, forced);
			if (this.forcedGen.get(noteId) === forced) this.forcedGen.delete(noteId);
			return;
		}
		try {
			const stored: unknown = await e.persistence.get(GEN_KEY);
			e.gen = Number.isInteger(stored) && (stored as number) >= 0 ? (stored as number) : 0;
		} catch (err) {
			// Unreadable: 0, which the server fences (lineage_stale / lineage_current).
			this.opts.onPersistError?.(noteId, err);
		}
	}

	// --- True teardown (delete / rename / unload) -------------------------------

	/** The server re-announced `noteId` as live (a restore of a deleted note
	 *  keeps its id). Lift the tombstone so the next access builds a fresh doc.
	 *  removeDoc cleared the IndexedDB store, so that doc starts EMPTY and
	 *  converges from server state; nothing local is seeded into it, which would
	 *  mint a rival lineage. Relay does the same: a remote re-add of a path clears
	 *  its deleteSet entry. Seq-fenced: lifts only for `seq` strictly NEWER than
	 *  the tombstone's fence, so a replayed pre-delete row cannot resurrect it.
	 *  Returns whether a tombstone was lifted. */
	revive(noteId: string, seq: number): boolean {
		const fence = this.removedAtSeq.get(noteId);
		if (fence === undefined || seq <= fence) return false;
		return this.lift(noteId);
	}

	/** The other leg of a RENAME: the id is alive at `path`, a different path
	 *  from the one it was deleted at. The old-leg delete can carry the live
	 *  note's own seq (Engram#2233 stamps it), so here `seq >= fence` revives;
	 *  a same-path row still needs `revive`'s strictly newer seq. False when the
	 *  path is unknown or the same. */
	reviveRelocated(noteId: string, path: string, seq: number): boolean {
		const fence = this.removedAtSeq.get(noteId);
		const deletedAt = this.removedAtPath.get(noteId);
		if (fence === undefined || deletedAt === undefined || deletedAt === path) return false;
		if (seq < fence) return false;
		return this.lift(noteId);
	}

	/** This device's own delete of `noteId` was refused by the server
	 *  (`stale_base`, #745): the note never died, so the fence the local
	 *  teardown set is lifted whatever the seq. The refusal is the clearing
	 *  event, as a newer row is for `revive`: the refused note's row can sit
	 *  AT the fence (a live edit not yet checkpointed, or one that left the
	 *  text as it was), and `revive` would hide it for good. */
	reviveRefused(noteId: string): boolean {
		return this.lift(noteId);
	}

	private lift(noteId: string): boolean {
		this.removedAtSeq.delete(noteId);
		this.removedAtPath.delete(noteId);
		return this.removed.delete(noteId);
	}

	/** A delete op for an already-tombstoned id carries the delete's REAL seq:
	 *  lift the fence to it (never lower it). No-op for a live id. */
	raiseFence(noteId: string, seq: number): void {
		const fence = this.removedAtSeq.get(noteId);
		if (fence !== undefined && seq > fence) this.removedAtSeq.set(noteId, seq);
	}

	/** The tombstone's seq fence, or undefined when `noteId` is not tombstoned. */
	deletedAtSeq(noteId: string): number | undefined {
		return this.removedAtSeq.get(noteId);
	}

	/** `deleteSeq`: the delete's seq when known, else the newest seq this device
	 *  held for the note (see `removedAtSeq`). 0 when nothing is known, so any
	 *  sequenced re-announce revives it. `path`: the normalized path deleted. */
	async removeDoc(noteId: string, deleteSeq = 0, path?: string): Promise<void> {
		this.removed.add(noteId); // tombstone: block any resurrection of a deleted note
		this.removedAtSeq.set(noteId, Math.max(deleteSeq, this.removedAtSeq.get(noteId) ?? 0));
		if (path !== undefined) this.removedAtPath.set(noteId, path);
		this.dropFrames(noteId);
		await this.destroy(noteId, true);
	}

	private async destroy(
		noteId: string,
		clearData: boolean,
		why: Error = new NoteDestroyedError(noteId),
	): Promise<void> {
		// A destroyed doc has no room: clearing here (the choke point) upholds
		// removed-implies-not-enrolled without every caller pairing removeDoc
		// with reset() by hand — one missed pair left a tombstoned id enrolled
		// forever (invariant WARN every sweep, lying e2e `enrolled` probe).
		this.enrolledIds.delete(noteId);
		// A delete leaves nothing to resend; an eviction keeps the entry.
		if (clearData) {
			this.trackResend(noteId, false);
			this.takenIn.delete(noteId);
			this.earlyEdits.drop(noteId);
		}
		const e = this.entries.get(noteId);
		// A pending acked mark is snapshotted NOW (the sync head of
		// persistAcked) and written below, before the store closes.
		const markWrite = e && !clearData ? this.persistAcked(noteId, e) : undefined;
		if (e?.ackedTimer) window.clearTimeout(e.ackedTimer);
		// End BEFORE any await so in-flight ops are abandoned, not merely checked.
		if (e) e.lifetime.end(why);
		if (!e) {
			if (clearData) {
				await new Promise<void>((resolve) => {
					const req = indexedDB.deleteDatabase(this.storeName(noteId));
					req.onsuccess = req.onerror = req.onblocked = () => resolve();
				});
			}
			return;
		}
		this.entries.delete(noteId);
		e.provider.destroy();
		e.doc.destroy();
		await markWrite;
		await e.mergeBaseWrite?.catch(() => undefined);
		await e.earlyEditWrite;
		if (clearData) await e.persistence.clearData();
		await e.persistence.destroy();
	}

	async destroyAll(): Promise<void> {
		this.epoch += 1;
		// Frames queued for the old stack must not reach a doc opened after it.
		for (const noteId of [...this.merging.keys(), ...this.inbox.keys()])
			this.dropFrames(noteId);
		this.flushRoomOpenCounts();
		this.flushResendIds();
		for (const noteId of [...this.entries.keys()]) await this.destroy(noteId, false);
		this.removedAtSeq.clear();
		this.removedAtPath.clear();
		this.takenIn.clear();
		this.earlyEdits.clear();
		this.localEdits.clear();
		if (this.localEditsTimer !== null) window.clearTimeout(this.localEditsTimer);
		this.localEditsTimer = null;
		this.settledCount.clear();
		this.removed.clear(); // fresh stack — tombstones do not outlive a teardown
		// Enrollments for never-materialized docs (enroll raced a teardown) have
		// no entries key above; a fresh stack starts with none either way.
		this.enrolledIds.clear();
	}
}
