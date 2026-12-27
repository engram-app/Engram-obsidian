/**
 * Sync engine — handles push/pull logic, debouncing, and ignore patterns.
 */

import {
	type App,
	MarkdownView,
	Notice,
	normalizePath,
	type TAbstractFile,
	TFile,
	TFolder,
	type WorkspaceLeaf,
} from "obsidian";
import {
	arrayBufferToBase64,
	base64ToArrayBuffer,
	type EngramApi,
	MAX_BATCH_FOLDERS,
	withTimeout,
} from "./api";
import { plaintextDigestHex } from "./attachment-transfer";
import { expBackoff, rateLimitWaitMs, retryRateLimited } from "./backoff";
import type { BaseStore } from "./base-store";
import type { FoldersBatch, GenesisOutcome } from "./channel";
import { fnv1a, fnv1aBase64, sha256Hex } from "./content-hash";
import { sameCanvas } from "./crdt/canvas-codec";
import { isDestroyedError } from "./crdt/destroyed-error";
import { DISK_LIMIT_MS } from "./crdt/disk-limit";
import { FileMetaV1Writer } from "./crdt/filemeta-v1";
import {
	differsInRefusedProperties,
	flushTarget,
	holdsRefusedProperties,
	keepDiskFrontmatter,
	sameNoteMeaning,
	sameNoteText,
	splitFrontmatter,
} from "./crdt/frontmatter-codec";
import { mergeSure } from "./crdt/lca-merge";
import { toLf } from "./crdt/line-endings";
import {
	HELD_TEXT_ROUNDS,
	keepShownText,
	type OwnCopy,
	retryUntilKept,
} from "./crdt/live/keep-shown-text";
import { holdsAllOf, holdsInOnePiece } from "./crdt/live/live-binding-decisions";
import type { NoteIdMap } from "./crdt/note-id-map";
import type { ProviderRegistry } from "./crdt/provider-registry";
import { encodeUpdateFrame, fromB64, toB64 } from "./crdt/wire";
import {
	type CrdtEnqueueOp,
	type CrdtOpPayload,
	crdtOpFailureReason,
	crdtOpRetryAfterMs,
	type GenesisFrame,
	isNameTaken,
	type NotesCapGate,
	planLimitOf,
	TERMINAL_REASONS,
} from "./crdt-op-dispatch";
import type { CrdtOp } from "./crdt-op-queue";
import { devLog } from "./dev-log";
import { ECHO_COOLDOWN_MS } from "./echo-window";
import {
	errMsg,
	errorBody,
	isAlreadyGone,
	isHttpStatus,
	isVaultNotFound,
	rateLimitOf,
	statusOf,
} from "./error-util";
import type { ExplicitFolders } from "./explicit-folders";
import {
	BINARY_EXTENSIONS,
	isCanvasPath as canvasPath,
	isCrdtEligiblePath as crdtEligiblePath,
	isNotePath,
	TEXT_EXTENSIONS,
} from "./file-kind";
import { fileTimes, msToSeconds } from "./file-times";
import {
	type FolderChange,
	FolderIndex,
	type FolderIndexSnapshot,
	type FolderOp,
	type FolderOpResult,
	FolderOps,
	type FolderRow,
	HOLD_MAX_MS,
	isFolderRow,
	movedBy,
	parentFolder,
	type StuckMove,
	withAncestors,
} from "./folder-ops";
import { cleanFolderPath, movedPath, parentOf } from "./folder-path";
import {
	ignoredPathProblem,
	inboundAttachmentProblem,
	inboundFileProblem,
	inboundPathProblem,
	UnsafeInboundPathError,
} from "./inbound-path-guard";

/** Where a note lives now, seen from its old file. `synced`: what this device
 *  last synced at the old path, when its bookkeeping has moved already. */
interface MovedNote {
	path: string;
	noteId: string;
	synced?: { text?: string; hash?: number };
}

/** A `stuckMoves` entry: the persisted shape keyed by `from`, plus whether it
 *  was restored from disk (checked against the file at its first retry). */
type StuckRecord = Omit<StuckMove, "from"> & { restored?: boolean };

import { FileArrivals } from "./file-arrivals";
import { t } from "./i18n";
import { userErrorMessage } from "./i18n/user-error";
import { IgnoredFiles } from "./ignored-files";
import {
	categorizeError,
	clearDeleteRetrying,
	healthCheckDelay,
	IssueStore,
	isBlobMissing,
	issueDisposition,
	isVerifyPending,
	parseStatusToIssue,
	recordDeleteRetrying,
	shouldGoOffline,
	shouldRetryAfterFailure,
} from "./issue-store";
import { KeyedSerial } from "./keyed-serial";
import { LimitExceededError } from "./limit-error";
import { folderContents, type MachineFolder, machineFolderOf } from "./machine-folders";
import { isTextAttachment } from "./mime";
import { noteRef } from "./note-ref";
import {
	// Aliased: the SyncEngine method below has the same name, and an unqualified
	// call resolving to the module function while `this.queuedReason` resolves to
	// the method is exactly the kind of thing that reads wrong at 3am.
	queuedReason as computeQueuedReason,
	OfflineQueue,
	type QueuedReason,
	QueuePriority,
} from "./offline-queue";
import { attachmentCapabilityGained, type PlanState, samePlanState } from "./plan-state";
import { formatBytes } from "./plan-usage";
import { PreviewUnavailableError } from "./preview-error";
import { rlog } from "./remote-log";
import { ReplacedNotes } from "./replaced-notes";
import { Semaphore } from "./semaphore";
import { createCoalescedRunner } from "./single-flight";
import { copyPrefixOf, freeCopyPath, stampedCopyName, stampedCopyPath } from "./stamped-copy";
import {
	createFolderRenameReporter,
	joinReporter,
	reportFolderDeleteCleared,
	reportFolderDeleteFailed,
	reportGateTransition,
	reportRateLimitCleared,
	reportRateLimited,
} from "./sync-diagnostics";
import type { SyncLog } from "./sync-log";
import { SyncedFileTable } from "./synced-file";
import { DefaultTimeProvider, type TimeProvider } from "./time-provider";
import type {
	AttachmentChange,
	AttachmentDetail,
	EngramSyncSettings,
	FileSyncState,
	ManifestResponse,
	NoteChange,
	NoteStreamEvent,
	ParseReason,
	QueueEntry,
	ReconcileResult,
	SyncChange,
	SyncIssue,
	SyncIssueCategory,
	SyncLogEntry,
	SyncOp,
	SyncPlan,
	SyncProgress,
	SyncStatus,
} from "./types";
import { isUpgradeRequired } from "./upgrade-required";
import {
	assertVaultPath,
	isVaultPath,
	logDroppedNonVault,
	withoutNonVaultKeys,
} from "./vault-path";

/**
 * Pure routing helper: for a markdown note, apply the disk content into the
 * CRDT doc (no full-document POST); for binary files, return false so the
 * caller falls through to the existing attachment push path.
 */
/** Notes larger than this are NOT routed through CRDT — see routeModify. The
 *  channel base64-encodes each update (~+33%), so the cap stays well under
 *  Bandit's 8 MB WebSocket fragmented-message limit even after encoding. Large
 *  notes still sync via the legacy push path (server-gated at 10 MB / 413). */
export const MAX_CRDT_NOTE_BYTES = 4 * 1024 * 1024;

/** Sentinel `crdtHead` recorded locally the moment `crdt_create` succeeds, so
 *  the `hasServerNote` oracle flips to true immediately (the server row exists)
 *  without waiting for the first server-delivered head. Never equals a real
 *  server content-hash head, so the convergence cost gate (`getCrdtHead ===
 *  serverHead → skip`) always runs at least once after create and overwrites
 *  this with the authoritative head. */
export const CRDT_HEAD_CREATED = "__crdt_created__";

/** Sentinel `crdtHead` for "the server holds this note, but this device has not
 *  proven its doc reached any server head". A `note_yjs_update` fan-out pairs
 *  ONE update with the head of the server's WHOLE doc, so a delta that applies
 *  without a causal gap still says nothing about edits whose fan-outs were lost
 *  (B's edit missed, C's independent delta lands: no gap, B still absent). The
 *  head cannot be checked locally either: the server hashes yrs's state vector
 *  in HashMap order, Yjs encodes it sorted, so the bytes differ. Non-null, so
 *  `hasServerNote` holds; never equal to a real head, so the live-bound heal's
 *  head-equality skip never fires on it. Distinct from CRDT_HEAD_CREATED, which
 *  means "never merged a server op" (`isUnconvergedEmptyPlaceholder`). */
export const CRDT_HEAD_UNVERIFIED = "__crdt_unverified__";

/** A real head read back from data.json is not proof: builds before
 *  CRDT_HEAD_UNVERIFIED stored the fan-out's whole-doc head, so a device that
 *  already missed an edit saved a head equal to the server's. While no one
 *  edits that note the manifest head never moves, and the live-bound heal
 *  would skip it forever. Demote it to "server-known, unproven" (still
 *  non-null for `hasServerNote`); cost is one heal per open note per start.
 *  The sentinels keep their meaning. */
function distrustPersistedHead(state: FileSyncState): FileSyncState {
	const head = state.crdtHead;
	if (head == null || head === CRDT_HEAD_CREATED || head === CRDT_HEAD_UNVERIFIED) return state;
	return { ...state, crdtHead: CRDT_HEAD_UNVERIFIED };
}

/** A build with #850 but not #818 marks a merged edit `unsent`, for good. It
 *  reads as `unconfirmed`, which the server's next answer settles. */
function withoutUnsent(row: FileSyncState & { unsent?: true }): FileSyncState {
	const { unsent, ...kept } = row;
	return unsent ? { ...kept, unconfirmed: true } : row;
}

/** Most re-uploads of a lost attachment blob one catch-up pass may start
 *  (see handleBlobMissing). The rest stay Sync Center issues until a later
 *  pass, so a full replay of a vault that lost its bytes is not an upload
 *  storm. */
export const BLOB_HEAL_PUSHES_PER_PASS = 20;

/** Most note ids one manifest delete pass names in its log line; the count
 *  beside it is always whole. */
const MANIFEST_TRASH_IDS_LOGGED = 20;

/** Most heal pushes one row hash ever gets when each fails transiently
 *  (see handleBlobMissing). A definitive outcome stops it sooner. */
export const BLOB_HEAL_MAX_ATTEMPTS = 3;

/** Heal rooms (re-handshakes) one device may hold open at once for notes
 *  nobody has open in an editor (Engram#2242). The server's per-node LRU keeps
 *  64 rooms resident, so one phone's backlog must never claim more than a small
 *  slice of it. A heal round trip is about 100-300 ms, so 4 in flight still
 *  drains an 800-note backlog in roughly a minute. Notes past the pool wait,
 *  still marked: they fire as slots free. */
export const IDLE_HEAL_ROOMS = 4;

/** Why an idle note needed a heal room, for the `heal_room_fallback` counts. */
type HealRoomReason =
	| "undelivered"
	| "doc_state_failed"
	| "doc_state_latched"
	| "queue_fallback"
	| "canvas"
	/** A live edit that builds on one this device never got. */
	| "gap"
	/** A live edit for a note this device has no history of. */
	| "no_history"
	/** The server's own full state has a gap, so a held edit cannot load on it. */
	| "server_state_gap"
	/** A note found on the server: its doc here is older than the server's row,
	 *  because a live edit was lost. */
	| "doc_behind_row"
	/** Catch-up: an open note differs from the server's row. */
	| "diverged_open"
	/** Catch-up: the row still has the text last synced here. Our own edit coming
	 *  back, or a row that lags; not proof of a change elsewhere. */
	| "baseline_row"
	/** Catch-up: changed here and on the server, so a copy was kept. */
	| "conflict_copy"
	/** An open note differs from the server's list of notes. */
	| "manifest"
	/** A merge was refused because the file held an edit it would have lost. */
	| "kept_disk_edit"
	/** Unsent edits after a reconnect that the room-free write could not send. */
	| "redeliver"
	| "revived"
	| "opened";

/** How long a heal room waits for the server's STEP2 before it is closed (and
 *  the note re-queued if still marked). A lost STEP2 must not shrink the pool
 *  for the session. */
const HEAL_SLOT_TIMEOUT_MS = 30_000;

/** Per-device budget for idle heal-room STARTS (Engram#2242). The server alert
 *  fires on more than 300 starts per task in 10 minutes. A burst of 5 plus 15 a
 *  minute caps any 60 s window at 20 and a 10-minute window at 155 from one
 *  device, so one phone alone can never trip it. */
const HEAL_ROOM_BURST = 5;
const HEAL_ROOMS_PER_MINUTE = 15;

/** Report idle heal rooms at least this often, not only when the pool drains. */
const HEAL_ROOM_REPORT_EVERY = 50;

/** Cap on a timed-out note's retry backoff (it starts at HEAL_SLOT_TIMEOUT_MS). */
const HEAL_RETRY_MAX_MS = 10 * 60_000;

interface HealSlot {
	path: string;
	reason: HealRoomReason;
	/** The budget wait, then the STEP2 timeout. */
	timer: number;
	/** The STEP2 landed and committed; only the release (waiting on the
	 *  server's trailing STEP1) is left. A timeout now is not a failure. */
	converged?: boolean;
}

/** Room-free frame latch backoff (see `frameLatched`): 30 s, doubling, 10 min cap. */
const FRAME_LATCH_BASE_MS = 30_000;
const FRAME_LATCH_MAX_MS = 10 * 60_000;

/** True when `content` is too large to enter the Yjs doc: seeding it would
 *  produce a base64 `crdt_msg` past Bandit's 8 MB WebSocket frame limit → 1009,
 *  killing the socket (and re-crashing on every reconnect). Every CRDT seed
 *  path MUST gate on this — a caller that forgets recreates that crash loop.
 *  Measures UTF-8 bytes (not code units) so multi-byte content can't slip past.
 *  `maxBytes <= 0` disables the cap. */
export function exceedsCrdtNoteLimit(content: string, maxBytes: number): boolean {
	return maxBytes > 0 && new TextEncoder().encode(content).length > maxBytes;
}

export async function routeModify(
	file: { crdtEligible: boolean; noteId: string; readContent: () => Promise<string> },
	crdt: {
		applyLocalEdit: (
			noteId: string,
			content: string,
			hasLca?: boolean,
			reread?: () => Promise<string>,
		) => Promise<string | null>;
	},
	maxBytes: number,
): Promise<string | null> {
	// CRDT-eligible = markdown OR canvas (both ride the Yjs transport). The
	// manager's docKind selects the schema (body Y.Text vs nodes/edges Y.Maps);
	// this gate just keeps binary/attachment types off the CRDT path.
	if (!file.crdtEligible) return null;
	const content = await file.readContent();
	// Oversized notes must NOT enter the Yjs doc. The channel transmits each
	// update as a base64 crdt_msg (~+33%), so a multi-MB note becomes a
	// WebSocket frame past Bandit's 8 MB fragmented-message limit, which closes
	// the socket (1009) and — because the bloated doc persists in IndexedDB —
	// re-crashes on every reconnect, killing all sync for the vault. Fall through
	// to the legacy push path, which the server gates with a 413.
	if (exceedsCrdtNoteLimit(content, maxBytes)) {
		return null;
	}
	// readContent doubles as the stale-snapshot reread: when a remote update
	// merges between this read and the diff, the manager re-reads instead of
	// diffing a snapshot that would delete the remote ops (e2e test_83). The
	// wrapper re-enforces the size cap on every reread — the file can grow
	// past MAX_CRDT_NOTE_BYTES between the check above and the manager's
	// re-read (review sync.ts:2099); the throw makes the manager report
	// NOT-consumed so the legacy path (413-gated server-side) owns the edit.
	const cappedReread = async (): Promise<string> => {
		const fresh = await file.readContent();
		if (exceedsCrdtNoteLimit(fresh, maxBytes)) {
			throw new Error("reread exceeds MAX_CRDT_NOTE_BYTES");
		}
		return fresh;
	};
	// Returns the exact content the manager consumed (which the caller stamps
	// as its echo baseline), or null when declined/not consumed — the legacy
	// push path then owns the write convergently (backend PR #846).
	return await crdt.applyLocalEdit(file.noteId, content, undefined, cappedReread);
}

/** At startup, the on-disk file may have changed while the app was closed
 *  (external editor, another sync app, OS). For a synced note this is NOT a
 *  3-way merge: diff the disk content into the Y.Doc as a local edit. The CRDT
 *  converges it with any remote history once the handshake runs. `onCorruption`
 *  is only a last resort if the doc itself cannot be opened/decoded.
 *
 *  The try/catch is split into two distinct error categories:
 *  - `getText` (decode) failure → `onCorruption` — the Y.Doc state is unreadable,
 *    so we surface a notice and fall back to the on-disk content.
 *  - `applyLocalEdit` (write) failure → swallowed — a transient storage write error
 *    must not masquerade as CRDT corruption. The CRDT handshake will converge the
 *    state once connectivity is restored. */
export async function reconcileColdStart(
	// `path` is retained purely for log messages (a note_id is meaningless to a
	// human reading the console); every CRDT call below routes on `noteId`.
	// `reread` is the live disk read forwarded to the manager's stale-snapshot
	// guard: startup is the LONGEST entry-await window in the codebase
	// (IndexedDB whenSynced replay), and a frozen diskContent diffed after a
	// concurrent remote merge would delete the remote ops (review sync.ts:153,
	// same class as the pushFile/test_83 fix).
	file: { path: string; noteId: string; diskContent: string; reread?: () => Promise<string> },
	crdt: {
		// Returns the consumed content (or null when declined) but the value is
		// intentionally ignored here — a DECLINED write (handshake gate) is
		// treated identically to a successful write: the legacy fullSync /
		// pushModifiedFiles path owns those files until their STEP2 handshake
		// completes.
		applyLocalEdit: (
			noteId: string,
			content: string,
			hasLca?: boolean,
			reread?: () => Promise<string>,
		) => Promise<string | null | boolean | undefined>;
		getText: (noteId: string) => Promise<string>;
		projectedText: (noteId: string) => Promise<string>;
		enroll?: (noteId: string) => void;
	},
	onCorruption: () => void,
	maxBytes: number = MAX_CRDT_NOTE_BYTES,
): Promise<void> {
	// Same cap as routeModify: an oversized note must NEVER enter the Yjs doc.
	// Seeding it here produces a base64 crdt_msg past Bandit's 8 MB frame limit
	// → 1009 → and because cold-start reconcile re-runs on every reconnect, a
	// permanent crash loop that kills all sync for the vault. Leave it to the
	// legacy push path (server-gated at 10 MB / 413). Default-capped so a future
	// caller cannot reintroduce this by forgetting to pass the limit.
	if (exceedsCrdtNoteLimit(file.diskContent, maxBytes)) {
		return;
	}
	let current: string;
	try {
		current = await crdt.projectedText(file.noteId);
	} catch {
		onCorruption(); // notice + disk-content fallback, only on decode failure
		return;
	}
	if (current === file.diskContent) return; // already in sync
	try {
		// Positional-args pattern: only pass the trailing reread when the caller
		// supplied one — an explicit trailing `undefined` changes
		// Function.arguments.length, which existing tests pin exactly.
		if (file.reread) {
			await crdt.applyLocalEdit(file.noteId, file.diskContent, undefined, file.reread);
		} else {
			await crdt.applyLocalEdit(file.noteId, file.diskContent);
		}
	} catch (e) {
		// Storage write failure: do not masquerade as corruption. The CRDT
		// handshake will converge the state once connectivity is restored.
		rlog().warn(
			"crdt",
			`reconcileColdStart: write failed for ${noteRef(file.path)}: ${errMsg(e, file.path)}`,
		);
	}
	// A drifted note must always get a handshake: when the doc is history-less
	// and the adopt-first seed gate skipped inside applyLocalEdit (IDB-evicted
	// doc whose disk content matches the last-synced hash), the note converges
	// ONLY via STEP1/STEP2 — without enrolling here it would silently sit out
	// live sync until the user opens it. Enrollment is idempotent (once per
	// session), so seeding paths pay nothing extra.
	crdt.enroll?.(file.noteId);
}

const CTIME_SWEEP_BATCH = 500;

/** Count distinct parent folders across the given file paths. Files at the
 *  root contribute nothing; "a/b/c.md" contributes "a/b". Used by the sync
 *  preview to surface "how many folders contain files" per side. */
function countFolders(paths: Iterable<string>): number {
	const set = new Set<string>();
	for (const p of paths) {
		const idx = p.lastIndexOf("/");
		if (idx > 0) set.add(p.substring(0, idx));
	}
	return set.size;
}

/** How long (ms) after THIS device deletes a note to refuse resurrecting it
 *  via either CRDT convergence path (catch-up head map or vault-channel
 *  fan-out). Keyed by note_id — a recreate at the same path mints a fresh id
 *  (handleDelete clears the mapping), so this only suppresses the tombstoned
 *  id, never a legitimate recreation. Sized to backend #970's same-user
 *  delete-then-recreate window: within it the server won't have a live row for
 *  this id anyway (delete-wins), so honoring the local tombstone is exact. */
const RECENT_DELETE_COOLDOWN_MS = 60_000;
/** How long bulk uploads trust the last "storage full" answer. */
const STORAGE_FULL_HOLD_MS = 10 * 60_000;
/** Retry for an armed sweep that found a pull or push running (`sweepAfter`);
 *  the op queue's tick interval. */
const BLOCKED_SWEEP_RETRY_MS = 5_000;
/** At most one sweep for freed folders in this time (`folderFreed`). */
const FOLDER_FREED_SWEEP_MS = 1_000;
/** Flush attempts a REST replay waits for the post-offline catch-up. */
const CATCHUP_MISS_CAP = 3;
/** Refused old-path replays before the held edit is also shown to the user. */
const STALE_HOLD_ISSUE_AT = 5;
/** How long a relocation's origin stays available to a later materialization.
 *  Generous next to the milliseconds a racing flush needs, and short next to
 *  the lifetime of a path that might legitimately be recreated. */
const RELOCATION_MEMORY_MS = 30_000;
/** Retries of one stuck folder-move file before it is kept as a conflict
 *  copy instead (`stuckMoves`): no silent forever-refusal of its push. */
const STUCK_MAX_TRIES = 5;
const STUCK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** A file's text that is synced or in a copy, right before the file is removed. A
 *  save since goes to a copy at `copyAt`; nothing more happens once `switched`. */
interface SafeText {
	text: string;
	copyAt: string;
	switched: () => boolean;
	/** Is another text, found in the file later, an edit the server may lack? */
	asks?: (text: string) => Promise<boolean>;
}

/** The tries of one `writeCrdtNote`: how many, and the file's text at the last. */
interface WriteTry {
	round: number;
	seen?: string;
	expect?: string;
	/** The note and the file this write is for, from its first try to its end. A
	 *  rename meanwhile moves the id off the path, and the file with or after it. */
	id?: string;
	file?: TFile;
	/** The note was deleted since this write began (`deletedAtSeq`). */
	gone?: () => boolean;
}

/** One write of a note's file: the text now on disk, and the part of it the
 *  server is known to hold. They differ when the file carried an unpushed edit
 *  to its new path (`keepUnpushedEditOnMove`). */
interface NoteWrite {
	disk: string;
	synced: string;
}

/** `discoveryBases` bounds. The genesis fan-out lands seconds after
 *  discovery; ten minutes covers a slow reconnect. The char cap bounds a
 *  first sync that discovers thousands of notes. */
const DISCOVERY_BASE_TTL_MS = 10 * 60_000;
const DISCOVERY_BASE_MAX_CHARS = 4 * 1024 * 1024;
/** How long the serialized stream queue waits on one event before moving on.
 *  Generous next to any real apply (disk + a manifest fetch), short next to a
 *  session. */
const STREAM_EVENT_STALL_MS = 30_000;
/** HARD CEILING on holding a note's push behind its staged convergence. The
 *  stage lives exactly as long as the converge is in flight (cleared at the
 *  commit or superseded), so the hold follows the converge; this only bounds a
 *  stage whose commit never comes. Past it the push runs on whatever disk
 *  holds, so it must outlast a slow handshake (idle-heal pacing, rate-limit
 *  backoff), or the #666 loss returns. A newer episode restarts the clock. */
const CONVERGENCE_HOLD_MS = 120_000;

/** Debounce window for the ok->degraded transition Notice: aggregates a
 *  burst of newly-degraded notes (e.g. a batch push) into one Notice. */
const DEGRADED_NOTICE_DEBOUNCE_MS = 1500;
/** What the load interlock decided: the text to write, and the disk text it saw.
 *  `handled` is the disk text already in the doc or a copy (`base`: in the doc). */
/** An editor open on an undecided note (`SyncEngine.openUndecided`). */
export interface UndecidedEditor {
	/** Its full text; null once it shows something else or is closed. */
	read(): string | null;
	/** Replace its text with the note's and go live. */
	show(text: string): void;
}

interface LoadResolution {
	text: string;
	base: string | null;
	handled: string | null;
	disk?: string;
	typing?: boolean;
}
/** The same file text, read by two calls: one may keep a byte-order mark. */
const sameBytes = (a: string, b: string): boolean =>
	a === b || a.replace(/^\uFEFF/, "") === b.replace(/^\uFEFF/, "");
const EMPTY_CANVAS = '{"nodes":[],"edges":[]}';
/** Copies made of one held text before the note waits instead: another plugin
 *  that rewrites every new file would get one more on every try. */
const MAX_COPIES_PER_TEXT = 2;
const DEGRADED_NOTICE_DURATION_MS = 10_000;
/** How long a folder's list of conflict copies answers (`conflictCopiesIn`). */
const COPY_LIST_MS = 2_000;
/** A sync writes files in bursts: this long without one ends the run. */
const REPLACED_NOTICE_DEBOUNCE_MS = 3_000;
/** Long enough to read where the old versions are. */
const REPLACED_NOTICE_DURATION_MS = 30_000;

// Re-exported so existing importers keep working; the implementation moved to
// content-hash.ts to stop a hash-only consumer pulling this module in.
export { fnv1a };

/** MIME types by extension. */
const MIME_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	bmp: "image/bmp",
	svg: "image/svg+xml",
	webp: "image/webp",
	pdf: "application/pdf",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	ogg: "audio/ogg",
	m4a: "audio/mp4",
	flac: "audio/flac",
	mp4: "video/mp4",
	mov: "video/quicktime",
	webm: "video/webm",
	zip: "application/zip",
	canvas: "application/json",
};

/** Delete failures already logged: a batched chunk rejects every caller with
 *  one shared error object. */
const loggedDeleteErrors = new WeakSet<object>();

/** Window width of the per-file push loop (both the incremental and the
 *  force pipeline): at most this many pushFile calls outstanding at once. */
const PUSH_BATCH_SIZE = 10;

/** First OfflineQueue retry delay after a transient failure; doubles per
 *  failure up to OFFLINE_RETRY_MAX_MS. A failing entry waits out its backoff
 *  while the drain moves on to the entries behind it. */
export const OFFLINE_RETRY_BASE_MS = 5_000;
export const OFFLINE_RETRY_MAX_MS = 5 * 60_000;
/** Hard bound on re-snapshotting passes in one drain, so an unforeseen dequeue
 *  miss can never become a tight POST loop. */
export const MAX_DRAIN_PASSES = 20;
/** A delete held for a vault that never becomes active again is dropped
 *  after this long (logged). */
export const HELD_DELETE_MAX_AGE_MS = 7 * 86_400_000;

type CrdtCatchupSinceFn = (
	cursorSeq: number,
	limit?: number,
	cursorId?: string | null,
) => Promise<{
	changes: SyncChange[];
	has_more: boolean;
	next_seq: number | null;
	next_id?: string | null;
}>;

/** Socket frame name for the room-free doc read, latched in `unsupportedFrames`
 *  when a server proves it does not implement it. */
const DOC_STATE_FRAME = "crdt_doc_state";

/** Room-free full Yjs state for one note — see `CrdtChannel.crdtDocState`. */
/** A server folder move as paths on this device; null for an end it cannot place. */
type FolderMovePaths = { from: string | null; to: string | null };

/** One FILE-unit tick of a replay: a live row written to disk, or, with
 *  `checked`, one that was already current here (nothing downloaded). */
type FileTick = (path: string, checked?: boolean) => void;

/** A marker write this device sent: `present` after it, and the number of
 *  the last poll started when it landed (infinite while in flight). */
type FolderWrite = { path: string; present: boolean; landedAt: number };

/** `gen`: the local doc's lineage generation; `adopt`: take the server's
 *  bytes whatever their generation (only after the local doc was dropped). */
type CrdtDocStateFn = (
	docId: string,
	gen: number,
	adopt?: boolean,
) => Promise<{ b64: string; head: string; gen?: number }>;

/** Byte size at or below which a `Yjs.encodeStateAsUpdate` result carries no
 *  content. An empty v1 update is a 2-byte header (`0x00 0x00`) and the
 *  smallest one carrying a single character is 11B, so there is no small note
 *  this can misread as empty.
 *
 *  Pinned to encodeStateAsUpdate WITHOUT a state vector, and to v1: the same
 *  empty doc encodes to 13B under `encodeStateAsUpdateV2`, and a FULL doc
 *  encodes to 2B when diffed against its own state vector. Either change turns
 *  this constant from a guard into a silent no-op or a false positive. */
const EMPTY_YJS_UPDATE_BYTES = 2;

/** Socket frame name for the room-free doc WRITE, latched in
 *  `unsupportedFrames` alongside the read. */
const DOC_UPDATE_FRAME = "crdt_doc_update";

/** Room-free delivery of this device's ops for one note — see
 *  `CrdtChannel.crdtDocUpdate`. `updateId` names the exact bytes
 *  (`docUpdateId`), so a server that already applied them can drop a repeat
 *  without opening the doc. */
type CrdtDocUpdateFn = (
	docId: string,
	b64: string,
	updateId: string,
	gen: number,
) => Promise<{ head: string }>;

/** Id of one room-free update: SHA-256 of its frame. Same bytes, same id, so a
 *  re-send whose ack died with the socket is an exact duplicate the server can
 *  recognise. A strong hash on purpose: a collision would drop a real edit. */
export function docUpdateId(frame: string): Promise<string> {
	return sha256Hex(frame);
}

/** Late-injection wiring for the CRDT stack (#376 prerequisite 2). main.ts
 *  wires these in stages — boot, channel join, teardown — each stage passing
 *  only its subset to `setCrdtPorts`. A key must be PRESENT in the patch to
 *  be assigned; an explicitly-null key clears that port. The individual
 *  `setX` methods on SyncEngine are thin shims over this, kept because they
 *  are harness-facing surface (engram/e2e/headless/run.ts and
 *  tests/sim/replica.ts drive them). */
/** Opening and closing a note's room. `afterPeerStep1` defers a close until
 *  the handshake is answered from both sides (#658); a port without it closes
 *  at once. */
export interface CrdtEnrollmentPort {
	enroll(noteId: string): void;
	/** `enroll` with a caller label for the room-open counts (#658). */
	enrollAs?(noteId: string, source: string): void;
	reset(noteId: string): void;
	afterPeerStep1?(noteId: string, fn: () => void): void;
}

export interface CrdtPorts {
	manager?: ProviderRegistry | null;
	deviceId?: string | null;
	noteIdMap?: NoteIdMap | null;
	enrollment?: CrdtEnrollmentPort | null;
	create?:
		| ((
				docId: string,
				path: string,
				b64?: string,
		  ) => Promise<{ docId: string; seeded: boolean; genesisOutcome: GenesisOutcome }>)
		| null;
	delete?: ((docId: string) => Promise<{ doc_id: string }>) | null;
	enqueue?: ((op: CrdtEnqueueOp) => void) | null;
	/** Shared with the durable queue: while closed, the account is at its note
	 *  cap and no create (direct or queued) is sent. */
	capGate?: NotesCapGate | null;
	live?: (() => boolean) | null;
	/** Nulling this restores the default never-bound check rather than leaving
	 *  the port empty — `isLiveBound` is called unconditionally on the push
	 *  path, so it is the one port with no null state to fall into. */
	liveBound?: ((path: string) => boolean) | null;
	/** A non-editor view of `path` is open (a canvas leaf): its room opens at
	 *  once rather than waiting in the heal pool (#658). */
	viewed?: ((path: string) => boolean) | null;
	catchupSince?: CrdtCatchupSinceFn | null;
	/** Room-FREE full-state read for one note (#1409). Null on a backend too
	 *  old to serve `crdt_doc_state`; callers fall back to the room
	 *  handshake, so an unwired port costs rooms, never convergence. */
	docState?: CrdtDocStateFn | null;
	/** Room-FREE delivery of a queued edit for an IDLE note (#1493). Null on a
	 *  backend too old to serve `crdt_doc_update`; the caller falls back to the
	 *  room re-handshake, so an unwired port costs rooms, never delivery. */
	docUpdate?: CrdtDocUpdateFn | null;
	/** True when the backend refuses a `docUpdate` diff it cannot apply
	 *  (>= 0.59.0). Until then a diff could be acked unapplied, so room-free
	 *  delivery sends the full state. Absent/null = false. */
	docUpdateDiffs?: (() => boolean) | null;
	/** #1409: tell the server this device is done with a note's room, so its
	 *  `auto_exit` can fire now instead of after the 5-minute idle drain. */
	release?: ((docId: string) => void) | null;
	/** Send one `folder_op` (Engram#2523 S4) and map the reply. Null: no
	 *  socket; folder ops wait in their queue. */
	folderOp?: ((op: FolderOp) => Promise<FolderOpResult>) | null;
}

/** Thrown by `walkOpLog` when the op-log FETCH itself fails, so a caller can
 *  swallow a transport failure WITHOUT also swallowing errors raised by its own
 *  `onRow` / `onPage` work. The seq-replay needs exactly that distinction: a
 *  dropped socket is recoverable (keep the pages already applied, resume next
 *  pass), but a failed cursor persist is not — reporting success there would
 *  hand a destructive caller a server-id set built from a walk that stopped
 *  early. The original failure is folded into the message rather than passed as
 *  `cause` — `lib` is ES2021 here, where `Error`'s options argument isn't typed. */
class OpLogFetchError extends Error {
	constructor(
		readonly cursorSeq: number,
		cause: unknown,
	) {
		super(`op-log fetch failed at cursor=${cursorSeq} — ${errMsg(cause)}`);
		this.name = "OpLogFetchError";
	}
}

/** A collection the engine can sweep on teardown. Map and Set both satisfy it. */
/** What one `pushFile` call did (see SyncEngine.pushOutcome). */
type PushOutcome =
	| { kind: "sent_ok" }
	| { kind: "not_sent" }
	| { kind: "refused" }
	| { kind: "failed"; status?: number; transient: boolean };

/** What `pushFile` tells its `report` sink about a false return. */
type PushReport = { kind: "failed"; error: unknown } | { kind: "refused" };

type Sweepable = { clear(): void };

/**
 * The two teardowns a collection can die in. They are INDEPENDENT, not a
 * severity ladder: `syncState` is swept on a vault switch but must survive
 * `destroy()` (it is the persisted sync baseline, and blanking it there would
 * force a full re-scan), while `debounceTimers` is the exact inverse — a
 * debounce pending across a vault switch still describes a real local edit
 * that still deserves a push. Collapsing these into one axis is what let the
 * two hand-written lists drift apart in the first place.
 */
type SweepEvent = "vault" | "destroy";

export type GateEvent =
	| { op: "delete" | "folder-delete" | "push"; path: string }
	/** `moved`: the new place of a marker the server has at another path. */
	| { op: "folder-create"; path: string; moved?: boolean }
	| { op: "rename"; oldPath: string; path: string };

/** Why `POST /folders` refused a folder (the `code` of a 422), or null. */
function folderRefusalOf(e: unknown): string | null {
	const code = isHttpStatus(e, 422) ? errorBody(e).code : null;
	return typeof code === "string" ? code : null;
}

/** Re-key every path in `set` at or under folder `from` to the same place
 *  under `to`. */
function rekeyUnder(set: Set<string>, from: string, to: string): void {
	if (!from || !to || from === to) return;
	for (const p of [...set]) {
		const at = movedPath(p, from, to);
		if (at === null) continue;
		set.delete(p);
		set.add(at);
	}
}

/** Files an OS leaves in a folder the user emptied. */
const OS_JUNK_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

const GATE_OPS = new Set(["delete", "folder-create", "folder-delete", "push", "rename"]);

/** data.json is user-editable: accept only well-formed journal entries. */
function isGateEvent(e: unknown): e is GateEvent {
	if (typeof e !== "object" || e === null) return false;
	const { op, path, oldPath } = e as Record<string, unknown>;
	if (typeof op !== "string" || !GATE_OPS.has(op) || typeof path !== "string") return false;
	return op !== "rename" || typeof oldPath === "string";
}

/** Most unacked docs `redeliverUnackedDocs` re-sends in one sweep. */
const REDELIVER_PER_SWEEP = 50;
/** Most heal rooms `redeliverUnackedDocs` opens for failed writes in one sweep. */
const REDELIVER_ROOMS_PER_SWEEP = 5;
/** A re-send sweep that delivered nothing is not repeated for the same docs
 *  inside this window. Incident 2026-12-04: a phone reconnected ~9 times in
 *  10 minutes and every join re-sent what the last one could not. */
const REDELIVER_RETRY_COOLDOWN_MS = 60_000;

export class SyncEngine {
	/**
	 * Every collection that a teardown has to sweep, declared WITH its scope so
	 * that neither teardown path enumerates anything by hand.
	 *
	 * This replaces two independently-maintained lists — `destroy()` and
	 * `wipePerVaultState()` — that had been drifting apart since March 2026.
	 * Each was correct for its own job: `destroy()` swept the transient
	 * per-note maps and deliberately spared the persisted `syncState`, while
	 * `wipePerVaultState()` swept `syncState` + cursors + identity and left the
	 * per-note maps alone. Nothing owned their INTERSECTION — state that is both
	 * vault-scoped and transient — so eleven note_id- and path-keyed maps
	 * survived a vault switch and went on addressing the NEW vault with the OLD
	 * vault's ids (#1409). Six separate bug fixes added a field to one list and
	 * not the other, because a declaration 3,000 lines from either list carries
	 * no hint that a decision is owed.
	 *
	 * `["vault", "destroy"]` — describes the remote vault (paths, note_ids,
	 *             cursors). Swept on a vault switch AND on destroy.
	 * `["destroy"]` — local operating state that legitimately outlives a vault
	 *             switch (in-flight push guards, debounce timers).
	 *
	 * Declared FIRST: class field initializers run top-to-bottom, and every
	 * `track()` call below pushes into this array.
	 */
	private readonly sweepable: Array<{
		on: readonly SweepEvent[];
		collection: Sweepable;
		dispose?: (value: unknown) => void;
	}> = [];

	/**
	 * Register a collection for teardown and return it, so the scope decision
	 * lives at the declaration rather than in a list somewhere else.
	 * `dispose` runs per map value before the clear — that is where a timer
	 * gets cancelled, so sweeping can never strand one.
	 */
	private track<T extends Sweepable>(
		on: readonly SweepEvent[],
		collection: T,
		dispose?: (value: T extends Map<unknown, infer V> ? V : never) => void,
	): T {
		this.sweepable.push({ on, collection, dispose });
		return collection;
	}

	/** Dispose + clear every tracked collection registered for `event`.
	 *
	 *  Each entry is isolated. A throw used to abandon the whole sweep at the
	 *  first bad entry, leaving every collection AFTER it fully populated — and
	 *  since the registry exists precisely so a vault switch cannot leave the
	 *  previous vault's note_ids behind, one throwing dispose would reinstate
	 *  the bug for all of them, silently and in registration order. Failures are
	 *  collected and logged; the `clear()` still runs even when the dispose for
	 *  that same entry threw, because a leaked timer is a smaller problem than a
	 *  retained cross-vault map. */
	private sweep(event: SweepEvent): void {
		const failures: string[] = [];
		for (const entry of this.sweepable) {
			if (!entry.on.includes(event)) continue;
			if (entry.dispose) {
				for (const value of (entry.collection as Map<unknown, unknown>).values()) {
					try {
						entry.dispose(value);
					} catch (e) {
						failures.push(`dispose: ${errMsg(e)}`);
					}
				}
			}
			try {
				entry.collection.clear();
			} catch (e) {
				failures.push(`clear: ${errMsg(e)}`);
			}
		}
		if (failures.length > 0) {
			rlog().warn(
				"lifecycle",
				`sweep(${event}): ${failures.length} entr${failures.length === 1 ? "y" : "ies"} ` +
					`failed but the rest were swept — ${failures.join("; ")}`,
			);
		}
	}

	/** Folder-rename burst collapser. Registered so unload and a vault switch
	 *  flush a pending line and cancel its timer (it owns a TimeProvider timer). */
	private readonly folderRenames = this.track(
		["vault", "destroy"],
		createFolderRenameReporter({
			now: () => this.time.now(),
			setTimeout: (cb, ms) => this.time.setTimeout(cb, ms),
			clearTimeout: (id) => this.time.clearTimeout(id),
		}),
	);
	/** The join reporter is one per plugin load (main.ts feeds it); registering
	 *  it here ends its session on a vault switch and on unload. */
	private readonly joinSession = this.track(["vault", "destroy"], joinReporter);
	private debounceTimers = this.track(["destroy"], new Map<string, number>(), (timer) =>
		this.time.clearTimeout(timer),
	);
	/** Paths that newly degraded (ok/none -> frontmatter issue) since the last
	 *  flush, awaiting the debounced Notice below. */
	private pendingDegraded = this.track(["destroy"], new Set<string>());
	private degradedNoticeTimer: number | null = null;
	private ignorePatterns: string[] = [];
	private syncAnywayFolders: string[] = [];
	private pushing = this.track(["destroy"], new Set<string>());
	/** Per-path echo-suppression markers (#358). Replaces three parallel
	 *  path-keyed TTL maps — `recentlyPushed`, `remotelyDeleted`,
	 *  `recentlyFlushed` — with one object per file. See synced-file.ts for the
	 *  meaning of each marker and why `flushed` must stay distinct from `pushed`.
	 *  Unlike the maps it replaces, its timers are cancelled on teardown.
	 *
	 *  Vault-scoped: the markers are PATH-keyed, so one stranded from the old
	 *  vault suppresses a real event for the same path in the new one — push
	 *  `Notes/a.md` to vault A, switch within the 5s echo window, and vault B's
	 *  DIFFERENT note at that path is dropped as an echo. `remotelyDeleted` has
	 *  the same shape and swallows a genuine user delete. It escaped the
	 *  registry only because it is a composed object rather than a Map. */
	private readonly files = this.track(
		["vault", "destroy"],
		new SyncedFileTable({
			setTimeout: (cb, ms) => this.time.setTimeout(cb, ms),
			clearTimeout: (id) => this.time.clearTimeout(id),
		}),
	);
	/** note_ids THIS device recently deleted. Both CRDT convergence paths
	 *  (the op-log replay's `applyOp` and `applyPushedNoteUpdate`'s fan-out)
	 *  refuse to resurrect an id in here for RECENT_DELETE_COOLDOWN_MS. A stale
	 *  UPSERT replayed (or fanned out) before the server's tombstone lands would
	 *  otherwise re-materialize a just-deleted note; a later tombstone op still
	 *  applies. Keyed by note_id (the key both paths check by), unlike the
	 *  path-keyed offline-queue `hasPendingDelete` guard which only covers a
	 *  delete STILL queued (this covers one already sent/dequeued). */
	private recentlyDeleted = this.track(
		["vault", "destroy"],
		new Map<string, { timer: number; path: string }>(),
		({ timer }) => this.time.clearTimeout(timer),
	);
	private pulling = false;
	private lastSync = "";
	private ctimeSweepVaultId = "";
	private ctimeSweepRunning = false;
	/** A failed sweep is not retried again this session (no hammering a 429/404). */
	private ctimeSweepTried = false;
	/** Notes crdt_created after the sweep, awaiting a batched ctime send. Vault
	 *  paths, so a switch drops them (the timer then fires on an empty map). */
	private pendingCtimes = this.track(["vault", "destroy"], new Map<string, number>());
	private ctimeFlushTimer: number | null = null;
	private lastError = "";
	private offline = false;
	/** True from going offline until a catch-up that STARTED after that reached the
	 *  end of the feed. Held REST replays wait on it: the server may have moved
	 *  their path while we were away (a folder rename), and a replay to the old
	 *  path forks the note and resurrects the folder.
	 *
	 *  Set by: going offline, and by `gateRestReplaysAtStartup` (a reload with
	 *  REST replays still queued). Cleared by exactly these events:
	 *   1. a complete `catchupViaSeqReplay` session of the current epoch;
	 *   2. a REST-only session: no catch-up port AND no join owed (`joinOwed`
	 *      false), so no catch-up will ever exist and nothing is held;
	 *   3. `CATCHUP_MISS_CAP` (3) flush attempts passed without 1 happening. A
	 *      session whose socket never joins gets its triggers from the poll
	 *      (`pollFlush`, every 5 min, so about 15 min) and from health-check
	 *      successes; this also bounds a startup join that never arrives. The
	 *      replay then goes out; if the server refuses the old path (409) it is
	 *      re-held, not parked (`releasedUnpulled`), until a pull moves the file
	 *      and the file-gone branch re-keys it by note id. Misses are NOT reset
	 *      by going offline, so a flapping link cannot starve the queue.
	 *
	 *  There is no retry timer: every flush trigger is an event (catch-up
	 *  complete, socket join, health-check success, and the periodic
	 *  FALLBACK_POLL_MS catch-up in main.ts, whose completion releases held
	 *  entries, and `pollFlush`, its flush leg for sessions where no catch-up
	 *  can complete), so a held replay costs no wall-clock polling and the sim's
	 *  drain quiesces. A re-held edit therefore DEPENDS on one of those events
	 *  (on an idle joined socket: the next poll). An edit is always on the
	 *  server, still queued, or surfaced as an issue after `STALE_HOLD_ISSUE_AT`
	 *  refused attempts (it stays queued). */
	private catchupPending = false;
	private catchupEpoch = 0;
	private catchupMisses = 0;
	/** Startup: the persisted queue holds REST replays and the channel join (which
	 *  sets the catch-up port) has not resolved yet, so "no port" means "not yet",
	 *  not "REST-only". Cleared by: the gate clearing (complete catch-up) or the
	 *  miss cap (the join never arrived). */
	private joinOwed = false;
	/** The cap released the gate without a pull: the paths in the queue may still
	 *  be stale. A 409 on a replay in this state re-holds it (see
	 *  `holdAfterStaleRelease`) instead of parking it. Cleared by the same event
	 *  as `catchupPending`: a complete catch-up. */
	private releasedUnpulled = false;
	/** Re-holds per path since the last complete catch-up (bounds the silence). */
	private staleHolds = this.track(["vault", "destroy"], new Map<string, number>());
	private healthCheckTimer: number | null = null;
	/** Consecutive failed health probes — drives exponential backoff. */
	private healthCheckFailures = 0;
	/** In-flight queue flush, for single-flight coalescing (see flushQueue). */
	private flushInFlight: Promise<number> | null = null;
	/** Fires the drain when the earliest backed-off queue entry comes due.
	 *  Without it a backoff only ended when something unrelated flushed. */
	private queueRetryTimer: number | null = null;
	private ready = false;
	/** Callers of whenReady() parked until setReady. */
	private readyWaiters: Array<() => void> = [];
	/** When true, all sync actions (file events, stream events, bulk methods)
	 *  short-circuit to a no-op. Controlled by the plugin layer based on
	 *  whether the user has accepted a sync direction in SyncPreviewModal for
	 *  the current auth+vault fingerprint. */
	private syncBlocked = false;
	/** performance.now() when the gate last closed (monotonic: a clock step
	 *  or NTP jump can't make the wait negative); kept across repeat closes so the wait is the
	 *  whole stall, not the time since the latest idempotent re-check. */
	private blockedSince: number | null = null;
	/** Whether THIS gate closure has already announced itself. One notice per
	 *  closure: the gate stays shut until the user acts, and a nag on every
	 *  keystroke is how a useful message becomes one people dismiss on sight. */
	private blockedEditReported = false;
	/** Announce a gate-blocked edit. Set by main.ts; unset in tests and in any
	 *  headless construction, so the engine stays usable without a UI. */
	onSyncBlockedEdit?: () => void;
	private readonly pushSlots = new Semaphore(5);
	/** Room-free doc-state reads a bulk revive may have in flight at once: a
	 *  7k-note folder restore otherwise fires 7k at one channel. */
	private readonly revivedDocReads = new Semaphore(4);
	/** Heal rooms open at once for IDLE notes (Engram#2242, `IDLE_HEAL_ROOMS`). */
	private readonly idleHealRooms = new Semaphore(IDLE_HEAL_ROOMS);
	/** Idle notes queued for a heal slot. Being in here IS the pending-repair
	 *  mark: the note fires when a slot frees. Cleared by the fire. */
	private readonly idleHealWaiting = this.track(
		["vault", "destroy"],
		new Map<string, { path: string; reason: HealRoomReason }>(),
	);
	/** Idle notes holding a heal slot. Cleared when the room CLOSES
	 *  (`releaseHealRoom` -> `freeHealSlot`). A sweep hands the slot back
	 *  directly: the rooms belong to the old vault's channel. */
	private readonly idleHealSlots = this.track(
		["vault", "destroy"],
		new Map<string, HealSlot>(),
		(slot) => {
			this.time.clearTimeout(slot.timer);
			this.idleHealRooms.release();
		},
	);
	/** Heals asked for while the note's room was still open; queued again when
	 *  it closes. Cleared by that re-queue. */
	private readonly idleHealRefire = this.track(
		["vault", "destroy"],
		new Map<string, HealRoomReason>(),
	);
	/** Idle heal rooms OPENED since the last report, by reason. */
	private readonly healRoomsOpened = this.track(
		["vault", "destroy"],
		new Map<HealRoomReason, number>(),
	);
	private healRoomsUnreported = 0;
	private healRoomsRetried = 0;
	/** Heal rooms that timed out for a note since it last converged. Cleared by
	 *  a STEP2 for it (`commitCrdtConvergence`). */
	private readonly healRetries = this.track(["vault", "destroy"], new Map<string, number>());
	/** A timed-out note's next try, on its backoff. Cleared when it fires. */
	private readonly healRetryTimers = this.track(
		["vault", "destroy"],
		new Map<string, { timer: number; path: string; reason: HealRoomReason }>(),
		(pending) => this.time.clearTimeout(pending.timer),
	);
	/** Token bucket for idle heal-room starts; `at` null until first use. */
	private readonly healRoomBucket: { tokens: number; at: number | null } = {
		tokens: HEAL_ROOM_BURST,
		at: null,
	};
	/** >0 while a bulk sweep (pushAll / fullSync) is running. Queue entries it
	 *  produces get Background priority — see priorityForPath. */
	private bulkDepth = 0;
	readonly queue: OfflineQueue = new OfflineQueue();

	/** Per-file sync metadata (content hash + server version).
	 *  Used to detect whether the user actually modified a file since
	 *  the last sync (Obsidian sets mtime to "now" on vault.modify(),
	 *  making mtime-based detection unreliable). */
	private syncState = this.track(["vault"], new Map<string, FileSyncState>());
	/** Heal uploads started in the current catch-up pass (handleBlobMissing). */
	private blobHealsThisPass = 0;
	/** Paths with a heal attempt in flight: the synchronous claim. */
	private readonly blobHealsInFlight = this.track(["vault", "destroy"], new Set<string>());
	/** Per-pass heal budget. A field only so tests can shrink it. */
	private blobHealBudget = BLOB_HEAL_PUSHES_PER_PASS;

	/** Vault events that arrived while the gate was closed or before setReady
	 *  (#247), in event order. Dropping them lost deletes and turned renames
	 *  into duplicates. Replayed by replayGateJournal; vault-scoped, so a vault
	 *  change never replays one vault's events into another.
	 *  ponytail: in memory only, so events in a window that spans a restart are
	 *  still lost; persist it if that window turns out to matter. */
	private gateJournal = this.track(["vault", "destroy"], new Set<GateEvent>());
	/** Per path, how many renames away from it and deletes of it are journaled and
	 *  not applied. A note the id map has there has left it already. */
	private waitingLeaves = this.track(["vault", "destroy"], new Map<string, number>());
	/** Notes with a write held back by such an event. */
	private writesAfterLeave = this.track(["vault", "destroy"], new Set<string>());
	/** Tests shorten it. */
	private heldWriteLimitMs = DISK_LIMIT_MS;
	/** Paths edited while the gate was OPEN but a backlog was still draining.
	 *  Order-free: they re-fire through handleModify once it has drained. */
	private gateModified = this.track(["vault", "destroy"], new Set<string>());
	private gateReplay: Promise<void> | null = null;
	/** Bumped by every discard (incl. vault reset) so an in-flight drain stops. */
	private gateEpoch = 0;
	/** Event-driven replays stay off until an owner has run the first one, so
	 *  startup's replay runs after its id-map reconcile, not before it. */
	private gateKicksArmed = false;
	private gateSaveTimer: number | null = null;

	/** The server vaultId that the current syncState belongs to. lastSync and
	 *  per-file hashes are scoped to one server vault; if the active vault
	 *  changes out from under us, this stale bookkeeping must be invalidated
	 *  or fullSync compares against the wrong vault and pushes nothing / wrong
	 *  files. `null` means "not yet recorded" (fresh install or pre-upgrade
	 *  data) and is adopted without wiping. */
	private syncStateVaultId: string | null = null;

	/** Monotonic identity-swap counter (#283). Bumped by main.ts on every OAuth
	 *  token save/clear — the points where `this.api`'s auth provider is swapped.
	 *  A destructive manifest-diff reconcile captures this before fetching the
	 *  manifest and refuses to trash if it changed while the fetch was in flight:
	 *  a manifest resolved across an identity swap can be a stale snapshot that
	 *  omits live notes, and trashing those as "server-deleted" is data loss.
	 *  Same-vault token refresh (test_48) can't be caught by the vaultId guard,
	 *  so this is a separate, swap-precise signal. */
	private authGeneration = 0;

	/** Bumped by every per-vault wipe (`wipePerVaultState`). A manifest read for
	 *  one vault captures it and applies nothing once it moved: the wipe clears
	 *  the id map IN PLACE, so comparing map objects cannot see a switch. */
	private vaultGeneration = 0;

	/** The one guard for "this read belongs to the vault that was active when
	 *  it started". Take the fence BEFORE the first await whose result is
	 *  vault-scoped (a manifest, an op-log page, a create ack, a blob); after
	 *  every await, return without writing per-vault state, binding an id,
	 *  moving or trashing a file once it reports true. */
	private vaultFence(): () => boolean {
		const generation = this.vaultGeneration;
		return () => this.vaultGeneration !== generation;
	}

	/** This user's server content_hash for EMPTY content, learned from an
	 *  authoritative op-log ROW that carries "" beside its hash (the hash is a
	 *  per-user HMAC — underivable client-side but deterministic; the old
	 *  learn-by-fetch died with the Phase E3 REST purge). Lets the ingress
	 *  guard trust inline-empty bodies carrying this exact hash. Session-
	 *  scoped; a stale value after a DEK rotation or account swap stops
	 *  matching, and the distrusted event routes to the op-log catch-up —
	 *  the failure direction is a replay round-trip, never a 0-byte write. */
	private emptyContentHash: string | null = null;

	/** Optional base content store for 3-way merge (Step 2+). */
	baseStore: BaseStore | null = null;

	/** The body the CRDT discovery leg wrote from a catch-up row, while the
	 *  doc is still history-less. It is the base both a local disk edit and
	 *  the genesis fan-out descend from, so `adoptHistoryLessNote` can 3-way
	 *  merge a real divergence instead of keeping both. Kept out of
	 *  `baseStore` on purpose: `lcaFor` feeds that to every later merge and a
	 *  CRDT flush never refreshes it (#544 stale-base class). Read once, and
	 *  only when its hash equals the recorded baseline. Cleared once the adopt
	 *  gives the doc history, after DISCOVERY_BASE_TTL_MS, and oldest-first
	 *  past the char cap. */
	private discoveryBaseChars = 0;
	private discoveryBases = this.track(
		["vault", "destroy"],
		new Map<string, { text: string; at: number }>(),
		(entry) => {
			this.discoveryBaseChars -= entry.text.length;
		},
	);

	/** Notes whose local edit the load gate holds (`loadServerState`), so a
	 *  failed load can be retried on rejoin (`retryHeldLocalEdits`). Cleared
	 *  when the load lands, or with the vault. The edit itself stays on disk. */
	private heldForServer = this.track(["vault", "destroy"], new Set<string>());
	/** In-flight `loadServerState` per note: a burst of edits makes one read. */
	private serverLoads = this.track(["vault", "destroy"], new Map<string, Promise<void>>());

	/** Persisted set of server-side "explicit empty folder" markers. Owned by
	 *  the plugin layer (main.ts) and assigned after construction, matching the
	 *  baseStore pattern. */
	explicitFolders: ExplicitFolders | null = null;

	/** Called whenever sync status changes (for status bar updates). */
	onStatusChange: ((status: SyncStatus) => void) | null = null;

	/** Called after each batch during pushAll/pullAll to report progress. */
	onSyncProgress: ((progress: SyncProgress) => void) | null = null;

	/** Fired (fire-and-forget) when a sync step swallows an error to keep the
	 *  flow alive — the swallowing is deliberate (one bad file must not abort a
	 *  sync), but a vault-scoped HTTP 404 buried this way is how a DEAD VAULT
	 *  presents, and the dead-vault self-heal (main.ts healDeadVault) can only
	 *  run if it sees the error (review finding 2). */
	onVaultScopedError: ((e: unknown) => void) | null = null;

	/** Last-known plan/entitlement state, fed by the channel's `onPlanState`
	 *  callback (user-topic join reply + `subscription_activated`). Drives the
	 *  upgrade-triggered re-sync of plan-skipped attachments. Null until the
	 *  first plan event arrives (or an older backend that never sends one). */
	private planState: PlanState | null = null;

	/** Set by main.ts to persist plan state to settings when it changes. */
	onPlanStatePersist: ((p: PlanState) => void) | null = null;

	/** Optional sync log — receives an entry for each push/pull outcome. */
	syncLog: SyncLog | null = null;

	/** Optional CRDT manager — when set, markdown saves route through it instead
	 *  of the full-document pushNote POST. dbPrefix must equal the active vaultId
	 *  for IndexedDB namespacing; the CRDT doc itself is keyed by the note's bare
	 *  note_id, matching the backend's note_id lookup. */
	private crdt: ProviderRegistry | null = null;

	/** Wire (a subset of) the CRDT ports in one call — see CrdtPorts. Only
	 *  keys present in the patch are assigned, so each lifecycle stage names
	 *  exactly what it wires (or clears, via explicit null). */
	setCrdtPorts(ports: CrdtPorts): void {
		if ("manager" in ports) {
			this.crdt = ports.manager ?? null;
			// Optional call: partial test doubles.
			this.crdt?.setMergeGuard?.({
				keepDiskEdit: async (noteId) => {
					// The write behind this merge takes the edit in, on the server's
					// text. Taken in first, the two would be concurrent changes, and
					// those can mix into a text neither device had (#835).
					if (this.editAwaitsServer(noteId)) return true;
					if (await this.captureDiskDrift(noteId)) return true;
					// The refused bytes are asked for again, paced by the heal pool.
					const path = this.noteIdMap?.pathForId(noteId);
					if (path) this.socketConverge(path, noteId, "kept_disk_edit");
					return false;
				},
				inLane: (noteId, fn) => this.serial.run(noteId, fn),
			});
		}
		if ("deviceId" in ports) this.deviceId = ports.deviceId ?? null;
		if ("noteIdMap" in ports) {
			this.noteIdMap = ports.noteIdMap ?? null;
			this.bindNoteIdMapHooks(this.noteIdMap);
		}
		if ("enrollment" in ports) this.crdtEnrollment = ports.enrollment ?? null;
		if ("create" in ports) this.crdtCreate = ports.create ?? null;
		if ("delete" in ports) this.crdtDelete = ports.delete ?? null;
		if ("enqueue" in ports) {
			const enqueue = ports.enqueue ?? null;
			// A queued create carries the note's CURRENT path, not the one its
			// failed send was for. The queue keeps one op per docId (newest wins),
			// so a create that failed for a path the note has since been renamed
			// away from otherwise replaced the rename's own create, and the replay
			// recreated the note at the old path, dragging the file back with it.
			this.crdtEnqueue = enqueue
				? (op) => {
						if (op.kind !== "create") return enqueue(op);
						const path = this.noteIdMap?.pathForId(op.docId) ?? op.path;
						this.markQueuedNewFile(path);
						return enqueue({ ...op, path });
					}
				: null;
		}
		if ("capGate" in ports) {
			this.notesCapGate = ports.capGate ?? null;
			if (this.notesCapGate) {
				this.notesCapGate.hasFolder = (folder) => this.serverHasFolder(folder);
				this.notesCapGate.onFolderRefused = (folder) => this.markFolderRefused(folder);
			}
		}
		if ("live" in ports) this.crdtLive = ports.live ?? null;
		if ("liveBound" in ports) this.isLiveBound = ports.liveBound ?? (() => false);
		if ("viewed" in ports) this.isViewed = ports.viewed ?? (() => false);
		if ("catchupSince" in ports) this.crdtCatchupSince = ports.catchupSince ?? null;
		if ("docState" in ports) this.crdtDocState = ports.docState ?? null;
		if ("docUpdate" in ports) this.crdtDocUpdate = ports.docUpdate ?? null;
		if ("docUpdateDiffs" in ports)
			this.crdtDocUpdateDiffs = ports.docUpdateDiffs ?? (() => false);
		if ("release" in ports) this.crdtRelease = ports.release ?? null;
		if ("folderOp" in ports) this.folderOpPort = ports.folderOp ?? null;
	}

	setCrdtManager(mgr: ProviderRegistry | null): void {
		this.setCrdtPorts({ manager: mgr });
	}

	/** This install's opaque device id (main.ts mints + persists it; the API
	 *  client sends it as X-Device-Id on every REST call). The server stamps
	 *  it into `note_changed` delete broadcasts (#970) so we can drop our own
	 *  fanout echoes — the origin-attributed guard used below (and by the
	 *  editor-detach/rebind wiring just after it). Null in tests/older
	 *  callers: the drop is then skipped. */
	private deviceId: string | null = null;

	setDeviceId(id: string | null): void {
		this.setCrdtPorts({ deviceId: id });
	}

	/** Detaches every live editor binding (CrdtLiveViews.detachAll, wired by
	 *  main.ts). Replace-remote's crdtDelete destroys Y.Docs whose files stay
	 *  on disk and may be OPEN — unlike the WS-delete path, no trashFile
	 *  closes the view, so a still-attached binding would write keystrokes
	 *  into a destroyed doc (the never-span-a-load class,
	 *  crdt-editor-bind-race-pollution.md). Bindings re-establish via the
	 *  normal refresh events; meanwhile edits flow through handleModify as
	 *  plain pushes.
	 *
	 *  DEAD as of #258 (main.ts:443 — "the old setCrdtEditorDetach /
	 *  setCrdtEditorRebind wiring is gone"): nothing reads this field any more.
	 *  The setter is retained because it is still part of the harness-facing
	 *  surface — engram/e2e/headless/run.ts:330 and tests/sim/replica.ts:447
	 *  both call it. Removing the pair therefore needs a paired backend PR. */
	/** No-op harness-compat shim (paired-cleanup pending): the field and port
	 *  behind this were deleted — nothing ever read them. engram/e2e/headless/
	 *  run.ts:330 and tests/sim/replica.ts:447 still call the setter, so it
	 *  stays until a paired backend PR drops those calls. */
	setCrdtEditorDetach(_fn: (() => void) | null): void {}

	/** No-op harness-compat shim, same shape as `setCrdtEditorDetach` above.
	 *  The field and port behind it are gone: the CM6 ViewPlugin
	 *  (live-binding.ts) re-resolves path -> note_id on every update and
	 *  re-attaches itself, so nothing external ever needs to rebind an editor.
	 *  engram/e2e/headless/run.ts:331 and tests/sim/replica.ts:448 still call
	 *  this setter, so it stays until a paired backend PR drops those calls. */
	setCrdtEditorRebind(_fn: ((path: string) => void) | null): void {}

	/** Path -> note_id sidecar (Task 4, `src/crdt/note-id-map.ts`). Owned by
	 *  main.ts (persisted in data.json); wired here so pushFile can mint/send
	 *  client_id for new notes, the pull path can learn ids, and handleRename
	 *  can keep the mapping stable across a move (Task 5). Null in tests/older
	 *  callers that never wire it — id-minting and pull-learning are then
	 *  simply skipped (pre-existing legacy path-keyed behavior). */
	private noteIdMap: NoteIdMap | null = null;

	/** The id-map hooks the engine owns, wired wherever the map is: main.ts
	 *  hands it over through `setCrdtPorts`, never `setNoteIdMap`, so a hook
	 *  wired only there never runs in production (the folder-op commit hold
	 *  shipped dead in 55611f45: e2e run 44006602418; the relocate handler
	 *  below sat in `setNoteIdMap` from #441 to Engram-obsidian#715, so every
	 *  map-only claim moved the id and left the file behind: e2e run
	 *  44516034894). Optional calls: suites pass structural doubles for this
	 *  port. */
	private bindNoteIdMapHooks(map: NoteIdMap | null): void {
		// A pending folder op's moves stay local until the op leaves the queue:
		// the shared index is what the server derives rows from and what peers
		// read their maps from (see SyncStore.holdsCommit).
		map?.setCommitHold?.((p) => this.folderOps.touches(p));
		// Follow identity with the bytes. The store reports a claim MOVING; this
		// engine owns the vault, so it performs the corresponding file move.
		map?.setRelocateHandler?.((from, to, _id, remote) => {
			// RECORD FIRST, move second. The move can lose: a concurrent flush or
			// the discovery create may reach the new path first, and then this
			// rename finds the target occupied and gives up -- which is exactly how
			// a rename degraded into create-here + trash-there. The record is what
			// lets whoever DOES materialize the path turn its create into a move,
			// so the outcome no longer depends on who wins.
			this.rememberRelocation(normalizePath(from), normalizePath(to));
			// A REMOTE claim only records. The server re-keys every note of a
			// folder it moved BEFORE `folder_changed`, so moving each file here
			// turned one folder rename into N file moves, left files with no id
			// (attachments) behind, and made the folder's own move find its
			// target taken (e2e test_107 one-folder-op case). The folder move
			// reads the record (`fileOfNote`); a single note's move is followed
			// when its row materializes, as before.
			if (!remote) void this.renameFollowingIdentity(from, to);
		});
	}

	/** Tests' shorthand for `setCrdtPorts({ noteIdMap })`. */
	setNoteIdMap(map: NoteIdMap | null): void {
		this.setCrdtPorts({ noteIdMap: map });
	}

	/** Move a note's file to follow a relocation of its identity.
	 *
	 *  A rename arrives as identity first: some path now claims a note that lived
	 *  somewhere else. The map is updated early (the doc-ready announce,
	 *  discovery) and the file is not, so by the time the rename's upsert is
	 *  applied `pathForId` already reports the new location -- the relocation
	 *  check sees nothing to do, the create branch finds the target empty and
	 *  writes a NEW file, and the rename's delete leg trashes the old one. The
	 *  note survives with its id and loses its file identity: open tabs close,
	 *  backlinks and creation date reset. That is the "it deleted and remade my
	 *  note" report.
	 *
	 *  Doing it here means the move happens the moment identity moves, whichever
	 *  path moved it, instead of being reconstructed later from a delete/create
	 *  pair that no longer carries both halves.
	 *
	 *  `vault.rename`, deliberately, NOT `fileManager.renameFile`: the server has
	 *  already rewritten links for a rename it originated, and renameFile would
	 *  rewrite them a second time (the exactly-one-rewriter invariant).
	 *
	 *  Best effort by construction. If the source is gone the move already
	 *  happened (a local rename this device performed reaches the store the same
	 *  way, after Obsidian moved the file). If the target is occupied, something
	 *  else materialized it and overwriting is not this function's call -- the
	 *  existing convergence paths own that. */
	/** New path -> the path its note came from, for as long as a materialization
	 *  might still arrive. Bounded by a TTL: a note that is never materialized at
	 *  the new path must not pin a stale origin forever, or a LATER genuine
	 *  create at that path would be turned into a move of an unrelated file. */
	private relocatedFrom = this.track(
		["vault", "destroy"],
		new Map<string, { from: string; timer: number }>(),
		({ timer }) => this.time.clearTimeout(timer),
	);

	/** note_id -> where THIS engine last put that note's file.
	 *
	 *  An engine-owned id->file binding, separate from the shared identity map. It exists because
	 *  the shared map cannot answer "where is this note's file" during a rename --
	 *  a claim erases the old key by design, which is precisely what makes a
	 *  rename indistinguishable from a note appearing from nowhere.
	 *
	 *  It supersedes the `data.json` cache fallback, which only ever knew notes
	 *  present at load: a note learned during the session is written to the
	 *  store's overlay, never its seed cache, so a rename of a freshly-received
	 *  note had no origin to recover and recreated the file. Caught by e2e
	 *  test_93 (inode changed), invisible to a manual test on a note that
	 *  predated a plugin reload.
	 *
	 *  Best-effort by nature -- an in-memory record of what this process did, not
	 *  an authority. Consumers verify against the disk before acting on it. */
	private fileForNote = this.track(["vault", "destroy"], new Map<string, string>());

	/** Record that `path` currently holds whichever note claims it. Called after
	 *  this engine puts a note's bytes somewhere: a create, a move, a local
	 *  rename. Cheap enough to call on every write, and a miss only costs the
	 *  recreate this exists to avoid. */
	private rememberFileFor(path: string): void {
		const at = normalizePath(path);
		const id = this.noteIdMap?.get(at) ?? null;
		if (id) this.fileForNote.set(id, at);
	}

	/** Remember where a note came from, for as long as a materialization might
	 *  still arrive. The expiry timer is HELD, not fired and forgotten: every
	 *  other TTL map here is swept by `destroy()`, and one that is not leaves
	 *  timers firing against a torn-down engine after a plugin reload. That is
	 *  the exact trap `SyncedFileTable` was written to close -- "adding a fourth
	 *  marker meant remembering to add a fourth loop" -- so this one holds its
	 *  handle and is swept with the rest. */
	private rememberRelocation(from: string, to: string): void {
		const existing = this.relocatedFrom.get(to);
		if (existing) this.time.clearTimeout(existing.timer);
		this.relocatedFrom.set(to, {
			from,
			timer: this.time.setTimeout(() => this.relocatedFrom.delete(to), RELOCATION_MEMORY_MS),
		});
	}

	/** Fallback origin for a note being materialized at `target`, for the case
	 *  `relocatedFrom` never saw the move.
	 *
	 *  The live record only exists when the relocation ran through the store's
	 *  claim path. In the field the map is reached other ways -- the doc-ready
	 *  announce, catch-up, discovery -- and then the move is already done by the
	 *  time anything observable happens, with no record of where the note came
	 *  from. data.json's cached mapping is not erased by a claim, so it still
	 *  remembers, and this asks it.
	 *
	 *  Strictly a hint: the cache is a load-time snapshot, so the candidate is
	 *  returned only if a file is actually sitting there. The caller additionally
	 *  requires `target` to be empty before moving anything. */
	private staleOriginFor(target: string): string | undefined {
		const id = this.noteIdMap?.get(target) ?? null;
		if (!id) return undefined;
		// The registry first: it knows notes learned this session, which the
		// data.json cache never does. Both are hints, and both go through the same
		// verification below.
		const remembered = this.fileForNote.get(id);
		const candidates = [
			...(remembered && remembered !== target ? [remembered] : []),
			...(this.noteIdMap?.priorPathsForId?.(id) ?? []),
		];
		for (const candidate of candidates) {
			const at = normalizePath(candidate);
			if (at === target) continue;
			// A non-vault prior path is a file opened from outside the vault
			// whose id leaked into the map: never a move source.
			if (!isVaultPath(at)) continue;
			// The remembered path may have been REUSED by a different note since
			// the snapshot was taken. Moving it then would hand one note's file to
			// another -- silent data loss, and worse than the recreate this exists
			// to avoid. Only an unclaimed path, or one still claimed by this same
			// note, is safe to move.
			const holder = this.noteIdMap?.get(at) ?? null;
			if (holder && holder !== id) continue;
			// EVIDENCE: this engine must have synced that path itself. A note the
			// user created locally and never synced carries NO claim, so the check
			// above waves it through -- and a path we vacated is exactly where a
			// user is likely to make one ("Foo.md" again). Moving it would hand
			// their file to a different note. Sync evidence is the cheap
			// discriminator (no read), and its absence fails toward an ordinary
			// create, which is recoverable.
			// Either form of bookkeeping counts. Requiring sync-state alone would
			// gate the recovery on state that other paths legitimately drop, and
			// this fallback is the ONLY thing standing between a remote rename and
			// a recreate -- narrowing it too far silently reinstates the bug. A
			// stranger's never-synced file has neither.
			if (!this.isTracked(at) && !this.baseStore?.get(at)) continue;
			if (this.app.vault.getFileByPath?.(at)) return at;
		}
		return undefined;
	}

	/** True when nothing is left at `from` for this move (moved, or no file
	 *  there); false when the target is taken or the rename failed. */
	private async renameFollowingIdentity(from: string, to: string): Promise<boolean> {
		const src = normalizePath(from);
		const dest = normalizePath(to);
		if (src === dest) return true;
		// Never move a file that is not in the vault (one opened from outside
		// it), and never move one out. Nothing of ours is at `src`, so true.
		if (!isVaultPath(src)) return true;
		if (!isVaultPath(dest)) return false;
		const file = this.app.vault.getFileByPath?.(src);
		if (!file) return true;
		if (this.app.vault.getAbstractFileByPath?.(dest)) {
			rlog().warn(
				"pull",
				`Identity move skipped, target taken: ${noteRef(src)} -> ${noteRef(dest)}`,
			);
			return false;
		}
		try {
			const folder = parentFolder(dest);
			if (folder) await this.ensureFolder(folder);
			// Obsidian fires a vault `rename` for this move exactly as it would for
			// a user drag; without the marker the echo is pushed back as a fresh
			// rename. Marked on BOTH ends -- the event carries both, and which one
			// a guard reads depends on the caller.
			this.files.mark(src, "remotelyRenamed", ECHO_COOLDOWN_MS);
			this.files.mark(dest, "remotelyRenamed", ECHO_COOLDOWN_MS);
			this.assertInboundPath(dest, "file");
			await this.renameInVault(file, src, dest);
			// The move step: having moved the bytes, move the
			// bookkeeping that was filed under the old path. Skipping it is not
			// harmless — the rename echo guard below returns early precisely
			// BECAUSE it assumes the mover already did this ("the id map, base and
			// sync-state were all re-keyed by the mover"), so a mover that does not
			// leaves the merge base and sync-state stranded on a path that no
			// longer exists. The next convergence then has no common ancestor for
			// the note and resolves by writing a conflict copy.
			//
			// Same shape as the other mover: carry the base across (the content did
			// not change, only its name), then drop the old path's sync-state.
			// Done AFTER the rename, not before, so a failed move leaves the
			// bookkeeping intact rather than destroying state for a file that never
			// went anywhere.
			this.baseStore?.rename(src, dest);
			this.renamePath(src, dest, "remote");
			this.rememberFileFor(dest);
			rlog().info("pull", `Followed identity move: ${noteRef(src)} -> ${noteRef(dest)}`);
			// The move may have emptied a folder the server moved away: remove it
			// (removeEmptyFolders keeps user-intended empty folders).
			await this.removeEmptyFolders(src);
			return true;
		} catch (e) {
			this.files.clearMarker(src, "remotelyRenamed");
			this.files.clearMarker(dest, "remotelyRenamed");
			// Moved by someone else meanwhile: nothing is left here.
			if (normalizePath(file.path) !== src) return true;
			// Not fatal and not silent: the note still converges through the
			// create/delete pair, just without keeping its file identity.
			rlog().warn(
				"pull",
				`Identity move could not follow on disk (${noteRef(src)} -> ${noteRef(dest)}): ${errMsg(e, dest)}`,
			);
			return false;
		}
	}

	/** Populate `noteIdMap` authoritatively from the server manifest's
	 *  `{ id, path }` for every note, WITHOUT a full content pull (manifest is
	 *  id+path+hash only, ~µs/row server-side).
	 *
	 *  This is the fix for inbound CRDT updates stranding with "no known path"
	 *  after the id-keying cutover: live pull of an existing note is CRDT-only
	 *  and `onFlushToDisk` resolves the disk path via `noteIdMap.pathForId`. The
	 *  map was only ever rebuilt during a no-cursor `bootstrap()`, so a device
	 *  whose sync cursor is already set (every normal reconnect) never repaired
	 *  a stale map — `pathForId` returned null and every inbound frame was
	 *  dropped until a manual full sync. Reconciling from the manifest on connect
	 *  keeps the map authoritative so live pull just works.
	 *
	 *  Idempotent; `NoteIdMap.set` overwrites a stale/locally-minted id for a
	 *  path (the manifest is the source of truth). Returns mappings applied. */
	/** Server-authoritative path -> owning note_id snapshot, refreshed by
	 *  reconcileNoteIdMapFromManifest or (re)fetched on demand by
	 *  manifestOwnerOf. Used to verify the local map before DESTRUCTIVE ops
	 *  (moveIfIdRelocated's trash) — the local map itself can be cross-wired,
	 *  so it cannot vouch for itself. */
	/** The snapshot and its freshness stamp, as ONE sweepable unit.
	 *
	 *  They must move together. `owners` being null means "no trustworthy
	 *  snapshot" (callers get `undefined` and refuse to destroy); an EMPTY but
	 *  non-null map means "a fresh manifest says every path is absent", which
	 *  authorizes trashing. So a bare `.clear()` on the map alone would be
	 *  strictly worse than leaking it — which is exactly why this could not be
	 *  a plain tracked Map, and why it was the one collection that survived the
	 *  vault sweep (#1409 review). Encapsulated so it cannot be half-cleared.
	 *
	 *  `fetchedAt` stamps the last fetch ATTEMPT, success or failure, so a
	 *  manifest-less backend negative-caches instead of refetching per event. */
	private manifestOwners = this.track(["vault", "destroy"], {
		owners: null as Map<string, string> | null,
		fetchedAt: 0,
		clear(): void {
			this.owners = null;
			this.fetchedAt = 0;
		},
	});
	private static readonly MANIFEST_OWNERS_TTL_MS = 30_000;

	/** Paths whose id-keyed-move trash was REFUSED (ownership unknowable or
	 *  cross-wired). If such a path is genuinely a renamed-away old copy, the
	 *  refusal leaves a duplicate file no id references — nothing else would
	 *  ever clean it. Swept by the next reconcile against a fresh manifest:
	 *  absent from the manifest + unclaimed by the local map -> trash then. */
	private pendingOrphanSweep = this.track(["vault", "destroy"], new Set<string>());

	/** Who does the server say owns `path` (normalized)? Returns the owning id,
	 *  null when a FRESH manifest confirms the path is absent, or undefined
	 *  when ownership is unknowable (no manifest endpoint / fetch failed) —
	 *  callers must treat undefined as "not safe to destroy". Refreshes the
	 *  snapshot when older than the TTL; trash decisions are rare (renames),
	 *  so the refresh cost lands only on that cold path. */
	private async manifestOwnerOf(path: string): Promise<string | null | undefined> {
		const age = Date.now() - this.manifestOwners.fetchedAt;
		const fresh = this.manifestOwners.fetchedAt > 0 && age <= SyncEngine.MANIFEST_OWNERS_TTL_MS;
		if (!fresh) {
			this.manifestOwners.fetchedAt = Date.now();
			// A failed/absent refresh leaves NO trustworthy snapshot: keeping a
			// stale one would let its false "absent" answers authorize a wrong
			// trash. Refusing (undefined) is always recoverable; a trash is not.
			this.manifestOwners.owners = null;
			// A switch while the read is in flight makes it the old vault's
			// owners: caching them would answer the new vault's trash guard.
			const switched = this.vaultFence();
			try {
				const manifest = await this.api.getManifest();
				if (switched()) return undefined;
				if (manifest) this.cacheManifestOwners(manifest);
			} catch {
				// negative-cached by the attempt stamp above
			}
		}
		if (!this.manifestOwners.owners) return undefined;
		return this.manifestOwners.owners.get(path) ?? null;
	}

	/** Deliberately UNFILTERED by the ignore list. This answers "does a live
	 *  server note own this path?" for destructive-op guards (the id-keyed-move
	 *  trash and the orphan sweep below). Hiding an owner at an ignored path
	 *  would read as "path absent", which is exactly what authorizes a trash. */
	private cacheManifestOwners(manifest: ManifestResponse): void {
		this.manifestOwners.owners = new Map(
			manifest.notes.filter((n) => n.id).map((n) => [normalizePath(n.path), n.id as string]),
		);
		this.manifestOwners.fetchedAt = Date.now();
	}

	/** Trash files whose refused id-keyed-move turned out to be a genuine
	 *  rename after all: the path is absent from the (fresh) manifest and no
	 *  local id claims it — a duplicate old copy nothing else will clean.
	 *  A file whose text this device never synced goes to a conflict copy first
	 *  (#838); if that copy cannot be written, the file stays. */
	private async sweepPendingOrphans(): Promise<void> {
		// Each trash awaits; a vault switch in between would let the old vault's
		// decision trash a file of the new one.
		const switched = this.vaultFence();
		for (const p of [...this.pendingOrphanSweep]) {
			if (switched()) return;
			this.pendingOrphanSweep.delete(p);
			if (this.manifestOwners.owners?.has(p)) continue; // live server-side note
			if (this.noteIdMap?.get(p)) continue; // locally claimed again
			const file = this.app.vault.getFileByPath(p);
			if (!file) continue;
			const text = await this.keepUnsyncedText(p, file, switched);
			if (text === null) continue;
			await this.trashKeeping(file, text, p, switched);
			if (switched()) return;
			this.dropPath(p);
			rlog().info("pull", `Orphan sweep: trashed renamed-away duplicate ${p}`);
		}
	}

	/** Before `file` at `path` is trashed: keep its text as a conflict copy
	 *  unless this device already synced that text there. A CRDT note's recorded
	 *  hash need not be the text on disk, so this can copy a synced note; it
	 *  never loses an edit. Returns the text that is safe (for `trashKeeping`),
	 *  or null when it could not be kept or the vault switched.
	 *  `movedTo`: where the note lives now, when `file` is its old copy. */
	private async keepUnsyncedText(
		path: string,
		file: TFile,
		switched: () => boolean,
		movedTo?: MovedNote,
	): Promise<string | null> {
		let disk: string;
		try {
			disk = await this.app.vault.cachedRead(file);
		} catch (e) {
			rlog().warn("pull", `Kept ${noteRef(path)}, it cannot be read: ${errMsg(e, path)}`);
			return null;
		}
		return (await this.keepText(path, disk, switched, movedTo)) ? disk : null;
	}

	/** `keepUnsyncedText` for text already read from `path`. Text the moved note
	 *  holds is safe too, and a copy goes beside it. */
	private async keepText(
		path: string,
		disk: string,
		switched: () => boolean,
		movedTo?: MovedNote,
	): Promise<boolean> {
		// The switch cleared the synced rows, so any text would read as unsynced
		// and its copy would be uploaded to the new vault.
		if (switched()) return false;
		const hash = fnv1a(disk);
		const syncedAt = (p: string) =>
			this.baseStore?.get(p)?.content === disk ||
			(this.syncState.get(p)?.hash === hash && !this.isUnconfirmed(p, null));
		const synced =
			disk === "" ||
			syncedAt(path) ||
			(movedTo !== undefined &&
				(syncedAt(movedTo.path) ||
					movedTo.synced?.text === disk ||
					movedTo.synced?.hash === hash ||
					(await this.noteHolds(movedTo, disk))));
		if (switched()) return false;
		return (
			synced ||
			this.keepConflictCopy(
				movedTo?.path ?? path,
				disk,
				"renamed-away file has unsynced text",
				path,
			)
		);
	}

	/** True when the note's file or its CRDT doc holds `text`, or took it in. An unreadable
	 *  one answers false: the caller then keeps a copy. */
	private async noteHolds(note: MovedNote, text: string): Promise<boolean> {
		const holds = (t: string | undefined) =>
			t === text || (t !== undefined && this.isCanvasPath(note.path) && sameCanvas(t, text));
		const file = this.app.vault.getFileByPath(note.path);
		try {
			if (file && holds(await this.app.vault.read(file))) return true;
			if (holds(await this.crdt?.projectedText(note.noteId))) return true;
			return this.crdt?.hasTakenIn?.(note.noteId, text) === true;
		} catch {
			return false;
		}
	}

	/** The note at `file`'s path `from` lives at `note.path` now, where a file
	 *  already is: keep what only the old file holds, then `trash` it. True when
	 *  the old file is gone. When its text cannot be kept the file stays, as a
	 *  stuck move: with an id-less row a manifest pass reads it as deleted on
	 *  the server, and with neither a push uploads it as a second note. */
	private async putAwayOldCopy(
		from: string,
		file: TFile,
		note: MovedNote,
		switched: () => boolean,
		trash: (text: string) => Promise<void>,
	): Promise<boolean> {
		try {
			const text = await this.keepUnsyncedText(from, file, switched, note);
			if (switched()) return false;
			// Another rename brought it to the note's path meanwhile: it is no old copy
			// but the note's own file, and its text is "kept" only in itself (#868).
			if (normalizePath(file.path) !== from) return true;
			if (text !== null) {
				await trash(text);
				return !switched();
			}
		} catch (e) {
			this.files.clearMarker(from, "renamedAway");
			rlog().warn("pull", `Old copy not put away (${noteRef(from)}): ${errMsg(e, from)}`);
		}
		if (switched()) return false;
		if (!this.app.vault.getFileByPath(from)) return true;
		await this.noteStuck(from, note.noteId, note.path);
		if (switched()) return false;
		this.dropPath(from);
		return false;
	}

	async reconcileNoteIdMapFromManifest(): Promise<number> {
		if (!this.noteIdMap) return 0;
		// A manifest belongs to the vault it was read for. Every `set` below is
		// a claim published to the CURRENT vault's index room, so the read is
		// pinned to this engine's vault, and a vault switch at any await makes
		// the whole manifest foreign. Prod 2026-11-29: a stale REST vault put
		// vault A's 1,338 ids into vault B's room.
		const vault = this.settings.vaultId;
		const switched = this.vaultFence();
		const map = this.noteIdMap;
		const foreign = (): boolean => {
			if (this.settings.vaultId === vault && !switched() && this.noteIdMap === map) {
				return false;
			}
			rlog().warn("sync", "noteIdMap reconcile dropped: the vault changed mid-reconcile");
			return true;
		};
		const manifest = await this.api.getManifest(undefined, vault ?? undefined);
		if (!manifest) return 0; // pre-B1 backend: no manifest endpoint, nothing to reconcile
		if (foreign()) return 0;
		// Folders first: a folder another device moved moves here before any
		// note path in this manifest is read against the local map.
		await this.syncManifestFolders(manifest, switched);
		if (foreign()) return 0;
		this.cacheManifestOwners(manifest); // keep the destructive-op guard's snapshot fresh
		let applied = 0;
		// Every path the server currently holds a note at. Lets us tell a
		// CROSS-WIRE from an IN-FLIGHT RENAME below.
		const manifestPaths = new Set(manifest.notes.map((n) => n.path));
		for (const note of manifest.notes) {
			if (!note.id) continue; // pre-T3.6 backend omitted id — cannot map it
			// A note THIS device just deleted must not be re-mapped, however this
			// reconcile was reached. `ensureNoteIdMapped` skips tombstoned ids so
			// a `note_not_found` costs no fetch, but the other three callers
			// (wiring's stranded-flush drain, main's cold-start and manual
			// reconciles) come straight here — and a manifest fetched inside the
			// delete-wins window still lists the note, because the delete has not
			// landed or the snapshot predates it. Re-`set`ting it undoes
			// `handleDelete`'s `release()`: `sweepPendingOrphans` then sees the
			// path as locally claimed and skips it, and a later recreate at that
			// path adopts the buried id through `getOrMint` instead of minting.
			// Reconciling ANY id against a snapshot older than our own delete is
			// the engine believing stale news over a fact it authored (#491).
			if (this.isLocallyDeleted(note.id)) continue;
			const localPath = this.noteIdMap.pathForId(note.id);
			if (localPath === note.path) continue; // already correct — nothing to do
			if (localPath !== null && !manifestPaths.has(localPath)) {
				// The id maps to a path the server does NOT list. That's an
				// in-flight rename (or a local-only note) whose new path this
				// manifest snapshot hasn't caught up to — the local mapping is
				// newer. Re-setting the stale manifest path would clobber the
				// reverse index and resurrect the old path (test_10 regression).
				continue;
			}
			// Otherwise the manifest wins. Either the id is unknown locally
			// (drifted/empty map, or a wrong id minted by getOrMint), OR it is
			// cross-wired onto another note's real path (localPath is itself a
			// manifest path, owned by a different id). Both are data-loss vectors:
			// a stale/cross-wired pathForId sends inbound CRDT content to the wrong
			// file. Rebind to the authoritative path (set() evicts the stale
			// forward + reverse entries so the map stays a clean bijection).
			this.noteIdMap.set(note.path, note.id);
			applied++;
		}
		if (applied > 0) {
			await this.saveData({ noteIds: this.noteIdMap.toJSON() });
		}
		// The manifest in hand is as fresh as it gets — resolve any trashes the
		// destructive-op guard deferred while ownership was unknowable.
		await this.sweepPendingOrphans();
		return applied;
	}

	/** Coalesced LIVE id-map reconcile. Called when a crdt_doc_ready announce
	 *  names a note_id the map cannot resolve — the create-race signature:
	 *  another writer (MCP/web) owns the note under an id this device never
	 *  learned, so every announce/frame for it is undeliverable. Today's only
	 *  other heal is the cold-start reconcile, which leaves the note deaf for
	 *  the whole session. Runs the full manifest reconcile (already the
	 *  authoritative {id,path} source; per-id fetch not worth a new endpoint),
	 *  single-flight with one trailing rerun so an announce burst costs at most
	 *  two manifest fetches. */
	ensureNoteIdMapped(noteId: string): void {
		if (!this.noteIdMap || !noteId) return;
		// Intrinsic gate check (not caller-dependent): the reconcile this
		// triggers ends with sweepPendingOrphans, which can trashFile — never
		// run that while the sync gate is closed. Callers may also gate for
		// their own reasons, but safety must not depend on them remembering.
		if (this.syncBlocked) return;
		// Same rule, second trigger (#491): a note THIS device just deleted is
		// not map drift. `note_not_found` for a tombstoned id is the server
		// answering CORRECTLY — the row is gone because we removed it — and the
		// frame that provokes it is routine (a still-bound editor's in-flight
		// crdt_msg, which also throws NoteDestroyedError once teardownCrdtDoc
		// has run). Reconciling on it spends a whole-vault manifest sweep that
		// MOVES files (set → onRelocate → renameFollowingIdentity) and TRASHES
		// them (sweepPendingOrphans) to answer a question we already know the
		// answer to. Users saw a note flash into existence and delete itself.
		//
		// The delete unmaps the id, so the `pathForId` early return below stops
		// covering exactly the ids that need covering — this must come first.
		// `applyPushedNoteUpdate`'s fan-out path already gates on the same
		// tombstone, by the same key, before it calls this; the check belongs
		// HERE so no caller has to remember (see the gate note above).
		//
		// This one saves the pointless manifest FETCH. It is not the safety
		// boundary — `reconcileNoteIdMapFromManifest` has three other callers
		// and carries its own tombstone skip; see there.
		if (this.isLocallyDeleted(noteId)) return;

		if (this.noteIdMap.pathForId(noteId) !== null) return; // already mapped
		this.idMapReconcileInflight = this.idMapReconcile();
	}

	/** Re-drive the create for a note whose index claim the server cannot honour
	 *  (#1550).
	 *
	 *  THE STATE: `filemeta_v0` holds `path → note_id`, no server row exists for
	 *  that id, and the file is still on disk. `getOrMint` publishes a claim as
	 *  soon as it mints, without waiting for `crdt_create` to be acked, so any
	 *  create that fails to land leaves the claim behind. The note then exists on
	 *  exactly one device, every `crdt_msg` for it is dropped `note_not_found`,
	 *  and the server's projection worker retries the unresolvable entry forever
	 *  (`applied=0 unresolved=N`, permanently, for that whole vault).
	 *
	 *  Neither existing heal reaches it. `ensureNoteIdMapped` early-returns on
	 *  `pathForId !== null`, and for an orphan the mapping IS the claim — the id
	 *  vouches for itself. Even past that guard the manifest reconcile iterates
	 *  the notes the SERVER lists, so an id the server has never had appears
	 *  nowhere in it. This is a create that went missing, not a mapping that
	 *  drifted, and the repair for a missing create is to make it again.
	 *
	 *  ONLY CALLED FROM THE `note_not_found` REPLY (`wiring.ts`
	 *  `onCrdtNoteNotFound`), never from the `crdt_doc_ready` announce. That
	 *  matters: the reply is the SERVER stating it has no row for this id, which
	 *  is the only authoritative form of that fact available here. An earlier
	 *  revision hung this off `ensureNoteIdMapped`, which the announce path also
	 *  calls — and `hasServerNote` alone does NOT mean "the server lacks the
	 *  row", because a missing `crdtHead` is a routine state for a healthy note:
	 *  `renamePath` deliberately drops the head at the new path on every rename
	 *  (so `pushFile` takes the genesis branch), and the converge legs only mark
	 *  a note server-known when the staged content is non-empty (#339 — an empty
	 *  converged doc is not proof). An empty note that another device opens, or
	 *  any note inside the window after a rename, would have fired a spurious
	 *  create on every announce.
	 *
	 *  Re-created under the SAME id, deliberately, not a fresh mint: the local
	 *  Y.Doc holding the user's content is keyed by this id, and the existing
	 *  claim already names it. Creating the row under it makes all three sources
	 *  agree at once and carries the body up through the queue's genesis frame. A
	 *  re-mint would strand that doc and leave a second claim to clean up.
	 *
	 *  Gated exactly like every other `crdtEnqueue({kind:"create"})` site: an
	 *  ineligible path (canvas, non-markdown) or an over-cap note is kept OFF the
	 *  CRDT path by design and therefore never has a `crdtHead` — so without
	 *  these it would satisfy every condition here, build an over-cap genesis
	 *  frame, and burn the queue's whole retry budget before surfacing a drop to
	 *  the user. `stat.size` is the file's UTF-8 byte count, the same quantity
	 *  `exceedsCrdtNoteLimit` measures, without reading the file.
	 *
	 *  ONCE PER ID PER SESSION. The durable queue owns retrying a create that
	 *  fails; re-enqueuing on every subsequent `note_not_found` would add nothing
	 *  but a Loki warn per reconnect. Every sibling heal in this file is
	 *  similarly bounded (see `healCooldownMs`).
	 *
	 *  TRIGGER REQUIREMENT worth knowing: this needs a `crdt_msg` to go out for
	 *  the orphan, and `canSendLive` holds ordinary ops behind `hasServerNote`.
	 *  What escapes is a handshake — so the note must be enrolled: open in an
	 *  editor, or a queued held edit whose room-free delivery failed and fell
	 *  back to `socketConverge` (in the 2026-09-01 prod case this was the
	 *  since-removed `reEnrollUnsent`, on every reconnect). An orphan that is
	 *  never opened and never edited is not reached from here. */
	repairOrphanedClaim(noteId: string): boolean {
		if (!this.crdtEnqueue || !this.crdt) return false;
		if (this.repairedClaims.has(noteId)) return false;
		const path = this.noteIdMap?.pathForId(noteId);
		if (!path || this.hasServerNote(noteId)) return false;
		// An unacked mint on a path the server already owns is the #538 wrong-mint,
		// not an orphan. hasServerNote says false for it by design (#539), so this
		// used to re-create it here and the adopt copied its empty buffer over the
		// real note. Leave it. ensureNoteIdMapped skips it too (the mint IS mapped),
		// and while the note is open its saves never reach pushFile (handleModify
		// returns early for a live-bound note), so it stays off live sync until a
		// forced push, a rename, an edit while closed, or the manifest reconcile
		// remaps it. Any adopt it reaches is gated (mintBufferMayReplace) and seeds
		// the server note from disk. An eager remap here was tried and reverted:
		// the editor re-attach dropped text typed since the note was opened (#544).
		if (this.isUnackedMint(noteId) && this.getCrdtHead(path) != null) return false;
		if (!this.isCrdtEligiblePath(path)) return false;
		// Not an orphan: its create is on its way. A brand-new open note's
		// handshake races its own crdt_create and gets this same note_not_found,
		// so re-creating here sent a SECOND create whose occupied adopt then
		// reverted any edit landed in between (prod: 113 notes / 24 users / 30
		// days). Not marked repaired: a create that then fails for good is a
		// real orphan, and the next note_not_found repairs it.
		if (this.creatingPaths.has(normalizePath(path)) || this.crdtHasPendingOp?.(noteId)) {
			return false;
		}
		const file = this.app.vault.getFileByPath(normalizePath(path));
		if (!file) return false;
		if ((file.stat?.size ?? 0) > MAX_CRDT_NOTE_BYTES) return false;

		this.repairedClaims.add(noteId);
		// Forced, counts only: this fires from every device, not only the
		// diagnostics-on ones the warn below reaches.
		rlog().anomaly("sync", "orphan_claim_recreate");
		// warn, not info: client `info` never reaches Loki, and this is the only
		// client-side signal that a note is stranded on one device.
		rlog().warn(
			"sync",
			`Orphaned index claim for ${noteRef(path)} note_id=${noteId} — the server has no ` +
				`row for it; re-enqueuing the create`,
		);
		this.crdtEnqueue({ kind: "create", docId: noteId, path });
		return true;
	}

	/** Ids `repairOrphanedClaim` has already re-driven. Vault-scoped: a vault
	 *  switch moves us to a different backend, where the same id's status is a
	 *  fresh question. */
	private repairedClaims = this.track(["vault", "destroy"], new Set<string>());

	/** One manifest reconcile at a time; a burst of unmapped ids during one
	 *  shares one trailing run (`createCoalescedRunner`). Never rejects. */
	private idMapReconcile = createCoalescedRunner(async () => {
		try {
			await this.reconcileNoteIdMapFromManifest();
		} catch (e) {
			rlog().warn("sync", `live id-map reconcile failed: ${errMsg(e)}`);
		}
	});
	/** The run covering the latest `ensureNoteIdMapped` call: a fan-out
	 *  waiting on its heal awaits it. */
	private idMapReconcileInflight: Promise<void> | null = null;

	/** note_ids the SERVER is known to already have a note row for — learned
	 *  either from a seq-replay catch-up (`applySyncChange`) or confirmed by a
	 *  successful REST push response. The backend's CRDT channel now requires
	 *  the note to pre-exist (note_in_vault?) and silently drops a crdt_msg for
	 *  an unknown note_id — it can no longer bootstrap a note row from a bare
	 *  wire doc_id (no path on the frame). So a note's FIRST push must go via
	 *  REST (which creates the row and adopts the client-minted id); only once
	 *  confirmed here may subsequent edits route through CRDT. Keyed by note_id
	 *  (not path) so a delete+recreate at the same path — which mints a fresh
	 *  id — starts unconfirmed again rather than inheriting the old note's
	 *  confirmed status. Pruned when the note's server row is deleted
	 *  (handleRename tombstones the old path): the invariant is "the server has
	 *  a LIVE row for this id", and a tombstoned id no longer does — so the
	 *  next push (the rename's new-path push, same id) must go REST-first to
	 *  move/resurrect the row, not CRDT (which the channel drops for a note the
	 *  server sees as absent). Routing it CRDT would silently strand the rename. */
	/** Vault-scoped: a confirmed id from the OLD vault would key CRDT frames and
	 *  rooms against the NEW one — the cross-vault flavor of the 2026-07-07
	 *  cross-wire class (plugin #200). Ids re-learn via manifest reconcile. */
	private confirmedNoteIds = this.track(["vault", "destroy"], new Set<string>());

	/** Per-note re-handshake attempt tracking for the live-bound catch-up path,
	 *  keyed by note_id. `hash` is the server content_hash being retried; a new
	 *  hash starts a fresh episode. Purely diagnostic now (the logged attempt
	 *  number, and cleared on commit) — convergence recording lives entirely in
	 *  `commitCrdtConvergence`; this map never gates a retry. */
	private crdtRehandshakeAttempts = this.track(
		["vault", "destroy"],
		new Map<string, { hash: string; attempts: number }>(),
	);

	/** Fix wave 1 (single-path D3 review): staged convergence for a diverged
	 *  note, keyed by note_id — staged by the LIVE-BOUND leg and, since Phase
	 *  E3, the cold catch-up leg too. `socketConverge` no longer
	 *  verifies-and-records by text equality — text equality does not prove
	 *  the doc holds the server's actual Yjs ops (two independently-typed
	 *  identical bodies are a disjoint lineage; recording on that basis is the
	 *  duplication class this replaces). Instead a diverged pull entry STAGES
	 *  what it would record here, and `commitCrdtConvergence` (wired from
	 *  CrdtManager's onSynced, fired once per handshake cycle when the room's
	 *  syncStep2 lands) commits it — actual op-level proof, not a text guess. A
	 *  fresh content_hash overwrites any prior stage (new episode); nothing
	 *  else prunes it — `commitCrdtConvergence` re-resolves the current path
	 *  via noteIdMap and no-ops if the id was deleted, so a stale stage can
	 *  never write syncState at a dead path.
	 *
	 *  Fix wave 5: `content` is the staged row's own plaintext, so
	 *  `commitCrdtConvergence` can CONTENT-VERIFY the commit instead of
	 *  trusting that the next `onSynced` fire is FOR this row — an unrelated
	 *  inbound frame (a different concurrent edit on the same doc) could
	 *  otherwise commit the stage a millisecond after it was staged, before
	 *  the staged row's own ops ever arrived (CI run 29920053637: committed
	 *  1ms after the re-handshake fired, fence-blinding every later row —
	 *  deaf until teardown). The diverged live-bound leg has the row's
	 *  `content` in scope and stages it; `healDivergedLiveBoundNotes` (the
	 *  manifest heal) has no plaintext — only a keyed HMAC hash it cannot
	 *  compute client-side — so it stages `content: null`, which keeps the
	 *  pre-wave-5 best-effort behavior (commit on the next non-empty frame,
	 *  unverified). */
	private pendingConvergence = this.track(
		["vault", "destroy"],
		new Map<
			string,
			{
				path: string;
				serverHash: string;
				content: string | null;
				version?: number;
				seq?: number;
				/** `time.now()` at staging, so a stage that never commits stops holding pushes. */
				at: number;
				/** The file holds an edit that waits for it (`editAwaitsServer`). */
				edit?: boolean;
			}
		>(),
	);

	/** The disk text a conflict copy was made of (its hash) and that copy's path,
	 *  by note id: while the copy still holds it (`copyHolds`), a remote merge
	 *  may replace exactly that text, and must not copy it again or merge it in
	 *  as well. Set by `writeDriftConflictCopy`; cleared once the file has
	 *  a new baseline (`recordCrdtBaseline`), so the same text typed again
	 *  later is a new edit. */
	private copiedDisk = this.track(
		["vault", "destroy"],
		new Map<string, { hash: number; path: string }>(),
	);

	/** Notes whose push `pushFile` held back because their convergence is
	 *  staged (Engram-obsidian#666), keyed by note id so a rename in between
	 *  still finds the file. Value = the expiry timer: a stage that never
	 *  commits must not strand the held edit. Released by `rearmHeldPush`. */
	private heldForConvergence = this.track(
		["vault", "destroy"],
		new Map<string, number>(),
		(timer) => this.time.clearTimeout(timer),
	);

	/** Fix wave 1: per-note_id cooldown for `socketConverge`'s STEP1
	 *  re-handshake — bounds how often a live-bound note can re-fire reset+
	 *  enroll (open, catch-up, and manifest heal can all independently detect
	 *  the same divergence in quick succession; unconditional firing drains
	 *  the handshake budget, the #193 starvation class). Value = last-fired
	 *  `Date.now()`, set ONLY when a handshake actually fires — never on a
	 *  suppressed attempt. `healCooldownMs` is a public instance field so
	 *  tests can shrink it. */
	private crdtHealCooldown = this.track(["vault", "destroy"], new Map<string, number>());

	/** Fix wave 2 (CI-found defect: `test_deaf_note_survives_handshake_rate_
	 *  limit_and_heals_on_restore`): a poke suppressed by the cooldown must
	 *  NOT be silently dropped — a deaf note's one recovery poke landing
	 *  inside the window would otherwise never retry, stranding it until the
	 *  next unrelated edit or the 5-min manifest pass. Mirrors
	 *  `scheduleSeqHeal`'s trailing-edge throttle: a suppressed poke arms ONE
	 *  trailing timer per note_id for the remaining window; further pokes for
	 *  the same note while a trailing timer is armed coalesce into it (no
	 *  second timer). Cleared in `destroy()`. */
	private crdtHealTrailingTimers = this.track(
		["vault", "destroy"],
		new Map<string, number>(),
		(timer) => this.time.clearTimeout(timer),
	);

	/** See `crdtHealCooldown`. 15s (fix wave 2, was 30s): long enough that
	 *  open+catch-up+heal racing on the same note collapse to one handshake,
	 *  short enough that a genuinely-still-diverged note keeps retrying
	 *  within a session. */
	healCooldownMs = 15_000;

	/** Durable-queue entries whose delivery re-handshake has been FIRED but
	 *  not yet proven (Phase E3 review): the entry stays in the durable queue
	 *  until an inbound frame for its note arrives (`commitCrdtConvergence`
	 *  fires on every frame), which proves the room round-tripped on the live
	 *  socket — the client's STEP2 reply to the server's STEP1 carried the
	 *  pending local ops on that same round-trip. A nudge lost to a socket
	 *  drop leaves the entry queued; the next flush re-fires (cooldown-
	 *  bounded). Keyed by note_id → the entry's dequeue coordinates. */
	private pendingQueueDeliveries = this.track(
		["vault", "destroy"],
		new Map<string, QueueEntry>(),
	);

	/** Public: true once this SESSION observed this note's create-ack. Was
	 *  formerly wired as `CrdtManagerOptions.canSendLive` in main.ts, but that
	 *  gate is session-scoped (`confirmedNoteIds` is cleared on every WS
	 *  reconnect — see `clearConfirmedNoteIds`) while `canSendLive` needs a
	 *  signal that SURVIVES reconnect, so `canSendLive` is now wired to
	 *  `hasServerNote` instead (below). Still used for in-session bookkeeping
	 *  (e.g. `healNoteOnOpen`'s catch-up-vs-heal branch). */
	isNoteConfirmed(noteId: string | null): boolean {
		return noteId !== null && this.confirmedNoteIds.has(noteId);
	}

	/** Called immediately after a note's `crdt_create` is acked (its server row
	 *  now exists) — from every create-ack path (inline pushFile genesis and the
	 *  durable queued create-ack, `applyCrdtCreateAck`). Task 1's `canSendLive`
	 *  gate silently HELD every local Y.Doc update for this note (including a
	 *  create-ack path's own disk-content seed) while the row didn't exist yet,
	 *  so nothing individually reached the wire. Sends the note's CURRENT full
	 *  state once via `CrdtManager.flushHeldState`, which reuses the manager's
	 *  existing `onUpdate` transport directly (bypassing `canSendLive`) rather
	 *  than introducing a second send path. Never throws into the caller —
	 *  logged and swallowed, matching this file's sibling error-handling
	 *  pattern (e.g. `applyCrdtCreateAck`'s body-seed catch).
	 *
	 *  Self-heal on failure (Defect 2 hardening): a thrown flush leaves the
	 *  held body UNSENT this session (data-safe — it's still in the Y.Doc,
	 *  never lost) but with no retry of its own. `reset+enroll` re-establishes
	 *  the room's sync half (the same pairing used at every other re-handshake
	 *  site here, e.g. `applyCrdtCreateAck`'s ADOPT branch) — but, like every
	 *  other enroll call site in this file, ONLY for a live-bound note (#1409):
	 *  a bulk import's create-ack runs for hundreds of idle notes with no
	 *  editor anywhere near them, and re-enrolling unconditionally there was
	 *  exactly the room-per-imported-note storm #1409 exists to kill.
	 *
	 *  CORRECTED 2026-08-25: an earlier version of this comment claimed "the
	 *  backend never STEP1s back, so the handshake does NOT re-push the held
	 *  body". That is FALSE. `y_ex`'s `encode_sync_step1_response_v1`
	 *  (deps/y_ex/native/yex/src/sync.rs) answers a client STEP1 with BOTH a
	 *  STEP2 and the server's OWN STEP1, so the client's reply to that carries
	 *  its pending ops — a re-handshake really is a two-way delivery. Do not
	 *  reason about any re-handshake site from the old claim; it is why
	 *  `socketConverge` can deliver a durably-queued edit at all.
	 *
	 *  Skipping the re-enroll for an idle note is still right, but for a
	 *  different reason than that comment gave: the provider's buffered frames
	 *  flush on the next `setConnected(true)` edge UNCONDITIONALLY — that flush
	 *  is not gated on `advertised` (see NoteProvider.setConnected) — so a held
	 *  body still ships on the next reconnect, room-free. The note's next local
	 *  edit is a second path: `hasServerNote` is true by now (create-ack set
	 *  `crdtHead`), so `canSendLive` no longer holds it.
	 *
	 *  Race note: a keystroke can land during the awaited `flushHeldState`
	 *  (the gate is already open by now, so it streams its own delta). That is
	 *  accepted-safe: the flush sends full state, the racing delta is a subset,
	 *  and Yjs merges both idempotently — worst case is a harmless duplicate. */
	async flushHeldEditsOnCreateAck(noteId: string, path: string): Promise<void> {
		if (!this.crdt) return;
		try {
			await this.crdt.flushHeldState(noteId);
		} catch (e) {
			rlog().warn("crdt", `create-ack flush failed for ${noteRef(path)}: ${errMsg(e, path)}`);
			if (!this.isLiveBound(normalizePath(path))) return;
			this.crdtEnrollment?.reset(noteId);
			this.openRoom(noteId, "create_ack");
		}
	}

	private confirmNoteId(noteId: string | null | undefined): void {
		if (!noteId) return;
		this.confirmedNoteIds.add(noteId);
		// The server has acked this id, so a local mint is no longer provisional
		// (#538). Durable across reconnects, unlike `confirmedNoteIds`. Also
		// what publishes the note's held index claim (claim-after-ack).
		this.noteIdMap?.confirmUpload(noteId);
	}

	/** True for an id THIS device minted that the server has never acked (#538).
	 *  No server state exists for it, so it can vouch for nothing: not an empty
	 *  body, not a route. Ids learned from the server are never pending. */
	private isUnackedMint(noteId: string): boolean {
		const store = this.noteIdMap?.store;
		if (store?.isPendingUpload(noteId) !== true) return false;
		// A rename's claim waits like a mint's, but a note the server named is known.
		return !store.isHeldMove?.(noteId) || !this.serverNamed(noteId);
	}

	/** Whether an ADOPT may copy the live mint buffer into the server's doc.
	 *  The copy exists to keep keystrokes typed during the create round-trip,
	 *  which disk can lag. A mint nobody typed into (unseeded), or one with no
	 *  body, holds no such keystrokes: it is the #538 wrong-mint, and copying it
	 *  over a server note with history deletes that note on every device. Such
	 *  an adopt seeds from disk instead. Unreadable = do not copy. */
	private async mintBufferMayReplace(mintId: string, serverId: string): Promise<boolean> {
		const crdt = this.crdt;
		if (!crdt) return false;
		try {
			if (typeof crdt.getDoc === "function") {
				if ((await crdt.getDoc(mintId)).store.clients.size === 0) return false;
			}
			const serverHasHistory =
				typeof crdt.hasHistory === "function" && (await crdt.hasHistory(serverId));
			if (!serverHasHistory) return true;
			return splitFrontmatter(await crdt.projectedText(mintId)).body.trim() !== "";
		} catch {
			return false;
		}
	}

	/** The bookkeeping every "the server acked our `crdt_create`" path runs once
	 *  the authoritative id is known. TWO callers reach it — pushFile's live
	 *  genesis branch and the durable queued ack (`applyCrdtCreateAck`) — and a
	 *  step going missing from one of them is exactly the drift this exists to
	 *  end (the queued path once leaked the mint-retire the live path did).
	 *
	 *  The ADOPT half (transfer a live mint buffer, retire the orphaned mint doc)
	 *  stays with each caller: it legitimately differs by path — a live editor
	 *  buffer vs a queued disk seed.
	 *
	 *  Order is load-bearing:
	 *   - `setCrdtHead` BEFORE the flush. The sentinel flips `hasServerNote`,
	 *     and THAT is what Task 1's `canSendLive` gate reads (main.ts wires
	 *     `canSendLive: (id) => hasServerNote(id)` — deliberately NOT
	 *     `isNoteConfirmed`, which is session-scoped and dies on reconnect; see
	 *     `isNoteConfirmed`'s doc). So the oracle flip is what opens the gate and
	 *     lets the flush actually ship the held edits. `confirmNoteId` rides
	 *     along before the flush too, but it only feeds in-session bookkeeping.
	 *   - the baseline BEFORE the awaited flush. Stamping after leaves a window
	 *     where the create's own broadcast returns before the baseline that
	 *     suppresses it exists. The queued path already had this order; the live
	 *     path did not (see #377).
	 *
	 *  `consumed` is what the manager actually took (null = nothing was
	 *  transmitted, so there is no echo to suppress and no baseline is stamped —
	 *  the seed-declined and post-create-throw exits). `flushHeld: false` is the
	 *  batch path only: it seeds no local doc, so it has no held edits. */
	private async adoptCreateAck(
		effectiveId: string,
		sentPath: string,
		consumed: string | null,
		opts?: { flushHeld?: boolean },
	): Promise<void> {
		const path = this.createAckPath(sentPath, effectiveId);
		const normalized = normalizePath(path);
		this.noteIdMap?.set(normalized, effectiveId);
		// Oracle flip: the server row exists, so hasServerNote must be true for
		// this id immediately. The first convergence overwrites the sentinel with
		// the authoritative head.
		this.setCrdtHead(path, CRDT_HEAD_CREATED);
		// The create at this path IS the relocation of a local rename (renamePath).
		this.patchSyncedRow(normalized, { relocating: undefined, movedFrom: undefined });
		this.confirmNoteId(effectiveId);
		this.queueCreatedCtime(normalized);
		if (consumed !== null) {
			this.recordCrdtBaseline(normalized, consumed, { markCreated: true });
			// The baseline now holds the base; the create's own record is done.
			this.ownGenesis.delete(effectiveId);
		}
		if (opts?.flushHeld !== false) {
			await this.flushHeldEditsOnCreateAck(effectiveId, path);
		}
	}

	/** A6 (issue #201): a fresh note's pre-push STEP1 is dropped server-side
	 *  (no row yet → note_not_found) and the once-per-session enrollment guard
	 *  never re-fires it, leaving the note deaf to live sync until a later
	 *  catch-up (~30s observed live). Called with the id the create-push
	 *  response confirmed, BEFORE confirmNoteId: if the id was not yet
	 *  confirmed this is the create — re-fire the handshake now that the row
	 *  exists. Md + size gated exactly like the pre-push enroll (an oversized
	 *  doc must never enroll — 8 MB WS frame limit). */
	private refireEnrollmentOnFirstConfirm(
		noteId: string | null | undefined,
		path: string,
		content: string,
	): void {
		if (!noteId || !this.crdtEnrollment) return;
		if (this.isNoteConfirmed(noteId)) return; // not a create — already live
		if (!this.isCrdtEligiblePath(path)) return;
		if (exceedsCrdtNoteLimit(content, MAX_CRDT_NOTE_BYTES)) return;
		// Vault-channel fan-out: a cold (not-open-in-editor) send stays room-free —
		// its edits ship over /updates and it RECEIVES future updates over the
		// note_yjs_update broadcast, no room needed. Enroll (STEP1) only for a
		// live-bound note, matching the pull/stream gates. The note's server row is
		// already created by the REST push above, so an idle note is not stranded.
		if (!this.isLiveBound(normalizePath(path))) return;
		this.crdtEnrollment.reset(noteId);
		this.openRoom(noteId, "rest_push");
	}

	/** Drop a note_id's confirmed status when its server row is deleted, so a
	 *  subsequent push of the same id (a rename's new-path push) takes the
	 *  REST-first path that recreates/moves the row rather than routing to a
	 *  CRDT room the server no longer has. */
	private unconfirmNoteId(noteId: string | null | undefined): void {
		if (noteId) this.confirmedNoteIds.delete(noteId);
	}

	/** Forget all confirmed-note-id status. Called on a WebSocket (re)connect:
	 *  a reconnect is a point where server-known state may have diverged from
	 *  this in-memory cache (another device deleted/renamed a note, or the
	 *  backing store was reset out from under us — the e2e harness resets the
	 *  DB between reruns while the plugin instance lives on). A STALE confirmed
	 *  entry is the dangerous direction: it routes a note's first write to CRDT,
	 *  which the server silently DROPS for a note it has no row for (no path on
	 *  the wire to bootstrap from), losing the write. Clearing biases every
	 *  note's next write back to the durable REST path, which re-creates the row
	 *  and re-confirms the id; the catch-up pull re-confirms whatever actually
	 *  changed. Cost is at most one extra REST push per note after a reconnect. */
	clearConfirmedNoteIds(): void {
		this.confirmedNoteIds.clear();
	}

	/** Optional CRDT enrollment tracker. When set, a pull that surfaces a
	 *  CRDT-managed markdown note we don't have locally enrolls it (sends a
	 *  sync-step-1) so the body is pulled over the y-protocols handshake — the
	 *  level-triggered discovery path that backstops the edge-triggered
	 *  crdt_doc_ready announce.
	 *
	 *  Both `enroll` and `reset` are exposed: `enroll` kicks off the STEP1
	 *  handshake; `reset` (Task 5) clears the once-per-session enroll guard so a
	 *  note recreated at the same path re-runs the full handshake rather than
	 *  silently reusing the stale enrolled state from before the delete/rename. */
	private crdtEnrollment: CrdtEnrollmentPort | null = null;

	setCrdtEnrollment(enrollment: CrdtEnrollmentPort | null): void {
		this.setCrdtPorts({ enrollment });
	}

	/** Socket-native new-note genesis (Plan B1, Task 3). When wired, a brand-new
	 *  markdown note's FIRST push creates its server row over the CRDT channel
	 *  (`crdt_create`) instead of a REST `pushNote`. Resolves to the server's
	 *  AUTHORITATIVE doc_id: on ADOPT (the path is already owned by a live note
	 *  under a different id) the returned id differs from the one sent, and
	 *  pushFile remaps the local note to it so subsequent `crdt_msg` edits address
	 *  the row that exists — keeping the local mint would orphan the note (content
	 *  loss). Rejects on delete-wins / rate-limit / bad-path; the caller logs and
	 *  falls through to the REST create (still functional in this additive phase,
	 *  removed in Plan B2). Unset → genesis stays on the REST-first path. */
	/** See CrdtPorts.capGate. */
	private notesCapGate: NotesCapGate | null = null;

	/** At the plan note cap, block only creates that would add a ROW: a file
	 *  never synced from here. A tracked file reaching crdt_create is a rename
	 *  (handleRename un-confirms the id to relocate it), which moves an existing
	 *  row and is never cap-checked server-side. Blocking it would drop the
	 *  rename: the sync-state row already moved, so no sweep would retry it.
	 *  A blocked untracked file stays untracked, so a sweep re-pushes it once
	 *  the gate reopens. */
	capBlocksCreate(path: string): boolean {
		return this.createHeld(path, !!this.notesCapGate?.isClosed());
	}

	/** Whether a row-adding create for `path` waits: `closed`, or the folder cap
	 *  holds the folder it is in. */
	private createHeld(path: string, closed: boolean): boolean {
		return (closed && !this.isTracked(path)) || this.folderHeld(path);
	}

	/** Whether the folder cap holds `path`, a note or a file: its folder would
	 *  be a new one. A synced file is never held, moving it is not capped. */
	private folderHeld(path: string): boolean {
		return !!this.notesCapGate?.holdsFolder(parentFolder(path)) && !this.isTracked(path);
	}

	/** Every folder around a synced file. Only grows, but for a refusal. */
	private readonly rowFolders = this.track(["vault"], new Set<string>());

	/** Folders the server refused to make, the one refused longest ago first,
	 *  with what this device knew of each then: a source that still said it was
	 *  there was wrong, and is not believed until it changes. */
	private readonly refusedFolders = this.track(
		["vault"],
		new Map<string, { id: string | null | undefined; listed: boolean }>(),
	);

	/** Whether the server has `folder`, as far as this device knows: around a
	 *  synced file, on the explicit list, or in the server's folder index. */
	private serverHasFolder(folder: string): boolean {
		if (this.rowFolders.has(folder)) return true;
		const refused = this.refusedFolders.get(folder);
		if (!refused?.listed && this.explicitFolders?.covers(folder)) return true;
		const id = this.folderOps.index.idFor(folder);
		return id !== undefined && id !== refused?.id;
	}

	private markFolderRefused(folder: string): void {
		this.rowFolders.delete(folder);
		this.refusedFolders.delete(folder); // to the back of the line
		this.refusedFolders.set(folder, {
			id: this.folderOps.index.idFor(folder),
			listed: this.explicitFolders?.covers(folder) ?? false,
		});
	}

	/** The server has `folder`: something in it synced, or it was made. */
	private folderLanded(folder: string): void {
		if (this.rowFolders.has(folder)) return;
		for (const p of withAncestors(folder)) {
			this.rowFolders.add(p);
			if (this.refusedFolders.delete(p)) this.notesCapGate?.folderAccepted();
		}
	}

	/** The server freed a folder: send what the folder cap held. Now, or once
	 *  the running pull or push ends: that push is past the held files. Paced,
	 *  as a delete that makes no room costs a sweep and a few refused creates. */
	private folderFreed(): void {
		const why = "folder deleted";
		if (!this.notesCapGate?.folderFreed() || this.armedSweeps.has(why)) return;
		const now = this.time.now();
		const wait = this.selfHealBlocked()
			? BLOCKED_SWEEP_RETRY_MS
			: this.folderSweepAt + FOLDER_FREED_SWEEP_MS - now;
		this.folderSweepAt = now + Math.max(wait, 0);
		if (wait > 0) this.sweepAfter(wait, why);
		else void this.runSelfHealSweep(why);
	}
	/** When the last sweep for a freed folder ran, or is due. */
	private folderSweepAt = Number.NEGATIVE_INFINITY;

	/** Hold what a plan-limit refusal covers. `folder` is the one the server
	 *  would have had to make. False when `reason` is no plan limit. */
	private tripPlanLimit(reason: string | null | undefined, folder: string): boolean {
		if (!reason || !planLimitOf(reason)) return false;
		this.notesCapGate?.trip(reason, folder);
		return true;
	}

	/** A queued `crdt_create` for `path` waits while this device's own folder
	 *  op that moved it there is pending. `rekeyMoved` re-keys queued creates to
	 *  the new path (so an offline create follows the folder), and a create for
	 *  an id the server already holds (its ack lost or late) is a per-note
	 *  rename on the server: sent while the op was held, it relocated the
	 *  folder's notes one by one ahead of the op (e2e run 43846246580). The
	 *  op's ack or fallback (`onFolderOpLeft`) releases it; the queue re-checks
	 *  held ops on its next tick.
	 *
	 *  THE create gate for a pending op: the queue's send consults it, and
	 *  pushFile routes a create it matches to the queue instead of sending it
	 *  inline (review @ 23b5eee2 MEDIUM-1: the inline create skipped it, so a
	 *  note made in a just-renamed folder made the server create a second
	 *  folder at the new name and refuse the op). Covers both sides of the op,
	 *  like the id-map commit hold: a create under a re-made `from` would be
	 *  filed under the moving folder row (review LOW-5). */
	createWaitsForFolderOp(path: string): boolean {
		return this.folderOps.touches(normalizePath(path));
	}

	/** `capBlocksCreate` for a SINGLE push of a note the user just created or
	 *  edited: the plan cap only, never the create backoff. That push is the
	 *  backoff's probe (its ack reopens bulk resends), and holding it let one
	 *  bad note in the vault delay every new note for up to 10 min. */
	private capHoldsNote(path: string): boolean {
		return this.createHeld(path, !!this.notesCapGate?.isCapClosed());
	}

	/** Whether a BULK push (sweep, startup push) must hold `f`: the gate is
	 *  closed and `f` would go out as a row-adding `crdt_create`. Attachments
	 *  and REST-routed notes (canvas, oversized md) are held by the folder cap
	 *  alone; REST notes still meet the note cap inside pushFile. */
	private bulkCreateHeld(f: TFile): boolean {
		const held =
			this.folderHeld(f.path) ||
			(this.capBlocksCreate(f.path) &&
				this.isCrdtEligible(f) &&
				f.stat.size <= MAX_CRDT_NOTE_BYTES);
		if (held) this.sweepWhenNamedHoldEnds(this.notesCapGate?.namedWaitMs());
		return held;
	}

	/** Sweeps armed for later, one at most per reason. */
	private readonly armedSweeps = this.track(
		["vault", "destroy"],
		new Map<string, number>(),
		(t) => this.time.clearTimeout(t),
	);

	/** A bulk file held by a server-named wait (`retry_after_ms`) is skipped
	 *  untracked, and only a sweep picks it up again. Without this the next one
	 *  was the 5 min fallback poll or a rejoin, so a first sync past the
	 *  per-vault create budget (2,000 a minute) stalled for minutes after the
	 *  server said a few seconds. Sweeps once, when the wait ends; a sweep that
	 *  is refused again re-arms it, so the pace stays the server's. */
	private sweepWhenNamedHoldEnds(waitMs: number | undefined): void {
		if (waitMs !== undefined) this.sweepAfter(waitMs, "named create wait");
	}

	/** One self-heal sweep in `waitMs`. Blocked by a running pull or push, it
	 *  retries one queue tick later. Cleared on a vault switch (tracked "vault")
	 *  and on destroy. */
	private sweepAfter(waitMs: number, why: string): void {
		if (this.armedSweeps.has(why)) return;
		const timer = this.time.setTimeout(() => {
			this.armedSweeps.delete(why);
			if (this.selfHealBlocked()) {
				if (!this.syncBlocked && !this.offline) {
					this.sweepAfter(BLOCKED_SWEEP_RETRY_MS, why);
				}
				return;
			}
			void this.runSelfHealSweep(why);
		}, waitMs);
		this.armedSweeps.set(why, timer);
	}

	/** `pushFile` for every BULK caller: a loop over many files (the sweep
	 *  worker, pushAll's reconcile pass, the gate-journal replay, the post-pull
	 *  flush). It is the ONE place the create backoff holds pushes. A single
	 *  user event (a debounced edit, a rename, a conflict copy) calls
	 *  `pushFile` directly and is never held: it is the probe.
	 *
	 *  A held file is skipped unread and stays untracked, so the self-heal
	 *  sweep re-pushes it once the gate reopens. */
	private pushFileBulk(
		file: TFile,
		force = false,
		bypassPlanSkip = false,
		serverAttachmentHashes?: Map<string, string>,
	): Promise<boolean> {
		if (this.bulkCreateHeld(file)) return Promise.resolve(false);
		// A file with a standing refusal goes to pushFile, which keeps its reason.
		if (this.isBinaryFile(file) && !this.hasStandingRefusal(file, bypassPlanSkip)) {
			// The connection went mid-sweep: every other upload would fail too.
			// Not a forced one: held unread, a file the server already has would
			// be sent again by the drain.
			if (this.offline && !force) return this.holdUpload(file);
			// Only a file the server never had: an unchanged one needs no room.
			if (
				!bypassPlanSkip &&
				!this.isTracked(file.path) &&
				!serverAttachmentHashes?.has(normalizePath(file.path)) &&
				this.storageFullFor(file)
			) {
				this.parkOverQuota(file);
				return Promise.resolve(false);
			}
		}
		return this.pushFile(file, force, bypassPlanSkip, serverAttachmentHashes);
	}

	/** `pushFile` refuses this file by itself, and records or keeps the reason. */
	private hasStandingRefusal(file: TFile, bypassPlanSkip: boolean): boolean {
		return (
			this.stuckMoves.has(normalizePath(file.path)) ||
			this.isParked(file) ||
			(!bypassPlanSkip &&
				(this.hasInformationalIssue(file) || this.preGateAttachment(file) !== null))
		);
	}

	/** In-flight re-sweep started by a plan change (test hook). */
	private capResync: Promise<unknown> | null = null;

	waitForCapResync(): Promise<unknown> {
		return this.capResync ?? Promise.resolve();
	}

	private crdtCreate:
		| ((
				docId: string,
				path: string,
				b64?: string,
		  ) => Promise<{ docId: string; seeded: boolean; genesisOutcome: GenesisOutcome }>)
		| null = null;

	setCrdtCreate(
		fn:
			| ((
					docId: string,
					path: string,
					b64?: string,
			  ) => Promise<{ docId: string; seeded: boolean; genesisOutcome: GenesisOutcome }>)
			| null,
	): void {
		this.setCrdtPorts({ create: fn });
	}

	/** Direct AWAITED `crdt_delete` (resolves once the server has durably applied
	 *  the tombstone). Used by handleRename to ORDER the old-path tombstone before
	 *  the new-path `crdt_create` resurrect: the backend relocates a note only via
	 *  tombstone->resurrect (`genesis_crdt_note` id_conflicts a LIVE id at a new
	 *  path, crdt_channel.ex:201), and the durable CrdtOpQueue coalesces one op
	 *  per docId, so a queued delete + a retried create for the SAME id race and
	 *  cancel. Awaiting a direct delete removes both hazards. Offline / not-joined
	 *  falls back to the durable `crdtEnqueue` delete. */
	private crdtDelete: ((docId: string) => Promise<{ doc_id: string }>) | null = null;

	setCrdtDelete(fn: ((docId: string) => Promise<{ doc_id: string }>) | null): void {
		this.setCrdtPorts({ delete: fn });
	}

	/** Durable enqueue hook for socket-native create/delete (Plan B2). Wired to
	 *  the plugin's CrdtOpQueue: an op is HELD until the crdt: topic is joined,
	 *  delivered on join, retried on transient failure, acked, and dropped only on
	 *  TTL / terminal error. Enqueue never throws; it is a local durable hand-off,
	 *  so there is NO REST create/delete fallback (CRDT is the sole md path).
	 *  Unset (legacy/non-CRDT connection or a test double) → callers fall through
	 *  to the still-functional REST path. Never fires for a delete APPLIED locally
	 *  because it arrived FROM the server: handleDelete's remote-echo early-return
	 *  runs first. */
	private crdtEnqueue: ((op: CrdtEnqueueOp) => void) | null = null;

	/** Wired by main.ts to the durable CrdtOpQueue: true when an op for this
	 *  docId is still pending (unsent create/edit). Consulted by the evidence
	 *  rule so a create-then-delete supersedes instead of resurrecting. */
	private crdtHasPendingOp: ((docId: string) => boolean) | null = null;

	/** The delete-wins tombstone check every resurrect guard uses: a delete
	 *  this device made recently, OR one still waiting in the CRDT op queue.
	 *  The second half matters once the queue holds a delete past the 60 s
	 *  cooldown (rate-limit pauses are uncharged and can last minutes): the
	 *  note must not re-materialize while its delete is still owed. */
	private isLocallyDeleted(noteId: string): boolean {
		return this.recentlyDeleted.has(noteId) || (this.crdtHasPendingDelete?.(noteId) ?? false);
	}

	setCrdtHasPendingOp(fn: ((docId: string) => boolean) | null): void {
		this.crdtHasPendingOp = fn;
	}

	/** True while THIS device's own crdt_delete for docId is still queued. A
	 *  tombstoned id must not be revived meanwhile: the delete has not reached
	 *  the server, so a replayed upsert is not news. Clears the moment the
	 *  delete is dequeued; the tombstone's seq fence covers the rest. */
	private crdtHasPendingDelete: ((docId: string) => boolean) | null = null;

	setCrdtHasPendingDelete(fn: ((docId: string) => boolean) | null): void {
		this.crdtHasPendingDelete = fn;
	}

	setCrdtEnqueue(fn: ((op: CrdtEnqueueOp) => void) | null): void {
		this.setCrdtPorts({ enqueue: fn });
	}

	/** A durable queued `crdt_create` acked by the server. On ADOPT (serverId
	 *  differs from the local mint, the path was already owned by a live note
	 *  under another id) remap the note_id so subsequent edits address the
	 *  server's row instead of orphaning under the stale mint, and retire the
	 *  orphaned mint doc + its enrollment (mirrors pushFile's live adopt at
	 *  sync.ts:2429-2430, which the queued path previously LEAKED). Then SEED the
	 *  body under the effective id and flip the head oracle so hasServerNote is
	 *  true (the row now exists).
	 *
	 *  Why the body seed here (not "on the next re-push"): the live genesis path
	 *  seeds inline right after crdt_create, but a QUEUED create is acked on
	 *  (re)join where the only follow-ups are catch-up/pull (onCrdtTopicJoined has
	 *  no pushModifiedFiles). A head-only flip therefore lands a 0-byte row on
	 *  peers until the user edits the note again (the deaf-note / 0-byte-
	 *  materialize class). routeModify → applyLocalEdit uses the DEFAULT (local)
	 *  origin, so the manager's onUpdate forwards the seed over the channel
	 *  (crdt_msg): no enrollment needed for an idle note, matching the live
	 *  idle-note path. This runs INSIDE the queue's send (channel joined), so the
	 *  forward has a live socket.
	 *
	 *  Cannot double-send with the live path: the queue only HOLDS a create when
	 *  the inline live seed did NOT run (genesis branch skipped pre-join, or the
	 *  live crdt_create rejected). It cannot re-enqueue a remote-applied update:
	 *  the seed is the note's own local disk content, not anything received from
	 *  the server, so REMOTE_ORIGIN suppression is untouched.
	 *
	 *  `seeded` + `genesis` (review H4, #1409): the durable queue's `send` now
	 *  builds a genesis body too (buildGenesisFrame, re-read from disk at SEND
	 *  time — a replayed create's original snapshot could be stale by the time
	 *  it actually fires, and isn't persisted into the queue at all). When the
	 *  server confirms it landed, this applies the SAME bytes locally instead
	 *  of falling through to the disk-seed routeModify call below — which
	 *  would open the very room #1409 exists to avoid. Mirrors pushFile's own
	 *  seeded-gated local apply exactly, guard-for-guard (H1: never on a doc
	 *  that already has history; M1: capture+merge any disk drift between the
	 *  frame's read and this ack). */
	async applyCrdtCreateAck(
		localId: string,
		serverId: string,
		sentPath: string,
		seeded = false,
		genesis?: GenesisFrame,
		genesisOutcome?: GenesisOutcome,
	): Promise<void> {
		const path = this.createAckPath(sentPath, localId);
		const normalized = normalizePath(path);
		let effectiveId = localId;
		// What the manager actually took, from whichever of the two seed routes
		// below ran (they are mutually exclusive). Handed to adoptCreateAck as the
		// echo baseline; stays null if neither transmitted anything.
		let consumed: string | null = null;
		// Set when we transferred the LIVE mint content into serverId below, so the
		// disk-seed further down is skipped (re-diffing lagged disk would clobber the
		// just-transferred in-flight keystrokes).
		let transferredLiveContent = false;
		if (serverId && serverId !== localId) {
			// Remapped up front, not left to adoptCreateAck's own set below: the
			// ViewPlugin re-resolves path -> id on its next update, which can land
			// during the awaited transfer/retire that follow.
			this.noteIdMap?.set(normalized, serverId);
			effectiveId = serverId;
			rlog().info(
				"crdt",
				`crdt_create (queued) ADOPT: remapped ${noteRef(path)} ${localId} -> ${serverId}`,
			);
			// Live-bound adopt: the mint doc holds the user's live keystrokes (the
			// editor forwards there), which lag disk. Transfer them into serverId
			// (mirrors the live pushFile adopt) instead of seeding from disk below.
			// The ViewPlugin re-resolves path -> serverId on its next update and
			// re-attaches itself.
			if (
				this.crdt &&
				this.isLiveBound(normalized) &&
				(await this.mintBufferMayReplace(localId, serverId))
			) {
				try {
					const mintText = await this.crdt.projectedText(localId);
					consumed = await this.crdt.applyLocalEdit(serverId, mintText);
					transferredLiveContent = true;
				} catch (e) {
					rlog().warn(
						"crdt",
						`crdt_create (queued) adopt: live transfer failed for ${localId} -> ${serverId}: ${errMsg(e)}`,
					);
				}
			}
			// Retire the orphaned mint doc + its enrollment (mirrors the live adopt).
			try {
				await this.crdt?.removeDoc(localId);
			} catch (e) {
				rlog().warn(
					"crdt",
					`crdt_create (queued) adopt: mint removeDoc failed for ${localId}: ${errMsg(e)}`,
				);
			}
			this.crdtEnrollment?.reset(localId);
		}
		// Seed the body from disk under the effective id (mirrors the live genesis
		// non-live-bound seed at sync.ts:2444). Cap-gated inside routeModify. Skipped
		// when we already transferred the live mint content above.
		const file =
			this.crdt && !transferredLiveContent
				? this.app.vault.getAbstractFileByPath(normalized)
				: null;
		if (this.crdt && file instanceof TFile && this.isCrdtEligible(file)) {
			try {
				consumed = await this.seedBodyAfterCreate({
					effectiveId,
					normalized,
					file,
					seeded,
					sameId: serverId === localId,
					genesisUpdate: genesis?.update,
					genesisContent: genesis?.content,
					genesisOutcome,
				});
			} catch (e) {
				// The row exists (crdt_create already acked); a failed body seed
				// self-heals on the note's next edit. Never fall back to REST.
				rlog().warn(
					"crdt",
					`crdt_create (queued) body seed failed for ${noteRef(path)}: ${errMsg(e, path)}`,
				);
			}
		}
		// Task 1's canSendLive gate held effectiveId's live update(s) (including
		// the disk-content seed above) until this exact moment.
		await this.adoptCreateAck(effectiveId, path, consumed);
	}

	/** Where a create's ack applies: the path the create was SENT with, unless
	 *  our own folder op moved the note since (its file is at the moved path
	 *  and nothing is at the sent one). A genesis create in flight across a
	 *  folder rename otherwise re-claimed the old path in the id map, so the
	 *  next inbound row re-created the note there and a restart re-pushed it
	 *  per note (e2e run 43976104537). Answered by the pending op's from/to,
	 *  or, once the op has left the queue, by where the id map already holds
	 *  the note (its file there, none at the sent path). */
	private createAckPath(sentPath: string, id: string): string {
		const sent = normalizePath(sentPath);
		const current = this.noteIdMap?.pathForId(id);
		const moved =
			this.folderOps.movedPathFor(sent) ??
			(current && normalizePath(current) !== sent ? normalizePath(current) : null);
		// No move recorded: the common case, answered without a vault read.
		if (!moved) return sent;
		const vault = this.app.vault;
		if (vault.getFileByPath(sent)) return sent;
		if (vault.getFileByPath(moved)) {
			rlog().info("crdt", `Create ack after our move: ${noteRef(sent)} -> ${noteRef(moved)}`);
			return moved;
		}
		return sent;
	}

	/** True when a note qualifies for the genesis-frame fast path (#1409):
	 *  markdown (not canvas — `encodeGenesisUpdate`'s note branch is the
	 *  markdown seeder), not live-bound (a live editor's frozen content can
	 *  lag unflushed keystrokes), within the CRDT transport cap, and CRDT is
	 *  wired at all. Shared by pushFile's inline genesis create and
	 *  `buildGenesisFrame` (the durable queue's replayed create) so the gate
	 *  cannot drift between the two call sites — a lesson from #1130
	 *  (duplicated gates silently diverging). */
	private eligibleForGenesisFrame(path: string, content: string): boolean {
		return (
			!!this.crdt &&
			!canvasPath(path) &&
			!this.isLiveBound(normalizePath(path)) &&
			!exceedsCrdtNoteLimit(content, MAX_CRDT_NOTE_BYTES)
		);
	}

	/** The update bytes to send with `crdt_create`, or undefined for a bodyless
	 *  create (#1409, + the doubling follow-up).
	 *
	 *  WHICH bytes is the whole correctness question. `encodeGenesisUpdate` builds
	 *  the body in a THROWAWAY Y.Doc, so it is a brand-new lineage with a fresh
	 *  clientID. That is correct only when this device holds no lineage of its
	 *  own: ship it alongside an existing one and the two carry the same text
	 *  with no shared identity, Yjs unions them on convergence, the body appears
	 *  twice, the union is flushed to disk, and the next sync doubles the doubled
	 *  body. Measured on a real vault: 263 KB -> 4.38 MB over five syncs, 2x
	 *  each, one note's opening line repeated 128 times.
	 *
	 *  So when the doc DOES have history, send the doc's OWN state instead. The
	 *  server then adopts this device's lineage rather than a rival — one lineage
	 *  exists, so there is nothing to union.
	 *
	 *  Declining outright (an earlier revision of this fix) is NOT a safe
	 *  fallback: a bodyless create leaves an empty server row, and the follow-up
	 *  `routeModify` diffs disk against a doc that already equals it, producing
	 *  ZERO ops — measured. The row stays empty. That trades doubled content for
	 *  no content, which is worse. Undefined is returned only where there is also
	 *  no state to send. */
	private async genesisUpdateFor(
		noteId: string | null | undefined,
		path: string,
		content: string,
	): Promise<{ update: Uint8Array; fromThrowaway: boolean } | undefined> {
		// Every create (inline and queued) asks this first, framed or not.
		// Only under an id minted here: a create sent after the server's own note
		// was announced goes out under that note's id, and its text is not ours.
		if (this.crdt && noteId && this.isUnackedMint(noteId))
			this.stampOwnGenesis(noteId, path, content);
		if (!this.crdt || !this.eligibleForGenesisFrame(path, content)) return undefined;

		// No resolvable id: cannot ask about history and cannot encode the doc's
		// state either, since both are keyed by id. Bodyless create. An id can go
		// missing for reasons that CO-OCCUR with having a doc (a map reconcile
		// mid-flight, a durable op replayed after the entry moved).
		if (!noteId) return undefined;

		// TRANSIENT, not the plain probe: this runs once per note in a first sync,
		// and `hasAnyHistory` materializes a Y.Doc + IndexedDB connection that the
		// registry (no LRU) then holds forever — a large vault OOM'd the Obsidian
		// renderer. The transient form frees anything it had to materialize.
		let hasHistory: boolean;
		try {
			hasHistory =
				typeof this.crdt.hasAnyHistoryTransient === "function"
					? await this.crdt.hasAnyHistoryTransient(noteId)
					: true; // unknown → assume the rival-lineage hazard exists
		} catch {
			// Doc destroyed mid-check (NoteDestroyedError) or an IndexedDB fault.
			hasHistory = true;
		}

		if (!hasHistory) {
			return { update: this.crdt.encodeGenesisUpdate(content), fromThrowaway: true };
		}

		// History present (or unknown): the throwaway-doc encoding is unsafe, so
		// send this device's own lineage. A port that cannot encode it degrades to
		// a bodyless create — which silently reverts #1409 (a room per imported
		// note) with no other symptom, so it is surfaced. `anomaly` ships even
		// with diagnostics off, for exactly this class. Counts only, never a path.
		if (typeof this.crdt.encodeStateAsUpdate !== "function") {
			rlog().anomaly("crdt", "genesis_gate_port_missing_state_encode");
			return undefined;
		}

		try {
			const state = await this.crdt.encodeStateAsUpdate(noteId);
			// A doc's full state carries its edit history (and tombstones), so it
			// can dwarf the content that passed the cap above. Bound it against the
			// same budget rather than putting an unbounded frame on an 8 MB socket.
			if (state.byteLength > MAX_CRDT_NOTE_BYTES) {
				rlog().anomaly("crdt", "genesis_state_over_cap");
				return undefined;
			}
			return { update: state, fromThrowaway: false };
		} catch {
			rlog().anomaly("crdt", "genesis_state_encode_failed");
			return undefined;
		}
	}

	/** Re-assert, AFTER `crdt_create` acked, that the local doc still had no
	 *  lineage when the frame was sent (#1409 follow-up, adversarial review 2).
	 *
	 *  `genesisUpdateFor` necessarily runs BEFORE the create round trip,
	 *  so a live edit, a remote apply, or a catch-up landing in that window can
	 *  give the doc history after the gate cleared it. The frame is already on
	 *  the wire by then: the server holds a lineage this device did not adopt,
	 *  which is the doubling shape, just narrower than the bug this fixes.
	 *
	 *  It cannot be repaired here — once both lineages exist with the same text,
	 *  any convergence unions them; only prevention works. So this makes the race
	 *  VISIBLE rather than pretending it is closed. Callers do not branch on it.
	 *  Counts and a reason only, never a path. */
	private reportGenesisRace(sentFrame: boolean, hadHistoryAfter: boolean): void {
		if (sentFrame && hadHistoryAfter) {
			rlog().anomaly("crdt", "genesis_frame_raced_lineage");
		}
	}

	/** Build the b64 genesis frame for a durable-queue REPLAYED create (review
	 *  H4, #1409). Without this, `crdt-op-dispatch.ts` sent every retried
	 *  create bodyless, so a note whose FIRST create attempt failed (rate-
	 *  limited, offline, pre-join) always fell back to the room-opening
	 *  disk-seed on delivery — inverting the whole point of #1409 on exactly
	 *  the vault shape (many large notes bumping the server's ~24 KB text /
	 *  32 KB base64 create-lane size gate) where the memory pressure this
	 *  fix targets is worst.
	 *
	 *  Re-reads disk FRESH here rather than trusting whatever content the op
	 *  was originally enqueued with: a retry can fire much later (rate-limit
	 *  backoff, a long reconnect), the queue is IndexedDB-persisted so
	 *  stashing the body there would bloat it with content that may be stale
	 *  by the time it's ever sent, and `eligibleForGenesisFrame`'s own gates
	 *  (live-bound, size) can only be evaluated against CURRENT state anyway.
	 *  Returns undefined (bodyless create, falls back to the existing
	 *  disk-seed path in `applyCrdtCreateAck`) when the note doesn't qualify,
	 *  is gone, or is unreadable — and also on ANY unexpected throw (round 2
	 *  review finding): the caller (`crdt-op-dispatch.ts`'s `makeCrdtOpSend`)
	 *  has no try/catch around this call, so letting anything escape would
	 *  abort the whole create dispatch and get treated as a FAILED
	 *  `crdt_create` (retried, eventually dropped as max-attempts) — when the
	 *  create itself would very likely still succeed fine without a body.
	 *  Fails CLOSED to the documented degradation, not open to a dropped op. */
	async buildGenesisFrame(path: string, noteId: string): Promise<GenesisFrame | undefined> {
		try {
			if (!this.crdt) return undefined;
			const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
			if (!(file instanceof TFile)) return undefined;
			const content = await this.app.vault.cachedRead(file);
			// `noteId` is the caller's op.docId — the id the create is actually made
			// under. Deliberately NOT `this.noteIdMap.get(path)`: a rename or map
			// reconcile between enqueue and replay makes those disagree, and the
			// gate would then clear a note whose real doc holds lineage.
			const chosen = await this.genesisUpdateFor(noteId, path, content);
			if (!chosen) return undefined;
			return { b64: encodeUpdateFrame(chosen.update), update: chosen.update, content };
		} catch {
			return undefined;
		}
	}

	/** Optional level-triggered check: is the `crdt:` topic JOINED right now?
	 *  The `crdt` manager says nothing about that: it is set before the first join
	 *  and through a drop. pushFile consults this before
	 *  claiming a CRDT push succeeded, so a stale latch falls back to the durable
	 *  REST path instead of dropping the Y.Doc update into a channel the server no
	 *  longer routes by join_ref (#915). Unset → treated as live (backward
	 *  compatible with callers/tests that never wire it). */
	private crdtLive: (() => boolean) | null = null;

	/** Record (reason) or clear (null) a rejected crdt: topic join; see crdtJoinRejected. */
	setCrdtJoinRejected(reason: string | null): void {
		this.crdtJoinRejected = reason;
	}

	setCrdtLiveCheck(fn: (() => boolean) | null): void {
		this.setCrdtPorts({ live: fn });
	}

	/** True when a path currently has a live editor binding (an open, bound
	 *  CodeMirror editor). While that holds, the editor binding is the sole CRDT
	 *  writer for the note ("the editor owns the file while open"): the disk
	 *  path must NOT also feed disk content into the Y.Text, or Obsidian's ~2s
	 *  autosave re-diffs the whole file into the doc every cycle and fights the
	 *  binding. Set from the plugin layer; defaults to "never bound" so non-CRDT
	 *  and headless contexts behave exactly as before. */
	private isLiveBound: (path: string) => boolean = () => false;

	private isViewed: (path: string) => boolean = () => false;

	setLiveBoundCheck(fn: (path: string) => boolean): void {
		this.setCrdtPorts({ liveBound: fn });
	}

	/** How long enumerateServerState waits for the op-log socket to become
	 *  enumerable (catch-up wired + manager set + channel live) before failing
	 *  the preview. Covers the startup join race and the vault-switch rebuild.
	 *  A field so tests can shrink it. */
	private enumerateWaitMs = 8000;
	/** Set while the crdt: topic join is known-rejected, so the preview fails
	 *  fast with the real reason instead of burning the wait budget. Cleared on
	 *  the next successful join. */
	private crdtJoinRejected: string | null = null;

	/** Adopt-first seed gate input (CrdtManager.isUnchangedSynced): true when
	 *  `content` hashes to exactly what this engine last synced for `path` —
	 *  i.e. the server already holds this content, so a history-less Y.Doc must
	 *  adopt the server lineage instead of re-encoding it (backend #846
	 *  lineage doubling). Unknown paths return false (authored notes seed). */
	isUnchangedSynced(path: string, content: string): boolean {
		const state = this.syncState.get(normalizePath(path));
		return state !== undefined && state.hash === fnv1a(content);
	}

	/** Is the text recorded for `path` another one than `content`? False when no
	 *  text is recorded (hash 0): who must know that asks `baselineUnknown`. */
	baselineDiffers(path: string, content: string): boolean {
		const hash = this.syncState.get(normalizePath(path))?.hash ?? 0;
		return hash !== 0 && hash !== fnv1a(content);
	}

	/** The text the file at `path` was made from, for a doc that has text and no
	 *  merge base (`provableBase`). Null: not known, so what the doc has more may be
	 *  another device's, as for a row that records no text (hash 0). Undefined only
	 *  when the note has no row. */
	baseOfFile(noteId: string, docText: string): string | null | undefined {
		const path = this.rowPathOfId(noteId);
		const normalized = path === null ? null : normalizePath(path);
		const row = normalized === null ? undefined : this.syncState.get(normalized);
		if (normalized === null || row === undefined) return undefined;
		return row.hash === 0 ? null : this.provableBase(normalized, docText);
	}

	/** A row that records no text (hash 0: the server did not know the note, or only
	 *  its head came in). Nothing then shows that the merge base is what the file was
	 *  made from: after a restore of the vault folder it can be newer, and a merge
	 *  would read the other device's text as deleted here. */
	private baselineUnknown(path: string): boolean {
		return this.syncState.get(normalizePath(path))?.hash === 0;
	}

	/** True only when this path has a recorded CRDT baseline that disagrees
	 *  with disk — a real external-edit-while-closed that must be captured into
	 *  CRDT. No baseline (fresh note → the bounded REST fullSync uploads it and
	 *  the backend bind/3 seeds CRDT from content) or in-sync => false, so
	 *  cold-start does NOT open a Y.Doc per note (the reconnect-storm amplifier).
	 *  Inverse of isUnchangedSynced except it also requires a baseline to exist.
	 *  Also the general "disk drifted from the CURRENT baseline, excluding our
	 *  own in-flight write" test for the drift-copy sites; keep it that broad. */
	needsColdReconcile(path: string, content: string): boolean {
		const normalized = normalizePath(path);
		const state = this.syncState.get(normalized);
		if (state === undefined) return false;
		const hash = fnv1a(content);
		// Disk holding exactly what an in-flight flushFromCrdt is writing is the
		// engine's own write, not drift (#578). See `flushingHash`.
		return state.hash !== hash && !this.flushingHash.get(normalized)?.has(hash);
	}

	/** The body this device's own first create sent for `path`'s note, until the
	 *  create-ack stamps a baseline; null otherwise. */
	private ownBaseBody(path: string): string | null {
		const noteId = this.noteIdMap?.get(path);
		return (noteId != null ? this.ownGenesis.get(noteId) : undefined) ?? null;
	}

	/** Does the synced baseline cover `hash`: disk equal to it carries no local
	 *  edit, whatever the server has done since. */
	private isAckedBase(path: string, hash: number): boolean {
		return this.syncState.get(path)?.hash === hash;
	}

	/** The body a note's FIRST `crdt_create` sent, by note_id, from just before
	 *  the send until the create-ack stamps the baseline (or the create is
	 *  abandoned: `forgetOwnGenesis`). Kept off the sync-state row on purpose: a
	 *  row is sync evidence (#416) and marks a file tracked, which a create that
	 *  has not landed must not claim. In memory only, so it is only trusted for a
	 *  note created THIS session (`stampOwnGenesis`). */
	private ownGenesis = this.track(["vault", "destroy"], new Map<string, string>());

	/** Session start, for `stampOwnGenesis` (set in the constructor). */
	private ownGenesisSince = 0;

	/** Drop a note's own-create base: its create was abandoned (queue give-up)
	 *  or the note is gone, so no ack will ever clear it. */
	forgetOwnGenesis(noteId: string): void {
		this.ownGenesis.delete(noteId);
	}

	/** Record the body a note's first create sends, before it is sent. Only
	 *  for a note the server does not know yet (a rename's relocating create
	 *  has a head), only once (a re-sent create must not move the base to
	 *  whatever disk holds by then), and only for a file created in THIS
	 *  session: after a restart a re-sent create may find the server holding an
	 *  EARLIER body (the first create landed, its ack was lost), and the disk
	 *  then is an edit on top of it, not what the server was sent. */
	private stampOwnGenesis(noteId: string, path: string, content: string): void {
		if (this.ownGenesis.has(noteId) || this.getCrdtHead(path) != null) return;
		// An oversized body never creates over CRDT, so nothing would clear it.
		if (exceedsCrdtNoteLimit(content, MAX_CRDT_NOTE_BYTES)) return;
		// Fail closed: an unknown creation time (stub, adapter without ctime)
		// grants no base, which is the old two-way diff.
		if (!this.createdThisSession(path)) return;
		this.ownGenesis.set(noteId, content);
	}

	/** Was `path`'s file created since this session started? False when its
	 *  creation time is unknown. */
	private createdThisSession(path: string): boolean {
		const ctime = this.app.vault.getFileByPath?.(normalizePath(path))?.stat?.ctime;
		return typeof ctime === "number" && ctime >= this.ownGenesisSince;
	}

	/** A file whose text no sync has recorded and this device made: created this
	 *  session, being created on the server now, or marked for its first upload
	 *  (`awaitsUpload`, which survives a restart). Its text exists nowhere else, so
	 *  another writer's note at the path must not replace it silently (#804). Any
	 *  other file without a baseline is a first sync, a reinstall or lost plugin
	 *  data: thousands at once, and the server's text wins there as before. */
	private isUnsyncedNewFile(path: string): boolean {
		const normalized = normalizePath(path);
		const row = this.syncState.get(normalized);
		// `hash: 0` is a head-only placeholder: no text was ever recorded.
		if ((row?.hash ?? 0) !== 0) return false;
		return (
			// The mark itself, not `awaitsUpload`: a head lands on the row before the
			// server's text does, and the text is no less unsent for it.
			row?.unbanked === "never_sent" ||
			row?.unbanked === "undecided" ||
			this.creatingPaths.has(normalized) ||
			this.createdThisSession(path)
		);
	}

	/** The first load of a note this device made is not settled: its text is only
	 *  in the file, the server's only in the doc. Saved with the row, so an app
	 *  that closes in between settles it at the next start instead of taking the
	 *  file for an edit of the server's text. */
	isLoadUndecided(noteId: string): boolean {
		const path = this.noteIdMap?.pathForId(noteId);
		if (!path) return false;
		return this.syncState.get(normalizePath(path))?.unbanked === "undecided";
	}

	/** THE way out of `isLoadUndecided`; everything that would write, record,
	 *  send, bind or delete such a note comes through here first. Both texts are
	 *  stored, then the note goes on with the server's: this device's text gets
	 *  one copy, an open editor shows the server's text and binds, the file is
	 *  written, and the baseline ends the mark. True when settled. When a step
	 *  fails the note stays undecided, and the next caller tries again.
	 *  One run at a time per note; a later caller looks again. */
	settleUndecided(noteId: string): Promise<boolean> {
		if (!this.isLoadUndecided(noteId) && !this.undecidedEditors.has(noteId))
			return Promise.resolve(true);
		const before = this.settling.get(noteId);
		const run = (async () => {
			await before?.catch(() => false);
			return this.settleNow(noteId);
		})();
		this.settling.set(noteId, run);
		const done = () => {
			if (this.settling.get(noteId) === run) this.settling.delete(noteId);
		};
		void run.then(done, done);
		return run;
	}

	private readonly settling = this.track(
		["vault", "destroy"],
		new Map<string, Promise<boolean>>(),
	);

	private async settleNow(noteId: string): Promise<boolean> {
		const path = this.noteIdMap?.pathForId(noteId);
		if (!path || !this.crdt || this.syncBlocked) return false;
		const normalized = normalizePath(path);
		const server = await this.crdt.projectedText(noteId);
		// Blank also when another device emptied the note; the doc knows. A canvas
		// is never blank (it projects JSON), so an empty one is always refused.
		if (
			this.holdsNoText(normalized, server) &&
			(await this.emptyWriteRefusal(noteId)) !== null
		) {
			// The server's text is not here yet; its load settles the note.
			if (this.isLoadUndecided(noteId)) void this.loadServerState(noteId);
			return false;
		}
		const file = this.app.vault.getFileByPath(normalized);
		const disk = file ? await this.app.vault.cachedRead(file) : null;
		/** The file's text, once an editor's copy holds all of it. */
		let handled: string | null = null;
		for (const [editor, own] of [...(this.undecidedEditors.get(noteId) ?? [])]) {
			const shown = await this.keepEditorText(normalized, noteId, editor, own);
			if (shown === false) return false;
			if (shown !== null && disk !== null && holdsAllOf(toLf(shown), toLf(disk)))
				handled = disk;
		}
		if (!this.isLoadUndecided(noteId)) return true;
		await this.writeFirstLoad(normalized, server, noteId, handled);
		if (this.isLoadUndecided(noteId)) return false;
		// The doc's text came from the server, so the next edit is an op on it. As
		// a create it would be answered "occupied", and the reload would win.
		this.markServerKnown(normalized);
		return true;
	}

	/** Keep an open editor's text, then show it the server's and let it bind,
	 *  with no await in between. Returns the text kept; null when the editor is
	 *  gone, false when no copy could be made. */
	private async keepEditorText(
		normalized: string,
		noteId: string,
		editor: UndecidedEditor,
		own: OwnCopy,
	): Promise<string | null | false> {
		let last = this.crdt?.residentProjection(noteId);
		if (last === undefined) return null;
		const server = () => (last = this.crdt?.residentProjection(noteId) ?? last ?? "");
		const kept = await keepShownText({
			read: () => editor.read(),
			same: (shown) => shown.trim() === "" || sameNoteText(server(), shown),
			keep: (shown) => this.keepConflictCopy(normalized, shown, undefined, undefined, own),
			show: (shown) => {
				this.closeUndecided(noteId, editor);
				editor.show(flushTarget(server(), shown).onDisk);
			},
		});
		if (kept === "gone") return null;
		return typeof kept === "string" ? false : kept.shown;
	}

	/** Editors open on an undecided note, not bound yet. */
	private readonly undecidedEditors = this.track(
		["vault", "destroy"],
		new Map<string, Map<UndecidedEditor, OwnCopy>>(),
	);

	/** An editor opened an undecided note: it binds when the note is settled
	 *  (`UndecidedEditor.show`). Returns how to withdraw it. */
	openUndecided(noteId: string, editor: UndecidedEditor): () => void {
		const open = this.undecidedEditors.get(noteId) ?? new Map<UndecidedEditor, OwnCopy>();
		this.undecidedEditors.set(noteId, open.set(editor, { path: null, text: "" }));
		const stop = retryUntilKept(() =>
			this.settleUndecided(noteId).catch((e) => {
				rlog().warn("crdt", `undecided note not settled on open: ${errMsg(e)}`);
				return false;
			}),
		);
		return () => {
			stop();
			this.closeUndecided(noteId, editor);
		};
	}

	private closeUndecided(noteId: string, editor: UndecidedEditor): void {
		const open = this.undecidedEditors.get(noteId);
		open?.delete(editor);
		if (open?.size === 0) this.undecidedEditors.delete(noteId);
	}

	/** Blank, or a canvas with nothing on it. An empty doc projects either one
	 *  before the server's state is in, so neither is ever "the server's text". */
	private holdsNoText(normalized: string, text: string): boolean {
		return (
			text.trim() === "" || (this.isCanvasPath(normalized) && sameCanvas(text, EMPTY_CANVAS))
		);
	}

	/** A create that has to wait in the queue: mark a new file, so a restart still
	 *  knows its text was never sent. Not an old one, which an interrupted first
	 *  sync queues too. */
	private markQueuedNewFile(path: string): void {
		const normalized = normalizePath(path);
		if (!this.syncState.has(normalized) && this.isUnsyncedNewFile(normalized))
			this.stampSyncedRow(normalized, { hash: 0, unbanked: "never_sent" });
	}

	/** Hashes of the bodies in-flight `flushFromCrdt` calls are writing, per
	 *  path, with a count (the registry starts one unqueued flush per remote
	 *  update, so several can overlap on one path).
	 *
	 *  `flushFromCrdt` records the baseline only AFTER the write resolves, but
	 *  `vault.modify` caches the new text right after the write, before its
	 *  stat — so `cachedRead` already returns it. A fan-out landing in that
	 *  window ran `captureDiskDriftBeforeRemote`, compared the new disk against
	 *  the OLD baseline (often the head-only `hash: 0` row `setCrdtHead`
	 *  leaves), and diffed the engine's own write into the doc as a
	 *  client-authored edit (#578). Discovery reaches `modify` through
	 *  `createFileWithFolders`' "already exists" fallback when a fan-out's
	 *  flush created the file first. Relay's rule is that a disk change equal
	 *  to what the doc already wrote is not an edit; this bridges the window
	 *  where our baseline has not caught up yet.
	 *
	 *  Cleared by: each flush's own `finally`, success or failure (the baseline
	 *  takes over on success). If that never fires (a write that hangs
	 *  forever), the entry only hides byte-identical engine content.
	 *  ponytail: keyed by the path at flush start; a rename landing mid-write
	 *  leaves the new path unguarded for that one write, the pre-#578
	 *  behaviour. Re-key on rename if that window ever shows up in logs. */
	private readonly flushingHash = this.track(
		["vault", "destroy"],
		new Map<string, Map<number, number>>(),
	);

	/** Paths where writes overlapped (two in flight at once, or an
	 *  already-matching check while one was in flight): until the path's last
	 *  write settles, each write records its baseline only if disk still holds
	 *  its text. Cleared with `flushingHash`. */
	private readonly flushOverlap = this.track(["vault", "destroy"], new Set<string>());

	/** Paths whose own create round trip is running: from just before
	 *  `crdt_create` is sent until its ack is adopted (seed, genesis flush,
	 *  baseline). Disk still holds the raw pre-create bytes in that window and
	 *  the row is at best a `hash: 0` placeholder, so catch-up's drift check
	 *  reads the note's own create as a local edit and writes a "(conflict)"
	 *  copy (backend e2e test_101). Catch-up parks such a change in
	 *  `deferredDuringCreate` instead; `endCreate` replays it against the
	 *  settled row (the catch-up cursor has already moved past it, so nothing
	 *  else would). Set by `beginCreate`, cleared by `endCreate` in each create's
	 *  `finally`, live (pushFile) and queued (crdt-op-dispatch) alike. */
	private readonly creatingPaths = this.track(["vault", "destroy"], new Set<string>());
	private readonly deferredDuringCreate = this.track(
		["vault", "destroy"],
		new Map<string, { change: NoteChange; noteId: string | null }>(),
	);

	beginCreate(path: string): void {
		this.creatingPaths.add(normalizePath(path));
	}

	async endCreate(path: string): Promise<void> {
		const normalized = normalizePath(path);
		this.creatingPaths.delete(normalized);
		const parked = this.deferredDuringCreate.get(normalized);
		if (!parked) return;
		this.deferredDuringCreate.delete(normalized);
		const { change, noteId } = parked;
		// The note went on meanwhile: this text is an old one of it, and its file may
		// have another name (#865).
		if ((change.seq ?? 0) < (this.feedSeq.get(noteId ?? "") ?? 0)) return;
		const deletedAt = noteId ? this.crdt?.deletedAtSeq?.(noteId) : undefined;
		if (deletedAt !== undefined && (change.seq ?? 0) <= deletedAt) return;
		const at = (noteId && this.noteIdMap?.pathForId(noteId)) || change.path;
		try {
			await this.applyChange({ ...change, path: at });
		} catch (e) {
			rlog().warn(
				"pull",
				`replay of a change deferred during create failed for ${noteRef(normalized)}: ${errMsg(e, normalized)}`,
			);
		}
	}

	/** Strand-heal drain (#569): fold an unpushed disk edit into the note's
	 *  doc, then write the doc's CURRENT projection. The content captured when
	 *  the id stranded can predate both a local edit and later doc updates, so
	 *  writing it reverts whichever landed in between. */
	async flushStrandedNote(path: string, noteId: string): Promise<boolean> {
		if (!this.crdt) return false;
		// captureDiskDriftBeforeRemote's precondition: a history-less doc would
		// mint a second lineage (#234).
		if (
			(await this.crdt.hasHistory(noteId)) &&
			!(await this.captureDiskDriftBeforeRemote(path, noteId))
		) {
			return false;
		}
		return this.flushFromCrdt(path, await this.crdt.projectedText(noteId), undefined, noteId);
	}

	/** Does this note hold local text the server has not confirmed? The row's
	 *  mark, or the registry's resend list (all a row of an older version has). */
	private isUnconfirmed(path: string, noteId: string | null): boolean {
		// A rename that runs may have moved the row already.
		const moved = noteId ? this.noteIdMap?.pathForId(noteId) : null;
		return (
			this.syncState.get(path)?.unconfirmed === true ||
			(!!moved && this.syncState.get(normalizePath(moved))?.unconfirmed === true) ||
			(noteId !== null && this.crdt?.confirmed?.(noteId) === false)
		);
	}

	/** The server confirmed all the note's doc holds, or a local edit went past
	 *  that. In memory: it is saved with the row's next save, the same one that
	 *  saves the edit's baseline. */
	setConfirmed(noteId: string, confirmed: boolean): void {
		if (confirmed) {
			this.settleRow(noteId);
			return;
		}
		const path = this.noteIdMap?.pathForId(noteId);
		const row = path ? this.syncState.get(normalizePath(path)) : undefined;
		if (row) row.unconfirmed = true;
	}

	/** The ONE place a row's `unconfirmed` mark is cleared, for every kind of
	 *  confirmation, and where a loaded doc is checked against a marked row.
	 *
	 *  A confirmation proves only what the DOC holds. The doc can have lost the
	 *  row's text (a failed or evicted IndexedDB store), while the baseline still
	 *  says "taken in", so nothing else would know the edit exists. Then the edit
	 *  counts as never taken in: without its baseline the next pass folds it
	 *  again, and until then it reads as an unsynced edit everywhere. */
	settleRow(noteId: string): void {
		const path = this.noteIdMap?.pathForId(noteId);
		const np = path ? normalizePath(path) : null;
		const row = np ? this.syncState.get(np) : undefined;
		if (!np || !row?.unconfirmed || row.hash === 0) return;
		const holds = this.crdt?.holdsText?.(noteId, row.hash);
		if (holds === "yes") {
			if (this.crdt?.confirmed?.(noteId) === true) delete row.unconfirmed;
			return;
		}
		if (holds === undefined) return;
		if (holds === "no") this.crdt?.distrustMergeBase?.(noteId);
		rlog().warn(
			"crdt",
			`stored doc lacks this note's last local edit, taking it in again: ${noteRef(np)} note_id=${noteId}`,
		);
		this.clearPushedBaselineForId(noteId);
		const file = this.app.vault.getFileByPath(np);
		if (file) this.handleModify(file);
	}

	/** Every live edit of a note is stored, but the server never confirmed what
	 *  its doc held before them (a doc older than the acked mark): send it whole
	 *  once, whose ack settles it. */
	settleOlderWork(noteId: string): void {
		void this.resendUnacked([noteId]);
	}

	/** `row`, about to replace `path`'s row, with the mark if the note has one.
	 *  No row write clears it (`settleRow` does). */
	private withUnconfirmed(path: string, row: FileSyncState): FileSyncState {
		const noteId = this.noteIdMap?.get(path);
		const marked =
			row.unconfirmed === true ||
			this.syncState.get(path)?.unconfirmed === true ||
			(noteId != null && this.crdt?.confirmed?.(noteId) === false);
		return marked ? { ...row, unconfirmed: true } : row;
	}

	/** After a row write: a mark the server already answered for can go. */
	private settleIfConfirmed(path: string): void {
		const noteId = this.noteIdMap?.get(path);
		if (noteId && this.crdt?.confirmed?.(noteId) === true) this.settleRow(noteId);
	}

	/** Must `disk` be kept as a conflict copy before the server's word removes
	 *  the file? Yes when it holds text the server may not have: an edit the doc
	 *  never took (disk differs from the doc), or one it took that the server
	 *  has not confirmed. Asked by `keepUnconfirmedText` for every such path.
	 *
	 *  A baseline that differs from disk is not enough on its own: a note whose
	 *  text came through the open editor trips it while the server has it all.
	 *  Nor is the handshake flag, which every disconnect wipes (Engram e2e
	 *  test_cold_heal_room_budget). Registries without the probes (older test
	 *  doubles) fall back to the baseline alone. */
	private async shouldKeepDriftCopy(
		normalized: string,
		disk: string,
		noteId: string | null,
	): Promise<boolean> {
		// Notes only. An attachment's `disk` is binary read as text, which never
		// hashes like the base64 baseline its push recorded, so every synced
		// attachment read as drifted and its delete wrote `img.png (conflict).md`
		// holding the image bytes. Attachments have no CRDT room to lose.
		if (!this.isCrdtEligiblePath(normalized)) return false;
		if (this.awaitsUpload(normalized)) return true; // the server never had this text
		const waits =
			this.isUnconfirmed(normalized, noteId) || this.needsColdReconcile(normalized, disk);
		if (waits && this.isUnsyncedNewFile(normalized)) return true;
		// Renames that crossed left the row at another path (`offBase`).
		if (!waits && (this.syncState.has(normalized) || !(await this.offBase(noteId, disk))))
			return false;
		// Past the size limit an edit never enters the doc, so it was never sent.
		if (exceedsCrdtNoteLimit(disk, MAX_CRDT_NOTE_BYTES)) return true;
		if (!noteId || typeof this.crdt?.hasUndeliveredOps !== "function") return true;
		// A bound editor's text is in the doc, once it sends it.
		const bound = this.isLiveBound(normalized) && !this.openingEditors.has(noteId);
		// Project FIRST: it awaits hydration (and the persisted ack load). An
		// entry still loading holds an empty doc, whose receipt reads true.
		let docText: string;
		try {
			docText = await this.crdt.projectedText(noteId);
		} catch {
			// Unreadable doc: keep the copy, the data-safe answer.
			return true;
		}
		// `isKeptElsewhere` after the load, which it asks. A doc that reads as disk
		// took it in an earlier session.
		if (!sameNoteText(docText, disk)) {
			// The editor holds text the doc does not have yet.
			if (bound && this.crdt.hasUndeliveredOps(noteId)) return true;
			if (!bound && !(await this.isKeptElsewhere(noteId, disk))) return true;
		}
		if (this.crdt.hasCurrentDeliveryReceipt?.(noteId) === true) return false;
		// Asked again: loading the doc compared it with the stored server mark.
		return this.isUnconfirmed(normalized, noteId) || this.crdt.hasUndeliveredOps(noteId);
	}

	/** Is a text that landed after the first one was asked about an edit the server
	 *  may lack? Without a row nothing shows it is the server's, so yes. */
	private asksAboutLateText(path: string, noteId: string | null) {
		return async (text: string): Promise<boolean> =>
			!this.syncState.has(path) || (await this.shouldKeepDriftCopy(path, text, noteId));
	}

	/** Ask before removing a note's file because of the server: when it holds
	 *  text the server may not have, write that text as a conflict copy first.
	 *  False: the file must stay, the copy failed and the server never had the
	 *  text (`keepsOnlyText`). Any other failed copy does not block the delete.
	 *  Else the text that is safe now, for `applyRemoteRemoval`; undefined when
	 *  there is none (an attachment, a file that cannot be read). */
	private async keepUnconfirmedText(
		file: TFile,
		noteId: string | null,
		why: string,
		/** No sync ever recorded this file, and the server just refused it. */
		neverSynced = false,
	): Promise<SafeText | undefined | false> {
		const path = normalizePath(file.path);
		if (!this.isCrdtEligiblePath(path)) return undefined;
		const switched = this.vaultFence();
		let safe: SafeText | undefined;
		try {
			const disk = await this.app.vault.cachedRead(file);
			safe = { text: disk, copyAt: path, switched };
			// Text that lands while that loads the doc is asked about too: an edit was
			// never sent, but our own write of the server's text needs no copy (#885).
			const asks = this.asksAboutLateText(path, noteId);
			// Whatever the answer about the older text: a write that landed meanwhile
			// took its record too, so the older text reads as an edit.
			let keep = neverSynced || (await this.shouldKeepDriftCopy(path, disk, noteId));
			let now = await this.app.vault.cachedRead(file);
			let judged = disk;
			for (let round = 0; !neverSynced && now !== judged; round++) {
				keep = round === HELD_TEXT_ROUNDS || (await asks(now));
				judged = now;
				if (round < HELD_TEXT_ROUNDS) now = await this.app.vault.cachedRead(file);
			}
			if (!keep || switched()) return { ...safe, text: now, asks };
			const copy = await this.keepHeldText(path, now);
			rlog().info(
				"conflict",
				`${why}: unconfirmed text → keep-both | original=${noteRef(path)} copy=${noteRef(copy)}`,
			);
			// A file no sync recorded has nothing to ask: any later text is an edit.
			return { ...safe, text: now, asks: neverSynced ? undefined : asks };
		} catch (e) {
			rlog().warn(
				"conflict",
				`${why}: keeping unconfirmed text failed for ${noteRef(path)}: ${errMsg(e, path)}`,
			);
			return this.keepsOnlyText(path, e) ? false : safe;
		}
	}

	/** The doc's current text when `normalized` maps to a doc with history,
	 *  else null: what disk must hold for a CRDT note (#570). Asks a doc that is
	 *  in memory, or one this device already tracks (a sync-state row): a note
	 *  with neither has no local history to find, and hydrating a Y.Doc for it
	 *  would open one per note on a first sync. */
	private async currentDocText(normalized: string): Promise<string | null> {
		const crdt = this.crdt;
		const noteId = this.noteIdMap?.get(normalized);
		if (!crdt || !noteId || typeof crdt.hasHistory !== "function") return null;
		const resident = typeof crdt.hasDoc === "function" && crdt.hasDoc(noteId);
		if (!resident && !this.syncState.has(normalized)) return null;
		if (!(await crdt.hasHistory(noteId))) return null;
		return crdt.projectedText(noteId);
	}

	/** Write a remote-merged CRDT result to disk.
	 *  Marks the path recentlyFlushed first so the resulting vault.modify/create
	 *  event is suppressed by the recentlyFlushed guard in handleModify (the
	 *  'create' handler routes through handleModify too).
	 *  Safe to call from main.ts — does not expose the private markRecentlyFlushed.
	 *  Requires the sync gate to be open — returns early when blocked so inbound
	 *  CRDT frames cannot overwrite local files before the user picks a direction.
	 *
	 *  Disk follows the doc (Engram#2271). Every CRDT-managed write to a
	 *  note's file comes through here, from callers that captured their text
	 *  BEFORE awaiting: the stream event's first-delivery apply (the row body),
	 *  catch-up's replay (the row body), and one registry flush per remote
	 *  update. Five REST saves ~16 ms apart put them all in flight on one new
	 *  note. A snapshot landing after a newer write (the create race's
	 *  "already exists" fallback, or a caller slower than the next fan-out)
	 *  left disk holding text the doc had moved past; its modify event then
	 *  read as a user edit and was pushed into the doc, reverting the note
	 *  here and, through the server, on every device.
	 *
	 *  So a note whose doc has history is written with the doc's text as of
	 *  the write itself (`currentDocText`, asked again right before each disk
	 *  call), never a caller's snapshot. A write that lands late then holds the
	 *  newest doc, and reading it back as an edit is a no-op diff. A doc with
	 *  no history (discovery) still writes the caller's text: the row body is
	 *  all there is. */
	async flushFromCrdt(
		path: string,
		content: string,
		loadedId?: string,
		/** The note, when the caller has it: a rename may take it off `path`. */
		noteId?: string,
	): Promise<boolean> {
		const normalized = normalizePath(path);
		const id = loadedId ?? noteId ?? this.noteIdMap?.get(normalized);
		if (id && this.isLoadUndecided(id) && !this.holdsNoText(normalized, content))
			return this.settleUndecided(id);
		if (loadedId !== undefined) return this.writeFirstLoad(normalized, content, loadedId);
		return (
			(await this.writeCrdtNote(
				path,
				content,
				undefined,
				undefined,
				undefined,
				id ?? undefined,
			)) !== null
		);
	}

	/** Write a doc's first server state over the file, keeping the file's text. */
	private async writeFirstLoad(
		normalized: string,
		content: string,
		loadedId: string,
		/** The file's text, already kept with an editor's. */
		handled: string | null = null,
	): Promise<boolean> {
		// The pull and the create's answer can both write a first load. One at a
		// time: the second must see what the first left and recorded (#804).
		const before = this.fileLoads.get(normalized);
		const load = (async () => {
			if (before) {
				await withTimeout(before, DISK_LIMIT_MS).catch(() => {});
				// That write may have merged the file's text in: `content` is old.
				const now = await this.currentDocText(normalized);
				if (now?.trim()) content = now;
			}
			const from = handled === null ? undefined : { text: content, base: null, handled };
			return (await this.writeCrdtNote(normalized, content, loadedId, from)) !== null;
		})();
		this.fileLoads.set(normalized, load);
		try {
			return await load;
		} finally {
			if (this.fileLoads.get(normalized) === load) this.fileLoads.delete(normalized);
		}
	}

	/** First loads being written now, per path: the last in line. */
	private readonly fileLoads = this.track(
		["vault", "destroy"],
		new Map<string, Promise<boolean>>(),
	);

	/** The last editor of `path` closed: write the doc's text. Not over a file no
	 *  sync has recorded: Obsidian saved the editor's text there on close, and by
	 *  the time of the write the doc may hold another device's (#804). */
	async flushReleased(path: string, content: string): Promise<void> {
		if (!this.isUnsyncedNewFile(path)) await this.flushFromCrdt(path, content);
	}

	/** `flushFromCrdt`, returning the text now on disk for the note (null: the
	 *  gate is shut, the write was refused, or it failed). A caller that
	 *  branches on what was written must use this, not its own snapshot: the
	 *  write may hold the doc's newer text. */
	async writeCrdtNote(
		path: string,
		content: string,
		loadedId?: string,
		/** An earlier try's outcome, when newer text reached the file before its write. */
		retry?: LoadResolution & { round?: number },
		/** The disk text the caller already merged: the only one to replace. */
		expect?: string,
		/** The note this write is for, asked of the path when not given. */
		noteId = loadedId ?? this.noteIdMap?.get(normalizePath(path)) ?? undefined,
	): Promise<string | null> {
		const tried: WriteTry = { round: 0, expect, id: noteId, gone: this.goneSinceNow(noteId) };
		for (; tried.round < HELD_TEXT_ROUNDS; tried.round++) {
			const written = await this.tryCrdtWrite(path, content, loadedId, retry, tried);
			if (written !== undefined) return written;
			if (expect !== undefined) break;
		}
		// The file stays as it is; its own modify event brings the edit in.
		rlog().info("crdt", `write skipped: ${noteRef(path)} changed on disk`);
		return null;
	}

	/** Asks: was the note deleted since this call? */
	private goneSinceNow(noteId: string | undefined): () => boolean {
		const deletedAt = () => (noteId ? this.crdt?.deletedAtSeq?.(noteId) : undefined);
		const before = deletedAt();
		return () => deletedAt() !== undefined && deletedAt() !== before;
	}

	/** The deleted note's file came to `path` after the delete had looked there:
	 *  take it away. `text` is the part of it that is no edit. Only the file: the
	 *  delete has dealt with the note, and `path` may be another note's by now. That
	 *  one waits for this (`FileArrivals`), or has written its text: then it stays. */
	private takeAwayLate(file: TFile, noteId: string, text: string): Promise<void> {
		const path = normalizePath(file.path);
		return this.arrivals.run(path, noteId, async () => {
			const switched = this.vaultFence();
			const taken = () => {
				const holder = this.noteIdMap?.get(path);
				return (
					switched() ||
					this.app.vault.getFileByPath(path) !== file ||
					(!!holder && holder !== noteId && !!this.syncState.get(path)?.hash)
				);
			};
			if (taken()) return;
			// Its delete event must not reach the note that has the path now.
			this.files.mark(path, "renamedAway", ECHO_COOLDOWN_MS);
			try {
				await this.applyRemoteRemoval(file, {
					kept: this.readBeforeDelete(path, text, taken),
				});
			} finally {
				if (this.app.vault.getFileByPath(path) === file)
					this.files.clearMarker(path, "renamedAway");
			}
		});
	}

	/** One try of `writeCrdtNote`. Undefined: the file held, or got, text the doc
	 *  had not taken in. That is in the doc or a copy now, so look again. */
	private async tryCrdtWrite(
		path: string,
		content: string,
		loadedId: string | undefined,
		retry: (LoadResolution & { round?: number }) | undefined,
		tried: WriteTry,
	): Promise<string | null | undefined> {
		if (this.syncBlocked) {
			// FALSE, not true. This wrote nothing, and claiming otherwise is what
			// made the 2026-08-13 prod failure invisible: the `true` propagated
			// into `changed`, counted the note as a downloaded file, drove the bar
			// to 100%, made the recap claim success, and suppressed the
			// no-files-produced anomaly — all while the vault stayed empty.
			// Folders bypass this gate entirely (direct vault.createFolder), which
			// is why the user saw every folder arrive and not one note.
			//
			// A no-op must never report as work. The caller decides what to do
			// about a closed gate; it cannot decide anything if we lie to it.
			devLog().log("sync-blocked", `flushFromCrdt short-circuited — gate closed: ${path}`);
			return null;
		}
		tried.id ??= this.noteIdMap?.get(normalizePath(path)) ?? undefined;
		if (tried.id && this.isLeaving(tried.id)) {
			this.writesAfterLeave.add(tried.id);
			return null;
		}
		const lands = (tried.id && this.noteIdMap?.pathForId(tried.id)) || path;
		await this.arrivals.others(this.inboundLandingPath(lands), tried.id);
		// The file as first seen, wherever it is now. No file at the caller's path:
		// the note may have left it since.
		const where = (): string => {
			tried.file ??=
				this.app.vault.getFileByPath(normalizePath(path)) ??
				(tried.id ? this.fileOnItsWay(tried.id) : null) ??
				undefined;
			if (tried.file) return normalizePath(tried.file.path);
			return this.inboundLandingPath(
				(tried.id && this.noteIdMap?.pathForId(tried.id)) || path,
			);
		};
		let normalized = where();
		// The doc's text, never blank: a blank doc does not override a caller's
		// text here, so the empty-write guard below always sees what is written.
		// It keeps disk's own frontmatter bytes when they mean the same as the
		// doc's (`flushTarget`): the codec re-serialises YAML (flow
		// lists, spacing, comments), and a flush must never rewrite what the
		// user wrote when the meaning is unchanged. Equal by meaning then reads
		// as "disk already holds it" below, so nothing is written at all.
		// Asked under the path the note has now: a rename during this write must not
		// turn the answer into "no doc", or the caller's older text is written over
		// an edit the doc has just taken from the file.
		tried.id ??= this.noteIdMap?.get(normalized) ?? undefined;
		const loadId = tried.id;
		const latest = async (): Promise<string | null> => {
			const at = normalizePath((loadId && this.noteIdMap?.pathForId(loadId)) || normalized);
			let text = await this.currentDocText(at);
			if (text === null) return null;
			const onDiskNow = this.app.vault.getAbstractFileByPath(tried.file?.path ?? at);
			const id = this.noteIdMap?.get(at);
			// Rare (a note an old plugin damaged), so the common path gains no
			// await and no disk read. The doc is hydrated: it just projected.
			if (id && onDiskNow instanceof TFile && this.crdt?.hasHiddenAtLoad?.(id)) {
				this.crdt.adoptHiddenFromDisk(id, await this.app.vault.cachedRead(onDiskNow));
				text = await this.currentDocText(at);
			}
			if (text === null || text.trim() === "") return null;
			return onDiskNow instanceof TFile
				? flushTarget(
						text,
						await this.app.vault.cachedRead(onDiskNow),
						id ? this.crdt?.remotelyEdited?.(id) : undefined,
					).onDisk
				: text;
		};
		// A write that did not come through `settleUndecided` settles it too.
		if (loadedId === undefined && loadId && this.isLoadUndecided(loadId)) loadedId = loadId;
		if (loadedId !== undefined && content.trim() !== "" && this.isUnsyncedNewFile(normalized))
			this.patchSyncedRow(normalized, { hash: 0, unbanked: "undecided" });
		// A first load's text is the registry's projection of that load: the
		// interlock below resolves held input against exactly that.
		if (loadedId === undefined) content = (await latest()) ?? content;
		normalized = where();
		const file = this.app.vault.getAbstractFileByPath(normalized);
		// Gone since the last try: deleted or renamed, never made anew here.
		if (tried.seen !== undefined && !(file instanceof TFile)) return null;
		if (file instanceof TFile) tried.file = file;
		// Idempotency: skip the write when the file already holds exactly this
		// content. An identical re-push re-flushes the same CRDT body; rewriting it
		// needlessly bumps mtime and emits a modify echo, which reads as a spurious
		// local change (e2e test_78 hash-only). No write → nothing to echo-suppress,
		// so we also skip markRecentlyFlushed.
		// A repeat try reads past Obsidian's cache, which may be what was stale.
		const onDisk =
			file instanceof TFile
				? await (tried.round > 0
						? this.app.vault.read(file)
						: this.app.vault.cachedRead(file))
				: null;
		// An empty canvas is no text of the server's: never over a file of ours.
		if (
			onDisk !== null &&
			this.isCanvasPath(normalized) &&
			this.holdsNoText(normalized, content) &&
			!this.holdsNoText(normalized, onDisk) &&
			this.isUnsyncedNewFile(normalized)
		)
			return null;
		// Disk still at the baseline is a merge base, even with none recorded
		// yet (the first launch after upgrade): if this write then fails, the
		// next disk edit still merges from it instead of reverting the doc.
		if (onDisk !== null && onDisk !== content && this.isUnchangedSynced(normalized, onDisk)) {
			const noteId = this.noteIdMap?.get(normalized);
			if (noteId) this.crdt?.seedMergeBase?.(noteId, onDisk);
		}
		if (file instanceof TFile && onDisk === content) {
			// Disk already holds this content, but the baseline may still be
			// missing (an earlier flush created the file before this fix). Record
			// it so a later server tombstone isn't misread as a resurrection.
			this.recordCrdtBaseline(this.rowPathOf(file, loadId), content, { settles: true });
			// A write still in flight here may land before or after this read:
			// it must check disk before it records.
			if (this.flushingHash.has(normalized)) this.flushOverlap.add(normalized);
			return content;
		}
		// Disk-drift interlock: `loadedId` marks the doc's first server state
		// (see `resolveDriftOnLoad`). Never written over held local input.
		// When it resolved held input (a merge, or a forced merge it could not
		// seed) that text is written verbatim: re-asking the doc would drop the
		// input. With nothing held it answered the load projection, which the
		// doc may have moved past while it awaited, so that one is re-asked.
		let verbatim = false;
		let resolved: LoadResolution | null = null;
		/** The only disk text the write may replace (#813). */
		let still = tried.expect ?? onDisk ?? undefined;
		if (loadedId === undefined && tried.expect === undefined && file instanceof TFile) {
			const before = tried.seen;
			tried.seen = onDisk ?? undefined;
			const changed = before !== undefined && before !== onDisk;
			// Only properties still being typed: the file has them, the doc nothing new.
			if (loadId && onDisk && this.crdt?.lacksOnlyRefused?.(loadId, onDisk)) return onDisk;
			const next = await this.takeInUnseen(normalized, file, loadId, onDisk ?? "", changed);
			if (next !== "write") return next === "again" ? undefined : null;
		}
		if (loadedId !== undefined && file instanceof TFile) {
			const from = retry ?? { text: content, base: null, handled: null };
			resolved = await this.resolveDriftOnLoad(normalized, file, loadedId, from);
			if (resolved === null) return null;
			normalized = where(); // a rename may have landed: its record goes with the file
			if (resolved.typing && resolved.base !== null)
				return this.leaveToTyping(normalized, loadedId, resolved.base);
			verbatim = resolved.text !== content;
			content = resolved.text;
			// Also with nothing held: another write of this load may have just
			// recorded the note, and the user typed since the check (#804).
			still = resolved.disk;
		}
		const ask = verbatim ? undefined : latest;
		if (ask) content = (await ask()) ?? content;
		// Content-loss guard: a CRDT flush must never blank a non-empty file with a
		// STALE remote projection. The manager flushes projectNote(doc) on every
		// REMOTE_ORIGIN update (manager.ts), so a self-echo fan-out landing during a
		// genesis pre-seed window materializes the doc's transient EMPTY over the
		// content the author just wrote — the e2e test_09 content loss (the author's
		// own note is broadcast back to it). The rule is that disk follows the
		// authoritative doc, not a stale remote projection. Only blank when the
		// doc has GENUINELY converged empty (a real remote clear, e2e test_27): if
		// the doc still projects content, this empty is transient — skip the write.
		//
		// "Genuinely converged" also needs a doc that CAN vouch for the empty
		// (#538): an id the server has acked, whose doc has integrated at least
		// one struct. A cleared doc keeps its deleted items, so a real clear is
		// always seeded. No id, a never-seeded doc, or a fresh local mint (the
		// wrong-mint at file-open) projects "" because it knows nothing, and
		// writing that wiped the note, which the next push then fanned out.
		if (file instanceof TFile && content.trim() === "") {
			let prev = "";
			try {
				prev = await this.app.vault.cachedRead(file);
			} catch {
				// unreadable — leave prev empty so the guard below simply won't fire
			}
			if (prev.trim() !== "") {
				const noteId = this.noteIdMap?.get(normalized) ?? null;
				const refusal = await this.emptyWriteRefusal(noteId);
				if (refusal) {
					rlog().warn(
						"crdt",
						`flushFromCrdt: refused empty over ${prev.length}B for ${noteRef(normalized)} — ${refusal.reason}`,
					);
					// A doc still holding content means disk already has the truth, so
					// "handled" is honest. Every other refusal wrote nothing and disk
					// no longer matches what the caller was told: report false, or a
					// stamping caller records hash("") over the old body and the next
					// scan pushes that body back over the clear (#265 class).
					return refusal.docHasContent ? prev : null;
				}
			}
		}
		// Deleted meanwhile: the delete judged the file's text and took its record,
		// so that text would look unrecorded below and be saved as a false copy.
		if (tried.gone?.()) return null;
		// An older file no sync has recorded: save its text before it goes, and
		// replace only the text that was saved.
		const old = still ?? onDisk;
		if (
			old !== null &&
			!resolved?.handled &&
			!(file instanceof TFile && this.syncState.get(this.rowPathOf(file, loadId))?.hash) &&
			this.isUnrecordedText(normalized, old, content, loadedId !== undefined)
		) {
			if (!(await this.saveReplaced(normalized, old))) {
				if (loadId && file instanceof TFile) this.waitForSave(file, loadId);
				return null;
			}
			still = old;
		}
		this.markRecentlyFlushed(normalized);
		// Every text this write may put on disk is registered as in flight just
		// before its disk call (#578): the create race's fallback writes a
		// different text from the create it replaces.
		const inFlight = this.flushingHash.get(normalized) ?? new Map<number, number>();
		this.flushingHash.set(normalized, inFlight);
		const marked: number[] = [];
		const mark = (text: string) => {
			// Another write already in flight on this path: from here on, which
			// one lands last is decided by disk, not by order (see the record).
			if ([...inFlight.values()].reduce((a, b) => a + b, 0) > marked.length) {
				this.flushOverlap.add(normalized);
			}
			const h = fnv1a(text);
			inFlight.set(h, (inFlight.get(h) ?? 0) + 1);
			marked.push(h);
		};
		try {
			// Discovery (no file yet): CRDT delivered the body for a note this
			// device has never had on disk (it lived only in the Yjs doc). Create
			// it, or the note stays invisible here although its content is in the
			// local CRDT doc.
			const wrote = await this.writeNoteFile(
				normalized,
				file,
				content,
				ask,
				mark,
				still,
				tried,
			);
			if (wrote === undefined && resolved !== null && loadedId) {
				if (resolved.handled !== null && resolved.base !== null)
					return this.leaveToTyping(normalized, loadedId, resolved.base);
				const round = (retry?.round ?? 0) + 1;
				if (round >= HELD_TEXT_ROUNDS) return null; // keeps changing: leave it
				return await this.writeCrdtNote(path, content, loadedId, { ...resolved, round });
			}
			if (wrote === null || wrote === undefined) return wrote;
			const written = wrote.disk;
			this.replaced.done(normalized);
			// CRDT delivery IS a sync: record the last-synced baseline so the REST
			// reconcile path treats this note as server-known. Without it a
			// CRDT-delivered note has syncedHash=none, and a legitimate server
			// delete (folder-rename cleanup) trips the resurrection guard, which
			// re-pushes the old path and resurrects it forever (e2e test_34/78).
			//
			// The baseline is what disk HOLDS (#578, Engram#2271). A write alone
			// on its path landed last and records. When writes overlap (another
			// still in flight, or an already-matching check recorded meanwhile)
			// start order cannot say which landed last, so the write records only
			// if disk still holds its text; otherwise the write or edit that
			// overtook it owns the baseline. Ordering by start let a check that
			// resolved while a newer write was in flight mark that write
			// superseded: it landed unrecorded and its own text later read as a
			// user edit.
			const overlapped = this.flushOverlap.has(normalized);
			const landed = this.app.vault.getAbstractFileByPath(tried.file?.path ?? normalized);
			if (
				!overlapped ||
				(landed instanceof TFile && (await this.app.vault.cachedRead(landed)) === written)
			) {
				// An edit the file brought along is on disk but not synced: the
				// baseline is the text under it. Recorded as synced, the next
				// server text was written over it (#825).
				const row = landed instanceof TFile ? this.rowPathOf(landed, loadId) : normalized;
				this.recordCrdtBaseline(row, wrote.synced, { settles: true });
				if (loadedId && resolved?.handled) this.mergedOnLoad.set(loadedId, written);
			}
			return written;
		} catch (e) {
			// Return null (do NOT swallow silently): the remote-apply path's
			// onFlushToDisk wrapper turns this into a rejection so applyRemoteUpdate
			// rejects and crdtHead stays unadvanced (#235). recordCrdtBaseline is
			// intentionally NOT reached here — a failed write must not mark the note
			// synced. Best-effort callers (pull/materialize) ignore the return and
			// keep today's log-and-continue behavior.
			rlog().error(
				"crdt",
				`flushFromCrdt: write failed for ${noteRef(path)}: ${errMsg(e, path)}`,
			);
			return null;
		} finally {
			// Drop only our own counts: overlapping flushes keep theirs.
			for (const h of marked) {
				const n = (inFlight.get(h) ?? 1) - 1;
				if (n > 0) inFlight.set(h, n);
				else inFlight.delete(h);
			}
			if (inFlight.size === 0 && this.flushingHash.get(normalized) === inFlight) {
				this.flushingHash.delete(normalized);
				this.flushOverlap.delete(normalized);
			}
		}
	}

	/** Asked before every write over a note's file: does it hold an edit that no
	 *  doc and no copy has? `write`: no. `again`: it did, it is kept now, and the
	 *  doc's text may have changed with it. `leave`: it could not be kept.
	 *  `noteId`: the doc to merge it into; without one it gets a copy.
	 *  `changed`: the text landed while a write was under way, so it is an edit
	 *  even when no sync ever recorded this file. */
	private async takeInUnseen(
		normalized: string,
		file: TFile,
		noteId: string | null | undefined,
		disk: string,
		changed: boolean,
	): Promise<"write" | "again" | "leave"> {
		if (disk.trim() === "") return "write"; // nothing to keep
		const at = this.rowPathOf(file, noteId);
		const own = this.flushingHash.get(normalized)?.has(fnv1a(disk)) === true;
		// Recorded as synced, but the doc never took them in (#849).
		const refused = noteId ? this.crdt?.holdsRefusedProperties?.(noteId, disk) === true : false;
		const drifted =
			refused ||
			this.needsColdReconcile(at, disk) ||
			(!own &&
				!this.syncState.has(at) &&
				(changed ||
					(await this.offBase(noteId, disk)) ||
					// Its note is at another path by now and the base says nothing: that is
					// no proof the text is kept, so it is asked below (`isKeptElsewhere`).
					(!!noteId && at !== normalizePath(this.noteIdMap?.pathForId(noteId) ?? at))));
		if (!drifted) return "write";
		// Copied, but the copy is gone or changed: it needs another.
		const copied = noteId ? this.copiedDisk.get(noteId)?.hash === fnv1a(disk) : false;
		if (noteId && (await this.isKeptElsewhere(noteId, disk))) return "write";
		// Another file of this note is at its path already: this is the old one, and
		// who puts that away keeps its edit (`putAwayOldCopy`).
		if (noteId && this.isOldCopy(file, noteId)) return "leave";
		if (noteId && !copied && !refused) {
			// An open editor's save is in the doc already; another program's is not.
			if (this.isLiveBound(at) && this.crdt?.holdsEditorSave(noteId, disk)) return "write";
		}
		return (await this.takeInLateEdit(at, file, copied ? null : noteId, disk))
			? "again"
			: "leave";
	}

	/** A file whose row was left behind by renames that crossed: only the text its
	 *  doc and file last agreed on tells an edit then. Unknown: false. */
	private async offBase(noteId: string | null | undefined, disk: string): Promise<boolean> {
		const base = noteId ? await this.crdt?.mergeBaseOf?.(noteId) : null;
		return typeof base === "string" && base !== toLf(disk) && base !== disk;
	}

	/** The file's text, no older than its baseline. A write of the server's text
	 *  that ends during the read moves the merge base with it, and the text from
	 *  before would then read as the user taking the server's words out. */
	private async readWithBaseline(file: TFile, noteId: string | null): Promise<string> {
		const recorded = () => this.syncState.get(this.rowPathOf(file, noteId))?.hash;
		for (let tries = 0; ; tries++) {
			const before = recorded();
			const text = await this.app.vault.cachedRead(file);
			if (recorded() === before || tries === 3) return text;
		}
	}

	/** Where the row of `file` is. A rename here takes it along with the file, a
	 *  remote one moves the id and the row first and the file after them. */
	private rowPathOf(file: TFile, noteId: string | null | undefined): string {
		const here = normalizePath(file.path);
		const mapped = noteId ? this.noteIdMap?.pathForId(noteId) : null;
		const next = mapped ? normalizePath(mapped) : here;
		// The row at the old name can be another note's already.
		const left = !this.syncState.has(here) || (!!noteId && this.heldByAnother(here, noteId));
		return left && this.syncState.has(next) ? next : here;
	}

	/** Per note, its file while a remote rename takes it to another path. The id and
	 *  the row go first and the file follows, or, into a folder that is there
	 *  already, the files go first and their ids follow together. */
	private readonly followingFiles = this.track(["vault", "destroy"], new Map<string, TFile>());

	/** The file of a note whose path has none yet, because the rename that takes
	 *  it there still runs. A write there would make a second file, and the first
	 *  one's text would then count as an edit of it. */
	private fileOnItsWay(noteId: string): TFile | null {
		const file = this.followingFiles.get(noteId);
		const at = file && normalizePath(file.path);
		const next = this.noteIdMap?.pathForId(noteId);
		const waits =
			at &&
			next &&
			!this.app.vault.getFileByPath(normalizePath(next)) &&
			this.app.vault.getFileByPath(at) === file &&
			(this.noteIdMap?.get(at) ?? noteId) === noteId;
		// Not moved yet: its rename may be about to start.
		const home = at && next && at === normalizePath(next);
		if (file && !waits && !home) this.followingFiles.delete(noteId);
		return waits ? file : null;
	}

	/** The note whose file this is while the rename that takes it to the note's
	 *  path still runs (`fileOnItsWay`): the path it has now names no note. */
	private noteOnItsWay(file: TFile): string | null {
		for (const [noteId, moving] of this.followingFiles)
			if (moving === file && this.fileOnItsWay(noteId)) return noteId;
		return null;
	}

	/** Has the note moved on to a path that has a file of its own? Then `file` is
	 *  what it left behind, older than the doc: neither written nor pushed. */
	private isOldCopy(file: TFile, noteId: string): boolean {
		const next = normalizePath(this.noteIdMap?.pathForId(noteId) ?? file.path);
		return next !== normalizePath(file.path) && !!this.app.vault.getFileByPath(next);
	}

	/** THE question about a file that is not at its baseline: does the doc or a
	 *  copy have its text `disk` too? When not, the file is its only place, and
	 *  neither a write, nor an editor that shows the doc's text and saves it, nor
	 *  a delete may take it away. */
	private async isKeptElsewhere(noteId: string, disk: string): Promise<boolean> {
		const copy = this.copiedDisk.get(noteId);
		if (copy?.hash === fnv1a(disk)) return this.copyHolds(copy.path, disk).catch(() => false);
		return this.crdt?.hasTakenIn?.(noteId, disk) !== false;
	}

	/** An editor of this note is about to show the doc's text, which Obsidian then
	 *  saves over the file. Put an edit that is only in the file into the doc
	 *  first, or into a copy. Returns the file's text when there was one, null
	 *  when there was none, false when it could not be kept: do not bind yet. */
	keepFileEdit(noteId: string, viewId: string): Promise<string | null | false> {
		const run = withTimeout(this.keepFileEditNow(noteId), DISK_LIMIT_MS).catch((e) => {
			rlog().warn("crdt", `file edit not kept on open: ${errMsg(e)}`);
			return false as const;
		});
		this.editorWaits(noteId, viewId);
		const asks = this.fileEditAsks.get(noteId) ?? { running: 0, saved: false };
		asks.running++;
		this.fileEditAsks.set(noteId, asks);
		void run.then(() => {
			if (--asks.running > 0 || this.fileEditAsks.get(noteId) !== asks) return;
			this.fileEditAsks.delete(noteId);
			if (asks.saved) this.lookAgain(noteId);
		});
		return run;
	}

	/** Such an editor, or a live one that waits for another pane's copy. */
	editorWaits(noteId: string, viewId: string): void {
		const opening = this.openingEditors.get(noteId) ?? { views: new Set(), saved: false };
		opening.views.add(viewId);
		this.openingEditors.set(noteId, opening);
	}

	/** Notes with editors that have asked `keepFileEdit` and do not send what is
	 *  typed yet: each pane counts, one going live says nothing of the others.
	 *  `saved`: the file was saved meanwhile. That text may not be in the doc, so it
	 *  may not be recorded as synced. */
	private readonly openingEditors = this.track(
		["vault", "destroy"],
		new Map<string, { views: Set<string>; saved: boolean }>(),
	);

	/** Asks of `keepFileEdit` that still run. One goes on when its editor is gone (a
	 *  rename binds a new one): a save recorded then would clear the base it merges
	 *  the file's edit from. `saved`: there was one, to be looked at afterwards. */
	private readonly fileEditAsks = this.track(
		["vault", "destroy"],
		new Map<string, { running: number; saved: boolean }>(),
	);

	/** Such an editor sends its text to the doc now, or is gone (`left`). */
	editorSettled(noteId: string, viewId: string, left = false): void {
		const opening = this.openingEditors.get(noteId);
		if (!opening?.views.delete(viewId)) return;
		const last = opening.views.size === 0;
		if (last) this.openingEditors.delete(noteId);
		if (!opening.saved) return;
		const path = this.noteIdMap?.pathForId(noteId);
		const file = path ? this.app.vault.getFileByPath(normalizePath(path)) : null;
		if (left && file && this.isLiveBound(file.path))
			void this.keepSavedText(file, noteId).then(() => last && this.lookAgain(noteId));
		else if (last) this.lookAgain(noteId);
	}

	/** The file's text, saved by a pane that waited, while another pane of the note
	 *  is open: that one saves the doc's text over it any time. Held here until it
	 *  is in the doc or a copy. */
	private async keepSavedText(file: TFile, noteId: string): Promise<void> {
		const text = await withTimeout(this.app.vault.cachedRead(file), DISK_LIMIT_MS).catch(
			() => null,
		);
		if (text === null) return;
		const kept = await withTimeout(this.keepFileEditNow(noteId), DISK_LIMIT_MS).catch(
			() => false as const,
		);
		// It looked at the file, which may be saved over by now.
		if (kept !== false && (await this.isKeptElsewhere(noteId, text))) return;
		await this.holdText(file.path, text);
	}

	/** `text` is nowhere else: held in memory until it is in a copy beside the note
	 *  at `path`, wherever that goes. */
	async holdText(path: string, text: string): Promise<void> {
		const file = this.app.vault.getFileByPath(normalizePath(path));
		await new Promise<void>((done) => {
			const key = {};
			const stop = retryUntilKept(async () => {
				if (!(await this.keepConflictCopy(file?.path ?? path, text))) return false;
				this.heldTexts.delete(key);
				done();
				return true;
			});
			this.heldTexts.set(key, stop);
		});
	}

	/** Stops of the retries in `holdText`. */
	private readonly heldTexts = this.track(
		["vault", "destroy"],
		new Map<object, () => void>(),
		(stop) => stop(),
	);

	/** A save of this note's file was seen, and left alone. */
	private lookAgain(noteId: string): void {
		const path = this.noteIdMap?.pathForId(noteId);
		const file = path ? this.app.vault.getFileByPath(normalizePath(path)) : null;
		if (file) this.handleModify(file);
	}

	private async keepFileEditNow(noteId: string): Promise<string | null | false> {
		const path = this.noteIdMap?.pathForId(noteId);
		const file = path ? this.app.vault.getFileByPath(normalizePath(path)) : null;
		if (!file || !this.crdt) return null;
		// Asked before a save of the editor can record a text the doc lacks.
		const read = this.app.vault.cachedRead(file);
		let recorded = this.syncState.get(this.rowPathOf(file, noteId))?.hash;
		const disk = await read;
		// Loading a doc whose store lost its last write clears that hash.
		if (this.syncState.get(this.rowPathOf(file, noteId))?.unconfirmed) {
			await this.crdt.hasHistory?.(noteId);
			recorded = this.syncState.get(this.rowPathOf(file, noteId))?.hash;
		}
		const at = this.rowPathOf(file, noteId);
		// A row with hash 0 is not "no row" (`needsColdReconcile`): its file may
		// well hold an edit.
		if (disk.trim() === "" || recorded === fnv1a(disk)) return null;
		if (this.isLoadUndecided(noteId)) return null;
		if (recorded === undefined) return this.keepUnrecorded(at, file, noteId, disk);
		if (await this.isKeptElsewhere(noteId, disk)) return null;
		// The first load merges the file itself (`resolveDriftOnLoad`), but not text
		// the doc once had and lost.
		if (!(await this.crdt.hadHistory(noteId))) {
			if ((this.crdt.lostTextBase?.(noteId) ?? null) === null) return null;
			return (await this.keepConflictCopy(at, disk, "the note's doc lost this text"))
				? disk
				: false;
		}
		// It waits no longer. What the server sends now meets it in the doc, and is
		// checked there (`EarlyEdits`).
		const staged = this.pendingConvergence.get(noteId);
		if (staged) staged.edit = false;
		// A note the server never had holds no other device's text to lose.
		if (this.baselineUnknown(at) && !this.awaitsUpload(at)) {
			if (sameNoteText(await this.crdt.projectedText(noteId), disk)) return null;
			return (await this.keepConflictCopy(at, disk, "no recorded text to merge from"))
				? disk
				: false;
		}
		// It rereads the file: a save of what was typed meanwhile may be in as well.
		let text = disk;
		const kept = await this.captureDiskDriftBeforeRemote(at, noteId, (taken) => {
			text = taken;
		});
		return kept ? text : false;
	}

	/** `keepFileEdit` for a file without a row. Its doc is filled from the saved
	 *  store: the first load, which would ask, does not come any more. */
	private async keepUnrecorded(
		at: string,
		file: TFile,
		noteId: string,
		disk: string,
	): Promise<string | null | false> {
		if (!this.crdt || !(await this.crdt.hadHistory(noteId))) return null;
		const text = await this.crdt.projectedText(noteId);
		if (!this.isUnrecordedText(at, disk, text, false)) return null;
		const kept = (await this.offBase(noteId, disk))
			? await this.takeInLateEdit(at, file, noteId, disk)
			: await this.saveReplaced(at, disk);
		return kept ? disk : false;
	}

	/** Bring such an edit into the doc, or into a copy when it does not merge.
	 *  False when it could not be kept: the file must stay as it is. */
	private async takeInLateEdit(
		normalized: string,
		file: TFile,
		noteId: string | null | undefined,
		disk: string,
	): Promise<boolean> {
		// Never into the doc past the limit: its frames are refused.
		if (!noteId || exceedsCrdtNoteLimit(disk, MAX_CRDT_NOTE_BYTES))
			return this.keepConflictCopy(normalized, disk, "late edit has no doc to merge into");
		try {
			const taken = await this.crdt?.takeInUnderFlush(noteId, disk);
			if (!taken) return false;
			if (taken === "clash") {
				if (!(await this.keepConflictCopy(normalized, disk, "late edit overlaps the doc")))
					return false;
				// What the file gains from here on is merged from this text.
				this.crdt?.setMergeBase?.(noteId, disk);
				return true;
			}
			// As any ingest: or taking the line back out would read as "unchanged
			// since sync", and the doc would put it back. A row waiting to be sent
			// again keeps its mark (`clearPushedBaselineForId`).
			if (!this.syncState.get(normalized)?.unbanked)
				this.recordCrdtBaseline(normalized, disk);
			await this.queueEditIfOffline(file, noteId);
			return true;
		} catch (e) {
			rlog().warn(
				"crdt",
				`late edit not merged for ${noteRef(normalized)}: ${errMsg(e, normalized)}`,
			);
			return false;
		}
	}

	/** An edit just seeded into the doc ships live only while the crdt topic is
	 *  joined; otherwise its send was dropped, so queue it durably. */
	private async queueEditIfOffline(file: TFile, noteId: string): Promise<void> {
		if (this.crdtLive?.() ?? true) return;
		await this.enqueueCrdtEdit(file, noteId);
	}

	/** Why the doc behind `noteId` cannot authorize blanking a non-empty file,
	 *  or null when it can (it converged empty). See flushFromCrdt's guard. */
	private async emptyWriteRefusal(
		noteId: string | null,
	): Promise<{ reason: string; docHasContent: boolean } | null> {
		const refuse = (reason: string) => ({ reason, docHasContent: false });
		if (!noteId || !this.crdt) return refuse("no CRDT doc for the path");
		if (this.isUnackedMint(noteId)) return refuse(`note_id=${noteId} is an unacked local mint`);
		try {
			if ((await this.crdt.projectedText(noteId)).trim() !== "") {
				return {
					reason: "CRDT doc still holds content (stale remote projection)",
					docHasContent: true,
				};
			}
			// Registry doubles without getDoc can't answer; the projection check
			// above is then the whole guard, as before #538.
			if (typeof this.crdt.getDoc === "function") {
				const doc = await this.crdt.getDoc(noteId);
				if (doc.store.clients.size === 0)
					return refuse(`note_id=${noteId} doc is unseeded`);
			}
		} catch {
			// Doc unreadable: it cannot vouch for the empty either.
			return refuse(`note_id=${noteId} doc unreadable`);
		}
		return null;
	}

	// ── syncState mutators (#376 prerequisite) ──────────────────────────────
	// Every `syncState` write routes through one of these, so each site's merge
	// semantics are named and greppable instead of re-derived per callsite.
	// Two policies exist on purpose — replace vs merge — and the choice at each
	// site is deliberate; do not "unify" them without re-auditing the sites.

	/** REPLACE `path`'s row wholesale: this event (re)establishes the path's
	 *  server lineage, and prior bookkeeping (crdtHead, seq, version…) is
	 *  deliberately dropped with the old row. Callers pass the exact key they
	 *  track (already-normalized paths stay untouched here). */
	private stampSyncedRow(path: string, state: FileSyncState): void {
		this.syncState.set(path, this.withUnconfirmed(path, state));
		this.settleIfConfirmed(path);
		this.noteRowWrite(path);
	}

	/** Monotonic count of syncState row writes, and the count at each path's
	 *  last write. The manifest delete pass reads these to tell "synced before
	 *  the manifest was built" from "synced while it was in flight": the second
	 *  is absent from the manifest only because it is newer, not deleted. */
	private rowWriteSeq = 0;
	private rowWrittenAt = this.track(["vault"], new Map<string, number>());

	private noteRowWrite(path: string): void {
		this.rowWrittenAt.set(path, ++this.rowWriteSeq);
		if (this.isTracked(path)) this.folderLanded(parentFolder(path));
	}

	/** Can the server PROVE it still holds the bytes we last uploaded for
	 *  `np`? Only then may a forced attachment push skip the upload.
	 *
	 *  This cannot be decided locally. The server's `content_hash` is an HMAC
	 *  keyed off the user's DEK, which this client never holds — so we can
	 *  never compute the expected hash for a local file (see
	 *  `FileSyncState.serverHash`: "Never computed locally"). What we CAN do is
	 *  remember the hash the server reported when it accepted our upload, and
	 *  check that its current hash for that path is still the same one.
	 *
	 *  Every uncertain case answers false, so force keeps re-uploading:
	 *   - no listing supplied (single-file push)      → unproven
	 *   - we never recorded a serverHash              → unproven
	 *   - the path is absent from the listing         → the repair case force is FOR
	 *   - the server's hash moved since we recorded it → someone else wrote; ours should win
	 */
	private serverStillHasOurBytes(
		np: string,
		row: FileSyncState,
		serverAttachmentHashes?: Map<string, string>,
	): boolean {
		if (!serverAttachmentHashes || row.serverHash === undefined) return false;
		const current = serverAttachmentHashes.get(np);
		return current !== undefined && current === row.serverHash;
	}

	/** MERGE onto `path`'s row as read at stamp time: refresh the named fields,
	 *  preserve everything else already recorded. A missing row starts at
	 *  `hash: 0` (the historical `?? { hash: 0 }` default). */
	private patchSyncedRow(
		path: string,
		patch: Partial<FileSyncState>,
		/** The caller records the matching merge base itself (`recordCrdtBaseline`). */
		withBase = false,
	): void {
		// The server has this file: the storage hold's label is moot.
		if (this.issues.get(path)?.unsent) this.issues.clear(path);
		const before = this.syncState.get(path)?.hash;
		// A recorded hash ends a deliberate clear (`unbanked`).
		const row = this.syncState.get(path);
		const ends =
			patch.hash !== undefined &&
			patch.unbanked === undefined &&
			(patch.hash !== 0 || row?.unbanked !== "undecided");
		this.syncState.set(
			path,
			this.withUnconfirmed(path, {
				hash: 0,
				...row,
				...(ends ? { unbanked: undefined, oldText: undefined } : {}),
				...patch,
			}),
		);
		// Every CRDT-path baseline hash change goes through here. (`stampSyncedRow`
		// also writes hashes, at REST, legacy, load-time import, CAS-seed and
		// no-note_id backfill sites; none reaches a CRDT note with a base.) One
		// that moves WITHOUT a base makes the old base no ancestor of disk, so
		// the registry marks it invalid (Engram#2480: no caller may hand merge3
		// a stale base). Hash 0 means "unknown" (an un-banked push), not a
		// different disk: exempt.
		if (!withBase && patch.hash !== undefined && patch.hash !== 0 && patch.hash !== before) {
			const noteId = this.noteIdMap?.get(path);
			if (noteId) this.crdt?.invalidateMergeBase?.(noteId, patch.hash);
		}
		if (!withBase) this.settleIfConfirmed(path);
		this.noteRowWrite(path);
	}

	/** Drop `path`'s sync bookkeeping — and its CAS merge base unless
	 *  `dropBase: false` (attachments have no base; the rename/echo-skip sites
	 *  manage the base separately, e.g. baseStore.rename). */
	private dropPath(path: string, opts?: { dropBase?: boolean }): void {
		this.syncState.delete(path);
		this.rowWrittenAt.delete(path);
		if (opts?.dropBase !== false) this.baseStore?.delete(path);
	}

	/** Move `path`'s sync bookkeeping to `to`, for a rename. The merge base is
	 *  the caller's job (`baseStore.rename`) — this is the row beside it.
	 *
	 *  A RE-KEY, never a reset (Relay's model: a path change moves the doc's
	 *  metadata to the new key and leaves its sync state alone). A rename moves
	 *  a path and changes no content, so every field on the row is still true of
	 *  the note: its baseline hash, crdtHead, seq, version and serverHash.
	 *
	 *  This used to write a presence-only `{ hash: 0 }`, on both legs. That threw
	 *  the note's baseline away: a cold start then saw "disk drifted" against
	 *  hash 0 and seeded disk into an empty doc as a rival lineage (body doubled
	 *  on the next handshake), and a catch-up saw both sides diverged and wrote a
	 *  conflict copy of an unedited note. Dropping the row outright (older still)
	 *  made a delete inside the window fail the #416 evidence rule (#489).
	 *
	 *  `origin: "local"` is the device that did the rename. The server still
	 *  holds the note at the OLD path, and its new-path push must take the
	 *  `crdt_create` relocation branch (genesis_relocate_live), not the
	 *  `crdt_msg` edit branch, which carries no path (e2e test_93). That is the
	 *  `relocating` flag, read by `hasServerNote` and the push echo filter, and
	 *  cleared by the create-ack. A flag, not a zeroed hash, so nothing that
	 *  reads the baseline is lied to. `"remote"` is a receiver applying a rename
	 *  the server already made: nothing to push, so nothing to flag.
	 *
	 *  The OLD key still goes away: a stale row there echo-suppresses a later
	 *  create whose content happens to hash the same (rename a note away, then
	 *  make a new one at the old path). */
	private renamePath(from: string, to: string, origin: "local" | "remote"): void {
		const file = origin === "remote" ? this.app.vault.getFileByPath(from) : null;
		const noteId = file && this.noteIdMap?.get(to);
		if (file && noteId) this.followingFiles.set(noteId, file);
		const row = this.syncState.get(from);
		this.syncState.delete(from);
		this.rowWrittenAt.delete(from);
		if (!row) return;
		// An attachment's stuck record follows its row (see `noteStuck`).
		for (const rec of this.stuckMoves.values()) if (rec.to === from) rec.to = to;
		// Do not clobber a row already at the destination. A rename-over means
		// SOME note's bookkeeping at `to` is stale, but we cannot tell "the same
		// note materialized twice" from "an unrelated note we are about to
		// displace" — and overwriting the latter hands it a version that belongs
		// to a different note, so its next write CASes against the wrong one.
		const at = this.syncState.get(to);
		if (at) {
			if (row.unconfirmed) at.unconfirmed = true;
			// Except a head-only placeholder (`hash: 0`, what `setCrdtHead` leaves
			// before any content is recorded): it claims no text, so the moved
			// row's hash is still the only record of what this device last wrote
			// there. Dropping it made a just-pulled seed read as an unpushed edit
			// after an identity move, a false keep-both (e2e run 44242969664).
			// Never a deliberate clear (`unbanked`): that row must re-send, and
			// adopting the old hash would echo-skip the re-send.
			if (at.hash === 0 && !at.unbanked && row.hash !== 0) {
				this.syncState.set(to, { ...at, hash: row.hash });
				this.noteRowWrite(to);
			}
			return;
		}
		const { relocating: _, movedFrom, ...kept } = row;
		const id = this.noteIdMap?.get(to);
		const left = new Set(movedFrom?.id === id ? movedFrom?.paths : []).add(from);
		left.delete(to);
		const moved = id ? { movedFrom: { id, paths: [...left] } } : {};
		this.syncState.set(to, origin === "local" ? { ...kept, relocating: true, ...moved } : kept);
		this.noteRowWrite(to);
	}

	/** Seed the last-synced baseline from content that just entered the local
	 *  Y.Doc (a CRDT-driven disk write, or a pushed/transferred seed). Merges
	 *  onto any existing entry so a prior sync's version/serverHash survive;
	 *  only the content hash is refreshed. `markCreated` additionally flips the
	 *  `hasServerNote` oracle via the CRDT_HEAD_CREATED sentinel (genesis /
	 *  create-ack adopt sites); the first convergence overwrites the sentinel
	 *  with the authoritative head.
	 *
	 *  Pulled-from-feed sites do NOT go through `markCreated` — they call
	 *  `markServerKnown` after the flush, which fills a missing head without
	 *  ever overwriting a real one. */
	private recordCrdtBaseline(
		normalized: string,
		content: string,
		opts?: {
			markCreated?: boolean;
			mergeBase?: false | "if-doc-holds";
			/** Both texts are stored: this ends an undecided first load. */
			settles?: true;
		},
	): void {
		// Undecided: the file and the doc hold different texts, so no caller but
		// `settleUndecided` can vouch for either.
		if (this.syncState.get(normalized)?.unbanked === "undecided" && !opts?.settles) return;
		this.heldCopies.delete(normalized);
		if (this.issues.get(normalized)?.category === "copy_failed") this.issues.clear(normalized);
		this.patchSyncedRow(
			normalized,
			{
				hash: fnv1a(content),
				...(opts?.markCreated ? { crdtHead: CRDT_HEAD_CREATED } : {}),
			},
			true,
		);
		// The text beside the hash is the note's merge base (Relay's LCA): what
		// a later disk edit is diffed against, persisted per note by the
		// registry. Without it a disk ingest diffs disk against the DOC, and a
		// remote edit disk never got reads as a local delete (Engram#2480).
		// `mergeBase: false`: a hash-only claim about disk the DOC may not hold
		// (a deferred create). The base must be a text disk and doc agreed on,
		// so the old one is cleared: no base, the two-way path.
		// `"if-doc-holds"` (an open editor's autosave): a base only when the doc
		// holds exactly that text, which the registry checks.
		const noteId = this.noteIdMap?.get(normalized);
		if (!noteId) return;
		this.copiedDisk.delete(noteId);
		if (opts?.mergeBase === "if-doc-holds") this.crdt?.recordEditorSave?.(noteId, content);
		else this.crdt?.setMergeBase?.(noteId, opts?.mergeBase === false ? null : content);
		this.settleIfConfirmed(normalized);
	}

	/** Un-bank the echo baseline for a frame the server DROPPED (note_not_found).
	 *
	 *  `recordCrdtBaseline` stamps the transmitted content the instant
	 *  `routeModify` consumes it into the local Y.Doc — before any server ack,
	 *  because the live channel normally carries it from there. When the backend
	 *  instead drops the frame, nothing walks that stamp back, so the hoisted
	 *  echo gate in `pushFile` hash-matches those exact bytes and skips every
	 *  retry: the content is stranded for the life of the vault, not merely
	 *  delayed. Seen in CI as `Echo skip: <note> | hash=1821472990` repeating
	 *  forever after a `note_not_found` drop (e2e test_27).
	 *
	 *  Resetting to the `hash: 0` no-baseline default is the honest state: we do
	 *  not know the server has this content, so the next push must re-send it.
	 *  Never touches crdtHead/version — only the claim about what was delivered.
	 *
	 *  A note this session minted and never got acked (its create was refused
	 *  at the plan's note cap, say) and that has no row gets a "never_sent" one
	 *  (`awaitsUpload`), not a plain one: a plain row reads as "synced", which
	 *  let the note past the cap hold and hid it from the sweep that uploads it
	 *  once the cap lifts. Not NO row either: the row is what makes another
	 *  device's note landing at the path copy this text before replacing it.
	 *
	 *  An id from an earlier session may be one the server deleted, so its note
	 *  does get a row: the next catch-up (made a full one by `proofChecked`,
	 *  even on an idle vault) gives it a fresh id (`resendUnprovenNotes`). */
	clearPushedBaselineForId(docId: string): void {
		const path = this.noteIdMap?.pathForId(docId);
		if (!path) return;
		const np = normalizePath(path);
		const at = this.syncState.get(np)?.unbanked;
		const neverSent =
			this.awaitsUpload(np) || (!this.syncState.has(np) && this.isUnackedMint(docId));
		const unbanked = at === "undecided" ? at : neverSent ? "never_sent" : true;
		this.patchSyncedRow(np, { hash: 0, unbanked });
		if (unbanked !== "never_sent" && this.isUnprovenNote(np)) this.proofChecked = false;
	}

	/** `ProviderRegistry.awaitsServerState` for a path. */
	private awaitsServer(path: string): boolean {
		const noteId = this.noteIdMap?.get(normalizePath(path)) ?? null;
		return noteId !== null && this.crdt?.awaitsServerState?.(noteId) === true;
	}

	/** Refresh a LIVE-BOUND note's baseline from the autosave that just landed.
	 *  Fire-and-forget from handleModify's editor-owns-the-file gate (which is
	 *  synchronous): the read is the same `cachedRead` the push path would have
	 *  done on the not-bound route, so this adds no disk work the gate saved.
	 *  Best-effort — a read failure only leaves the baseline as stale as it is
	 *  today, so it must never surface as an error to the vault event. */
	private async recordLiveBoundBaseline(file: TFile): Promise<void> {
		try {
			/** An editor is still opening: this save is looked at again after that. */
			const opening = () => {
				const noteId = this.noteIdMap?.get(normalizePath(file.path));
				if (!noteId) return false;
				const asks = this.fileEditAsks.get(noteId);
				const editors = this.openingEditors.get(noteId);
				if (editors) editors.saved = true;
				else if (asks) asks.saved = true;
				else return false;
				return true;
			};
			if (opening()) return;
			const disk = await this.app.vault.cachedRead(file);
			// It may have started during the read. Recorded now, the save clears the
			// merge base that the editor's open is about to merge the file from.
			if (opening()) return;
			const normalized = normalizePath(file.path);
			this.recordCrdtBaseline(normalized, disk, { mergeBase: "if-doc-holds" });
		} catch (e) {
			devLog().log(
				"crdt",
				`live-bound baseline refresh failed for ${file.path}: ${errMsg(e)}`,
			);
		}
	}

	/** Fold a disk edit into the note's doc and record what the doc took as the
	 *  baseline and merge base. Every disk ingest of a server-known note goes
	 *  through here: a fold that records nothing leaves the merge base behind the
	 *  doc, and the next edit then clashes with this one and lands in a
	 *  "(conflict)" copy (#817).
	 *
	 *  The baseline makes the edit's own push skip as an echo, so delivery is
	 *  the doc's: a frame the socket refuses is queued
	 *  (`recordUndeliveredCrdtEdit`), and one it took but the server never acked
	 *  is re-sent on the next join (`resendUnacked`, persisted). A note the
	 *  server does not hold yet records nothing: its create carries the edit,
	 *  and a baseline would skip that push. */
	private async foldDiskEdit(
		file: TFile,
		noteId: string,
		disk: string,
		reread?: () => Promise<string>,
		/** Not a push: a row cleared to be sent again (`clearPushedBaselineForId`)
		 *  stays cleared until a push or a write proves the text synced. */
		keepCleared = false,
	): Promise<string | null> {
		if (!this.crdt) return null;
		const consumed = await this.crdt.applyLocalEdit(noteId, disk, undefined, reread);
		if (consumed === null) return null;
		const path = this.rowPathOf(file, noteId);
		if (keepCleared && this.syncState.get(path)?.unbanked)
			this.crdt.setMergeBase?.(noteId, consumed);
		else if (this.serverHoldsHead(noteId)) this.recordCrdtBaseline(path, consumed);
		return consumed;
	}

	/** `foldDiskEdit` outside a push. While the crdt topic is down the fold's
	 *  live send is dropped, and the edit's push echo-skips, so queue the note:
	 *  the next flush ships the merged doc. */
	private async foldAndQueue(file: TFile, noteId: string, disk: string): Promise<string | null> {
		// Live reread: `disk` is a frozen snapshot and the manager's entry await can
		// span a concurrent remote merge (stale-snapshot revert, e2e test_83).
		const reread = () => this.readWithBaseline(file, noteId);
		const consumed = await this.foldDiskEdit(file, noteId, disk, reread, true);
		if (consumed !== null) await this.queueEditIfOffline(file, noteId);
		return consumed;
	}

	/** An edit made while the app was closed, found at startup. In the note's
	 *  lane, so it never interleaves with a fan-out or a push. */
	foldColdEdit(file: TFile, noteId: string, disk: string): Promise<string | null> {
		return this.serial.run(noteId, () => this.foldAndQueue(file, noteId, disk));
	}

	/** Capture an un-pushed on-disk edit into the Y.Doc BEFORE a fanned-out or
	 *  cold-received remote update flushes to disk, so CRDT MERGES the local
	 *  drift instead of the remote projection overwriting it (BUG 2: a
	 *  NOT-live-bound note's external edit lives only on disk until its debounce
	 *  fires pushFile; a remote apply landing in that window would clobber it).
	 *  Only acts on a note whose disk content diverges from its recorded baseline
	 *  (needsColdReconcile) — an in-sync note, or one with no baseline, has
	 *  nothing local to preserve. Reuses applyLocalEdit (frontmatter split +
	 *  minimal diff), mirroring reconcileColdStart; oversized notes are left to
	 *  the legacy path (never seeded — 8 MB WS frame limit).
	 *
	 *  PRECONDITION (history-FULL docs only): the callers (`captureDiskDrift`,
	 *  `flushStrandedNote`) invoke this ONLY when the note's
	 *  Y.Doc already carries the baseline lineage (`crdt.hadHistory` true). A
	 *  history-LESS doc is routed to `adoptHistoryLessNote` instead — seeding disk
	 *  into an empty doc here would mint a FRESH lineage that unions with the
	 *  server lineage and DOUBLES the baseline (#234). On a history-full doc the
	 *  seed is a clean minimal diff onto the existing baseline, so the subsequent
	 *  `applyRemoteUpdate` CRDT-merges both edits without doubling.
	 *
	 *  A drift the doc cannot take (over the size limit, a failed or declined
	 *  ingest) is kept as a conflict copy, the settle step's own (`keepHeldText`). False when that failed too: disk
	 *  holds text that is kept nowhere else, so the caller must not write over
	 *  it. Never throws. The caller has already established !isLiveBound. */
	private async captureDiskDriftBeforeRemote(
		path: string,
		noteId: string,
		onTaken?: (text: string) => void,
	): Promise<boolean> {
		if (!this.crdt) return true;
		// Two unsettled texts: only `settleUndecided` decides between them, and the
		// write behind this merge goes through it.
		if (this.isLoadUndecided(noteId)) return true;
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!(file instanceof TFile)) return true;
		// The path the baseline is under: a rename during the read moves it.
		const at = () => this.rowPathOf(file, noteId);
		let disk: string;
		let baseline: number | undefined;
		try {
			// Again when a write landed during the read: older text against the
			// newer baseline reads as the user deleting what that write brought.
			do {
				baseline = this.syncState.get(at())?.hash;
				disk = await this.app.vault.cachedRead(file);
			} while (this.syncState.get(at())?.hash !== baseline);
		} catch {
			return true; // unreadable — let the remote apply proceed rather than block sync
		}
		const normalized = at();
		// Loading the doc may find it lost this row's edit (`settleRow`).
		if (this.syncState.get(normalized)?.unconfirmed) await this.crdt.hasHistory?.(noteId);
		if (!this.needsColdReconcile(normalized, disk)) return true; // in-sync / no baseline
		// A conflict copy holds this text, and it is still what disk holds.
		const kept = this.copiedDisk.get(noteId);
		if (
			kept?.hash === fnv1a(disk) &&
			(await this.copyHolds(kept.path, disk).catch(() => false)) &&
			(await this.app.vault.cachedRead(file).catch(() => null)) === disk
		)
			return true;
		if (exceedsCrdtNoteLimit(disk, MAX_CRDT_NOTE_BYTES))
			return this.keepConflictCopy(normalized, disk, "disk edit over the size limit");
		let taken: string | null = null;
		try {
			taken = await this.foldAndQueue(file, noteId, disk);
			if (taken !== null) onTaken?.(taken);
		} catch (e) {
			if (isDestroyedError(e)) return true; // deleted meanwhile: nothing to write over
			rlog().warn(
				"crdt",
				`captureDiskDriftBeforeRemote: seed failed for ${noteRef(path)}: ${errMsg(e, path)}`,
			);
		}
		if (taken !== null) return true;
		// Deleted meanwhile: nothing to write over, and the delete's own path
		// decides whether a copy is kept.
		if (this.crdt.removedIds?.has(noteId) || !this.app.vault.getAbstractFileByPath(file.path))
			return true;
		return this.keepConflictCopy(normalized, disk, "the note's doc could not take a disk edit");
	}

	/** Converge a not-live-bound CRDT note whose local Y.Doc has NO history yet
	 *  (#234). A feed-synced note (content delivered via the op-log rows, its
	 *  IndexedDB store never populated) has an empty Y.Doc. Two coupled failures
	 *  arise if we treat it like a history-full note:
	 *   - DOUBLING: `captureDiskDriftBeforeRemote` → `applyLocalEdit(disk)` seeds
	 *     the whole disk as a FRESH lineage; the subsequent server-lineage merge
	 *     unions two independent insertions of the baseline → baseline doubles.
	 *   - INCOMPLETENESS: an INCREMENTAL delta applied to an empty doc has no
	 *     causal base, so its ops pend and the note never reconstructs.
	 *  Phase E3 (storm-safe rework): NEVER seed, NEVER open a room. Apply the
	 *  fanned-out delta directly to the empty doc:
	 *   - A note created while this device is online arrives as its FIRST
	 *     delta = the entire lineage since genesis — it integrates gap-free
	 *     and the doc is history-full on the server's own lineage, room-free.
	 *   - An incremental delta for a note that predates this device PENDS:
	 *     fire the cooldown-gated socket converge (below).
	 *  Un-pushed disk drift is NOT handled here: the apply is the doc's first
	 *  server state, and its flush (`flushFromCrdt` with `loadedId`) merges the
	 *  drift in or keeps one copy. That one interlock covers every route a
	 *  first state arrives by (fan-out, `crdt_doc_state`, room STEP2).
	 *  Best-effort: isolates its own failure, never throws.
	 *
	 *  `head` is recorded on a gap-free apply, so it must be one `update` proves:
	 *  a full server state's own head (the load gate), else CRDT_HEAD_UNVERIFIED. */
	private async adoptHistoryLessNote(
		path: string,
		noteId: string,
		update: Uint8Array,
		head: string,
		/** Lineage generation of `update`. */
		gen: number,
		reason: "no_history" | "server_state_gap",
	): Promise<"applied" | "deferred"> {
		if (!this.crdt) return "deferred";
		const normalized = normalizePath(path);
		await this.crdt.applyRemoteUpdate(noteId, update, gen);
		const gapped =
			typeof this.crdt.hasPendingGap === "function" &&
			(await this.crdt.hasPendingGap(noteId));
		if (gapped) {
			// The op-log rows do NOT reliably own disk convergence here: the
			// edit's row seq is checkpoint-lagged (a live tail append never bumps
			// notes.seq — the checkpoint owns it), and a resumed device's cursor
			// is already past the note's old row, so the feed never re-serves it
			// (e2e test_82, local repro 2026-07-22). This fan-out was the only
			// in-window delivery and it could not reconstruct the note — fire the
			// cooldown-gated re-handshake so STEP2's full state converges the
			// empty doc. Storm-safe: only actively-edited notes fan out (not
			// catch-up-scale enumerations) and the 15s per-note cooldown coalesces
			// bursts (the CI 29942250643 class this branch once guarded against).
			rlog().info(
				"crdt",
				`history-less delta pends for ${noteRef(normalized)} — socket converge`,
			);
			this.socketConverge(normalized, noteId, reason);
			return "deferred";
		}
		this.forgetDiscoveryBase(normalized); // doc has history now
		this.setCrdtHead(normalized, head);
		return "applied";
	}

	/** The disk-drift interlock (Relay's `acceptsRemoteEnrollment`): the doc's
	 *  FIRST server state is about to be written over a file that may hold input
	 *  the load gate held (an edit made before the state loaded, an offline
	 *  autosave). Returns what to write: `server` when disk holds nothing local;
	 *  the 3-way merge from `provableBase` (also seeded into the doc, so it
	 *  syncs) when that is clean; else `server` after ONE conflict copy of disk.
	 *  A new file no sync has recorded counts as local input too.
	 *  Null when the copy could not be written: the caller must not overwrite.
	 *  `typing`: the file changed after a merge (`leaveToTyping`), do not write either.
	 *  `from` carries a round's outcome on when the write finds newer text. */
	private async resolveDriftOnLoad(
		normalized: string,
		file: TFile,
		noteId: string,
		from: LoadResolution,
	): Promise<LoadResolution | null> {
		let { text: server, base, handled } = from;
		// Under the id this device's own open create asked for, the server's text
		// descends from that create: what we sent is the base, and disk's later
		// text an ordinary edit. A race is answered under another id.
		const own = this.ownGenesis.get(noteId);
		// Canonical, as the doc projects it: a raw base would read the codec's
		// own rewrite of the properties as an edit.
		if (handled === null && own !== undefined) base = this.crdt?.canonicalText?.(own) ?? own;
		for (let round = 0; round < HELD_TEXT_ROUNDS; round++) {
			let disk: string;
			try {
				disk = await this.app.vault.cachedRead(file);
			} catch {
				return { text: server, base, handled }; // unreadable: nothing we can see
			}
			// Another device's rename may have landed during the read, with the row:
			// under the old path this text would look like nobody's edit (#877).
			const at = this.rowPathOf(file, noteId);
			const held = this.heldCopies.get(normalized);
			if (at !== normalized && held && !this.heldCopies.has(at)) {
				// The copy an earlier round made is this note's, or it gets another.
				this.heldCopies.delete(normalized);
				this.heldCopies.set(at, held);
			}
			normalized = at;
			// Text that landed while the last round was merging or copying gets
			// its own round, or the write below would go over it.
			const done = { text: server, base, handled, disk };
			if (disk === server) return done;
			if (disk === handled) {
				const kept = base !== null || holdsAllOf(toLf(server), toLf(disk));
				if (kept || (await this.keptCopyStands(normalized, disk))) return done;
				handled = null; // gone, or changed: this text needs a new one
			}
			if (handled !== null && base !== null) return { ...done, typing: true };
			if (handled === null) {
				if (!this.holdsLocalText(normalized, server, disk, own)) return done;
				// The editor may have saved the doc's text since `server` was read.
				const now = await this.currentDocText(normalized);
				if (now?.trim() && sameNoteText(now, disk)) return { ...done, text: now };
				// Too big for a note, so it cannot be merged: it gets a copy.
				const tooBig = exceedsCrdtNoteLimit(disk, MAX_CRDT_NOTE_BYTES);
				// A doc that lost its last writes is what disk was made from. Not for
				// text a copy already has: merged as well, it would be there twice.
				const copied = this.copiedDisk.get(noteId)?.hash === fnv1a(disk);
				const lost = copied ? null : (this.crdt?.lostTextBase?.(noteId) ?? null);
				base = tooBig ? null : (base ?? this.provableBase(normalized, server) ?? lost);
				this.forgetDiscoveryBase(normalized); // read once: the doc has history now
			}
			const merged = await this.mergeHeldText(normalized, file, noteId, base, server, disk);
			if (merged !== null) {
				this.mergedOnLoad.set(noteId, disk);
				// The doc holds this disk text now, so it is the next round's base.
				[server, base, handled] = [merged, disk, disk];
				continue;
			}
			try {
				const copy = await this.keepHeldText(normalized, disk);
				rlog().info(
					"conflict",
					`load interlock: held disk edit diverged → keep-both | original=${noteRef(normalized)} copy=${noteRef(copy)}`,
				);
				this.mergedOnLoad.set(noteId, disk);
				[base, handled] = [null, disk];
				continue;
			} catch (e) {
				rlog().error(
					"conflict",
					`load interlock: copy failed for ${noteRef(normalized)}: ${errMsg(e, normalized)}`,
				);
				this.reportCopyFailed(normalized, e);
			}
			// No copy: force the edit into the note (possibly dirty, never lost), or
			// with no base, leave disk as it is.
			if (base !== null && this.crdt) {
				try {
					const text = await this.crdt.mergeLocalEditFromBase(
						noteId,
						base,
						server,
						disk,
						true,
					);
					return text === null ? null : { text, base: disk, handled: disk, disk };
				} catch {
					// fall through: keep disk
				}
			}
			return null;
		}
		return null; // the file keeps changing: leave it, the next flush resolves it
	}

	/** The file changed after the doc took its text in (`merged`): leave it. What
	 *  came after is an ordinary edit from there, which its own modify event
	 *  pushes, and that push writes the doc's text back. */
	private leaveToTyping(normalized: string, noteId: string, merged: string): string {
		this.recordCrdtBaseline(normalized, merged, { settles: true });
		this.mergedOnLoad.set(noteId, merged);
		return merged;
	}

	/** Notes whose first load already took disk's text in (merged or copied), for
	 *  `seedBodyAfterCreate`: a second merge of the same edit makes a copy. The
	 *  value is the text that load accounts for, which is the baseline. */
	private readonly mergedOnLoad = this.track(["vault", "destroy"], new Map<string, string>());

	/** Does disk hold text no sync has seen? Never the engine's own write that
	 *  is not recorded yet (#578), and for a new file not formatting alone. */
	private holdsLocalText(
		normalized: string,
		server: string,
		disk: string,
		/** What this device's own create sent, when the server's text is that. */
		own?: string,
	): boolean {
		// The codec re-formats a canvas: the same one is not a conflict.
		if (this.isCanvasPath(normalized) && sameCanvas(disk, server)) return false;
		if (this.syncState.get(normalized)?.oldText) return false; // the write saves it
		if (!this.isCanvasPath(normalized)) {
			const id = this.noteIdMap?.get(normalized);
			const raws = id ? this.crdt?.rawProperties?.(id) : undefined;
			if (holdsRefusedProperties(server, disk, raws)) return true;
		}
		const unsent = own !== undefined ? disk !== own : this.isUnsyncedNewFile(normalized);
		if (!unsent) return this.needsColdReconcile(normalized, disk);
		return this.reallyDiffers(normalized, disk, server);
	}

	/** Not our own write that is not recorded yet, and not formatting alone. */
	private reallyDiffers(normalized: string, disk: string, server: string): boolean {
		return (
			!this.flushingHash.get(normalized)?.has(fnv1a(disk)) &&
			disk.trim() !== "" &&
			!sameNoteText(server, disk) &&
			!(this.isCanvasPath(normalized) && sameCanvas(disk, server))
		);
	}

	private readonly replaced: ReplacedNotes;

	/** Is `disk` an older text no sync has recorded, that `server` would replace?
	 *  One made here lately has its own rule (`holdsLocalText`). */
	private isUnrecordedText(
		normalized: string,
		disk: string,
		server: string,
		/** The server's text is only coming in: `resolveDriftOnLoad` keeps the text of
		 *  a file made this session. Later nobody else asks, and a file the first
		 *  sync wrote counts as made this session too. */
		firstLoad = true,
	): boolean {
		const row = this.syncState.get(normalized);
		const keptElsewhere = () =>
			firstLoad ? this.isUnsyncedNewFile(normalized) : this.creatingPaths.has(normalized);
		if (!row?.oldText && (row?.hash || row?.unbanked || keptElsewhere())) return false;
		return this.reallyDiffers(normalized, disk, server);
	}

	/** Would the doc's text replace an editor's that no sync has recorded? Asked
	 *  last before an editor binds: the server's text may have come in after
	 *  `keepFileEdit` found an empty doc. */
	holdsUnrecorded(noteId: string, shown: string): boolean {
		const path = this.noteIdMap?.pathForId(noteId);
		const text = this.crdt?.residentProjection(noteId);
		if (!path || text === undefined) return false;
		const at = normalizePath(path);
		return !this.holdsNoText(at, text) && this.isUnrecordedText(at, shown, text, false);
	}

	/** The older text could not be saved: until it is, the file is no edit to send,
	 *  no baseline to record, and no text an editor may drop (`settleUndecided`). */
	private waitForSave(file: TFile, noteId: string | null | undefined): void {
		// Where the note is now: it may have been renamed during the save.
		this.patchSyncedRow(this.rowPathOf(file, noteId), {
			hash: 0,
			unbanked: "undecided",
			oldText: true,
		});
	}

	/** The doc's saved store can outlive the rows (a vault switched away and back),
	 *  so the server's state brings nothing new and nothing was written. A file
	 *  with other text then has an edit, or an older text: take it into the note
	 *  or save it. False when neither could be done. */
	private async takeInUnrecorded(path: string, noteId: string, file: TFile): Promise<boolean> {
		if (!this.crdt || this.isLiveBound(path)) return true;
		const disk = await this.app.vault.cachedRead(file);
		const text = await this.crdt.projectedText(noteId);
		if (this.holdsNoText(path, text) || !this.isUnrecordedText(path, disk, text, false))
			return true;
		return this.flushFromCrdt(path, text, undefined, noteId);
	}

	/** Save an older text in the folder for replaced notes. False: it could not
	 *  be written, so the file must stay (`waitForSave`). */
	private async saveReplaced(normalized: string, disk: string): Promise<boolean> {
		try {
			// A conflict copy beside the note holds it already.
			if (await this.keptCopyStands(normalized, disk)) return true;
			if ((await this.savedCopy(normalized, disk)) !== null) return true;
			await this.replaced.save(normalized, disk);
		} catch (e) {
			rlog().error(
				"conflict",
				`older text of ${noteRef(normalized)} could not be saved, file left alone: ${errMsg(e, normalized)}`,
			);
			return false;
		}
		if (this.replacedNoticeTimer !== null) this.time.clearTimeout(this.replacedNoticeTimer);
		this.replacedNoticeTimer = this.time.setTimeout(
			() => this.flushReplacedNotice(),
			REPLACED_NOTICE_DEBOUNCE_MS,
		);
		return true;
	}

	private replacedNoticeTimer: number | null = null;

	/** One notice and one log line per sync run, once it is quiet. */
	private flushReplacedNotice(): void {
		this.replacedNoticeTimer = null;
		if (this.pulling) {
			this.replacedNoticeTimer = this.time.setTimeout(
				() => this.flushReplacedNotice(),
				REPLACED_NOTICE_DEBOUNCE_MS,
			);
			return;
		}
		const { count, folder } = this.replaced.take();
		if (count === 0) return;
		rlog().info("conflict", `Older texts replaced by the server's and saved: ${count}`);
		new Notice(
			t(
				'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".',
				{ count, folder },
			),
			REPLACED_NOTICE_DURATION_MS,
		);
	}

	/** Merge held disk text into the loaded doc from `base`. Returns the merged
	 *  text, or null when there is no base or the merge is not clean. */
	private async mergeHeldText(
		normalized: string,
		file: TFile,
		noteId: string,
		base: string | null,
		server: string,
		disk: string,
	): Promise<string | null> {
		if (base === null || !this.crdt) return null;
		let merged: string | null = null;
		try {
			merged = await this.crdt.mergeLocalEditFromBase(noteId, base, server, disk);
		} catch (e) {
			rlog().warn(
				"crdt",
				`load interlock: merge failed for ${noteRef(normalized)}: ${errMsg(e, normalized)}`,
			);
		}
		if (merged === null) return null;
		rlog().info("crdt", `load interlock: held disk edit merged | ${noteRef(normalized)}`);
		await this.queueEditIfOffline(file, noteId);
		return merged;
	}

	/** The copy of each path's held text, until the write replacing that text is
	 *  recorded: the server's note can arrive twice at once (the feed and the
	 *  fan-out), and both writers must wait for one copy, not make two. */
	private readonly heldCopies = this.track(
		["vault", "destroy"],
		new Map<string, { text: string; copy: Promise<string>; made: number }>(),
	);

	/** Tests shorten it. */
	private copyLimitMs = DISK_LIMIT_MS;

	/** One copy per text: the earlier one while it holds all of `disk`, also with
	 *  something added around it. The same text with more typed into it goes into
	 *  that copy when nobody touched it. A copy that was renamed or deleted, or
	 *  lacks the text, is not ours any more: a new one is made, at most
	 *  `MAX_COPIES_PER_TEXT` for one text. After that this throws and the note
	 *  waits, unwritten, until its text changes or the app restarts.
	 *  `own`: the copy an open editor has already, which takes its newer text also
	 *  when that has less in it. A write that never ends counts as failed. */
	private keepHeldText(normalized: string, disk: string, own?: OwnCopy): Promise<string> {
		const before = this.heldCopies.get(normalized);
		const held = { text: disk, copy: Promise.resolve(""), made: 0 };
		const keep = async (prior: { path: string; text: string } | null): Promise<string> => {
			if (before?.text === disk) held.made = before.made;
			if (prior?.text === disk && (await this.copyHolds(prior.path, disk))) return prior.path;
			const grown = prior && prior.text !== disk && holdsAllOf(toLf(disk), toLf(prior.text));
			// Also when it has grown: another copy may hold that text already.
			const saved = await this.savedCopy(normalized, disk);
			if (saved !== null) return saved;
			if (held.made >= MAX_COPIES_PER_TEXT)
				throw new Error("another app keeps changing the copies of this note");
			const mine = own?.path ? { path: own.path, text: own.text } : null;
			const into = mine ?? (grown ? prior : undefined);
			const path = await this.writeDriftConflictCopy(normalized, disk, into);
			held.made++;
			// One it only added to may be older than this editor.
			if (own && (mine || path !== into?.path)) Object.assign(own, { path, text: disk });
			return path;
		};
		held.copy = (async () => {
			const prior = await before?.copy.then(
				(path) => ({ path, text: before.text }),
				() => null,
			);
			return withTimeout(keep(prior ?? null), this.copyLimitMs);
		})();
		this.heldCopies.set(normalized, held);
		// The next write retries, from the copy there was: forgotten, a copy that
		// cannot be read for now would get another one beside it each time.
		void held.copy.catch(() => {
			if (this.heldCopies.get(normalized) !== held) return;
			if (before) this.heldCopies.set(normalized, before);
			else this.heldCopies.delete(normalized);
		});
		return held.copy;
	}

	/** Is all of `text` in the file at `path` now (`holdsInOnePiece`)? A copy is an
	 *  ordinary file the user and other plugins can edit, rename or delete, so
	 *  what we once wrote there proves nothing.
	 *  Throws when the file is there and cannot be read: that is no answer. */
	private async copyHolds(path: string, text: string, wholeLines = false): Promise<boolean> {
		const file = this.app.vault.getFileByPath(path);
		if (!file) return false;
		try {
			return holdsInOnePiece(await this.app.vault.read(file), text, wholeLines);
		} catch (e) {
			if (this.app.vault.getFileByPath(path)) throw e;
			return false; // deleted meanwhile
		}
	}

	/** Does the copy made for `disk` (of the same text or more, an editor's) still
	 *  hold what we wrote? Asked last before the write that replaces `disk`. */
	private async keptCopyStands(normalized: string, disk: string): Promise<boolean> {
		const held = this.heldCopies.get(normalized);
		if (!held || (held.text !== disk && !holdsAllOf(toLf(held.text), toLf(disk)))) return false;
		const path = await held.copy.catch(() => null);
		return path !== null && this.copyHolds(path, held.text).catch(() => false);
	}

	/** A copy holding this text, as whole lines, that lies beside the file: made in an earlier
	 *  session (killed before the file itself was written) or for an earlier text.
	 *  Looked for, not remembered: a row is saved later than the copy. */
	private async savedCopy(normalized: string, text: string): Promise<string | null> {
		const folder = this.app.vault.getFileByPath(normalized)?.parent;
		if (!folder) return null;
		const { prefix } = stampedCopyName(normalized, "conflict", "");
		const copies = this.conflictCopiesIn(folder, parentOf(normalized));
		for (const path of copies.get(prefix) ?? [])
			if (await this.copyHolds(path, text, true).catch(() => false)) return path;
		return null;
	}

	/** The conflict copies in `folder`, by the start of their name. Listed once per
	 *  burst: a first sync asks for every note, and the folder can hold thousands.
	 *  A copy missing here only costs a second one. */
	private conflictCopiesIn(folder: TFolder, at: string): Map<string, string[]> {
		const known = this.copyLists.get(at);
		if (known && this.time.now() - known.at < COPY_LIST_MS) return known.copies;
		const copies = new Map<string, string[]>();
		for (const f of folder.children) if (f instanceof TFile) listCopy(copies, f.path);
		this.copyLists.set(at, { at: this.time.now(), copies });
		return copies;
	}

	private readonly copyLists = this.track(
		["vault", "destroy"],
		new Map<string, { at: number; copies: Map<string, string[]> }>(),
	);

	/** The text a local edit on a history-less note was made FROM, given the
	 *  server's projection `server`: the server text itself when it still
	 *  hashes to the recorded baseline (nothing moved), else the body discovery
	 *  wrote when THAT hashes to the baseline (both sides moved off it). Null
	 *  when neither is provable: the caller keeps both. Shared by the idle
	 *  adopt (`adoptHistoryLessNote`) and the open editor's load (the live
	 *  binding, via `loadMergeBase`), so both resolve a held edit from the
	 *  same base. */
	private provableBase(normalized: string, server: string): string | null {
		const baseline = this.syncState.get(normalized)?.hash;
		if (fnv1a(server) === baseline) return server;
		const discovered = this.peekDiscoveryBase(normalized);
		return discovered !== null && fnv1a(discovered) === baseline ? discovered : null;
	}

	/** `provableBase` for the open editor's load. Also accepts disk when it is
	 *  unchanged since sync: the editor loaded it, so whatever the buffer adds
	 *  on top is the only local input. */
	async loadMergeBase(path: string, server: string): Promise<string | null> {
		const normalized = normalizePath(path);
		const base = this.provableBase(normalized, server);
		if (base !== null) return base;
		const file = this.app.vault.getFileByPath(normalized);
		if (!file) return null;
		try {
			const noteId = this.noteIdMap?.get(normalized);
			const disk = await this.app.vault.cachedRead(file);
			if (this.needsColdReconcile(normalized, disk)) return null;
			// The editor is about to show the server's text instead.
			if (this.isUnrecordedText(normalized, disk, server, false)) {
				if (await this.saveReplaced(normalized, disk)) return disk;
				this.waitForSave(file, noteId);
				return null;
			}
			return disk;
		} catch {
			return null;
		}
	}

	/** Load the server's state for a note the load gate is holding an edit for
	 *  (`ProviderRegistry.awaitsServerState`), room-free over `crdt_doc_state`.
	 *
	 *  Relay's model: no local input until the server state is in. The held
	 *  edit waits where it is, so a load that fails or never arrives loses
	 *  nothing; it is retried on the next edit, on rejoin
	 *  (`retryHeldLocalEdits`) and by cold-start reconcile.
	 *
	 *  One decision point for who resolves the held edit, taken when the state
	 *  lands: an open editor's binding (its buffer is the held input, see
	 *  `decideLoadedReconcile`), else `adoptHistoryLessNote` from disk. Both
	 *  merge from `loadMergeBase` and keep both copies when that fails.
	 *
	 *  Ignores the `crdt_doc_state` capability latch: it guards bulk reads, and
	 *  honouring it here stranded a held edit for the rest of the session. */
	loadServerState(noteId: string): Promise<void> {
		this.heldForServer.add(noteId);
		const inflight = this.serverLoads.get(noteId);
		if (inflight) return inflight;
		const run = this.runServerLoad(noteId).finally(() => {
			if (this.serverLoads.get(noteId) === run) this.serverLoads.delete(noteId);
		});
		this.serverLoads.set(noteId, run);
		return run;
	}

	private async runServerLoad(noteId: string): Promise<void> {
		const crdt = this.crdt;
		const path = this.noteIdMap?.pathForId(noteId);
		if (!crdt || !path) {
			this.heldForServer.delete(noteId);
			return;
		}
		const normalized = normalizePath(path);
		try {
			// Already loaded by another route (fan-out, room): nothing is held.
			if ((await crdt.hasAnyHistory(noteId)) && !crdt.awaitsLostText?.(noteId)) {
				this.heldForServer.delete(noteId);
				return;
			}
			const state = await this.readServerDocState(noteId, path, { honorLatch: false });
			// Note ids are unique per vault: never apply across a vault switch.
			if (this.crdt !== crdt) return;
			if (state === null) {
				rlog().warn(
					"crdt",
					`load gate: server state unavailable for ${noteRef(normalized)}; the edit stays on disk until the next attempt`,
				);
				return;
			}
			// In the note's lane, like a fan-out and a push: a push that read disk
			// before this load's flush otherwise diffed that disk onto the loaded
			// doc and deleted the other device's edit.
			await this.serial.run(noteId, () => this.applyServerLoad(crdt, noteId, path, state));
		} catch (e) {
			rlog().warn(
				"crdt",
				`load gate: load failed for ${noteRef(normalized)}: ${errMsg(e, path)}`,
			);
		}
	}

	/** `runServerLoad`'s apply half: the fetched state into the doc and disk. */
	private async applyServerLoad(
		crdt: NonNullable<SyncEngine["crdt"]>,
		noteId: string,
		path: string,
		state: { b64: string; head: string; gen: number },
	): Promise<void> {
		// Queued behind another writer: the vault or the doc may have moved on.
		if (this.crdt !== crdt) return;
		if ((await crdt.hasAnyHistory(noteId)) && !crdt.awaitsLostText?.(noteId)) {
			this.heldForServer.delete(noteId);
			return;
		}
		const normalized = normalizePath(path);
		const update = fromB64(state.b64);
		if (await crdt.openLoadGate(noteId, update)) {
			// The row predates CRDT state: no server lineage to rival, so the
			// held edit seeds as before. An open editor seeds from its buffer
			// (the gate's waiters); a closed note re-routes from disk.
			this.heldForServer.delete(noteId);
			const file = this.app.vault.getFileByPath(normalized);
			if (file && !this.isLiveBound(normalized)) this.handleModify(file);
			return;
		}
		if (this.isLiveBound(normalized)) {
			// The binding holds the keystrokes and resolves them on this apply.
			if (await crdt.applyRemoteUpdate(noteId, update, state.gen)) {
				this.setCrdtHead(normalized, state.head);
				this.heldForServer.delete(noteId);
			}
			return;
		}
		if (
			(await this.adoptHistoryLessNote(
				path,
				noteId,
				update,
				state.head,
				state.gen,
				"server_state_gap",
			)) === "applied"
		) {
			this.heldForServer.delete(noteId);
		}
	}

	/** Re-run every held load (see `loadServerState`). Called on crdt rejoin. */
	retryHeldLocalEdits(): void {
		for (const noteId of [...this.heldForServer]) void this.loadServerState(noteId);
	}

	/** A remote delete could not copy this file's text first. When the server
	 *  never had that text, the file must stay. */
	private keepsOnlyText(normalized: string, err: unknown): boolean {
		if (!this.isUnsyncedNewFile(normalized)) return false;
		this.reportCopyFailed(normalized, err);
		return true;
	}

	/** The note stays as it is and unsynced until its copy can be written: show
	 *  it in the Sync Center. Cleared by the next recorded baseline. */
	private reportCopyFailed(path: string, err: unknown): void {
		const now = Date.now();
		this.issues.record({
			path,
			kind: "note",
			category: "copy_failed",
			message: errMsg(err, path),
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		this.emitStatus();
	}

	/** Keep `text` beside `path` as a conflict copy (the keep-both of the
	 *  load gate's open editor, or of a disk edit no merge can take), once: typing
	 *  on in it goes into the same copy. False when it is kept nowhere.
	 *  `heldAt`: the file that holds the text, when that is not `path`.
	 *  `own`: the copy an open editor has already (`keepHeldText`). */
	async keepConflictCopy(
		path: string,
		text: string,
		why = "open editor diverged from the loaded doc",
		heldAt = path,
		own?: OwnCopy,
	): Promise<boolean> {
		const normalized = normalizePath(path);
		return this.keepBoth(
			normalized,
			why,
			() => this.keepHeldText(normalized, text, own),
			normalizePath(heldAt),
		);
	}

	private async keepBoth(
		normalized: string,
		why: string,
		keep: () => Promise<string>,
		heldAt = normalized,
	): Promise<boolean> {
		try {
			const copy = await keep();
			rlog().info(
				"conflict",
				`${why} → keep-both | original=${noteRef(normalized)} copy=${noteRef(copy)}`,
			);
			return true;
		} catch (e) {
			rlog().error(
				"conflict",
				`${why}: keep-both copy failed for ${noteRef(normalized)}: ${errMsg(e, normalized)}`,
			);
			this.reportCopyFailed(heldAt, e);
			return false;
		}
	}

	/** Record the body discovery wrote (see `discoveryBases`). Sweeps expired
	 *  entries (oldest first: re-records go to the end), skips bodies over the
	 *  CRDT note limit (they never take the adopt path), and evicts oldest past
	 *  the char cap. */
	private rememberDiscoveryBase(path: string, text: string): void {
		this.forgetDiscoveryBase(path);
		const now = Date.now();
		for (const [p, entry] of this.discoveryBases) {
			if (now - entry.at <= DISCOVERY_BASE_TTL_MS) break;
			this.forgetDiscoveryBase(p);
		}
		if (exceedsCrdtNoteLimit(text, MAX_CRDT_NOTE_BYTES)) return;
		this.discoveryBases.set(path, { text, at: now });
		this.discoveryBaseChars += text.length;
		for (const p of this.discoveryBases.keys()) {
			if (this.discoveryBaseChars <= DISCOVERY_BASE_MAX_CHARS || p === path) break;
			this.forgetDiscoveryBase(p);
		}
	}

	/** The remembered body for `path`, or null when absent or past the TTL. */
	private peekDiscoveryBase(path: string): string | null {
		const entry = this.discoveryBases.get(path);
		if (!entry) return null;
		if (Date.now() - entry.at <= DISCOVERY_BASE_TTL_MS) return entry.text;
		this.forgetDiscoveryBase(path);
		return null;
	}

	private forgetDiscoveryBase(path: string): void {
		const entry = this.discoveryBases.get(path);
		if (!entry) return;
		this.discoveryBases.delete(path);
		this.discoveryBaseChars -= entry.text.length;
	}

	/** A revived doc is EMPTY (the delete cleared its IndexedDB store) while disk
	 *  now holds the restored row. Load the server's lineage into it, never a
	 *  seed from disk (that mints a rival lineage, crdt-lineage-doubling). An
	 *  open note takes the room; an IDLE one reads room-free and, if that read
	 *  fails, stays empty for the first open or edit to load. A folder restore
	 *  of thousands of idle notes must open zero rooms (#1409). */
	private loadRevivedDoc(noteId: string, normalized: string): void {
		if (this.isLiveBound(normalized)) {
			this.socketConverge(normalized, noteId, "revived");
			return;
		}
		// Pooled, and a failure does NOT strike the frame: a timed-out burst
		// would otherwise latch room-free reads off for the session, and
		// convergeColdNoteRoomFree would then open a room per cold note.
		void this.revivedDocReads
			.run(() => this.applyServerDocState(noteId, normalized, { strike: false }))
			.catch(() => false);
	}

	/** Read the server's full Yjs state room-free and merge it into the doc.
	 *  False when the frame is unavailable or the registry refused the update. */
	private async applyServerDocState(
		noteId: string,
		path: string,
		opts: { strike?: boolean } = {},
	): Promise<boolean> {
		const state = await this.readServerDocState(noteId, path, opts);
		if (state === null || !this.crdt) return false;
		return this.crdt.applyRemoteUpdate(noteId, fromB64(state.b64), state.gen);
	}

	/** Write `localDisk` to a dated `<name> (conflict <date>).md` copy beside
	 *  `normalized`. The copy gets NO synced row: it is a new local file the
	 *  server has never seen, so the vault create event pushes it like any
	 *  other. Stamping it synced made pushFile echo-skip it and the manifest
	 *  reconcile trash it as server-deleted (#1931).
	 *  Throws on a GENUINE write failure — `createFileWithFolders` degrades a
	 *  benign "already exists" race to a modify with the same content, so only
	 *  real errors (disk full, permission, illegal path) propagate. Returns the
	 *  conflict path written.
	 *  `into`: an earlier copy and the text it was written with. It takes
	 *  `localDisk` when it still holds exactly that; else a new copy is made. */
	private async writeDriftConflictCopy(
		normalized: string,
		localDisk: string,
		into?: { path: string; text: string },
	): Promise<string> {
		// Asked first: a rename meanwhile takes the id off this path.
		const noteId = this.noteIdMap?.get(normalized);
		const path =
			into && (await this.growCopy(into, localDisk))
				? into.path
				: await this.writeNewCopyBeside(normalized, localDisk, noteId);
		if (noteId) this.copiedDisk.set(noteId, { hash: fnv1a(localDisk), path });
		return path;
	}

	/** Put `text` into an earlier copy that nobody touched. False when the user
	 *  did, or has it open: an editor may hold typing the file does not. */
	private async growCopy(copy: { path: string; text: string }, text: string): Promise<boolean> {
		const file = this.app.vault.getFileByPath(copy.path);
		if (!file || this.isLiveBound(copy.path)) return false;
		assertVaultPath(file.path, "write");
		try {
			return await this.replaceIfStill(file, copy.text, text);
		} catch (e) {
			if (this.app.vault.getFileByPath(copy.path)) throw e;
			return false; // deleted under us
		}
	}

	/** A folder that is renamed or removed meanwhile fails the write. The copy then
	 *  goes beside the note where it is now. Failed, the text went into the note
	 *  itself, and into a copy as well at the next try (#865). */
	private async writeNewCopyBeside(
		normalized: string,
		localDisk: string,
		noteId: string | null | undefined,
	): Promise<string> {
		const switched = this.vaultFence();
		let at = normalized;
		for (let round = 0; ; round++) {
			try {
				return await this.writeNewCopy(at, localDisk);
			} catch (e) {
				const folder = parentFolder(at);
				const gone = !!folder && !this.app.vault.getAbstractFileByPath(folder);
				const now = normalizePath((noteId && this.noteIdMap?.pathForId(noteId)) || at);
				if (switched() || round >= HELD_TEXT_ROUNDS || (!gone && now === at)) throw e;
				at = now;
			}
		}
	}

	private async writeNewCopy(normalized: string, localDisk: string): Promise<string> {
		// Millisecond-precision stamp (not date-only): two double-divergence
		// resolutions on the SAME note within one day would otherwise produce an
		// identical path, and createFileWithFolders degrades that collision to an
		// in-place modify — silently clobbering the first preserved copy.
		const conflictPath = freeCopyPath(
			normalized,
			"conflict",
			(p) => this.app.vault.getAbstractFileByPath(p) !== null,
		);
		if ((await this.createFileWithFolders(conflictPath, localDisk)) === null)
			throw new Error("the conflict copy could not be written");
		const listed = this.copyLists.get(parentOf(conflictPath));
		if (listed) listCopy(listed.copies, conflictPath);
		return conflictPath;
	}

	/** Materialize an EMPTY note whose emptiness the server has just confirmed.
	 *
	 *  A non-empty note materializes through the normal update→`flushFromCrdt`
	 *  path: our discovery STEP1 elicits a STEP2 carrying the body, applying it
	 *  fires a doc-update event, and that writes the file. An EMPTY note has no
	 *  body — its STEP2 integrates zero ops, so no doc-update event fires and no
	 *  flush creates the file.
	 *
	 *  This is called from `CrdtChannel.onEmptyStep2`, i.e. only after an inbound
	 *  STEP2 has left the doc empty — the authoritative "genuinely empty" signal.
	 *  So there is no timer and no guessing: create the file from the doc's
	 *  current text (empty) if it is still absent. Keying off the STEP2 (not a
	 *  wall-clock window) is what closes the #547 race where a slow content STEP2
	 *  let a premature empty file land on disk under load. Gated to `.md`
	 *  (mirrors the CRDT-markdown-only rule).
	 *
	 *  `noteId` reads the CRDT doc (id-keyed); `path` is used only for disk
	 *  I/O and log messages — passing `path` to `crdt.projectedText` would open
	 *  a stray path-keyed doc/IndexedDB store instead of the real note. */
	async materializeEmptyDiscovered(path: string, noteId: string): Promise<void> {
		if (this.syncBlocked) {
			devLog().log(
				"sync-blocked",
				`materializeEmptyDiscovered short-circuited — gate closed: ${path}`,
			);
			return;
		}
		if (!this.isCrdtEligiblePath(path)) return;
		const normalized = normalizePath(path);
		// Already on disk — a content STEP2 created it, or the user already has it.
		if (this.app.vault.getAbstractFileByPath(normalized)) return;
		// A note THIS device is deleting must NOT be materialized: "not on disk"
		// is the expected state mid-delete, and an empty STEP2 racing the
		// tombstone would otherwise CREATE an empty file at the deleted path that
		// nothing ever removes (observed 2026-07-28). Same pair, keyed the same
		// way, as discoverAnnouncedNote: recentlyDeleted (by note_id, ~60s TTL)
		// covers a delete already sent; hasPendingDelete (by path) covers one
		// still sitting unsent in the offline queue.
		if (this.isLocallyDeleted(noteId)) {
			rlog().info(
				"crdt",
				`empty-materialize skip (recent local delete): ${noteRef(normalized)}`,
			);
			return;
		}
		if (this.queue.hasPendingEvidencedDelete(normalized, this.settings.vaultId ?? undefined)) {
			rlog().info("crdt", `empty-materialize skip (delete queued): ${noteRef(normalized)}`);
			return;
		}

		// An empty STEP2 is the server's authoritative "genuinely empty" reply.
		// The transient-empty race (an author's REST-pushed body whose Y.Doc
		// update hadn't reached the server yet, so the room seeded empty and a
		// premature empty file stranded on this device — e2e test_38/test_43) is
		// now closed SERVER-SIDE by backend #1094: a room seeds from notes.content
		// whenever the doc projects an empty body, so a content-bearing note's
		// STEP2 already carries its body. The former client-side REST getNote
		// cross-check (this note's #310 race-closer) is therefore redundant.
		const text = this.crdt ? await this.crdt.projectedText(noteId) : "";

		await this.flushFromCrdt(path, text, undefined, noteId);
	}

	/** Materialize a relocated/first-delivery note at `path` from its CRDT doc
	 *  projection when this device's handshake for `noteId` has landed. Content-
	 *  ABSENT backstop only (a content-present op materializes via applyOp): a
	 *  rename carries no doc update so onFlushToDisk never fires, and an idle note
	 *  is not enrolled — without this the new path would appear only via the slow
	 *  pull (received=yes materialized=no). Gated on `crdt.isSynced(noteId)` (NOT
	 *  "already enrolled": enroll marks synchronously before STEP2 lands, so an
	 *  enrolled check could flush empty/partial content — the #547 class), so the
	 *  projected text is trustworthy; no-ops when the handshake hasn't landed
	 *  (the op-log seq-replay heals instead) or the file already exists.
	 *
	 *  Identity re-check at WRITE time (issue #210, e2e test_34): a concurrent
	 *  id-keyed move can land during the projectedText await (it suspends on IDB),
	 *  so re-read the canonical path immediately before the write — writing a
	 *  moved-away path would re-create a tombstoned file and resurrect it. Defends
	 *  the MOVE case only; a tombstone delete clears the byId entry (canonical
	 *  null), where the isSynced gate is the backstop. */
	private async materializeRelocated(path: string, noteId: string): Promise<void> {
		if (!this.crdt || !this.isCrdtEligiblePath(path)) return;
		// Defensive `typeof` (not `?.`) — CrdtManager always has isSynced, but many
		// existing unit tests wire a partial `{ applyLocalEdit } as any` stand-in
		// that doesn't, and a missing method must read as "not synced" rather than
		// throw.
		if (typeof this.crdt.isSynced !== "function" || !this.crdt.isSynced(noteId)) return;
		if (this.app.vault.getAbstractFileByPath(normalizePath(path))) return;
		const text = await this.crdt.projectedText(noteId);
		const canonical = this.noteIdMap?.pathForId(noteId) ?? null;
		if (canonical !== null && normalizePath(canonical) !== normalizePath(path)) {
			rlog().info(
				"ws",
				`Stale materialize skipped for ${noteId}: canonical=${noteRef(canonical)} captured=${noteRef(path)}`,
			);
			return;
		}
		await this.flushFromCrdt(path, text, undefined, noteId);
	}

	/** Persistent record of files that failed to sync, with reason. Surfaced
	 *  in the Sync Center "Issues" panel and used to short-circuit the offline
	 *  queue for terminal failures (e.g. 413 Payload Too Large). */
	readonly issues: IssueStore = new IssueStore();

	/** Public only so the unused-private-member lint stays honest: the field
	 *  exists to REGISTER at the declaration site, never to be read. `IssueStore`
	 *  already owns `clear(path)`, so it cannot satisfy the
	 *  sweepable shape directly — this adapter registers it without renaming a
	 *  public API. Vault-scoped because plan-limit parks are per-vault: a Free
	 *  vault's 402 attachments-disabled park must not suppress the same path on
	 *  a Pro or self-host vault, where `pushFile` short-circuits BEFORE any
	 *  request so nothing ever arrives to clear it (#1409 review). */
	readonly issuesSweeper = this.track(["vault", "destroy"], {
		clear: () => this.issues.clearAll(),
	});

	/** Per-file explicit ignores (the Sync Center "Ignore" button). Honored by
	 *  shouldIgnore so excluded files never enter push plans, isSyncable filters,
	 *  or the Issues list. Distinct from settings.ignorePatterns (regex textarea). */
	readonly ignoredFiles: IgnoredFiles = new IgnoredFiles();
	private ignorePatternsRevision = 0;
	/** Set by pushAll: the last replace-remote stopped its delete pass because
	 *  the ignore list changed, so the server is NOT a mirror yet. */
	replaceStopped = false;

	/** Count of attachments skipped this session because the backend returned
	 *  402 attachments_disabled (Free tier). Reset on each batch via
	 *  drainAttachmentLimitedCount() so a single batched toast can be fired
	 *  per push cycle (spec §4.6). */
	private attachmentLimitedThisBatch = 0;

	/** Plan-gated attachment skips drained by the most recent push flush, kept
	 *  so the terminal "complete" progress event can report a `skipped` count
	 *  even after `flushAttachmentLimitedToast()` has reset the live tally.
	 *  Disjoint from the `failed` counter (real failures) by construction —
	 *  informational outcomes increment `attachmentLimitedThisBatch`, genuine
	 *  failures increment `failuresThisBatch` / the local `failed`. */
	private lastBatchSkipped = 0;

	/** Count of generic (non-needs_pro) push failures this batch, plus the
	 *  first server message seen — drained by main.ts into a single aggregated
	 *  "N file(s) failed to sync — open Sync Center" Notice. */
	private failuresThisBatch = 0;
	private firstFailureMessageThisBatch: string | undefined;
	/** Category of that first failure. The remote-log summary ships THIS, not
	 *  the message: the message is server/raw text that can name the file. */
	private firstFailureCategoryThisBatch: SyncIssueCategory | undefined;

	/** Suppresses re-toasting once we've already shown the "N attachments
	 *  skipped" notice in this plugin session. Re-armed only when the engine
	 *  is destroyed/reloaded so the user isn't nagged on every fullSync. */
	private attachmentLimitToastShown = false;

	constructor(
		private app: App,
		private api: EngramApi,
		private settings: EngramSyncSettings,
		private saveData: (data: {
			lastSync?: string;
			catchupSeq?: number;
			catchupId?: string | null;
			manifestSeq?: number;
			// Signals the engine mutated the shared noteIdMap and it should be
			// persisted. main.ts's savePluginData writes the map instance directly
			// (same object), so the callback need not read this — it just triggers
			// the wholesale save.
			noteIds?: Record<string, string>;
			ctimeSweepVaultId?: string;
		}) => Promise<void>,
		/** Injectable clock + timers. Defaulted so every existing caller is
		 *  unchanged; tests pass a ManualTimeProvider to advance a TTL window
		 *  instead of sleeping through it. */
		private time: TimeProvider = new DefaultTimeProvider(),
	) {
		this.replaced = new ReplacedNotes(app.vault, (path) => this.makeFolders(path));
		this.queue.setActiveVault(() => this.settings.vaultId ?? undefined);
		this.arrivals = new FileArrivals(this.time);
		this.moves = new FileArrivals(this.time);
		this.identityMoves = new KeyedSerial(this.time, STREAM_EVENT_STALL_MS, () =>
			rlog().warn("pull", `Identity move still running after ${STREAM_EVENT_STALL_MS}ms`),
		);
		this.serial = new KeyedSerial(this.time, STREAM_EVENT_STALL_MS, (lane) =>
			rlog().warn(
				"ws",
				`${lane === "stream" ? "Stream event" : "Fan-out apply"} still running after ` +
					`${STREAM_EVENT_STALL_MS}ms, releasing its queue so later ones are not blocked`,
			),
		);
		this.parseIgnorePatterns();
		this.selfHealSince = this.time.now();
		this.ownGenesisSince = this.selfHealSince;
	}

	updateSettings(settings: EngramSyncSettings): void {
		this.settings = settings;
		this.parseIgnorePatterns();
	}

	/** Mark the engine as ready to handle vault events.
	 *  Called after layout is ready and initial sync completes. */
	setReady(): void {
		this.reapplyPendingFolderOps();
		this.ready = true;
		devLog().log("lifecycle", "setReady — event handlers enabled");
		rlog().info("lifecycle", "Engine ready — event handlers enabled");
		const waiters = this.readyWaiters;
		this.readyWaiters = [];
		for (const resolve of waiters) resolve();
	}

	/** True once setReady has run: the vault is indexed (#738). */
	isReady(): boolean {
		return this.ready;
	}

	/** Resolves once setReady has run (at once if it already has). */
	whenReady(): Promise<void> {
		if (this.ready) return Promise.resolve();
		return new Promise((resolve) => this.readyWaiters.push(resolve));
	}

	/** A restart with a folder op still pending: the op is persisted with its
	 *  from/to, but the bookkeeping restored with it (id map, base, sync rows)
	 *  can predate the op's re-key. Left as is, every inbound row for a moved
	 *  note targets the old path and re-creates the note there (e2e run
	 *  43903317486). Re-derive it from the persisted op: where the folder is
	 *  on disk at `to`, move every descendant whose bookkeeping still sits at
	 *  `from` (and whose new path is free), fenced as our own move. Runs once
	 *  the vault is indexed (setReady); a no-op without pending ops. */
	private reapplyPendingFolderOps(): void {
		for (const op of this.folderOps.all()) {
			if (!(this.app.vault.getAbstractFileByPath(op.to) instanceof TFolder)) continue;
			const stale = this.descendantMoves(op.from, op.to).filter(
				([o, n]) =>
					(this.syncState.has(o) || this.noteIdMap?.get(o) != null) &&
					!this.syncState.has(n) &&
					this.noteIdMap?.get(n) == null,
			);
			if (stale.length === 0) continue;
			this.rekeyMoved(stale);
			rlog().warn(
				"lifecycle",
				`Pending folder op re-applied after restart: ${noteRef(op.from)} -> ${noteRef(op.to)} | ${stale.length} files re-keyed`,
			);
		}
	}

	setSyncBlocked(blocked: boolean, reason = "unspecified"): void {
		if (blocked !== this.syncBlocked) {
			const waitedMs = blocked ? null : this.blockedForMs();
			reportGateTransition(blocked, reason, waitedMs === null ? undefined : waitedMs / 1000);
		}
		this.syncBlocked = blocked;
		this.blockedSince = blocked ? (this.blockedSince ?? performance.now()) : null;
		// Re-arm the announcement on every transition, so a LATER closure (a
		// vault switch, a re-link) speaks up again instead of staying silent
		// because some earlier closure already used up the one notice.
		this.blockedEditReported = false;
		devLog().log("lifecycle", `setSyncBlocked(${blocked})`);
	}

	/** Ms the gate has been closed, or null if it is open. Read BEFORE opening. */
	blockedForMs(): number | null {
		return this.blockedSince == null ? null : performance.now() - this.blockedSince;
	}

	isSyncBlocked(): boolean {
		return this.syncBlocked;
	}

	/** Forget the gate-window journal. For a gate opened by a user-chosen sync
	 *  direction: that choice reconciles local and server state itself, and
	 *  replaying deletes on top of it would override what the user picked. */
	discardGateJournal(): void {
		this.gateJournal.clear();
		this.gateModified.clear();
		this.waitingLeaves.clear();
		this.writesAfterLeave.clear();
		this.gateEpoch++;
		this.persistGateJournalSoon();
	}

	private addGateEvent(ev: GateEvent): void {
		this.gateJournal.add(ev);
		if (ev.op !== "rename" && ev.op !== "delete") return;
		const from = normalizePath(ev.op === "rename" ? ev.oldPath : ev.path);
		this.waitingLeaves.set(from, (this.waitingLeaves.get(from) ?? 0) + 1);
	}

	/** A journaled rename to `path`, or a delete (`path` is `from`), was applied or
	 *  failed: the write it held back comes now. A hung disk call must not hold
	 *  the journal, and with it every later event. */
	private async leftPath(oldPath: string, path: string): Promise<void> {
		const from = normalizePath(oldPath);
		const left = (this.waitingLeaves.get(from) ?? 0) - 1;
		if (left > 0) this.waitingLeaves.set(from, left);
		else this.waitingLeaves.delete(from);
		const id = this.noteIdMap?.get(normalizePath(path));
		if (!id || !this.writesAfterLeave.has(id)) return;
		if (!this.app.vault.getFileByPath(normalizePath(path))) return; // moved on, or deleted
		this.writesAfterLeave.delete(id);
		const write = async (): Promise<void> => {
			const text = await this.currentDocText(normalizePath(path));
			if (text !== null) await this.flushFromCrdt(path, text);
		};
		await withTimeout(write(), this.heldWriteLimitMs).catch((e) => {
			rlog().warn("crdt", `Write held for a journaled rename failed: ${errMsg(e, path)}`);
		});
	}

	/** Has the note's file left the path the id map has it at, by a rename or a
	 *  delete that is still journaled? A write there would make the file again, or land in the
	 *  one that took its place, and be recorded as the note's text (#897). */
	private isLeaving(noteId: string): boolean {
		if (this.waitingLeaves.size === 0) return false;
		const at = this.noteIdMap?.pathForId(noteId);
		return at != null && this.waitingLeaves.has(normalizePath(at));
	}

	/** True while vault events must be journaled instead of applied: the gate
	 *  is closed, the engine is not ready, or a backlog has not drained yet. A
	 *  live event that overtook the backlog would act on bookkeeping that is
	 *  still behind it (a rename's id not yet moved), so it queues behind. */
	private gateHolds(): boolean {
		return (
			this.syncBlocked ||
			!this.ready ||
			this.gateReplay !== null ||
			this.gateJournal.size > 0 ||
			this.gateModified.size > 0
		);
	}

	/** An event joined a backlog while the gate is open: drain it, so the
	 *  backlog cannot hold events forever if no caller replays it. Push sweeps
	 *  (fullSync, pushModifiedFiles) drain it too, before they start. */
	private kickGateReplay(): void {
		if (!this.gateKicksArmed || this.syncBlocked || !this.ready) return;
		this.replayGateJournal().catch((e) => {
			rlog().error("vault", `Gate journal replay failed: ${errMsg(e)}`);
		});
	}

	/** Apply the vault events journaled while the gate was closed (#247).
	 *  No-op until the engine is ready and the gate is open. Bookkeeping runs in
	 *  event order (a collapsed path set gets delete-then-rename-onto and
	 *  rename-then-recreate wrong), and renamed notes push once, at their final
	 *  path, after every event has applied. Must finish before any
	 *  pushModifiedFiles sweep, which would push a renamed file as a new note. */
	replayGateJournal(): Promise<void> {
		if (this.syncBlocked || !this.ready) return Promise.resolve();
		this.gateKicksArmed = true;
		this.gateReplay ??= this.runGateReplay();
		return this.gateReplay;
	}

	private async runGateReplay(): Promise<void> {
		try {
			// Always suspends, even on an empty journal, so `gateReplay` is
			// assigned before this clears it.
			await this.drainGateJournal();
		} finally {
			this.gateReplay = null;
			this.persistGateJournalSoon(); // the drained journal must not replay again
		}
		// Synchronous from here: no event can slip in between the backlog
		// emptying and the edits re-firing live. A straggler that landed after
		// the drain's last check gets its own pass, still inside this promise,
		// so a caller awaiting the replay waits for it too.
		if (this.gateJournal.size > 0) return this.replayGateJournal();
		const edited = [...this.gateModified];
		this.gateModified.clear();
		for (const path of edited) {
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!file) continue;
			try {
				this.handleModify(file);
			} catch (e) {
				// Already off gateModified; the next pushModifiedFiles sweep (mtime)
				// still picks the edit up.
				rlog().error("vault", `Gate journal: deferred edit failed: ${errMsg(e, path)}`);
			}
		}
	}

	private async drainGateJournal(): Promise<void> {
		// A discard or vault reset mid-drain must stop it: the events in hand
		// belong to state that no longer exists (another vault, or a vault the
		// user just re-synced in a direction they chose).
		const epoch = this.gateEpoch;
		while (this.gateJournal.size > 0) {
			const events = [...this.gateJournal];
			this.gateJournal.clear();
			rlog().info("vault", `Gate journal replay: ${events.length} events`);
			const moved = new Set<string>();
			const creates: string[] = [];
			const markerMoves = new Set<string>();
			for (const [i, ev] of events.entries()) {
				if (epoch !== this.gateEpoch) return;
				// The gate closed mid-drain (sign-out, account swap): a closed gate
				// sends nothing. Put the rest back, ahead of anything newer, along
				// with the pushes owed for renames already applied locally.
				if (this.syncBlocked) {
					this.requeueGateEvents([...events.slice(i), ...this.pushEvents(moved)]);
					return;
				}
				try {
					if (ev.op === "delete") {
						try {
							await this.deleteSyncedPath(ev.path);
						} finally {
							if (epoch === this.gateEpoch) await this.leftPath(ev.path, ev.path);
						}
					} else if (ev.op === "rename") {
						try {
							if (await this.renameSyncedPath(ev.oldPath, ev.path))
								moved.add(ev.path);
						} finally {
							if (epoch === this.gateEpoch) await this.leftPath(ev.oldPath, ev.path);
						}
					} else if (ev.op === "push") {
						this.owedUploads.add(normalizePath(ev.path));
						moved.add(ev.path);
					} else if (ev.op === "folder-create") {
						// A run of creates goes as one batch, at its last event.
						creates.push(ev.path);
						if (ev.moved) markerMoves.add(ev.path);
						if (events[i + 1]?.op !== "folder-create") {
							const run = creates.splice(0);
							const uploadable = new Set(this.uploadableFolders(run));
							await this.createFoldersNow(
								run.filter((p) => markerMoves.has(p) || uploadable.has(p)),
							);
						}
					} else {
						await this.deleteFolderNow(ev.path);
					}
				} catch (e) {
					rlog().error(
						"vault",
						`Gate journal replay: ${ev.op} failed: ${errMsg(e, ev.path)}`,
					);
				}
			}
			// Intermediate paths of a rename chain (and renamed-then-deleted notes)
			// are no longer on disk, so the lookup skips them.
			const pushes = [...moved];
			for (const [i, path] of pushes.entries()) {
				if (epoch !== this.gateEpoch) return;
				if (this.syncBlocked) {
					this.requeueGateEvents(this.pushEvents(pushes.slice(i)));
					return;
				}
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!file || !this.isSyncable(file) || this.skipsUpload(path)) continue;
				this.gateModified.delete(path); // pushed here; no second push via modify
				try {
					await this.pushFileBulk(file);
				} catch (e) {
					rlog().error("vault", `Gate journal replay: push failed: ${errMsg(e, path)}`);
				}
			}
		}
	}

	/** Journal events for uploads still owed, so none for a skipped file: a
	 *  replayed `push` always uploads. */
	private pushEvents(paths: Iterable<string>): GateEvent[] {
		return [...paths]
			.filter((path) => !this.skipsUpload(path))
			.map((path) => ({ op: "push", path }));
	}

	/** Put `front` back at the head of the journal, ahead of newer events. */
	private requeueGateEvents(front: GateEvent[]): void {
		const newer = [...this.gateJournal];
		this.gateJournal.clear();
		for (const ev of [...front, ...newer]) this.gateJournal.add(ev);
		this.persistGateJournalSoon();
	}

	private journalGateEvent(ev: GateEvent): void {
		this.addGateEvent(ev);
		this.persistGateJournalSoon();
	}

	/** Persist the journal, throttled to one write per second: a gated window
	 *  can span a restart, and a gated rmtree must not write data.json once
	 *  per file. */
	private persistGateJournalSoon(): void {
		if (this.gateSaveTimer !== null) return;
		this.gateSaveTimer = this.time.setTimeout(() => {
			this.gateSaveTimer = null;
			this.saveData({}).catch((e) => {
				rlog().warn("vault", `Gate journal save failed: ${errMsg(e)}`);
			});
		}, 1000);
	}

	/** Restore unanswered folder ops from plugin data, with the id-map claims
	 *  each one had staged. Before the restart those claims sat in the map's
	 *  overlay, held local until the op is answered (SyncStore.holdsCommit); a
	 *  restart keeps only data.json's cache of them, which the server's
	 *  committed claims (still the OLD paths until the op lands) outrank. Every
	 *  note under the folder then resolved to its old path, and a flush between
	 *  the op's ack and the server's re-key recreated it there (e2e test_107
	 *  restart case, run 44655471041). Re-staged here, held like before. */
	restoreFolderOps(ops: FolderOp[]): void {
		this.folderOps.load(ops);
		const ids = this.noteIdMap;
		const pending = this.folderOps.all();
		if (!ids || pending.length === 0) return;
		const known = Object.entries(ids.toJSON());
		ids.batch(() => {
			for (const op of pending) {
				for (const [path, id] of known) if (path.startsWith(`${op.to}/`)) ids.set(path, id);
			}
		});
		for (const op of pending) this.opsAwaitingIndex.add(op.folder_id);
	}

	/** Restored ops (folder_id) not sent until the index room's state lands.
	 *  The room is in memory only, so after a reload it is empty, and the
	 *  claims re-staged above could not remove the old paths' claims (nothing
	 *  held them yet). Sent first, the op's ack published the new paths, then
	 *  the room's state arrived still naming the old ones, and with two keys
	 *  for one id the later key won: every moved note resolved to its old
	 *  path, and the next inbound row for one re-created it there (e2e
	 *  test_107 restart case, backend run 48183325145). Cleared by
	 *  `onIndexRoomSynced` and on vault switch. */
	private opsAwaitingIndex = this.track(["vault", "destroy"], new Set<string>());

	/** The index room's state landed. Stage each restored op's move against
	 *  the room's old claims, exactly as a live move does (`rekeyMoved`), so
	 *  the ack's commit removes them, then send the ops. Only a note the
	 *  restored claim still puts at the op's target is re-keyed: a different
	 *  note at an old path is not ours to move. O(id map) once per reload. */
	async onIndexRoomSynced(): Promise<void> {
		this.reclaimLocalMoves();
		if (this.opsAwaitingIndex.size === 0) return;
		const ops = this.folderOps.all().filter((op) => this.opsAwaitingIndex.has(op.folder_id));
		this.opsAwaitingIndex.clear();
		const ids = this.noteIdMap;
		if (ids) {
			const known = Object.entries(ids.toJSON());
			ids.batch(() => {
				for (const op of ops) {
					if (op.from === op.to) continue;
					for (const [path, id] of known) {
						const to = movedBy(op, path);
						if (to !== null && ids.pathForId(id) === to) ids.rename(path, to);
					}
				}
			});
		}
		await this.folderOps.flush();
	}

	/** Unanswered folder ops, for the wholesale plugin-data save. */
	exportFolderOps(): FolderOp[] {
		return this.folderOps.all();
	}

	exportGateJournal(): GateEvent[] {
		return [...this.gateJournal, ...this.pushEvents(this.unsentOwedUploads())];
	}

	/** Restore a journal persisted by an earlier session. The caller checks it
	 *  was recorded for the active vault. */
	importGateJournal(events: unknown): void {
		if (!Array.isArray(events)) return;
		for (const ev of events) if (isGateEvent(ev)) this.addGateEvent(ev);
	}

	/** Fire `onSyncBlockedEdit` at most once per gate closure. */
	private reportBlockedEdit(): void {
		if (this.blockedEditReported) return;
		this.blockedEditReported = true;
		rlog().warn("lifecycle", "edit blocked — sync gate closed, user not notified until now");
		this.onSyncBlockedEdit?.();
	}

	setLastSync(timestamp: string): void {
		this.lastSync = timestamp;
	}

	getLastSync(): string {
		return this.lastSync;
	}

	/** Highest vault `seq` this device has replayed via the socket op-log catch-up
	 *  (`catchupViaSeqReplay`). Persisted under `catchupSeq`; a reconnect resumes
	 *  from here so only ops written while we were away are replayed. 0 = replay
	 *  from genesis (first-ever connect / after a state wipe). */
	private catchupSeq = 0;

	getCatchupSeq(): number {
		return this.catchupSeq;
	}

	setCatchupSeq(seq: number): void {
		this.catchupSeq = Number.isFinite(seq) && seq >= 0 ? seq : 0;
	}

	/** Composite-cursor id paired with `catchupSeq` (#312). An attachment move
	 *  writes two rows at one seq; the id lets a resumed replay continue at
	 *  `(seq, id) > (catchupSeq, catchupId)` instead of the seq-only `seq >`,
	 *  which would skip the second row. Only feeds the catch-up fetch — NOT the
	 *  gap-heal fence (that stays seq-only + hash-aware). Null = no id yet
	 *  (seq-only, e.g. a genesis replay or a pre-#312 backend). */
	private catchupId: string | null = null;

	getCatchupId(): string | null {
		return this.catchupId;
	}

	setCatchupId(id: string | null): void {
		this.catchupId = typeof id === "string" && id.length > 0 ? id : null;
	}

	/** The vault change_seq watermark of the last FULLY-processed manifest pass
	 *  (Phase E1 #1065). Sent as `?since_seq=` so an unchanged vault
	 *  short-circuits the manifest fetch + the manifest-driven catch-up steps.
	 *  Persisted under `manifestSeq`; wiped with the per-vault state. */
	private manifestSeq = 0;
	/** A full manifest already settled every row without proof (`catchUp`). Unset
	 *  when a dropped frame leaves a new one (`clearPushedBaselineForId`), and
	 *  when a pass could not settle them all (note open, replay failed). */
	private proofChecked = false;

	/** Cursor value of the last validator rewind — bounds the validator to ONE
	 *  re-serve per distinct discrepancy per session (see validateFromManifest).
	 *  null = no rewind yet (a numeric sentinel would collide with the
	 *  legitimate `minBehind - 1` target domain, which includes -1 and 0). */
	private lastValidatorRewind: number | null = null;

	/** A pending validator rewind, consumed atomically by the next
	 *  `runSeqReplayOnce` (`catchupViaSeqReplay` is the SOLE cursor writer —
	 *  a direct `setCatchupSeq` here would race an in-flight replay's per-page
	 *  cursor persist and be silently clobbered). */
	private seqRewindFloor: number | null = null;

	getManifestSeq(): number {
		return this.manifestSeq;
	}

	/** The vault whose one-time ctime sweep finished on this device ("" = none). */
	getCtimeSweepVaultId(): string {
		return this.ctimeSweepVaultId;
	}

	setCtimeSweepVaultId(id: string): void {
		this.ctimeSweepVaultId = id;
	}

	/** One-time background sweep: send every note's file ctime in bulk batches so
	 *  notes that never get re-pushed (most of an imported vault) still carry
	 *  their real created time. Runs after a full sync, once per vault per
	 *  device (recorded in data.json). Skips while offline or with queued
	 *  changes; any failed batch (429, 404 on an old backend, network) aborts
	 *  without recording, so the next full sync retries. In-session retries are
	 *  capped to one attempt. */
	async runCtimeSweep(): Promise<void> {
		const vaultId = this.settings.vaultId;
		if (!vaultId || this.ctimeSweepVaultId === vaultId) return;
		if (this.ctimeSweepRunning || this.ctimeSweepTried) return;
		if (this.offline || this.syncBlocked || this.activeQueueSize() > 0) return;
		this.ctimeSweepRunning = true;
		try {
			const entries = this.app.vault
				.getFiles()
				.filter(
					(f: TFile) =>
						this.isSyncable(f) && !this.isBinaryFile(f) && !this.skipsUpload(f.path),
				)
				.flatMap((f: TFile) => {
					const ctime = fileTimes(f).ctime;
					return ctime === undefined ? [] : [{ path: f.path, ctime }];
				});
			for (let i = 0; i < entries.length; i += CTIME_SWEEP_BATCH) {
				if (this.offline) return;
				await this.api.setNoteCtimes(entries.slice(i, i + CTIME_SWEEP_BATCH));
			}
			this.ctimeSweepVaultId = vaultId;
			await this.saveData({ ctimeSweepVaultId: vaultId });
			rlog().info("lifecycle", `ctime sweep done: ${entries.length} notes`);
		} catch (e) {
			this.ctimeSweepTried = true;
			rlog().warn("lifecycle", `ctime sweep aborted, retries next session: ${errMsg(e)}`);
		} finally {
			this.ctimeSweepRunning = false;
		}
	}

	/** crdt_create carries no ctime, so a note created after this vault's sweep
	 *  gets its file ctime via POST /notes/ctime, batched over a 2s window.
	 *  Before the sweep, the sweep covers it; during it, the sweep's getFiles()
	 *  snapshot is already taken, so queue those too.
	 *  ponytail: best effort, memory-only (lost on quit inside the window, dropped
	 *  on failure); proper fix is a ctime field on crdt_create. */
	private queueCreatedCtime(path: string): void {
		const vaultId = this.settings.vaultId;
		if (!vaultId || (this.ctimeSweepVaultId !== vaultId && !this.ctimeSweepRunning)) return;
		const file = this.app.vault.getFileByPath(path);
		const ctime = file ? fileTimes(file).ctime : undefined;
		if (ctime === undefined) return;
		this.pendingCtimes.set(path, ctime);
		if (this.ctimeFlushTimer !== null) return;
		this.ctimeFlushTimer = this.time.setTimeout(() => {
			this.ctimeFlushTimer = null;
			const entries = [...this.pendingCtimes].map(([p, c]) => ({ path: p, ctime: c }));
			this.pendingCtimes.clear();
			void (async () => {
				for (let i = 0; i < entries.length; i += CTIME_SWEEP_BATCH) {
					await this.api.setNoteCtimes(entries.slice(i, i + CTIME_SWEEP_BATCH));
				}
			})().catch((e) => rlog().warn("lifecycle", `ctime send failed: ${errMsg(e)}`));
		}, 2000);
	}

	setManifestSeq(seq: number): void {
		this.manifestSeq = Number.isFinite(seq) && seq >= 0 ? seq : 0;
	}

	/** Gap-heal decision for a live op carrying the backend's vault `seq`.
	 *  `apply()` ALWAYS runs first, in every branch — Yjs updates are
	 *  commutative + idempotent, so seq never gates application; a stale seq
	 *  on a live delta is normal (the backend's seq goes stale between
	 *  checkpoints), not a duplicate.
	 *
	 *  This is a pure BEHIND-DETECTOR: a live op never advances or persists
	 *  the `catchupSeq` cursor, full stop. The prior "seq === cursor + 1 ->
	 *  advance" branch was removed (final review) because advancing off live
	 *  observation is unsound in three distinct ways: (1) a per-message
	 *  silent-skip apply (e.g. an illegal-filename op) consumes a feed entry
	 *  without the client ever seeing it, so a later "+1" looks in-order while
	 *  actually skipping the entry that would have carried a rename/delete;
	 *  (2) `seq` is shared/aliased across write kinds (note/attachment/folder),
	 *  so watching only note live-ops can walk straight past a missed rename
	 *  that consumed an intervening seq; (3) the live stream is unordered
	 *  across a multi-node, multi-note vault, so "+1" arithmetic over it fires
	 *  false gaps continuously rather than detecting real ones. `seq` here is
	 *  used ONLY to detect "we are behind"; `catchupViaSeqReplay` is the sole
	 *  writer of the cursor (it persists per page, see its call site), and it
	 *  is the only thing that can safely consume renames/deletes/creates in
	 *  order.
	 *  - `seq` fails `Number.isInteger` (undefined, null, string, NaN, a
	 *    float): not a valid signal, apply only, cursor unchanged.
	 *  - `seq <= catchupSeq`: stale (normal for a live delta between
	 *    checkpoints), apply only, cursor unchanged.
	 *  - `seq > catchupSeq`: we are behind — apply, schedule the (throttled,
	 *    single-flighted) seq-replay catch-up, and do NOT touch the cursor;
	 *    the replay reads the persisted cursor itself and advances/persists it.
	 *
	 *  THROTTLED, not per-op (CI run 29877041947): checkpoint/REST-origin
	 *  fan-outs carry a FRESH seq (the "stale between checkpoints" assumption
	 *  only holds for socket deltas), and the cursor only advances via replay,
	 *  so in steady-state editing every delivered op looks "from the future" —
	 *  firing a replay round-trip per op raced the live path suite-wide. The
	 *  trailing throttle keeps the heal guarantee (a true miss replays within
	 *  SEQ_HEAL_COOLDOWN_MS) while bounding replay rate to one per window. */
	async applyLiveOpWithSeq(
		noteId: string,
		seq: number | undefined | null,
		apply: () => Promise<"applied" | "deferred">,
	): Promise<"applied" | "healing" | "deferred"> {
		const landed = await apply();
		if (landed === "applied" && Number.isInteger(seq)) {
			// Advance the PER-PATH high-water mark (types.ts FileSyncState.seq):
			// a live op that ACTUALLY applied proves the path is current through
			// this seq, so a later replayed/enumerated ROW at or below it is
			// history and must not backfill (the checkpoint-lag revert, CI
			// 29877041947). ONLY on op-level proof (`"applied"`): a pended /
			// history-less-deferred op that stamped anyway fence-masked the very
			// replay row carrying the content this device is missing — B stayed
			// on stale content forever (e2e test_85, CI run 29942250643).
			// Per-path observation only — the global replay cursor is untouched
			// (see the behind-detector rationale above).
			const path = this.noteIdMap?.pathForId(noteId);
			const st = path ? this.syncState.get(path) : undefined;
			if (path && st && (st.seq === undefined || (seq as number) > st.seq)) {
				this.patchSyncedRow(path, { seq: seq as number });
			}
		}
		if (!Number.isInteger(seq) || (seq as number) <= this.catchupSeq) {
			return landed === "applied" ? "applied" : "deferred";
		}
		rlog().info("crdt", `gap-heal fired: note=${noteId} seq=${seq} cursor=${this.catchupSeq}`);
		this.scheduleSeqHeal();
		return "healing";
	}

	/** Trailing-edge throttle for heal-triggered seq replays: the first
	 *  trigger fires immediately; triggers inside the cooldown coalesce into
	 *  ONE trailing replay at window end (never dropped — a dropped trailing
	 *  run could strand a real miss until the next op). */
	private scheduleSeqHeal(): void {
		const now = Date.now();
		const since = now - this.seqHealLastAt;
		if (since >= SyncEngine.SEQ_HEAL_COOLDOWN_MS) {
			this.seqHealLastAt = now;
			void this.catchupViaSeqReplay();
			return;
		}
		if (this.seqHealTimer !== null) return;
		this.seqHealTimer = this.time.setTimeout(() => {
			this.seqHealTimer = null;
			this.seqHealLastAt = Date.now();
			rlog().info("crdt", "gap-heal replay (trailing, throttled)");
			void this.catchupViaSeqReplay();
		}, SyncEngine.SEQ_HEAL_COOLDOWN_MS - since);
	}

	/** Wipe ALL per-vault sync + identity state. Both vault-change paths
	 *  (explicit picker `resetForVaultChange`, backstop
	 *  `invalidateIfVaultChanged`) call this — keeping them in lockstep is the
	 *  point; a wipe that exists on only one path re-opens #200. */
	private async wipePerVaultState(): Promise<void> {
		this.vaultGeneration++;
		// Every collection registered for "vault" at its declaration — syncState,
		// the note_id-keyed CRDT bookkeeping, the path-keyed markers — cleared in
		// one pass, with timer-holding maps disposed by their declaration hooks.
		// Before this, the list below was hand-written and eleven vault-scoped
		// maps were missing from it (#1409); adding a field no longer requires
		// remembering that this method exists.
		this.sweep("vault");
		this.notesCapGate?.resetFolders();
		// The REST-replay gate describes the OLD vault's queue and server paths.
		this.catchupPending = false;
		this.catchupMisses = 0;
		this.joinOwed = false;
		this.releasedUnpulled = false;
		this.gateEpoch++; // stop any in-flight gate replay (#247)
		this.lastSync = "";
		// The socket op-log replay cursor marks a position in the OLD vault's
		// seq feed — reset to 0 so the next catch-up replays the new vault from
		// genesis (else a stale high seq would suppress it entirely).
		this.catchupSeq = 0;
		this.redeliverCursor = 0; // indexes the OLD vault's unacked-doc list
		this.lastFruitlessRedeliver = null;
		this.clearRedeliverRetry();
		this.catchupId = null;
		// Same cross-vault hazard for the manifest watermark (E1 #1065): a
		// stale since_seq could integer-collide with the NEW vault's change_seq
		// and wrongly short-circuit the first reconcile after a swap.
		this.manifestSeq = 0;
		this.lastValidatorRewind = null;
		// A join rejection and a seed rate-limit cooldown belong to the old
		// vault/connection; carried over they would fail the new vault's preview
		// or delay its seeding for no reason.
		this.crdtJoinRejected = null;
		this.folderSeedNotBefore = 0;
		this.folderSeedStreak = 0;
		this.folderBatchMissing = false;
		// The note-id map is per-vault identity state but is NOT a tracked
		// collection: the instance is shared with main.ts + live views, so it is
		// cleared in place rather than swept. Carrying it across vaults keys CRDT
		// frames/rooms by another vault's note ids — the cross-vault flavor of the
		// 2026-07-07 cross-wire class (plugin #200). Ids re-learn via the manifest
		// reconcile + push adoption. (`confirmedNoteIds` rides the sweep above.)
		this.noteIdMap?.clear();
		// Folder ids, pending folder ops and held inbound changes address the
		// old vault.
		this.folderOps.reset();
		this.indexV1 = false;
		this.serverSentFolders = false;
		// Folder markers are vault-scoped too: a stale set after a switch lets
		// handleFolderDelete push marker deletes against the NEW vault (post-
		// merge review finding 8 — data-safe but cross-vault noise).
		await this.explicitFolders?.replaceAll([]);
		await this.saveData({ lastSync: "" });
	}

	/** Reset all per-vault sync bookkeeping. Used when the user switches the
	 *  active server vault inside the SyncPreviewModal so the next sync starts
	 *  from a clean slate (lastSync empty, no stale per-file hashes). */
	async resetForVaultChange(): Promise<void> {
		this.storageFull = null;
		this.notesCapGate?.reset(); // the caps belonged to the old vault and its account
		this.syncStateVaultId = this.settings.vaultId ?? null;
		await this.wipePerVaultState();
		devLog().log(
			"lifecycle",
			"resetForVaultChange: lastSync + syncState + cursor + ids cleared",
		);
	}

	getSyncStateVaultId(): string | null {
		return this.syncStateVaultId;
	}

	setSyncStateVaultId(id: string | null): void {
		this.syncStateVaultId = id;
	}

	/** #283: mark that the api auth provider was (or is being) swapped. Called by
	 *  main.ts on OAuth token save/clear so a manifest fetch that straddles the
	 *  swap can be detected and its destructive reconcile refused. */
	bumpAuthGeneration(): void {
		this.authGeneration++;
		this.storageFull = null;
		this.notesCapGate?.reset(); // a different identity has its own cap
	}

	/** Invalidate stale per-vault bookkeeping if the active server vault no
	 *  longer matches the one syncState was recorded under. This is the
	 *  self-healing backstop for vault switches that bypass the SyncPreviewModal
	 *  picker (e.g. OAuth re-login, ensureVault) and so never call
	 *  resetForVaultChange. A `null` recorded id (fresh install / pre-upgrade
	 *  data) is adopted WITHOUT wiping, so upgrading doesn't drop valid state. */
	private async invalidateIfVaultChanged(): Promise<void> {
		const current = this.settings.vaultId ?? null;
		if (!current) return; // no active vault to compare against
		if (this.syncStateVaultId === null) {
			this.syncStateVaultId = current; // adopt; migration-safe, no wipe
			return;
		}
		if (this.syncStateVaultId === current) return;

		rlog().warn(
			"lifecycle",
			`Vault changed (${this.syncStateVaultId} → ${current}) — invalidating stale syncState`,
		);
		devLog().log(
			"lifecycle",
			`vault changed ${this.syncStateVaultId} → ${current} — clearing syncState + lastSync`,
		);
		this.syncStateVaultId = current;
		await this.wipePerVaultState();
	}

	/** Export sync state for persistence across sessions. */
	exportSyncState(): Record<string, FileSyncState> {
		return Object.fromEntries(this.syncState);
	}

	/** Import sync state from persisted data. */
	importSyncState(data: Record<string, FileSyncState>): void {
		const { kept, dropped } = withoutNonVaultKeys(data);
		logDroppedNonVault("sync state", dropped);
		for (const [path, state] of Object.entries(kept)) {
			this.stampSyncedRow(path, distrustPersistedHead(withoutUnsent(state)));
		}
		this.restoreLocalMoves();
	}

	/** A restart with a rename the server has not confirmed: rebuild what the
	 *  rename set up in its own session, the claim on the new path and the fence
	 *  against older ones, from the saved row (`restoreFolderOps` does it for
	 *  folder ops). Left out, the shared index put the note back at its old path:
	 *  the server's text moved the file there, and the load gate, finding no row
	 *  at that path, let the file's text in a second time (#833, #834). */
	private restoreLocalMoves(): void {
		for (const [path, row] of this.syncState) {
			// A path the server never hears of has nothing that would end the hold.
			if (!row.relocating || !this.isCrdtEligiblePath(path) || this.shouldIgnore(path))
				continue;
			const id = row.movedFrom?.id ?? this.noteIdMap?.get(path);
			if (!id || this.heldByAnother(path, id)) continue;
			// A row from 1.46.1 or older names no old path; the id cache may.
			const from = row.movedFrom?.paths ?? this.noteIdMap?.priorPathsForId(id) ?? [];
			this.noteIdMap?.restoreMove(id, path);
			this.fenceLocalMove(id, path, new Set(from));
		}
	}

	/** The index room's state landed and can still name the old path of a note
	 *  whose rename the server took a moment before: claim the new one again, or
	 *  the later key wins and the file goes back. */
	private reclaimLocalMoves(): void {
		for (const [id, { path }] of this.pendingLocalMoves) {
			const mapped = this.noteIdMap?.pathForId(id) ?? null;
			if (mapped !== path && this.renamedHere(id, mapped)) this.noteIdMap?.set(path, id);
		}
	}

	/** Positive proof that the server held the file at `path` as a NOTE: a field
	 *  only a server ack, the server's note feed or its manifest writes. The
	 *  manifest delete pass may trash a note only on this. Neither a hash (an
	 *  attachment row has one, see `inboundAttachmentProblem`) nor a note id (an
	 *  unacked mint is saved, and looks acked after a restart) proves it. */
	private hasServerNoteProof(path: string): boolean {
		const row = this.syncState.get(path);
		return (
			row?.crdtHead != null ||
			row?.seq != null ||
			row?.version != null ||
			row?.serverNote === true
		);
	}

	/** A note with a sync row that proves nothing (`hasServerNoteProof`). */
	private isUnprovenNote(path: string): boolean {
		return isNotePath(path) && this.syncState.has(path) && !this.hasServerNoteProof(path);
	}

	/** A kept note `resendUnprovenNotes` queued for upload. Its row records only
	 *  that the server never had the text, so a different server note landing
	 *  here first reads as a conflict and ours is copied. It is not sync
	 *  evidence: ask `isTracked`, not `syncState.has`, for that. */
	awaitsUpload(path: string): boolean {
		return this.syncState.get(path)?.unbanked === "never_sent" && this.isUnprovenNote(path);
	}

	/** This device has synced `path`: a row that is not just `awaitsUpload`. */
	private isTracked(path: string): boolean {
		return this.syncState.has(path) && !this.awaitsUpload(path);
	}

	/** Give a note the manifest lists at `path` its missing proof. Only when the
	 *  row records the text disk holds: an attachment's row never does (it hashes
	 *  base64), so a local note the server never had is not vouched for by
	 *  another device's note at the same path. */
	private async proveFromManifest(file: TFile, path: string, listedId?: string): Promise<void> {
		if (!listedId || !this.isUnprovenNote(path)) return;
		if (this.noteIdMap?.get(path) !== listedId) return;
		const hash = fnv1a(await this.app.vault.cachedRead(file));
		if (this.syncState.get(path)?.hash === hash)
			this.patchSyncedRow(path, { serverNote: true });
	}

	/** Upload the notes the delete pass kept for want of proof, once the replay
	 *  has had its say on renames and deletes (`liveIds`: the notes it saw).
	 *  A "not synced" row (`awaitsUpload`) makes a note a push candidate for the
	 *  next sweep and still protects its text until then. A pending mint, or one
	 *  whose create is still queued, keeps its id. Any other id may be one the
	 *  server has tombstoned, and a create under that is refused as
	 *  `recently_deleted` or revives the old lineage, so the note gets a fresh
	 *  one. Not while it is open: re-attaching an editor to a new doc can drop
	 *  typing that is not saved yet. Returns how many wait for that. */
	private resendUnprovenNotes(paths: string[], liveIds: ReadonlySet<string>): number {
		let waiting = 0;
		for (const path of paths) {
			if (!this.app.vault.getFileByPath(path) || !this.isUnprovenNote(path)) continue;
			if (this.awaitsUpload(path)) continue; // queued by an earlier pass
			const id = this.noteIdMap?.get(path);
			if (id && liveIds.has(id)) continue;
			if (id && !this.isUnackedMint(id) && !this.crdtHasPendingOp?.(id)) {
				if (this.isLiveBound(path) || this.isViewed(path)) {
					waiting++;
					continue;
				}
				this.noteIdMap?.mint(path);
			}
			this.dropPath(path); // the merge base too
			this.stampSyncedRow(path, { hash: 0, unbanked: "never_sent" });
			rlog().warn("pull", `Re-uploading a note with no server proof: ${noteRef(path)}`);
		}
		return waiting;
	}

	private getCrdtHead(path: string): string | undefined {
		return this.syncState.get(normalizePath(path))?.crdtHead;
	}

	private setCrdtHead(path: string, head: string): void {
		this.patchSyncedRow(normalizePath(path), { crdtHead: head });
	}

	/** Flip the `hasServerNote` oracle for a note the server demonstrably holds,
	 *  without ever DOWNGRADING an authoritative head to the placeholder.
	 *
	 *  `patchSyncedRow` merges, so writing CRDT_HEAD_CREATED over a real head
	 *  recorded by `applyPushedNoteUpdate` would invert the sentinel's contract
	 *  and permanently defeat the convergence cost gate (`getCrdtHead ===
	 *  serverHead` -> skip), re-firing STEP1 for that note forever. The sentinel
	 *  only ever fills a HOLE. */
	private markServerKnown(path: string): void {
		const normalized = normalizePath(path);
		if (this.getCrdtHead(normalized) == null) {
			this.setCrdtHead(normalized, CRDT_HEAD_CREATED);
		}
	}

	/** Public: consumed as `CrdtManagerOptions.canSendLive` by the wiring in
	 *  main.ts (`createCrdtWiring({ canSendLive: (id) => this.syncEngine.hasServerNote(id) })`)
	 *  so a note's live crdt_msg sends stay held until its create is acked —
	 *  see `isNoteConfirmed`'s doc comment for why `canSendLive` moved here
	 *  instead of the session-scoped `confirmedNoteIds`.
	 *
	 *  CRDT-native replacement for the REST-era confirmed-set oracle: true when
	 *  the server is known to already hold a row for this note. `crdtHead` is set
	 *  ONLY by server-delivered heads (convergence/apply) or by a successful
	 *  `crdt_create` (the sentinel below), so `!= null` genuinely means "the
	 *  server has this note." Keyed by note_id so a rename follows the note —
	 *  `crdtHead` lives in syncState under the note's current path, resolved via
	 *  the id map. The note's own CRDT state is the oracle, never a REST-era set. */
	hasServerNote(noteId: string | null): boolean {
		if (!noteId || !this.serverHoldsHead(noteId)) return false;
		// A local rename not yet relocated server-side: the server holds the note
		// at its OLD path, so the push must be the relocating create (renamePath).
		const path = this.livePathOf(noteId);
		return !path || !this.syncState.get(normalizePath(path))?.relocating;
	}

	/** `serverHoldsNote`, and by a head. A row with other proof but no head may be
	 *  of a note that is still empty there: its text goes with a create (#339). */
	private serverHoldsHead(noteId: string): boolean {
		if (!this.serverHoldsNote(noteId)) return false;
		const row = this.rowPathOfId(noteId);
		if (row === null) return false;
		return this.getCrdtHead(row) != null || this.discoveryWriteInFlight(row);
	}

	/** Does the server hold this note's text, at whatever path? `hasServerNote`
	 *  asks whether an op may be sent now, and says no while a local rename waits
	 *  for its create; the text is on the server all the same. The load gate asks
	 *  this one: seeding the file into an empty doc in that window made a second
	 *  lineage, and the text came back twice (#833). Read from the row, so it
	 *  holds after a restart too. */
	serverHoldsNote(noteId: string | null): boolean {
		if (!noteId) return false;
		// The head is recorded per PATH, so a duplicate id minted for a path the
		// server already knows would inherit that path's verdict and route ops
		// the server drops as note_not_found (#538). An unacked mint is never
		// server-known; the genesis create adopts the server's id instead.
		if (this.isUnackedMint(noteId)) return false;
		if (this.serverNamed(noteId)) return true;
		const path = this.livePathOf(noteId);
		return path !== null && this.discoveryWriteInFlight(path);
	}

	/** Paths a discovery pull is materializing from a server row (e2e test_84).
	 *  The row came off the server's feed, so the server holds the note from
	 *  the moment the pull starts writing, but `markServerKnown` can only run
	 *  after the write: it creates a sync row, and a row before the write
	 *  makes `currentDocText` hydrate a Y.Doc per discovered note. A local
	 *  create of the same path racing that write used to see no head and send
	 *  a genesis `crdt_create` under the server's id, whose frame is a rival
	 *  lineage of the row. Cleared when the write ends, whatever its outcome,
	 *  and swept with the vault: a path from the old vault must not mark the
	 *  new vault's note server-known. A count per path, not a flag: two
	 *  discovery writes of one path can overlap (several entry points reach
	 *  applyChange), and the first to end must not reopen the window. */
	private readonly discoveryWrites = this.track(["vault", "destroy"], new Map<string, number>());

	private beginDiscoveryWrite(path: string): void {
		const key = normalizePath(path);
		this.discoveryWrites.set(key, (this.discoveryWrites.get(key) ?? 0) + 1);
	}

	private endDiscoveryWrite(path: string): void {
		const key = normalizePath(path);
		const left = (this.discoveryWrites.get(key) ?? 0) - 1;
		if (left > 0) this.discoveryWrites.set(key, left);
		else this.discoveryWrites.delete(key);
	}

	private discoveryWriteInFlight(path: string): boolean {
		return this.discoveryWrites.has(normalizePath(path));
	}

	/** Import legacy hash-only format (migration from old plugin versions). */
	importHashes(data: Record<string, number>): void {
		const { kept, dropped } = withoutNonVaultKeys(data);
		logDroppedNonVault("sync state", dropped);
		for (const [path, hash] of Object.entries(kept)) {
			this.stampSyncedRow(path, { hash });
		}
	}

	/** Get current sync status snapshot. */
	/** Everything this device still owes or is still doing, for the e2e
	 *  quiescence barrier (backend e2e/helpers: await_quiescent). Settled means
	 *  `catchupSeq` has reached the server's `change_seq` and every count is 0.
	 *  The CRDT op queue lives on the plugin, which adds it. */
	quiescence(): {
		catchupSeq: number;
		pulling: boolean;
		pushing: number;
		pendingPushes: number;
		queued: number;
		flushing: number;
		creating: number;
	} {
		return {
			catchupSeq: this.catchupSeq,
			pulling: this.pulling,
			pushing: this.pushing.size,
			pendingPushes: this.debounceTimers.size,
			queued: this.activeQueueSize(),
			flushing: this.flushingHash.size,
			creating: this.creatingPaths.size,
		};
	}

	getStatus(): SyncStatus {
		const isSyncing = this.pulling || this.pushing.size > 0;
		let state: SyncStatus["state"];
		if (this.offline) {
			state = "offline";
		} else if (this.lastError) {
			state = "error";
		} else if (isSyncing) {
			state = "syncing";
		} else {
			state = "idle";
		}
		return {
			state,
			pending: this.debounceTimers.size,
			queued: this.activeQueueSize(),
			lastSync: this.lastSync,
			error: this.lastError || undefined,
		};
	}

	/** Whether the engine is currently offline. */
	isOffline(): boolean {
		return this.offline;
	}

	/** Emit current status to listener. */
	private emitStatus(): void {
		this.onStatusChange?.(this.getStatus());
	}

	/** Append an entry to the sync log (no-op if syncLog is null). */
	private logEntry(
		action: SyncLogEntry["action"],
		path: string,
		result: SyncLogEntry["result"],
		error?: string,
		details?: string,
	): void {
		this.syncLog?.append({ timestamp: new Date(), action, path, result, error, details });
	}

	// --- Ignore pattern matching ---

	private parseIgnorePatterns(): void {
		const next = this.settings.ignorePatterns
			.split("\n")
			.map((p) => p.trim())
			.filter((p) => p.length > 0);
		// Every settings save lands here; only a real change moves the revision.
		if (next.join("\n") !== this.ignorePatterns.join("\n")) this.ignorePatternsRevision++;
		this.ignorePatterns = next;
		const allowed = (this.settings.syncAnywayFolders ?? []).map(cleanFolderPath);
		if (allowed.join("\n") !== this.syncAnywayFolders.join("\n")) this.ignorePatternsRevision++;
		this.syncAnywayFolders = allowed;
	}

	shouldIgnore(path: string): boolean {
		return this.isBuiltinIgnored(path) || this.isUserIgnored(path);
	}

	/** The machine-made folder `path` is or is in (machine-folders.ts). */
	machineFolder(path: string): MachineFolder | null {
		return machineFolderOf(path, (p) => this.hasFile(p), this.syncAnywayFolders);
	}

	private hasFile(path: string): boolean {
		return this.app.vault.getAbstractFileByPath(path) instanceof TFile;
	}

	/** A local file this device does not upload: ignored, or in a machine-made
	 *  folder and never synced. A synced one keeps syncing, so a folder that
	 *  turns machine-made later (a `Cargo.toml` appears next to `target`) never
	 *  reads as a delete. Only for deciding uploads and "local only" lists;
	 *  inbound rows and deletes ask `shouldIgnore`. */
	skipsUpload(path: string): boolean {
		if (this.shouldIgnore(path)) return true;
		const p = normalizePath(path);
		return this.machineFolder(p) !== null && !this.isTracked(p) && !this.owedUploads.has(p);
	}

	/** Paths a synced file was renamed to. An attachment move can fall back to
	 *  delete plus upload, and in a machine-made folder a skipped upload would
	 *  leave only the delete. Harmless once the path is tracked, so kept until a
	 *  vault switch. Saved with the gate journal (`exportGateJournal`). */
	private owedUploads = this.track(["vault", "destroy"], new Set<string>());

	/** Owed uploads no sweep would make after a restart. */
	private unsentOwedUploads(): string[] {
		return [...this.owedUploads].filter((p) => this.isUnsentOwedUpload(p));
	}

	/** Owed, not landed yet, and in a folder this device otherwise skips. */
	private isUnsentOwedUpload(p: string): boolean {
		return (
			this.owedUploads.has(p) &&
			!this.isTracked(p) &&
			this.machineFolder(p) !== null &&
			this.hasFile(p)
		);
	}

	/** `skipsUpload` for a live edit. Says once per folder that a note stays
	 *  local when only a nearby file, not the folder's name, made it skip:
	 *  people do keep notes in a `build` next to a project. */
	private holdsBackUpload(file: TAbstractFile): boolean {
		if (!this.skipsUpload(file.path)) return false;
		const held = this.shouldIgnore(file.path) ? null : this.machineFolder(file.path);
		if (
			held?.evidence &&
			file instanceof TFile &&
			!this.isBinaryFile(file) &&
			!this.files.has(file.path, "flushed") &&
			!this.heldFoldersTold.has(held.root)
		) {
			this.heldFoldersTold.add(held.root);
			new Notice(
				t(
					"Engram Sync: new notes in {folder} are not uploaded, because {file} shows that a tool made this folder. To sync them, choose Sync anyway in the Advanced settings.",
					{ folder: held.root, file: held.evidence },
				),
				10_000,
			);
		}
		return true;
	}

	private heldFoldersTold = this.track(["vault", "destroy"], new Set<string>());

	/** Those of `paths` that may become explicit folders on the server: not
	 *  ignored, not machine-made, and not holding only files that do not sync
	 *  (an unlisted dependency tree looks like that). A new file a plan cap
	 *  holds back counts as one that does not sync: it makes its folder itself
	 *  once it goes. `emptyOnly` also leaves out folders the server learns of
	 *  through their notes. */
	private uploadableFolders(
		paths: Iterable<string>,
		emptyOnly = false,
		folderAt: (path: string) => unknown = (p) => this.app.vault.getAbstractFileByPath(p),
	): string[] {
		const contents = folderContents(
			(f) =>
				this.isSyncable(f) &&
				!this.skipsUpload(f.path) &&
				!(this.isBinaryFile(f) ? this.folderHeld(f.path) : this.capHoldsNote(f.path)),
		);
		return [...paths].filter((p) => {
			if (this.shouldIgnore(p) || this.machineFolder(p)) return false;
			const folder = folderAt(p);
			if (!(folder instanceof TFolder)) return true;
			const holds = contents(folder);
			return holds === "empty" || (holds === "syncable" && !emptyOnly);
		});
	}

	/** Hardcoded ignores, always enforced: the vault config dir, VCS and trash
	 *  dirs in any case or Unicode form, and paths no filesystem should get
	 *  (inbound-path-guard.ts, the same rule every inbound disk write checks). */
	private isBuiltinIgnored(path: string): boolean {
		return path !== "" && ignoredPathProblem(path, this.app.vault.configDir) !== null;
	}

	/** True when server data for `path` must not be written as a file here:
	 *  a built-in ignore, or a file type the plugin does not sync. Logged, as
	 *  the server should never send one. */
	private refusesInboundFile(path: string, problemOf = inboundFileProblem): boolean {
		const problem = problemOf(path, this.app.vault.configDir);
		if (!problem) return false;
		rlog().warn("pull", `Skipped an inbound file (${problem}): ${noteRef(path)}`);
		return true;
	}

	/** Backstop at every disk write of server data: throws for a path the
	 *  callers' checks should already have skipped. */
	private assertInboundPath(path: string, kind: "file" | "folder"): void {
		const configDir = this.app.vault.configDir;
		const problem =
			kind === "file"
				? inboundFileProblem(path, configDir)
				: inboundPathProblem(path, configDir);
		if (problem) throw new UnsafeInboundPathError(problem);
	}

	/** The user's own ignores: per-file (Sync Center) and the pattern list. */
	private isUserIgnored(path: string): boolean {
		if (this.ignoredFiles.has(path)) return true;
		return this.ignorePatterns.some((pattern) => {
			if (pattern.endsWith("/")) {
				return path.startsWith(pattern) || path.includes(`/${pattern}`);
			}
			return path === pattern || path.endsWith(`/${pattern}`);
		});
	}

	/** Monotonic revision of the user's ignore config: moves on every real
	 *  change and never comes back, so a list changed and changed back (the
	 *  textarea saves per keystroke) still reads as changed. A destructive pass
	 *  requires it unchanged from the snapshot to each delete. */
	ignoreRevision(): number {
		return this.ignorePatternsRevision + this.ignoredFiles.revision;
	}

	/** A path the plan reports in `ignoredCount`: hidden by the USER's ignores.
	 *  Built-ins are hidden too but never counted (they are not the user's
	 *  choice, and configDir alone would dwarf every other number). */
	private isCountedIgnore(path: string): boolean {
		return !this.isBuiltinIgnored(path) && this.isUserIgnored(path);
	}

	isMarkdown(file: TAbstractFile): boolean {
		return file instanceof TFile && file.extension === "md";
	}

	/** Seed a just-created note's body under `effectiveId` — THE one
	 *  implementation (#1409 consolidation).
	 *
	 *  This ran twice: once in `applyCrdtCreateAck` (durable-queue create) and
	 *  once inline in `pushFile` (live create). The two were identical down to
	 *  the drift-merge ordering, and `applyCrdtCreateAck`'s docstring promised
	 *  it "mirrors pushFile's seeded-gated local apply exactly, guard-for-guard"
	 *  — a contract nothing enforced. #1130 is already logged as "duplicated
	 *  gates silently diverging"; this is the same lesson, and every fix to this
	 *  logic had to be made in both copies or silently apply to half the creates.
	 *
	 *  Two routes, mutually exclusive:
	 *
	 *  FAST — the server confirmed our genesis frame landed against an EMPTY row
	 *  (`seeded`), it answered under the id we asked for (`sameId`), and this
	 *  device's doc has no lineage either. Applying the exact accepted bytes with
	 *  PROVIDER origin neither re-broadcasts nor opens a room, and leaves this
	 *  device on the server's lineage instead of minting a second one that Yjs
	 *  would later union into a doubled body (#846).
	 *
	 *  SLOW — anything else. `routeModify` diffs live disk onto whatever lineage
	 *  exists, which is correct when the doc already has history (H1):
	 *  `applyLocalEdit`'s `lca` makes it a minimal diff, not a rival lineage.
	 *
	 *  `hasAnyHistory`, never `hasHistory` (round-2 review): the latter is
	 *  body-only, so a frontmatter-only note with an empty body reported false,
	 *  passed the guard, and had its ORDER_KEY array doubled exactly the way H1
	 *  doubled bodies. A raw applyUpdate is a concurrent insert into EVERY shared
	 *  type the frame touches. Unknown (older test fakes) fails CLOSED.
	 *
	 *  M1 drift: `genesisContent` was frozen before the create round-trip.
	 *  Anything that wrote to disk in that window (an importer's second pass,
	 *  Obsidian Sync, git pull, Templater) is reverted by the flush the apply
	 *  triggers, so disk is captured BEFORE it and merged back after. No
	 *  `reread` callback on that merge — re-reading would read the just-reverted
	 *  disk and silently discard the drift, which is the bug this guards.
	 *
	 *  Returns what the manager CONSUMED (the echo baseline for
	 *  `adoptCreateAck`), or null if nothing transmitted. */
	/** Pull the server's own lineage for `noteId` and adopt it, room-free
	 *  (#1467). Applying is a monotonic merge, so this can only converge us
	 *  toward the server — it never discards local history. Returns the
	 *  projected text, or null when the read is unavailable (old backend, rate
	 *  limit, dropped socket) and the caller must decide how to defer.
	 *
	 *  ONE implementation on purpose: both callers below reach it from a state
	 *  where re-sending the body would mint a rival lineage, and a second copy
	 *  is how the first one drifted (#476). */
	private async adoptServerLineage(
		noteId: string,
		path: string,
		/** The note's file, to report what the apply's flush left on it. */
		file?: TFile,
		/** The local doc was just dropped for a newer lineage generation
		 *  (`adoptResetLineage`): read the server's bytes with `adopt: true`. */
		{ adopt = false }: { adopt?: boolean } = {},
	): Promise<string | null> {
		// Capture the registry BEFORE the await. `setCrdtPorts` reassigns
		// `this.crdt` on a vault change, so re-reading it after the round trip
		// can apply the OLD vault's Yjs bytes into the NEW vault's registry under
		// the same note_id — and note_ids are unique only WITHIN a vault, which
		// is the very cross-vault identity bug this branch exists to close
		// (#1409 review). Comparing identity afterwards turns a silent
		// cross-vault write into a refusal.
		const crdt = this.crdt;
		if (!crdt) return null;

		const state = await this.readServerDocState(noteId, path, { adopt });
		if (state === null) return null;

		if (this.crdt !== crdt) {
			rlog().warn(
				"crdt",
				`create: vault changed while reading server state for ${noteRef(path)} — ` +
					`discarding the reply rather than applying it to the new vault`,
			);
			return null;
		}

		// A refused apply (note deleted, doc destroyed mid-hydration) is NOT an
		// adopt. Reporting it as one is the doubling: the caller falls through and
		// diffs the body into a doc that never received the server's lineage, and
		// `applyLocalEdit` reads that as history-less and mints a rival.
		if (!(await crdt.applyRemoteUpdate(noteId, fromB64(state.b64), state.gen))) {
			rlog().warn(
				"crdt",
				`create: server state for ${noteRef(path)} was refused by the registry ` +
					`(note removed or doc destroyed) — not an adopt`,
			);
			return null;
		}
		rlog().info("crdt", `create: adopted server lineage for ${noteRef(path)}`);
		return (await this.flushedProjection(crdt, noteId, file)).onDisk;
	}

	// --- Lineage recovery hooks (src/crdt/lineage-recovery.ts) -----------------

	/** Put an un-pushed disk edit into the note's doc before server state
	 *  replaces the file: `captureDiskDriftBeforeRemote` by note id. The
	 *  registry asks this before EVERY remote merge (`MergeGuard`: a
	 *  fan-out, a room frame, a room-free state read), and lineage recovery
	 *  before its rebase. Not for an open note (the editor already forwards
	 *  every keystroke) nor a doc that never held anything (`resolveDriftOnLoad`
	 *  owns that first load); one with only frontmatter, or emptied since, does
	 *  count. False: do not write. */
	async captureDiskDrift(noteId: string): Promise<boolean> {
		const path = this.noteIdMap?.pathForId(noteId);
		if (!path || !this.crdt || this.isLiveBound(normalizePath(path))) return true;
		if (typeof this.crdt.hadHistory === "function" && !(await this.crdt.hadHistory(noteId)))
			return true;
		return this.captureDiskDriftBeforeRemote(path, noteId);
	}

	/** Just before the old doc is dropped: the server now holds `text` (the
	 *  doc's text it merged, or a conflict copy holds it). If disk still holds
	 *  it, record disk as synced, so the adopt's first-load write replaces it
	 *  with the server's projection instead of treating it as held local input
	 *  (`resolveDriftOnLoad`). Disk that moved since stays protected. */
	async prepareLineageReset(noteId: string, text: string): Promise<void> {
		const path = this.noteIdMap?.pathForId(noteId);
		if (!path) return;
		const normalized = normalizePath(path);
		const file = this.app.vault.getAbstractFileByPath(normalized);
		if (!(file instanceof TFile)) return;
		let disk: string;
		try {
			disk = await this.app.vault.cachedRead(file);
		} catch {
			return;
		}
		if (disk === text || sameNoteMeaning(disk, text)) {
			this.recordCrdtBaseline(normalized, disk, { mergeBase: false });
		}
	}

	/** `crdt_doc_state` with `adopt: true`: the server's bytes whatever their
	 *  generation, for a recovery deciding whether to keep a conflict copy. */
	async readLineageAdoptState(
		noteId: string,
		gen: number,
	): Promise<{ b64: string; head: string; gen?: number }> {
		const fetchState = this.crdtDocState;
		if (!fetchState) throw new Error("crdt_doc_state unavailable");
		return fetchState(noteId, gen, true);
	}

	/** The old-lineage doc was dropped and an empty doc of generation `gen`
	 *  stands in its place. Drop the note's queued delivery nudge (its ops
	 *  were in the doc the rebase carried), then adopt the server's state
	 *  through the one adopt path, which writes disk. If the read fails the
	 *  empty doc's load gate holds local input until `loadServerState` fills
	 *  it, exactly as for a note this device never loaded. */
	async adoptResetLineage(noteId: string, gen: number): Promise<void> {
		const path = this.noteIdMap?.pathForId(noteId);
		if (!path) return;
		const queued = this.queue.get(path, this.settings.vaultId ?? undefined);
		if (queued?.crdt && queued.noteId === noteId) await this.queue.dequeue(queued);
		const normalized = normalizePath(path);
		const found = this.app.vault.getAbstractFileByPath(normalized);
		const file = found instanceof TFile ? found : undefined;
		const adopted = await this.adoptServerLineage(noteId, normalized, file, { adopt: true });
		if (adopted === null) {
			rlog().warn(
				"crdt",
				`lineage: adopt of gen ${gen} for ${noteRef(normalized)} deferred to the load gate`,
			);
		}
	}

	/** THE guarded write of a note's doc after a merge, and the only place one
	 *  records a baseline: the registry write-back (via `writeIfDiskStill`) and
	 *  both create-time merges use it.
	 *
	 *  Disk is re-read right before the write. If it no longer holds
	 *  `expectedDisk` (the text the merge read; an edit landed while the merge
	 *  ran), nothing is written: the doc must never overwrite typing it never
	 *  saw. That edit's own modify ingests it, merging from what the caller
	 *  records. Otherwise `writeCrdtNote` writes and records the baseline only
	 *  once the write lands, from the bytes it wrote (disk's frontmatter bytes
	 *  kept when they mean the same), and returns them. Null when nothing was
	 *  written (disk moved, unreadable, or the write failed, logged there); no
	 *  baseline is recorded then, and the caller records `expectedDisk`, what
	 *  disk still holds, never the merged text. */
	async writeNoteIfDiskStill(
		normalized: string,
		expectedDisk: string,
		text: string,
		/** The note's file when the caller holds it; else resolved here. */
		file?: TFile,
		/** The note's id when the caller holds it (a create, before the map). */
		noteId: string | null | undefined = this.noteIdMap?.get(normalized),
	): Promise<string | null> {
		const found = file ? null : this.app.vault.getAbstractFileByPath(normalized);
		const target = file ?? (found instanceof TFile ? found : null);
		if (!target) return null;
		let now: string;
		try {
			now = await this.app.vault.cachedRead(target);
		} catch {
			return null;
		}
		if (now !== expectedDisk) {
			rlog().info(
				"crdt",
				`merge write skipped: ${noteRef(normalized)} changed on disk during the merge`,
			);
			return null;
		}
		// Properties still being typed are in the file only: it stays as it is,
		// or its text goes into a copy when the doc has news for it (#849).
		const raws = noteId ? this.crdt?.rawProperties?.(noteId) : undefined;
		if (!this.isCanvasPath(normalized) && holdsRefusedProperties(text, now, raws)) {
			if (noteId && this.crdt?.lacksOnlyRefused?.(noteId, now)) return null;
			try {
				await this.keepHeldText(normalized, now);
			} catch (e) {
				this.reportCopyFailed(normalized, e);
				return null;
			}
		}
		const written = await this.writeCrdtNote(
			normalized,
			text,
			undefined,
			undefined,
			expectedDisk,
			noteId ?? undefined,
		);
		if (written !== null && noteId) this.crdt?.markWritten?.(noteId);
		return written;
	}

	/** After an apply or a merge the doc may hold text disk lacks (its flush
	 *  failed or was refused, or nothing wrote it): make disk hold the doc
	 *  through the one guarded write, and return the baseline, which is what
	 *  disk holds afterwards. `expectedDisk` is disk as last read; if the write
	 *  does not land (disk moved, failed), the baseline is that, never the
	 *  doc's text. A baseline without the write is the #2480 revert. */
	private async baselineFromDisk(
		normalized: string,
		file: TFile,
		noteId: string,
		expectedDisk: string,
		docText: string,
	): Promise<string> {
		const written = await this.writeNoteIfDiskStill(
			normalized,
			expectedDisk,
			docText,
			file,
			noteId,
		);
		return written ?? expectedDisk;
	}

	/** `noteId`'s doc and its file after an apply (which awaits its flush):
	 *  `onDisk` is what the file holds now, read, not predicted. A baseline
	 *  stamped after an apply must be `onDisk`, never the bare projection: on
	 *  a note whose YAML the codec re-serialises, that is a baseline no file
	 *  holds, and the next catch-up drift-copies the note (Engram#1928 class,
	 *  backend e2e test_101). When the flush was refused or nudged instead,
	 *  the projection is text disk never got, and stamping it is the #2480
	 *  revert. A merge's "expected doc" is `projection`. */
	private async flushedProjection(
		crdt: { projectedText(noteId: string): Promise<string> },
		noteId: string,
		file: TFile | undefined,
	): Promise<{ projection: string; onDisk: string }> {
		const projected = await crdt.projectedText(noteId);
		let disk: string | null = null;
		try {
			disk = file ? await this.app.vault.cachedRead(file) : null;
		} catch {
			// unreadable: the projection is all we know
		}
		return { projection: projected, onDisk: disk ?? projected };
	}

	/** Merge `disk`, edited from `base` (the body this device's create sent),
	 *  onto the doc, which projects `current`. Null when nothing was merged:
	 *  the edits overlap (or the doc moved under us), and disk is kept as a
	 *  conflict copy instead, so neither side is lost. */
	private async mergeOwnCreateDrift(
		noteId: string,
		normalized: string,
		base: string,
		current: string,
		disk: string,
	): Promise<string | null> {
		const crdt = this.crdt;
		if (!crdt) return null;
		// The doc projects through the frontmatter codec, which can re-emit what
		// the create sent differently; a raw base would read that as an edit.
		const canonical = crdt.canonicalText?.(base) ?? base;
		const merged = await crdt.mergeLocalEditFromBase(noteId, canonical, current, disk);
		if (merged !== null) return merged;
		const copy = await this.writeDriftConflictCopy(normalized, disk);
		rlog().info(
			"conflict",
			`create: an edit made during the create overlaps a remote one → keep-both | ` +
				`original=${noteRef(normalized)} copy=${noteRef(copy)}`,
		);
		return null;
	}

	/** Give the note up to the server's lineage: transmit nothing now, and record
	 *  disk as the baseline so nothing transmits it LATER either.
	 *
	 *  The baseline is the load-bearing half. Both callers reach here holding a
	 *  history-less Y.Doc and a server that has content, and returning a bare
	 *  null leaves exactly that state on the floor: `adoptCreateAck` stamps no
	 *  baseline when nothing was consumed, so `isUnchangedSynced` reads false,
	 *  so the note's very next cold write takes `applyLocalEdit`'s `lca: false`
	 *  branch and seeds the whole body into the empty doc — minting the rival
	 *  lineage this defer exists to avoid. The defer bought one write's delay,
	 *  not safety (#1409 review).
	 *
	 *  Stamping disk arms the adopt-first gate the registry already has
	 *  (provider-registry `applyLocalEdit`: history-less + unchanged-synced =>
	 *  "consumed, nothing to push"), which holds the empty doc open until a
	 *  handshake or catch-up fills it from the server. It also makes
	 *  `needsColdReconcile` false, which is the same answer for the same
	 *  reason: reconciling from disk IS the rival mint.
	 *
	 *  The hash is a claim about what may be re-encoded locally, not a claim
	 *  that the server holds these exact bytes — under `occupied` it holds
	 *  different ones, and the catch-up pull is what settles that.
	 *
	 *  `sent`: the body the server stored from us. Null when it holds someone
	 *  else's: a new file of ours then gets no baseline, or the server's text,
	 *  once it can be read, would replace it as if it had been synced (#804). The
	 *  load gate holds the empty doc open for that case (`awaitsServerState`).
	 *
	 *  Nor does an edit of a file the server sent us, for the same reason: a
	 *  board that arrived with no ops goes out as a create on its first save, and
	 *  its old hash is the only record that disk holds unsent text.
	 *
	 *  The same goes for an edit of a note renamed here, this session or (the row's
	 *  `relocating`, not cleared yet) an earlier one: its old hash is the only
	 *  record that disk holds unsent text, and stamping over it lost the edit
	 *  (#825). The load gate holds that one instead, and loads the server's text
	 *  now and on every rejoin (`loadServerState`).
	 *
	 *  An unreadable disk leaves the baseline alone: a WRONG hash would suppress
	 *  a real push forever, which is worse than the re-arm it would prevent.
	 *  Always returns null — the "nothing transmitted" contract. */
	private async deferToServerLineage(
		noteId: string,
		normalized: string,
		file: TFile,
		sent: string | null,
		why: string,
	): Promise<null> {
		try {
			const disk = await this.app.vault.cachedRead(file);
			if (
				(sent === null ||
					this.syncState.get(normalized)?.relocating ||
					this.pendingLocalMoves.get(noteId)?.path === normalized) &&
				this.needsColdReconcile(normalized, disk)
			) {
				void this.loadServerState(noteId);
			} else if (sent !== null || !this.isUnsyncedNewFile(normalized)) {
				this.recordCrdtBaseline(normalized, sent ?? disk, { mergeBase: false });
			}
		} catch (e) {
			rlog().warn(
				"crdt",
				`create: deferring ${noteRef(normalized)} but its disk content is unreadable ` +
					`(${errMsg(e, normalized)}) — the next cold write may re-encode it`,
			);
		}
		rlog().warn(
			"crdt",
			`create: ${why} for ${noteRef(normalized)} — deferring to catch-up rather than ` +
				`re-sending the body`,
		);
		return null;
	}

	/** How many consecutive unsupported-looking replies disable a room-free
	 *  frame. ONE is too few: a modern backend produces the identical signal
	 *  whenever the channel dies (phx_error does not reject pending replies, so
	 *  a crash surfaces as a timeout), and under the bulk-import load this
	 *  feature exists for, a single slow reply is entirely reachable. */
	private static readonly FRAME_UNSUPPORTED_LATCH = 2;

	/** Score one reply against `frame`'s capability latch; true when THIS reply
	 *  latched it off. Two signals count, and neither is proof on its own:
	 *
	 *  - a TIMEOUT means the server never answered at all, which is what an
	 *    older backend does with an unknown event — but a crashing channel looks
	 *    identical from here.
	 *  - `bad_frame` is the reply `CrdtChannel`'s catch-all `handle_in/3` gives
	 *    INSTANTLY, and it is the likelier shape: latching on timeouts alone
	 *    meant the latch never engaged against such a server, so every note paid
	 *    a wasted round trip and an extra `:handshake` rate token, on the very
	 *    lane whose starvation the 2026-07-07 incident was about. It is not
	 *    exclusive to an old backend either — the same catch-all answers a
	 *    malformed payload on a frame the server DOES implement.
	 *
	 *  Repeated strikes are what make the ambiguity tolerable. A STRUCTURED
	 *  reject (rate_limited, note_not_found, doc_update_failed) is a real answer
	 *  from a server that implements the frame and must never latch.
	 *
	 *  ONE predicate for both frames on purpose: it shipped on the write frame
	 *  alone and left the read — the higher-volume caller — matching timeouts
	 *  only, so against a backend predating both, the write latched off after
	 *  two strikes while the read probed every cold note forever. */
	private strikeFrame(frame: string, detail: string): boolean {
		if (!/timeout/i.test(detail) && !/bad_frame/i.test(detail)) return false;
		const strikes = (this.frameStrikes.get(frame) ?? 0) + 1;
		this.frameStrikes.set(frame, strikes);
		if (strikes < SyncEngine.FRAME_UNSUPPORTED_LATCH) return false;
		// Already latched by a concurrent failure: one backoff step per window.
		if (this.frameLatched(frame)) return false;
		const latches = (this.unsupportedFrames.get(frame)?.latches ?? 0) + 1;
		const until =
			this.time.now() + expBackoff(FRAME_LATCH_BASE_MS, latches - 1, FRAME_LATCH_MAX_MS);
		this.unsupportedFrames.set(frame, { until, latches });
		return true;
	}

	/** The ONE place `crdt_doc_state` is called.
	 *
	 *  Both callers route through here so the capability latch is checked AND
	 *  set in the same place. Previously only `adoptServerLineage` consulted it,
	 *  while `convergeColdNoteRoomFree` — the HIGHER-volume caller — neither
	 *  checked nor set it, so the very pathology the latch was written for
	 *  (~1.5s to ~2min per note against an older backend) ran undiminished on
	 *  the other path.
	 *
	 *  Returns null when the read is unavailable; the caller decides how to
	 *  degrade, because the two callers degrade differently. */
	private async readServerDocState(
		noteId: string,
		path: string,
		{
			honorLatch = true,
			strike = true,
			adopt = false,
		}: { honorLatch?: boolean; strike?: boolean; adopt?: boolean } = {},
	): Promise<{ b64: string; head: string; gen: number } | null> {
		const fetchState = this.crdtDocState;
		if (!fetchState || (honorLatch && this.frameLatched(DOC_STATE_FRAME))) return null;

		try {
			// The generation of the doc the bytes are for, read BEFORE the
			// request: the reply must be of exactly this generation (#958).
			const gen = (await this.crdt?.generation?.(noteId)) ?? 0;
			const reply = await fetchState(noteId, gen, adopt);
			const state = { ...reply, gen: reply.gen ?? 0 };
			if (state.gen !== gen) {
				// Only an adopt asks for another generation's bytes, and it asks
				// right after the reset that set `gen`. Another one (compacted
				// again, or a restored server): recover again rather than apply.
				this.crdt?.noteLineageMismatch?.(noteId, state.gen);
				rlog().info(
					"crdt",
					`crdt_doc_state for ${noteRef(path)} is gen ${state.gen}, doc is gen ${gen}: not applied`,
				);
				return null;
			}
			// A success proves the frame is supported — clear any partial strike
			// count so one slow reply mid-import cannot accumulate toward a latch
			// across an otherwise healthy session.
			this.frameStrikes.delete(DOC_STATE_FRAME);
			this.unsupportedFrames.delete(DOC_STATE_FRAME);
			return state;
		} catch (e) {
			const detail = errMsg(e, path);

			// The log states the OBSERVATION, not a diagnosis: an old backend and
			// a crashing channel are indistinguishable from here.
			if (strike && this.strikeFrame(DOC_STATE_FRAME, detail)) {
				rlog().warn(
					"crdt",
					`crdt_doc_state unsupported ${SyncEngine.FRAME_UNSUPPORTED_LATCH}x, pausing ` +
						`room-free doc reads, then probing again. Either the backend predates the frame ` +
						`or the channel is crashing; both look like this from the client.`,
				);
			}

			rlog().warn("crdt", `crdt_doc_state failed for ${noteRef(path)}: ${detail}`);
			return null;
		}
	}

	/** Deliver this device's pending ops for ONE queued note without allocating
	 *  a server room (#1493) — the send-side twin of `convergeColdNoteRoomFree`.
	 *
	 *  The path it replaces is `socketConverge` -> `fireCrdtReHandshake`: reset +
	 *  enroll fires a STEP1, the server answers `[STEP2, server-STEP1]`, and the
	 *  client's reply to that second step carries the pending ops. That works,
	 *  and every one of those STEP1s routes through the backend's `ensure_room`,
	 *  so a durable-queue drain over a large vault asks for a room per note. Prod
	 *  measured 314 resident against a cap of 64 on a 1.4k-note sync.
	 *
	 *  `crdt_doc_update` carries the same ops as a plain Yjs update and the
	 *  server merges it into a doc owned by a short-lived applier, so no room is
	 *  left behind. Without a handshake the server never advertises its state
	 *  vector, so the base is the vector of the last ACKED delivery
	 *  (`deliveredStateVector`), a proven lower bound. With none known it sends
	 *  the FULL state: a Yjs merge of full state is idempotent, larger on the
	 *  wire, never wrong.
	 *
	 *  Unlike the READ twin this needs NO `hasUndeliveredOps` precondition. That
	 *  gate exists because `crdt_doc_state` cannot carry anything upward; this
	 *  frame is the upward direction, so holding local work is the reason to use
	 *  it, not a reason to refuse.
	 *
	 *  Returns true only when the server ACKED the write — that ack is what
	 *  licenses the dequeue, exactly as an inbound frame licenses it on the room
	 *  path. ANY failure returns false and the caller re-handshakes; the room is
	 *  always CORRECT, just more expensive. */
	private async deliverQueuedOpsRoomFree(entry: {
		path: string;
		noteId?: string;
	}): Promise<boolean> {
		const noteId = entry.noteId;
		const send = this.crdtDocUpdate;
		if (!noteId || !send || this.frameLatched(DOC_UPDATE_FRAME)) return false;
		// Capture the registry BEFORE the encode and refuse if it was swapped
		// underneath — the same fence `adoptServerLineage` takes, and it matters
		// MORE here for the reason `setCrdtPorts` gives: this is a WRITE.
		//
		// Every reassignment routes through the single `setCrdtPorts` site, so
		// one identity comparison covers all of them. What they are:
		//
		// - A VAULT / IDENTITY CHANGE, the dangerous one. The port's own guard
		//   cannot catch it because both sides of its comparison (channel vault,
		//   settings vault) read LIVE at call time, so once the switch completes
		//   they agree again and vault A's Yjs bytes land in vault B's note of
		//   the same id. note_ids are unique only WITHIN a vault.
		//
		// - A REFUSED JOIN, which unwires the docs (`setCrdtRefused` in main.ts).
		//
		// NOT a socket drop. That deliberately RETAINS the
		// manager so edits keep accumulating in the Y.Doc and IndexedDB, and the
		// reconnect handshake carries them up. The fence must not fire there,
		// and does not, because `this.crdt` is untouched.
		const crdt = this.crdt;
		if (typeof crdt?.encodeStateAsUpdate !== "function") return false;

		let frame: string;
		let receipt: Uint8Array | undefined;
		let gen: number;
		try {
			// The generation BEFORE the bytes: a reset between the two then sends
			// new bytes under the old generation, which the server refuses,
			// never old bytes under the new one (#958).
			gen = (await crdt.generation?.(noteId)) ?? 0;
			// BEFORE the state, not after — see `encodeDeliveryReceipt`. An edit
			// landing between the two then makes the receipt under-claim (one
			// wasted room) instead of covering an op that never went.
			receipt = await crdt.encodeDeliveryReceipt?.(noteId);
			// Only what the server can lack: a diff against the last acked
			// delivery, the full state when none is known. Read BEFORE the
			// receipt above is recorded, so it is the PREVIOUS ack's base.
			// Only to a server that refuses a diff it cannot apply: an older one
			// acks it as pending structs and the edit never lands.
			const base = this.crdtDocUpdateDiffs()
				? crdt.deliveredStateVector?.(noteId)
				: undefined;
			const state = await crdt.encodeStateAsUpdate(noteId, base);
			if (this.crdt !== crdt) return false;
			if (((await crdt.generation?.(noteId)) ?? 0) !== gen) return false;
			// A doc's full state carries its history and tombstones, so it can
			// dwarf the note's text. Same budget the genesis frame is held to
			// rather than putting an unbounded frame on an 8 MB socket — an
			// oversized note still delivers, it just pays for a room to do it.
			if (state.byteLength > MAX_CRDT_NOTE_BYTES) {
				rlog().anomaly("crdt", "roomfree_state_over_cap");
				return false;
			}
			// AN EMPTY DOC IS NOT A DELIVERY. A no-op update is acked happily, and
			// the ack is what dequeues the entry, so the queued edit would be
			// dropped as "delivered" having moved nothing. The handshake this
			// replaces would additionally have PULLED the server's copy, so the
			// fallback is strictly better here, not merely equivalent.
			//
			// The reachable cause is a note whose doc was never persisted:
			// `ensureEntrySync` MINTS an empty `Y.Doc` on a cache miss, which is
			// what a queue entry restored from `data.json` finds when IndexedDB
			// does not have its doc (a second machine, a cleared cache, storage
			// eviction). Not the other candidates — a destroyed doc throws out of
			// `assertAlive` into the catch below, an evicted one rehydrates from
			// IndexedDB, and `entry()` awaits `whenSynced`, so a half-finished
			// replay is not observable from here.
			//
			// Counter, not a log line: the trigger is a whole restored queue at
			// once, and one remote warn per note would flood the drain this
			// feature exists to make cheap. Same call the sibling caps make.
			// A full state only: a DIFF is 2 bytes whenever the server already
			// holds everything, and that is a delivered note.
			if (!base && state.byteLength <= EMPTY_YJS_UPDATE_BYTES) {
				rlog().anomaly("crdt", "roomfree_state_empty");
				return false;
			}
			frame = encodeUpdateFrame(state);
		} catch (e) {
			// Doc destroyed mid-encode, or an IndexedDB fault. The room path
			// re-resolves the doc itself, so let it try.
			devLog().log(
				"crdt",
				`room-free delivery: encode failed for ${entry.path} — ${errMsg(e)}`,
			);
			return false;
		}

		try {
			await send(noteId, frame, await docUpdateId(frame), gen);
			this.frameStrikes.delete(DOC_UPDATE_FRAME);
			this.unsupportedFrames.delete(DOC_UPDATE_FRAME);
			// THE receipt (#1493). The ack proves the server holds everything the
			// receipt described — a SNAPSHOT, not a state vector, because a vector
			// cannot see deletions and the first attempt at this stranded them.
			// That is the one fact `synced` could not express for this
			// path — so without it the note reads as undelivered forever, refuses
			// the room-free READ on the next catch-up, and asks for the room this
			// frame just avoided. A drain of 1.4k notes took 0 rooms going up and
			// 1.4k coming back.
			if (receipt) crdt.markDelivered?.(noteId, receipt);
			// NOT `markSynced` here, however tempting. It does not set the
			// provider's `synced` flag; it fires `onSynced` ->
			// `commitCrdtConvergence`, which COMMITS a staged catch-up episode —
			// recording the note converged at a serverHash whose content was
			// never applied, after which every later catch-up compares equal
			// hashes and skips it. That is the deaf-note class, and it turned two
			// fan-out e2e tests red when tried. `convergeColdNoteRoomFree` may
			// call it because it APPLIED the server's state first; this path only
			// sent its own.
			//
			// `markDelivered` above IS that primitive: it records the upward half
			// WITHOUT the convergence commit, which is what lets the next catch-up
			// skip the room. It is deliberately not the same flag; see
			// `hasCurrentDeliveryReceipt`, which the room-free read consults, and
			// the delete keep-both gate only together with "disk equals the doc".
			return true;
		} catch (e) {
			// Any refusal may mean the server lacks the base (`note_not_found`, a
			// reset doc), and a diff against a base it lacks pends there unseen.
			crdt.clearDelivered?.(noteId);
			this.noteDocUpdateFailure(e, entry.path);
			return false;
		}
	}

	/** Re-send, room-free, every idle doc whose state the server never acked.
	 *
	 *  Delivery is proven only by an ACK, never by a send (Relay's serverSync
	 *  mark; ours is the persisted acked snapshot). A live `crdt_msg` has no
	 *  ack, so one sent on a half-dead socket (an iOS resume runs the debounced
	 *  push before the channel's probe finds the socket dead) was gone, while
	 *  the echo baseline already said disk was synced: the sweep skipped it,
	 *  catch-up saw nothing newer on the server, and the edit never left this
	 *  device. Called on every crdt join (via `selfHealSweep`). The acked
	 *  `crdt_doc_update` is idempotent and advances the mark, so a doc is
	 *  re-sent until one lands and never after.
	 *
	 *  Skips a note whose create is unacked (its create carries the body) and
	 *  an open note (the rejoin re-handshake delivers it). One at a time and
	 *  room-free, so it costs a frame per unacked doc; only a failed write
	 *  falls back to the heal pool's room. */
	/** Where the next `redeliverUnackedDocs` batch starts in its eligible list. */
	private redeliverCursor = 0;
	/** The last sweep that sent and delivered nothing (every write failed, as
	 *  when the socket died under it): when, and which docs it found. */
	private lastFruitlessRedeliver: { at: number; ids: Set<string> } | null = null;
	/** The re-send a cooldown skip deferred to its end. Sweeps run on a join,
	 *  so without it a skip on the join that then stays up never re-sends. */
	private redeliverRetryTimer: number | null = null;

	private clearRedeliverRetry(): void {
		if (this.redeliverRetryTimer === null) return;
		this.time.clearTimeout(this.redeliverRetryTimer);
		this.redeliverRetryTimer = null;
	}

	private async redeliverUnackedDocs(): Promise<void> {
		// A latched `crdt_doc_update` is a server that refuses the frame, not a
		// failed write: a room per doc is the surge the latch exists to stop, and
		// the heal pool's own paths cover the notes that matter.
		if (this.frameLatched(DOC_UPDATE_FRAME)) return;
		// Skips first, THEN the bound: docs this sweep never sends (create not
		// acked, live-bound, no path) must not fill the slots and starve the rest.
		const eligible = (this.crdt?.unackedDocIds?.() ?? []).flatMap((noteId) => {
			const path = this.noteIdMap?.pathForId(noteId);
			if (!this.hasServerNote(noteId) || !path || this.isLiveBound(normalizePath(path))) {
				return [];
			}
			return [{ noteId, path }];
		});
		// Reconnect churn: the last sweep delivered nothing and nothing new is
		// unacked since, so re-sending now would only repeat it into a socket
		// that keeps dying. Wait out the cooldown; a new unacked doc ends it.
		const last = this.lastFruitlessRedeliver;
		if (
			last &&
			this.time.now() - last.at < REDELIVER_RETRY_COOLDOWN_MS &&
			eligible.every(({ noteId }) => last.ids.has(noteId))
		) {
			// Deferred, never dropped: re-run when the cooldown ends.
			if (this.redeliverRetryTimer === null) {
				this.redeliverRetryTimer = this.time.setTimeout(
					() => {
						this.redeliverRetryTimer = null;
						if (this.selfHealBlocked()) return;
						this.redeliverUnackedDocs().catch((e) => {
							rlog().warn("crdt", `deferred re-send failed: ${errMsg(e)}`);
						});
					},
					last.at + REDELIVER_RETRY_COOLDOWN_MS - this.time.now(),
				);
			}
			return;
		}
		this.clearRedeliverRetry();
		// Bounded per sweep: a doc with NO stored ack (every doc on the first
		// join after an upgrade) reads as unacked and is re-sent in full. Each
		// ack shrinks the set; a rotating cursor means docs that send but never
		// get acked do not pin the head of the list.
		const start = eligible.length > 0 ? this.redeliverCursor % eligible.length : 0;
		const batch = [...eligible.slice(start), ...eligible.slice(0, start)].slice(
			0,
			REDELIVER_PER_SWEEP,
		);
		this.redeliverCursor = start + batch.length;
		let delivered = 0;
		let rooms = 0;
		for (const { noteId, path } of batch) {
			if (await this.deliverQueuedOpsRoomFree({ path, noteId })) delivered++;
			// A real failure (encode, oversized, rejected write): the room is
			// always correct, just dearer. A frame that latched during this very
			// sweep ends it; otherwise only a few rooms per sweep (the pooled
			// re-handshake, #644, caps idle heal rooms), the rest wait for the next.
			else if (this.frameLatched(DOC_UPDATE_FRAME)) break;
			else if (rooms < REDELIVER_ROOMS_PER_SWEEP) {
				rooms++;
				this.socketConverge(normalizePath(path), noteId, "redeliver");
			}
		}
		this.lastFruitlessRedeliver =
			batch.length > 0 && delivered === 0
				? { at: this.time.now(), ids: new Set(eligible.map((e) => e.noteId)) }
				: null;
		if (delivered > 0) rlog().anomaly("crdt", "rejoin_redeliver", { docs: delivered });
	}

	/** Log + strike accounting for a failed `crdt_doc_update`, mirroring the
	 *  same two steps in `readServerDocState`. Which replies count toward the
	 *  latch is `strikeFrame`'s call, not this function's — that is the point of
	 *  the shared predicate. Without a latch, a backend predating the frame
	 *  makes every queued note pay a round trip before falling back, a slower
	 *  drain than not having the feature at all. */
	private noteDocUpdateFailure(e: unknown, path: string): void {
		const detail = errMsg(e, path);

		if (this.strikeFrame(DOC_UPDATE_FRAME, detail)) {
			rlog().warn(
				"crdt",
				`crdt_doc_update unsupported ${SyncEngine.FRAME_UNSUPPORTED_LATCH}x, pausing ` +
					`room-free queue delivery, then probing again; the room handshake covers it meanwhile.`,
			);
		}

		rlog().warn("queue", `Room-free delivery failed for ${noteRef(path)}: ${detail}`);
	}

	private async seedBodyAfterCreate(opts: {
		effectiveId: string;
		normalized: string;
		file: TFile;
		seeded: boolean;
		/** What the server did with our genesis frame.
		 *
		 *  `null` = the backend predates the field (#476). It does NOT mean "no
		 *  frame was sent": a bodyless create still gets a real outcome, because
		 *  the server reconciles its `:absent` seed result against the ROW before
		 *  replying, so a bodyless create onto a non-empty row answers `occupied`.
		 *
		 *  `undefined` is reachable only from a caller that omits the field (test
		 *  fakes, an older port shape). Handled identically to `null` — both fail
		 *  the `!== "absent"` gate, so both take the confirm-before-pushing route,
		 *  which is the conservative one. */
		genesisOutcome?: GenesisOutcome;
		/** `serverId === the id we asked for`. False means the server answered
		 *  under an id of its own choosing, so the bytes it stored are filed
		 *  under a lineage we have never seen. */
		sameId: boolean;
		genesisUpdate: Uint8Array | undefined;
		genesisContent: string | undefined;
		onHistoryResolved?: (effectiveIdHasHistory: boolean) => void;
	}): Promise<string | null> {
		if (!this.crdt) return null;
		const { effectiveId, normalized, file, seeded, sameId } = opts;

		const effectiveIdHasHistory =
			typeof this.crdt.hasAnyHistory === "function"
				? await this.crdt.hasAnyHistory(effectiveId)
				: true;
		opts.onHistoryResolved?.(effectiveIdHasHistory);

		// THE INVARIANT (#476): a note's body reaches the server exactly ONCE per
		// create. Writing the body into an EMPTY doc mints a brand-new lineage
		// with a fresh clientID; if the server already stored our genesis bytes,
		// that lineage is a RIVAL carrying identical text with no shared
		// identity. Yjs unions rivals rather than deduplicating them, so the body
		// doubles, the merge flushes to disk, and the next import reads the
		// doubled file and doubles it again. Measured: a 34 KB note reached
		// 4.9 MB with its 225 distinct lines repeated 144 times.
		//
		// `seeded === true` is the server's statement that it holds our bytes. So
		// the three states below are exhaustive, and only ONE of them may push:
		//
		//   seeded + empty doc  -> ADOPT the server's lineage (pull, never push)
		//   not seeded          -> the server has nothing; pushing is correct
		//   doc has history     -> a real lineage exists; routeModify's `lca`
		//                          makes it a minimal diff onto that lineage,
		//                          not a second one
		//
		// Expressing it as "which state are we in" rather than a conjunction of
		// four booleans is deliberate: the conjunction form let ANY false
		// condition fall through to a silent second transmission, and nothing
		// detected it — not a test, not an assertion, not a log.
		if (seeded && !effectiveIdHasHistory) {
			// Cheapest legal route: the server took OUR bytes under OUR id, so we
			// already hold exactly what it stored. No round trip needed.
			if (sameId && opts.genesisUpdate && opts.genesisContent !== undefined) {
				let preApplyDisk: string | null = null;
				try {
					preApplyDisk = await this.app.vault.cachedRead(file);
				} catch {
					// unreadable — proceed without drift protection
				}
				// The server stored what we sent: the load below merges disk from it.
				this.mergedOnLoad.delete(effectiveId);
				if (!this.ownGenesis.has(effectiveId))
					this.ownGenesis.set(effectiveId, opts.genesisContent);
				// Genesis lands on a lineage-less row: generation 0 by construction.
				await this.crdt.applyRemoteUpdate(effectiveId, opts.genesisUpdate, 0);
				// The baseline is what the apply's flush left on disk, not
				// `genesisContent`: the codec canonicalizes frontmatter (`key:` ->
				// `key: null`, flow lists, quotes, comments), and the flush writes
				// that projection unless it means what disk already holds, in which
				// case it keeps disk's bytes and writes nothing. A baseline no file
				// holds made the next catch-up read every such note as locally
				// edited and drift-copy it (#1928: 54 conflict copies on one first
				// sync; test_101).
				const flushed = await this.flushedProjection(this.crdt, effectiveId, file);
				let consumed: string | null = flushed.onDisk;
				// M1: `genesisContent` was frozen before the create round-trip, and
				// the apply above flushes it over disk. Anything that landed in that
				// window survives only in `preApplyDisk`. NO reread: it would read
				// the just-reverted disk and discard the drift.
				//
				// Merged THREE-way from `genesisContent`, the body this create sent.
				// The doc may already hold a remote edit made to the stored note
				// while the ack was in flight (a catch-up landing before this apply),
				// and a two-way diff of disk onto it deleted that edit: disk never
				// had it. Overlapping edits keep both rather than drop either.
				const drifted = preApplyDisk !== null && preApplyDisk !== opts.genesisContent;
				const loaded = this.mergedOnLoad.get(effectiveId);
				this.mergedOnLoad.delete(effectiveId);
				if (loaded !== undefined) consumed = loaded;
				else if (preApplyDisk !== null && drifted) {
					// What disk holds after the apply's flush, read BEFORE the merge:
					// the write below is guarded against it (an edit landing while the
					// merge runs is never overwritten), and it is the baseline when
					// nothing is written.
					let held: string = consumed;
					try {
						held = await this.app.vault.cachedRead(file);
					} catch {
						// unreadable: keep what the flush left
					}
					const merged = await this.mergeOwnCreateDrift(
						effectiveId,
						normalized,
						opts.genesisContent,
						flushed.projection, // what the doc holds: the merge's expected text
						preApplyDisk,
					);
					if (merged !== null) {
						consumed = await this.baselineFromDisk(
							normalized,
							file,
							effectiveId,
							held,
							merged,
						);
					}
				}
				return consumed;
			}

			// The server re-id'd us (#1409): it stored our body under a lineage we
			// do not have. Pushing again is exactly how the doubling happens, so
			// ADOPT its lineage instead.
			const adopted = await this.adoptServerLineage(effectiveId, normalized, file);
			if (adopted !== null) return adopted;

			// No way to adopt (old backend, rate limit, dropped socket). Pushing
			// here would double the body, so we deliberately do NOTHING: the
			// server already holds the content, and this note is now an ordinary
			// diverged COLD note that the catch-up receive path converges. Slower
			// than seeding, and the ONLY option that cannot corrupt.
			return await this.deferToServerLineage(
				effectiveId,
				normalized,
				file,
				opts.genesisContent ?? null,
				`server seeded it under a different id and its state is unavailable`,
			);
		}

		// Past here we are about to transmit a body into a doc with NO history,
		// which mints a fresh lineage. That is only safe if the server truly
		// holds nothing. A doc that already carries history is fine either way —
		// `applyLocalEdit`'s `lca` diffs against it rather than minting a rival —
		// so history short-circuits the whole check.
		//
		// `occupied` was the remaining half of #476: the server declined our
		// genesis because the row already carried a DIFFERENT body (a concurrent
		// write landed inside the seed's write window, or a room owns the doc),
		// and the old `seeded: false` reported that identically to "the server
		// has nothing". We pushed, minted a rival lineage carrying the same text,
		// and Yjs unioned the two into the note twice over.
		//
		// A null outcome is an older backend that sends only `seeded` and so
		// cannot distinguish those. Rather than guess, ASK: adopting is a
		// monotonic merge that is harmless when the server is empty, and a
		// non-empty projection afterwards is direct evidence that pushing would
		// be a SECOND transmission.
		// ADOPT FIRST, THEN DIFF — never "adopt instead of pushing".
		//
		// An earlier revision returned the adopted text here and stopped. That
		// looked safe and silently DISCARDED the local body: when the server
		// holds a DIFFERENT body under our id (which is what `occupied` means),
		// stopping after the adopt means our content never reaches the server and
		// the adopted text is stamped as the baseline over it. The same shape hit
		// the ADOPT path, where it overwrote a brand-new local note with another
		// note's content.
		//
		// Adopting is not an alternative to transmitting, it is the PRECONDITION
		// for transmitting safely. Once the server's lineage is applied the doc
		// has history, so `applyLocalEdit` takes its `lca` path and emits a
		// minimal diff onto the shared lineage — not the rival lineage whose YATA
		// union is #476. So: adopt to acquire identity, then push as a diff.
		//
		// The only outcome that skips the push is `stored`, handled above: the
		// server already holds exactly our bytes, so there is nothing to send.
		const known = opts.genesisOutcome;
		if (!effectiveIdHasHistory && known !== "absent") {
			const adopted = await this.adoptServerLineage(effectiveId, normalized, file);

			// Adopt failed. What to do depends on whether the server ASSERTED it
			// holds content, and the two answers are opposite:
			//
			//   occupied  the server said so. Pushing mints a rival, so defer.
			//   null      we could not verify (a backend predating both `genesis`
			//             and `crdt_doc_state` — they ship together, so a null
			//             outcome guarantees the read is unavailable too). Here
			//             deferring is NOT the safe pole: nothing else will ever
			//             fill this note, so it stays blank forever on every
			//             device. A possible doubling beats a certain blank.
			if (adopted === null) {
				if (known === "occupied") {
					return await this.deferToServerLineage(
						effectiveId,
						normalized,
						file,
						null,
						`server holds a body for it and its lineage is unavailable`,
					);
				}

				rlog().warn(
					"crdt",
					`create: cannot verify server state for ${noteRef(normalized)} (backend predates ` +
						`crdt_doc_state) — transmitting, which risks the pre-#476 doubling`,
				);
			}
			// Adopt succeeded. Fall through: the doc now has history, so the push
			// below is an `lca` diff. This is deliberate even when `adopted` is
			// empty — an empty projection means the server is genuinely blank and
			// our body is the only copy.
		}

		// OUR OWN CREATE IS THE OCCUPANT. Under our own id (`sameId`) a body on
		// the server can only descend from this device's create: an earlier copy
		// of it that landed (the orphan repair's second create, a create re-sent
		// after a restart before its ack was saved), plus whatever other writers
		// did to it since (an MCP edit, another device). Diffing disk onto that
		// two-way, as below, reads every one of their changes as something disk
		// removed, and deletes it under a fresh client id: a lost edit on every
		// device, no conflict copy. Three-way from our base instead: when disk
		// still holds what we sent, there is no local input, so transmit nothing
		// and keep the server's text.
		if (sameId && known !== "absent" && typeof this.crdt.projectedText === "function") {
			if (effectiveIdHasHistory) await this.adoptServerLineage(effectiveId, normalized, file);
			const server = await this.crdt.projectedText(effectiveId);
			const disk = await this.app.vault.cachedRead(file);
			if (server !== "") {
				const base = this.ownBaseBody(normalized);
				if (this.isAckedBase(normalized, fnv1a(disk)) || (base !== null && base === disk)) {
					rlog().anomaly("crdt", "occupied_create_own_base");
					// Disk holds our base, so no local input: if the doc holds a
					// server edit disk lacks (its flush failed or was refused), write it.
					return this.baselineFromDisk(normalized, file, effectiveId, disk, server);
				}
				// Disk moved off what we sent: three-way from it, so an edit another
				// writer landed on the server in the same window survives next to
				// ours (a two-way diff reads it as something disk deleted).
				// Either way the doc moved off disk (the merge, or the server's text
				// after a refused merge kept disk in a copy), and nothing else writes
				// it here: write it, and stamp what that write left on disk.
				if (base !== null) {
					const merged = await this.mergeOwnCreateDrift(
						effectiveId,
						normalized,
						base,
						server,
						disk,
					);
					return this.baselineFromDisk(
						normalized,
						file,
						effectiveId,
						disk,
						merged ?? server,
					);
				}
			}
		}

		// Either the server holds nothing (`absent`), or we now share its lineage
		// and this is a minimal diff onto it.
		return await routeModify(
			{
				crdtEligible: true,
				noteId: effectiveId,
				readContent: () => this.readWithBaseline(file, effectiveId),
			},
			this.crdt,
			MAX_CRDT_NOTE_BYTES,
		);
	}

	/** Stage the convergence episode a socket re-handshake must commit, then
	 *  fire the re-handshake. The {stage, converge} pair was written out
	 *  five times; a field added to one copy and not another silently forked
	 *  the commit contract. */
	private stageAndConverge(
		reason: HealRoomReason,
		noteId: string,
		path: string,
		serverHash: string,
		content: string | null,
		version?: number,
		seq?: number,
	): void {
		this.stageConvergence(noteId, path, serverHash, content, version, seq);
		this.socketConverge(path, noteId, reason);
	}

	/** The stage half of `stageAndConverge`, split out for the room-FREE
	 *  delivery path (#1409): `convergeColdNoteRoomFree` stages the SAME
	 *  episode and then delivers over `crdt_doc_state` instead of a room
	 *  handshake. Kept as one writer so a field added here can't be missed by
	 *  one of the two delivery paths — the exact fork this helper's own
	 *  history is about. */
	private stageConvergence(
		noteId: string,
		path: string,
		serverHash: string,
		content: string | null,
		version?: number,
		seq?: number,
		edit = false,
	): void {
		const before = this.pendingConvergence.get(noteId);
		this.pendingConvergence.set(noteId, {
			path,
			serverHash,
			content,
			version,
			seq,
			// A newer row brings no text to merge into: the edit goes on waiting,
			// and not longer for it.
			at: before?.edit ? before.at : this.time.now(),
			edit: edit || before?.edit === true,
		});
	}

	/** Catch-up left an edit in this closed note's file, to be merged once the
	 *  server's text is in the doc (#835). Until then it goes into no doc. */
	editAwaitsServer(noteId: string): boolean {
		return this.pendingConvergence.get(noteId)?.edit === true;
	}

	/** The server has a change of this note that is not in its doc yet. */
	serverChanged(noteId: string): boolean {
		return this.pendingConvergence.has(noteId);
	}

	/** Can an edit in the file wait for the server's text, to be merged with it?
	 *  Judged by the row's text; the merge itself is made, or refused, when the
	 *  server's text is in the doc. False: it needs a copy now. */
	private async mergesWithRow(
		normalized: string,
		noteId: string,
		disk: string,
		server: string,
	): Promise<boolean> {
		if (this.isUnsyncedNewFile(normalized)) return false; // the settle step decides
		if (this.baselineUnknown(normalized)) return false;
		try {
			let base = await this.crdt?.mergeBaseOf(noteId, disk);
			if (base === undefined) base = this.provableBase(normalized, server);
			if (base === null) return false;
			const text = mergeSure(toLf(base), toLf(disk), keepDiskFrontmatter(server, base));
			// Opened meanwhile: the editor has brought the edit into the doc.
			if (text === null || this.isLiveBound(normalized)) return false;
			return !exceedsCrdtNoteLimit(text, MAX_CRDT_NOTE_BYTES);
		} catch (e) {
			rlog().warn(
				"crdt",
				`catch-up: no merge base for ${noteRef(normalized)}: ${errMsg(e, normalized)}`,
			);
			return false;
		}
	}

	/** Is `normalized` a 0-byte placeholder THIS device wrote and never
	 *  converged — the only state in which filling it from a feed snapshot is
	 *  legal (#477)?
	 *
	 *  An empty file is NOT on its own a license to write. Three ways it lies,
	 *  each of which this predicate has to exclude:
	 *
	 *  1. **The emptiness IS the converged state.** A remote clear applied
	 *     through `flushFromCrdt` calls `recordCrdtBaseline("")`, so
	 *     `stored.hash === fnv1a("")` and `localDiverged` reads FALSE — the
	 *     drift-copy escape hatch never fires. A later checkpoint-lagged row
	 *     carrying the PRE-clear body would then resurrect deleted content.
	 *     `crdtHead` separates the two: a converged note carries a REAL head
	 *     recorded by the apply, while a discovery placeholder carries only the
	 *     `CRDT_HEAD_CREATED` sentinel — "the server has this note, we have
	 *     never applied its ops."
	 *  2. **The doc holds local work.** `hasUndeliveredOps` is the same
	 *     precondition `convergeColdNoteRoomFree` uses, and for the same reason:
	 *     a snapshot write, like a `crdt_doc_state` read, cannot carry anything
	 *     upward. A note with undelivered ops must take the bidirectional room.
	 *     (Conservative by design — a never-handshaken doc reads as undelivered
	 *     on registries that track it, and an absent probe answers "yes".)
	 *  3. **The cache invented the emptiness.** `localNow` comes from
	 *     `cachedRead`, and a `cachedRead` right after a create is exactly where
	 *     Obsidian's cache lies. Proving the 0 bytes needed `adapter.read` during
	 *     the #477 investigation; a whole-file overwrite deserves the same proof.
	 *     Any read failure answers false — the converge is always CORRECT, just
	 *     more expensive.
	 *
	 *  What survives all three is a file this device created empty from a
	 *  content-less create row and has never merged a single server op into. */
	private async isUnconvergedEmptyPlaceholder(
		noteId: string,
		normalized: string,
		localNow: string | null,
	): Promise<boolean> {
		if (localNow !== "") return false;
		if (this.getCrdtHead(normalized) !== CRDT_HEAD_CREATED) return false;
		if (typeof this.crdt?.hasUndeliveredOps !== "function") return false;
		if (this.crdt.hasUndeliveredOps(noteId)) return false;
		try {
			return (await this.app.vault.adapter.read(normalized)) === "";
		} catch (e) {
			rlog().warn(
				"pull",
				`empty-placeholder check could not read ${noteRef(normalized)} — converging instead: ${errMsg(e, normalized)}`,
			);
			return false;
		}
	}

	/** The server's state brought nothing new, so nothing was flushed: the saved
	 *  doc may still be ahead of the file, when the app closed with a write
	 *  waiting. Only an untouched file is brought up to date.
	 *
	 *  Untouched is not "the doc has it": an open editor's save records the file
	 *  even when the doc refused its properties (YAML still being typed). So
	 *  without proof that the doc took the file's text in, what the doc lacks is
	 *  kept: in place when only such properties differ, else in a copy. */
	private async writeIfDiskBehind(noteId: string, normalized: string): Promise<void> {
		if (!(await this.settleUndecided(noteId)))
			throw new Error("the note's two texts are not settled yet");
		if (this.crdt?.flushedSinceLoad?.(noteId) !== false) return;
		const file = this.app.vault.getFileByPath(normalized);
		if (!file || this.isLiveBound(normalized)) return;
		const disk = await this.app.vault.cachedRead(file);
		if (!this.isUnchangedSynced(normalized, disk)) return;
		const text = await this.crdt.projectedText(noteId);
		if (sameNoteText(text, disk)) return;
		if (
			!this.crdt.isMergeBase?.(noteId, disk) &&
			!holdsAllOf(keepDiskFrontmatter(text, disk), toLf(disk))
		) {
			if (differsInRefusedProperties(text, disk, this.crdt.rawProperties?.(noteId))) return;
			try {
				await this.keepHeldText(normalized, disk);
			} catch (e) {
				this.reportCopyFailed(normalized, e);
				throw e;
			}
		}
		if ((await this.writeNoteIfDiskStill(normalized, disk, text, file, noteId)) === null)
			throw new Error("the file is behind its doc and could not be written");
	}

	/** Converge a diverged COLD note (nobody has it open) without allocating a
	 *  server room — #1409's open half.
	 *
	 *  The room-based path this replaces is `stageAndConverge`: stage the
	 *  episode, fire a STEP1, let STEP2 bring the ops back, and let
	 *  `commitCrdtConvergence` record the stage once an inbound frame proves
	 *  the round-trip. Every one of those STEP1s routed through the backend's
	 *  `ensure_room`, so a bulk first sync allocated a room per cold note that
	 *  fell through to catch-up.
	 *
	 *  `crdt_doc_state` returns the same Yjs state off the persisted snapshot +
	 *  update-log tail with no room. Applying it is the same monotonic merge
	 *  STEP2's ops would have been, so a checkpoint-lagged reply converges
	 *  without reverting a fresher local edit — the property that makes this a
	 *  legal substitute, and the one the feed's plaintext `content` lacks.
	 *
	 *  ONLY legal when this device holds no undelivered ops for the note — see
	 *  the gate below. The frame is a read; it cannot carry anything upward, so
	 *  a note with local work must take the room.
	 *
	 *  ANY failure falls back to the room handshake. An old backend rejects the
	 *  unknown frame, a rate limit rejects it, a dropped socket rejects it — in
	 *  all three the room is still the correct, more expensive answer.
	 *  Convergence is the invariant; the room saving is the optimization. */
	private async convergeColdNoteRoomFree(
		noteId: string,
		normalized: string,
		change: NoteChange,
		content: string | undefined,
		serverHash: string,
	): Promise<void> {
		// Stage BEFORE either delivery attempt: both the room-free apply and the
		// fallback handshake commit through this same staged episode, and a
		// fresh content_hash overwrites any prior stage (a new episode, never a
		// stale commit of superseded server content).
		this.stageConvergence(
			noteId,
			normalized,
			serverHash,
			content ?? null,
			change.version,
			change.seq,
		);

		// THE PRECONDITION (adversarial review): `crdt_doc_state` is a READ. The
		// room handshake it replaces is BIDIRECTIONAL — the server answers a
		// syncStep1 with [syncStep2, syncStep1] and the client's reply to that
		// second step1 IS the upload half. So this path can only converge a note
		// the client has nothing to say about.
		//
		// Taken when the client DOES hold undelivered ops, it downloads, marks
		// the note synced, and the local ops are never transmitted: complete on
		// this device, blank everywhere else, and stamped as in-sync so every
		// later catch-up compares equal hashes and skips it. Permanently.
		//
		// `hasUndeliveredOps` is the conservative question (a never-handshook doc
		// reads as undelivered), which is the right bias here: the room is always
		// CORRECT, just more expensive. Convergence is the invariant; saving the
		// room is the optimization.
		// ...or a room-free delivery already put those ops on the server (#1493).
		// Consulted ONLY here: `hasUndeliveredOps` also gates two DESTRUCTIVE
		// paths (the drift keep-both copy, the empty-placeholder overwrite) where
		// it means "would tearing this down destroy something", which a receipt
		// does not answer. Relaxing it here can cost a wasted room; relaxing it
		// there would cost a file.
		let delivered = this.crdt?.hasCurrentDeliveryReceipt?.(noteId) === true;
		// Real local work: ship it room-free first (#1493). The ack records the
		// receipt, which makes the read below legal, so an idle note with local
		// edits converges with zero rooms (Engram#2242). Only a failed write
		// leaves it to the room.
		if (this.crdt?.hasUndeliveredOps(noteId) && !delivered) {
			delivered =
				(await this.deliverQueuedOpsRoomFree({ path: normalized, noteId })) &&
				this.crdt?.hasCurrentDeliveryReceipt?.(noteId) === true;
		}
		let reason: HealRoomReason = "undelivered";
		if (this.crdt && (!this.crdt.hasUndeliveredOps(noteId) || delivered)) {
			reason = this.frameLatched(DOC_STATE_FRAME) ? "doc_state_latched" : "doc_state_failed";
			// Routed through the shared reader so this caller both CHECKS and
			// FEEDS the capability latch. It used to do neither, so against an
			// older backend every diverged cold note paid a full request timeout
			// before falling back — the exact pathology the latch exists for,
			// running on the higher-volume path (#1409 review).
			try {
				// Flushes disk on the merge and AWAITS that write, so a failed
				// write rejects here rather than being reported as converged.
				// A REFUSED apply (note removed, doc destroyed mid-hydration)
				// resolves without merging anything, and `markSynced` below would
				// then record a note as converged that holds none of the server's
				// state — after which every catch-up compares equal hashes and
				// skips it, permanently. Fall back to the room.
				const state = await this.readServerDocState(noteId, change.path);
				if (state === null) throw new Error("crdt_doc_state unavailable");
				const update = fromB64(state.b64);
				// The acked mark is a claim about what the server HOLDS, and a
				// server can lose it (a restore, a doc reset, a relink). The read
				// returns the server's full state, so check the claim before
				// trusting it; if the server no longer covers it, re-send.
				if (this.crdt.ackedCoveredBy?.(noteId, update) === false) {
					rlog().anomaly("crdt", "acked_state_missing_on_server");
					this.crdt.clearDelivered?.(noteId);
					if (!(await this.deliverQueuedOpsRoomFree({ path: normalized, noteId }))) {
						throw new Error(
							"the server lost acked state and the room-free re-send failed",
						);
					}
				}
				if (!(await this.crdt.applyRemoteUpdate(noteId, update, state.gen))) {
					throw new Error("the registry refused the crdt_doc_state update");
				}
				await this.writeIfDiskBehind(noteId, normalized);
				// `onSynced` fires ONLY from NoteProvider.handleFrame on an
				// inbound syncStep2 — an applyRemoteUpdate does not fire it. So
				// the staged episode has to be driven to commit explicitly, or
				// serverHash is never recorded, the note stays diverged, and
				// every later catch-up re-fetches it forever. `markSynced` is
				// the registry's manual trigger for exactly this.
				//
				// Triggering it DOES record convergence — `commitCrdtConvergence`
				// has no text-verify gate (it was removed deliberately: a
				// cosmetic projection difference wedged the stage forever). What
				// justifies recording is the same thing that justified it after
				// syncStep2: this reply is the server's FULL state, snapshot
				// UNION update-log tail (`CrdtTransport.read_delta` with a nil
				// state vector), so the post-merge doc provably holds everything
				// the server held at read time. That is the same reconciliation
				// strength STEP2 carries, off the same two sources — not a
				// weaker proof standing in for it.
				this.crdt.markSynced(noteId);
				rlog().info(
					"pull",
					`CRDT catch-up: diverged cold note converged room-free ${noteRef(change.path)}`,
				);
				return;
			} catch (e) {
				rlog().warn(
					"pull",
					`CRDT catch-up: room-free converge failed for ${noteRef(change.path)}, ` +
						`falling back to socket re-handshake: ${errMsg(e, change.path)}`,
				);
			}
		}

		rlog().warn(
			"pull",
			`CRDT catch-up: diverged cold note, socket re-handshake ${noteRef(change.path)}`,
		);
		this.socketConverge(normalized, noteId, reason);
	}

	/** The full local cleanup for a remotely-deleted file: trash it (marked so
	 *  this device's own vault-delete event is echo-suppressed), prune any
	 *  now-empty parent folders, and drop its sync/merge-base state. This
	 *  four-line block existed verbatim at three sites plus partial variants.
	 *  `dropBase` is false only for attachments, which have no merge base.
	 *  `seq` is the server tombstone's, when known (`serverTombstones`).
	 *  `kept` is the text already known to be safe (`keepUnsyncedText`): an edit
	 *  saved since goes to a copy at `kept.copyAt` first. Does nothing more once
	 *  `kept.switched`. */
	private async applyRemoteRemoval(
		file: TAbstractFile,
		opts?: {
			dropBase?: boolean;
			seq?: number;
			kept?: SafeText;
		},
	): Promise<void> {
		const normalized = normalizePath(file.path);
		this.noteServerTombstone(normalized, opts?.seq);
		if (opts?.kept && file instanceof TFile) {
			const { text, copyAt, switched, asks } = opts.kept;
			await this.trashKeeping(file, text, copyAt, switched, asks);
			if (switched()) return;
		} else {
			await this.trashRemotelyDeleted(file);
			await this.removeEmptyFolders(normalized);
		}
		this.dropPath(normalized, opts);
		this.heldCopies.delete(normalized); // a note made here again is another note
	}

	/** For `applyRemoteRemoval`: `text` is what was asked about, or copied, before a
	 *  delete. A save since then gets a copy of its own. Bytes are not text. */
	private readBeforeDelete(
		normalized: string,
		text: string,
		switched = this.vaultFence(),
	): SafeText | undefined {
		if (!this.isCrdtEligiblePath(normalized)) return undefined;
		return { text, copyAt: normalized, switched };
	}

	/** Path -> when (engine clock, ms) this device applied a server tombstone
	 *  for it that was NEWER than the row seq it held there. A file still at
	 *  that path, with no sync row and not modified since, is the server-deleted
	 *  copy, not a new file: the self-heal sweep must not upload it
	 *  (`pushCandidates`). Engram 0.106.0 staging row 12: a trash that did not
	 *  remove the file dropped its row, and the sweep uploaded the old copy as a
	 *  second attachment. Cleared by any vault create, modify, delete or
	 *  rename of the path (`handleModify`, `handleDelete`, `handleRename`), a
	 *  vault switch, and destroy, so it only holds paths whose copy a trash
	 *  left on disk. */
	private serverTombstones = this.track(["vault", "destroy"], new Map<string, number>());

	/** Record a server tombstone at `seq` for `path` (see `serverTombstones`).
	 *  A tombstone no newer than the row this device holds is history it
	 *  already reflects, and fences nothing; no seq, nothing to compare. */
	private noteServerTombstone(path: string, seq: number | undefined): void {
		if (typeof seq !== "number") return;
		const view = this.syncState.get(path)?.seq;
		if (typeof view === "number" && seq <= view) return;
		this.serverTombstones.set(path, this.time.now());
	}

	/** An untracked file the server deleted and nobody touched since. */
	private isServerDeletedCopy(file: TFile): boolean {
		const at = this.serverTombstones.get(file.path);
		return at !== undefined && file.stat.mtime <= at;
	}

	/** Injected-clock sleep: tests advance time instead of spending it. The
	 *  inline window.setTimeout promise this replaces bypassed the injected
	 *  TimeProvider at three sites. */
	private sleep(ms: number): Promise<void> {
		return new Promise((resolve) => this.time.setTimeout(resolve, ms));
	}

	/** The vault a queue entry belongs to: its own stamp, else the current
	 *  vault (pre-stamp entries), else undefined. Was inlined 5x in the flush
	 *  path. */
	private entryVaultId(entry: { vaultId?: string }): string | undefined {
		return entry.vaultId ?? this.settings.vaultId ?? undefined;
	}

	/** Close a note's CRDT room: destroy the doc (the registry clears its
	 *  enrollment at the destroy choke point) and reset the enrollment port,
	 *  which is a separate object only in test harnesses. This pair was
	 *  hand-written at 6 call sites; a missed pair left a tombstoned id
	 *  enrolled forever. */
	/** What a queued delete is based on (#745): this device's Yjs state vector
	 *  for the note, base64. The delete is delivered however old, so the
	 *  server refuses it (`stale_base`) if the note gained an insert this
	 *  device never saw. Read BEFORE `teardownCrdtDoc` destroys the doc.
	 *  Undefined (an unconditional delete, as before) with no doc state: an
	 *  empty vector claims "saw nothing" and would get every delete refused. */
	private async deleteBase(noteId: string): Promise<string | undefined> {
		try {
			const sv = await this.crdt?.encodeStateVector(noteId);
			// A Yjs state vector opens with its client count; [0] is empty.
			return sv && sv.byteLength > 1 ? toB64(sv) : undefined;
		} catch (e) {
			rlog().warn(
				"crdt",
				`delete base unreadable, sent unconditional: ${noteId}: ${errMsg(e)}`,
			);
			return undefined;
		}
	}

	private async teardownCrdtDoc(
		noteId: string,
		deleteSeq?: number,
		path?: string,
	): Promise<void> {
		this.ownGenesis.delete(noteId);
		await this.crdt?.removeDoc(noteId, deleteSeq, path);
		this.crdtEnrollment?.reset(noteId);
	}

	/** CRDT-eligible = markdown OR canvas: both sync over the Yjs transport
	 *  (the manager's docKind picks the per-type schema). Binary/attachment
	 *  types are NOT eligible and stay on the REST/attachment path. */
	isCrdtEligible(file: TAbstractFile): boolean {
		return file instanceof TFile && crdtEligiblePath(file.path);
	}

	/** Path-string variant of isCrdtEligible for the pull/apply path, which works
	 *  with normalized paths (from a NoteChange), not TFile handles. */
	isCrdtEligiblePath(path: string): boolean {
		return crdtEligiblePath(path);
	}

	/** True for a canvas note path. Canvas is CRDT but STRUCTURAL: its authoritative
	 *  content lives in the Yjs doc, never notes.content (which the backend keeps
	 *  vestigial for canvas), so the pull path must converge it over the Yjs
	 *  handshake, never by writing the seq-feed `content`. */
	private isCanvasPath(path: string): boolean {
		return canvasPath(path);
	}

	/** Check if a file should be synced (markdown, canvas, or binary attachment). */
	isSyncable(file: TAbstractFile): file is TFile {
		if (!(file instanceof TFile) || !isVaultPath(file.path)) return false;
		return TEXT_EXTENSIONS.has(file.extension) || BINARY_EXTENSIONS.has(file.extension);
	}

	/** Check if a file is a binary attachment (not text). */
	isBinaryFile(file: TAbstractFile): boolean {
		if (!(file instanceof TFile)) return false;
		return BINARY_EXTENSIONS.has(file.extension);
	}

	/** Path variant of isBinaryFile, for paths with no live TFile behind them. */
	private isBinaryPath(path: string): boolean {
		const name = path.slice(path.lastIndexOf("/") + 1);
		const dot = name.lastIndexOf(".");
		return dot >= 0 && BINARY_EXTENSIONS.has(name.slice(dot + 1));
	}

	/** Get MIME type for a file. */
	getMimeType(file: TFile): string {
		return MIME_TYPES[file.extension] || "application/octet-stream";
	}

	// --- Push: local → Engram ---

	/** Handle a vault modify/create event with debounce. */
	handleModify(file: TAbstractFile): void {
		if (this.gateHolds()) {
			if (this.syncBlocked) {
				devLog().log("sync-blocked", "handleModify journaled — gate closed");
				// A closed gate is silent everywhere except a status-bar label, and a
				// user who does not happen to look there reads "my edits do nothing"
				// as a dead sync engine. It cost hours on 2026-08-29. Announce it on
				// the first EDIT — the moment the user's intent meets the gate — not
				// on the close, which happens during setup when they are not editing.
				this.reportBlockedEdit();
			}
			// An edit while gated needs no journal: every reopen path runs
			// pushModifiedFiles, and re-firing a gated bulk import one note at a
			// time is the request storm that sweep exists to avoid. Only an edit
			// racing a draining backlog is deferred, so it cannot overtake a
			// rename it depends on.
			if (
				!this.syncBlocked &&
				this.ready &&
				this.isSyncable(file) &&
				!this.skipsUpload(file.path)
			) {
				this.gateModified.add(file.path);
			}
			this.kickGateReplay();
			return;
		}
		// Written since the server's delete (by the user, or by sync bringing
		// the path back): no longer the deleted copy. Past the gate: a gated
		// edit is re-read by the reopen sweep, where its newer mtime already
		// lifts the fence (`isServerDeletedCopy`).
		this.serverTombstones.delete(normalizePath(file.path));
		if (!this.isSyncable(file)) return;
		if (this.holdsBackUpload(file)) return;
		// Suppress echoes from flushFromCrdt (remote CRDT update → disk write).
		// Must NOT key off recentlyPushed: that set is also populated after every
		// legacy push, so checking it here would drop real user edits made within
		// the post-push cooldown (e.g. a conflicting local edit), defeating
		// conflict detection on the next pull.
		//
		// For CRDT-managed markdown this time-window guard is BOTH unnecessary and
		// harmful: the echo of a flush is naturally a no-op (routeModify →
		// applyLocalEdit re-applies identical content, diffIntoYText yields zero
		// ops, nothing is re-transmitted) — which holds only when the flush wrote
		// the doc's own text (discovery does when the doc has history, #578), while a REAL edit made within the window
		// — e.g. editing a note the moment after it was discovered/flushed — would
		// be wrongly dropped here and never reach the CRDT path. So only apply the
		// guard off the CRDT path (legacy writes, attachments).
		const crdtManaged = !!this.crdt && this.isCrdtEligible(file);
		if (!crdtManaged && this.files.has(file.path, "flushed")) {
			rlog().info(
				"sync",
				`Modify echo skip (recently flushed from CRDT): ${noteRef(file.path)}`,
			);
			return;
		}
		// During pull, vault events are usually echoes from sync writes.
		// But real user edits can happen too: queue them for post-pull push.
		// AFTER the flushed check: the drain trusts the row's hash alone, and a
		// folder move can re-key that row away before it runs (e2e test_108). A
		// no-op for notes: the check above only applies off the CRDT path, and
		// only CRDT flushes mark notes.
		if (this.pulling) {
			this.pendingPostPullPushes.add(file.path);
			this.schedulePostPullDrain();
			return;
		}

		// Editor-owns-the-file gate (the active-vs-idle model): if the note has
		// a live editor binding, that binding already streamed this edit into the
		// Y.Text per keystroke. Obsidian's autosave disk write is just local
		// persistence; re-feeding it through routeModify -> applyLocalEdit would
		// diff the whole file back into the doc every ~2s and churn it (the
		// delete/insert flicker). Skip the disk-driven CRDT route while bound. The
		// disk path still serves closed notes, reading-view-only notes, and
		// external edits (none of which are live-bound).
		if (crdtManaged && this.isLiveBound(file.path)) {
			// ...but the baseline must still track disk. Skipping the push path also
			// skips every syncState write, so the recorded hash would freeze at
			// whatever the last REMOTE flush wrote and drift further with every
			// autosave. Downstream that stale baseline is read as "un-synced local
			// drift" by needsColdReconcile, which makes a delete of an opened note
			// leave a spurious "(conflict <stamp>)" copy, and makes a later
			// cold-start adopt keep-both a copy of content that was never in
			// conflict. The editor's content IS in the Y.Doc, so recording it here
			// is the truthful baseline, not an optimistic one.
			// Not while the load gate holds the note: the buffer is unsynced input
			// then, and recording it would hide it from cold-start reconcile.
			// Nor a note the server never had: another device's note at the path
			// would replace it as if it had been synced (#804).
			const id = this.noteIdMap?.get(normalizePath(file.path)) ?? null;
			if (id !== null && this.isLoadUndecided(id)) {
				void this.settleUndecided(id).catch((e) =>
					rlog().warn("crdt", `undecided note not settled on save: ${errMsg(e)}`),
				);
				return;
			}
			// Before the save becomes the baseline.
			const from = id === null ? null : (this.crdt?.knownProperties?.(id) ?? null);
			const unsent = id !== null && (this.isUnackedMint(id) || this.ownGenesis.has(id));
			if (file instanceof TFile && !unsent && !this.awaitsServer(file.path)) {
				void this.recordLiveBoundBaseline(file);
			}
			// ...and the FRONTMATTER still has to be ingested. The skip above is
			// right about the body (the binding forwards keystrokes into the
			// Y.Text) and wrong about frontmatter, which the binding explicitly
			// drops — `classifyEditSpan` returns "frontmatter" and the edit is not
			// forwarded. Between the two, frontmatter typed into an OPEN note
			// reached the doc by no route at all: #483 defect 1, confirmed by e2e
			// (obsidian -> web passes with the note closed, fails with it open).
			//
			// Narrow on purpose. `seedFrontmatterInto` never touches the body, so
			// this cannot reintroduce the whole-file re-diff churn the skip exists
			// to prevent, and it carries the same unparseable guard — which matters
			// here, because this runs on every autosave while the user is still
			// mid-keystroke.
			if (file instanceof TFile && this.crdt) {
				const fmId = this.noteIdMap?.get(file.path) ?? null;
				if (fmId) {
					void this.app.vault
						.cachedRead(file)
						.then((disk) => this.crdt?.ingestFrontmatter(fmId, disk, from))
						.catch((e) =>
							rlog().warn(
								"crdt",
								`live-bound frontmatter ingest failed for ${noteRef(file.path)}: ${errMsg(e, file.path)}`,
							),
						);
				}
			}
			return;
		}

		// Capture the path NOW. Obsidian mutates the SAME TFile in place on a
		// rename, so reading `file.path` inside the callback resolves to the NEW
		// path — deleting a key that was never set and stranding the original
		// forever. That leak surfaced as a status bar permanently reporting a
		// phantom "1 pending" (pending == debounceTimers.size).
		const armedPath = file.path;

		// Clear existing debounce timer for this file
		const existing = this.debounceTimers.get(armedPath);
		if (existing) this.time.clearTimeout(existing);

		const timer = this.time.setTimeout(() => {
			this.debounceTimers.delete(armedPath);
			// Repaint HERE, not via pushFile: it has early returns above its first
			// emitStatus(), and a persistently-skipped file (an attachment parked
			// under a plan issue) would leave the bar painting the stale count
			// forever — nothing polls it.
			this.emitStatus();
			// Re-check the gate AT FIRE TIME. `handleModify` checked it when the
			// timer was armed, but the gate can close during the debounce window —
			// a vault switch, a re-consent prompt, a dead-vault heal — and
			// `pushFile` has no gate of its own. The armed timer then wrote into
			// whatever vault is active when it fired, which after a switch is a
			// DIFFERENT vault the user has not consented to sync yet.
			//
			// Dropping the push does not drop the edit: the file's disk content no
			// longer matches its recorded baseline, so the full sync that runs when
			// the gate reopens picks it up. That is also why `debounceTimers` stays
			// destroy-only in the sweep registry — the pending edit is real, it just
			// must not be delivered by this timer.
			if (this.syncBlocked) {
				devLog().log(
					"sync-blocked",
					`debounced push dropped — gate closed during the window: ${armedPath}`,
				);
				return;
			}
			// `pushFile` skips a path whose push is still running, and that push may
			// have read the file before this edit: come back when it is done.
			if (this.pushing.has(file.path)) return this.handleModify(file);
			// The file that proves a folder machine-made can land after this one.
			if (this.holdsBackUpload(file)) return;
			// pushFile rethrows a real read error; nothing awaits this timer.
			this.pushFile(file).catch((e) => {
				devLog().log(
					"push",
					`debounced push failed: ${armedPath} | ${errMsg(e, armedPath)}`,
				);
				rlog().warn(
					"push",
					`Debounced push failed: ${noteRef(armedPath)} | ${errMsg(e, armedPath)}`,
				);
			});
		}, this.settings.debounceMs);

		this.debounceTimers.set(armedPath, timer);
		this.emitStatus();
	}

	/** When true, vault delete events are suppressed (used during local wipe). */
	suppressDeletes = false;

	/** Per-path count of trashes THIS ENGINE performed (wipe pass, orphan
	 *  sweep, remote-delete apply, recently_deleted convergence). Durable —
	 *  each trash increments, each vault delete event for the path consumes
	 *  one — never expired by a timer and never cleared on recreate. The 5s
	 *  `remotelyDeleted` TTL was the 2026-08-12 data-loss seam (#416): a mass
	 *  trash outlives the TTL and the late delete events push as user deletes.
	 *  Clear-on-recreate was the post-merge review's finding 1: it let the
	 *  late echo of a trash land AFTER a pull recreated the path and push a
	 *  delete against the FRESH note. Counters keep every trash matched 1:1
	 *  with its own event regardless of interleaving; the only leak is a
	 *  crash that eats the event, costing one echo-skipped (resurrectable)
	 *  delete at that path later — the cheap failure. */
	/** Vault-scoped: path-keyed, so a counter stranded in the OLD vault (event
	 *  eaten by a throw or a closed gate) must not consume a same-path delete in
	 *  the NEW one (#419 pre-merge review finding 4). */
	private readonly engineTrashedPaths = this.track(
		["vault", "destroy"],
		new Map<string, number>(),
	);

	/** The file object each in-flight engine trash was asked for, and the path
	 *  its echo state was recorded under. Every echo guard is path-keyed, but a
	 *  rename can move the file while Obsidian's trashFile is in flight, and the
	 *  delete event then names the NEW path. Without this, that event read as a
	 *  user delete and went to the server (e2e test_107). Weak: cleared with
	 *  the file object, nothing to expire. */
	private readonly engineTrashing = new WeakMap<TAbstractFile, string>();

	private consumeEngineTrash(path: string): boolean {
		const n = this.engineTrashedPaths.get(path) ?? 0;
		if (n <= 0) return false;
		if (n === 1) this.engineTrashedPaths.delete(path);
		else this.engineTrashedPaths.set(path, n - 1);
		return true;
	}

	/** Handle a vault delete event. */
	async handleDelete(file: TAbstractFile): Promise<void> {
		// The copy a server tombstone fenced is gone: nothing left to fence.
		this.serverTombstones.delete(normalizePath(file.path));
		// The user deleted a file a folder move left behind: nothing to resolve.
		this.forgetStuckMove(file.path);
		this.clearNameTaken(file.path);
		if (this.syncBlocked) {
			devLog().log("sync-blocked", "handleDelete deferred — gate closed");
			// Same reasoning as handleModify: a delete the user believes synced
			// and which never left the device is worse than a silent edit, not
			// better. Shares the once-per-closure latch, so a modify+delete pair
			// still produces one notice.
			this.reportBlockedEdit();
		}
		// NOTE: no suppressDeletes early-return here (post-merge review finding
		// 4): every wipe-pass trash is in engineTrashedPaths, and consuming the
		// record DURING the suppression window keeps the counter matched 1:1
		// with its event. The early return stranded permanent entries that later
		// swallowed genuine deletes at the same path.
		if (!this.isSyncable(file)) return;
		if (this.shouldIgnore(file.path)) return;

		// The engine trashed this file, and it was renamed during the trash: its
		// echo state sits at the path it was trashed from. Consume it there; this
		// is never a user delete, so nothing reaches the server.
		const trashedFrom = this.engineTrashing.get(file);
		if (trashedFrom !== undefined && trashedFrom !== file.path) {
			this.engineTrashing.delete(file);
			this.consumeEngineTrash(trashedFrom);
			this.files.clearMarker(trashedFrom, "remotelyDeleted");
			rlog().warn(
				"vault",
				`Engine trash landed after a rename (${noteRef(trashedFrom)} -> ${noteRef(file.path)}): not sent`,
			);
			return;
		}
		this.engineTrashing.delete(file);

		// Cancel any pending push for this path FIRST — even for echo events.
		// A timer armed for the trashed file must die with it; surviving the
		// early-return below, it would fire against whatever now occupies the
		// path and push partial mid-materialize content (round-3 finding 3).
		const existing = this.debounceTimers.get(file.path);
		if (existing) {
			this.time.clearTimeout(existing);
			this.debounceTimers.delete(file.path);
		}

		// STALE-ECHO GUARD (#419 reviews, rounds 2+3): a live file at this path
		// right now means this delete event is for a REPLACED file. Running the
		// bookkeeping below would unmap, evidence-drop, and tombstone the FRESH
		// note, so we stop here either way — but the two causes are logged
		// apart: consuming an engine-trash record (or live echo marker) is the
		// expected trash→recreate→late-echo shape; NO echo evidence means an
		// external flow (git checkout, another sync tool) deleted-and-replaced
		// the path, and skipping keeps the safe direction (the old server row
		// survives and resurrects/conflicts on pull, vs. path/id-ambiguous
		// bookkeeping that could delete the REPLACEMENT). The distinct warn is
		// the tripwire if that class turns real in the field.
		if (this.app.vault.getFileByPath(file.path)) {
			const wasEcho =
				this.consumeEngineTrash(file.path) || this.files.has(file.path, "remotelyDeleted");
			this.files.clearMarker(file.path, "remotelyDeleted");
			if (wasEcho) {
				rlog().info(
					"vault",
					`Delete echo for replaced path — skipped: ${noteRef(file.path)}`,
				);
			} else {
				rlog().warn(
					"vault",
					`Delete event for reoccupied path SKIPPED (no echo evidence): ${noteRef(file.path)}`,
				);
			}
			return;
		}

		// Moved with its folder, the id not yet: the delete is that note's.
		if (!this.noteIdMap?.get(file.path) && !this.isEngineDeleteEcho(file.path))
			for (const [id, moving] of this.followingFiles) {
				const at = moving === file ? this.noteIdMap?.pathForId(id) : null;
				// A note with a file of its own there keeps its id.
				if (at && !this.app.vault.getFileByPath(normalizePath(at)))
					this.noteIdMap?.rename(at, file.path);
			}

		// Gated (#247): journal it. The echo guards above already ran, at event
		// time, which is the only time they can tell an echo from a user delete.
		// An engine-made delete is settled now too: its markers expire and its
		// trash counter must be consumed 1:1 with this event (a discarded journal
		// would strand it, and it would later swallow a real user delete). For
		// these deleteSyncedPath only does local bookkeeping, never a send.
		if (this.gateHolds() && !this.isEngineDeleteEcho(file.path)) {
			this.journalGateEvent({ op: "delete", path: file.path });
			this.kickGateReplay();
			return;
		}
		await this.deleteSyncedPath(file.path);
	}

	/** True when a delete event at `path` is the engine's own (a remote delete
	 *  or a rename old-leg it applied), not the user's. */
	private isEngineDeleteEcho(path: string): boolean {
		return (
			this.files.has(path, "renamedAway") ||
			this.files.has(path, "remotelyDeleted") ||
			(this.engineTrashedPaths.get(path) ?? 0) > 0
		);
	}

	/** The server-facing half of a vault delete, keyed by path alone so the
	 *  gate-window replay (#247) can run it for a file that no longer exists
	 *  at any path. Callers own the gate, syncable and ignore checks. */
	private async deleteSyncedPath(path: string): Promise<void> {
		const isBinary = this.isBinaryPath(path);
		const deleteVaultId = this.settings.vaultId ?? undefined;

		// RENAME OLD LEG. The engine trashed this path to follow a remote rename;
		// the note is alive at its new path. Everything below is keyed by note_id
		// — releasing the claim, the delete-wins tombstone, the CRDT teardown —
		// and every one of them would be aimed at a LIVING note. Drop only the
		// path-scoped bookkeeping and stop.
		//
		// Placed above the id resolution deliberately: the map is mid-relocation
		// here, so whether `get(oldPath)` still answers the id is a race, and a
		// guard that depends on the answer is a guard that works some of the time.
		if (this.files.has(path, "renamedAway")) {
			this.files.clearMarker(path, "renamedAway");
			this.files.clearMarker(path, "remotelyDeleted");
			this.consumeEngineTrash(path);
			// `dropBase: false` -- the base was carried to the note's new path by
			// the old-leg branch above. Dropping it here would destroy it after the
			// carry, which is worse than never carrying it at all.
			this.dropPath(normalizePath(path), { dropBase: false });
			rlog().info(
				"vault",
				`Delete is rename old-leg — id-keyed state preserved: ${noteRef(path)}`,
			);
			return;
		}

		// Resolve the note_id BEFORE clearing the map (removeDoc/reset below need
		// it to tear down the right CRDT doc, keyed by id not path).
		const crdtNoteId = !isBinary ? (this.noteIdMap?.get(path) ?? null) : null;
		// A deleted note must not leave its convergence-hold timer to fire later.
		if (crdtNoteId !== null) this.cancelHeldPush(crdtNoteId);
		// The tombstone's seq fence for a LOCAL delete: the newest seq this device
		// held for the note. Read before the sync-state row is dropped below.
		const deleteSeq = this.syncState.get(normalizePath(path))?.seq;

		// Clear the file's note_id mapping — the vault file is genuinely gone,
		// so a note later recreated at this path must mint a fresh id rather
		// than resurrecting the deleted note's (Task 5). Attachments have no
		// entries in this map (path -> note_id only), so gated on !isBinary.
		// `release`, not `delete`: this is the one caller that genuinely means "the
		// note is gone", so the claim has to come out of the shared index too. A
		// local-only forget left the committed entry standing, so the id was erased
		// from data.json but survived in the doc — and after a restart (or on any
		// other device, immediately) a file recreated at this path adopted the
		// deleted note's id, resurrecting the lineage Task 5 exists to bury.
		if (!isBinary) {
			this.noteIdMap?.release(path);
		}

		// Drop the deleted path's sync-state entry (notes AND attachments): its
		// recorded content hash is now stale, and left behind it echo-suppresses
		// a later create at the same path whose content hashes the same, so the
		// recreated file's push is skipped and it never reaches the server.
		// The merge base goes WITH it. The base is the full text of the note, and
		// keeping it after a delete meant the body of a note the user deleted
		// (and emptied from trash) stayed in sync-bases.json inside .obsidian/ —
		// a directory people commit to git, sync through iCloud, and zip into
		// bug reports — until LRU eviction happened to reach it at 50MB. It also
		// never made sense on its own terms: the line above drops syncState here
		// precisely BECAUSE stale bookkeeping at a recreated path causes bugs,
		// and a stale base is the same hazard with a copy of the content
		// attached. A recreate at this path has no common ancestor to merge
		// against anyway.
		const hadSyncEvidence = this.isTracked(normalizePath(path));
		this.dropPath(normalizePath(path));

		// This trash APPLIED a remote change (trashRemotelyDeleted marked it):
		// the server already knows. Never push the DELETE back — path-keyed and
		// CAS-less, it lands after the origin device recreates the path
		// (replace-remote wipe→re-push, delete→recreate) and tombstones the
		// FRESH note. Local bookkeeping above still ran; mirror the CRDT
		// teardown the push path would have done and stop.
		// Consume BEFORE the || — inside the 5s marker window the short-circuit
		// would strand the counter entry, and a stranded entry later swallows a
		// genuine delete at the path (the wipe-window leak, review finding 4).
		const wasEngineTrash = this.consumeEngineTrash(path);
		if (this.files.has(path, "remotelyDeleted") || wasEngineTrash) {
			this.files.clearMarker(path, "remotelyDeleted");
			// NO TOMBSTONE HERE. This branch fires for a delete the SERVER already
			// applied and we are mirroring to disk. The id-keyed tombstone exists
			// for the opposite case (below): a delete THIS device originated, whose
			// round trip a peer's in-flight frame could undo. Once the server owns
			// the decision, a later server frame for the same id is not a
			// resurrection to suppress — it is newer truth to honour, and the only
			// frame that carries it is the one this guard was silencing.
			//
			// A rename is broadcast as two frames (new path upsert + old path
			// delete). Tombstoning off the delete leg muted the note the rename
			// had just moved: 60s of `fan-out skip (recent local delete)` and
			// `op-replay skip`, with `teardownCrdtDoc` having destroyed the doc
			// underneath the open editor (`NoteDestroyedError`). The user-visible
			// bug is "the rename lands, then typing stops syncing" — self-healing
			// only on reload or when the window lapses. Reported 2026-08-18.
			//
			// Delete-wins (backend #970) is unaffected: it is about OUR delete
			// racing a peer, and that path still tombstones. A genuine remote
			// delete needs no local tombstone — nothing will re-announce a note
			// the server has removed, and if the server DOES re-announce it, the
			// note is alive and we want it back.
			//
			// The doc teardown stays: the file is gone from disk, so the room
			// should not stay resident. Re-enrolment rebuilds it from the server,
			// which is exactly what the tombstone used to prevent.
			rlog().info("vault", `Delete echo skip (remote-applied): ${noteRef(path)}`);
			if (this.isCrdtEligiblePath(path) && crdtNoteId) {
				await this.teardownCrdtDoc(crdtNoteId, deleteSeq, normalizePath(path));
			}
			return;
		}

		// The user deleted this path: an upsert still queued for it is moot, and an
		// id-less one would otherwise sit in the queue forever (the replay cannot
		// tell "deleted" from "moved"). Cancel it, and its issue, whether or not
		// the note was ever synced; a synced note's delete is queued below.
		if (this.queue.get(path, deleteVaultId)?.action === "upsert") {
			this.queue.cancel(path, deleteVaultId);
			this.issues.clear(path);
		}

		// EVIDENCE RULE (#416): a delete may be pushed ONLY for a path this
		// engine recorded sync evidence for. No syncState entry = we never
		// completed a sync of this path = nothing of the user's to delete
		// server-side; pushing anyway is how the 2026-08-12 incident turned a
		// client-side bookkeeping hole into 39 prod tombstones. Cost of a
		// false refusal is benign resurrection on the next pull; cost of a
		// false push is data loss. Local bookkeeping above already ran.
		if (!hadSyncEvidence) {
			// Exception: a crdt_create for this id still PENDING in the durable op
			// queue means the server may be about to learn the note — enqueue the
			// delete so the queue's docId coalescing supersedes the create (the
			// pre-fence test_10 semantics). Harmless even if the create already
			// fired: a delete for a never-evidenced id either supersedes in-queue
			// or terminally no-ops server-side. Without this, a create-then-delete
			// note resurrects when the queued create fires (review finding 5).
			if (crdtNoteId && this.crdtHasPendingOp?.(crdtNoteId)) {
				this.markRecentlyDeleted(crdtNoteId, path);
				this.crdtEnqueue?.({
					kind: "delete",
					docId: crdtNoteId,
					path: path,
					baseSv: await this.deleteBase(crdtNoteId),
				});
				if (this.isCrdtEligiblePath(path))
					await this.teardownCrdtDoc(crdtNoteId, deleteSeq, normalizePath(path));
				rlog().info("push", `Delete superseded pending create: ${noteRef(path)}`);
				return;
			}
			// Pure refusal: deliberately NO markRecentlyDeleted — the documented
			// remedy for a wrong refusal is next-pull resurrection, and the
			// delete-wins tombstone would block exactly that for 60s (finding 7).
			rlog().warn("push", `Delete push REFUSED (no sync evidence): ${noteRef(path)}`);
			if (this.isCrdtEligiblePath(path) && crdtNoteId) {
				await this.teardownCrdtDoc(crdtNoteId, deleteSeq, normalizePath(path));
			}
			return;
		}

		// Tombstone the id BEFORE clearing the mapping and issuing the delete, so
		// a racing catch-up head map or late fan-out cannot resurrect it.
		if (crdtNoteId) this.markRecentlyDeleted(crdtNoteId, path);

		try {
			if (isBinary) {
				await this.api.deleteAttachment(path, deleteVaultId ?? null); // attachments stay REST
				this.goOnline();
			} else if (this.isCrdtEligiblePath(path)) {
				// CRDT-sole delete path (markdown AND canvas since #306; REST removed).
				// With a resolvable note_id, enqueue a durable crdt_delete: the queue
				// holds it until the crdt: topic is joined and retries transient
				// failures. Enqueue never throws, so the CRDT teardown below always
				// runs, and there is no goOnline() here — a local durable hand-off, not
				// a network round-trip. With NO note_id the note was never synced
				// remotely, so there is nothing to delete on the server: do nothing
				// rather than fall back to REST.
				if (crdtNoteId) {
					this.crdtEnqueue?.({
						kind: "delete",
						docId: crdtNoteId,
						path: path,
						baseSv: await this.deleteBase(crdtNoteId),
					});
				}
			} else {
				// Defensive fallback: no non-binary syncable type is CRDT-ineligible
				// today (md + canvas both ride CRDT), so this is unreachable for
				// current syncable text — kept only so a future REST-only note type
				// still deletes cleanly.
				await this.api.deleteNote(path);
				this.goOnline();
			}
			// Tear down the CRDT doc so a note recreated at the same path starts
			// fresh — no ghost lineage that would resurrect stale content (P1-3).
			// Gate on CRDT-eligibility (md OR canvas since #306, not !isBinary) so
			// attachments never hit removeDoc. Also gate on a known id — nothing to
			// tear down if this note never had a CRDT room.
			if (this.isCrdtEligiblePath(path) && crdtNoteId) {
				await this.teardownCrdtDoc(crdtNoteId, deleteSeq, normalizePath(path));
			}
		} catch (e) {
			// 404 means already deleted — treat as success; still tear down CRDT.
			if (isAlreadyGone(e)) {
				this.goOnline();
				if (this.isCrdtEligiblePath(path) && crdtNoteId) {
					await this.teardownCrdtDoc(crdtNoteId, deleteSeq, normalizePath(path));
				}
				return;
			}
			// One batched chunk failing rejects up to ATTACHMENT_DELETE_CHUNK
			// callers with the SAME error: log it once, not once per file (a
			// 200-line burst evicts the whole remote-log buffer).
			if (!(typeof e === "object" && e !== null && loggedDeleteErrors.has(e))) {
				if (typeof e === "object" && e !== null) loggedDeleteErrors.add(e);
				// biome-ignore lint/suspicious/noConsole: error boundary
				console.error("Engram Sync: failed to delete %s", path, e);
				rlog().error(
					"push",
					`Delete failed (queued): ${noteRef(path)} | ${errMsg(e, path)}`,
				);
			}
			const entry: QueueEntry = {
				path: path,
				action: "delete",
				kind: isBinary ? "attachment" : "note",
				timestamp: Date.now(),
				// The vault the delete happened in, not whichever is active now.
				vaultId: deleteVaultId,
				// This branch is only reachable past the evidence rule — stamp it
				// so the queue drain can tell fenced deletes from legacy/pre-fence
				// entries it must drop (#416 review finding 0).
				evidenced: true,
			};
			const classified = categorizeError(e);
			if (classified.rateLimited) {
				await this.deferRateLimited(entry, classified);
				return;
			}
			await this.enqueueChange(entry);
			this.maybeGoOffline(e);
		}
	}

	/** Handle a vault rename event.
	 *
	 *  With folder ops on (Engram#2523 S4), events are batched to the end of
	 *  the tick: Obsidian fires one `rename` for a folder plus one per
	 *  descendant, in one tick, and the order is not guaranteed (R4). The
	 *  batch handles folder events first, so a folder's ONE `folder_op`
	 *  re-keys every descendant before their own events run; those then hit
	 *  the Relay echo rule in `handleRenameNow` and send nothing. */
	async handleRename(file: TAbstractFile, oldPath: string): Promise<void> {
		// A file renamed onto a fenced path is not the server-deleted copy (it
		// keeps its own, older mtime), and the old path holds nothing now.
		this.serverTombstones.delete(normalizePath(oldPath));
		this.serverTombstones.delete(normalizePath(file.path));
		this.forgetStuckMove(oldPath);
		const ops = this.folderOps.enabled();
		if (file instanceof TFolder) {
			this.renameWaitingFolderCreates(oldPath, file.path);
			// With folder ops on, the op itself moves what is already sent.
			if (!ops) this.renameSentFolderCreates(oldPath, file.path);
		}
		if (!ops) return this.handleRenameNow(file, oldPath);
		this.renameBatch.push({ file, oldPath });
		this.renameBatchFlush ??= Promise.resolve().then(() => this.flushRenameBatch());
		return this.renameBatchFlush;
	}

	/** Same-tick rename batch (a hiding layer cleared at the end of its tick by
	 *  `flushRenameBatch`, never carried across ticks). */
	private renameBatch: { file: TAbstractFile; oldPath: string }[] = [];
	private renameBatchFlush: Promise<void> | null = null;

	private async flushRenameBatch(): Promise<void> {
		const batch = this.renameBatch;
		this.renameBatch = [];
		this.renameBatchFlush = null;
		// Outermost folder first: a nested folder's event is a consequence of its
		// ancestor's move, and is either an echo (the op moved it) or, when the
		// ancestor fell back, must fall back too.
		const depth = (p: string) => p.split("/").length;
		const folders = batch
			.flatMap((e) =>
				e.file instanceof TFolder ? [{ folder: e.file, oldPath: e.oldPath }] : [],
			)
			.sort((a, b) => depth(a.oldPath) - depth(b.oldPath));
		const perFile: string[] = [];
		for (const e of folders) {
			if (perFile.some((p) => e.oldPath.startsWith(`${p}/`))) continue;
			if (!(await this.handleFolderRename(e.folder, e.oldPath))) {
				perFile.push(normalizePath(e.oldPath));
				this.renameSentFolderCreates(e.oldPath, e.folder.path);
			}
		}
		for (const e of batch) {
			if (!(e.file instanceof TFolder)) await this.handleRenameNow(e.file, e.oldPath);
		}
	}

	/** One `folder_op` for a local folder rename or move. False = not sent: the
	 *  descendants' own events take today's per-file path. */
	private async handleFolderRename(folder: TFolder, oldPath: string): Promise<boolean> {
		const from = normalizePath(oldPath);
		const to = normalizePath(folder.path);
		const index = this.folderOps.index;
		const id = index.idFor(from);
		// Relay echo rule, for the folder itself: the index already holds it at
		// `to` (an inbound move this engine applied). A state check, no marker.
		if (id === undefined && index.idFor(to) !== undefined) return true;
		if (typeof id !== "string") return false; // no server id: per file
		const cut = to.lastIndexOf("/");
		// The target parent needs a server id too: an op naming an id the server
		// never issued can only be refused, after the local move was re-keyed.
		const parentId = index.idFor(cut < 0 ? "" : to.slice(0, cut));
		if (parentId === undefined) return false;
		if (this.syncBlocked || this.gateHolds()) return false; // the journal replays per file
		if (this.shouldIgnore(from) || this.shouldIgnore(to)) return false;
		const moved = this.descendantMoves(from, to);
		// A child whose ignore status flips needs its own push or delete.
		if (moved.some(([o, n]) => this.shouldIgnore(o) !== this.shouldIgnore(n))) return false;
		const name = cut < 0 ? to : to.slice(cut + 1);
		// Queued BEFORE the re-key: its id-map commit is synchronous, and only a
		// queued op keeps the moved claims out of the shared index.
		this.folderOps.move(id, parentId, name, from, to);
		this.rekeyMoved(moved);
		this.fileMetaV1.folder(id, parentId, name);
		rlog().info(
			"push",
			`Folder op queued: move ${noteRef(from)} -> ${noteRef(to)} | ${moved.length} files re-keyed locally`,
		);
		void this.folderOps.flush();
		return true;
	}

	/** [path under `from`, same path under `to`] for every file of the folder:
	 *  what is on disk at either path (Obsidian may or may not have rewritten a
	 *  child's path yet) AND every tracked row under either prefix, so a note
	 *  known but not on disk (not downloaded yet, evicted) moves too. Relay
	 *  re-keys its whole store under the old prefix the same way
	 *  (`SharedFolder.ts` renameFile). ponytail: the tracked half scans every
	 *  row, O(vault) local work per folder rename; a prefix index if it shows. */
	private descendantMoves(from: string, to: string): [string, string][] {
		const rels = new Set<string>();
		const add = (raw: string) => {
			const p = normalizePath(raw);
			if (p.startsWith(`${to}/`)) rels.add(p.slice(to.length + 1));
			else if (p.startsWith(`${from}/`)) rels.add(p.slice(from.length + 1));
		};
		const walk = (f: TFolder) => {
			for (const child of f.children) {
				if (child instanceof TFolder) walk(child);
				else if (child instanceof TFile) add(child.path);
			}
		};
		for (const at of [to, from]) {
			const f = this.app.vault.getAbstractFileByPath(at);
			if (f instanceof TFolder) walk(f);
		}
		for (const p of this.syncState.keys()) add(p);
		// The id map also remembers paths its notes have LEFT (the data.json cache,
		// kept so a file that has not followed yet can be found). Such a file is on
		// disk and was added above. With nothing on disk only the note's current
		// path counts: moving a left one with the folder claimed the note at a
		// second path, or undid its move within the folder (Engram#3216).
		for (const [p, id] of Object.entries(this.noteIdMap?.toJSON() ?? {})) {
			const at =
				p.startsWith(`${from}/`) || p.startsWith(`${to}/`)
					? this.noteIdMap?.pathForId(id)
					: undefined;
			if (at === null || at === p) add(p);
		}
		return [...rels].map((rel): [string, string] => [`${from}/${rel}`, `${to}/${rel}`]);
	}

	/** Move every listed path's LOCAL bookkeeping (id map, base, sync row,
	 *  armed push), with nothing on the wire: the folder op moves the server
	 *  rows. One id-map publication for the lot. `fence`: this device made the
	 *  move, so a row naming an old path is stale (the rename fence). */
	private rekeyMoved(moved: [string, string][], fence = true): void {
		const rearm: string[] = [];
		const apply = () => {
			for (const [from, to] of moved) {
				const armed = this.debounceTimers.get(from);
				if (armed) {
					this.time.clearTimeout(armed);
					this.debounceTimers.delete(from);
					rearm.push(to);
				}
				if (!this.isBinaryPath(to)) {
					this.noteIdMap?.rename(from, to);
					this.baseStore?.rename(from, to);
					// A create still queued (made offline) carries the path it was
					// made at; nothing sends it per file now, so re-key it too, the
					// way the per-file rename's re-push does (one op per docId).
					const id = this.noteIdMap?.get(to);
					if (id && this.crdtHasPendingOp?.(id)) {
						this.crdtEnqueue?.({ kind: "create", docId: id, path: to });
					}
				}
				this.renamePath(from, to, "remote");
				// The rename fence: a row naming the old path is from before the move.
				if (fence) this.notePendingLocalMove(from, to);
			}
		};
		if (this.noteIdMap) this.noteIdMap.batch(apply);
		else apply();
		for (const p of rearm) {
			const f = this.app.vault.getAbstractFileByPath(p);
			if (f) this.handleModify(f);
		}
	}

	/** A refused (or unsendable) folder op, redone per file from the op's own
	 *  persisted paths (never the in-memory index, which a restart empties and
	 *  a refusal may have left wrong): put each child's bookkeeping back where
	 *  the server still has it, then run today's per-file rename for it. */
	private async folderOpFallback(op: FolderOp, why: string): Promise<void> {
		// The op is gone: a later move of this folder must not wait for the room.
		this.opsAwaitingIndex.delete(op.folder_id);
		const { from, to } = op;
		const index = this.folderOps.index;
		// The server still has the folder at `from`, unless an inbound change
		// (an expired hold) already moved the index and disk elsewhere: that is
		// the truth then, and rewriting the index to `from` would be stale.
		if (index.pathFor(op.folder_id) === to) {
			const cut = from.lastIndexOf("/");
			const parent = index.idFor(cut < 0 ? "" : from.slice(0, cut));
			if (parent !== undefined) {
				index.set({
					id: op.folder_id,
					parent_id: parent,
					name: cut < 0 ? from : from.slice(cut + 1),
				});
			} else index.remove(op.folder_id);
			this.persistGateJournalSoon();
		}
		rlog().warn(
			"push",
			`Folder op refused (${why}): ${noteRef(from)} -> ${noteRef(to)}, renaming per file`,
		);
		// The server keeps its own folder at `to`. Say what happens: the
		// per-file fallback below moves the notes into it, and any whose name
		// is taken there is parked by `parkNameTaken` with its own notice.
		if (isNameTaken(why)) {
			new Notice(
				t(
					"A folder named {path} already exists on the server, so this folder's notes were moved into it",
					{ path: to },
				),
				10_000,
			);
		}
		const moved = this.descendantMoves(from, to);
		this.rekeyMoved(moved.map(([o, n]): [string, string] => [n, o]));
		for (const [o, n] of moved) {
			const file = this.app.vault.getAbstractFileByPath(n);
			if (file) await this.handleRenameNow(file, o);
		}
		this.onFolderOpLeft(to, false);
	}

	/** The server applied our op, so its state is ours. If the disk is not
	 *  there (an inbound change moved the folder meanwhile), follow it back:
	 *  our own `folder_changed` echo is dropped, so nothing else would. A no-op
	 *  in the normal case, where the index already says `to`. The ack's seq
	 *  is recorded as a folder move away from `from`, the same fence an
	 *  inbound move sets (`predatesFolderMove`): a row fetched before the ack
	 *  still names `from`, and after a restart (no per-note fence) and the op
	 *  leaving the queue (no `movedFrom`) nothing else fences it (e2e test_107
	 *  restart case, backend run 45712364296). Not for a no-op (renamed away
	 *  and back while queued, from === to): the server acks it with the
	 *  vault's current seq, and nothing left `from`. */
	private async folderOpAcked(op: FolderOp, seq: number | null): Promise<void> {
		rlog().info("push", `Folder op acked: ${op.op} ${op.folder_id}`);
		if (op.from !== op.to) this.recordFolderMove(op.from, seq);
		await this.followFolderMoveInTurn({
			id: op.folder_id,
			parent_id: op.parent_id,
			name: op.name,
			seq,
		});
		this.onFolderOpLeft(op.to, true);
	}

	/** Engram#2523 S4: one op per folder rename. Exposed for main.ts wiring. */
	readonly folderOps = new FolderOps({
		send: (op) =>
			(!this.opsAwaitingIndex.has(op.folder_id) && this.folderOpPort?.(op)) ||
			Promise.resolve({ kind: "held" } as const),
		now: () => this.time.now(),
		vaultId: () => this.settings.vaultId ?? null,
		fallback: (op, why) => this.folderOpFallback(op, why),
		acked: (op, seq) => this.folderOpAcked(op, seq),
		apply: (change) => this.followFolderMoveInTurn(change),
		persist: () => this.persistGateJournalSoon(),
	});
	private folderOpPort: ((op: FolderOp) => Promise<FolderOpResult>) | null = null;

	/** Folder moves the server made, one at a time. The index has a move before the
	 *  disk does, so a next one that is applied in between finds no folder to move
	 *  and puts the index back. The first rename then ends as one the user made:
	 *  it was sent to the server, and undid the other device's (#868). */
	private followFolderMoveInTurn(change: FolderChange): Promise<void> {
		const switched = this.vaultFence();
		return this.serial.run("folders", async () => {
			if (!switched()) await this.followFolderMoveOnDisk(change);
		});
	}

	/** A `folder_changed` event from the sync topic. Ignored with folder ops
	 *  off (as on main). Our own echo is dropped by `device_id`, the key the
	 *  server already stamps on note broadcasts. */
	async onFolderChanged(change: FolderChange): Promise<void> {
		if (!this.folderOps.enabled() || this.syncBlocked) return; // the manifest re-teaches it
		if (this.deviceId && change.device_id === this.deviceId) {
			rlog().info("ws", `Echo skip (own device): folder ${change.id}`);
			return;
		}
		// On the note stream's lane, in arrival order. The backend sends
		// folder_changed FIRST since Engram#2615; this lane guards the legacy
		// order, where each moved attachment's delete(old) + upsert(new) came
		// BEFORE it. Run beside them, the folder's vault.rename landed while the
		// delete's trashFile was in flight, so the trash hit the NEW path, whose
		// vault delete event is not engine-marked, and went out as a real DELETE:
		// the attachment was lost on the server and every vault (e2e test_107).
		const vault = this.settings.vaultId;
		await this.serial.run("stream", async () => {
			if (vault !== this.settings.vaultId) return;
			await this.folderOps.inbound(change);
			await this.retryStuckMoves();
		});
	}

	/** The manifest's `folders` list: move every folder whose server path
	 *  differs from where this device has it (through the hold), then learn the
	 *  rows. Shallowest first, so a moved parent carries its children and their
	 *  own rows then read as already in place.
	 *
	 *  Not gated on `features.folder_ops`: the list is itself the capability
	 *  signal, and the features reply (user topic, best effort) can land after
	 *  the first catch-up of a restart, whose delete pass would otherwise trash
	 *  every file of a folder moved elsewhere and download it again. */
	/** `switched` is the `vaultFence` taken BEFORE the manifest was read: a
	 *  switch since then (or at any await below) makes the rows the old
	 *  vault's, and learning or following them would carry that vault's
	 *  folders into the new one. */
	private syncManifestFolders(
		manifest: ManifestResponse | null,
		switched: () => boolean = this.vaultFence(),
	): Promise<void> {
		return this.serial.run("folders", () =>
			this.applyManifestFolders(manifest, undefined, switched),
		);
	}

	/** `syncManifestFolders` for a caller whose turn it is already. `live`: the
	 *  change that named a folder this device never learned. */
	private async applyManifestFolders(
		manifest: ManifestResponse | null,
		live: FolderChange | undefined,
		switched: () => boolean,
	): Promise<void> {
		const rows = manifest?.folders;
		if (!rows) return;
		if (switched()) return;
		this.serverSentFolders = true;
		if (!this.syncBlocked) {
			const valid = rows.filter(isFolderRow); // the one row rule
			const server = new FolderIndex();
			server.load(valid);
			const moves = valid
				.map((r) => ({ row: r, at: server.pathFor(r.id) }))
				.filter((m): m is { row: FolderRow; at: string } => m.at !== null)
				.sort((a, b) => a.at.split("/").length - b.at.split("/").length);
			// Read before a move followed since: its rows would move that folder back.
			// The next manifest has both.
			const readAt = manifest?.change_seq;
			if (
				readAt !== undefined &&
				moves.some((m) => this.predatesFolderMove(`${m.at}/_`, readAt))
			)
				return;
			let direct: Map<string, { id: string; name: string; path: string }[]> | null = null;
			let lowest: Map<string, number> | null = null;
			let heldIn: Map<string, Set<string>> | null = null;
			let serverPaths: Set<string> | null = null;
			for (const { row, at } of moves) {
				const here = this.folderOps.index.pathFor(row.id);
				// The move's seq fences stale rows naming the old path: the live
				// event's own, else one from the manifest.
				const seqFrom = (from: string) => {
					if (row.id === live?.id) return live.seq;
					lowest ??= lowestSeqByFolder(manifest);
					return this.manifestMoveSeq(manifest, lowest, from, at);
				};
				// A folder with OUR op pending: the manifest is the server's state
				// from before that op, not another writer. Holding it would let its
				// expiry undo the user's own move; the op's answer settles it.
				if (this.folderOps.hasPending(row.id)) continue;
				// Before the manifest delete pass, which would otherwise trash every
				// file of the moved folder.
				// Its new parents are learned first: a move into parents made with
				// it (REST `A/Src -> A/NP/Inner/Src`) otherwise read no target,
				// learned the row, moved nothing, and the emptied old folder stayed
				// (0.106.0 staging matrix B, control row). The target stays the
				// index's, not the server's `at`: under a parent with OUR op
				// pending, the server path names the parent's old place and
				// following it undid the user's rename for every child.
				if (here !== null) {
					if (here !== at) {
						this.learnAncestors(row, server);
						await this.followFolderMoveOnDisk({ ...row, seq: seqFrom(here) });
						if (switched()) return;
					}
					continue;
				}
				// Never learned here, but already at the server's path: in place,
				// learn it so its children's moves can resolve (the rule
				// followFolderMoveOnDisk applies to a live change).
				if (this.app.vault.getAbstractFileByPath(at) instanceof TFolder) {
					this.learnAncestors(row, server);
					this.folderOps.index.set(row);
					continue;
				}
				// Never learned here (made over REST, MCP or the web app): where its
				// notes live on this device says where the folder is.
				direct ??= notesByFolder(manifest);
				heldIn ??= this.serverFoldersByLocalFolder(manifest);
				serverPaths ??= new Set(moves.map((m) => foldPath(m.at)));
				const was = this.localPathForFolder(at, direct.get(at) ?? [], heldIn, serverPaths);
				if (was === null || was === at) continue;
				this.learnAncestors(row, server);
				await this.followFolderMoveOnDisk(
					{ ...row, seq: seqFrom(was) },
					{ from: was, to: at },
				);
				if (switched()) return;
			}
		}
		this.learnFolders(rows);
	}

	/** Where a server folder this device never learned is here, from the
	 *  notes the server lists DIRECTLY in it: X when EVERY one of them this
	 *  device holds sits at `X/<its name>`, the same X for all, and at least
	 *  one is held. Otherwise null, and the folder is not learned.
	 *
	 *  Exact on purpose: what this answers is followed on disk and its re-keys
	 *  are published (rekeyMoved -> the id map -> the shared index the server
	 *  projects rows from), so a wrong answer is a folder merge on every
	 *  device. A path-tail match was that bug (e2e test_108 rename chain:
	 *  `c/sub/n2.md` vs `other/sub/n2.md` read as c = other, and c merged into
	 *  other). A nested match never counts: only direct children say where the
	 *  folder itself is.
	 *
	 *  X must be gone from the server (a folder still listed at X did not
	 *  move to S) and is never the vault root.
	 *
	 *  Both ways: every held note directly in X must also be listed directly
	 *  in S. Notes moved one by one out of X into a new folder S would
	 *  otherwise read as X = S, and the follow would carry X's other notes. */
	private localPathForFolder(
		at: string,
		notes: { id: string; name: string; path: string }[],
		heldIn: Map<string, Set<string>>,
		serverPaths: Set<string>,
	): string | null {
		let x: string | null = null;
		let held = 0;
		for (const n of notes) {
			const mine = this.fileOfNote(n.id, n.path);
			if (mine === null || !this.app.vault.getFileByPath?.(mine)) continue;
			const cut = mine.lastIndexOf("/");
			if (mine.slice(cut + 1) !== n.name) return null;
			const parent = cut < 0 ? "" : mine.slice(0, cut);
			if (x !== null && parent !== x) return null;
			x = parent;
			held++;
		}
		// The vault root is never a folder that moved.
		if (held === 0 || x === null || x === "") return null;
		// X still a folder on the server: S cannot be X moved. A note moved out
		// of a live folder would otherwise carry the whole folder (subfolders,
		// local-only drafts) with it. Compared case- and NFC-folded, so a
		// server `notes` also refuses a local `Notes`: this only refuses more.
		if (serverPaths.has(foldPath(x))) return null;
		const theirs = heldIn.get(x);
		return theirs?.size === 1 && theirs.has(at) ? x : null;
	}

	/** Local folder -> the server folders its held notes are listed in
	 *  directly, for `localPathForFolder`. O(notes), once per manifest. */
	private serverFoldersByLocalFolder(manifest: ManifestResponse): Map<string, Set<string>> {
		const out = new Map<string, Set<string>>();
		for (const n of manifest.notes ?? []) {
			if (!n.id) continue;
			const mine = this.fileOfNote(n.id, n.path);
			if (mine === null || !this.app.vault.getFileByPath?.(mine)) continue;
			const local = mine.includes("/") ? mine.slice(0, mine.lastIndexOf("/")) : "";
			const server = n.path.includes("/") ? n.path.slice(0, n.path.lastIndexOf("/")) : "";
			const set = out.get(local) ?? new Set<string>();
			set.add(server);
			out.set(local, set);
		}
		return out;
	}

	/** Where note `id`'s FILE is on this device, for the folder resolver. The
	 *  map can already answer `listed` (the server's re-key of a moved folder's
	 *  notes reaches the index before `folder_changed`) while the file is still
	 *  at the old path. Where it came from is a hint verified on disk, and a
	 *  path another note claims is never taken. */
	private fileOfNote(id: string, listed: string): string | null {
		const mine = this.noteIdMap?.pathForId(id) ?? null;
		if (mine !== listed || this.app.vault.getAbstractFileByPath(listed)) return mine;
		// The live record first; it is only 30 s long and never made on a
		// catch-up (the index room is not persisted, so a restart's first sync
		// is all adds), so then the verified fallback the materializer uses.
		const from = this.relocatedFrom.get(listed)?.from;
		const holder = from ? (this.noteIdMap?.get(from) ?? null) : null;
		if (from && (holder === null || holder === id) && this.app.vault.getFileByPath?.(from)) {
			return from;
		}
		return this.staleOriginFor(listed) ?? mine;
	}

	/** Teach the index the server rows above `row` that it lacks, so a move of
	 *  a folder this device never learned lands under a known parent. */
	private learnAncestors(row: FolderRow, server: FolderIndex): void {
		const rows = new Map(server.all().map((r) => [r.id, r]));
		for (let p = row.parent_id; p !== null; ) {
			const r = rows.get(p);
			if (!r) return;
			if (this.folderOps.index.pathFor(r.id) === null) this.folderOps.index.set(r);
			p = r.parent_id;
		}
	}

	/** A seq no lower than that of the server's folder move `from` -> `to`, which
	 *  the manifest does not name: the manifest's own. A note it lists in `from`
	 *  came there after the move, and its row must not count as older (#865). */
	private manifestMoveSeq(
		manifest: ManifestResponse | null | undefined,
		lowest: Map<string, number>,
		from: string,
		to: string,
	): number | undefined {
		const seq = manifest?.change_seq;
		if (seq === undefined || from === to) return seq;
		return Math.min(seq, lowest.get(from) ?? seq);
	}

	/** True while a manifest fetch resolves an unknown folder: the moves it
	 *  runs must not fetch again. */
	private resolvingFolders = false;

	/** A folder change naming a folder (or parent) this device never learned:
	 *  one manifest fetch teaches it, and moves the folder on disk when its
	 *  notes show where it is (`syncManifestFolders`). False when the manifest
	 *  could not be read; the caller then only learns the row. */
	private async followUnknownFolder(change: FolderChange): Promise<boolean> {
		this.resolvingFolders = true;
		try {
			const switched = this.vaultFence();
			const manifest = await this.api.getManifest();
			if (!manifest?.folders) return false;
			await this.applyManifestFolders(manifest, change, switched);
			return true;
		} catch (e) {
			rlog().warn("pull", `Unknown folder: manifest fetch failed: ${errMsg(e)}`);
			return false;
		} finally {
			this.resolvingFolders = false;
		}
	}

	/** The INDEX half of a server folder change, and the fallback when the
	 *  disk cannot follow it (`followFolderMoveOnDisk`): the index learns the
	 *  move, the files converge per note, and the old path is recorded as
	 *  moved away (`movedAwayFolders`) so the per-note moves that empty it can
	 *  remove it (`removeEmptyFolders`). */
	private async applyFolderChange(change: FolderChange, at?: FolderMovePaths): Promise<void> {
		const index = this.folderOps.index;
		if (change.deleted) {
			// Folder delete stays per note until the deletes overhaul (parked).
			index.remove(change.id);
			this.persistGateJournalSoon();
			this.folderFreed();
			return;
		}
		const { from, to } = at ?? this.folderMovePaths(change);
		index.set(change);
		this.persistGateJournalSoon();
		if (from === null || to === null) return;
		if (from !== to) await this.leaveMovedFolder(from, change.seq);
	}

	/** The server moved the folder away from `from`: record it as moved away
	 *  and remove what is already empty under it. The per-note moves may have
	 *  emptied it first (they can reach the stream lane first), so clean up now
	 *  as well as after each move. */
	private async leaveMovedFolder(from: string, seq: number | null | undefined): Promise<void> {
		this.movedAwayFolders.add(from);
		this.recordFolderMove(from, seq);
		const left = this.app.vault.getAbstractFileByPath(from);
		if (!(left instanceof TFolder)) return;
		const deepestFirst: string[] = [];
		const walk = (f: TFolder) => {
			for (const c of f.children) if (c instanceof TFolder) walk(c);
			deepestFirst.push(f.path);
		};
		walk(left);
		for (const f of deepestFirst) await this.removeEmptyFolders(`${f}/_`);
	}

	/** Follow a server folder move with ONE vault.rename (a live
	 *  folder_changed, a held one released, our own ack, or a manifest-detected
	 *  move), every descendant's bookkeeping moved first, so the child events
	 *  Obsidian then fires hit the Relay echo rule, and the per-note events the
	 *  server sends AFTER folder_changed find each file already at its new path
	 *  with its bookkeeping (no rewrite, no trash, no re-download). Requires the
	 *  backend's order with folder_changed FIRST: before that fix the attachment
	 *  legs arrived first and created the target, which is the occupied case.
	 *  Manifest moves run before the delete pass, which would otherwise trash
	 *  every file of a folder moved elsewhere. Target already on disk, or a
	 *  rename that throws: the bookkeeping stays at the new paths, each file
	 *  follows on its own, and the emptied old folder is removed as moved away. */
	private async followFolderMoveOnDisk(
		change: FolderChange,
		at?: FolderMovePaths,
	): Promise<void> {
		const index = this.folderOps.index;
		if (!at && !change.deleted && !this.resolvingFolders) {
			const known = this.folderMovePaths(change);
			// Already where the server puts it: nothing to find, no fetch.
			const inPlace =
				known.to !== null &&
				this.app.vault.getAbstractFileByPath(known.to) instanceof TFolder;
			if (
				(known.from === null || known.to === null) &&
				!inPlace &&
				(await this.followUnknownFolder(change))
			)
				return;
		}
		const { from, to } = at ?? this.folderMovePaths(change);
		const parent = to === null ? null : parentFolder(to);
		const folder = from === null ? null : this.app.vault.getAbstractFileByPath(from);
		if (
			from === null ||
			to === null ||
			from === to ||
			!(folder instanceof TFolder) ||
			this.shouldIgnore(from) ||
			this.shouldIgnore(to)
		) {
			return this.applyFolderChange(change, at);
		}
		const moved = this.descendantMoves(from, to);
		// A DIFFERENT note already at a new name (another id there, or a second
		// file): it keeps its id and its path, and the moved note lands beside
		// it as a conflict copy. Re-keying onto it evicted that note's id from
		// the shared index and handed its file to the moved note.
		const ids = this.noteIdMap;
		const clashes = moved.filter(([o, n]) => {
			const mine = ids?.get(o) ?? null;
			const theirs = ids?.get(n) ?? null;
			// Ids decide when both are known: the SAME note at both names is
			// not a clash with itself (it is deduped as a stuck move).
			if (mine !== null && theirs !== null) return mine !== theirs;
			return !!this.app.vault.getFileByPath?.(o) && !!this.app.vault.getAbstractFileByPath(n);
		});
		const free = moved.filter((p) => !clashes.includes(p));
		// The index moves BEFORE the rename: Obsidian fires the folder's own
		// rename event inside it, and the echo rule must already read it at `to`.
		index.set(change);
		this.persistGateJournalSoon();
		if (clashes.length === 0 && !this.app.vault.getAbstractFileByPath(to)) {
			// Bookkeeping first, for the same echo rule.
			this.rekeyMoved(free, false);
			try {
				if (parent) await this.ensureFolder(parent);
				this.assertInboundPath(to, "folder");
				await this.renameInVault(folder, from, to);
				this.recordFolderMove(from, change.seq);
				rlog().info(
					"pull",
					`Followed folder move: ${noteRef(from)} -> ${noteRef(to)} | ${moved.length} files`,
				);
				// The parents the folder left may now be empty (moved into new
				// parents and back): remove them as a per-note move does, else the
				// next catch-up seeds them as explicit server folders. The walk
				// keeps explicit folders and any with children.
				await this.tidyLeftFolders(from);
				return;
			} catch (e) {
				rlog().warn(
					"pull",
					`Folder move could not follow on disk (${noteRef(from)} -> ${noteRef(to)}): ${errMsg(e, to)}`,
				);
			}
			// Raced (this device's own flush made the target, e2e test_107
			// offline edit). The bookkeeping stays at the server's paths: putting
			// it back published the old paths into the index the server projects
			// from and undid the move on every device. The files follow one by
			// one; one that cannot is recorded so its next write moves it.
			for (const [o, n] of free) {
				if (!(await this.renameFollowingIdentity(o, n)))
					await this.noteStuck(o, ids?.get(n) ?? null, n);
			}
			await this.leaveMovedFolder(from, change.seq);
			return;
		}
		// The target was already there: each file moves FIRST and its
		// bookkeeping follows only if it did, so no id runs ahead of its file and
		// nothing claims the old path.
		// A file that cannot move still has its id follow the server (the pair
		// is not a clash, so no other note id holds the name, and the server
		// already holds the id there): the file catches up through its stuck
		// record.
		const done: [string, string][] = [];
		const stuck: [string, string | null, string][] = [];
		// A save in a file that is there before its id is that note's: with a new id
		// two notes had one file, and each undid the other's text (#865).
		const going: string[] = [];
		const goes = (o: string) => {
			const id = ids?.get(o);
			const file = this.app.vault.getFileByPath?.(o);
			if (!id || !file) return;
			this.followingFiles.set(id, file);
			going.push(id);
		};
		for (const [o, n] of free) {
			const id = ids?.get(o) ?? ids?.get(n) ?? null;
			goes(o);
			if (!(await this.renameFollowingIdentity(o, n)) && this.app.vault.getFileByPath?.(o)) {
				stuck.push([o, id, n]);
			}
			done.push([o, n]);
		}
		for (const [o, n] of clashes) {
			if (!this.app.vault.getFileByPath?.(o)) continue;
			const copy = stampedCopyPath(n, "conflict");
			goes(o);
			if (await this.renameFollowingIdentity(o, copy)) done.push([o, copy]);
		}
		this.rekeyMoved(done, false);
		// One that could not move stays its note's until the retry.
		for (const id of going) if (!this.fileOnItsWay(id)) this.followingFiles.delete(id);
		for (const [o, id, n] of stuck) await this.noteStuck(o, id, n);
		await this.leaveMovedFolder(from, change.seq);
	}

	/** `removeEmptyFolders` after a move that is done. A failed cleanup (folder
	 *  locked, or removed by another move) is not a failed move: the caller's
	 *  fallback would act on a source that is gone. */
	private async tidyLeftFolders(from: string): Promise<void> {
		try {
			await this.removeEmptyFolders(from);
		} catch (e) {
			rlog().warn(
				"pull",
				`Emptied parents of ${noteRef(from)} not removed: ${errMsg(e, from)}`,
			);
		}
	}

	/** Where folder `change.id` is in the index now, and where the change puts
	 *  it; null for either end the index cannot place. */
	private folderMovePaths(change: FolderChange): FolderMovePaths {
		const index = this.folderOps.index;
		const parent = index.pathFor(change.parent_id);
		return {
			from: index.pathFor(change.id),
			to: parent === null ? null : parent ? `${parent}/${change.name}` : change.name,
		};
	}

	/** Old paths of folders the server moved (folder_changed or the manifest
	 *  list). A hiding layer for `removeEmptyFolders`: it lets an emptied
	 *  folder be removed even though it is still in the local explicit-folder
	 *  set (the server already moved it). Cleared per path when the folder is
	 *  removed, when the USER creates a folder at or under it (re-made
	 *  it: review @ 23b5eee2 LOW-4), when the server lists it as an explicit
	 *  folder again (`syncExplicitFolders`), and on vault switch. */
	private movedAwayFolders = this.track(["vault", "destroy"], new Set<string>());

	/** Old path -> seq of the server folder move that left it. A row naming a
	 *  path under it with a LOWER seq predates the move: it is a stale claim
	 *  and lands where the note lives now (`isStalePathClaim`), so it cannot
	 *  move the note back into a re-made old folder. The per-note seq mark
	 *  cannot fence it (a folder move leaves each note's mark where it was),
	 *  and raising that mark would drop the same row replayed at the new path.
	 *  Not cleared with `movedAwayFolders`: the stale row can arrive after the
	 *  emptied folder is gone. It only ever hides rows older than the move, so
	 *  it needs no other clearing event than a vault switch. */
	private folderMoveSeqs = this.track(["vault", "destroy"], new Map<string, number>());

	private recordFolderMove(from: string, seq: number | null | undefined): void {
		if (typeof seq !== "number" || !Number.isInteger(seq)) return;
		const prev = this.folderMoveSeqs.get(from);
		if (prev === undefined || seq > prev) this.folderMoveSeqs.set(from, seq);
	}

	/** A seq-bearing row at `path` older than a server folder move away from
	 *  any folder above it. Walks the path's ancestors, O(path depth), never
	 *  the recorded moves. ANY ancestor moved after the row makes it stale, not
	 *  just the deepest: a row under A/B written after A/B moved is still older
	 *  than a later move of A itself. */
	private predatesFolderMove(path: string, seq: number): boolean {
		for (let i = path.lastIndexOf("/"); i > 0; i = path.lastIndexOf("/", i - 1)) {
			const moveSeq = this.folderMoveSeqs.get(path.slice(0, i));
			if (moveSeq !== undefined && seq < moveSeq) return true;
		}
		return false;
	}

	/** A folder now exists at `folder`: no moved-away entry may cover it, or
	 *  sit under it. */
	private forgetMovedAway(folder: string): void {
		for (const p of [...this.movedAwayFolders]) {
			if (p === folder || p.startsWith(`${folder}/`) || folder.startsWith(`${p}/`)) {
				this.movedAwayFolders.delete(p);
			}
		}
	}

	private isMovedAway(folder: string): boolean {
		for (const p of this.movedAwayFolders) {
			if (folder === p || folder.startsWith(`${p}/`)) return true;
		}
		return false;
	}

	/** A manifest `folders` list arrived this session: the server speaks
	 *  folders even before (or without) `features.folder_ops`. Session state,
	 *  never persisted, so a flag-off server behaves exactly as main. */
	private serverSentFolders = false;

	/** `index_v1` from this vault's sync join reply (S5 stamps it per vault).
	 *  Per vault: a vault switch turns it off until the new vault's join says. */
	private indexV1 = false;
	setIndexV1(on: boolean): void {
		this.indexV1 = on;
	}
	private readonly fileMetaV1 = new FileMetaV1Writer(
		() => this.noteIdMap?.store.doc ?? null,
		() => this.indexV1 && this.folderOps.enabled(),
	);

	/** `features.folder_ops` from the join reply. */
	async setFolderOpsEnabled(on: boolean): Promise<void> {
		await this.folderOps.setFeature(on);
		// Queued ops are probed even when the reply says off: the answer, not
		// the flag, decides whether they go per file (FolderOps.setFeature).
		if (this.folderOps.enabled() || this.folderOps.all().length > 0) {
			await this.folderOps.onReconnect();
		}
		await this.retryStuckMoves();
	}

	/** Learn the server's folder rows (manifest `folders`). */
	learnFolders(rows: FolderRow[] | undefined): void {
		if (rows) this.folderOps.learnServerRows(rows, "list");
	}

	/** A server-returned ancestor chain (`folders`, root-first, root parent
	 *  null) from `POST /folders` or the `crdt_create` reply: learn every id in
	 *  it, so a move into a folder created this session goes by id. */
	learnFolderChain(rows: FolderRow[] | undefined): void {
		if (rows?.length) this.folderOps.learnServerRows(rows, "chain");
	}

	/** The `crdt_create` reply named the server's folder for `notePath`. */
	learnFolderOf(notePath: string, folderId: string | null): void {
		const p = normalizePath(notePath);
		const cut = p.lastIndexOf("/");
		if (cut < 0 || folderId === null) return; // root has no row
		this.folderOps.learnServerLeaf(p.slice(0, cut), folderId);
	}

	/** The persisted folder index (rows + their vault), and its restore. */
	exportFolderIndex(): FolderIndexSnapshot {
		return {
			vaultId: this.settings.vaultId ?? null,
			rows: this.folderOps.index.all(),
			stuck: [...this.stuckMoves].map(([from, m]) => ({
				from,
				id: m.id,
				...(m.to !== undefined ? { to: m.to } : {}),
				hash: m.hash,
				tries: m.tries,
				since: m.since,
			})),
		};
	}

	restoreFolderIndex(saved: FolderIndexSnapshot | undefined): void {
		if (saved && saved.vaultId === (this.settings.vaultId ?? null)) {
			this.folderOps.index.load(saved.rows);
			for (const m of saved.stuck ?? []) {
				if (typeof m?.from !== "string") continue;
				// A note by its id, an attachment by its row's path.
				const id = typeof m.id === "string" ? m.id : null;
				if (id === null && typeof m.to !== "string") continue;
				if (typeof m.hash !== "number") continue;
				// Verified against the file at the first retry: contents are not
				// readable this early in load.
				this.stuckMoves.set(m.from, {
					id,
					...(id === null ? { to: m.to } : {}),
					hash: m.hash,
					tries: m.tries ?? 0,
					since: m.since ?? this.time.now(),
					restored: true,
				});
			}
		}
	}

	/** Files a followed folder move could not carry: old path -> the note whose
	 *  file it is. The race that strands one leaves no other record (the old
	 *  file has no id and no sync row), so without this an idle note sat at the
	 *  old path for good and a push sweep would upload it as a NEW note.
	 *
	 *  Only the note id is kept, never a target path: the id map is the
	 *  authority for where the note is and already tracks every later server
	 *  move (a stored path went stale on the next one). Persisted with the
	 *  folder index; retried on reconnect, after folder_changed and before
	 *  every push sweep; `pushFile` refuses the old file meanwhile. Cleared when
	 *  resolved, when the file leaves the old path, when the id has no path any
	 *  more, after `STUCK_MAX_TRIES` / `STUCK_MAX_AGE_MS` (conflict copy), and
	 *  on vault switch. A restored record whose file no longer matches `hash`
	 *  is dropped (the user replaced the file). */
	private stuckMoves = this.track(["vault", "destroy"], new Map<string, StuckRecord>());

	/** Record a stuck move. A note is found again by its id. An attachment has
	 *  none: it is found by its sync row's path `to`, which `renamePath` (every
	 *  row move goes through it) keeps current across later server moves.
	 *  Without the record the old file is untracked and a push sweep uploads
	 *  it at the old path (a duplicate, the e2e test_108 class). A NOTE with no
	 *  id has nothing to follow and takes the normal path. */
	private async noteStuck(from: string, id: string | null, to: string): Promise<void> {
		const file = this.app.vault.getFileByPath?.(from);
		if (!file || (!id && !this.isBinaryFile(file))) return;
		try {
			const switched = this.vaultFence();
			const hash = await this.stuckHash(file);
			if (switched()) return;
			this.stuckMoves.set(normalizePath(from), {
				id,
				...(id === null ? { to: normalizePath(to) } : {}),
				hash,
				tries: 0,
				since: this.time.now(),
			});
			this.persistGateJournalSoon();
		} catch (e) {
			// Unreadable now: the follow still finishes; the file takes the
			// normal path, as one with no note id does.
			rlog().warn("pull", `Stuck move not recorded (${noteRef(from)}): ${errMsg(e, from)}`);
		}
	}

	/** Content hash a stuck record is checked against (the same one the
	 *  sync row holds for that kind of file). */
	private async stuckHash(file: TFile): Promise<number> {
		return this.isBinaryFile(file)
			? fnv1aBase64(await this.app.vault.readBinary(file))
			: fnv1a(await this.app.vault.read(file));
	}

	/** The file left the old path (deleted or moved by the user or by us). */
	private forgetStuckMove(path: string): void {
		this.clearStuckIssue(path);
		if (this.stuckMoves.delete(normalizePath(path))) this.persistGateJournalSoon();
	}

	/** Drop the Sync Center card of a stuck file once its record is done with:
	 *  it must not outlive the file. `conflict` is an attachment's at the retry
	 *  cap (`resolveStuckAttachment`), `copy_failed` a note's (`keepText`). */
	private clearStuckIssue(path: string): void {
		const p = normalizePath(path);
		const card = this.issues.get(p)?.category;
		if (card === "conflict" || card === "copy_failed") this.issues.clear(p);
	}

	private stuckRetry: Promise<void> | null = null;

	/** Resolve every stuck move (see `stuckMoves`). */
	retryStuckMoves(): Promise<void> {
		if (this.stuckMoves.size === 0) return Promise.resolve();
		this.stuckRetry ??= this.resolveStuckMoves().finally(() => {
			this.stuckRetry = null;
		});
		return this.stuckRetry;
	}

	private async resolveStuckMoves(): Promise<void> {
		for (const [from, rec] of [...this.stuckMoves]) {
			try {
				if (await this.resolveStuckMove(from, rec)) {
					this.stuckMoves.delete(from);
					this.clearStuckIssue(from);
				}
			} catch (e) {
				rlog().warn(
					"pull",
					`Stuck move retry failed (${noteRef(from)}): ${errMsg(e, from)}`,
				);
			}
		}
		this.persistGateJournalSoon();
	}

	/** True when the record is done with. Target free: the file follows. The
	 *  same note already there with the same bytes: the old copy goes.
	 *  Anything else at the target, or the retry cap reached: a conflict copy
	 *  of the old file beside it, never a claim on it. */
	private async resolveStuckMove(from: string, rec: StuckRecord): Promise<boolean> {
		const file = isVaultPath(from) ? this.app.vault.getFileByPath?.(from) : null;
		if (!file) {
			this.clearStuckIssue(from);
			return true;
		}
		if (rec.id === null) return this.resolveStuckAttachment(from, file, rec);
		const text = await this.app.vault.read(file);
		if (rec.restored && fnv1a(text) !== rec.hash) return true; // replaced while off
		rec.restored = false;
		const to = this.noteIdMap?.pathForId(rec.id) ?? null;
		// The note is gone from the index (deleted on the server): nothing to
		// follow, the normal path handles the file.
		if (to === null || to === from) return true;
		const at = this.app.vault.getAbstractFileByPath(to);
		if (!at) {
			if (await this.renameFollowingIdentity(from, to)) return true;
			rec.tries++;
			const capped =
				rec.tries >= STUCK_MAX_TRIES || this.time.now() - rec.since >= STUCK_MAX_AGE_MS;
			if (!capped) return false;
			rlog().warn(
				"pull",
				`Stuck move gave up after ${rec.tries} tries: ${noteRef(from)} -> ${noteRef(to)}, keeping it as a conflict copy`,
			);
			await this.keepHeldText(to, text);
			await this.trashKeeping(file, text, to);
			return true;
		}
		const same = at instanceof TFile && (await this.app.vault.read(at)) === text;
		if (!same) {
			// The copy already made for this text, when an earlier try made one:
			// the trash below can fail on every retry.
			const copy = await this.keepHeldText(to, text);
			rlog().warn(
				"pull",
				`Stuck move: ${noteRef(to)} is taken, kept the old file as ${noteRef(copy)}`,
			);
		}
		await this.trashKeeping(file, text, to);
		return true;
	}

	/** `resolveStuckMove` for an attachment. Bytes cannot be merged: a target
	 *  holding the same bytes (compared in full, read fresh) means the old copy
	 *  goes; anything else at the target keeps the old file as a conflict copy
	 *  beside it. Every failed attempt counts toward the cap, and past the cap
	 *  the old file is kept as a conflict copy, or, when even that rename
	 *  fails, raised as a Sync Center issue: the record stays (so the file is
	 *  never uploaded at the old path) and the retries go on. */
	private async resolveStuckAttachment(
		from: string,
		file: TFile,
		rec: StuckRecord,
	): Promise<boolean> {
		const done = () => {
			this.clearStuckIssue(from);
			return true;
		};
		const to = rec.to;
		// The row is gone (deleted on the server): the normal path handles it.
		if (!to || to === from || !this.syncState.has(to)) return done();
		const bytes = await this.app.vault.readBinary(file);
		if (rec.restored && fnv1aBase64(bytes) !== rec.hash) return done(); // replaced while off
		rec.restored = false;
		const at = this.app.vault.getAbstractFileByPath(to);
		if (
			at instanceof TFile &&
			this.arrayBuffersEqual(await this.app.vault.readBinary(at), bytes)
		) {
			// Re-read right before the trash: bytes written into the old file
			// meanwhile are not the target's, and fall through to a copy.
			if (this.arrayBuffersEqual(await this.app.vault.readBinary(file), bytes)) {
				await this.trashRemotelyDeleted(file);
				await this.removeEmptyFolders(from);
				return done();
			}
		}
		const copy = stampedCopyPath(to, "conflict");
		if (await this.renameFollowingIdentity(from, at ? copy : to)) return done();
		rec.tries++;
		const capped =
			rec.tries >= STUCK_MAX_TRIES || this.time.now() - rec.since >= STUCK_MAX_AGE_MS;
		if (!capped) return false;
		rlog().warn(
			"pull",
			`Stuck move gave up after ${rec.tries} tries: ${noteRef(from)} -> ${noteRef(to)}, keeping it as a conflict copy`,
		);
		if (!at && (await this.renameFollowingIdentity(from, copy))) return done();
		const now = Date.now();
		this.issues.record({
			path: from,
			kind: "attachment",
			category: "conflict",
			message: `Could not move to ${to} after a folder move`,
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		return false;
	}

	/** Trash the old copy of a moved note, unless it changed since `text` was
	 *  read (an edit typed into it meanwhile): then that edit is kept as a
	 *  conflict copy beside `to` first. Does nothing more once `switched` (the
	 *  caller's vault fence) says the vault changed. */
	private async trashKeeping(
		file: TFile,
		text: string,
		to: string,
		switched: () => boolean = () => false,
		/** Is a text that landed since an edit? Not asked: it is. */
		isEdit: (text: string) => Promise<boolean> = async () => true,
	): Promise<void> {
		const from = file.path;
		// Again after each copy: a save can land while one is written.
		let kept = text;
		for (let tries = 0; tries < 5; tries++) {
			const now = await this.app.vault.read(file);
			if (switched()) return;
			if (now === kept) break;
			const edit = await isEdit(now);
			if (switched()) return; // asking can load the doc
			if (edit) await this.writeDriftConflictCopy(to, now);
			if (switched()) return;
			kept = now;
		}
		if (file.path !== from) return; // moved on: not the file that was to go
		await this.trashRemotelyDeleted(file);
		await this.removeEmptyFolders(from);
	}

	/** The server took a note create at `path` (a create is also how a note
	 *  moves): write its filemeta_v1 entry `{ folder_id, name }`, after the ack
	 *  as v0 does. Nothing when folder ops are off or the folder has no server
	 *  id yet.
	 *
	 *  Deviation from the S4 plan, on purpose: an unknown folder is NOT given a
	 *  client-minted `folder_op create` first. A folder the server has never
	 *  seen cannot have been renamed by anyone, so path placement lands the
	 *  note in the same place, and the reply's `folder_id` teaches the id. */
	claimNote(path: string, noteId: string): void {
		if (!this.folderOps.enabled()) return;
		const p = normalizePath(path);
		const cut = p.lastIndexOf("/");
		const id = this.folderOps.index.idFor(cut < 0 ? "" : p.slice(0, cut));
		if (id === undefined) return;
		this.fileMetaV1.note(noteId, id, cut < 0 ? p : p.slice(cut + 1));
	}

	private async handleRenameNow(file: TAbstractFile, oldPath: string): Promise<void> {
		this.clearNameTaken(oldPath);
		// Relay echo rule (Relay SharedFolder.ts notifyVaultRename): a child whose
		// bookkeeping a folder op already moved to its new path has nothing left
		// to send. A state check, not a marker: it reads the truth, so it needs
		// no expiry and also covers child events from a later tick (R4). Active
		// once the server speaks folders THIS session (the flag, or a manifest
		// `folders` list, which moves folders before the flag has landed); on a
		// server without them, as on main, it never runs, persisted index or not.
		if (
			(this.folderOps.enabled() || this.serverSentFolders) &&
			file instanceof TFile &&
			this.alreadyMovedLocally(oldPath, file.path)
		) {
			return;
		}
		if (this.syncBlocked) {
			devLog().log("sync-blocked", "handleRename deferred — gate closed");
			this.reportBlockedEdit();
		}
		// A folder renamed onto a path whose delete failed earlier now exists.
		if (file instanceof TFolder) {
			this.failedFolderDeletes.delete(cleanFolderPath(file.path));
			this.folderRenames.rename(oldPath, file.path, file.children.length);
			await this.renameExplicitFolders(oldPath, file.path);
		}
		if (!this.isSyncable(file)) return;

		// ECHO GUARD: this rename is the engine's own, applied to follow a remote
		// peer's rename (`moveIfIdRelocated`). Obsidian cannot tell that move from
		// a user drag — it fires the same vault event — so without this the move
		// is pushed back as a fresh rename, and the two devices trade renames.
		// The id map, base and sync-state were all re-keyed by the mover before
		// the rename was applied, so there is nothing left to do here. Checked at
		// event time even when gated: the marker expires, so a replay could no
		// longer tell.
		if (this.files.has(normalizePath(oldPath), "remotelyRenamed")) {
			this.files.clearMarker(normalizePath(oldPath), "remotelyRenamed");
			this.files.clearMarker(normalizePath(file.path), "remotelyRenamed");
			rlog().info(
				"vault",
				`Rename echo suppressed (engine applied a remote rename): ${noteRef(oldPath)} -> ${noteRef(file.path)}`,
			);
			return;
		}

		if (this.gateHolds()) {
			this.journalGateEvent({ op: "rename", oldPath, path: file.path });
			this.kickGateReplay();
			return;
		}
		const needsPush = await this.renameSyncedPath(oldPath, file.path);

		// Push new path if it isn't ignored (and the server did not already move it)
		if (needsPush && !this.holdsBackUpload(file)) {
			// Refused or failed, and not queued: the server keeps the old path, so
			// the old-path claims are current again. A plain false (in flight,
			// deferred) will still be sent; keep the fence.
			let report: PushReport | undefined;
			const sent = await this.pushFile(file, false, false, undefined, (r) => {
				report = r;
			});
			if (!sent && report) this.dropPendingLocalMove(file.path);
		}
	}

	/** Is `path` where an unconfirmed local move put a file: under a pending
	 *  folder op's target, or a note's pending local move (the rename fence)?
	 *  O(pending folder ops) per path: the fence is looked up by the path's
	 *  note id, never scanned, since the delete pass calls this per vault file
	 *  and a big folder op fences thousands of notes (review LOW-6 on #689). */
	private isPendingLocalMoveTarget(path: string): boolean {
		if (this.folderOps.coversTarget(path)) return true;
		const id = this.noteIdMap?.get(path);
		return id != null && this.pendingLocalMoves.get(id)?.path === path;
	}

	/** Nothing is left at `oldPath` and the note or attachment is already
	 *  known at `newPath` (the Relay echo rule's state check). */
	private alreadyMovedLocally(oldPath: string, newPath: string): boolean {
		const from = normalizePath(oldPath);
		const to = normalizePath(newPath);
		if (this.syncState.has(from) || this.noteIdMap?.get(from)) return false;
		// What is known there is a note that leaves it: its own rename or delete still waits.
		if (this.waitingLeaves.has(to)) return false;
		return this.syncState.has(to) || this.noteIdMap?.get(to) != null;
	}

	/** The note of the file the user just renamed, also when a remote folder move
	 *  has its id under another path at that moment. */
	private noteBeforeRename(oldPath: string, newPath: string): string | null {
		const file = this.app.vault.getFileByPath?.(normalizePath(newPath));
		return this.noteIdMap?.get(oldPath) ?? (file ? this.noteOnItsWay(file) : null);
	}

	/** Where the row and the base of the file the user just renamed from `oldPath`
	 *  are. A folder move by another device takes them ahead of the disk: a rename
	 *  in that moment has to bring them back to the file. Left there, the file had
	 *  no row and no server head, so its unsynced edit passed for the body of a new
	 *  note and the server's text was written over it (#868). */
	private rowPathBeforeRename(oldPath: string, id: string | null): string {
		const from = normalizePath(oldPath);
		const next = id ? this.noteIdMap?.pathForId(id) : null;
		if (!next || this.syncState.has(from)) return from;
		const ahead = normalizePath(next);
		return this.app.vault.getAbstractFileByPath(ahead) ? from : ahead;
	}

	/** The bookkeeping + old-leg half of a vault rename, keyed by path so the
	 *  gate-window replay (#247) can apply renames in event order and push only
	 *  the final paths. Callers own the gate, syncable and echo checks.
	 *  Returns false when the new path needs no push: the server already moved
	 *  the attachment row there (`moveAttachmentRow`). */
	private async renameSyncedPath(oldPath: string, newPath: string): Promise<boolean> {
		const isBinary = this.isBinaryPath(newPath);

		// Cancel any push still armed under the OLD path. Capturing armedPath at
		// arm time stops it leaking the map entry, but a surviving timer is still
		// wrong: handleDelete cancels by CURRENT path so it can no longer reach
		// this one (rename-then-delete inside the window pushes a file the user
		// just deleted), and it fires without the shouldIgnore(newPath) guard
		// the caller applies to its push (renaming INTO an ignored folder still
		// pushes).
		const armed = this.debounceTimers.get(oldPath);
		if (armed) {
			this.time.clearTimeout(armed);
			this.debounceTimers.delete(oldPath);
			this.emitStatus();
		}

		// Keep the note_id mapping stable across the rename (Task 5) — the id
		// itself never changes on a rename, only the path key it's filed under.
		// A no-op if oldPath has no entry (attachments, or a note never pushed).
		const noteId = isBinary ? null : this.noteBeforeRename(oldPath, newPath);
		const rowAt = isBinary ? normalizePath(oldPath) : this.rowPathBeforeRename(oldPath, noteId);
		if (!isBinary) {
			const idAt = this.noteIdMap?.get(oldPath)
				? oldPath
				: noteId && this.noteIdMap?.pathForId(noteId);
			this.noteIdMap?.rename(idAt || rowAt, newPath);
			this.notePendingLocalMove(oldPath, newPath);
		}

		// Delete old path if it wasn't ignored.
		// EVIDENCE RULE (#416, review finding 3): the old-leg delete is a real
		// server deletion keyed by path — without recorded sync evidence for
		// oldPath this device has no standing to issue it (the incident's
		// lost-bookkeeping state re-enters through renames otherwise). A skipped
		// old-leg delete costs a stale server copy that the next pull surfaces;
		// a wrong one deletes another device's data. Known accepted cost (#419
		// pre-merge review): attachments synced before attachment stamping
		// existed have no row, so their first rename leaves the old server path
		// behind until a pull reconciles it — safe-direction, self-healing.
		const hadOldEvidence = this.syncState.has(normalizePath(oldPath));
		// A debt not paid yet moves along: the old path was never tracked then.
		const from = normalizePath(oldPath);
		const to = normalizePath(newPath);
		if (this.owedUploads.delete(from) || this.isTracked(from)) this.owedUploads.add(to);
		// One vault for the send and the re-queue (see deleteSyncedPath).
		const renameVaultId = this.settings.vaultId ?? undefined;
		// Engram#2523 S4: move the attachment row instead of deleting it and
		// uploading the bytes again. The move is destructive at the old path, so
		// it needs the same evidence the old-leg delete does.
		let oldLegGone = false;
		if (
			isBinary &&
			hadOldEvidence &&
			!this.shouldIgnore(oldPath) &&
			!this.shouldIgnore(newPath)
		) {
			const moved = await this.moveAttachmentRow(oldPath, newPath);
			if (moved === "moved") return false;
			oldLegGone = moved === "gone";
		}
		// On disk before the old path goes: closed between the two, the next
		// session would skip the file here and the server would have no copy.
		if (isBinary && this.isUnsentOwedUpload(to)) {
			await this.saveData({}).catch((e) => {
				rlog().warn("push", `Owed upload not saved: ${errMsg(e, newPath)}`);
			});
		}
		if (!this.shouldIgnore(oldPath) && !oldLegGone) {
			try {
				if (isBinary) {
					if (hadOldEvidence) {
						await this.api.deleteAttachment(oldPath, renameVaultId ?? null);
						this.goOnline();
					} else {
						rlog().warn(
							"push",
							`Rename old-leg delete REFUSED (no sync evidence): ${noteRef(oldPath)}`,
						);
					}
				} else if (this.isCrdtEligiblePath(newPath)) {
					// Phase E2 (rename-as-move): NO tombstone (markdown AND canvas since
					// #306 — a rename keeps the extension, so gating on the new file's
					// eligibility is equivalent to the old path's). The pushFile below
					// sends `crdt_create` for the SAME id at the new path and the
					// backend relocates the live row in place
					// (genesis_relocate_live -> move_note, :announce_moved fan-out);
					// receivers move their local file via the id-keyed relocation
					// (moveIfIdRelocated), same as a REST rename's :moved leg. The
					// old tombstone->resurrect dance is gone with two hazards it
					// carried: the #970 delete-wins window could eat a rename as a
					// recreate-after-delete, and the delete+create pair could
					// coalesce on the docId-keyed CrdtOpQueue (the test_10 class).
				} else if (hadOldEvidence) {
					// Defensive fallback (unreachable for current syncable text — md +
					// canvas both rename-as-move above; kept for a future REST-only type).
					await this.api.deleteNote(oldPath);
					this.goOnline();
				} else {
					rlog().warn(
						"push",
						`Rename old-leg delete REFUSED (no sync evidence): ${noteRef(oldPath)}`,
					);
				}
				// Task 6 (note_id-keyed CRDT): a rename must NOT tear down the CRDT
				// doc. Its key is now the note's stable note_id (unchanged by a
				// rename — only the path above it moves, via noteIdMap.rename), so
				// the same doc/IndexedDB entry keeps serving the note at its new
				// path with its live history intact. Closing it here (the old
				// path-keyed behavior) would destroy that history on every rename —
				// the exact bug this rework exists to fix.
			} catch (e) {
				// 404 means already deleted — treat as success.
				if (isAlreadyGone(e)) {
					this.goOnline();
				} else {
					// biome-ignore lint/suspicious/noConsole: error boundary
					console.error("Engram Sync: failed to delete old path %s", oldPath, e);
					rlog().error(
						"push",
						`Rename old-leg delete failed (queued): ${noteRef(oldPath)} | ${errMsg(e, oldPath)}`,
					);
					await this.enqueueChange({
						path: oldPath,
						action: "delete",
						kind: isBinary ? "attachment" : "note",
						timestamp: Date.now(),
						vaultId: renameVaultId,
						// Provably equal to `true` today (refused legs never call out),
						// but kept code-derived so a future throwing edit inside the
						// refusal legs cannot silently stamp evidence (round-3 review).
						evidenced: hadOldEvidence,
					});
					this.maybeGoOffline(e);
				}
			}
		}

		// Move base content entry to new path before pushing
		if (!isBinary) {
			this.baseStore?.rename(rowAt, normalizePath(newPath));
			// Move the sync-state entry to the new path. The OLD key must go: its
			// recorded content hash is stale there, and left behind it
			// echo-suppresses a later create at the old path whose content happens
			// to hash the same (rename a note away, then make a new note with
			// identical content at the old path — the new note's push is skipped
			// and it never syncs). The row itself is the NOTE's evidence and moves
			// with it, so a delete before the new-path push lands is not refused.
			// (The base moved with the note via baseStore.rename above; deleting it
			// here would erase the just-renamed entry.)
			this.renamePath(rowAt, normalizePath(newPath), "local");
			// Un-confirm the id so pushFile below takes the `crdt_create` genesis
			// branch (not the crdt_msg edit branch, which carries no path and
			// can't move the row): the create for a LIVE id at the new path IS
			// the relocation server-side (Phase E2, genesis_relocate_live).
			this.unconfirmNoteId(this.noteIdMap?.get(newPath) ?? null);
		}
		return true;
	}

	/** `POST /attachments/rename` for a local attachment rename. The sync row
	 *  moves only after the server confirms (accepted cost: a server upsert
	 *  broadcast that beats the reply can download the bytes once). `gone` =
	 *  404, the server has nothing at
	 *  the old path (upload at the new one, no delete). `failed` = any other
	 *  refusal or error: the caller runs today's delete-plus-upload, which owns
	 *  the 402 plan gate and the durable queue. */
	private async moveAttachmentRow(
		oldPath: string,
		newPath: string,
	): Promise<"moved" | "gone" | "failed"> {
		try {
			await this.api.renameAttachment(oldPath, newPath);
		} catch (e) {
			const gone = isHttpStatus(e, 404);
			const next = gone ? "upload" : "delete + upload";
			rlog().warn(
				"push",
				`Attachment move refused (${next}): ${noteRef(oldPath)} -> ${noteRef(newPath)} | ${errMsg(e, oldPath)}`,
			);
			return gone ? "gone" : "failed";
		}
		// Only once the server has it there: a manifest read before that lists
		// the old path, and a row already at the new one could get its file
		// trashed by the delete pass.
		this.renamePath(normalizePath(oldPath), normalizePath(newPath), "remote");
		this.goOnline();
		rlog().info("push", `Attachment moved: ${noteRef(oldPath)} -> ${noteRef(newPath)}`);
		return "moved";
	}

	/** Push a folder-create from the vault to the server's explicit-folder
	 *  table. Idempotent client-side (skips folders already in the set) and
	 *  best-effort on the wire (server errors are warn-logged but don't fail
	 *  the user's vault op). */
	async handleFolderCreate(folder: { path: string }): Promise<void> {
		const path = normalizePath(folder.path);
		// The engine's own ensureFolder (a note materializing, or a folder the
		// server already lists) is not the user making a folder: it neither
		// clears a moved-away record nor goes back to the server as a new
		// explicit folder, which would re-create a moved folder on every device
		// via the folders.batch broadcast. seedEmptyFolders still backstops an
		// engine folder that ends up content-free.
		if (this.files.has(path, "engineCreated")) {
			this.files.clearMarker(path, "engineCreated");
			return;
		}
		this.forgetMovedAway(path);
		this.droppedExplicitFolders.delete(path);
		this.explicitMoves.delete(cleanFolderPath(path));
		// The user (re)made the folder: a pending server delete is now wrong.
		this.failedFolderDeletes.delete(cleanFolderPath(folder.path));
		if (this.gateHolds()) {
			this.journalGateEvent({ op: "folder-create", path: folder.path });
			this.kickGateReplay();
			return;
		}
		this.queuedFolderCreates.add(cleanFolderPath(folder.path));
		await this.sendQueuedFolderCreates();
	}

	/** Live creates not sent yet (cleaned paths). Obsidian fires one `create`
	 *  per folder of a copied tree, and a request each emptied a web node's DB
	 *  pool (Engram#2161). Cleared when sent, on a local delete, on a rename
	 *  (re-keyed), on a 429 (`failedFolderCreates` owns them then), when the
	 *  folder is not one to upload, and on vault switch. */
	private queuedFolderCreates = this.track(["destroy", "vault"], new Set<string>());

	/** Send the queued live creates, one request in flight at a time; what
	 *  arrives meanwhile shares the next batch. A create event cannot tell a
	 *  folder the user made from one a tool is about to fill, so each waits the
	 *  edit debounce first and is then judged by what it holds
	 *  (`uploadableFolders`). Taken one batch at a time, so a delete or rename
	 *  still reaches the rest. */
	private sendQueuedFolderCreates = createCoalescedRunner(async () => {
		const queue = this.queuedFolderCreates;
		while (queue.size > 0) {
			const arrived = [...queue];
			if (this.settings.debounceMs > 0) await this.sleep(this.settings.debounceMs);
			// Gone from the queue: deleted, renamed or a vault switch meanwhile.
			const waiting = arrived.filter((p) => queue.has(p));
			const uploadable = this.uploadableFolders(waiting);
			const keep = new Set(uploadable);
			for (const p of waiting) if (!keep.has(p)) queue.delete(p);
			for (;;) {
				const batch = uploadable.filter((p) => queue.has(p)).slice(0, MAX_BATCH_FOLDERS);
				if (batch.length === 0) break;
				for (const p of batch) queue.delete(p);
				const { limited } = await this.createFoldersNow(batch);
				if (!limited) continue;
				// The next explicit-list poll resends them, batched.
				for (const p of this.uploadableFolders(queue)) this.failedFolderCreates.add(p);
				queue.clear();
			}
		}
	});

	/** One map per running `createFoldersNow` call: each path it took -> where
	 *  that folder is now (null = deleted). A delete or rename during the
	 *  request finds the path in no other set, and the reply would track a
	 *  folder that is gone, which the next poll re-makes on disk. Removed when
	 *  the call ends, and on vault switch. */
	private sentFolderCreates = this.track(
		["destroy", "vault"],
		new Set<Map<string, string | null>>(),
	);

	/** A create of `path` is queued or in a running request. */
	private isCreatingFolder(path: string): boolean {
		if (this.queuedFolderCreates.has(path)) return true;
		for (const sent of this.sentFolderCreates) if (sent.get(path) === path) return true;
		return false;
	}

	/** A create of `path` the server does not have yet: queued, in flight, or
	 *  failed and owed to the next poll. */
	private owesFolderCreate(path: string): boolean {
		return this.isCreatingFolder(path) || this.failedFolderCreates.has(path);
	}

	/** A local folder rename: unsent creates at or under `oldRaw` move along,
	 *  else the old path is created on the server after the folder left it. */
	private renameWaitingFolderCreates(oldRaw: string, newRaw: string): void {
		const from = cleanFolderPath(oldRaw);
		const to = cleanFolderPath(newRaw);
		rekeyUnder(this.queuedFolderCreates, from, to);
		rekeyUnder(this.failedFolderCreates, from, to);
	}

	/** The same for creates a running call holds (`sentFolderCreates`). */
	private renameSentFolderCreates(oldRaw: string, newRaw: string): void {
		const from = cleanFolderPath(oldRaw);
		const to = cleanFolderPath(newRaw);
		if (!from || !to || from === to) return;
		for (const sent of this.sentFolderCreates) {
			for (const [p, at] of sent) {
				if (movedPath(p, from, to) !== null) this.failedFolderDeletes.add(p);
				const now = at === null ? null : movedPath(at, from, to);
				if (now !== null) sent.set(p, now);
			}
		}
	}

	/** The same for a local delete of `key`. Here and on a rename the requested
	 *  path becomes an owed delete AT ONCE, not when the reply lands: the server
	 *  broadcasts before it answers, so a poll can list the folder first and
	 *  re-make it on disk, and a request that timed out may still have landed. */
	private deleteSentFolderCreate(key: string): void {
		for (const sent of this.sentFolderCreates) {
			if (sent.has(key)) this.failedFolderDeletes.add(key);
			for (const [p, at] of sent) if (at === key) sent.set(p, null);
		}
	}

	/** Create explicit markers on the server and track the ones that landed
	 *  (`landed`). One path goes through `POST /folders` (its reply carries the
	 *  folder-op chain); more go through `POST /folders/batch`, one request and
	 *  one unit of the 120-a-minute create budget per 500, so a big renamed
	 *  subtree or a first-sync seed is not rate limited part way through.
	 *  A 429 ends the call (`limited`): the rest would hit the same limiter.
	 *  `retryOnPoll` (default) queues failed creates for the next explicit-list
	 *  poll (`failedFolderCreates`); the seed passes false, it has its own
	 *  cooldown. Nothing is recorded once the vault switched mid-request.
	 *  A folder deleted or renamed while the call runs is not left at its old
	 *  path (`sentFolderCreates`). A gate that closes stops the call: the rest
	 *  wait for the next poll. */
	private async createFoldersNow(
		rawPaths: readonly string[],
		{ retryOnPoll = true }: { retryOnPoll?: boolean } = {},
	): Promise<{ landed: string[]; limited?: { retryAfterMs?: number } }> {
		const explicit = this.explicitFolders;
		if (!explicit) return { landed: [] };
		const paths = [...new Set(rawPaths.map(cleanFolderPath))].filter(
			(p) => p && !this.shouldIgnore(p) && !explicit.has(p),
		);
		const sent = new Map<string, string | null>(paths.map((p) => [p, p]));
		this.sentFolderCreates.add(sent);
		try {
			return await this.sendFolderCreates(explicit, paths, sent, retryOnPoll);
		} finally {
			// False after a vault switch or destroy: the next vault is not ours to poll.
			const live = this.sentFolderCreates.delete(sent);
			// A folder left while the call ran, so its old path is an owed delete.
			// A poll settles it now, landed or failed: kept longer, it would
			// delete a folder made there meanwhile on another device.
			if (live && [...sent].some(([p, at]) => p !== at)) void this.folderResync();
		}
	}

	/** The request loop of `createFoldersNow`. */
	private async sendFolderCreates(
		explicit: ExplicitFolders,
		paths: string[],
		sent: Map<string, string | null>,
		retryOnPoll: boolean,
	): Promise<{ landed: string[]; limited?: { retryAfterMs?: number } }> {
		const switched = this.vaultFence();
		const landed: string[] = [];
		const stays = (p: string) => sent.get(p) === p;
		/** Queue the new paths of folders renamed since the call took them. */
		const requeueRenamed = (from: readonly string[]) => {
			const moved = from.flatMap((p) => (stays(p) ? [] : (sent.get(p) ?? [])));
			if (moved.length === 0) return;
			for (const p of moved) this.queuedFolderCreates.add(p);
			void this.sendQueuedFolderCreates();
		};
		/** Hand creates to the next poll, at the path each folder has now. */
		const owe = (from: readonly string[]) => {
			if (!retryOnPoll) return;
			for (const p of from) {
				const at = sent.get(p);
				if (at) this.failedFolderCreates.add(at);
			}
		};
		let i = 0;
		while (i < paths.length) {
			if (this.syncBlocked) {
				owe(paths.slice(i));
				return { landed };
			}
			// At the folder cap each would be refused: `seedEmptyFolders` sends
			// them once the hold ends.
			if (this.notesCapGate?.foldersHeld()) {
				const go = paths.slice(i).filter((p) => !this.notesCapGate?.holdsEmptyFolder(p));
				paths.splice(i, paths.length - i, ...go);
				if (go.length === 0) break;
			}
			const batched = !this.folderBatchMissing && paths.length - i > 1;
			const taken = paths.slice(i, i + (batched ? MAX_BATCH_FOLDERS : 1));
			const chunk = taken.filter(stays);
			if (chunk.length < taken.length) {
				requeueRenamed(taken);
				paths.splice(i, taken.length, ...chunk);
			}
			const head = chunk[0];
			if (head === undefined) continue; // all of them left
			i += chunk.length;
			const writes = chunk.map((p) => this.beginFolderWrite(p, true));
			try {
				let ok = chunk;
				let unsent = 0;
				let capped = false;
				if (batched) {
					({ ok, unsent, capped } = await this.postFolderBatch(chunk, switched));
					// Old backend: what the probe did not cover goes one by one.
					i -= unsent;
				} else {
					const resp = await this.api.createFolder(head);
					if (!switched()) this.learnFolderChain(resp?.folders);
				}
				if (switched()) {
					this.endFolderWrites(writes, () => false);
					return { landed };
				}
				const answered = chunk.slice(0, chunk.length - unsent);
				const accepted = new Set(ok);
				for (const p of answered) {
					this.failedFolderCreates.delete(p);
					if (accepted.has(p)) {
						this.refusedFolderCreates.delete(p);
						this.folderLanded(p);
					} else if (!capped) this.refusedFolderCreates.add(p);
				}
				// A folder made again at the same path since is queued: it stays.
				const here = (p: string) => stays(p) || this.queuedFolderCreates.has(p);
				const kept = ok.filter(here);
				const stored = new Set(kept);
				requeueRenamed(answered);
				if (batched) await explicit.addAll(kept);
				else if (kept.length > 0) await explicit.add(head);
				landed.push(...kept);
				this.endFolderWrites(writes, (w) => stored.has(w.path));
			} catch (e) {
				this.endFolderWrites(writes, () => false);
				devLog().log(
					"push",
					`createFolder("${head}" x${chunk.length}) failed: ${errMsg(e)}`,
				);
				rlog().warn(
					"push",
					`createFolder("${noteRef(head)}" x${chunk.length}) failed: ${errMsg(e, head)}`,
				);
				if (switched()) return { landed };
				const limited = rateLimitOf(e, this.time.now());
				// Offline or a server hiccup: retry on the next good explicit-list
				// poll (`syncExplicitFolders`), the twin of `failedFolderDeletes`.
				// A 422 is the server refusing the name for good: never retried.
				const c = categorizeError(e);
				const terminal = c.terminal || c.status === 422;
				const capped = this.tripPlanLimit(folderRefusalOf(e), head);
				const failed = limited ? [...chunk, ...paths.slice(i)] : chunk;
				if (terminal) {
					for (const p of failed) {
						this.failedFolderCreates.delete(p);
						if (c.status === 422 && !capped) this.refusedFolderCreates.add(p);
					}
				} else owe(failed);
				if (limited) return { landed, limited };
			}
		}
		return { landed };
	}

	/** `POST /folders/batch` answered 404 while `POST /folders` worked: a
	 *  backend from before the batch route (self-host older than 0.54.0), so
	 *  creates go one by one. Server-scoped: cleared on vault switch. */
	private folderBatchMissing = false;

	/** One `POST /folders/batch`. `ok`: the inputs the server stored. A 404 is
	 *  either a backend without the route or a vault the server no longer has;
	 *  one single create of the first folder tells them apart (it 404s too for
	 *  a gone vault, and throws). For an old backend `ok` is that folder and
	 *  `unsent` counts the rest of the chunk, for the caller to send singly.
	 *  A 422 on the probe also proves the vault exists: that one folder is
	 *  refused for good, the rest still go singly. No probe once the vault
	 *  switched: the api targets the CURRENT vault, so it would create the
	 *  old vault's folder in the new one.
	 *
	 *  `capped`: the folder limit refused some, so none of the refused is
	 *  refused for good. */
	private async postFolderBatch(
		chunk: string[],
		switched: () => boolean,
	): Promise<{ ok: string[]; unsent: number; capped: boolean }> {
		try {
			// `rejected`: inputs the server stored nothing for (they sanitize to
			// the root), terminal like a single create's 422.
			const resp = await this.api.createFolders(chunk);
			const refused = resp?.rejected ?? [];
			const rejected = new Set(refused);
			const ok = chunk.filter((p) => !rejected.has(p));
			const last = refused[refused.length - 1];
			const capped = last !== undefined && !switched() && (await this.isFolderCapped(last));
			return { ok, unsent: 0, capped };
		} catch (e) {
			const first = chunk[0];
			if (first === undefined || !isHttpStatus(e, 404) || switched()) throw e;
			let ok = [first];
			let capped = false;
			try {
				const resp = await this.api.createFolder(first);
				if (!switched()) this.learnFolderChain(resp?.folders);
			} catch (probe) {
				if (!isHttpStatus(probe, 422)) throw probe;
				ok = [];
				if (!switched()) capped = this.tripPlanLimit(folderRefusalOf(probe), first);
				rlog().warn(
					"push",
					`createFolder("${noteRef(first)}") refused: ${errMsg(probe, first)}`,
				);
			}
			if (switched()) return { ok, unsent: chunk.length - 1, capped };
			this.folderBatchMissing = true;
			rlog().info("push", "POST /folders/batch missing (older backend): creating singly");
			return { ok, unsent: chunk.length - 1, capped };
		}
	}

	/** A batch reply names the folders it rejected, not why. The server lists
	 *  the ones over the folder limit last, so a single create of the last tells
	 *  whether the limit was reached. True also when it cannot tell: unlike a
	 *  refusal for good, that is asked again. */
	private async isFolderCapped(last: string): Promise<boolean> {
		if (!this.notesCapGate) return false;
		const switched = this.vaultFence();
		try {
			await this.api.createFolder(last);
			return true;
		} catch (e) {
			if (switched()) return false;
			return this.tripPlanLimit(folderRefusalOf(e), last) || !isHttpStatus(e, 422);
		}
	}

	/** Old explicit paths a local rename moved (old -> new), held until the
	 *  new marker is on the server. Until then the old marker is NOT deleted
	 *  (`deleteFolderNow` defers it), else a failed or rate-limited create
	 *  leaves the server with neither and every peer trashes the folder; nor
	 *  re-made on disk by a poll that still lists it. The next good poll
	 *  deletes it once the create landed (`syncExplicitFolders`). Cleared
	 *  then, when the server stops listing it, when the user makes a folder
	 *  there, and on vault switch. In memory only: a restart sends the
	 *  journaled delete as before. */
	private explicitMoves = this.track(["destroy", "vault"], new Map<string, string>());

	/** Folders whose server create failed with a retryable error (offline).
	 *  Retried by `syncExplicitFolders` once the list poll succeeds. Cleared
	 *  on success, on a terminal error, when the folder is gone from disk, a
	 *  local delete, a rename (re-keyed), and on vault switch. */
	private failedFolderCreates = this.track(["destroy", "vault"], new Set<string>());

	/** Old explicit paths a local folder rename is moving right now. Obsidian
	 *  fires one rename per descendant folder, in any order and interleaved;
	 *  the outermost event moves the whole subtree, so a claimed path is
	 *  skipped by the others. Cleared when the move ends. */
	private explicitRenames = this.track(["destroy", "vault"], new Set<string>());

	/** A local folder rename with folder_ops OFF: nothing else tells the
	 *  server, so every explicit marker at or under `oldRaw` moves to the new
	 *  path (create the new marker, then delete the old one). Without it the
	 *  server keeps the old explicit folder and every device re-creates it
	 *  (`syncExplicitFolders` -> `ensureFolder`). With folder_ops on, the
	 *  folder op moves the markers server-side. */
	private async renameExplicitFolders(oldRaw: string, newRaw: string): Promise<void> {
		if (this.folderOps.enabled() || !this.explicitFolders) return;
		const from = cleanFolderPath(oldRaw);
		const to = cleanFolderPath(newRaw);
		if (!from || !to || from === to) return;
		for (const [old, target] of this.explicitMoves) {
			const now = movedPath(target, from, to);
			if (now !== null) this.explicitMoves.set(old, now);
		}
		const under = `${from}/`;
		const moved = (p: string) => to + p.slice(from.length);
		const depth = (p: string) => p.split("/").length;
		const olds = this.explicitFolders
			.all()
			.filter((p) => (p === from || p.startsWith(under)) && !this.explicitRenames.has(p))
			.sort((a, b) => depth(a) - depth(b));
		if (olds.length === 0) return;
		for (const p of olds) {
			this.explicitRenames.add(p);
			this.explicitMoves.set(p, moved(p));
		}
		try {
			if (this.gateHolds()) {
				for (const p of olds)
					this.journalGateEvent({ op: "folder-create", path: moved(p), moved: true });
				for (const p of [...olds].reverse()) {
					this.journalGateEvent({ op: "folder-delete", path: p });
				}
				this.kickGateReplay();
				return;
			}
			// Create first: a failed delete is retried (`failedFolderDeletes`),
			// and the marker is never missing on the server in between.
			await this.createFoldersNow(olds.map(moved));
			for (const p of [...olds].reverse()) await this.deleteFolderNow(p);
		} finally {
			for (const p of olds) this.explicitRenames.delete(p);
		}
	}

	/** Push a folder-delete to the server. Only fires for folders we believe
	 *  the server tracks (in the explicit set) — unknown folders are no-ops
	 *  since the server has nothing to clean. Even on server error we drop the
	 *  local marker; the next pull will reconcile. */
	async handleFolderDelete(folder: { path: string }): Promise<void> {
		if (this.gateHolds()) {
			this.journalGateEvent({ op: "folder-delete", path: folder.path });
			this.kickGateReplay();
			return;
		}
		await this.deleteFolderNow(folder.path);
	}

	/** Folders the server may still list though they left this device: a DELETE
	 *  that failed, or a create that was in flight when the folder was deleted or
	 *  renamed. A poll that lists one deletes it. Cleared then, when a good poll
	 *  does not list it, when the folder is made again, and on vault switch. */
	private failedFolderDeletes = this.track(["destroy", "vault"], new Set<string>());

	private async deleteFolderNow(path: string): Promise<void> {
		// The retry set is keyed by the cleaned path, like every other writer.
		const key = cleanFolderPath(path);
		if (this.suppressDeletes) return;
		this.failedFolderCreates.delete(key);
		this.queuedFolderCreates.delete(key);
		this.deleteSentFolderCreate(key);
		if (!this.explicitFolders) return;
		if (!this.explicitFolders.has(path)) return;
		// A renamed marker whose new marker is not on the server yet: keep the
		// old one there (`explicitMoves`), drop it only from the local set.
		const movedTo = this.explicitMoves.get(key);
		if (movedTo !== undefined) {
			if (!this.explicitFolders.has(movedTo)) {
				await this.explicitFolders.delete(path);
				return;
			}
			this.explicitMoves.delete(key);
		}

		const write = this.beginFolderWrite(key, false);
		const switched = this.vaultFence();
		try {
			await this.api.deleteFolder(path);
			this.failedFolderDeletes.delete(key);
			this.endFolderWrite(write, true);
			if (!switched()) this.folderFreed();
		} catch (e) {
			this.endFolderWrite(write, false);
			// The server still lists the marker; remember it so the next pull does
			// not recreate the folder the user just deleted (syncExplicitFolders).
			// Edge only: re-deleting a folder already waiting must not log again.
			const firstFailure = !this.failedFolderDeletes.has(key);
			this.failedFolderDeletes.add(key);
			if (firstFailure) reportFolderDeleteFailed(this.failedFolderDeletes.size, e);
			devLog().log("push", `deleteFolder("${path}") failed: ${errMsg(e)}`);
			rlog().warn("push", `deleteFolder("${noteRef(path)}") failed: ${errMsg(e, path)}`);
		} finally {
			await this.explicitFolders.delete(path);
		}
	}

	/** Earliest time seedEmptyFolders may POST again after a rate-limited pass. */
	private folderSeedNotBefore = 0;
	private folderSeedStreak = 0;

	/** Folders `seedEmptyFolders` may send, as Obsidian shows them now. */
	private seedableFolders(): string[] {
		const untracked = new Map<string, TFolder>();
		const loaded = this.app.vault.getAllLoadedFiles?.() ?? [];
		for (const f of loaded) {
			if (!(f instanceof TFolder)) continue;
			const path = normalizePath(f.path);
			if (!path || path === "/") continue; // vault root
			if (this.explicitFolders?.has(path)) continue; // already tracked
			if (this.droppedExplicitFolders.has(path)) continue; // the server just dropped it
			if (this.refusedFolderCreates.has(path)) continue; // the server said no
			if (this.notesCapGate?.holdsEmptyFolder(path)) continue; // no room for it yet
			if (this.isCreatingFolder(path)) continue; // about to be sent
			untracked.set(path, f);
		}
		return this.uploadableFolders(untracked.keys(), true, (p) => untracked.get(p));
	}

	/** First-sync seeding: POST an explicit marker for every local folder whose
	 *  subtree holds NO file. The server derives a folder only from notes pushed
	 *  into it, so an empty one would otherwise never appear in the web UI. A
	 *  folder with a syncable note beneath it surfaces via that note, and the web
	 *  app synthesizes its ancestors. One holding only files that do not sync is
	 *  left out: a dependency tree under any name is thousands of those (one
	 *  import seeded 56k, 2026-12-23). Sent in batches (`createFoldersNow`): one
	 *  POST per 500 folders, not one per folder, which on a 640-folder vault hit
	 *  the rate limit and every device re-read the list per create. Best-effort:
	 *  a failed batch is warn-logged and the next batch still goes. */
	async seedEmptyFolders(): Promise<void> {
		if (!this.explicitFolders) return;
		// Rate-limited last pass: every catch-up calls this, so without a
		// cooldown each pass re-POSTs every untracked folder into the limiter.
		if (this.time.now() < this.folderSeedNotBefore) return;

		const checked = new Map<string, boolean>();
		for (const p of this.seedableFolders()) checked.set(p, await this.hasHiddenFiles(p));
		if (checked.size === 0) return;
		// `removeEmptyFolders` keeps a folder for its hidden files, so one the
		// server deleted still looks empty here: neither it nor a folder around
		// it goes back.
		const kept = new Set<string>();
		const keep = (path: string) => {
			for (const p of withAncestors(path)) kept.add(p);
		};
		for (const [p, holds] of checked) if (holds) keep(p);
		for (const p of this.droppedExplicitFolders) {
			if (this.app.vault.getAbstractFileByPath(p) instanceof TFolder) keep(p);
		}
		// Listed again: the disk reads let events in.
		const paths = this.seedableFolders().filter((p) => checked.has(p) && !kept.has(p));
		if (paths.length === 0) return;

		const { landed, limited } = await this.createFoldersNow(paths, { retryOnPoll: false });
		if (landed.length > 0) {
			reportRateLimitCleared("folder_seed", this.folderSeedStreak);
			this.folderSeedStreak = 0;
		}
		// Rate limited: wait what the server asked (floored, as deferRateLimited).
		if (limited) {
			this.folderSeedStreak += 1;
			const asked = limited.retryAfterMs;
			const wait = rateLimitWaitMs(asked, this.folderSeedStreak);
			this.folderSeedNotBefore = this.time.now() + wait;
			// Streak start only; the clear line closes it.
			if (this.folderSeedStreak === 1) {
				reportRateLimited("folder_seed", this.folderSeedStreak, wait, asked);
			}
		}
	}

	/** Acquire a push slot, blocking if at max concurrency. */
	private acquirePushSlot(): Promise<void> {
		return this.pushSlots.acquire();
	}

	/** Release a push slot and wake the next waiter if any. */
	private releasePushSlot(): void {
		this.pushSlots.release();
	}

	/** Paths modified during a pull that need pushing once pull completes. */
	private pendingPostPullPushes = this.track(["vault", "destroy"], new Set<string>());

	/** Push a single file to Engram. Returns true on success.
	 *  When force is true, skip echo suppression (used by pushAll).
	 *  When bypassPlanSkip is true, also skip the needs_pro short-circuit so a
	 *  parked attachment is actually re-uploaded — used ONLY by
	 *  resyncSkippedAttachments on a plan upgrade. The bulk paths (pushAll /
	 *  pushModifiedFiles) pass force without this, so they stay quiet on
	 *  plan-gated attachments.
	 *
	 *  `serverAttachmentHashes` maps normalized path -> the server's CURRENT
	 *  content hash, supplied once per bulk sweep. It is what lets a FORCED
	 *  attachment push prove convergence instead of re-sending megabytes; see
	 *  `serverStillHasOurBytes`. Absent (single-file pushes) means unproven,
	 *  and force re-uploads exactly as it always did. */
	private async pushFile(
		file: TFile,
		force = false,
		bypassPlanSkip = false,
		serverAttachmentHashes?: Map<string, string>,
		/** Why a false return happened, for `pushOutcome` (its only caller):
		 *  `failed` = sent and refused or errored; `refused` = never sent because
		 *  the plan or a standing park forbids it. A false return with no report
		 *  means it was not sent but would be later (in flight, deferred, echo). */
		report?: (r: PushReport) => void,
		/** `server`: an attachment upload never goes direct to storage. A heal
		 *  (`healMissingBlob`) uses it, so a client-side sealing bug cannot
		 *  loop through direct uploads that fail their read-back. */
		route: "any" | "server" = "any",
	): Promise<boolean> {
		if (this.pushing.has(file.path)) return false;
		// Every id, row and file decision below is the active vault's. A switch
		// while the push awaits (a slot, the create ack, the REST reply) drops
		// the reply: the new vault's own sync decides this file.
		const switched = this.vaultFence();
		// A file a folder move left behind is the old copy of a note whose id
		// lives elsewhere: pushing it would create a second note.
		if (this.stuckMoves.has(normalizePath(file.path))) return false;

		// Persistence shortcut: if this attachment was already parked under an
		// informational plan-skip (Free-tier 402 attachments-disabled, or a
		// storage-quota 402, on a previous push), skip it without re-hitting the
		// backend. The issue stays in the Sync Center until the user upgrades or
		// dismisses it. This is what makes the batched toast quiet on the next
		// sync — there's nothing left to fail, so the count is 0.
		if (!bypassPlanSkip && this.isBinaryFile(file) && this.hasInformationalIssue(file)) {
			devLog().log("push", `skip (plan-informational): ${file.path}`);
			report?.({ kind: "refused" });
			return false;
		}
		// Same for a file the server refused for good: an attachment (413, 402
		// file_too_large, 415 file type), or a note whose name another note
		// holds. Re-sending it unchanged can only be refused again (2026-10-19:
		// retried every few seconds, forever). Eligible again once its
		// size/mtime or the plan changes.
		if (this.isParked(file)) {
			devLog().log("push", `skip (parked): ${file.path}`);
			report?.({ kind: "refused" });
			return false;
		}

		// Plan-limit pre-gate: with known limits, don't even attempt an upload the
		// backend WILL reject. Records the same informational/actionable issue a
		// 402/413 would have, but with no network round-trip — this is what removes
		// the noise at the source. Only for binary attachments; notes are never
		// pre-gated. bypassPlanSkip (resyncSkippedAttachments after an upgrade)
		// skips this so a parked attachment is actually re-uploaded.
		if (!bypassPlanSkip && this.isBinaryFile(file)) {
			const gate = this.preGateAttachment(file);
			if (gate) {
				const now = Date.now();
				this.issues.record({
					path: file.path,
					kind: "attachment",
					category: gate.category,
					message: gate.message,
					sizeBytes: gate.category === "too_large" ? file.stat.size : undefined,
					upgradeUrl: gate.upgradeUrl,
					parkedAt: this.parkStamp(file),
					firstFailedAt: now,
					lastFailedAt: now,
					attempts: 1,
				});
				this.tallyIssue(gate.category, gate.message);
				devLog().log("push", `skip (pre-gate ${gate.category}): ${file.path}`);
				report?.({ kind: "refused" });
				return false;
			}
		}
		// Held by the folder cap, like a note: untracked, so a sweep sends it
		// once the hold ends.
		if (this.isBinaryFile(file) && this.folderHeld(file.path)) {
			devLog().log("push", `hold (folder limit): ${file.path}`);
			report?.({ kind: "refused" });
			return false;
		}

		// Echo FILTER for notes, ABOVE the push slot (#426). Materialising a pulled
		// note fires a vault modify event, so a first sync of N notes queues N
		// pushes that all turn out to be echoes — and each one used to burn a
		// bounded push slot, a status repaint and a "Push start" log line before
		// bailing (~800 of the ~1,200 client log lines on the 315-note first sync
		// of 2026-08-13). Same predicate the note branch used to apply inside the
		// slot, so nothing that would have been pushed is dropped.
		//
		// A filter, and ONLY a filter: nothing read here is transmitted. The body
		// that gets pushed is re-read below, after the slot, because the wait can
		// be long and a pre-wait snapshot diffed into the Y.Doc's CURRENT state is
		// the stale delta that DELETES just-arrived remote content (e2e test_37).
		// Deciding "is this an echo" on a slightly older body is safe — the answer
		// only gets more conservative. Deciding WHAT TO SEND on one is not.
		//
		// Attachments keep their check inside the slot: theirs needs the base64
		// body, which is the expensive part — hoisting it would not avoid it.
		const isBinary = this.isBinaryFile(file);
		const pushedId = isBinary
			? null
			: (this.noteIdMap?.get(file.path) ?? this.noteOnItsWay(file));
		if (pushedId !== null && !(await this.settleUndecided(pushedId))) {
			devLog().log("push", `hold (two texts not settled): ${file.path}`);
			return false;
		}
		// A note whose convergence is staged has a disk that is known to be
		// stale against the doc: the room is about to merge the server's ops and
		// flush them over it. Diffing that disk into the doc now deletes the
		// server's edit (#666), so wait for the commit; it re-arms this push
		// against the re-read disk.
		if (!isBinary && this.holdForConvergence(file.path)) {
			devLog().log("push", `hold (convergence staged): ${file.path}`);
			return false;
		}
		if (pushedId !== null && !(await this.copyWaitingEdit(file, pushedId))) return false;
		if (!isBinary) {
			let echoHash: number;
			try {
				echoHash = fnv1a(await this.app.vault.cachedRead(file));
			} catch (e) {
				// Gone since this push was requested (a debounced modify that fired
				// after the file was deleted, or renamed: the rename pushes the new
				// path itself): nothing at this path to push. A read error on a file
				// that still exists is real and propagates.
				if (this.app.vault.getAbstractFileByPath(file.path) != null) throw e;
				devLog().log("push", `skip (gone): ${file.path} | ${errMsg(e, file.path)}`);
				return false;
			}
			const existing = this.syncState.get(this.rowPathOf(file, pushedId));
			// The plugin's OWN write is never a local edit: disk equal to the
			// synced baseline, or to bytes an in-flight flushFromCrdt is writing
			// (`flushingHash`, the same self-write identity needsColdReconcile
			// reads). A modify event from our write that landed before its
			// baseline was stamped was otherwise pushed back into the doc as a
			// local edit, deleting whatever had merged since.
			// A local rename's row still has to push: its relocating create is the
			// rename itself (renamePath), whatever the hash says.
			if (
				!force &&
				existing !== undefined &&
				!existing.relocating &&
				(echoHash === existing.hash ||
					this.flushingHash.get(normalizePath(file.path))?.has(echoHash) === true)
			) {
				devLog().log("push", `skip (echo): ${file.path}`);
				rlog().info("push", `Echo skip: ${noteRef(file.path)} | hash=${echoHash}`);
				return false;
			}
		}

		// Before the slot, and again once it is granted: the reply that starts the
		// hold can arrive while this file waits.
		if (isBinary && !force && this.uploadsHeld()) return this.holdUpload(file);
		await this.acquirePushSlot();
		if (switched()) {
			this.releasePushSlot();
			return false;
		}
		// Snapshot the path for the lifetime of this push. TFile.path is LIVE —
		// a user rename landing while the request is in flight mutates it, and
		// every identity decision below (pushing-set hygiene, the wire path, the
		// server-sanitized-rename check) must be made against the path we
		// actually pushed, not wherever the file lives by reply time (#245).
		const pushedPath = file.path;
		const pushStartedAt = Date.now();
		// Re-check the guard HERE, not just at entry (line ~3494): two awaits sit
		// between that check and this claim (the echo-hash read, acquirePushSlot),
		// so two overlapping pushFile calls for the same path — e.g. two
		// overlapping fullSync() sweeps, which nothing serializes — can both pass
		// the stale check before either claims the slot, and both push. For a
		// brand-new CRDT note that means two independent genesis lineages landing
		// on the same server row. Nothing async happens between this check and the
		// claim below, so this pairing IS atomic (single-threaded JS).
		if (this.pushing.has(pushedPath)) {
			this.releasePushSlot();
			devLog().log("push", `skip (already pushing, lost the race): ${pushedPath}`);
			return false;
		}
		this.pushing.add(pushedPath);
		this.lastError = "";
		this.emitStatus();

		let success = false;
		// Set in the note branch below so recordParseStatus can run AFTER the
		// shared issues.clear(file.path) — resp (and thus parse_status) is only
		// in scope inside that branch, but the clear is shared with attachments.
		let pushedNoteParse:
			| { path: string; parseStatus?: "ok" | "degraded"; parseReason?: ParseReason | null }
			| undefined;
		devLog().log(
			"push",
			`start ${isBinary ? "attachment" : "note"}: ${file.path} (active=${this.pushSlots.active})`,
		);
		rlog().info(
			"push",
			`Push start: ${noteRef(file.path)} | type=${isBinary ? "attachment" : "note"} | active=${this.pushSlots.active}`,
		);

		try {
			const mtime = msToSeconds(file.stat.mtime); // Obsidian uses ms, Engram uses seconds
			if (isBinary) {
				if (!force && this.uploadsHeld()) return await this.holdUpload(file);
				const buffer = await this.app.vault.readBinary(file);
				// Track attachments in syncState the same way notes are. Without
				// this, pushModifiedFiles sees every attachment as untracked and
				// re-pushes it on every fullSync (the "pushed N every Merge" loop).
				// fnv1aBase64 == fnv1a(arrayBufferToBase64(buffer)) without building
				// the string; the base64 is built lazily, only if JSON is sent.
				const hash = fnv1aBase64(buffer);
				const np = normalizePath(file.path);
				const existing = this.syncState.get(np);
				const unchangedLocally = existing !== undefined && hash === existing.hash;
				// A forced push distrusts the LOCAL stamp — rightly, since the
				// server may have lost our copy. But it can still be satisfied by
				// SERVER evidence: if the server's current hash for this path is
				// the one we recorded when we last uploaded it, our bytes are
				// demonstrably there and re-sending them is pure waste. Without
				// this, every pushAll re-uploaded the whole vault's attachments
				// (2026-08-21: 667 files, 90 minutes, ~30% of prod CPU).
				if (
					unchangedLocally &&
					(!force || this.serverStillHasOurBytes(np, existing, serverAttachmentHashes))
				) {
					devLog().log("push", `skip (echo): ${file.path}`);
					// Stays at info DELIBERATELY. A converged pushAll skips every
					// attachment in the vault, so promoting this to warn would emit
					// one per file — 667 of them in the incident vault. The
					// server-visible signal is the per-sweep summary in
					// pushPartitioned, which carries the same information in one
					// line and is what a loop actually looks like.
					rlog().info(
						"push",
						`Echo skip (attachment): ${noteRef(file.path)} | hash=${hash} | forced=${force}`,
					);
					return false;
				}
				if (switched()) return false;
				if (this.uploadsHeld())
					return route === "server" ? false : await this.holdUpload(file, force);
				const mimeType = this.getMimeType(file);
				const attResp = await this.api.pushAttachment(
					file.path,
					() => arrayBufferToBase64(buffer),
					mimeType,
					mtime,
					buffer,
					route,
				);
				if (switched()) return false;
				// A file the server never had fit, so there is room again.
				if (
					existing === undefined &&
					!serverAttachmentHashes?.has(np) &&
					this.storageFullFor(file)
				)
					this.storageFull = null;
				// MERGE: a bare `set` here dropped the serverHash this path needs
				// on the NEXT forced push, which is what kept force permanently
				// unable to prove convergence.
				this.patchSyncedRow(np, {
					hash,
					...(attResp?.attachment?.content_hash
						? { serverHash: attResp.attachment.content_hash }
						: {}),
				});
			} else {
				// RE-READ after the slot. The pre-slot read (#426) exists only to
				// bail on echoes cheaply; it must not be the body we transmit.
				// acquirePushSlot can block for as long as the queue ahead of us
				// takes, and `content` is diffed into the Y.Doc's CURRENT state
				// below — a snapshot taken before that wait is exactly the "stale
				// delta that DELETES the just-arrived remote content" failure the
				// echo guard above is written to prevent (e2e test_37). Observing a
				// newer body here is the correct outcome, not a hazard: the newest
				// content is what should be pushed.
				//
				// Costs one extra cachedRead, and only on the non-echo path — every
				// echo already returned above without taking a slot.
				const content = await this.app.vault.cachedRead(file);
				const hash = fnv1a(content);

				// note_id-keyed CRDT rework (Task 5): resolve (or mint) this note's
				// stable id BEFORE routing, so both the CRDT path (Task 6) and the
				// REST fallback below can key/send by it. A brand-new note has no
				// entry yet — mint a UUIDv7 and remember it immediately so a retry
				// or a concurrent push for the same path reuses the same id rather
				// than minting a second one.
				let noteId = this.noteIdMap?.get(file.path) ?? null;
				// An id minted by THIS push cannot be one the server has ever issued,
				// whatever the path-keyed oracle says. See the `mintedNow` gate on the
				// CRDT-ops branch below.
				let mintedNow = false;
				// Another note got this name while the push waited: the file is still the
				// first one's. Sent as the other's edit, it replaced that note's text.
				// (An id the server swapped for its own is in the map no more.)
				const first = pushedId !== noteId && pushedId;
				if (first && this.noteIdMap?.pathForId(first)) {
					noteId = first;
					// As below: a create would send the old path.
					if (!(this.crdt && this.hasServerNote(first))) return false;
				}
				if (noteId && this.isOldCopy(file, noteId)) {
					rlog().info("push", `Not pushed, the note has moved on: ${noteRef(file.path)}`);
					return false;
				}
				// Its rename still runs: the edit is that note's. A new id here made a
				// second note of it, and the note then got a second file, so this one
				// was trashed as an old copy, with whatever was saved into it (#868).
				if (!noteId) {
					noteId = this.noteOnItsWay(file);
					// Only as an op on the id: a create would send the old path.
					if (noteId && !(this.crdt && this.hasServerNote(noteId))) return false;
				}
				if (!noteId && this.noteIdMap) {
					// MINT REFUSAL (issue #972, e2e test_34) — see shouldDeferMint.
					// Skip the push: the relocation/pull owns this path's fate.
					if (this.shouldDeferMint(file.path)) {
						// ...but "don't mint" is NOT "throw the edit away" (#1503). The
						// guard fires on `unmapped + engine-flushed`, and a path can be
						// transiently unmapped for reasons that have nothing to do with a
						// relocation — a full sync rebuilding the map is the proven one
						// (#1489). A real local edit landing in that window used to return
						// here with no queue entry and no retry, so it survived only if an
						// unrelated PushModified sweep happened to re-pick the file later.
						// In CI that was 107s; with no sweep it is silent data loss.
						//
						// The two cases are separable by CONTENT. #972 is our own
						// flushFromCrdt write echoing back: disk still holds exactly what
						// the engine wrote, and the relocation evicted the baseline, so
						// there is nothing to compare and nothing worth saving — the old
						// path is dead and re-queueing it would resurrect the note the
						// guard exists to suppress. A genuine edit is the opposite: the
						// baseline SURVIVES and disk has moved off it. `hash` is already
						// computed above, so this costs no extra read.
						const stored = this.syncState.get(normalizePath(file.path));
						const movedOffBaseline = stored?.hash !== undefined && stored.hash !== hash;
						if (movedOffBaseline) {
							rlog().warn(
								"push",
								`Mint refused but edit PRESERVED (unmapped path, local edit): ${noteRef(file.path)}`,
							);
							// Content-free, exactly like the retry-after-failure enqueue
							// below: the body is re-read at flush time, by which point the
							// map has settled and runFlushQueue re-resolves the id. Its own
							// shouldDeferMint check keeps the entry queued if it has not.
							await this.enqueueChange({
								path: file.path,
								action: "upsert",
								kind: "note",
								mtime: msToSeconds(file.stat.mtime),
								timestamp: Date.now(),
								vaultId: this.settings.vaultId ?? undefined,
							});
							return false;
						}
						rlog().info(
							"push",
							`Mint refused (engine-flushed file, id relocated away): ${noteRef(file.path)}`,
						);
						return false;
					}
					// mint(), not uuid7 + set: the id is PENDING until its create is
					// acked, so the store holds its claim back from the shared index.
					// Two devices first-syncing the same new path therefore each mint
					// their own id; the server's ADOPT on the second create decides,
					// and only the adopted id is ever claimed (see SyncStore.mint).
					noteId = this.noteIdMap.mint(file.path);
					mintedNow = true;
				}

				// Routing observability: which inputs decide CRDT-vs-REST for this
				// markdown save. Routing is gated on hasServerNote (server=): a note
				// the server already holds (crdtHead != null) routes over CRDT ops; a
				// never-server-known note takes the genesis crdt_create path below.
				// `confirmed` no longer drives routing (still read by refire/convergence).
				if (this.isCrdtEligible(file)) {
					rlog().info(
						"push",
						`route: ${noteRef(file.path)} crdt=${!!this.crdt} server=${this.hasServerNote(noteId)} confirmed=${noteId ? this.isNoteConfirmed(noteId) : false} live=${this.crdtLive?.() ?? true} id=${noteId ?? "none"}`,
					);
				}

				// CRDT path: route markdown saves through CrdtManager when wired,
				// a note_id is known (#915-style gate: no id, no CRDT room to key
				// the frame by, REST fallback owns it), and the note is
				// server-known (hasServerNote: crdtHead != null) because the backend's
				// CRDT channel requires the note row to already exist (note_in_vault?)
				// and silently DROPS a crdt_msg for an unknown note_id — it can no
				// longer bootstrap a note from a bare wire doc_id (no path on the
				// frame). A brand-new / never-synced note must therefore take the
				// genesis crdt_create path first (which creates the row and adopts the
				// client-minted id); only then do its
				// edits route through CRDT. diffIntoYText produces minimal ops.
				//
				// Transport (Task 5, single authority): once the edit is consumed
				// into the Y.Doc, a LIVE crdt: channel already carries it (the Y.Doc
				// update listener forwards the diff via CrdtChannel, keyed by
				// noteId) — no full-document POST, no version field, no base_hash.
				// When the channel is NOT joined (crdtLive() false — a stale manager
				// latch, e.g. dead-but-set after an auth swap, or a genuine
				// disconnect), the edit is still durable in the local Y.Doc —
				// persist a durable crdt-tagged queue entry (delivered by
				// runFlushQueue's socket-converge branch) instead of falling
				// through to the whole-doc base_hash push (#203, e2e test_83/test_85).
				// Live-vs-durable-queue is decided by the post-await `crdtLiveNow`
				// re-check below (Task 5) — the channel can drop during the awaited
				// `routeModify` seed.
				// `!mintedNow`: hasServerNote is PATH-keyed — it resolves the id to a
				// path and asks whether that PATH has a crdtHead (recorded under the
				// vault path; see setCrdtHead). The wire is ID-keyed. So an id minted
				// moments ago for a path whose server row already exists inherits that
				// path's "the server knows this" verdict and sends an op under an id
				// the backend never issued, which it drops as note_not_found — the
				// bytes are gone, and the echo baseline banked below means no retry
				// ever re-sends them. Traced in CI (e2e test_27, release-v0.17.0):
				//   route: … server=false id=…cd61   (create, row keyed cd61)
				//   route: … server=true  id=…d1a9   (id-map entry lost, fresh mint)
				//   crdt_msg dropped by server (note_not_found): …d1a9
				// A fresh mint therefore falls through to the genesis crdt_create
				// branch, which ADOPTS the server's authoritative id for a path it
				// already owns and re-keys the map — the recovery that already exists.
				if (this.crdt && noteId && !mintedNow && this.hasServerNote(noteId)) {
					// In the note's lane, so this fold never interleaves with a
					// fan-out's capture and flush for the same note.
					const consumed = await this.serial.run(noteId, () =>
						routeModify(
							{
								crdtEligible: this.isCrdtEligible(file),
								noteId,
								// A LIVE read, not the frozen `content` above: routeModify
								// forwards this as the manager's stale-snapshot reread, and a
								// frozen closure would defeat that guard (e2e test_83).
								readContent: () => this.readWithBaseline(file, noteId),
							},
							{
								applyLocalEdit: (id, content, _hasLca, reread) =>
									this.foldDiskEdit(file, id, content, reread),
							},
							MAX_CRDT_NOTE_BYTES,
						),
					);
					// The baseline below belongs to the vault this push started in.
					if (switched()) return false;
					if (consumed !== null) {
						// `foldDiskEdit` recorded what the doc CONSUMED as the echo baseline
						// (final review IMPORTANT-4). Against the last-FLUSHED baseline an
						// edit followed by an undo back to it would hash-match and echo-skip,
						// so the revert would never reach the Y.Doc. Consumed, not this
						// function's earlier disk read: with a live reread they differ
						// whenever a remote merge landed mid-guard (review sync.ts:2113).
						// Register the doc with the server even when applyLocalEdit produced
						// NO Yjs update — a brand-new EMPTY note seeds "" into Y.Text, which
						// is a no-op, so nothing is transmitted and the note would never reach
						// the server. enroll() fires startSync's STEP1 handshake so the client
						// re-syncs any Yjs history it's missing. Idempotent per session, so a
						// note already enrolled via active-leaf-change is unaffected.
						// Vault-channel fan-out: enroll (STEP1) only for a live-bound note.
						// An idle note's send already shipped over the channel/updates above,
						// and it RECEIVES future updates over the note_yjs_update broadcast —
						// no room needed. A brand-new empty note's row is created by the REST
						// push path, so skipping STEP1 here does not strand it.
						if (this.isLiveBound(normalizePath(file.path))) {
							this.openRoom(noteId, "push");
						}
						success = true;
						// Task 5 (TOCTOU fix): re-check liveness AFTER the awaited seed
						// above. The channel can drop DURING routeModify — a stale
						// pre-await `crdtLive` snapshot would leave the edit on a dead
						// socket believing the live channel already carried it, when it
						// never did.
						const crdtLiveNow = this.crdtLive?.() ?? true;
						if (!crdtLiveNow) {
							// Channel down (or dropped mid-seed), ops available: the edit
							// is already durable in the local Y.Doc (IndexedDB-persisted).
							// Persist a content-free crdt-tagged queue entry — durable
							// across plugin unload and retried by runFlushQueue until
							// delivered — instead of the retired in-memory-only debounce
							// timer, which lost the edit on unload and never retried a
							// failed flush.
							await this.enqueueCrdtEdit(file, noteId);
							// Deliver now if REST is reachable; durable + retried
							// otherwise (queue survives unload, next flush picks it up).
							void this.flushQueue();
							devLog().log(
								"push",
								`crdt edit queued durably (channel down): ${file.path}`,
							);
							rlog().info(
								"push",
								`CRDT edit queued durably (channel down): ${noteRef(file.path)}`,
							);
							return true;
						}
						devLog().log("push", `crdt ok: ${file.path}`);
						rlog().info("push", `CRDT push ok: ${noteRef(file.path)}`);
						return true;
					}
					// DECLINED (also: a deleted note, or a live remote storm that left no
					// stable reread). Mostly the load gate
					// (`ProviderRegistry.awaitsServerState`): the server holds this note and the doc has none of its history
					// yet, so the edit was NOT consumed and stays on disk while
					// `loadServerState` (already fired by the registry) loads and
					// merges it. Reached by design on every first edit to a note this
					// device only discovered: returning true here is correct, nothing
					// was lost. Do not "simplify" it into a seed: that is the rival-
					// lineage doubling the gate exists for. Enroll only an open,
					// md-eligible note under the cap (8 MB WS frame limit).
					if (
						this.isCrdtEligible(file) &&
						!exceedsCrdtNoteLimit(content, MAX_CRDT_NOTE_BYTES) &&
						this.isLiveBound(normalizePath(file.path))
					) {
						this.openRoom(noteId, "push");
					}
					return true;
				}

				// Socket-native genesis (Plan B1, Task 3): a brand-new / never-synced
				// markdown note's FIRST write creates its server row over the CRDT
				// channel instead of a REST pushNote. Gated to the genesis case only —
				// a CONFIRMED note's edits already took the CRDT-op branch above (or its
				// declined/oversized fall-through), and this branch must not intercept
				// them. Requires the channel joined (crdt_create is a socket request)
				// and the body within the CRDT transport cap (an oversized note stays
				// on REST — routeModify would decline the seed anyway). crdt_create
				// returns the server's AUTHORITATIVE id; on ADOPT (path already owned by
				// a live note under a different id) it differs from our mint, so we
				// remap before seeding/enrolling — addressing the row that exists rather
				// than orphaning the note's content. On rejection (delete-wins,
				// rate-limit, bad path) we log and return false; there is no REST
				// create fallback (CRDT is the sole md path); retries on reconnect.
				if (
					this.crdtCreate &&
					this.crdt &&
					noteId &&
					this.isCrdtEligible(file) &&
					// `mintedNow ||`: same path-vs-id keying trap as the ops branch
					// above. A fresh mint on a path the server already owns must reach
					// crdt_create precisely SO THAT the ADOPT branch can hand back the
					// authoritative id; gating it out on the path's stale head is what
					// left the note with no route at all.
					(mintedNow || !this.hasServerNote(noteId)) &&
					(this.crdtLive?.() ?? true) &&
					!exceedsCrdtNoteLimit(content, MAX_CRDT_NOTE_BYTES) &&
					// pushedPath, not file.path: a rename mid-push stamps file.path,
					// which would let a row-adding create for pushedPath through.
					!this.capHoldsNote(pushedPath) &&
					// Held by our pending folder op: the branch below queues it, and
					// the queue sends it once the op leaves.
					!this.createWaitsForFolderOp(pushedPath)
				) {
					this.beginCreate(pushedPath);
					// Set once the request is about to leave: a local throw before it
					// (genesisUpdateFor) is not the server refusing creates.
					let reachedServer = false;
					try {
						// Only the crdtCreate call itself is covered by this catch — once
						// it RESOLVES, the server row exists (possibly under a remapped
						// serverId) and a throw from anything below must NOT fall through
						// to the REST cascade: that would create a duplicate/misrouted row
						// under the stale mint against a path the server already owns. The
						// inner try/catch handles that post-create case locally.
						//
						// #1409: hand the body to crdt_create so the server can write it
						// with a detached Y.Doc instead of opening a room per file — a
						// full-vault import otherwise spins up one OTP room process per
						// note. Gated by genesisUpdateFor (shared with the durable
						// queue's replayed create, buildGenesisFrame, below) — markdown
						// only, not live-bound, in-cap. `genesisUpdate` is kept as the raw
						// Yjs bytes (not just the wire frame) so a `seeded: true` reply can
						// apply the SAME update to this device's own doc below — see that
						// comment for why.
						const chosenGenesis = await this.genesisUpdateFor(
							noteId,
							pushedPath,
							content,
						);
						const genesisUpdate = chosenGenesis?.update;
						if (switched()) return false;
						reachedServer = true;
						const {
							docId: serverId,
							seeded,
							genesisOutcome,
						} = genesisUpdate === undefined
							? await this.crdtCreate(noteId, pushedPath)
							: await this.crdtCreate(
									noteId,
									pushedPath,
									encodeUpdateFrame(genesisUpdate),
								);
						this.notesCapGate?.createAcked();
						if (switched()) return false;
						let effectiveId = noteId;
						try {
							// On ADOPT (serverId !== noteId) the path is already owned by a
							// live note under another id; remap so our body/edits address
							// that existing row. No Y.Doc was seeded under our local mint by
							// this genesis path (routeModify runs only AFTER, below, keyed
							// by effectiveId), so there is nothing to re-key — we simply
							// seed under the server id from the start.
							let consumed: string | null;
							const liveAdopt =
								!!serverId &&
								serverId !== noteId &&
								this.isLiveBound(normalizePath(pushedPath));
							if (liveAdopt && (await this.mintBufferMayReplace(noteId, serverId))) {
								// ADOPT under a LIVE editor. The editor is bound to the MINT
								// doc, so the user's live keystrokes (including any typed during
								// the crdt_create round-trip, and any not yet flushed to disk)
								// are in the mint Y.Text — disk (cachedRead) can lag them. Seed
								// the serverId doc from the mint's projected content via
								// applyLocalEdit (DEFAULT origin, so the update FORWARDS to the
								// server — applyRemoteUpdate's REMOTE_ORIGIN would keep the edits
								// client-only and they'd still be lost server-side). The live
								// ViewPlugin then re-resolves path -> serverId on its next update
								// and re-attaches itself (no external rebind needed); because
								// serverId already holds the content, its reconcile is a no-op.
								// THEN retire the mint doc. Skips the disk-seed routeModify
								// below: re-diffing the (staler) disk snapshot into serverId
								// would clobber the just-transferred in-flight chars.
								// NOTE: this transfer is the load-bearing step; it used to be
								// gated on the (now-removed) crdtEditorRebind wiring, which
								// silently disabled it and made adopt seed from lagged disk.
								// ponytail: two-lineage doubling is possible in a TRUE
								// content collision (local new-note text vs the server row's
								// pre-existing independent Y history) — accepted as
								// visible/recoverable over silent loss; the warn below makes
								// it diagnosable. TODO: full adopt-collision conflict
								// semantics is a focused follow-up.
								this.noteIdMap?.set(normalizePath(pushedPath), serverId);
								effectiveId = serverId;
								const mintText = await this.crdt.projectedText(noteId);
								const serverHadContent =
									typeof this.crdt.hasHistory === "function" &&
									(await this.crdt.hasHistory(serverId));
								consumed = await this.crdt.applyLocalEdit(serverId, mintText);
								if (mintText.length > 0 && serverHadContent) {
									rlog().warn(
										"crdt",
										`crdt_create ADOPT: transferred non-empty buffer into a non-empty server doc (possible two-lineage merge): ${noteRef(pushedPath)} ${noteId} -> ${serverId}`,
									);
								}
								rlog().info(
									"crdt",
									`crdt_create ADOPT: remapped live editor ${noteRef(pushedPath)} ${noteId} -> ${serverId}`,
								);
								// The ViewPlugin re-resolves path -> serverId on its next update
								// and re-attaches itself; the reattach-triggering keystroke is
								// forwarded (not reverted). No external rebind call here — the
								// `crdtEditorRebind` port it used to make was never wired in
								// prod (main.ts:570) and is deleted (#484).
								// Keystroke-leak window: keystrokes landing in the mint doc
								// between the projectedText read above and this removeDoc are
								// dropped. Microtask-scale; accepted.
								await this.teardownCrdtDoc(noteId);
							} else {
								if (serverId && serverId !== noteId) {
									this.noteIdMap?.set(normalizePath(pushedPath), serverId);
									rlog().info(
										"crdt",
										`crdt_create ADOPT: remapped ${noteRef(pushedPath)} ${noteId} -> ${serverId}`,
									);
									effectiveId = serverId;
								}
								consumed = await this.seedBodyAfterCreate({
									effectiveId,
									normalized: normalizePath(pushedPath),
									file,
									seeded,
									sameId: serverId === noteId,
									genesisUpdate,
									genesisContent: content,
									genesisOutcome,
									// The gate cleared this note (no lineage) BEFORE the create
									// round trip; lineage now means something wrote during that
									// window and the server holds a lineage we never adopted.
									// Not repairable here — surfaced so it stops being invisible.
									onHistoryResolved: (hasHistory) =>
										this.reportGenesisRace(
											chosenGenesis?.fromThrowaway === true &&
												serverId === noteId,
											hasHistory,
										),
								});
								// A live editor was bound to the mint, whose buffer was not
								// worth transferring (mintBufferMayReplace): still retire it so
								// the editor re-attaches to the server's doc.
								if (liveAdopt) await this.teardownCrdtDoc(noteId);
							}
							// Task 1's canSendLive gate held effectiveId's live update(s)
							// (including the seed above) until this exact moment, so nothing
							// typed during the crdtCreate await stays stranded.
							await this.adoptCreateAck(effectiveId, pushedPath, consumed);
							if (consumed !== null) {
								// The seed transmitted content, so the create's own broadcast
								// comes back at us: open the echo-cooldown window exactly like
								// the CRDT-op branch. (The seed-declined exit transmitted
								// nothing; the post-create-throw exit may have transmitted but
								// conservatively leaves the window closed — an unsuppressed
								// self-echo there is absorbed by the hash-skip dedupe.)
								success = true;
							} else {
								// ponytail: near-unreachable — a fresh in-cap note seedOnce's
								// its body (non-null). If a live remote storm made the seed
								// decline, the row exists + id is confirmed but no baseline is
								// recorded, so the next edit re-pushes over the CRDT-op branch
								// and delivers the body. Upgrade path: retry the seed here.
								rlog().warn(
									"crdt",
									`crdt_create ok but body seed declined (will deliver on next edit): ${noteRef(pushedPath)}`,
								);
							}
							// Vault-channel fan-out: enroll (STEP1) only for a live-bound note,
							// matching the CRDT-op branch. An idle note's seed already shipped
							// over the channel and it receives future updates over broadcast.
							if (this.isLiveBound(normalizePath(pushedPath))) {
								this.openRoom(effectiveId, "create");
							}
							devLog().log(
								"push",
								`crdt_create ok: ${pushedPath} (id=${effectiveId})`,
							);
							rlog().info(
								"push",
								`CRDT create ok: ${noteRef(pushedPath)} | id=${effectiveId}`,
							);
							this.clearNameTaken(pushedPath);
							return true;
						} catch (seedErr) {
							// crdtCreate already RESOLVED — the row exists server-side
							// (possibly under the remapped effectiveId). Unlike the
							// crdtCreate-rejection case below, we must NOT fall through to
							// the REST cascade: that would create a second row under the
							// stale mint id against a path the server already owns. Treat
							// this like the seed-declined (null) branch above: the row
							// exists, confirm it and return true — the body self-heals on
							// the next edit's CRDT-op push.
							rlog().warn(
								"crdt",
								`crdt_create ok but post-create step threw (row exists, self-heals on next edit): ${noteRef(pushedPath)} | ${String(seedErr)}`,
							);
							// Baseline deliberately null: this exit may have transmitted, but
							// leaves the echo-cooldown window closed conservatively (an
							// unsuppressed self-echo is absorbed by the hash-skip dedupe).
							await this.adoptCreateAck(effectiveId, pushedPath, null);
							this.clearNameTaken(pushedPath);
							return true;
						}
					} catch (err) {
						// crdtCreate itself REJECTED — the row was never created. Two cases.
						//
						// recently_deleted (delete-wins window, backend #970): the path was
						// just deleted on another device. Converge by TRASHING our local
						// copy, exactly what the retired batch path did — retrying past the
						// window resurrects the note on every device (review finding 1).
						if (switched()) return false;
						const createReason = crdtOpFailureReason(err);
						if (createReason === "recently_deleted") {
							rlog().info(
								"push",
								`recently_deleted — trashing local ${noteRef(pushedPath)} to honor remote delete`,
							);
							const fresh = !this.isTracked(normalizePath(file.path));
							const kept = await this.keepUnconfirmedText(
								file,
								noteId,
								"refused create",
								fresh,
							);
							if (kept === false) return false;
							if (switched()) return false;
							await this.trashRemotelyDeleted(file);
							this.logEntry("push", pushedPath, "skipped", "recently_deleted");
							return false;
						}
						// Another note holds this name. Retrying cannot help and the
						// server is healthy: park it, tell the user, no backoff, no queue.
						if (isNameTaken(createReason)) {
							this.parkNameTaken(file);
							report?.({ kind: "refused" });
							return false;
						}
						// A plan cap: close the shared gate so no other create it covers is
						// sent, and do NOT enqueue a retry. Each queued retry used to
						// rediscover the cap on its own (prod 2026-10-17 retry storm).
						if (this.tripPlanLimit(createReason, parentFolder(pushedPath))) {
							// Not under an id from an earlier session: the server may have
							// deleted that note, and the mark would keep the id
							// (`resendUnprovenNotes` gives an unmarked note a fresh one).
							if (this.isUnackedMint(noteId)) this.markQueuedNewFile(pushedPath);
							report?.({ kind: "refused" });
							return false;
						}
						// Anything else retryable (create_failed, rate-limit, timeout,
						// transport) is the server's state, not this note's: hold EVERY
						// create, or the sweep re-sends the whole vault into it (prod
						// 2026-10-22). Terminal reasons are per-op and do not. A
						// rate limit that named its wait holds for exactly that.
						if (
							reachedServer &&
							(!createReason || !TERMINAL_REASONS.has(createReason))
						) {
							this.notesCapGate?.backoff(
								noteId,
								createReason === "rate_limited"
									? crdtOpRetryAfterMs(err)
									: undefined,
							);
						}
						// Anything else (rate-limit, transport): enqueue a durable
						// crdt_create so the genesis is HELD and retried (transient) or
						// surfaced (terminal) by the CrdtOpQueue. Return FALSE — a queued
						// create is not a synced note; counting it as pushed let the recap
						// claim success for notes the queue could still drop (finding 3).
						rlog().warn(
							"crdt",
							`crdt_create failed, enqueued for durable retry: ${noteRef(pushedPath)} | ${String(err)}`,
						);
						this.crdtEnqueue?.({ kind: "create", docId: noteId, path: pushedPath });
						return false;
					} finally {
						await this.endCreate(pushedPath);
					}
				}

				// CRDT-sole: in-cap markdown notes converge over CRDT (handled
				// above). The only REST note path kept is for notes OUTSIDE the CRDT
				// domain — non-markdown text notes (.canvas is JSON) and oversized
				// markdown (> the 8 MB WS-frame CRDT cap) — analogous to attachments.
				// An in-cap md note reaching here (channel down, crdt_create unwired,
				// or a genesis reject) is NOT REST-pushed: it stays on disk and
				// re-pushes over CRDT on reconnect. LWW (no version/base_hash → no
				// 409/conflict surface); the server may still sanitize the path.
				if (
					this.isCrdtEligible(file) &&
					!exceedsCrdtNoteLimit(content, MAX_CRDT_NOTE_BYTES)
				) {
					// The CRDT create branch above was skipped (crdt: topic not joined
					// yet, crdtCreate unwired, or already server-known). If the server has
					// no row for this note, enqueue a durable crdt_create so a note created
					// before join is HELD and delivered on join (test_27) rather than
					// deferred to a best-effort reconnect re-push that can drop it.
					// Coalesced by docId; the head is set only on the queue's ack.
					if (
						this.crdtEnqueue &&
						this.crdt &&
						noteId &&
						!this.hasServerNote(noteId) &&
						!this.capHoldsNote(pushedPath)
					) {
						this.crdtEnqueue({ kind: "create", docId: noteId, path: pushedPath });
					}
					return false;
				}
				// REST covers notes outside the CRDT domain (canvas, oversized md).
				// Same cap, same gate: skip row-adding pushes while closed, and let a
				// REST refusal close it for every path.
				if (this.capHoldsNote(pushedPath)) return false;
				// A path-addressed push under our pending folder op names a path the
				// server does not have yet: queue it, and the replay hold
				// (holdsRestReplay) sends it once the op leaves.
				if (this.createWaitsForFolderOp(pushedPath)) {
					await this.enqueueChange({
						path: pushedPath,
						action: "upsert",
						kind: "note",
						mtime,
						timestamp: Date.now(),
						vaultId: this.settings.vaultId ?? undefined,
						...(force ? { forced: true } : {}),
					});
					return false;
				}
				const ctime = fileTimes(file).ctime;
				const resp =
					ctime === undefined
						? await this.api.pushNote(pushedPath, content, mtime)
						: await this.api.pushNote(
								pushedPath,
								content,
								mtime,
								undefined,
								undefined,
								undefined,
								ctime,
							);
				if (switched()) return false;
				if ("conflict" in resp) {
					// Unconditional push (no version) never conflicts server-side; guard
					// for the type union only.
					return false;
				}
				const serverPath = resp.note.path;
				// The version is the row's proof of this ack (`hasServerNoteProof`).
				const acked: FileSyncState = {
					hash,
					version: resp.note.version,
					serverHash: resp.note.content_hash,
				};
				if (file.path !== pushedPath) {
					// Renamed locally while in flight; handleRename owns the new path.
					devLog().log(
						"push",
						`sanitize-rename skipped: file moved during push (${pushedPath} → ${file.path})`,
					);
				} else if (
					serverPath &&
					serverPath !== pushedPath &&
					// A refused server path is not followed: the note stays where it is.
					!this.refusesInboundFile(serverPath)
				) {
					const localFile = this.app.vault.getFileByPath(pushedPath);
					if (localFile) {
						await this.renameInVault(localFile, pushedPath, serverPath);
						new Notice(
							t('Engram Sync: renamed "{name}" (unsupported characters)', {
								name: pushedPath.split("/").pop() ?? pushedPath,
							}),
						);
					}
					// Move the merge base with the file. It was previously left
					// behind entirely: dropBase:false with no baseStore.rename, so a
					// server-side path sanitization stranded the note's FULL TEXT
					// under a path that no longer exists, with nothing to ever evict
					// it but the 50MB LRU. Renaming keeps the base useful as an LCA
					// AND removes the old key, so the dropBase:false below is now
					// just "already handled" rather than "deliberately skipped".
					this.baseStore?.rename(normalizePath(pushedPath), normalizePath(serverPath));
					this.dropPath(normalizePath(pushedPath), { dropBase: false });
					this.stampSyncedRow(normalizePath(serverPath), acked);
					// The server MOVED the note (path sanitization), so the old path's
					// claim is genuinely dead and must be released, not just
					// forgotten: a forget hides the old key from `pathForId`, which
					// is exactly what the `set` below consults to remove a stale
					// claim — so both keys survived in the doc, naming one note at
					// two paths.
					this.noteIdMap?.release(normalizePath(pushedPath));
					this.noteIdMap?.set(normalizePath(serverPath), resp.note.id);
				} else {
					this.stampSyncedRow(normalizePath(file.path), acked);
					this.noteIdMap?.set(normalizePath(file.path), resp.note.id);
				}
				if (file.path === pushedPath) {
					pushedNoteParse = {
						path: resp.note.path ?? pushedPath,
						parseStatus: resp.note.parse_status,
						parseReason: resp.note.parse_reason,
					};
				}
			}
			success = true;
			this.issues.clear(file.path);
			if (pushedNoteParse) {
				this.recordParseStatus(
					pushedNoteParse.path,
					"note",
					pushedNoteParse.parseStatus,
					pushedNoteParse.parseReason,
				);
			}
			devLog().log("push", `ok: ${file.path}`);
			rlog().info(
				"push",
				`Push ok: ${noteRef(file.path)} | type=${isBinary ? "attachment" : "note"}`,
			);
			// The path lives again on the server: a delete still queued for it
			// (a 429'd or offline delete before this recreate) is now stale and
			// would delete the copy just uploaded. Supersede it.
			// Only a delete queued BEFORE this upload started: one made while it
			// was in flight is the user's newer intent and must win.
			const vaultForPath = this.settings.vaultId ?? undefined;
			const queuedDelete = this.queue.get(pushedPath, vaultForPath);
			if (queuedDelete?.action === "delete" && queuedDelete.timestamp < pushStartedAt) {
				this.queue.cancel(pushedPath, vaultForPath);
				rlog().info("queue", `Queued delete superseded by upload: ${noteRef(pushedPath)}`);
			}
			this.goOnline();
		} catch (e) {
			report?.({ kind: "failed", error: e });
			this.reportVaultNotFound(e);
			// A reply for a vault that is no longer active decides nothing here.
			if (switched()) return false;
			if (e instanceof LimitExceededError && planLimitOf(e.reason)) {
				this.tripPlanLimit(e.reason, parentFolder(pushedPath));
			}
			const msg = errMsg(e, file.path);
			const classified = categorizeError(e);
			// Attachments only: a note's queue entry carries crdt/noteId fields
			// this content-free entry would overwrite.
			if (classified.rateLimited && isBinary) {
				rlog().warn("push", `Push rate limited, re-queued: ${noteRef(file.path)}`);
				await this.deferRateLimited(this.uploadEntry(file, force), classified);
				return false;
			}
			// Plan-limit 402s (needs_pro, quota) are expected Free-tier outcomes,
			// not programming errors — don't pollute the dev console. Gate by
			// disposition so both informational reasons stay quiet, and the folder
			// limit with them; other categories keep the error log for triage.
			if (
				issueDisposition(classified.category) !== "informational" &&
				classified.category !== "folder_limit"
			) {
				// biome-ignore lint/suspicious/noConsole: error boundary
				console.error("Engram Sync: failed to push %s", file.path, e);
			}
			const now = Date.now();
			this.issues.record({
				path: file.path,
				kind: isBinary ? "attachment" : "note",
				category: classified.category,
				status: classified.status,
				// Surface the backend's own message (e.g. "failed to upload to
				// storage backend") rather than the bare "Request failed, status N".
				message: classified.message,
				sizeBytes: classified.category === "too_large" ? file.stat.size : undefined,
				upgradeUrl: classified.upgradeUrl,
				parkedAt: isBinary ? this.parkStamp(file) : undefined,
				firstFailedAt: now,
				lastFailedAt: now,
				attempts: 1,
			});
			if (classified.category === "quota") this.noteStorageFull(file);
			if (classified.category === "folder_limit") {
				// Held, not failed: the self-heal sweep sends the untracked file
				// once the hold ends.
				rlog().info("push", `Held at the folder limit: ${noteRef(file.path)}`);
				return false;
			}
			const attempts = this.issues.get(file.path)?.attempts ?? 1;
			// Not while the version floor refuses us: the update banner owns that.
			if (!(isHttpStatus(e, 426) && isUpgradeRequired())) {
				this.tallyIssue(classified.category, classified.userMessage);
			}
			devLog().log("error", `push failed: ${file.path} — ${msg} (${classified.category})`);
			rlog().error(
				"push",
				`Push failed: ${noteRef(file.path)} — ${msg} | category=${classified.category}`,
				e instanceof Error ? e.stack : undefined,
			);
			this.logEntry("push", file.path, "error", msg, classified.category);
			// Re-queue for retry only while it's worth it. Terminal failures (413,
			// 402) never retry; non-terminal failures retry until RETRY_CAP, then
			// park in the Sync Center — retrying a broken storage backend forever
			// just hammers it. Content-free entry; content re-read on flush.
			if (shouldRetryAfterFailure(classified, attempts)) {
				await this.enqueueChange({
					path: file.path,
					action: "upsert",
					kind: isBinary ? "attachment" : "note",
					mtime: msToSeconds(file.stat.mtime),
					timestamp: Date.now(),
					vaultId: this.settings.vaultId ?? undefined,
					...(force ? { forced: true } : {}),
				});
			} else if (!classified.terminal) {
				// Transient, but past RETRY_CAP: no queue entry is written. The file
				// stays untracked for the self-heal sweep; report the give-up.
				rlog().anomaly("push", "push_gave_up", {
					attempts,
					attachment: isBinary,
					network: classified.category === "network",
				});
			}
			// Only true connection loss (no HTTP response) takes the plugin
			// offline — a per-file 5xx leaves the backend reachable.
			this.maybeGoOffline(e);
		} finally {
			// Delete the SNAPSHOT, not the live path — if the file moved during
			// the push, deleting file.path would leave the old path stuck in the
			// pushing set forever (blocking future pushes + WS echo handling).
			this.pushing.delete(pushedPath);
			this.releasePushSlot();
			// Keep path suppressed for a cooldown period after push completes.
			// WebSocket events often arrive after the push finishes, and without this
			// the echo suppression in handleStreamEvent would miss them.
			//
			// Gated on `success`: only a push that actually transmitted content (a
			// real POST or a CRDT emit) may open this window. The various no-op
			// exits (echo hash-skip for notes/attachments, failed pushes caught
			// above) leave `success` false — nothing reached the server, so there is
			// no self-echo to suppress. Opening the window on those no-ops used to
			// let it swallow a legitimately-arriving second remote update within the
			// cooldown (Engram#944).
			// Snapshot path, not file.path: the self-echo arrives under the path we
			// SENT. After a mid-flight rename, marking the live path would leave the
			// old path's echo unsuppressed (recreating the renamed-away file) and
			// wrongly swallow a genuine remote update to the new path (Engram#944
			// class). Mirrors the batch path, which marks e.pushedPath.
			if (success) this.markRecentlyPushed(pushedPath);
			this.emitStatus();
		}
		return success;
	}

	/** Count a refused or failed file for the batch's one Notice. A plan-limit
	 *  skip (needs_pro, quota) counts as skipped: it drives the session toast
	 *  (drained by pushAll / pushModifiedFiles) and the progress count. The
	 *  rest count for "N files failed to sync", but for the folder limit: the
	 *  gate tells about that one. */
	private tallyIssue(category: SyncIssueCategory, userMessage: string): void {
		if (category === "folder_limit") return;
		if (issueDisposition(category) === "informational") {
			this.attachmentLimitedThisBatch += 1;
			return;
		}
		this.failuresThisBatch += 1;
		this.firstFailureMessageThisBatch ??= userMessage;
		this.firstFailureCategoryThisBatch ??= category;
	}

	/** True iff the issue store already has a parked *informational* entry for this
	 *  path (e.g. backend returned 402 attachments_disabled or 402 storage-quota on a
	 *  prior push). Used to short-circuit re-push attempts without hitting the
	 *  network — survives plugin reloads because the issue store is persisted. */
	private hasInformationalIssue(file: TFile): boolean {
		const issue = this.issues.get(file.path);
		if (!issue || issueDisposition(issue.category) !== "informational") return false;
		return !issue.unsent || this.storageFullFor(file) !== null;
	}

	/** True iff `file` is parked under a permanent refusal (too_large,
	 *  unsupported, name_taken) recorded for its current size, mtime and plan. */
	private isParked(file: TFile): boolean {
		const issue = this.issues.get(file.path);
		return (
			(issue?.category === "too_large" ||
				issue?.category === "unsupported" ||
				issue?.category === "name_taken") &&
			issue.parkedAt === this.parkStamp(file)
		);
	}

	/** The server refused `file`'s create or rename because another note holds
	 *  its name. Retrying the same name can only be refused again, so it is
	 *  parked: kept on disk untouched, shown in the Sync Center, and not sent
	 *  again while unchanged (`isParked`). Clearing events: an edit (the park
	 *  stamp moves), a rename or delete of the file (`clearNameTaken`), the
	 *  user dismissing the issue, a vault switch, and the server freeing the
	 *  name: every full sync re-sends each parked note once
	 *  (`recheckNameTaken`), bounded by the number of parked notes. Told once
	 *  per park: a re-send refused again (an edit, the full-sync re-check)
	 *  only refreshes the stamp. */
	private parkNameTaken(file: TFile): void {
		const stamp = this.parkStamp(file);
		const standing = this.issues.get(file.path);
		if (standing?.category === "name_taken" && standing.parkedAt === stamp) return;
		const told = standing?.category === "name_taken";
		const message = t("A note with that name already exists: {path}", { path: file.path });
		const now = Date.now();
		this.issues.record({
			path: file.path,
			kind: "note",
			category: "name_taken",
			message,
			parkedAt: stamp,
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		if (!told) new Notice(message, 10_000);
		rlog().warn("push", `Name taken on server, parked until changed: ${noteRef(file.path)}`);
		this.logEntry("push", file.path, "error", "name_taken", "name_taken");
		this.emitStatus();
	}

	/** Server-side clearing event for `parkNameTaken`: re-send every parked
	 *  note once. The server is the only one who knows whether the name is
	 *  still held; a success clears the issue, a refusal re-parks it silently. */
	private async recheckNameTaken(): Promise<void> {
		for (const issue of this.issues.all()) {
			if (issue.category !== "name_taken") continue;
			const file = this.app.vault.getFileByPath(normalizePath(issue.path));
			if (!file) {
				this.issues.clear(issue.path);
				continue;
			}
			this.issues.unpark(issue.path);
			await this.pushFile(file);
		}
	}

	/** The file left `path` (renamed or deleted): its name-taken park is moot. */
	private clearNameTaken(path: string): void {
		if (this.issues.get(path)?.category === "name_taken") this.issues.clear(path);
	}

	/** The CRDT op queue dropped a terminally refused op (main.ts `onTerminal`).
	 *  A queued create refused for its name parks the file the same way a
	 *  direct push does, but only when that file is still this note: the path
	 *  may hold another note by now. */
	onCrdtOpTerminal(op: CrdtOp, reason: string, reply?: Record<string, unknown>): void {
		if (op.kind === "delete" && reason === "stale_base") {
			this.restoreRefusedDelete(op, reply?.change);
			return;
		}
		if (op.kind !== "create" || !isNameTaken(reason)) return;
		const path = (op.payload as CrdtOpPayload | undefined)?.path;
		if (!path) return;
		const mapped = this.noteIdMap?.get(normalizePath(path));
		if (mapped && mapped !== op.docId) return;
		const file = this.app.vault.getFileByPath(normalizePath(path));
		if (file) this.parkNameTaken(file);
	}

	/** A queued delete failed MAX_ATTEMPTS sends and keeps retrying (main.ts
	 *  `onDeleteStuck`): one Sync Center row and one log line, not one per try. */
	onCrdtDeleteStuck(op: CrdtOp): void {
		const path = (op.payload as CrdtOpPayload | undefined)?.path ?? op.docId;
		if (!recordDeleteRetrying(this.issues, path, Date.now())) return;
		rlog().warn(
			"crdt",
			`delete not delivered after ${op.attempts} tries, retrying: ${op.docId}`,
		);
		this.emitStatus();
	}

	/** The delete left the queue (main.ts `onDeleteSettled`): its row goes. */
	onCrdtDeleteSettled(op: CrdtOp): void {
		const path = (op.payload as CrdtOpPayload | undefined)?.path ?? op.docId;
		if (clearDeleteRetrying(this.issues, path)) this.emitStatus();
	}

	/** The server refused this device's delete: the note gained content this
	 *  device never saw (#745). An old offline delete must not silently lose
	 *  someone else's later edit, so the note comes back, from the live row
	 *  the refusal carries, through the feed's own apply (`applySyncChange`),
	 *  and the Sync Center says why. The refusal lifts this device's delete
	 *  fence, which the row's seq may not pass (`reviveRefused`).
	 *
	 *  Deferred one turn: the op is still queued until this hook returns, and a
	 *  queued delete blocks every upsert of its id. The 60 s delete tombstone
	 *  would block it too, so it comes off. */
	private restoreRefusedDelete(op: CrdtOp, change: unknown): void {
		const path = (op.payload as CrdtOpPayload | undefined)?.path ?? op.docId;
		const tomb = this.recentlyDeleted.get(op.docId);
		if (tomb) {
			this.time.clearTimeout(tomb.timer);
			this.recentlyDeleted.delete(op.docId);
		}
		// The registry's seq fence too: the row may sit at it (`reviveRefused`).
		this.crdt?.reviveRefused?.(op.docId);
		const now = Date.now();
		this.issues.record({
			path,
			kind: "note",
			category: "conflict",
			message:
				"Not deleted: this note was edited on another device after this one last saw it. " +
				"It was restored; delete it again to remove it everywhere.",
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		this.emitStatus();
		const row = change as SyncChange | undefined;
		if (row?.id !== op.docId) {
			rlog().warn("crdt", `delete refused (stale_base) with no row to restore: ${op.docId}`);
			return;
		}
		rlog().info("crdt", `delete refused (stale_base), restoring: ${op.docId}`);
		const switched = this.vaultFence();
		this.time.setTimeout(() => {
			if (switched()) return; // the row is the old vault's
			void this.applySyncChange(row).catch((e: unknown) =>
				rlog().error("crdt", `restore after stale_base failed: ${op.docId}: ${errMsg(e)}`),
			);
		}, 0);
	}

	/** What a permanent attachment refusal depends on: the file's content
	 *  (size + mtime, no read needed) and the plan's file limit. */
	private parkStamp(file: TFile): string {
		const plan = this.planState;
		return `${file.stat.size}:${file.stat.mtime}:${plan?.tier ?? "-"}:${plan?.maxFileBytes ?? "-"}`;
	}

	/** Plan-limit pre-check for an attachment, using last-known PlanState. Returns
	 *  a category to skip under (mirroring the backend's 413/402 outcomes), or null
	 *  to proceed with the upload. The backend remains the authoritative fallback
	 *  when local plan state is stale (null → we defer to the server). */
	private preGateAttachment(
		file: TFile,
	): { category: SyncIssueCategory; message: string; upgradeUrl?: string } | null {
		const plan = this.planState;
		if (!plan) return null; // unknown limits → let the backend decide
		if (plan.maxFileBytes > 0 && file.stat.size > plan.maxFileBytes) {
			return {
				category: "too_large",
				message: t("File exceeds the {limit} limit", {
					limit: formatBytes(plan.maxFileBytes),
				}),
			};
		}
		if (plan.attachmentsTextOnly && !isTextAttachment(file.extension)) {
			return {
				category: "needs_pro",
				message: t("This file type isn't accepted by this server."),
			};
		}
		return null;
	}

	/** Drain the batch failure tally for an aggregated, deduped Notice. Returns
	 *  the count of generic failures since the last drain plus the first server
	 *  message seen, and resets the tally. Consumed by the in-class batch
	 *  toast (flushFailureSummaryToast); public for tests. */
	drainFailureSummary(): {
		count: number;
		firstMessage?: string;
		firstCategory?: SyncIssueCategory;
	} {
		const count = this.failuresThisBatch;
		const firstMessage = this.firstFailureMessageThisBatch;
		const firstCategory = this.firstFailureCategoryThisBatch;
		this.failuresThisBatch = 0;
		this.firstFailureMessageThisBatch = undefined;
		this.firstFailureCategoryThisBatch = undefined;
		return { count, firstMessage, firstCategory };
	}

	/** Emit a single aggregated, deduped Notice covering all generic push
	 *  failures this batch — "N file(s) failed to sync — open Sync Center" with
	 *  the first server message. Replaces silent per-file console errors with one
	 *  actionable signal. Called once at the end of pushModifiedFiles / pushAll. */
	private flushFailureSummaryToast(): void {
		const { count, firstMessage, firstCategory } = this.drainFailureSummary();
		if (count <= 0) return;
		const noun = count === 1 ? "file" : "files";
		const detail = firstMessage ? ` (${firstMessage})` : "";
		new Notice(
			t("Engram: {count} files failed to sync{detail} — open Sync Center", { count, detail }),
			10_000,
		);
		// The Notice stays on-device and may show the message; the remote line
		// gets the category only — the message can be raw text naming the file.
		rlog().warn(
			"push",
			`${count} ${noun} failed to sync | category=${firstCategory ?? "unknown"}`,
		);
	}

	/** Emit a single batched toast covering all attachments skipped this batch
	 *  with `needs_pro`. Called once at the end of pushModifiedFiles / pushAll.
	 *  The toast fires at most once per session (subsequent batches stay
	 *  silent) so the user isn't repeatedly nagged on every sync interval.
	 *  Spec §4.6 — Free tier batched skip handling. */
	private flushAttachmentLimitedToast(): void {
		const count = this.attachmentLimitedThisBatch;
		this.attachmentLimitedThisBatch = 0;
		// Stash for the terminal progress event's `skipped` tally — survives the
		// reset above (which the once-per-session toast guard below relies on).
		this.lastBatchSkipped = count;
		if (count <= 0) return;
		if (this.attachmentLimitToastShown) return;
		this.attachmentLimitToastShown = true;
		const noun = count === 1 ? "attachment" : "attachments";
		new Notice(
			t("Engram: {count} attachments skipped. See Sync Center for why.", {
				count,
			}),
			10_000,
		);
		rlog().info(
			"push",
			`Skipped ${count} ${noun} (attachments_disabled) — batched toast emitted`,
		);
	}

	/** Test hook: how many attachments were marked needs_pro since the last
	 *  flush. Drained when the toast fires. */
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: read by tests/sync.test.ts via (engine as any)
	private getAttachmentLimitedCount(): number {
		return this.attachmentLimitedThisBatch;
	}

	/** Test hook: whether the session has already shown the batched toast. */
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: read by tests/sync.test.ts via (engine as any)
	private hasShownAttachmentLimitToast(): boolean {
		return this.attachmentLimitToastShown;
	}

	// --- Plan state ---

	/** Store new plan state; on a capability gain (upgrade unlocks non-text
	 *  attachments), re-attempt the attachments parked as informational
	 *  plan-skips. Persists via onPlanStatePersist so a reload keeps the state. */
	applyPlanState(next: PlanState): void {
		// Skip the persist when nothing but `updatedAt` moved: a persist rewrites
		// data.json wholesale, and every `user:` join reply re-reads the plan, so
		// without this a periodic reconnect rewrites the file forever (#535).
		// Still assigned: `updatedAt` is the freshness stamp readers rely on.
		if (samePlanState(this.planState, next)) {
			this.planState = next;
			return;
		}
		const gained = attachmentCapabilityGained(this.planState, next);
		const tierChanged = this.planState !== null && this.planState.tier !== next.tier;
		this.planState = next;
		this.onPlanStatePersist?.(next);
		if (tierChanged && this.notesCapGate) {
			// The caps moved with the tier. Upload what the gate held now,
			// not after the 10 min hold plus the next sweep tick.
			const held = this.notesCapGate.isClosed() || this.notesCapGate.foldersHeld();
			this.notesCapGate.reset();
			// Skipped (idle) if a push is mid-flight: the periodic sweep then
			// picks the held files up, since the gate is already open.
			if (held) {
				this.capResync = this.runSelfHealSweep("plan change");
			}
		}
		if (gained) {
			devLog().log("push", "plan capability gained — re-syncing skipped attachments");
			rlog().info("push", "Plan capability gained — re-syncing skipped attachments");
			void this.resyncSkippedAttachments();
		}
	}

	/** Seed plan state from persisted settings on load WITHOUT triggering a
	 *  re-sync. A normal reload must not be read as an upgrade: applyPlanState
	 *  would see prev=null and treat any non-text-only plan as a fresh capability
	 *  gain, spuriously re-pushing every parked attachment on every launch. */
	hydratePlanState(p: PlanState): void {
		this.planState = p;
	}

	/** The current plan state (test/UI hook). */
	getPlanState(): PlanState | null {
		return this.planState;
	}

	/** Re-push every file currently parked as an informational plan-skip
	 *  (needs_pro / quota). Force-pushes AND bypasses the needs_pro short-circuit
	 *  so the upload is actually re-attempted; the normal push success path
	 *  clears the issue. Wired to the channel's upgrade event and the Sync Center
	 *  "Sync these now" button. */
	async resyncSkippedAttachments(): Promise<void> {
		const skipped = this.issues
			.all()
			.filter((i) => issueDisposition(i.category) === "informational");
		if (skipped.length === 0) return;
		this.storageFull = null; // the storage may have grown: ask once more
		for (const issue of skipped) {
			const file = this.app.vault.getAbstractFileByPath(normalizePath(issue.path));
			if (file instanceof TFile && !this.storageFullFor(file)) {
				await this.pushFile(file, /* force */ true, /* bypassPlanSkip */ true);
			}
		}
		new Notice(
			t("Engram: plan upgraded — syncing {count} attachments…", { count: skipped.length }),
			6_000,
		);
	}

	/** Every engine rename: `vault.rename`, refusing to move anything into or
	 *  out of a non-vault path (a file opened from outside the vault). `from` is
	 *  where the caller found it: moved by the user since, it is not ours to move
	 *  (#865). */
	private async renameInVault(file: TAbstractFile, from: string, to: string): Promise<void> {
		if (normalizePath(file.path) !== normalizePath(from)) throw new Error("moved meanwhile");
		assertVaultPath(file.path, "move");
		assertVaultPath(to, "move a file to");
		await this.app.vault.rename(file, to);
	}

	/** Every engine trash: Obsidian's `fileManager.trashFile`, so the user's
	 *  "Deleted files" option is honoured, then the local `.trash` when the
	 *  system trash refuses. Throws when the file could not be removed.
	 *
	 *  `trashFile` is typed `Promise<void>` but resolves `false` when the
	 *  system trash refuses the file: it shows a notice and leaves the file
	 *  where it was, without throwing. gio refuses every tmpfs or other
	 *  "system internal" mount, for one. Read as success, a server delete was
	 *  never applied while its sync row was dropped, so the self-heal sweep
	 *  uploaded the file again as new (0.106.0 staging matrix row 12: a
	 *  folder-rename cascade duplicated the moved attachment), and every
	 *  emptied folder stayed. The fallback is Obsidian's own local trash, the
	 *  bytes stay recoverable: in 1.15.1 `Vault.trash(file, false)` is exactly
	 *  `adapter.trashLocal(file.path)` behind a vault-root guard, and both
	 *  adapters move the file into `.trash` first and only then reconcile it,
	 *  so the vault `delete` event for the path fires after the file left it,
	 *  as with `trashFile`. Called on the adapter because `Vault.trash` is
	 *  linted out (it bypasses the deletion preference, which `trashFile`
	 *  just honoured and could not carry out). `trashFile` also answers false
	 *  for the vault root, so the root guard is ours here. */
	private async trashInVault(file: TAbstractFile): Promise<void> {
		assertVaultPath(file.path, "trash");
		const trashed: unknown = await this.app.fileManager.trashFile(file);
		if (trashed !== false) return;
		if (file.path === "" || file.path === "/" || file === this.app.vault.getRoot?.()) {
			throw new Error("refusing to trash the vault root");
		}
		rlog().anomaly("sync", "system_trash_refused");
		rlog().warn(
			"sync",
			`System trash refused ${noteRef(file.path)}, moved to the vault's .trash instead`,
		);
		await this.app.vault.adapter.trashLocal(file.path);
	}

	/** Trash a file whose deletion was decided REMOTELY (WS delete event, pull
	 *  tombstone, relocation/orphan/bootstrap cleanup). Marks the path first so
	 *  the vault 'delete' event this trash fires skips the server push in
	 *  handleDelete — every sync-applied deletion must route through here, or
	 *  its echo-push can tombstone a note recreated at the path since. */
	private async trashRemotelyDeleted(file: TAbstractFile): Promise<void> {
		this.engineTrashing.set(file, file.path);
		this.files.mark(file.path, "remotelyDeleted", ECHO_COOLDOWN_MS);
		// Increment BEFORE the trash (Obsidian can dispatch the delete event
		// during the await), but roll back on a throw: a trash that failed left
		// the file in place, and stranded echo state (counter OR the 5s marker)
		// would swallow the user's NEXT genuine delete of it (#419 reviews,
		// rounds 2+3). The rollback is conditional on our own increment still
		// being unconsumed — if the partial trash's delete event already fired
		// during the await, decrementing again would steal a sibling counter.
		const before = this.engineTrashedPaths.get(file.path) ?? 0;
		this.engineTrashedPaths.set(file.path, before + 1);
		try {
			await this.trashInVault(file);
		} catch (e) {
			if ((this.engineTrashedPaths.get(file.path) ?? 0) > before) {
				this.consumeEngineTrash(file.path);
			}
			this.files.clearMarker(file.path, "remotelyDeleted");
			this.engineTrashing.delete(file);
			throw e;
		}
	}

	/** Suppress WebSocket echoes for a path for ECHO_COOLDOWN_MS after push. */
	private markRecentlyPushed(path: string): void {
		this.files.mark(path, "pushed", ECHO_COOLDOWN_MS);
	}

	/** Check if a path was recently pushed (for echo suppression). */
	// biome-ignore lint/correctness/noUnusedPrivateClassMembers: read by tests/sync.test.ts via (engine as any)
	private isRecentlyPushed(path: string): boolean {
		return this.files.has(path, "pushed");
	}

	/** Suppress the handleModify echo of the engine's own disk write (a
	 *  flushFromCrdt write or an attachment download) for ECHO_COOLDOWN_MS.
	 *  Marked BEFORE the write: Obsidian dispatches `create`/`modify` inside it.
	 *  For a download this is what stops the bytes going straight back up. The
	 *  echo push used to rely on the row's hash alone. `rekeyMoved` cancels a
	 *  push still armed, but not one already in flight: pushFile reads
	 *  `file.path` after `await readBinary`, so a server folder move that
	 *  re-keys the row in that await leaves no row at the old path, and the
	 *  bytes went up there (e2e test_108).
	 *  Separate from recentlyPushed so a post-push cooldown never swallows a
	 *  genuine local edit. */
	private markRecentlyFlushed(path: string): void {
		this.files.mark(path, "flushed", ECHO_COOLDOWN_MS);
	}

	/** Record a note_id THIS device just deleted so neither CRDT convergence
	 *  path resurrects it during the delete-wins window (backend #970).
	 *
	 *  `path` is stored with it because the tombstone alone cannot tell the two
	 *  things it must distinguish apart: a stale echo of THIS delete (same path
	 *  — block it, that is the whole point of #970) from the other leg of a
	 *  RENAME (different path — the note is alive and must not be blocked). See
	 *  `clearTombstoneOnRelocation`. Inlines the former `markWithTtl`, whose
	 *  only caller this was. */
	private markRecentlyDeleted(noteId: string, path: string): void {
		const existing = this.recentlyDeleted.get(noteId);
		if (existing) this.time.clearTimeout(existing.timer);
		this.recentlyDeleted.set(noteId, {
			path: normalizePath(path),
			timer: this.time.setTimeout(() => {
				this.recentlyDeleted.delete(noteId);
			}, RECENT_DELETE_COOLDOWN_MS),
		});
	}

	/** An inbound upsert is the server asserting an id is ALIVE at a path. If
	 *  that path differs from the one this device tombstoned the id at, the two
	 *  frames are the two legs of ONE rename, and the "delete" was never a user
	 *  delete — so the tombstone has to come off.
	 *
	 *  The rename guard one level up (`relocated`, in the delete branch) only
	 *  catches this when the upsert for the NEW path is processed FIRST, which
	 *  is the order its comment assumes. Prod delivers the other order too: with
	 *  the delete first, `pathForId` still answers the OLD path, the delete reads
	 *  as genuine, and the id is tombstoned for 60s and its Y.Doc destroyed. Both
	 *  convergence paths then skip the note (`fan-out skip`, `op-replay skip`)
	 *  and the editor's doc is gone — the user-visible bug is "the rename lands,
	 *  then typing stops syncing", self-healing only on reload or after the TTL.
	 *  Checking the RECORDED path instead of arrival order is order-independent,
	 *  so neither delivery order can produce it.
	 *
	 *  A same-path upsert is exactly the stale echo #970 exists to block: leave
	 *  that tombstone standing.
	 *
	 *  The registry's delete tombstone follows the same rule, seq-gated: with a
	 *  `seq` at or past its fence, an upsert at a different path lifts it too
	 *  (the old-leg delete can carry the rename's own seq, Engram#2233). Returns
	 *  whether THAT tombstone came off, so the caller loads the fresh doc. */
	private clearTombstoneOnRelocation(noteId: string, path: string, seq?: number): boolean {
		const revived =
			seq !== undefined &&
			this.crdt?.reviveRelocated?.(noteId, normalizePath(path), seq) === true;
		const tomb = this.recentlyDeleted.get(noteId);
		if (!tomb || tomb.path === normalizePath(path)) return revived;
		this.time.clearTimeout(tomb.timer);
		this.recentlyDeleted.delete(noteId);
		rlog().info(
			"ws",
			`Delete tombstone cleared — ${noteId} is alive at ${noteRef(path)}, so the delete of ` +
				`${noteRef(tomb.path)} was a rename's old leg`,
		);
		return revived;
	}

	/** MINT REFUSAL (backend #972, PRs #216/#217) — the single decision both
	 *  every mint seam routes through
	 *  (docs/context/crdt-batch-push-duplication.md). A mint means "brand-new,
	 *  never-synced local note". A file this engine itself recently flushed to
	 *  disk (flushFromCrdt → recentlyFlushed) can never be that — the engine
	 *  only writes server-known content. If its id binding is gone, a
	 *  concurrent relocation/tombstone evicted it (moveIfIdRelocated re-keys
	 *  the map + drops the syncState baseline BEFORE trashing the old file,
	 *  and the push runs inside that window). Minting here REST-creates the
	 *  renamed-away old path server-side under a fresh id — a live row no
	 *  tombstone will ever remove; every device then re-materializes it
	 *  forever. Defer instead: skip the push (not fail) — the relocation/pull
	 *  owns the path's fate, and the next reconcile/fullSync retries once it
	 *  lands.
	 *  ponytail: recentlyFlushed's 5s cooldown is the guard's window — a push
	 *  delayed past it escapes; debounce is 500ms, fine. */
	private shouldDeferMint(path: string): boolean {
		return (
			!!this.noteIdMap &&
			!this.noteIdMap.get(path) &&
			this.files.has(normalizePath(path), "flushed")
		);
	}

	// --- Pull: Engram → local vault ---

	/** Free `noteId`'s Y.Doc after a remote update has been applied and its head
	 *  durably recorded (P3, plugin #232-series). Idle notes are not
	 *  channel-enrolled under the fan-out model (P2 removed lazyEnrollment) —
	 *  a doc opened just to apply a cold/pushed convergence delta is transient,
	 *  so leaving it resident forever is unbounded memory growth. `closeDoc`
	 *  does not `clearData()`, so the IndexedDB store persists; the next apply
	 *  re-opens via `CrdtManager.entry()`, which awaits `whenSynced` and
	 *  rehydrates the full prior state before merging the next delta — no data
	 *  loss. Re-checks `isLiveBound` AFTER the caller's awaits: the user may
	 *  have opened the note in the editor while the apply was in flight, in
	 *  which case that room now owns the doc's lifecycle and it must stay
	 *  resident. */
	private hibernateIfIdle(path: string, noteId: string): void {
		if (!this.crdt) return;
		if (this.isLiveBound(normalizePath(path))) return;
		// Best-effort memory reclamation: a failure to free the doc must not throw
		// into the never-throw convergence loop nor downgrade an already-recorded
		// head. The doc simply stays resident (bounded; retried next hibernate).
		try {
			this.crdt.closeDoc(noteId);
		} catch (e) {
			devLog().log("crdt", `hibernateIfIdle: closeDoc ${noteId} failed — ${errMsg(e)}`);
		}
	}

	private crdtCatchupSince: CrdtCatchupSinceFn | null = null;

	private crdtDocState: CrdtDocStateFn | null = null;

	/** Socket frames this SERVER has proven it does not implement (it never
	 *  answers, so each attempt costs a full request timeout). Vault-scoped
	 *  because a vault switch can move us to a different backend entirely —
	 *  self-host and SaaS are different servers at different versions. */
	private unsupportedFrames = this.track(
		["vault", "destroy"],
		new Map<string, { until: number; latches: number }>(),
	);

	/** True while `frame` is latched off. The latch is a BACKOFF, not a session
	 *  verdict (Engram#2242): a resuming phone times out a couple of reads while
	 *  its socket comes back, and a session-long latch then sent every diverged
	 *  cold note to its own room. When the window lapses one probe goes out; a
	 *  failed probe re-latches at once (strikes are pre-loaded) for twice as
	 *  long, a success clears the latch for good. An old backend costs one
	 *  probe per window, capped at 10 minutes. */
	private frameLatched(frame: string): boolean {
		const latch = this.unsupportedFrames.get(frame);
		if (!latch || this.time.now() < latch.until) return latch !== undefined;
		this.frameStrikes.set(frame, SyncEngine.FRAME_UNSUPPORTED_LATCH - 1);
		return false;
	}

	/** Consecutive unsupported-looking replies, keyed BY FRAME. Per-frame on
	 *  purpose: the two room-free frames shipped in different releases, so a
	 *  backend can serve one and not the other, and a shared count would let the
	 *  read's strikes latch off the write (or the reverse).
	 *
	 *  A Map rather than two scalars so it sweeps with `unsupportedFrames` on
	 *  the SAME events. As scalars they survived the vault change that clears
	 *  the latch Set, leaving a carried strike to latch a perfectly good backend
	 *  off after one timeout on the new vault — and the fix for that was a
	 *  hand-written `if (event === "vault")` list in `sweep()`, i.e. exactly the
	 *  drift `track()` exists to abolish. */
	private frameStrikes = this.track(["vault", "destroy"], new Map<string, number>());

	private crdtDocUpdate: CrdtDocUpdateFn | null = null;
	private crdtDocUpdateDiffs: () => boolean = () => false;

	setCrdtCatchupSince(fn: CrdtCatchupSinceFn): void {
		this.setCrdtPorts({ catchupSince: fn });
	}

	/** Single-path convergence on (re)connect: replay the seq-ordered op-log over
	 *  the socket from our persisted cursor. Each op carries FULL content and is
	 *  applied through the SAME `applySyncChange` the REST pull used — so a
	 *  reconnecting device gets every op it missed, IN ORDER, causally complete.
	 *
	 *  This is the sole catch-up mechanism; it replaced the retired
	 *  `crdt_catchup_delta` state-vector delta, which could hand Yjs a
	 *  causally-incomplete update that pends while the device advances its head
	 *  anyway (faked convergence → deaf note, e2e test_85). A full-content op
	 *  cannot pend. Discovery rides the same
	 *  feed: a note another device created while we were away arrives as an op and
	 *  materializes via applySyncChange. Never throws into the caller; a socket
	 *  drop mid-replay is logged and resumed from the persisted cursor next join.
	 *
	 *  Single-flighted: concurrent callers (reconnect + the per-relocation trigger
	 *  a folder rename fires N times) coalesce into one in-flight replay, and a
	 *  trigger that arrives mid-replay schedules exactly one more pass so an op
	 *  committed during the replay is never missed. */
	private seqReplayRunning = false;
	private seqReplayAgain = false;
	/** Resolves with the running replay session's counts — what a coalescing
	 *  caller awaits so it can report real work instead of zeros. */
	private seqReplayResult: Promise<{
		applied: number;
		files: number;
		failed: number;
		deletes: number;
	}> | null = null;
	/** Per-file tick subscribers for the RUNNING replay session. The counts a
	 *  coalescing caller awaits are only half the contract — its progress UI
	 *  also needs the STREAM, and the early return can't reach the exclusive
	 *  call site's `onFileApplied` hand-off. On a first sync the join handler
	 *  always owns the replay (it is one of many bare `catchupViaSeqReplay()`
	 *  callers), so the user's modal ALWAYS coalesces: without this it renders
	 *  a dead 0% bar with no filenames for the whole pull, then one final
	 *  number. Registration is scoped to each caller's own await. */
	/** Destroy-only: this holds in-flight replay CALLBACKS, not vault data, and
	 *  each registration already removes itself in a `finally`. Sweeping it on a
	 *  vault switch would drop a listener out from under a replay that is still
	 *  unwinding; the replay itself is what a switch has to stop, not its
	 *  subscribers. */
	private seqReplayFileListeners = this.track(["destroy"], new Set<FileTick>());
	private seqHealLastAt = 0;
	private seqHealTimer: number | null = null;
	private static readonly SEQ_HEAL_COOLDOWN_MS = 4_000;

	/** Returns the number of ops applied across this replay (incl. any coalesced
	 *  re-run) plus the sets of server note-ids and attachment paths seen
	 *  (live at their last row, ignored paths excluded) — used by the pull-all-delete / push-all-delete
	 *  choices. A coalesced call that folds into an in-flight replay returns
	 *  applied:0/empty sets — the running call reports the total. `fromZero`
	 *  forces the replay to start at cursor 0 regardless of the persisted
	 *  `catchupSeq` (idempotent re-replay). `enumerateOnly` (implies `fromZero`)
	 *  is a push/replace enumeration pass: it walks the same feed to collect
	 *  `serverIds`/`serverAttachmentPaths` but never applies an op locally
	 *  (`applySyncChange`) and never advances/persists the real `catchupSeq`
	 *  cursor — a "replace remote with local" must download nothing (that would
	 *  materialize remote extras as local orphans, which then resurrect on the
	 *  next sync), and mustn't steal seq progress from a later genuine catch-up. */
	/** Enumerate the FULL current server state from the seq-ordered op-log
	 *  (`crdt_catchup_since` from seq 0). Nothing is applied and the real
	 *  catch-up cursor is untouched — this is a pure read. Ops fold per note_id
	 *  with last-seq-wins, so a rename collapses to its FINAL path (no ghost
	 *  old-path row — better than the retired REST delta, which listed both)
	 *  and a tombstone folds to `deleted: true`. Attachments ride the same feed
	 *  and fold by path. Replaced GET /notes/changes + GET /attachments/changes
	 *  as `computeSyncPlan`'s inventory (#304, REST-purge Bucket C — the
	 *  preview was their last caller). Throws when the channel is not live: the
	 *  preview must error visibly, never render a wrong empty plan. */
	/** Strict forward comparison of the composite `(seq, id)` catch-up cursor.
	 *  Returns true iff `(nextSeq, nextId)` is strictly greater than
	 *  `(curSeq, curId)` — the same keyset ordering the backend queries with. The
	 *  equal-seq case (`nextSeq === curSeq`, `nextId > curId`) is what pages
	 *  correctly across an attachment-move pair (#312). Ids compare as strings:
	 *  canonical UUIDs sort identically byte-wise (Postgres uuid) and lexically. */
	private cursorAdvances(
		nextSeq: number | null,
		nextId: string | null,
		curSeq: number,
		curId: string | null,
	): boolean {
		if (typeof nextSeq !== "number") return false;
		if (nextSeq > curSeq) return true;
		if (nextSeq < curSeq) return false;
		return (nextId ?? "") > (curId ?? "");
	}

	/** Rows per op-log page. The backend clamps `limit` to its own feed cap, so
	 *  this must not exceed it (`merged_changes_page`). */
	private static readonly OP_LOG_PAGE_SIZE = 500;
	/** Loop ceiling for an op-log walk — corruption protection, not a real
	 *  backlog limit (500 rows x 100k pages). */
	private static readonly OP_LOG_MAX_PAGES = 100_000;

	/** Page the seq-ordered op-log (`crdt_catchup_since`) from a start cursor,
	 *  handing every row to `onRow` and each page's end cursor to `onPage`.
	 *
	 *  The single pager for BOTH walkers of this feed — `runSeqReplayOnce` (which
	 *  applies ops and persists the cursor) and `enumerateServerState` (a pure
	 *  read for the sync preview). It owns the mechanics they used to duplicate:
	 *  page size, loop ceiling, the composite {seq,id} advance, and the
	 *  stuck-cursor guard (#378).
	 *
	 *  Fetch errors PROPAGATE — the two callers want opposite things and that is
	 *  the one behaviour that must stay per-caller: the replay swallows them to
	 *  keep the pages it already applied, the preview lets them surface rather
	 *  than render a plan off a short walk. */
	private async walkOpLog(opts: {
		seq: number;
		id: string | null;
		/** Each fetched page's rows, before any of them reaches `onRow`. */
		onPageRows?: (rows: SyncChange[]) => Promise<void>;
		onRow: (c: SyncChange) => void | Promise<void>;
		onPage?: (seq: number, id: string | null) => void | Promise<void>;
	}): Promise<void> {
		const fetchPage = this.crdtCatchupSince;
		if (!fetchPage) return;
		let cursor = opts.seq;
		let cursorId = opts.id;
		// A page answers for the vault it was requested in. After a switch its
		// rows would bind that vault's ids here and its cursor would make the
		// new vault skip its own ops. Same shape as the sender's mismatch
		// refusal, so both walkers already treat it as a short walk.
		const switched = this.vaultFence();
		const stop = (): never => {
			throw new OpLogFetchError(cursor, new PreviewUnavailableError("identity_mismatch"));
		};
		for (let page = 0; page < SyncEngine.OP_LOG_MAX_PAGES; page++) {
			const pageStartSeq = cursor;
			const pageStartId = cursorId;
			let resp: Awaited<ReturnType<CrdtCatchupSinceFn>>;
			try {
				resp = await fetchPage(cursor, SyncEngine.OP_LOG_PAGE_SIZE, cursorId);
			} catch (e) {
				// Tagged so a caller can tell a transport failure apart from a failure
				// in its own onRow/onPage work. Both used to look identical.
				throw new OpLogFetchError(cursor, e);
			}
			if (switched()) stop();
			await opts.onPageRows?.(resp.changes);
			for (const c of resp.changes) {
				if (switched()) stop();
				await opts.onRow(c);
				// Advance past every row SEEN (handled or skipped) so the cursor is
				// monotonic and a permanently-unappliable op can't stall the feed.
				// Composite (seq, id): the feed is {seq,id}-sorted and the backend
				// derives its own `next` from the page's LAST row
				// (`merged_changes_page`), so the row-derived max here equals the
				// server's {next_seq, next_id} — one advance rule serves both walkers.
				if (
					this.cursorAdvances(
						typeof c.seq === "number" ? c.seq : null,
						c.id ?? null,
						cursor,
						cursorId,
					)
				) {
					cursor = c.seq;
					cursorId = c.id ?? null;
				}
			}
			if (switched()) stop();
			await opts.onPage?.(cursor, cursorId);
			if (!resp.has_more) break;
			// Stuck-cursor guard: if a page returned rows but the composite cursor
			// did NOT advance from the page start (a backend quirk / an empty page
			// with has_more), stop rather than refetch the same window forever.
			if (!this.cursorAdvances(cursor, cursorId, pageStartSeq, pageStartId)) break;
		}
	}

	/** Server rows at ignored paths are filtered HERE, once, by their FINAL
	 *  folded path (a note renamed into an ignored folder leaves the view), so
	 *  every reader sees the same server the sync will act on. `ignored` holds
	 *  the live final paths hidden by the user's own ignores, for the plan's
	 *  `ignoredCount`. */
	private async enumerateServerState(): Promise<{
		notes: Map<string, { deleted: boolean; content?: string; contentHash?: string }>;
		attachments: Map<string, { deleted: boolean }>;
		ignored: Set<string>;
	}> {
		// The preview reads server state off the live op-log socket. On startup
		// the plan is computed the moment the user channel joins — often before
		// the crdt: topic join lands (onCrdtJoined) — and on a vault switch the
		// stream is torn down and rebuilt underneath us. Both leave the socket
		// briefly non-enumerable; wait for it rather than failing the preview
		// outright (a vault-switch/startup false-negative is worse than a short
		// spinner). Falls through to the offline error only after the budget.
		const deadline = Date.now() + this.enumerateWaitMs;
		const socketReady = () =>
			!!this.crdtCatchupSince && !!this.crdt && (this.crdtLive?.() ?? false);
		// Fail fast on states no waiting can fix.
		const hardBlock = () => {
			if (!this.settings.vaultId) throw new PreviewUnavailableError("no_vault");
			if (this.crdtJoinRejected !== null)
				throw new PreviewUnavailableError("join_rejected", this.crdtJoinRejected);
		};
		hardBlock();
		while (!socketReady() && Date.now() < deadline) {
			await this.sleep(100);
			hardBlock();
		}
		if (!socketReady()) {
			const missing = [
				!this.crdtCatchupSince && "catchup",
				!this.crdt && "manager",
				!(this.crdtLive?.() ?? false) && "live",
			].filter(Boolean);
			throw new PreviewUnavailableError("timeout", `missing ${missing.join(",")}`);
		}
		const byId = new Map<string, Extract<SyncChange, { type: "note" }>>();
		const attachments = new Map<string, { deleted: boolean }>();
		// A pure read: no `onPage`, so the real catch-up cursor is never touched.
		// Fetch errors propagate — the preview must fail visibly, never render a
		// wrong (short) plan.
		await this.walkOpLog({
			seq: 0,
			id: null,
			onRow: (c) => {
				if (c.type === "attachment") {
					if (c.path) attachments.set(c.path, { deleted: c.deleted });
				} else if (c.id && c.path) {
					// Both guards: an id-less or path-less row (a folder-marker op
					// leaking into the note feed, mirrored from applyOp) would key
					// the fold on null and surface as a bogus toPull in the plan.
					byId.set(c.id, c);
				}
			},
		});
		const ignored = new Set<string>();
		const hidden = (path: string, deleted: boolean): boolean => {
			if (!this.shouldIgnore(path)) return false;
			if (!deleted && this.isCountedIgnore(path)) ignored.add(path);
			return true;
		};
		const notes = new Map<
			string,
			{ deleted: boolean; content?: string; contentHash?: string }
		>();
		for (const c of byId.values()) {
			if (hidden(c.path, c.deleted)) continue;
			notes.set(c.path, {
				deleted: c.deleted,
				content: c.content,
				contentHash: c.content_hash,
			});
		}
		for (const [path, row] of attachments) {
			if (hidden(path, row.deleted)) attachments.delete(path);
		}
		return { notes, attachments, ignored };
	}

	async catchupViaSeqReplay(
		opts: {
			fromZero?: boolean;
			enumerateOnly?: boolean;
			/** Fired once per non-deleted note/attachment row successfully applied —
			 *  FILE units (the plan's denominator), not op-log rows. Drives the
			 *  per-file "pulling" progress the UI seeds from the plan. A live row
			 *  that was already current here ticks with `checked` instead. */
			onFileApplied?: FileTick;
			/** When this call COALESCES behind an in-flight replay: true = wait
			 *  for the running session and return its real counts (the sync
			 *  modal's honest-recap path); false/absent = return zeros instantly
			 *  (poll, join handler, exclusive retry loop — callers that must not
			 *  block for a whole replay or claim another caller's work). */
			awaitCoalesced?: boolean;
		} = {},
	): Promise<{
		applied: number;
		/** Non-deleted rows applied without throwing — the "files downloaded"
		 *  count in the same units the sync plan counts. Tombstones and folder
		 *  markers are excluded, so this is the honest "N synced" numerator. */
		files: number;
		/** Rows whose apply threw (logged + skipped so the feed never wedges). */
		failed: number;
		/** Tombstone rows that actually trashed a local file. */
		deletes: number;
		serverIds: Set<string>;
		serverAttachmentPaths: Set<string>;
		/** Live server rows at ignored paths (note ids + attachment paths). */
		ignoredLive: Set<string>;
		/** `true` when THIS call executed the replay loop exclusively (so
		 *  `serverIds`/`serverAttachmentPaths` are real + complete); `false` when it
		 *  COALESCED behind an in-flight replay and returned EMPTY sets. Destructive
		 *  delete decisions MUST trust the sets only when `ran === true` — an empty
		 *  set from a coalesced call would mean "server has nothing" and trash the
		 *  whole vault (the data-loss bug). Non-destructive callers ignore it. */
		ran: boolean;
		/** `false` when a replay pass did not reach the end of the feed (a mid-walk
		 *  fetch failure, or no socket at all), so the server sets are PARTIAL.
		 *  Orthogonal to `ran`: a call can run exclusively and still come back
		 *  incomplete. Destructive delete decisions require BOTH. */
		complete: boolean;
	}> {
		const serverIds = new Set<string>();
		const serverAttachmentPaths = new Set<string>();
		const ignoredLive = new Set<string>();

		// Gate closed: walk NOTHING. The block used to live per-file inside
		// flushFromCrdt, so a blocked replay still fetched every page, and the
		// server still decrypted and serialised every row, for a pass whose
		// every write was discarded — then the real pass did it all again. That
		// doubling is the prod pull CPU spike.
		//
		// The correctness half is worse. `onPage` persists the catch-up cursor
		// after each page and exempts only `enumerateOnly`, whose comment
		// reasons it exactly right — "a later genuine catch-up needs to still
		// see every op this enumeration walked past, since none of them were
		// applied" — and then misses this case, where equally none of them were
		// applied. So a blocked walk advanced the cursor PAST notes it never
		// wrote, and the next replay resumed after them. They came back only if
		// the manifest validator happened to rewind; that repair machinery is
		// largely compensating for this.
		//
		// `complete: false` is load-bearing: we walked nothing, so the empty
		// server sets are not evidence, and no destructive delete decision may
		// trust them (they require ran && complete).
		//
		// Not ready yet: same rule, same reason (#738). On a restart the socket
		// opens in onload, but Obsidian indexes the vault until layout-ready, so
		// a crdt: join landing first replayed against a vault that answered null
		// for every path. Each tombstone then found "no local file", the id map
		// forgot the note, and the cursor moved past the delete for good: the
		// file reappeared once indexed, untracked, and self-heal pushed it back.
		// Nothing is lost by waiting: startup runs this replay itself right
		// after setReady (main.ts, gate open), and a join after that runs it too.
		if (this.syncBlocked || !this.ready) {
			if (this.syncBlocked) {
				devLog().log("sync-blocked", "catchupViaSeqReplay skipped — gate closed");
				// Ships even with diagnostics off. Skipping the walk is correct, but a
				// pull that returns nothing because a gate is shut must still be
				// visible — silently doing nothing and reporting success is the bug
				// this whole series came from. One line per blocked attempt, not one
				// per note. Counts only, no paths.
				rlog().anomaly("sync", "catch_up_skipped_sync_gate_closed", { blocked: true });
			} else {
				// Every restart passes through here once: routine, so dev log only.
				devLog().log("sync", "catchupViaSeqReplay deferred: vault not indexed yet");
			}
			return {
				applied: 0,
				files: 0,
				failed: 0,
				deletes: 0,
				serverIds,
				serverAttachmentPaths,
				ignoredLive,
				ran: false,
				complete: false,
			};
		}

		if (this.seqReplayRunning) {
			this.seqReplayAgain = true;
			if (!opts.awaitCoalesced) {
				// Fast-return zeros: the poll, the topic-join handler, and the
				// exclusive destructive loop all depend on a coalesced call being
				// near-instant (blocking the join handler defers the op-queue
				// drain for the whole replay; real counts here fire spurious
				// "pulled N changes" toasts for another caller's work).
				return {
					applied: 0,
					files: 0,
					failed: 0,
					deletes: 0,
					serverIds,
					serverAttachmentPaths,
					ignoredLive,
					ran: false,
					complete: false,
				};
			}
			// Progress-reporting caller (the sync modal): WAIT for the running
			// session and report its real counts. Returning zeros here made a
			// coalesced fullSync tell the progress modal "Already up to date"
			// while the join-triggered replay was still downloading the vault.
			// Safe: seqReplayRunning=true means the running task is suspended at
			// an await INSIDE its loop (the exit path from condition-check to
			// finally has no await), so it always sees the flag we just set.
			//
			// Subscribe to the running session's per-file ticks for the duration
			// of this await, so a progress-reporting coalescer renders the live
			// "Downloading <name>" stream instead of a frozen bar. Ticks already
			// applied before we registered are lost by construction — the counts
			// below still report the session's true totals.
			if (opts.onFileApplied) this.seqReplayFileListeners.add(opts.onFileApplied);
			let running: { applied: number; files: number; failed: number; deletes: number } | null;
			try {
				running = (await this.seqReplayResult?.catch(() => null)) ?? null;
			} finally {
				if (opts.onFileApplied) this.seqReplayFileListeners.delete(opts.onFileApplied);
			}
			return {
				applied: running?.applied ?? 0,
				files: running?.files ?? 0,
				failed: running?.failed ?? 0,
				deletes: running?.deletes ?? 0,
				// Still EMPTY sets + ran:false — the counts are honest but the
				// sets belong to the other caller's walk; destructive decisions
				// keep requiring ran && complete.
				serverIds,
				serverAttachmentPaths,
				ignoredLive,
				ran: false,
				complete: false,
			};
		}
		this.seqReplayRunning = true;
		let passEpoch = this.catchupEpoch;
		const session = (async () => {
			let applied = 0;
			let files = 0;
			let failed = 0;
			let deletes = 0;
			let complete = true;
			let fromGenesis = false;
			// FILE-unit dedupe across every pass of this session: the op-log has
			// one row per op, the plan counts folded files — a note with N ops
			// must tick the progress feed once, or `current` outruns the plan's
			// denominator and the bar pins at 100% while files keep arriving.
			const tickedKeys = new Set<string>();
			// This session owns the tick fan-out: its own caller's callback and
			// every coalescer that registers while it runs see the same stream.
			if (opts.onFileApplied) this.seqReplayFileListeners.add(opts.onFileApplied);
			// One bad subscriber must not take down the stream. This runs INSIDE
			// the per-row try that increments `failed`, so an unguarded throw
			// would both mis-count a successfully applied row as failed AND
			// starve every later subscriber — including the exclusive owner's own
			// progress. Pre-fan-out that blast radius was one caller; now it is
			// all of them, so the guard is load-bearing, not defensive noise.
			const emitFileApplied: FileTick = (path, checked) => {
				for (const listener of [...this.seqReplayFileListeners]) {
					try {
						listener(path, checked);
					} catch (e) {
						devLog().log("sync", `progress subscriber threw for ${path}: ${errMsg(e)}`);
					}
				}
			};
			try {
				do {
					this.seqReplayAgain = false;
					passEpoch = this.catchupEpoch; // a pass is "after offline" only if it STARTED after
					const pass = await this.runSeqReplayOnce(
						(opts.fromZero ?? false) || (opts.enumerateOnly ?? false),
						serverIds,
						serverAttachmentPaths,
						ignoredLive,
						tickedKeys,
						opts.enumerateOnly ?? false,
						emitFileApplied,
					);
					applied += pass.applied;
					files += pass.files;
					failed += pass.failed;
					deletes += pass.deletes;
					// The sets accumulate across coalesced passes, so ONE short pass taints
					// the whole result — never OR this back to true.
					if (!pass.complete) complete = false;
					if (pass.fromGenesis) fromGenesis = true;
				} while (this.seqReplayAgain);
				if (complete && !opts.enumerateOnly && passEpoch === this.catchupEpoch)
					this.crdt?.markCaughtUp?.((id) => this.serverChanged(id));
				if (complete && passEpoch === this.catchupEpoch && this.catchupPending) {
					this.catchupPending = false;
					this.catchupMisses = 0;
					this.joinOwed = false;
					this.releasedUnpulled = false;
					this.staleHolds.clear();
					// Held replays have no timer: release them the moment the gate opens.
					if (this.queue.size > 0) {
						void this.flushQueue().catch((e: unknown) => {
							rlog().warn("queue", `post-catch-up flush failed: ${errMsg(e)}`);
						});
					}
				}
				// Outcome check. `applied` counts every row the feed handed us;
				// `files` and `deletes` count what actually reached disk. All three
				// passes done and applied > 0 with NOTHING materialised or trashed
				// means the feed did work and the vault got none of it — the shape
				// of the 2026-08-13 prod failure, where 316 note rows arrived, 73
				// folders landed, and not one note did.
				//
				// Shipped via rlog().anomaly so it survives `diagnosticsEnabled:
				// false` (the default). That failure produced ZERO client log lines
				// precisely because a fresh install has telemetry off, which is the
				// same install most likely to hit a first-sync bug. Counts only —
				// no paths — so the setting still protects what it is meant to.
				//
				// Only suspicious on a first/full replay (walk began at seq 0) or when
				// something went wrong. A steady-state poll legitimately applies rows
				// the vault already matches (own-push echoes, rows live delivery
				// already wrote), which is applied > 0 with files === 0. That shape
				// shipped 663 lines from 12 users in 30 days of prod and not one had
				// a failure behind it.
				const suspicious = fromGenesis || failed > 0 || !complete || this.syncBlocked;
				if (applied > 0 && files === 0 && deletes === 0 && suspicious) {
					// `blocked` is the first thing to look at: a closed first-sync
					// gate silently no-ops every note write while folders (which
					// bypass it) still land. That combination — folders arrive,
					// notes do not — is the 2026-08-13 signature.
					rlog().anomaly("sync", "replay_produced_no_files", {
						applied,
						files: 0,
						deletes: 0,
						failed,
						complete,
						blocked: this.syncBlocked,
					});
				}
			} finally {
				if (opts.onFileApplied) this.seqReplayFileListeners.delete(opts.onFileApplied);
				this.seqReplayRunning = false;
			}
			return {
				applied,
				files,
				failed,
				deletes,
				serverIds,
				serverAttachmentPaths,
				ignoredLive,
				ran: true,
				complete,
			};
		})();
		this.seqReplayResult = session;
		try {
			return await session;
		} finally {
			// Guarded: a new owner can start in the microtask window between the
			// IIFE clearing seqReplayRunning and this continuation running —
			// nulling unconditionally would drop the NEW session's promise.
			if (this.seqReplayResult === session) this.seqReplayResult = null;
		}
	}

	/** Run `catchupViaSeqReplay` for a DESTRUCTIVE delete decision (pull-all wipe,
	 *  push-all replace-remote). Retries until THIS call executes the replay
	 *  exclusively (`ran === true`), so the returned server sets are real and
	 *  complete. A coalesced call (a background catch-up holds the single-flight
	 *  lock) returns EMPTY sets — trusting those would treat every local file as a
	 *  server-absent extra and trash the whole vault. Between attempts we yield a
	 *  short tick so the in-flight replay finishes and releases the lock. Returns
	 *  `null` if contention never clears; the caller MUST abort the delete pass on
	 *  `null` (never delete on untrustworthy sets — "empty set never means server
	 *  empty"). */
	private async catchupViaSeqReplayExclusive(opts: {
		fromZero?: boolean;
		enumerateOnly?: boolean;
		onFileApplied?: FileTick;
	}): Promise<{
		applied: number;
		files: number;
		failed: number;
		serverIds: Set<string>;
		serverAttachmentPaths: Set<string>;
		ignoredLive: Set<string>;
	} | null> {
		for (let attempt = 0; attempt < 10; attempt++) {
			const res = await this.catchupViaSeqReplay(opts);
			if (res.ran) {
				// Ran exclusively but the walk stopped short (socket dropped mid-feed,
				// or no socket at all): the sets are a PARTIAL view of the server. That
				// is just as unsafe as the coalesced empty-set case — every file the
				// walk never reached looks server-absent — so refuse it the same way.
				if (!res.complete) {
					rlog().error(
						"crdt",
						"seq-replay: exclusive replay ended INCOMPLETE (walk stopped short) — refusing to hand back partial server sets",
					);
					return null;
				}
				return res;
			}
			await this.sleep(50);
		}
		return null;
	}

	/** FILE-unit "pulling" progress for the sync UI, one emitter per pull.
	 *  `current` counts files written to disk, the plan's unit and the one the
	 *  recap reports. `checked` counts live files found already current here
	 *  (nothing downloaded), so a pull over a matching vault visibly moves
	 *  without the download count claiming files it never fetched. */
	private pullProgress(): FileTick {
		let pulled = 0;
		let checked = 0;
		return (path, isChecked) => {
			if (isChecked) checked += 1;
			else pulled += 1;
			this.onSyncProgress?.({
				phase: "pulling",
				current: pulled,
				total: 0,
				failed: 0,
				currentPath: path,
				...(checked > 0 ? { checked } : {}),
			});
		};
	}

	/** The single catch-up path (socket-only, no REST fallback — a wedged socket
	 *  recovers on reconnect, Todd's call). Five responsibilities a bare op-log
	 *  replay can't cover, run around it — the four below plus
	 *  `validateFromManifest` (E1 #1065), the whole-vault seq integer-diff that
	 *  re-serves consumed-but-unrecorded rows between steps 1 and 2:
	 *   1. `reconcileFromManifest` — trash server-deletes even after op-log GC, and
	 *      seed LOCAL empty-folder markers to the server.
	 *   2. `catchupViaSeqReplay` — replay the seq-ordered op-log for note/attachment
	 *      content (the authoritative delivery path).
	 *   3. `healDivergedLiveBoundNotes` — re-converge any live-bound note the
	 *      op-log replay could not deliver (its seq cursor already advanced past
	 *      the edit on a prior/background catch-up that failed to converge). The
	 *      manifest re-detects the divergence independent of the cursor. Before
	 *      the REST purge, fullSync had its OWN cursor separate from the socket
	 *      replay's, giving a live-bound note a second delivery chance; unifying
	 *      onto one `catchupSeq` removed it, so this restores that guarantee.
	 *   4. `syncExplicitFolders` — pull the server's empty-folder markers to disk
	 *      and propagate remote folder deletes.
	 *  Returns the downloaded FILE count (non-deleted rows applied — the unit the
	 *  sync plan and recap use) plus the count of rows whose apply threw. Never
	 *  throws — mirrors the old pull() error boundary so a caller (fullSync/poll)
	 *  never has to guard it. The manifest is fetched once and shared by the
	 *  validator plus steps 1
	 *  and 3. */
	async catchUp(
		opts: { reportProgress?: boolean } = {},
	): Promise<{ files: number; failed: number; deletes: number }> {
		// FILE-unit progress for the sync UI (fullSync's pull leg). Opt-in: the
		// background poll/reconnect callers emit nothing, exactly as before —
		// they have no progress surface and never emit a terminal "complete".
		const onFileApplied = opts.reportProgress ? this.pullProgress() : undefined;
		try {
			// #283: capture before the fetch so reconcileFromManifest can refuse its
			// destructive pass if an OAuth swap lands while the manifest is in flight.
			const authGenAtFetch = this.authGeneration;
			const rowSeqAtFetch = this.rowWriteSeq;
			// A switch while the manifest is in flight makes it the old vault's:
			// its folders, deletes and change_seq must not land in the new one.
			const switched = this.vaultFence();
			// Rows with no proof (older plugins) get it from a full manifest, so
			// ask for one while any is left unchecked.
			const proofDue =
				!this.proofChecked &&
				[...this.syncState.keys()].some((p) => this.isUnprovenNote(p));
			// Set before the fetch: a row left unproven while it is in flight is
			// newer than this manifest, and its unset must survive for the next.
			this.proofChecked = true;
			const manifest = await this.api.getManifest(
				this.manifestSeq > 0 && !proofDue ? this.manifestSeq : undefined,
			);
			if (!manifest) this.proofChecked = false;
			if (switched()) {
				rlog().warn("pull", "catch-up dropped: the vault changed mid-fetch");
				return { files: 0, failed: 0, deletes: 0 };
			}
			if (manifest?.unchanged) {
				// E1 (#1065): the vault's change_seq still equals our last fully
				// processed watermark — no server write happened, so the
				// SERVER→LOCAL manifest-driven steps (delete-reconcile, validator,
				// live-bound heal, explicit-folder pull — every server mutation
				// bumps change_seq) have nothing to see. The replay still runs:
				// its cursor is an independent watermark and stays authoritative.
				// seedEmptyFolders is LOCAL→SERVER (retry backstop for a failed
				// handleFolderCreate push) and is NOT gated by the server
				// watermark — an idle vault must not strand a local empty folder
				// forever. Cheap: no-ops when nothing local is untracked.
				await this.seedEmptyFolders();
				const { files, failed, deletes } = await this.catchupViaSeqReplay({
					onFileApplied,
					awaitCoalesced: opts.reportProgress,
				});
				return { files, failed, deletes };
			}
			// Engram#2523 S4: folder moves and their relocations BEFORE the delete
			// pass. That pass trashes a synced file whose path the manifest does
			// not list, and after a remote folder rename every old path is unlisted
			// (old plugins trash-then-redownload here; see the #2523 S4 plan).
			await this.syncManifestFolders(manifest, switched);
			if (switched()) {
				rlog().warn("pull", "catch-up dropped: the vault changed mid-pass");
				return { files: 0, failed: 0, deletes: 0 };
			}
			const unproven: string[] = [];
			await this.reconcileFromManifest(manifest, authGenAtFetch, rowSeqAtFetch, unproven);
			const behind = this.validateFromManifest(manifest);
			const replay = await this.catchupViaSeqReplay({
				onFileApplied,
				awaitCoalesced: opts.reportProgress,
			});
			const { files, failed, deletes } = replay;
			const replayed =
				replay.ran &&
				replay.complete &&
				failed === 0 &&
				this.authGeneration === authGenAtFetch;
			const waiting =
				replayed && !switched()
					? this.resendUnprovenNotes(unproven, replay.serverIds)
					: unproven.length;
			// The watermark may already equal the server's, so holding it back is
			// not enough to get the next pass a full manifest.
			if (waiting > 0) this.proofChecked = false;
			const poked = await this.healDivergedLiveBoundNotes(manifest);
			try {
				await this.syncExplicitFolders();
			} catch (e) {
				rlog().error(
					"pull",
					`Explicit-folder sync failed (non-fatal): ${errMsg(e)}`,
					e instanceof Error ? e.stack : undefined,
				);
			}
			// Record the watermark ONLY on a fully-CLEAN pass: a validator rewind
			// or a fired live-bound heal is fire-and-forget work whose convergence
			// hasn't landed yet — recording would let every later poll take the
			// unchanged fast path and never re-check an idle vault (the retry net
			// the heal step exists to be). A thrown step skips this too.
			if (
				typeof manifest?.change_seq === "number" &&
				behind === 0 &&
				poked === 0 &&
				waiting === 0 &&
				!switched()
			) {
				this.setManifestSeq(manifest.change_seq);
				await this.saveData({ manifestSeq: this.manifestSeq });
			}
			return { files, failed, deletes };
		} catch (e) {
			this.proofChecked = false; // the manifest, if any, settled nothing for sure
			rlog().error(
				"pull",
				`Catch-up failed: ${errMsg(e)}`,
				e instanceof Error ? e.stack : undefined,
			);
			this.onVaultScopedError?.(e);
			// failed:1 so a progress-reporting caller (the sync modal) renders a
			// failure instead of "All synced" — a dead-auth or dead-manifest
			// catch-up must never read as success. Background pollers ignore it.
			return { files: 0, failed: 1, deletes: 0 };
		}
	}

	private async runSeqReplayOnce(
		fromZero: boolean,
		serverIds: Set<string>,
		serverAttachmentPaths: Set<string>,
		/** Note ids and attachment paths live at an IGNORED path (see the set
		 *  update below). Disjoint from the two sets above. */
		ignoredLive: Set<string>,
		/** Session-scoped: keys already counted as downloaded files (and, with a
		 *  `checked:` prefix, as checked ones). Multiple op-log rows for the same
		 *  note/attachment tick each counter once. */
		tickedKeys: Set<string>,
		enumerateOnly = false,
		onFileApplied?: FileTick,
		/** `complete` is false when the walk did NOT reach the end of the feed, so
		 *  `serverIds`/`serverAttachmentPaths` are a PARTIAL view of the server. Any
		 *  caller making a delete decision must refuse them: a partial set is
		 *  indistinguishable from "the server doesn't have these" and would trash
		 *  every local file the walk never reached. */
	): Promise<{
		applied: number;
		files: number;
		failed: number;
		deletes: number;
		complete: boolean;
		/** The walk started at seq 0: a first sync, a fromZero replay, or a
		 *  cross-vault reset. Only there is "applied rows, wrote nothing" suspicious. */
		fromGenesis: boolean;
	}> {
		// Never walked at all — sets are empty, which must NOT read as "server is
		// empty" to a destructive caller.
		if (!this.crdtCatchupSince || !this.crdt)
			return {
				applied: 0,
				files: 0,
				failed: 0,
				deletes: 0,
				complete: false,
				fromGenesis: false,
			};
		// The seq cursor is per-vault: `seq` is allocated per vault, so a cursor
		// from one vault is meaningless in another. If our recorded per-vault
		// state belongs to a DIFFERENT vault than the active one — an OAuth /
		// account swap whose vault-change reset hasn't reconciled yet — a stale
		// high cursor would suppress the new vault's catch-up entirely (e2e
		// test_48). Replay that vault from genesis instead; applySyncChange is
		// idempotent, so a redundant-from-0 replay is safe.
		const activeVault = this.settings.vaultId ?? null;
		const resumable = !fromZero && this.syncStateVaultId === activeVault;
		let cursor = resumable ? this.getCatchupSeq() : 0;
		// Composite-cursor id (#312), paired with `cursor`. Only resumes from the
		// persisted id when we resume from the persisted seq — a genesis / cross-
		// vault replay starts seq-only (null).
		let cursorId: string | null = resumable ? this.getCatchupId() : null;
		// E1 (#1065): consume a validator rewind atomically at run start. The
		// validator must NOT write the cursor directly — an in-flight replay
		// persists its own monotonically-advanced cursor per page and would
		// silently clobber a direct rewind (catchupViaSeqReplay stays the sole
		// cursor writer). The single-flight loop re-enters here, so a floor set
		// mid-run is picked up by the coalesced re-run.
		if (this.seqRewindFloor !== null && !fromZero) {
			const floored = Math.min(cursor, this.seqRewindFloor);
			// A rewind to a lower seq invalidates the paired id (it belonged to the
			// higher cursor) — resume seq-only from the floor.
			if (floored !== cursor) cursorId = null;
			cursor = floored;
		}
		this.seqRewindFloor = null;
		this.beginBlobHealPass();
		const startedAtZero = cursor === 0;
		let applied = 0;
		let files = 0;
		let failed = 0;
		let deletes = 0;
		// This page's attachment rows whose local file is already the row's bytes
		// (server path -> content_hash), proven before the page is applied so
		// none of them is downloaded just to be found unchanged.
		let identical = new Map<string, string>();
		try {
			await this.walkOpLog({
				seq: cursor,
				id: cursorId,
				onPageRows: enumerateOnly
					? undefined
					: async (rows) => {
							// A speed-up only: if proving fails, every row downloads as before.
							identical = await this.proveIdenticalAttachments(rows).catch(
								(e: unknown) => {
									rlog().warn(
										"pull",
										`Attachment identical check skipped: ${errMsg(e)}`,
									);
									return new Map<string, string>();
								},
							);
						},
				onRow: async (c) => {
					if (!enumerateOnly) {
						try {
							const changed =
								c.type === "attachment" && !c.deleted && identical.has(c.path)
									? false
									: await this.applySyncChange(c);
							applied += 1;
							// FILE units for the progress UI: tombstones, folder-marker rows,
							// and no-op re-applies (rows the vault already matched — applyOp
							// returned false) are op-log bookkeeping, not downloaded files.
							// Counting them made the recap disagree with the plan AND showed
							// a Downloading bar on a sync with nothing to download.
							if (!c.deleted && changed) {
								// One row per op, but the plan (the progress denominator)
								// counts folded FILES — dedupe so a note with N ops ticks once.
								// Keyed by IDENTITY for both kinds: a rename mid-log changes
								// the path but is still one planned file.
								const key = `${c.type === "attachment" ? "a" : "n"}:${c.id ?? c.path}`;
								if (!tickedKeys.has(key)) {
									tickedKeys.add(key);
									files += 1;
									onFileApplied?.(c.path);
								}
							} else if (
								!c.deleted &&
								c.path &&
								// An id-less note row is a leaked folder marker, not a file.
								(c.type === "attachment" || c.id) &&
								!this.shouldIgnore(c.path)
							) {
								// Live but already matching here: CHECKED, not downloaded. Its
								// own tick (`checked`), so the UI shows a pull over a matching
								// vault moving without the download count (the plan's unit,
								// which the recap reports) claiming files it never fetched.
								const key = `${c.type === "attachment" ? "a" : "n"}:${c.id ?? c.path}`;
								if (!tickedKeys.has(key) && !tickedKeys.has(`checked:${key}`)) {
									tickedKeys.add(`checked:${key}`);
									onFileApplied?.(c.path, true);
								}
							} else if (c.deleted && changed) {
								// A tombstone that actually trashed a local file — surfaced
								// separately so a delete-only poll is still user-visible
								// (review finding: the "pulled N changes" notice vanished
								// when the count moved to non-deleted files only).
								deletes += 1;
							}
						} catch (e) {
							// One bad op (e.g. illegal filename) must not wedge the feed — log
							// and skip, same isolation as pullViaCursor.
							failed += 1;
							rlog().error(
								"crdt",
								`seq-replay: skipped ${noteRef(c.path)} — ${errMsg(e, c.path)}`,
							);
						}
					}
					// Every id/path SEEN (applied or skipped) — the
					// pull-all-delete / push-all-delete choices (Tasks 5/5b/6) need the
					// full server id-set and attachment-path-set, not just the
					// successfully-applied subset.
					//
					// The LAST row per id (notes) or path (attachments) decides, so
					// a later tombstone removes an earlier live row. Rows at ignored
					// paths leave the sets too: they drive the replace-remote and
					// pull-all-delete passes, and a sync must never act on what it
					// cannot see. (`c.path` can be null on a leaked folder-marker
					// row despite its type.)
					//
					// A live row at an ignored path goes to `ignoredLive` instead, so
					// pull-all-delete can still tell "the server holds it where you
					// cannot see" from "the server deleted it" (a note renamed into an
					// ignored folder on another device is not a local extra).
					const hidden = !c.deleted && !!c.path && this.shouldIgnore(c.path);
					const visible = !c.deleted && !hidden;
					const key = c.type === "attachment" ? c.path : c.id;
					const set = c.type === "attachment" ? serverAttachmentPaths : serverIds;
					if (key) {
						if (visible) set.add(key);
						else set.delete(key);
						if (hidden) ignoredLive.add(key);
						else ignoredLive.delete(key);
					}
				},
				onPage: async (seq, id) => {
					// Tracked even when we don't persist, so a fetch failure below logs
					// the cursor the walk actually reached.
					cursor = seq;
					cursorId = id;
					// enumerateOnly must not move the real catch-up cursor — a later
					// genuine catch-up needs to still see every op this enumeration
					// walked past, since none of them were applied.
					if (enumerateOnly) return;
					// Persist the COMPOSITE resume point: an interrupted replay that
					// stopped mid equal-seq pair must resume at (seq, id), not seq-only,
					// or the sibling row is skipped (#312). The gap-heal fence still
					// reads catchupSeq (seq) only — it is untouched. Applies are
					// idempotent, so persisting per page is at-least-once safe.
					this.setCatchupSeq(seq);
					this.setCatchupId(id);
					await this.saveData({
						catchupSeq: this.getCatchupSeq(),
						catchupId: this.getCatchupId(),
					});
				},
			});
		} catch (e) {
			// ONLY a fetch failure is swallowed: it keeps whatever pages already
			// applied (and their persisted cursor), and the next pass resumes from
			// there. Anything else — above all a failed cursor persist — stays loud.
			if (!(e instanceof OpLogFetchError)) throw e;
			rlog().warn("crdt", `seq-replay: ${e.message}`);
			// The walk stopped short, so the server sets are partial. Applied ops are
			// still real (and the cursor is persisted), so the pull itself succeeded —
			// but a delete decision built on these sets would trash every file the
			// walk never reached.
			return { applied, files, failed, deletes, complete: false, fromGenesis: startedAtZero };
		}
		if (!enumerateOnly) await this.drainPendingBlobHeals();
		return { applied, files, failed, deletes, complete: true, fromGenesis: startedAtZero };
	}

	/** Per-note discovery from a room-open announce that carries a path
	 *  (`crdt_doc_ready`, backend adds `path`). An EMPTY note's genesis integrates
	 *  ZERO Y.Doc ops, so no `note_yjs_update` ever fans out — without this the
	 *  note is only found ~30s later via the level-triggered pull (e2e test_27,
	 *  which materialized it at +31s, 1s past the deadline).
	 *
	 *  The announce is a latency SIGNAL, not a data channel: run the ONE catch-up
	 *  path (`catchupViaSeqReplay`, crdt_catchup_since) NOW rather than waiting for
	 *  the next poll. The announced note's op sits after this device's cursor and
	 *  carries FULL content (empty notes included), so the seq replay materializes
	 *  it via applySyncChange — no per-note socket delta, no history-less adopt
	 *  race. This replaced the retired `crdt_catchup_delta` frame, whose bad_frame
	 *  reply against the single-path backend caused a 0-byte materialize (the
	 *  test_86/test_82 e2e regression). Single-flight coalesced, so an announce
	 *  burst collapses to one replay. Learn the id->path mapping first (discovery
	 *  source + so a downstream delete-wins guard can key off it). Gate-safe and
	 *  failure-isolated: never throws into the caller. */
	async discoverAnnouncedNote(noteId: string, path: string): Promise<void> {
		if (!this.crdt || !this.crdtCatchupSince) return;
		if (this.isSyncBlocked()) return;
		// The announce names the path the SERVER has. Where it lands here is the
		// same decision every inbound row takes (resolvePathClaim): a path our
		// pending folder op (or rename) moved the note off is stale, and
		// learning it put the id map back at the old path, so the replay below
		// re-created the note there and a restart re-minted the moved file
		// (e2e run 44003118650).
		const normalized = normalizePath(this.resolvePathClaim(noteId, path));
		if (this.shouldIgnore(normalized)) return;
		if (this.isLiveBound(normalized)) return; // the live room owns it
		// Already on disk — a content STEP2, a prior converge, or the user made it.
		if (this.app.vault.getAbstractFileByPath(normalized) instanceof TFile) return;
		// A note THIS device deleted must not be resurrected: recentlyDeleted covers
		// the delete-wins window (#970), hasPendingDelete covers one still in the
		// offline queue. The seq replay's applyOp re-checks these per op, but the
		// early return also avoids a pointless replay for a note we're deleting.
		if (this.isLocallyDeleted(noteId)) return;
		if (this.queue.hasPendingEvidencedDelete(normalized, this.settings.vaultId ?? undefined))
			return;
		try {
			// Learn + persist the id->path mapping (discovery source, like catchup).
			// Skip when the id is already mapped to a path that exists on disk: the
			// announce is then a stale pre-move path, and repointing the map at it
			// re-creates the note there (duplicate / second minted note). A real
			// rename is not lost: it arrives through the seq-ordered replay below
			// (`moveIfIdRelocated`), never through the announce.
			const mapped = this.noteIdMap?.pathForId(noteId);
			const mappedOnDisk =
				!!mapped && this.app.vault.getAbstractFileByPath(mapped) instanceof TFile;
			if (this.noteIdMap && mapped !== normalized && !mappedOnDisk) {
				this.noteIdMap.set(normalized, noteId);
				await this.saveData({ noteIds: this.noteIdMap.toJSON() });
			}
			this.confirmNoteId(noteId);
			// Converge via the single seq-ordered op-log path — the op carries full
			// content and can never pend (unlike the retired crdt_catchup_delta).
			await this.catchupViaSeqReplay();
		} catch (e) {
			rlog().warn(
				"crdt",
				`discoverAnnouncedNote failed for ${noteRef(path)}: ${errMsg(e, path)}`,
			);
		}
	}

	/** Apply a Yjs update fanned out over the vault channel (`note_yjs_update`)
	 *  to an IDLE note — one with no dedicated CRDT room open right now. Mirrors
	 *  coldReceive's per-note apply, minus the REST getUpdates fetch (the update
	 *  bytes arrive directly in the event, not fetched separately). Skips a note
	 *  the live editor's own room owns (isLiveBound) — that room already applies
	 *  its own crdt_msg frames, so this would be a harmless-but-wasteful double
	 *  apply; an active note is skipped outright. Skips a note
	 *  not yet confirmed (no server row known) or one this device hasn't mapped
	 *  to a path (first-discovery is pull()'s job, same as coldReceive). Frees
	 *  the doc after a successful apply (hibernateIfIdle) — same reasoning as
	 *  coldReceive. Best-effort: isolates its own failure, never throws. */
	/** Applies a vault-channel fan-out, one at a time per note. The channel
	 *  delivers fan-outs fire-and-forget, and several for one idle note can
	 *  land within milliseconds. Run concurrently, each one's disk-drift capture
	 *  and flush interleaved with the others': a flush wrote a projection that
	 *  predated the next update, and its modify event came back as a local
	 *  edit that DELETED the other writers' lines (real-Obsidian gauntlet
	 *  40247603066). Serial per note, so each applies to the state the last left. */
	applyPushedNoteUpdate(
		noteId: string,
		update: Uint8Array,
		// The server's whole-doc head. Deliberately never recorded: one delta
		// cannot prove the doc reached it (see CRDT_HEAD_UNVERIFIED).
		_serverHead: string,
		/** Lineage generation of `update`: 0 for `note_yjs_update`, the
		 *  frame's for `note_yjs_update_gen`. */
		gen = 0,
	): Promise<"applied" | "deferred"> {
		// An unmapped id starts its manifest heal NOW, outside the lane, so a
		// burst of updates for it joins one in-flight fetch.
		const vault = this.settings.vaultId;
		const heal = async () => {
			if (this.noteIdMap?.pathForId(noteId)) return;
			this.ensureNoteIdMapped(noteId);
			// Outside the lane: a slow manifest fetch must not eat its stall bound.
			await this.idMapReconcileInflight;
		};
		// One heal chain per note, so a later update never overtakes an earlier
		// one still waiting on the heal.
		// A queued update joins the earlier one's heal instead of fetching again.
		const prior = this.fanoutHeal.get(noteId);
		const entered = prior ? prior.then(() => {}) : heal();
		this.fanoutHeal.set(noteId, entered);
		void entered.then(
			() => {
				if (this.fanoutHeal.get(noteId) === entered) this.fanoutHeal.delete(noteId);
			},
			() => {},
		);
		return entered.then(() =>
			this.serial.run(noteId, async () =>
				// Queued before a vault switch: it belongs to the old vault.
				vault === this.settings.vaultId
					? this.applyPushedNoteUpdateNow(noteId, update, gen)
					: "deferred",
			),
		);
	}

	private async applyPushedNoteUpdateNow(
		noteId: string,
		update: Uint8Array,
		gen: number,
	): Promise<"applied" | "deferred"> {
		if (!this.crdt) return "deferred";
		// Bytes of another lineage generation never meet this doc (#958). Either
		// way recovery decides: a newer one means this doc must rebase, an older
		// one is a late frame or a restored server. Checked before any side
		// effect (drift capture, head); the registry re-checks atomically.
		if (typeof this.crdt.generation === "function" && !this.isLocallyDeleted(noteId)) {
			const local = await this.crdt.generation(noteId);
			if (local !== gen) {
				this.crdt.noteLineageMismatch?.(noteId, gen);
				rlog().info(
					"crdt",
					`fan-out drop: gen ${gen} bytes, doc is gen ${local} (${noteId})`,
				);
				return "deferred";
			}
		}
		// A fan-out for a note THIS device just deleted must not resurrect it —
		// the tombstone (backend #970 delete-wins window) wins regardless of
		// whether a racing catch-up has re-learned the id's mapping. Checked
		// first, before confirmNoteId, so a late fan-out can't re-confirm a
		// deleted id either.
		if (this.isLocallyDeleted(noteId)) {
			rlog().info("crdt", `fan-out skip (recent local delete): ${noteId}`);
			return "deferred";
		}
		let path = this.noteIdMap?.pathForId(noteId) ?? null;
		if (!path) {
			// NOT just "first-discovery is pull()'s job": a resumed device with a
			// wiped/stale map whose replay cursor is already past this note's row
			// seq (live tail appends don't bump seq — checkpoint owns it) will
			// never see this note in the feed again, and an unchanged change_seq
			// short-circuits the manifest steps too — this fan-out is the ONLY
			// delivery. Heal the map (single-flight manifest reconcile, the same
			// primitive the crdt_doc_ready announce path uses) and retry the
			// lookup once (e2e test_82, local repro 2026-07-22).
			// (The heal ran before this update entered the lane.)
			path = this.noteIdMap?.pathForId(noteId) ?? null;
			if (!path) {
				rlog().info("crdt", `fan-out drop: id unmapped after reconcile note=${noteId}`);
				return "deferred"; // genuinely unknown — first-discovery is pull()'s job
			}
			rlog().info("crdt", `fan-out for unmapped id healed via manifest: ${noteRef(path)}`);
		}
		// A fan-out for a mapped note is the server pushing that note's bytes —
		// authoritative proof it has a row. So confirm it here rather than dropping
		// it. Without this, a reconnect (clearConfirmedNoteIds un-confirms every
		// note for write-routing safety) opens a window where fanned-out appends are
		// silently skipped until a slow re-confirmation — the >30s missed-open case
		// (test_web_edit_reaches_obsidian_that_missed_room_open).
		this.confirmNoteId(noteId);
		if (this.isLiveBound(normalizePath(path))) {
			// DELIVER, don't defer (#256/#224). This used to skip, handing open notes
			// to the per-note room — which made the room the SOLE delivery path for
			// exactly the notes the user is watching. A lost or slow room broadcast
			// left the note deaf (#242 added the log line here after the 2026-07-14
			// incident, then healed the symptom via catch-up). Yjs updates are
			// idempotent and commutative, so applying here is a no-op when the room
			// already delivered and the ONLY delivery when it did not. ySync's
			// observer paints the editor, and Obsidian autosaves the painted buffer;
			// nothing in THIS path writes disk (onFlushToDisk early-returns for a
			// bound path — the editor owns the file).
			//
			// Deliberately NOT the cold path: no captureDiskDriftBeforeRemote (by the
			// time isLiveBound is true, bindTo has already reconciled the buffer INTO
			// the Y.Text and nothing here writes disk), and no hibernateIfIdle (the
			// editor owns an open note's lifecycle; onLastViewerRelease frees it).
			//
			// Two edge concerns are tracked in #275, NOT guarded here: (a) applying
			// while the sync gate is closed (first-sync direction choice) could
			// autosave a paint before the user chooses — but an unconditional
			// `syncBlocked` gate here silently drops normal live delivery (the gate is
			// closed during fresh-device setup), so it needs a narrower fix; (b) a
			// bare delta on a history-LESS doc can partially integrate. Both need
			// their own e2e coverage; a broad guard regressed the proven delivery.
			try {
				await this.crdt.applyRemoteUpdate(noteId, update, gen);
				// A fan-out is authoritative proof the server holds this note's row, so
				// record a non-null crdtHead for hasServerNote's write-routing. Never
				// the broadcast `head`: the live-bound heal skips a note whose stored
				// head equals the manifest's, and this delta (pending or not) does not
				// prove the doc holds every op in it. See CRDT_HEAD_UNVERIFIED.
				this.setCrdtHead(path, CRDT_HEAD_UNVERIFIED);
				return "applied";
			} catch (e) {
				rlog().error(
					"crdt",
					`Live-bound fan-out apply failed for ${noteRef(path)}: ${errMsg(e, path)}`,
					e instanceof Error ? e.stack : undefined,
				);
				return "deferred";
			}
		}
		try {
			// A history-LESS doc (feed-synced, never in IDB) must NOT seed disk drift
			// (doubles the baseline) nor apply the bare delta (incomplete). Adopt full
			// server state + reconcile drift instead (#234). Default to history-full
			// when the manager lacks hasHistory (partial test doubles) so the existing
			// mock-based tests keep the pre-#234 behavior.
			const historyFull =
				typeof this.crdt.hasHistory === "function"
					? await this.crdt.hasHistory(noteId)
					: true;
			if (historyFull) {
				// The registry merges un-pushed disk drift first (BUG 2), see
				// `captureDiskDrift`.
				await this.crdt.applyRemoteUpdate(noteId, update, gen);
				// Gap heal: if the applied delta references state this device missed
				// while offline (another device edited the note while this one was off
				// the channel), Yjs PENDS it — the doc has NOT reached `head`.
				// Advancing crdtHead to `head` anyway would make coldReceive's cost
				// gate (getCrdtHead === serverHead → skip) skip the note, so the gap
				// would never heal. Phase E3: the REST full-delta pull is deleted —
				// fire the room re-handshake (cooldown-gated); STEP2's sv-exchange
				// delivers the missing ops over the socket. crdtHead stays
				// unadvanced so the cost gate keeps retrying until a head is
				// actually reached. Deferred: the op did NOT land, so the caller
				// must not stamp its seq (the fence would mask the replay row that
				// carries the content this device is missing — the test_85 class).
				const hadGap =
					typeof this.crdt.hasPendingGap === "function" &&
					(await this.crdt.hasPendingGap(noteId));
				if (hadGap) {
					rlog().warn("crdt", `gap heal: socket re-handshake for ${noteRef(path)}`);
					this.socketConverge(path, noteId, "gap");
					return "deferred";
				}
				// No gap is still not proof of `head` (ops whose fan-out was lost
				// leave no gap): server-known, head unverified. See CRDT_HEAD_UNVERIFIED.
				this.setCrdtHead(path, CRDT_HEAD_UNVERIFIED); // persists under the vault path
			} else {
				const adopted = await this.adoptHistoryLessNote(
					path,
					noteId,
					update,
					CRDT_HEAD_UNVERIFIED,
					gen,
					"no_history",
				);
				if (adopted !== "applied") return "deferred";
			}
			this.hibernateIfIdle(path, noteId);
			return "applied";
		} catch (e) {
			// Isolated: log, leave crdtHead unadvanced — the next coldReceive poll
			// (or a subsequent push) will retry convergence. Not freed: a failed
			// apply is left for retry, not hibernated.
			devLog().log("crdt", `applyPushedNoteUpdate: ${path} failed — ${errMsg(e)}`);
			rlog().warn(
				"crdt",
				`Vault-channel update apply failed for ${noteRef(path)}: ${errMsg(e, path)}`,
			);
			return "deferred";
		}
	}

	/** Socket-native re-handshake for a diverged LIVE-BOUND note (single-path
	 *  D3, fix wave 1). Supersedes the original verify-by-text design: text
	 *  equality between the doc's projection and a row snapshot does NOT prove
	 *  the doc holds the server's actual Yjs ops — two independently-typed
	 *  identical bodies are a disjoint lineage, and recording convergence on
	 *  that basis let the doubling class through. Also, that design recorded
	 *  on a match WITHOUT re-registering the room subscription, so a doc that
	 *  happened to already match a DEAD room's row stayed silently deaf.
	 *
	 *  Always fires STEP1 (`reset`+`enroll`) on a diverged row — restores
	 *  main's re-registration semantics unconditionally, no text compare.
	 *  Convergence is recorded separately and ONLY on op-level proof: see
	 *  `commitCrdtConvergence`, fired from CrdtManager's `onSynced` when this
	 *  handshake's syncStep2 lands. Cooldown-gated per
	 *  note_id (`crdtHealCooldown`/`healCooldownMs`) so open+catch-up+heal all
	 *  independently detecting the same divergence collapses to one handshake
	 *  instead of draining the handshake budget (#193 starvation class).
	 *
	 *  Fix wave 2: a poke suppressed by the cooldown COALESCES into one
	 *  trailing fire at window end (`crdtHealTrailingTimers`) instead of being
	 *  dropped — mirrors `scheduleSeqHeal`'s trailing-edge throttle. Dropping
	 *  it silently stranded a deaf note whose single recovery poke landed
	 *  inside the window (CI: `test_deaf_note_survives_handshake_rate_limit_
	 *  and_heals_on_restore`). Never throws. */
	private socketConverge(path: string, noteId: string, reason: HealRoomReason): void {
		if (!this.crdtEnrollment) return;
		const last = this.crdtHealCooldown.get(noteId);
		// The injected clock, like the trailing timer below: mixing it with
		// Date.now() made the window real-time even under a manual clock.
		const now = this.time.now();
		if (last === undefined || now - last >= this.healCooldownMs) {
			this.fireCrdtReHandshake(path, noteId, reason);
			return;
		}
		if (this.crdtHealTrailingTimers.has(noteId)) {
			devLog().log("crdt", `socket converge: cooldown skip for ${path} (already coalesced)`);
			return;
		}
		devLog().log("crdt", `socket converge: cooldown skip for ${path} — arming trailing fire`);
		const remaining = this.healCooldownMs - (now - last);
		const timer = this.time.setTimeout(() => {
			this.crdtHealTrailingTimers.delete(noteId);
			this.fireCrdtReHandshake(path, noteId, reason);
		}, remaining);
		this.crdtHealTrailingTimers.set(noteId, timer);
	}

	/** The actual STEP1 fire, shared by the immediate and trailing-coalesced
	 *  paths in `socketConverge`. Records the cooldown timestamp —
	 *  ONLY called on a real fire, never on a suppressed attempt.
	 *
	 *  DELIBERATELY NOT gated on `isLiveBound`, unlike the enroll sites in
	 *  `pushFile`/`applyCrdtCreateAck`/`flushHeldEditsOnCreateAck`. This one is a
	 *  DELIVERY path, not a pull: `runFlushQueue`'s crdt branch hands a durably
	 *  queued edit to `socketConverge`, and the round-trip is what ships it —
	 *  the server answers a client STEP1 with BOTH a STEP2 and its own STEP1
	 *  (`y_ex` `encode_sync_step1_response_v1`), so the client's reply to that
	 *  carries the pending ops. Gating this on live-bound would silently strand
	 *  every IDLE note's queued edit, which is data loss, not a room saving.
	 *
	 *  It IS a real #1409 contributor — attribution measured it as the top
	 *  client enroll caller — so if these rooms need to go, the fix is to give
	 *  the queue a room-free delivery path, NOT to gate this call. */
	private fireCrdtReHandshake(path: string, noteId: string, reason: HealRoomReason): void {
		if (!this.isLiveBound(normalizePath(path))) {
			this.poolIdleHeal(path, noteId, reason);
			return;
		}
		this.openHealRoom(path, noteId);
	}

	/** Open `noteId`'s room the budgeted way (#658): at once while the user can
	 *  see it (an editor, or an open canvas), else through the heal pool, which
	 *  closes it on convergence. */
	private openRoomPooled(path: string, noteId: string, reason: HealRoomReason): void {
		const p = normalizePath(path);
		if (this.isLiveBound(p) || this.isViewed(p)) this.openRoom(noteId, "bound");
		else this.poolIdleHeal(path, noteId, reason);
	}

	/** Engram#2242: an IDLE note's heal room waits for one of `IDLE_HEAL_ROOMS`
	 *  slots AND a token from the per-device start budget
	 *  (`HEAL_ROOM_BURST` + `HEAL_ROOMS_PER_MINUTE`), so a burst of diverged
	 *  idle notes is paced rather than opening a room each at once. A backstop:
	 *  the root fix (a persisted server-acked snapshot) means most idle notes
	 *  never ask for a room at all.
	 *
	 *  Never dropped. A note waits here, marked (`idleHealWaiting`), until it
	 *  fires. A second request while its room is still open is remembered
	 *  (`idleHealRefire`) and re-queued when the room closes, so a recovery poke
	 *  after a lost STEP2 still lands. A note opened in an editor while it waits
	 *  takes its room at once; one deleted or swept meanwhile is skipped. */
	private poolIdleHeal(path: string, noteId: string, reason: HealRoomReason): void {
		// A retry is already scheduled on its backoff; this request rides it.
		if (this.healRetryTimers.has(noteId)) return;
		if (this.idleHealSlots.has(noteId)) {
			this.refireHeal(noteId, reason);
			return;
		}
		if (this.idleHealWaiting.has(noteId)) return;
		this.idleHealWaiting.set(noteId, { path, reason });
		if (this.idleHealRooms.tryAcquire()) {
			this.startHeal(noteId);
			return;
		}
		void this.idleHealRooms.acquire().then(() => this.startHeal(noteId));
	}

	/** Queue `noteId` again once its room closes. The first cause wins, as for
	 *  every other merged request. */
	private refireHeal(noteId: string, reason: HealRoomReason): void {
		if (!this.idleHealRefire.has(noteId)) this.idleHealRefire.set(noteId, reason);
	}

	/** Holding a pool slot: claim it for `noteId`, then open the room as soon as
	 *  the start budget allows. */
	private startHeal(noteId: string): void {
		const queued = this.idleHealWaiting.get(noteId);
		this.idleHealWaiting.delete(noteId);
		const path = queued && (this.noteIdMap ? this.noteIdMap.pathForId(noteId) : queued.path);
		if (!queued || !path || !this.crdtEnrollment) {
			this.idleHealRooms.release();
			this.maybeReportHealRooms();
			return;
		}
		if (this.isLiveBound(normalizePath(path))) {
			this.idleHealRooms.release();
			this.openHealRoom(path, noteId);
			return;
		}
		const slot: HealSlot = { path, reason: queued.reason, timer: 0 };
		this.idleHealSlots.set(noteId, slot);
		this.openWhenBudgeted(noteId, slot);
	}

	private openWhenBudgeted(noteId: string, slot: HealSlot): void {
		if (this.idleHealSlots.get(noteId) !== slot) return;
		const wait = this.takeHealRoomToken();
		if (wait > 0) {
			slot.timer = this.time.setTimeout(() => this.openWhenBudgeted(noteId, slot), wait);
			return;
		}
		slot.timer = this.time.setTimeout(
			() => this.healSlotTimedOut(noteId, slot),
			HEAL_SLOT_TIMEOUT_MS,
		);
		this.countHealRoom(slot.reason);
		// The server did not answer the last one: a repeat, not a new repair.
		if (this.healRetries.has(noteId)) this.healRoomsRetried++;
		this.openHealRoom(slot.path, noteId);
	}

	/** Token bucket for idle heal-room STARTS (what the server's surge alert
	 *  counts). Returns 0 when a token was taken, else the ms until one is due. */
	private takeHealRoomToken(): number {
		const now = this.time.now();
		const perToken = 60_000 / HEAL_ROOMS_PER_MINUTE;
		const bucket = this.healRoomBucket;
		bucket.tokens = Math.min(
			HEAL_ROOM_BURST,
			bucket.tokens + (now - (bucket.at ?? now)) / perToken,
		);
		bucket.at = now;
		if (bucket.tokens >= 1) {
			bucket.tokens -= 1;
			return 0;
		}
		return Math.ceil((1 - bucket.tokens) * perToken);
	}

	/** The STEP2 never came. Close the room (a freed slot must mean a closed
	 *  room, or the server-side bound does not hold) and, if the note is still
	 *  marked for repair, queue it again. */
	private healSlotTimedOut(noteId: string, slot: HealSlot): void {
		if (this.idleHealSlots.get(noteId) !== slot) return;
		if (slot.converged) {
			this.releaseHealRoom(noteId, null);
			return;
		}
		// A note still holding work the server has not acked (a queue give-up
		// handed here, then its STEP2 lost) re-arms too: dropping it left the ops
		// local until someone opened the note. Paced by the backoff below.
		if (
			this.pendingConvergence.has(noteId) ||
			this.pendingQueueDeliveries.has(noteId) ||
			this.crdt?.needsResend?.(noteId)
		) {
			this.refireHeal(noteId, slot.reason);
		}
		this.healRetries.set(noteId, (this.healRetries.get(noteId) ?? 0) + 1);
		this.releaseHealRoom(noteId, null);
	}

	/** Give a slot back. Called only once its room is closed (`releaseHealRoom`).
	 *  A heal asked for while the room was open is queued now. */
	private freeHealSlot(noteId: string): void {
		const slot = this.idleHealSlots.get(noteId);
		if (!slot) return;
		this.idleHealSlots.delete(noteId);
		this.time.clearTimeout(slot.timer);
		this.idleHealRooms.release();
		const reason = this.idleHealRefire.get(noteId);
		this.idleHealRefire.delete(noteId);
		if (reason === undefined) {
			this.maybeReportHealRooms();
			return;
		}
		// A note the server keeps not answering waits longer each time (30 s,
		// doubling, 10 min cap), so it cannot spend the whole start budget.
		const retries = this.healRetries.get(noteId) ?? 0;
		if (retries === 0) {
			this.poolIdleHeal(slot.path, noteId, reason);
			return;
		}
		const delay = expBackoff(HEAL_SLOT_TIMEOUT_MS, retries - 1, HEAL_RETRY_MAX_MS);
		const timer = this.time.setTimeout(() => {
			this.healRetryTimers.delete(noteId);
			this.poolIdleHeal(slot.path, noteId, reason);
		}, delay);
		this.healRetryTimers.set(noteId, { timer, path: slot.path, reason });
	}

	/** The note CONVERGED (a STEP2, or a room-free read, both of which commit
	 *  here): forget its backoff AND its pending retry, which is no longer owed. */
	private clearHealBackoff(noteId: string): void {
		this.healRetries.delete(noteId);
		const pending = this.healRetryTimers.get(noteId);
		if (pending === undefined) return;
		this.time.clearTimeout(pending.timer);
		this.healRetryTimers.delete(noteId);
	}

	/** The server is answering for this note again (a room-free delivery was
	 *  acked), but that leg only carried OUR ops: the server's change is still
	 *  owed. Reset the backoff and run a pending retry now, never cancel it. */
	private resetHealBackoff(noteId: string): void {
		this.healRetries.delete(noteId);
		const pending = this.healRetryTimers.get(noteId);
		if (pending === undefined) return;
		this.time.clearTimeout(pending.timer);
		this.healRetryTimers.delete(noteId);
		this.poolIdleHeal(pending.path, noteId, pending.reason);
	}

	private countHealRoom(reason: HealRoomReason): void {
		this.healRoomsOpened.set(reason, (this.healRoomsOpened.get(reason) ?? 0) + 1);
		if (++this.healRoomsUnreported >= HEAL_ROOM_REPORT_EVERY) this.flushHealRoomCounts();
	}

	private maybeReportHealRooms(): void {
		if (this.idleHealSlots.size === 0 && this.idleHealWaiting.size === 0) {
			this.flushHealRoomCounts();
		}
	}

	/** Ship the idle heal rooms OPENED since the last report, by reason, as one
	 *  counts-only line. Runs when the pool drains, every
	 *  `HEAL_ROOM_REPORT_EVERY` rooms, when the app is hidden (main.ts), and on
	 *  destroy, so an iOS session killed mid-drain still reports. */
	flushHealRoomCounts(): void {
		if (this.healRoomsOpened.size === 0) return;
		const counts: Record<string, number> = Object.fromEntries(this.healRoomsOpened);
		counts.queued = this.idleHealWaiting.size;
		if (this.healRoomsRetried > 0) counts.retried = this.healRoomsRetried;
		this.healRoomsRetried = 0;
		this.healRoomsOpened.clear();
		this.healRoomsUnreported = 0;
		rlog().anomaly("crdt", "heal_room_fallback", counts);
	}

	private openHealRoom(path: string, noteId: string): void {
		this.crdtHealCooldown.set(noteId, this.time.now());
		this.crdtEnrollment?.reset(noteId);
		this.openRoom(noteId, "heal_pool");
		rlog().info(
			"crdt",
			`socket converge: re-handshake fired for ${noteRef(path)} note_id=${noteId}`,
		);
	}

	/** Hold the push of the note at `path` if a convergence is staged for it
	 *  recently enough to trust its commit is coming. The hold ends at the
	 *  commit, or when the stage expires, whichever is first; both re-arm the
	 *  push (`rearmHeldPush`). */
	private holdForConvergence(path: string): boolean {
		// A canvas merges by element, so its edits never wait for the server.
		if (this.isCanvasPath(path)) return false;
		const id = this.noteIdMap?.get(path);
		const staged = id ? this.pendingConvergence.get(id) : undefined;
		if (!id || staged === undefined) return false;
		const remaining = CONVERGENCE_HOLD_MS - (this.time.now() - staged.at);
		if (remaining <= 0) return false;
		if (!this.heldForConvergence.has(id)) {
			this.heldForConvergence.set(
				id,
				this.time.setTimeout(() => this.rearmHeldPush(id), remaining),
			);
		}
		return true;
	}

	/** The server's text never came while the push was held. The push goes on, and
	 *  its text and the server's will be concurrent changes: keep it in a copy
	 *  too. False when that failed: the edit stays in the file. */
	private async copyWaitingEdit(file: TFile, noteId: string): Promise<boolean> {
		const staged = this.pendingConvergence.get(noteId);
		if (!staged?.edit) return true;
		const disk = await this.app.vault.cachedRead(file);
		if (!(await this.keepConflictCopy(file.path, disk, "no server text to merge with")))
			return false;
		staged.edit = false;
		return true;
	}

	/** Free the doc a waiting edit was merged into, once the file has it too. */
	private freeMergedDoc(noteId: string): void {
		this.crdt?.dropEarlyEdit?.(noteId);
		const path = this.noteIdMap?.pathForId(noteId);
		if (path && !this.isLiveBound(normalizePath(path))) this.crdt?.freeStored?.(noteId);
	}

	/** Commit a staged convergence (see `pendingConvergence` — staged by BOTH
	 *  the live-bound and the cold catch-up legs since Phase E3) — the ONLY
	 *  place those legs' `serverHash`/`version`/`seq` get written. Wired
	 *  from CrdtManager's `onSynced` (crdt/wiring.ts). Two fire paths, and
	 *  attributing a commit to the wrong one is how a log read goes wrong:
	 *
	 *    1. The ROOM handshake — `NoteProvider.receive` on an inbound syncStep2,
	 *       ONCE per handshake cycle, since the provider latches `synced` and
	 *       only `ProviderRegistry.reset`/`clearSynced` re-arm it. An EMPTY
	 *       syncStep2 still fires it: the provider classifies the frame before
	 *       any size check, and the `length > 1` gate there suppresses only the
	 *       outbound reply. A handshake that carries nothing back still commits,
	 *       which is correct — nothing to send means the doc already holds the
	 *       server's state.
	 *    2. ROOM-FREE delivery — `convergeColdNoteRoomFree` calls
	 *       `ProviderRegistry.markSynced` directly after a `crdt_doc_state` read
	 *       merges (#1409), which invokes the same callback with no handshake
	 *       and no frame. A cold note's commit normally comes from here, not
	 *       from a re-handshake.
	 *
	 *  A consequence worth knowing when reading logs (#484): re-handshakes
	 *  FIRED can legitimately exceed commits. Under continuous remote editing
	 *  the catch-up tick stages a new episode (a fresh `content_hash`
	 *  overwrites the prior stage) and fires again before the previous
	 *  syncStep2 returns; that syncStep2 commits the NEWEST stage and latches
	 *  `synced`, so the second one finds nothing staged and fires nothing. Two
	 *  fires, one commit, no loss. `crdtRehandshakeAttempts` reading 1 every
	 *  time confirms this rather than contradicting it — the counter only
	 *  advances on a REPEATED hash, so all-1s means every fire was a genuinely
	 *  new server revision.
	 *
	 *  There is NO text-verify gate: `staged.content` is the catch-up row's
	 *  checkpoint-lagged plaintext and the doc can rightly converge newer than
	 *  it, so comparing against it wedged the commit permanently (and, in the
	 *  deleted #191 phantom-binding check, produced a false positive on
	 *  roughly a third of commits). Converged means converged — commit.
	 *
	 *  Idempotent and cheap when nothing is staged. Re-resolves the CURRENT path via
	 *  `noteIdMap` rather than trusting the path captured at stage time, so a
	 *  rename (path moved) or delete (id unmapped) between staging and commit
	 *  can't write syncState at a stale/dead path — no separate teardown hook
	 *  needed. Never throws into the CRDT manager's synchronous callback. */
	async commitCrdtConvergence(noteId: string): Promise<void> {
		this.clearHealBackoff(noteId);
		// Settle a fired durable-queue delivery FIRST (independent of any
		// staged convergence): an inbound frame for this note proves the room
		// round-tripped, so the queued local ops went out on that same live
		// socket — the nudge's job is done and the entry can leave the queue.
		const queued = this.pendingQueueDeliveries.get(noteId);
		if (queued) {
			this.pendingQueueDeliveries.delete(noteId);
			try {
				await this.queue.dequeue(queued);
				this.issues.clear(queued.path);
				rlog().info(
					"queue",
					`CRDT delivery settled via socket round-trip: ${noteRef(queued.path)}`,
				);
			} catch (e) {
				rlog().warn(
					"queue",
					`CRDT delivery settle failed for ${noteRef(queued.path)}: ${errMsg(e, queued.path)}`,
				);
			}
		}
		const staged = this.pendingConvergence.get(noteId);
		if (!staged) {
			// A settled queue nudge with no staged convergence: the nudge's
			// transient room is done — release it. A frame with NOTHING pending
			// stays a pure no-op (commit fires on every inbound frame).
			// An idle heal's room (gap heal, history-less delta) has done its job
			// too: close it, so the freed slot means a closed room.
			if (queued) this.releaseAfterHandshake(noteId, queued.path);
			else if (this.idleHealSlots.has(noteId)) this.releaseAfterHandshake(noteId, null);
			return;
		}
		// Provider model: the provider fired onSynced from readSyncMessage — the doc is
		// ALREADY converged with the server (syncStep2 reconciled the full state
		// vector), so there is NO text-verify defer here. The old
		// `projectedText === staged.content` gate wedged permanently whenever the
		// projection differed by a cosmetic byte (frontmatter key order, a trailing
		// newline): the stage never committed, syncState never advanced, and the note
		// re-handshaked forever. Converged means converged — commit.
		//
		// The #191 phantom-binding repair used to sit here, comparing the bound
		// editor's buffer against `staged.content` and forcing a rebind on a
		// mismatch. Deleted (#484): `staged.content` is the catch-up row's
		// checkpoint-lagged plaintext, so on a note being edited remotely the doc
		// rightly converges NEWER than the row and the buffer differs as a matter of
		// course — the same reason the `projectedText` gate above was removed. It was
		// firing on ~a third of commits in a normal editing session. It also could
		// not act on what it found: main.ts stopped wiring `editorRebind` when the
		// CM6 ViewPlugin took over rebinding (main.ts:570), so the repair was a
		// no-op in prod and only the unit tests, which wired the port themselves,
		// ever saw it work. If a real phantom binding needs detecting, it needs a
		// signal that is not "buffer != a stale row snapshot".
		this.pendingConvergence.delete(noteId);
		this.crdtRehandshakeAttempts.delete(noteId);
		const path = this.noteIdMap?.pathForId(noteId);
		this.rearmHeldPush(noteId);
		if (!path) {
			// Id unmapped since staging (deleted) — nothing to record, and a
			// deleted note must not keep holding a room.
			this.releaseHealRoom(noteId, null);
			return;
		}
		try {
			if (this.isCanvasPath(path) && !(await this.canvasLanded(path, noteId))) {
				// Recording would mark an update applied that this device lacks.
				rlog().warn("crdt", `canvas not on disk, nothing recorded: ${noteRef(path)}`);
				this.releaseAfterHandshake(noteId, path);
				return;
			}
			if (staged.edit && !(await this.editLanded(path, noteId, staged.content))) {
				rlog().warn("crdt", `edit still only on disk, nothing recorded: ${noteRef(path)}`);
				this.releaseAfterHandshake(noteId, path);
				return;
			}
			if (!(await this.settleUndecided(noteId))) {
				rlog().warn("crdt", `not settled, nothing recorded: ${noteRef(path)}`);
				this.releaseAfterHandshake(noteId, path);
				return;
			}
			const boundFile = this.app.vault.getFileByPath(path);
			if (
				boundFile &&
				!this.syncState.get(path)?.hash &&
				!(await this.takeInUnrecorded(path, noteId, boundFile))
			) {
				rlog().warn("crdt", `file text not kept, nothing recorded: ${noteRef(path)}`);
				this.releaseAfterHandshake(noteId, path);
				return;
			}
			const stored = this.syncState.get(path);
			const localHash =
				stored?.hash ?? (boundFile ? fnv1a(await this.app.vault.cachedRead(boundFile)) : 0);
			this.patchSyncedRow(path, {
				hash: localHash,
				serverHash: staged.serverHash,
				version: staged.version,
				seq: staged.seq,
			});

			// #339: a STEP2 that delivered CONTENT is proof the server holds a row
			// for this note — we just merged the server's own ops for it. An EMPTY
			// converged doc is NOT proof; genesis stays the correct route there.
			//
			// Via markServerKnown so the placeholder can only fill a hole, never
			// overwrite an authoritative head this note already has.
			//
			// A canvas stages no text, so its doc answers. Unmarked, its first
			// save went out as a create, was taken for the body that create sent
			// (`ownBaseBody`), and the server's canvas was written over it.
			const delivered = this.isCanvasPath(path)
				? await this.crdt?.hasHistory(noteId)
				: staged.content;
			if (delivered) this.markServerKnown(path);
			rlog().info(
				"crdt",
				`socket converge: STEP2 committed ${noteRef(path)} note_id=${noteId}`,
			);
		} catch (e) {
			rlog().warn(
				"crdt",
				`socket converge: commit failed for ${noteRef(path)} note_id=${noteId}: ${errMsg(e, path)}`,
			);
		}
		this.releaseAfterHandshake(noteId, path, staged.edit);
	}

	/** Whether disk holds the canvas its doc converged to. */
	private async canvasLanded(path: string, noteId: string): Promise<boolean> {
		await this.crdt?.flushSettled?.(noteId);
		const file = this.app.vault.getFileByPath(path);
		if (!file || !this.crdt || this.noteIdMap?.pathForId(noteId) !== path) return false;
		const disk = await this.app.vault.cachedRead(file);
		return sameCanvas(disk, await this.crdt.projectedText(noteId));
	}

	/** Whether the edit that waited in the file is in the doc or in a copy now. */
	private async editLanded(
		path: string,
		noteId: string,
		/** The server's text: a file that holds exactly that has nothing to keep. */
		server: string | null,
	): Promise<boolean> {
		await this.crdt?.flushSettled?.(noteId);
		const file = this.app.vault.getFileByPath(path);
		if (!file) return true;
		const disk = await this.app.vault.cachedRead(file);
		return disk === server || !this.needsColdReconcile(path, disk);
	}

	/** Drop a note's hold timer without re-running the push. True if one was set. */
	private cancelHeldPush(noteId: string): boolean {
		const timer = this.heldForConvergence.get(noteId);
		if (timer === undefined) return false;
		this.time.clearTimeout(timer);
		this.heldForConvergence.delete(noteId);
		return true;
	}

	/** Re-run a push `pushFile` held while this note's convergence was staged. */
	private rearmHeldPush(noteId: string): void {
		if (!this.cancelHeldPush(noteId)) return;
		const path = this.noteIdMap?.pathForId(noteId);
		const file = path ? this.app.vault.getFileByPath(normalizePath(path)) : null;
		if (file !== null) this.handleModify(file);
	}

	/** Release once the server's trailing STEP1 is answered, not on the STEP2
	 *  (#658: answering it on a closed room re-started the room). Skipped when
	 *  the room changed hands meanwhile: a slot that timed out already released,
	 *  and a new heal's room is that heal's to close. */
	private releaseAfterHandshake(
		noteId: string,
		path: string | null,
		/** A waiting edit was merged: free its doc too, which the release leaves. */
		merged = false,
	): void {
		const slot = this.idleHealSlots.get(noteId);
		if (slot) slot.converged = true;
		const release = () => {
			if (this.idleHealSlots.get(noteId) === slot) this.releaseHealRoom(noteId, path);
			if (merged) this.freeMergedDoc(noteId);
		};
		if (this.crdtEnrollment?.afterPeerStep1)
			this.crdtEnrollment.afterPeerStep1(noteId, release);
		else release();
	}

	/** The ONE owner of which rooms survive a crdt rejoin (#658). Runs while the
	 *  providers are still offline, so each kept room sends exactly one STEP1
	 *  when they reconnect:
	 *
	 *  - a note the user can see (`openNoteIds`: every leaf in any mode, canvas
	 *    leaves, live bindings outside a leaf) or held by a heal slot keeps its
	 *    room, at once;
	 *  - every other room closes. That note is idle and converges over the vault
	 *    fan-out. The new socket holds no rooms, so nothing to release upstream;
	 *  - a closed note holding local work the server has not ACKED is resent:
	 *    a socket that was open but dead accepted its ops and dropped them, and
	 *    nothing buffered or queued them. See `resendUnacked`. */
	reopenRoomsOnRejoin(openNoteIds: Iterable<string>): void {
		const reg = this.crdt;
		if (!reg || !this.crdtEnrollment) return;
		const keep = new Set([...openNoteIds, ...this.idleHealSlots.keys()]);
		reg.resetAll();
		for (const id of keep) this.openRoom(id, "rejoin");
		void this.resendUnacked(this.unconfirmedIds().filter((id) => !keep.has(id)));
	}

	/** Every note with local text the server has not confirmed: the registry's
	 *  list, plus marked rows it lost (they are saved apart, #817). */
	private unconfirmedIds(): string[] {
		const ids = new Set(this.crdt?.needsResendIds?.() ?? []);
		for (const [path, row] of this.syncState) {
			const id = row.unconfirmed ? this.noteIdMap?.get(path) : undefined;
			if (id) ids.add(id);
		}
		return [...ids];
	}

	/** Notes this session already gave a fallback resend heal (#658). */
	private readonly resendHealed = this.track(["vault", "destroy"], new Set<string>());

	/** Resend each note's unacked ops room-free, one at a time; the ack
	 *  (`markDelivered`) clears the persisted mark. A note the room-free write
	 *  cannot carry falls back to a pooled, budgeted heal. An unmapped id is
	 *  skipped: the mark is derived, so there is nothing to clear. */
	private async resendUnacked(ids: string[]): Promise<void> {
		// A first-run user has not picked a direction: no writes until they do.
		// `resendUnackedOnGateOpen` runs it then.
		if (this.syncBlocked) return;
		for (const noteId of ids) {
			const path = this.noteIdMap?.pathForId(noteId);
			if (!path) {
				this.crdt?.forgetResend?.(noteId); // deleted or out of scope: undeliverable
				continue;
			}
			// Its create is still queued: the row may not exist yet, and the queue
			// delivers the edit with the create.
			if (this.crdtHasPendingOp?.(noteId)) continue;
			// An open note's room carries its ops.
			if (this.isLiveBound(normalizePath(path))) continue;
			if (await this.deliverQueuedOpsRoomFree({ path, noteId })) continue;
			// Heal-only (no room-free write for this note). One per note per
			// session: a heal that proves the server holds the doc clears the
			// entry (`ackIfPeerCovers`); one that cannot waits for the next
			// session rather than costing a room on every rejoin.
			if (this.resendHealed.has(noteId)) continue;
			this.resendHealed.add(noteId);
			this.poolIdleHeal(path, noteId, "undelivered");
		}
	}

	/** The sync gate just opened: send what `resendUnacked` held back. */
	resendUnackedOnGateOpen(): void {
		void this.resendUnacked(this.unconfirmedIds());
	}

	/** Every room SyncEngine opens goes through here, labelled by caller for
	 *  the registry's room-open counts (#658). A port without `enrollAs` (a
	 *  test double) gets the plain enroll. */
	private openRoom(noteId: string, source: string): void {
		const enrollment = this.crdtEnrollment;
		if (enrollment?.enrollAs) enrollment.enrollAs(noteId, source);
		else enrollment?.enroll(noteId);
	}

	/** Release the TRANSIENT heal room once its job is done (fan-out idle
	 *  invariant: an idle note holds NO CRDT room). The diverged-cold-note heal
	 *  and the queued-delivery nudge open a room via reset+enroll; without this
	 *  release the once-per-session `enrolled` mark keeps that room (client doc
	 *  + server SharedDoc) alive for the rest of the session — on mass
	 *  divergence that recreates the connect-storm resource shape the fan-out
	 *  model exists to prevent (e2e canary:
	 *  test_cold_send_over_fanout_opens_no_room). `reset` also clears the
	 *  channel's once-per-doc STEP1 gate so a FUTURE heal can re-handshake.
	 *  A live-bound note keeps its room — the editor owns its lifecycle. */
	/** #1409: the SERVER's half of a release. `releaseHealRoom` reset enrollment
	 *  and closed the local doc and said nothing on the wire, so the server kept
	 *  observing the room and it lived until the 5-minute idle drain. */
	private crdtRelease: ((docId: string) => void) | null = null;

	private releaseHealRoom(noteId: string, path: string | null): void {
		// Close FIRST, free the slot LAST: freeing can re-queue this same note
		// and open a fresh room, which a close after it would tear down before
		// its STEP2 lands (Engram#2242 review).
		try {
			this.closeHealRoom(noteId, path);
		} finally {
			this.freeHealSlot(noteId);
		}
	}

	private closeHealRoom(noteId: string, path: string | null): void {
		// Re-resolve the CURRENT path — `path` may be the enqueue/staging-time
		// path, and a rename in between would otherwise check liveness (and
		// hibernate) against the stale path and closeDoc a doc the editor still
		// owns at its NEW path (silent data loss, the bind-race class).
		const current = this.noteIdMap?.pathForId(noteId) ?? path;
		if (current && this.isLiveBound(normalizePath(current))) return;
		// Tell the SERVER too, or its observation keeps the room alive for the
		// full idle window no matter what this device does locally. Same gate,
		// both halves — an open editor keeps its warm room.
		this.crdtRelease?.(noteId);
		this.crdtEnrollment?.reset(noteId);
		if (current) {
			this.hibernateIfIdle(current, noteId);
		} else if (this.crdt) {
			// Id unmapped (deleted since staging) — cannot be live-bound; free the
			// doc directly. Best-effort, mirrors hibernateIfIdle.
			try {
				this.crdt.closeDoc(noteId);
			} catch (e) {
				devLog().log("crdt", `releaseHealRoom: closeDoc ${noteId} failed — ${errMsg(e)}`);
			}
		}
	}

	/** Cheap mid-session divergence heal for the just-opened note (rework #6 —
	 *  restores the coverage the removed `verifyConvergenceOnOpen` had, a note
	 *  that missed a live announce/STEP2 during a fan-out storm, WITHOUT its
	 *  per-open synchronous manifest-hash check + forced re-handshake, the
	 *  #203 false-fire that caused the open-path lag). Fire-and-forget from
	 *  file-open: a single note, one STEP1 re-handshake via
	 *  `socketConverge` — cheap even when already converged, since
	 *  the per-note cooldown collapses a redundant fire into a no-op.
	 *  Live-bound-only first cut (design decision iii): a
	 *  just-opened note is live-bound after CrdtLiveViews.refresh(), so this
	 *  covers the real case without a vault-wide heads fetch on every open; an
	 *  idle note is still covered by reconnect catch-up (#5). Never throws. */
	async healNoteOnOpen(path: string): Promise<void> {
		if (!this.crdt) return;
		const normalized = normalizePath(path);
		const noteId = this.noteIdMap?.get(normalized) ?? null;
		if (!noteId) return; // truly unknown — reconnect catch-up discovers it (#5)
		try {
			// Opened but never handshaked (discovered via catch-up/fan-out): the
			// socket re-handshake needs a confirmed server row, so converge it
			// over the seq-ordered op-log instead — a cold note must not stay
			// unmaterialized until the next reconnect. Single-flight coalesced and
			// cursor-based, so an already-converged vault is a near-no-op; the note's
			// op carries full content (the one catch-up path, crdt_catchup_since).
			if (!this.isNoteConfirmed(noteId)) {
				await this.catchupViaSeqReplay();
				return;
			}
			if (!this.isLiveBound(normalized)) return; // idle confirmed notes heal on reconnect (#5)
			this.socketConverge(normalized, noteId, "opened");
		} catch (e) {
			rlog().warn("crdt", `healNoteOnOpen ${noteRef(path)}: ${errMsg(e, path)}`);
		}
	}

	/** Ceiling on how long an edit may sit in pendingPostPullPushes while a
	 *  pull runs (issue #244): a long post-swap pull chain — or a pull wedged
	 *  on a half-open connection — kept `pulling` true for 60s+, and deferred
	 *  edits never pushed, so sync looked dead. Instance field so tests can
	 *  shrink it. */
	postPullMaxDeferMs = 5_000;
	private postPullDrainTimer: number | null = null;

	/** Arm a one-shot bounded drain for the deferral above. Draining early is
	 *  safe: pushFile's echo-hash gate filters sync-write echoes either way —
	 *  the deferral only saves redundant echo traffic, it is not a correctness
	 *  gate. The normal end-of-pull drain clears this timer. */
	private schedulePostPullDrain(): void {
		if (this.postPullDrainTimer !== null) return;
		this.postPullDrainTimer = this.time.setTimeout(() => {
			this.postPullDrainTimer = null;
			void this.flushPostPullPushes();
		}, this.postPullMaxDeferMs);
	}

	/** Push any files that were modified during pull. Echo suppression will
	 *  naturally skip sync-engine writes; only real user edits get pushed. */
	private async flushPostPullPushes(): Promise<void> {
		if (this.postPullDrainTimer !== null) {
			this.time.clearTimeout(this.postPullDrainTimer);
			this.postPullDrainTimer = null;
		}
		if (this.pendingPostPullPushes.size === 0) return;
		const paths = [...this.pendingPostPullPushes];
		this.pendingPostPullPushes.clear();
		devLog().log("push", `flushing ${paths.length} post-pull pushes`);
		rlog().info("push", `Post-pull flush: ${paths.length} files`);
		for (const path of paths) {
			const file = this.app.vault.getFileByPath(path);
			if (file && !this.skipsUpload(path)) {
				await this.pushFileBulk(file);
			}
		}
	}

	/** Force-pull every note + attachment from the server.
	 *
	 *  @param opts.deleteLocalExtras — if true, wipe local files that have no
	 *    remote counterpart before pulling.
	 */
	async pullAll(opts: { deleteLocalExtras?: boolean } = {}): Promise<number> {
		if (this.syncBlocked) {
			devLog().log("sync-blocked", "pullAll short-circuited — gate closed");
			return 0;
		}
		return this._pullAll(opts.deleteLocalExtras ?? false);
	}

	/** REST-purge Bucket B (Task 5 + 5b): replay the merged notes+attachments
	 *  op-log from cursor 0 instead of a REST `GET /notes/changes`/`GET
	 *  /attachments/changes` fetch. `deleteLocalExtras` no longer blind-wipes
	 *  every local file up front — it compares each locally-mapped note id
	 *  against the replay's authoritative `serverIds` set (notes) and each
	 *  local attachment's path against `serverAttachmentPaths` (attachments),
	 *  trashing only the ones absent from the server (data-loss guard: a
	 *  blind pre-wipe followed by a failed/partial refetch used to strand the
	 *  vault empty). */
	private async _pullAll(wipe: boolean): Promise<number> {
		if (this.pulling) return 0;

		this.syncLog?.clear();
		this.pulling = true;
		this.lastError = "";
		this.emitStatus();

		const label = wipe ? "pullAll(deleteLocalExtras)" : "pullAll";
		devLog().log("pull", `${label}: replaying note op-log from 0`);
		rlog().info("pull", `${label} started — replay from 0`);

		try {
			this.onSyncProgress?.({ phase: "pulling", current: 0, total: 0, failed: 0 });

			// Per-file progress in FILE units (the plan's denominator) — the raw
			// op-count would balloon past the plan on vaults with delete history.
			const onFileApplied = this.pullProgress();

			// Destructive wipe MUST decide the trash set from an EXCLUSIVE replay
			// (real, complete server sets). A coalesced replay returns EMPTY sets —
			// treating those as "server has nothing" trashes the whole vault. Abort
			// the wipe rather than trash on untrustworthy sets. Pull-all-keep is
			// non-destructive, so it may coalesce harmlessly.
			let applied: number;
			let pulledFileCount: number;
			let replayFailed: number;
			let serverIds: Set<string>;
			let serverAttachmentPaths: Set<string>;
			let ignoredLive: Set<string> = new Set();
			if (wipe) {
				const replay = await this.catchupViaSeqReplayExclusive({
					fromZero: true,
					onFileApplied,
				});
				if (!replay) {
					this.lastError = t(
						"Pull all (delete extras) aborted: could not obtain an exclusive server snapshot (replay contention). Nothing was trashed.",
					);
					devLog().log(
						"error",
						`${label} ABORTED — replay coalesced under contention; refusing to trash`,
					);
					rlog().error(
						"pull",
						`${label} ABORTED — replay never ran exclusively (persistent contention); refusing to trash on an untrustworthy (possibly empty) server set`,
					);
					return 0;
				}
				({
					applied,
					files: pulledFileCount,
					failed: replayFailed,
					serverIds,
					serverAttachmentPaths,
					// Defaulted for callers that stub the replay without it.
					ignoredLive = new Set<string>(),
				} = replay);
			} else {
				// Keep-branch needs the from-zero replay to ACTUALLY run too: a
				// coalesced call rides an incremental session (fromZero silently
				// dropped), so files behind the persisted cursor never re-download
				// while the recap claims a completed restore. Bounded retry until
				// this call runs the replay itself — but unlike the wipe, an
				// INCOMPLETE walk is fine: pulled files are real and nothing is
				// trashed off the partial sets.
				let replay: {
					applied: number;
					files: number;
					failed: number;
					serverIds: Set<string>;
					serverAttachmentPaths: Set<string>;
				} | null = null;
				for (let attempt = 0; attempt < 10; attempt++) {
					const res = await this.catchupViaSeqReplay({ fromZero: true, onFileApplied });
					if (res.ran) {
						replay = res;
						break;
					}
					await this.sleep(50);
				}
				if (!replay) {
					this.lastError = t(
						"Pull all aborted: another sync is running (replay contention). Try again when it finishes.",
					);
					rlog().warn("pull", `${label} ABORTED: replay never ran exclusively`);
					return 0;
				}
				({
					applied,
					files: pulledFileCount,
					failed: replayFailed,
					serverIds,
					serverAttachmentPaths,
				} = replay);
			}

			devLog().log(
				"pull",
				`${label}: replay applied=${applied}, serverIds=${serverIds.size}, serverAttachmentPaths=${serverAttachmentPaths.size}`,
			);
			rlog().info("pull", `${label} replay done — applied=${applied}`);

			let deleteFailed = 0;
			if (wipe) {
				// Suppress delete sync — these are locally-decided extras, not a
				// server-originated delete; stays true until the local trash pass
				// below finishes (Obsidian's delete events fire asynchronously).
				this.suppressDeletes = true;
				const files = this.app.vault.getFiles();
				const extras = files.filter((f) => {
					if (!this.isSyncable(f) || this.skipsUpload(f.path)) return false;
					const key = this.isBinaryFile(f) ? f.path : (this.noteIdMap?.get(f.path) ?? "");
					const onServer = this.isBinaryFile(f) ? serverAttachmentPaths : serverIds;
					// Held live at an ignored path is still held: never a local extra.
					return !onServer.has(key) && !ignoredLive.has(key);
				});
				const total = extras.length;
				this.onSyncProgress?.({ phase: "deleting", current: 0, total, failed: 0 });
				for (let i = 0; i < extras.length; i++) {
					const file = extras[i]!;
					try {
						await this.trashRemotelyDeleted(file);
						this.logEntry("delete", file.path, "ok", undefined, "wipe");
					} catch (e) {
						deleteFailed++;
						const msg = errMsg(e);
						this.logEntry("delete", file.path, "error", msg);
					}
					this.onSyncProgress?.({
						phase: "deleting",
						current: i + 1,
						total,
						failed: deleteFailed,
						currentPath: file.path,
					});
					// Yield to UI thread periodically so progress modal can repaint
					if ((i + 1) % 20 === 0) {
						await this.sleep(0);
					}
				}
				devLog().log(
					"pull",
					`${label}: trashed ${extras.length - deleteFailed} local extras (failed=${deleteFailed})`,
				);
				rlog().info(
					"pull",
					`${label} trashed ${extras.length - deleteFailed} local extras`,
				);
			}

			// The recap counts FILES (the plan's unit), not op-log rows — `applied`
			// includes tombstones and superseded rows and overshoots the plan's
			// promise on any vault with delete history. Failures are real: replay
			// rows that threw plus local-extra trashes that failed.
			this.onSyncProgress?.({
				phase: "complete",
				current: pulledFileCount,
				total: pulledFileCount,
				failed: replayFailed + deleteFailed,
			});

			devLog().log(
				"pull",
				`${label}: done — files=${pulledFileCount} (ops applied=${applied})`,
			);
			rlog().info("pull", `${label} done — files=${pulledFileCount} (ops=${applied})`);
			return pulledFileCount;
		} catch (e) {
			// biome-ignore lint/suspicious/noConsole: error boundary
			console.error("Engram Sync: pullAll failed", e);
			devLog().log("error", `pullAll failed: ${errMsg(e)}`);
			rlog().error(
				"pull",
				`PullAll failed: ${errMsg(e)}`,
				e instanceof Error ? e.stack : undefined,
			);
			this.lastError = t("Pull all failed: {error}", { error: userErrorMessage(e) });
			return 0;
		} finally {
			this.pulling = false;
			this.suppressDeletes = false;
			this.emitStatus();
			await this.flushPostPullPushes();
		}
	}

	/** Reshape a live stream event + resolved body into the single `SyncOp` shape
	 *  so the CRDT-managed first-delivery / rename new-leg both converge through
	 *  `applyOp`. */
	private eventToOp(event: NoteStreamEvent, content: string | undefined, id: string): SyncOp {
		return {
			kind: "upsert",
			id,
			path: event.path,
			content,
			content_hash: event.content_hash,
			folder: event.folder ?? "",
			title: event.title ?? "",
			tags: event.tags ?? [],
			// Absence stays absence — see the SyncOp field doc and the guard
			// comment in handleStreamEvent (client-receipt time must become
			// undefined, not a value).
			mtime: event.mtime,
			updated_at: event.updated_at,
			version: event.version,
		};
	}

	/** Serial lanes: "stream" for WebSocket events (see `handleStreamEvent`),
	 *  a note_id for that note's fan-outs (see `applyPushedNoteUpdate`). A lane
	 *  whose task hangs is released after STREAM_EVENT_STALL_MS. */
	private readonly serial: KeyedSerial;
	/** One identity move at a time per target path (`createFileWithFolders`).
	 *  Separate from `serial`: a fan-out already runs inside its note's
	 *  `serial` lane and writes from there, so sharing it would wait on
	 *  itself. Only the move step: overlapping writes are otherwise allowed
	 *  and settled by the in-flight registry (#578). Two inbound writes for
	 *  one note (e2e run 44242969664) each followed the move and each kept a
	 *  conflict copy. */
	private readonly identityMoves: KeyedSerial;

	private readonly arrivals: FileArrivals;
	/** The same for notes a rename moves (`moveIfIdRelocated`). */
	private readonly moves: FileArrivals;
	/** Handle a WebSocket stream event (upsert or delete), STRICTLY IN ARRIVAL
	 *  ORDER — one event's application completes before the next begins.
	 *
	 *  The server orders the two legs of a rename deliberately: the new path's
	 *  upsert is broadcast BEFORE the old path's delete, at every rename seam
	 *  (`Notes.rename_note`, `do_rewrite_note`, the folder-rename fan-out), so
	 *  that a receiver relocates the note's id first and the delete then reads
	 *  as a relocation leg rather than a genuine death. The delete branch's
	 *  guards are written on exactly that premise.
	 *
	 *  The client used to throw that ordering away: `onEvent` fired
	 *  `void handleStreamEvent(event)` per frame, so the two legs ran as
	 *  concurrent async tasks and either could reach its decision point first.
	 *  When the delete won, `pathForId` still answered the OLD path, so the
	 *  rename read as a genuine delete: the note's id was tombstoned for the
	 *  60s delete-wins window and its Y.Doc destroyed. Both convergence paths
	 *  then skipped the note (`fan-out skip (recent local delete)`,
	 *  `op-replay skip`) and the editor's doc was gone
	 *  (`NoteDestroyedError`) — a rename that lands and then silently stops
	 *  syncing until a reload or the TTL. Reported live after a web-app rename,
	 *  2026-08-18.
	 *
	 *  Serializing here rather than at the call site keeps the guarantee with
	 *  the invariant that depends on it, and gives it to every caller and test.
	 *  Errors are isolated per event so one rejection cannot poison the tail.
	 *
	 *  ponytail: head-of-line blocking is the accepted cost — a slow event now
	 *  delays later ones. These handlers already await disk and network, and
	 *  unordered application is the bug. Per-note lanes if it ever matters. */
	handleStreamEvent(event: NoteStreamEvent): Promise<void> {
		const vault = this.settings.vaultId;
		return this.serial.run("stream", async () => {
			// Queued before a vault switch: an old-vault event, drop it.
			if (vault === this.settings.vaultId) await this.applyStreamEvent(event);
		});
	}

	private async applyStreamEvent(event: NoteStreamEvent): Promise<void> {
		if (this.syncBlocked) {
			devLog().log("sync-blocked", "handleStreamEvent short-circuited — gate closed");
			return;
		}
		// Before setReady the vault is still being indexed and answers null for
		// paths that exist (#738). A delete applied now finds "no local file",
		// forgets the id and tears the room down, so the replay after setReady
		// no longer recognises the file and startup pushes it back as new.
		// Dropping is safe: every broadcast is also a row in the seq-ordered
		// op log, and the cursor has not moved, so the startup replay (or the
		// next join's) delivers it against the indexed vault.
		if (!this.ready) {
			devLog().log("ws", "handleStreamEvent deferred: vault not indexed yet");
			return;
		}
		if (this.shouldIgnore(event.path)) return;
		// handleStreamEvent admitted the event for the vault active now; the
		// relocation below awaits a manifest.
		const switched = this.vaultFence();
		devLog().log("ws", `${event.event_type} ${event.kind ?? "note"}: ${event.path}`);
		rlog().info(
			"ws",
			`Event: ${event.event_type} ${event.kind ?? "note"}: ${noteRef(event.path)}`,
		);

		const isAttachment = event.kind === "attachment";
		// Before the blob_missing and delete branches: an attachment delete carries
		// no id, so below it would resolve to the note at that path and trash it.
		if (isAttachment && this.refusesInboundFile(event.path, inboundAttachmentProblem)) return;

		// Never trust inline-EMPTY content when a content_hash is present (e2e
		// test_34 "received=yes materialized=no"): the folder-rename cascade
		// broadcasts meta-projected rows whose nil content the backend fabricates
		// as "" while content_hash carries the REAL body hash. Taking "" as
		// authoritative materializes a 0-byte file whose CAS seed (hash("") +
		// real serverHash) then reads "converged" to every backstop, so the empty
		// file sticks forever. Strip the inline body here: the CRDT consumer
		// below then routes to the op-log seq-replay (rows carry the real,
		// verified bytes — Phase E3 deleted its fetch), and the legacy consumer
		// heals via that same seq-replay (getNote-for-sync deleted, #310). A
		// genuinely empty note converges
		// via its replay row, which also TEACHES the empty hash (see
		// emptyContentHash / applyChange): later inline "" beside that exact
		// hash is trustworthy without a round-trip. A stale learned value (DEK
		// rotation, account swap) simply stops matching — the failure direction
		// is an extra replay/fetch, never a 0-byte write.
		//
		// ...EXCEPT that the learn is vault-wide and cannot be, because
		// content_hash is a per-user HMAC: hmac("") is ONE constant for the whole
		// vault, so `hash === emptyContentHash` proves "this hash means empty",
		// NOT "this note is empty" (#1377). A note whose last checkpoint was empty
		// but which now has uncheckpointed ops carries that same H_empty as its
		// STORED hash — #1375 deliberately keeps the facade's — while the feed
		// serves its REAL body under it. The cascade broadcast that follows then
		// matches the learned value and zeroes the body the feed just delivered.
		//
		// Note-scoping the learn would not fix it and would delete the
		// optimization: trusting "" only for a note already known empty buys
		// nothing, since writing "" over an empty note is a no-op. The real
		// discriminator is not WHICH note but whether the write DESTROYS bytes —
		// trusting inline "" is only ever harmful against a local file that has
		// some. `stat.size` answers that without reading the file, and the
		// distrust path is the same one that already heals via the op-log rows.
		//
		// WHICH write this protects: the legacy `applyChange` fallback below.
		// The CRDT branch's two inline-apply sites are already gated on
		// `!getAbstractFileByPath(np)`, so they cannot overwrite an existing
		// file no matter what this decides — a guard keyed on "a file with
		// bytes exists" is inert there by construction. `applyChange` has no
		// such gate and will happily write "" over a populated file.
		//
		// Probe by ID, not by `event.path`. A folder-rename cascade — the shape
		// that produces these meta-projected broadcasts in the first place —
		// names the NEW path while the bytes are still at the OLD one, and
		// `moveIfIdRelocated` only relocates them further down. Reading
		// `event.path` there sees no file, scores 0 bytes, and trusts the ""
		// that is about to land on the file the relocation just moved.
		const emptyTrustPath =
			(event.id ? this.noteIdMap?.pathForId(event.id) : null) ?? event.path;
		if (
			event.event_type === "upsert" &&
			event.content === "" &&
			event.content_hash &&
			(event.content_hash !== this.emptyContentHash ||
				(this.app.vault.getFileByPath(normalizePath(emptyTrustPath))?.stat?.size ?? 0) > 0)
		) {
			rlog().info(
				"ws",
				`Inline-empty body distrusted, routing to catch-up: ${noteRef(event.path)}`,
			);
			event.content = undefined;
		}

		// Id-keyed relocation must run BEFORE echo suppression: an echo-skipped
		// upsert at the NEW path would otherwise leave this device's CRDT room
		// bound to the OLD path, which then perpetually resurrects it (e2e
		// test_10). moveIfIdRelocated is idempotent — it no-ops unless the id
		// already maps to a different local path. Gated on a known id
		// (attachments aren't keyed).
		if (event.event_type === "upsert" && !isAttachment) {
			// RENAME TRACE (1/3). The guard below requires `event.id`; without it
			// the relocation check never runs at all and the note falls through to
			// discovery, which materializes a NEW file while the delete leg trashes
			// the old one. That is indistinguishable in the logs from a relocation
			// that ran and declined, so record which one happened.
			// Hoisted, not inlined: the gate's sanctioned-wrapper pattern allows one
			// level of nesting inside `noteRef(...)`, so a lookup call inside the
			// argument falls through to the namey check and trips it.
			const idHome = event.id ? (this.noteIdMap?.pathForId(event.id) ?? null) : null;
			const holder = event.id
				? (this.noteIdMap?.get(normalizePath(event.path)) ?? "none")
				: "n/a";
			// `diag`, not `info`: one line per inbound upsert is one line per note on
			// a first sync. Kept rather than deleted because these three lines are
			// what finally made this diagnosable -- but behind the diagnostics
			// switch, where per-note volume is the point.
			rlog().diag(
				"pull",
				`rename-trace 1/3 upsert id=${event.id ?? "MISSING"} -> ${noteRef(event.path)} ` +
					`mapSaysIdLivesAt=${noteRef(idHome)} mapSaysTargetHolds=${holder}`,
			);
		}
		if (event.event_type === "upsert" && !isAttachment && event.id) {
			// eventTs must be on the SAME clock base as the pull path's relocationTs
			// (Date.parse(c.updated_at), server clock) — NOT event.timestamp, which
			// is Date.now() at client receipt (channel.ts). Cross-base comparison
			// fails open: client-receipt time is almost always newer than a past
			// server updated_at, so a stale backward WS relocation would win over
			// (and then block the corrective re-pull from) a just-applied forward
			// one. NaN (missing/malformed updated_at) becomes undefined, same as
			// the pull path, which disables the staleness guard rather than
			// comparing garbage.
			const movedId = event.id;
			const claimed = this.resolvePathClaim(movedId, event.path);
			if (claimed !== event.path) event = { ...event, path: claimed };
			const wsRelocationTs = Date.parse(event.updated_at ?? "");
			const at = await this.moveIfIdRelocated(
				movedId,
				event.path,
				Number.isNaN(wsRelocationTs) ? undefined : wsRelocationTs,
			);
			if (switched()) return;
			if (at !== event.path) event = { ...event, path: at };
		}

		// A direct write that failed the server's read-back, announced with
		// the hash it claimed. Checked FIRST: the uploader is the one device
		// that can heal it, and every skip below (pushing, recently pushed, and
		// the hash skip, since its serverHash IS that hash) would drop it there.
		// Same entry point as a 410 on download, with no doomed download.
		if (event.event_type === "upsert" && event.kind === "attachment" && event.blob_missing) {
			const normalized = normalizePath(event.path);
			await this.handleBlobMissing(
				normalized,
				event.content_hash,
				Object.assign(new Error("Request failed, status 410"), {
					status: 410,
					text: JSON.stringify({ code: "blob_missing", reason: "unverified" }),
				}),
			);
			return;
		}

		// Echo suppression — skip UPSERT events for notes we're currently pushing
		// or have recently finished pushing (the server broadcasts our own push
		// back to us). DELETE is exempt: a delete is never an echo of a content
		// push, and suppressing it lets a renamed-away old path linger forever
		// when the receiver resurrected it into the push set (id-keyed rename —
		// its CRDT room is still bound to the old path, so channel traffic
		// re-pushes it). A redundant delete just no-ops in the delete branch below.
		if (event.event_type !== "delete") {
			if (this.pushing.has(event.path)) {
				rlog().info("ws", `Echo skip (pushing): ${noteRef(event.path)}`);
				return;
			}
			if (this.files.has(event.path, "pushed")) {
				rlog().info("ws", `Echo skip (recently pushed): ${noteRef(event.path)}`);
				return;
			}
		}

		// Protocol rev — hash-compare dedupe: if the event's content_hash
		// matches the server hash we already hold for this path, the local
		// copy is current; skip without touching the vault or the network.
		// Attachments included since 2026-08-23 (Engram#961): the broadcast now
		// carries content_hash, and `applyAttachmentChange` records the
		// server's hash on receive — so this can finally match for a blob and
		// save a full multi-MB GET whose only outcome was "unchanged". Before
		// both halves existed the check could never fire for an attachment,
		// which is why it was excluded.
		if (event.event_type === "upsert" && event.content_hash !== undefined) {
			const stored = this.syncState.get(normalizePath(event.path));
			if (stored?.serverHash === event.content_hash) {
				if (event.version != null && event.version !== stored.version) {
					this.patchSyncedRow(normalizePath(event.path), { version: event.version });
				}
				rlog().info("ws", `Hash skip: ${noteRef(event.path)}`);
				return;
			}
		}

		if (event.event_type === "delete") {
			const normalized = normalizePath(event.path);
			// Origin-attributed self-echo (#970): the server stamps the REST
			// caller's X-Device-Id into delete broadcasts. A delete WE caused
			// must never be re-applied to our own vault. Upserts keep their
			// existing suppression (pushing/recentlyPushed/hash-skip) — their
			// echoes also drive id-relocation, so they are not dropped here.
			if (this.deviceId && event.device_id === this.deviceId) {
				rlog().info("ws", `Echo skip (own device): ${noteRef(event.path)}`);
				return;
			}
			// A delete is an AUTHORITATIVE CRDT operation applied directly here — no
			// REST pull, no resurrection. It is id-keyed: `targetId` is the note the
			// delete addresses (the broadcast carries `event.id`), `currentId` is the
			// note currently live at the path. If they differ, a delete→recreate at
			// this path minted a fresh id — the delete is for a DEAD id, so leave the
			// recreated note (and its live room) alone. Otherwise apply it: the
			// CRDT-native resolution the old REST-pull defer could not do (the pull
			// never trashed a note merely absent from the server, so a real remote
			// delete of a live confirmed note was silently dropped — e2e test_47).
			if (!isAttachment && !(await this.moveEnded(normalized, event.id))) return;
			const currentId = this.noteIdMap?.get(normalized) ?? null;
			const targetId = event.id ?? currentId;
			// Fence the tombstone at the delete's own seq when the server sends one
			// (Engram#2233 adds it); an older server sends none, so fall back to the
			// newest seq we held for the note, read before the removal drops it.
			const knownSeq = event.seq ?? this.syncState.get(normalized)?.seq;
			// Rename old-leg guard: the backend now emits the upsert for the NEW
			// path BEFORE this delete for the OLD path, so moveIfIdRelocated already
			// relocated the id to its new path. If the id now lives at a DIFFERENT
			// live path, this delete is the stale old leg — tearing down its room by
			// id (below) would destroy the very doc the new-path upsert must
			// materialize from (e2e test_34 "received=yes materialized=no"; test_10).
			// A genuine delete does NOT relocate the id (no upsert-new elsewhere), so
			// pathForId resolves to this path or null → not relocated → normal delete.
			const roomId = targetId ?? currentId;
			const relocatedPath = roomId ? (this.noteIdMap?.pathForId(roomId) ?? null) : null;
			const relocated = relocatedPath !== null && normalizePath(relocatedPath) !== normalized;
			// Another note lives here now: the file is its own, not this one's old copy.
			if (relocated && !isAttachment && currentId && currentId !== roomId) return;
			if (relocated) {
				// The id's room now belongs to the NEW path (moveIfIdRelocated
				// relocated it), so its doc must survive — the new-path upsert
				// materializes from it. NEVER tear the room down (removeDoc/reset).
				// But the stale file at the OLD path must still be trashed, or it
				// lingers forever (e2e test_34 "Cleanup.md still exists after 30s").
				// Trash it like a normal delete: trashRemotelyDeleted marks
				// remotelyDeleted so this device's own vault-delete event is
				// echo-suppressed and never re-pushed. A rename changes no content,
				// but this device may have: an edit that never synced is only in the
				// old file, so it goes to a conflict copy first (#840).
				const existing = this.app.vault.getFileByPath(normalized);
				// The id has moved to `relocatedPath`. If nothing is there yet, this
				// file IS the note -- move it rather than destroying it and leaving
				// the upsert to build a replacement. Trashing here is only correct
				// once the note exists at its new home.
				//
				// Reachable whenever the delete leg is applied before the upsert.
				// The server orders them the other way and the engine now preserves
				// that order, so this is the belt to that braces: if the delete ever
				// does arrive first, the difference is a moved file versus a
				// destroyed-and-rebuilt one.
				if (
					existing &&
					!this.app.vault.getAbstractFileByPath(normalizePath(relocatedPath))
				) {
					await this.renameFollowingIdentity(normalized, normalizePath(relocatedPath));
					if (this.app.vault.getFileByPath(normalizePath(relocatedPath))) {
						rlog().info(
							"ws",
							`Delete is rename old-leg — file moved to its new home: ${noteRef(normalized)}`,
						);
						return;
					}
				}
				const switched = this.vaultFence();
				const to = normalizePath(relocatedPath);
				const trash = async (text?: string) => {
					// Carry the merge base to the note's new home BEFORE trashing the
					// old file. This is the only point that knows both paths: the
					// vault delete event this trash fires reaches `handleDelete`
					// knowing only the old one, so a base left behind there is
					// destroyed outright. The note then has no common ancestor at its
					// new path and the next divergence resolves by writing a conflict
					// copy -- the same failure the mover's own base carry exists to
					// prevent, one branch over.
					this.baseStore?.rename(normalized, to);
					// Carry "this is a rename's old leg" across the trash boundary.
					// applyRemoteRemoval fires a vault delete event, and handleDelete
					// cannot otherwise tell it apart from a note genuinely dying — so
					// it tore down the id's CRDT doc, destroying the very room this
					// branch exists to preserve. The doc stayed destroyed
					// (`NoteDestroyedError` on every later read, re-enrolment does not
					// revive a destroyed Y.Doc), which is the live half of the
					// 2026-08-18 "rename lands, then typing stops syncing" report.
					this.files.mark(normalized, "renamedAway", ECHO_COOLDOWN_MS);
					await this.applyRemoteRemoval(existing as TFile, {
						seq: event.seq,
						kept: text === undefined ? undefined : { text, copyAt: to, switched },
					});
				};
				let gone = true;
				// Attachments: binary read as text matches no recorded hash.
				if (existing && this.isBinaryPath(normalized)) await trash();
				else if (existing) {
					const note = { path: to, noteId: roomId as string };
					gone = await this.putAwayOldCopy(normalized, existing, note, switched, trash);
				}
				if (switched()) return;
				// Only clear a stale old-path→id mapping if one still points at the
				// relocated room; leave the id's room mapping (new path) intact.
				if (this.noteIdMap?.get(normalized) === roomId) this.noteIdMap.delete(normalized);
				rlog().info(
					"ws",
					`Delete is rename old-leg (id relocated to ${noteRef(relocatedPath)}); old path ${gone ? "trashed" : "kept"}, room preserved: ${noteRef(normalized)}`,
				);
				return;
			}
			// The note left this path and came back: this is the first rename's old leg,
			// come late. The file here is the note's, and may be its only one (#865).
			const heldSeq = Math.max(
				this.syncState.get(normalized)?.seq ?? 0,
				this.feedSeq.get(roomId ?? "") ?? 0,
			);
			if (!isAttachment && event.seq !== undefined && event.seq < heldSeq) {
				rlog().info("ws", `Delete older than the note ignored: ${noteRef(normalized)}`);
				return;
			}
			const existing = this.app.vault.getFileByPath(normalized);
			if (existing && targetId && currentId && targetId !== currentId) {
				rlog().info(
					"ws",
					`Delete for dead id ${targetId} ignored — ${noteRef(normalized)} recreated as ${currentId}`,
				);
				return;
			}
			if (existing) {
				// Applying the delete trashes + tears down the note's CRDT room, which
				// would discard local UNPUSHED drift. A rename emits a delete for the
				// old path (delete-first is the common order), so a note renamed on
				// another device while THIS device has un-synced edits would lose that
				// drift. Preserve it FIRST as a keep-both conflict copy (mirrors
				// adoptHistoryLessNote's no-LCA keep-both), then trash.
				const kept = await this.keepUnconfirmedText(
					existing,
					targetId ?? currentId,
					"remote delete",
				);
				if (kept === false) return;
				// trashRemotelyDeleted marks remotelyDeleted, so this device's own
				// vault-delete event is echo-suppressed and never re-pushed (the
				// 2026-07-08 wipe-echo invariant, test_86).
				await this.applyRemoteRemoval(existing, { seq: event.seq, kept });
			}
			// Tear down the CRDT doc for md paths regardless of whether the file
			// existed locally. The ghost lineage in IDB/memory must be cleared so a
			// note recreated at the same path starts fresh (P1-3). Non-md paths are
			// never CRDT-managed — skip them to avoid spurious removeDoc overhead.
			// Keyed by the DELETE's target id (the recreate case returned above, so
			// here targetId == currentId or one is null): clear the path mapping and
			// tear down the room for that id.
			if (this.isCrdtEligiblePath(normalized)) {
				this.noteIdMap?.forgetRemoteDelete(normalized, event.id ?? null);
				const roomId = targetId ?? currentId;
				if (roomId) {
					await this.teardownCrdtDoc(roomId, knownSeq, normalized);
				}
			}
			return;
		}

		if (event.event_type === "upsert") {
			// Id-keyed relocation already ran above (hoisted before echo
			// suppression so an echo-skipped rename still relocates the room).
			try {
				if (isAttachment) {
					// No bytes passed: applyAttachmentChange fetches them, so a 410
					// blob_missing is handled in one place for every pull path.
					await this.applyAttachmentChange({
						path: event.path,
						mime_type: "",
						size_bytes: 0,
						mtime: event.mtime ?? 0,
						updated_at: event.updated_at ?? "",
						deleted: false,
						...(event.content_hash ? { content_hash: event.content_hash } : {}),
					});
				} else if (
					this.crdt &&
					this.isCrdtEligiblePath(event.path) &&
					(event.id ?? this.noteIdMap?.get(event.path))
				) {
					// C1: CRDT owns markdown content for this session — the crdt: topic
					// delivers updates via CrdtChannel/flushFromCrdt. The legacy
					// note_changed/upsert path must not double-write the body, which
					// would create a feedback loop (disk write re-enters handleModify →
					// applyLocalEdit).
					// Vault-channel fan-out: an IDLE note received here converges
					// room-free over the note_yjs_update broadcast
					// (applyPushedNoteUpdate) or the pull backstop — enrolling a room
					// for it would defeat the fan-out isolation and re-open the connect
					// storm (a room per note that ever received a live edit). Enroll
					// ONLY when the note is live-bound (open in the editor), matching the
					// pull-path discovery gate (isLiveBound) at applyChange below.
					// Rooms are keyed by note_id, so resolve it: prefer the id the
					// server's broadcast now carries (a device that has NEVER seen this
					// note learns it here), else the locally-known sidecar mapping. Learn
					// + confirm it so subsequent local edits route through CRDT. If
					// NEITHER source yields an id we don't reach this branch — control
					// falls through to the legacy apply below, which materializes the
					// note directly (pre-id-keying behavior; without this fallback a
					// never-seen note is received but silently never written to disk).
					const noteId = (event.id ?? this.noteIdMap?.get(event.path)) as string;
					// STALE-PATH GUARD (round 2, e2e test_34 mechanism): moveIfIdRelocated
					// above already decided whether `event.path` is this id's current
					// canonical path (it declines a stale/out-of-order relocation — see
					// its own staleness gate). If the map now disagrees with this event's
					// path, learning it here would silently undo that decision: it would
					// re-key the map BACKWARD to the stale path (a bijection `set()`
					// evicts the correct, just-established mapping) and materialize a
					// stale-path file the relocation guard just decided not to touch.
					// Skip path-learning/materialize entirely for a stale event; the
					// canonical mapping (and file) already in place stands.
					const canonicalPath = this.noteIdMap?.pathForId(noteId) ?? null;
					if (
						canonicalPath !== null &&
						normalizePath(canonicalPath) !== normalizePath(event.path)
					) {
						rlog().info(
							"ws",
							`Stale-path upsert ignored for ${noteId}: canonical=${noteRef(canonicalPath)} event=${noteRef(event.path)}`,
						);
					} else {
						this.noteIdMap?.set(event.path, noteId);
						this.confirmNoteId(noteId);
						// Canvas enrolls even when idle — it converges over the Yjs
						// handshake ONLY (no seq-feed content fallback), so a room is the
						// sole way to pull its state; markdown stays idle-room-free (fan-out).
						if (
							this.isCanvasPath(normalizePath(event.path)) ||
							this.isLiveBound(normalizePath(event.path))
						) {
							this.openRoomPooled(event.path, noteId, "canvas");
						}
						// SEED the CAS base from the event when none exists — the CRDT
						// delivery that writes the body never advances serverHash (issue
						// #203), so a device whose only knowledge of this note came
						// through here had NO base for its later REST-fallback push
						// (channel down = the missed-delivery scenario) and silently
						// overwrote server content it never saw (e2e test_83).
						// Seed-only, never advance: serverHash means "server content this
						// device actually CONVERGED to" everywhere it is read (hash-skip,
						// computeSyncPlan's inventory). Stamping the
						// announced hash over a real converged base would mark the note
						// converged before the body lands — a missed room delivery then
						// sticks silently, with every recovery path defeated. A stale
						// seeded base errs toward a false 409/conflict copy, the safe
						// direction. Gate on "no base yet", not file existence: the room
						// delivery can race the file onto disk before this event runs.
						const np = normalizePath(event.path);
						// Captured BEFORE the CAS-seed below (which creates an entry):
						// undefined means this device has NO prior record of the note
						// (a genuine first delivery, not a converged/raced one).
						const priorState = this.syncState.get(np);
						if (event.content_hash !== undefined) {
							if (priorState?.serverHash === undefined) {
								this.stampSyncedRow(np, {
									hash: priorState?.hash ?? fnv1a(""),
									version: event.version ?? priorState?.version,
									serverHash: event.content_hash,
								});
							}
						}
						rlog().info(
							"ws",
							`CRDT-managed: skipping legacy body apply for ${noteRef(event.path)}`,
						);
						// First-delivery materialization (Phase C step 2). A never-seen note
						// (no prior baseline, no local file) materializes here; one with a
						// prior baseline converges via its CRDT/pull path, a live-bound one
						// via its editor room — both left alone. When the op carries
						// AUTHORITATIVE inline content, converge through the SINGLE apply
						// path (applyOp) — this folds in the old hand-rolled
						// first-delivery + rename new-leg (#189/#210/test_34) writes
						// uniformly by id. When it does NOT (hash-only / meta-projected
						// #863, or a live-bound / synced first delivery), NEVER fetch
						// (Phase E3 — getNote-for-sync is deleted): fall back to the doc
						// projection (materializeRelocated, isSynced-gated) then the
						// op-log seq-replay, whose rows carry the real content.
						const synced =
							typeof this.crdt.isSynced === "function" && this.crdt.isSynced(noteId);
						// Idle first-delivery: a never-seen, not-live-bound, unsynced note
						// materializes from its inline body through the single apply path.
						if (
							priorState === undefined &&
							!synced &&
							!this.isLiveBound(np) &&
							!this.app.vault.getAbstractFileByPath(np)
						) {
							if (event.content !== undefined)
								await this.applyOp(this.eventToOp(event, event.content, noteId));
						}
						// Rename new-leg carrying inline content → single apply path (from the
						// op's own content, by id). Otherwise fall back to the doc projection
						// (materializeRelocated, isSynced-gated) then the op-log seq-replay —
						// this else covers a content-absent / meta-projected-nil relocation
						// (#863) AND a note whose baseline moveIfIdRelocated already carried
						// to the new path (priorState defined), which the first-discovery
						// materialize (gated on priorState === undefined) skips.
						if (
							priorState === undefined &&
							event.content !== undefined &&
							this.noteIdMap?.pathForId(noteId) === np &&
							!this.app.vault.getAbstractFileByPath(np)
						) {
							await this.applyOp(this.eventToOp(event, event.content, noteId));
						} else {
							// Awaited: the exists-check below otherwise races the
							// materialize it's checking for and fires a whole seq-replay
							// for a file about to appear (idempotent, but a wasted
							// round-trip on every relocation).
							await this.materializeRelocated(event.path, noteId);
							if (!this.app.vault.getAbstractFileByPath(np)) {
								void this.catchupViaSeqReplay();
							}
						}
					}
				} else if (event.content !== undefined) {
					// Legacy fallback (no note_id, or non-CRDT): inline content from the
					// broadcast — no extra HTTP roundtrip.
					await this.applyChange({
						path: event.path,
						title: event.title ?? "",
						content: event.content,
						content_hash: event.content_hash,
						folder: event.folder ?? "",
						tags: event.tags ?? [],
						// applyChange reads neither field; sentinels, not clock lies.
						mtime: event.mtime ?? 0,
						updated_at: event.updated_at ?? "",
						deleted: false,
						version: event.version,
					});
				} else {
					// Hash-only broadcast with no note_id and no inline body. getNote-for-
					// sync is deleted (#310): the seq-ordered op-log carries the real
					// content and is the authoritative backstop (Phase E3). Heal via
					// replay instead of a REST fetch — a no-op when we are already current.
					void this.catchupViaSeqReplay();
				}
			} catch (e) {
				// biome-ignore lint/suspicious/noConsole: error boundary
				console.error("Engram Sync: failed to apply WebSocket event %s", event.path, e);
				// Sync-critical failure — must reach Loki, not just the local console.
				rlog().error(
					"ws",
					`Apply failed: ${event.event_type} ${noteRef(event.path)} | ${errMsg(e, event.path)}`,
					e instanceof Error ? e.stack : undefined,
				);
			}
		}
	}

	/** Notes this device renamed that the server has not confirmed at the new
	 *  path yet: note_id -> the new path, the paths it left, whether the WS echo
	 *  has come back, and when the fence was last refreshed. Vault-scoped like
	 *  every id map. See isStalePathClaim. */
	private pendingLocalMoves = this.track(
		["vault", "destroy"],
		new Map<string, { path: string; from: Set<string>; echoed: boolean; at: number }>(),
	);

	/** Backstop for a fence nothing confirms (the relocation lost for good, the
	 *  note deleted elsewhere), counted from when the rename left the queue. A
	 *  hiding layer must expire: past this a path is judged by seq alone again. */
	private static readonly PENDING_MOVE_TTL_MS = 120_000;
	private static readonly PENDING_MOVE_SWEEP_MS = 30_000;

	/** Fence a local rename's older path claims (see isStalePathClaim). Only for
	 *  a note the server will hear about: an ignored or non-CRDT path is never
	 *  pushed, so nothing would ever clear the fence. */
	private notePendingLocalMove(oldPath: string, newPath: string): void {
		const normalized = normalizePath(newPath);
		if (!this.isCrdtEligiblePath(normalized) || this.shouldIgnore(normalized)) return;
		const id = this.noteIdMap?.get(normalized);
		if (!id) return;
		const from = new Set(this.pendingLocalMoves.get(id)?.from);
		from.add(normalizePath(oldPath));
		from.delete(normalized);
		this.fenceLocalMove(id, normalized, from);
	}

	private fenceLocalMove(id: string, path: string, from: Set<string>): void {
		this.pendingLocalMoves.set(id, { path, from, echoed: false, at: this.time.now() });
		this.scheduleMoveSweep();
	}

	private moveSweepTimer: number | null = null;
	private readonly fanoutHeal = this.track(
		["vault", "destroy"],
		new Map<string, Promise<void>>(),
	);

	/** Keeps every fence's TTL honest without waiting for a claim: while a
	 *  rename is still queued its clock is held at "now", so the TTL counts from
	 *  the moment the queue drains (even if nothing checked a claim meanwhile),
	 *  and a fence nothing ever claims is pruned instead of lingering. */
	private scheduleMoveSweep(): void {
		if (this.moveSweepTimer !== null) return;
		this.moveSweepTimer = this.time.setTimeout(() => {
			this.moveSweepTimer = null;
			const now = this.time.now();
			let live = false;
			for (const [id, pending] of this.pendingLocalMoves) {
				// Held by its pending folder op: no clock runs (an offline op would
				// keep this timer alive forever). The op leaving the queue restarts
				// it (onFolderOpLeft).
				if (this.folderOps.coversTarget(pending.path)) continue;
				live = true;
				if (this.crdtHasPendingOp?.(id)) pending.at = now;
				else if (now - pending.at > SyncEngine.PENDING_MOVE_TTL_MS) {
					this.pendingLocalMoves.delete(id);
				}
			}
			if (live) this.scheduleMoveSweep();
		}, SyncEngine.PENDING_MOVE_SWEEP_MS);
	}

	/** A folder op left the queue (ack, or refusal / give-up after its
	 *  per-file fallback): the clearing event for what it held. The fences
	 *  under `to` start their TTL backstop now (O(fences), once per op), and
	 *  the queued replays it held (holdsRestReplay) are sent. `acked`: the ack
	 *  counts as each moved note's echo, so only the paths a note LEFT stay
	 *  rejected and a peer's post-op move of a child applies by seq (delta
	 *  review MEDIUM-1 on #689). Not after a fallback: its per-file renames
	 *  set fresh fences that must wait for their own echo. */
	private onFolderOpLeft(to: string, acked: boolean): void {
		const now = this.time.now();
		// Publish the claims the op held back (SyncStore.holdsCommit).
		this.noteIdMap?.flushNow?.();
		for (const pending of this.pendingLocalMoves.values()) {
			if (!pending.path.startsWith(`${to}/`)) continue;
			pending.at = now;
			if (acked) pending.echoed = true;
		}
		if (this.pendingLocalMoves.size > 0) this.scheduleMoveSweep();
		// Release the creates it held (createWaitsForFolderOp): re-enqueueing
		// makes them due now instead of after the queue's max backoff.
		// ponytail: walks the id map, O(vault) once per op like descendantMoves.
		for (const [p, id] of Object.entries(this.noteIdMap?.toJSON() ?? {})) {
			if (p.startsWith(`${to}/`) && this.crdtHasPendingOp?.(id)) {
				this.crdtEnqueue?.({ kind: "create", docId: id, path: p });
			}
		}
		if (!this.offline && this.queue.size > 0) {
			void this.flushQueue().catch((e: unknown) => {
				rlog().warn("queue", `flush after folder op failed: ${errMsg(e)}`);
			});
		}
	}

	/** Is the move that set a fence still waiting to leave this device: the
	 *  note's own queued relocation, or the pending folder op that moved it?
	 *  While it is, the fence's TTL is held at "now"; the op leaving the queue
	 *  (ack, refusal, give-up) is what starts the backstop. */
	private moveStillQueued(id: string, path: string): boolean {
		return this.crdtHasPendingOp?.(id) === true || this.folderOps.coversTarget(path);
	}

	/** The rename's push was refused or failed and nothing is queued to retry
	 *  it: the server keeps the old path, so stop fencing it. */
	private dropPendingLocalMove(newPath: string): void {
		const id = this.noteIdMap?.get(normalizePath(newPath));
		if (id && !this.crdtHasPendingOp?.(id)) this.pendingLocalMoves.delete(id);
	}

	/** Where this session's unconfirmed rename put note `id`, when the id map
	 *  lost that: on a rejoin the shared index can hand it a path the note LEFT
	 *  (`mapped`), and following that renamed the user's file back (#825).
	 *  Null when the map names any other path (another device moved the note on)
	 *  or when the renamed path is no longer this note's. */
	private renamedHere(id: string, mapped: string | null): string | null {
		const move = this.pendingLocalMoves.get(id);
		if (!move || !this.syncState.has(move.path)) return null;
		if (mapped !== null && !move.from.has(normalizePath(mapped))) return null;
		return this.heldByAnother(move.path, id) ? null : move.path;
	}

	/** The path of note `id` here, also while the shared index names one it left. */
	private livePathOf(id: string): string | null {
		const mapped = this.noteIdMap?.pathForId(id) ?? null;
		return this.renamedHere(id, mapped) ?? mapped;
	}

	/** Where note `id`'s row is, null when it has none. When another device moved
	 *  the note, the id is at the new path before the file and its row follow, and
	 *  after a restart that can take until the next join: then it is at the path
	 *  the note had here. */
	private rowPathOfId(id: string): string | null {
		const live = this.livePathOf(id);
		if (live === null || this.syncState.has(normalizePath(live))) return live;
		const before = this.noteIdMap?.priorPathsForId(id) ?? [];
		return before.find((p) => this.syncState.has(p) && !this.heldByAnother(p, id)) ?? live;
	}

	/** Did the server ever tell us of note `id`? By any proof on its row: a live
	 *  broadcast without text records no head (#846). */
	private serverNamed(id: string): boolean {
		const path = this.rowPathOfId(id);
		return path !== null && this.hasServerNoteProof(normalizePath(path));
	}

	/** Does the id map give `path` to a note other than `id`? */
	private heldByAnother(path: string, id: string): boolean {
		const holder = this.noteIdMap?.get(normalizePath(path)) ?? null;
		return holder !== null && holder !== id;
	}

	/** Is a server row or broadcast naming `id` at `path` an OLD claim, not a
	 *  move? The id is authoritative; a path is only as fresh as its seq.
	 *
	 *  - This device renamed the note and the server has not confirmed it yet.
	 *    Before the WS echo, any other path is from before the rename (a
	 *    replayed row checkpointed before the rename reached the server, an
	 *    in-flight broadcast). Applying it renamed the user's file BACK, and in
	 *    a folder rename re-minted the moved notes under new ids: duplicates
	 *    (prod pairing run 40251575611, both devices on 1.38.1). The echo has no
	 *    seq, and a replay page fetched before the server applied the rename
	 *    can land after it, so after the echo the paths the note LEFT stay
	 *    rejected (a fresh remote rename elsewhere is not). Only a seq-bearing
	 *    row at the new path confirms the move: seq order puts it after every
	 *    row that predates the rename.
	 *  - Otherwise the per-path seq fence (crdt-catchup-backfill-revert-and-seq-
	 *    fence.md): a row BELOW the seq this device holds for the note is
	 *    history. Strict: live updates carry the note's current seq, so a real
	 *    rename row usually EQUALS the mark, and an equal seq at a different
	 *    path is that rename. (Equal seq at the same path is not a claim at all.) */
	private isStalePathClaim(id: string, path: string, seq?: number): boolean {
		const target = normalizePath(path);
		const pending = this.pendingLocalMoves.get(id);
		if (pending !== undefined) {
			const now = this.time.now();
			// Still queued (offline): the TTL counts from when the rename leaves.
			if (this.moveStillQueued(id, pending.path)) pending.at = now;
			if (now - pending.at > SyncEngine.PENDING_MOVE_TTL_MS) {
				this.pendingLocalMoves.delete(id);
			} else if (pending.path === target) {
				if (Number.isInteger(seq)) this.pendingLocalMoves.delete(id);
				else pending.echoed = true;
				return false;
			} else if (!pending.echoed) {
				return true;
			} else if (pending.from.has(target)) {
				// A replay row (seq) naming a path the note left may predate the
				// rename. A stream event is ordered after the echo, so it is a
				// real rename back: stop fencing and let it apply.
				if (Number.isInteger(seq)) return true;
				this.pendingLocalMoves.delete(id);
			}
		}
		const current = this.noteIdMap?.pathForId(id);
		if (!current || normalizePath(current) === target) return false;
		// A pending folder op moved the note from `target`: the server still
		// has it there until the op is acked. Read from the persisted op, so it
		// holds when the per-note fence is gone (a restart, a slow server).
		if (this.folderOps.movedFrom(target, normalizePath(current))) return true;
		if (!Number.isInteger(seq)) return false;
		// A row from before a server folder move away from `target`.
		if (this.predatesFolderMove(target, seq as number)) return true;
		const mark = this.syncState.get(normalizePath(current))?.seq;
		return mark !== undefined && (seq as number) < mark;
	}

	/** The path an inbound row or broadcast for `id` should be applied at: its
	 *  own, or, for a stale claim, wherever the note lives now, so the content
	 *  it carries still converges and the path does not move. */
	private resolvePathClaim(id: string, path: string, seq?: number): string {
		if (!this.isStalePathClaim(id, path, seq)) return path;
		const current = this.livePathOf(id);
		if (!current) return path;
		rlog().anomaly("sync", "stale_path_claim");
		rlog().info(
			"pull",
			`Inbound row names a path the note has left, applied at its current path: ` +
				`${noteRef(path)} -> ${noteRef(current)}`,
		);
		return current;
	}

	/** Id-keyed move: if `id` is already mapped to a DIFFERENT local path than
	 *  `newPath`, the server moved one row (a rename resurrects the same note_id
	 *  at a new path). Neither delivery channel is guaranteed to carry a delete
	 *  for the old path — the seq-ordered pull feed collapses the move into a
	 *  single upsert, and a realtime delete broadcast can be missed/reordered —
	 *  so relocate the old file ourselves or it lingers as a duplicate.
	 *
	 *  Re-keys the map (id stable, path moves) BEFORE trashing the old file, so
	 *  the vault delete event handleDelete fires resolves get(priorPath) to null:
	 *  it tears down NOTHING (crdtNoteId null), leaving the CRDT room for `id`
	 *  intact — only the path moved, not the id/room (mirrors handleRename's
	 *  "a rename must not tear down the CRDT doc"). No-ops when the id is unknown
	 *  or already at newPath, so callers can invoke it unconditionally.
	 *
	 *  Materializes the new path directly from the OLD file's on-disk content
	 *  (round 2, e2e test_10 mechanism a): a rename carries no content change,
	 *  so relying solely on the CRDT handshake (`materializeRelocated`'s
	 *  `isSynced` gate) to backfill the new path races a fresh-boot receiver
	 *  whose STEP2 hasn't landed yet this session — the gate declines and
	 *  nothing ever retries (received=yes, materialized=no). The old file's
	 *  bytes are already real, trustworthy content (this device had it on disk
	 *  before the rename); read + flush them to the new path here, independent
	 *  of CRDT session state. No-ops (falls through to the isSynced-gated
	 *  backstop) when there is no old file locally to read from.
	 *
	 *  STALE-EVENT GUARD (round 2, e2e test_34 mechanism, live-repro'd
	 *  2026-07-08): the WS channel is explicitly unordered (see class doc), so
	 *  a duplicate/reordered upsert can carry an id's PRIOR path after this
	 *  device already applied a more current relocation for that id this
	 *  session. Without a staleness check, the precondition above ("mapped to
	 *  a DIFFERENT path than event.path") is satisfied in EITHER direction —
	 *  the stale event reads as a second, backward relocation: re-keys the map
	 *  back, trashes the just-materialized new-path file, and (via the
	 *  disk-content fix above) recreates the old path from it. Observed live:
	 *  the old path was perpetually resurrected every few seconds. `eventTs`
	 *  (the WS broadcast's `updated_at`, or the pull feed's `updated_at` —
	 *  both server clock, normalized to epoch ms via Date.parse) is tracked
	 *  per note_id; an event no NEWER than the last one already applied for
	 *  this id is ignored outright — `<=`, not strict `<`:
	 *  the pull feed's `updated_at` is only seconds-precision on the wire, so
	 *  two genuinely different relocations for the same id within one second
	 *  can tie exactly. A tie can't be proven newer, so it must not win. */
	/** Vault-scoped: note_ids are unique only WITHIN a vault (review MINOR-6), so
	 *  a relocation timestamp from the OLD vault must not stale-gate an unrelated
	 *  note that reuses the same id in the new one. */
	private lastRelocationTs = this.track(["vault", "destroy"], new Map<string, number>());

	/** True when a file at `path` holds more than whitespace. An unreadable one
	 *  answers false: the caller then writes the note there, and losing the body
	 *  is the worse failure. */
	private async holdsContent(path: string): Promise<boolean> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return false;
		try {
			return (await this.app.vault.cachedRead(file)).trim() !== "";
		} catch {
			return false;
		}
	}

	private moveIfIdRelocated(id: string, newPath: string, eventTs?: number): Promise<string> {
		const path = normalizePath(newPath);
		return this.moves.run(path, id, async () => {
			// Every inbound row comes through here. A deleted note's file that is
			// still on its way at `path` would read as this note's.
			await this.arrivals.others(path, id);
			return this.moveToNewPath(id, newPath, eventTs);
		});
	}

	/** A delete of `id` at `path`: its move to there ends first. Before that the note
	 *  is still at its old path, and the delete reads as that rename's old leg. False
	 *  when the vault was switched meanwhile. */
	private async moveEnded(path: string, id: string | null | undefined): Promise<boolean> {
		const switched = this.vaultFence();
		await this.moves.own(normalizePath(path), id);
		return !switched();
	}

	private async moveToNewPath(id: string, newPath: string, eventTs?: number): Promise<string> {
		// A refused server path is not followed: the note stays where it is.
		// Checked before any re-key, since the rename below would be refused
		// and its copy fallback would trash the old file with nothing written.
		if (this.refusesInboundFile(normalizePath(newPath))) return newPath;
		// Both authoritative upsert paths (the WS broadcast and the pull feed)
		// funnel through here, and this runs BEFORE the early return below on
		// purpose: when the delete leg was processed first it already released the
		// id's mapping, so `priorPath` is null and there is no "move" left to make
		// — but the tombstone that leg left behind is still muting the live note.
		this.clearTombstoneOnRelocation(id, newPath);
		const priorPath = this.noteIdMap?.pathForId(id) ?? null;
		if (!priorPath || normalizePath(priorPath) === normalizePath(newPath)) {
			// Confirming the path dates it too: an older event for a name the note
			// only passed through must read as stale.
			if (
				priorPath &&
				eventTs !== undefined &&
				eventTs > (this.lastRelocationTs.get(id) ?? 0)
			)
				this.lastRelocationTs.set(id, eventTs);
			// RENAME TRACE (2/3). This return decides move-vs-recreate for every
			// inbound relocation and was silent, so a vault where it fires EVERY
			// time looked identical to one where renames work.
			//
			// Two causes, different fixes:
			//   "map already at target" -- the map believes the note is already
			//     there. Harmless only if the FILE moved too; the map and the disk
			//     are different things and only `sourceOnDisk` distinguishes them.
			//   "no prior path"        -- no record of where the note lived, so
			//     there is nothing to move from.
			// Locals avoid the word "path": the redaction gate rejects any rlog
			// interpolation naming one, since `event.msg` is not scrubbed.
			const why = priorPath ? "map already at target" : "no prior";
			const targetOnDisk = !!this.app.vault.getAbstractFileByPath?.(normalizePath(newPath));
			const sourceOnDisk = priorPath
				? !!this.app.vault.getAbstractFileByPath?.(normalizePath(priorPath))
				: false;
			// Map at target AND file at target is the converged case: the pull feed
			// echoing this device's own create back. It is every note on a first
			// sync (9,848 lines from one prod upload, 2026-10-17), so only the
			// cases that can mean a stranded rename are traced.
			if (priorPath && targetOnDisk) return newPath;
			rlog().diag(
				"pull",
				`rename-trace 2/3 SKIPPED (${why}) id=${id} from=${noteRef(priorPath)} ` +
					`to=${noteRef(newPath)} sourceOnDisk=${sourceOnDisk} targetOnDisk=${targetOnDisk}`,
			);
			return newPath;
		}
		rlog().info(
			"pull",
			`rename-trace 2/3 PROCEEDING id=${id} from=${noteRef(priorPath)} to=${noteRef(newPath)}`,
		);
		if (eventTs !== undefined) {
			const lastTs = this.lastRelocationTs.get(id);
			// STRICT `<` (e2e test_34): the backend gives a whole folder-rename op ONE
			// shared seq/ts, so sibling events (old-leg delete relocation + the id-keyed
			// move + the new-path upsert) collide on ts. A `<=` guard dropped the move
			// that advances canonical to the new path when a same-ts sibling had already
			// stamped lastRelocationTs, so canonical stayed OLD and the new-path upsert
			// was then rejected (received=yes materialized=no). `<` lets an equal-ts move
			// that has NOT yet applied proceed; a genuine duplicate is still a no-op via
			// the `priorPath === newPath` early-return above, so idempotency holds.
			if (lastTs !== undefined && eventTs < lastTs) {
				rlog().info(
					"pull",
					`Id-keyed move IGNORED (stale event ts=${eventTs} < last-applied ts=${lastTs}): ` +
						`${id} -> ${noteRef(newPath)}`,
				);
				return priorPath;
			}
			this.lastRelocationTs.set(id, eventTs);
		}
		// DESTRUCTIVE-OP GUARD (2026-07-07 cross-file data-loss incident): the
		// local map can be CROSS-WIRED — `id` pointing at a path that really
		// belongs to a DIFFERENT live note. Trusting it here trashed an unrelated
		// file. Verify against the server manifest before anything irreversible:
		//  - priorPath owned by ANOTHER id  -> cross-wire. Rebind `id` to its real
		//    path and leave the stranger's file/caches alone.
		//  - ownership unknowable (no manifest / fetch failed) -> rebind the map
		//    but SKIP the trash: a lingering duplicate is recoverable, a wrong
		//    trash is not. The next reconcile/pull converges it.
		//  - priorPath absent, or owned by this same id (stale snapshot mid-
		//    rename) -> genuine relocation, proceed as before.
		// `id` and `priorPath` were read from the vault current BEFORE this await.
		// After a switch, even the refuse branch would act on the new vault: it
		// binds the old id there and queues priorPath for the new vault's orphan
		// sweep, which trashes the same-named local file if that vault's manifest
		// lacks it. A switch mid-read drops the whole move; the callers check
		// their own fence too, or they bind the old id right after this returns.
		const switched = this.vaultFence();
		const owner = await this.manifestOwnerOf(normalizePath(priorPath));
		if (switched()) return newPath;
		if (owner !== null && owner !== id) {
			rlog().warn(
				"pull",
				`Id-keyed move REFUSED (${owner === undefined ? "ownership unknown" : "cross-wire"}): ` +
					`${noteRef(priorPath)} not confirmed as ${id}'s old path — rebinding to ${noteRef(newPath)}, no trash`,
			);
			// set() keeps the map a bijection: it evicts priorPath->id without
			// touching priorPath's file, syncState, or baseStore (they belong to
			// whatever note actually lives there).
			this.noteIdMap?.set(newPath, id);
			// If this refusal was wrong (it WAS a genuine rename), the old file
			// is now a duplicate no id references — queue it for the orphan
			// sweep, which re-judges against a fresh manifest on reconcile.
			this.pendingOrphanSweep.add(normalizePath(priorPath));
			return newPath;
		}
		// A write that began under the old path reads its row there, and would put
		// older text into the moved file: let it end first.
		await this.crdt?.flushSettled?.(id);
		if (switched()) return newPath;
		const at = this.noteIdMap?.pathForId(id);
		if (at !== priorPath) return at ?? newPath;
		// What this device last synced at the old path. The moves below drop it
		// when the new path already has a row or base of its own.
		const synced = {
			text: this.baseStore?.get(normalizePath(priorPath))?.content,
			hash: this.isUnconfirmed(normalizePath(priorPath), id)
				? undefined
				: this.syncState.get(normalizePath(priorPath))?.hash,
		};
		this.noteIdMap?.rename(priorPath, newPath);
		// Carry the merge base WITH the note, exactly as the local rename leg does
		// (`handleRename` → `baseStore.rename` + `dropPath(dropBase: false)`).
		//
		// This used to drop the base outright, on the reasoning that "no diverged
		// base survives the move". But a relocation moves a path and changes no
		// content, so the base is not diverged — it is the note's common ancestor
		// under a stale key. Deleting it leaves the note with NO ancestor, and a
		// 3-way merge with nothing to merge against reads every later edit as a
		// divergence and writes a keep-both conflict copy. Repeatedly, because
		// nothing re-establishes the base until a reload does a full pull.
		//
		// Found in real use: a rename performed in the WEB app reached Obsidian,
		// then "typing stopped syncing" and conflict files kept appearing.
		// Reloading Obsidian fixed it — which is what proves the lost state was
		// local and the server was fine all along.
		this.baseStore?.rename(normalizePath(priorPath), normalizePath(newPath));
		// The sync-state row moves WITH the note for the same reason the base
		// does (see renamePath): the old key still goes away, so a later create
		// there isn't echo-suppressed, but the evidence is not destroyed.
		this.renamePath(normalizePath(priorPath), normalizePath(newPath), "remote");
		await this.moveFileAfterNote(id, priorPath, newPath, synced, switched);
		return this.noteIdMap?.pathForId(id) ?? newPath;
	}

	/** The file's half of `moveIfIdRelocated`: the id and the row are at the new
	 *  path. It takes a while, and the note can be renamed again meanwhile. Who does
	 *  that finds no file to move yet, so this one follows the note to the end. */
	private async moveFileAfterNote(
		id: string,
		priorPath: string,
		newPath: string,
		synced: { text?: string; hash?: number },
		switched: () => boolean,
	): Promise<void> {
		// normalizePath for the vault lookup (map keys arrive normalized from the
		// server feed, but a non-normalized key would silently miss the trash and
		// leave the duplicate this fix exists to remove). rename() above keeps the
		// RAW priorPath — it must match the byPath key exactly to re-key the id.
		const oldFile = this.app.vault.getFileByPath(normalizePath(priorPath));

		// A remote rename is a RENAME. Ask Obsidian to move the file, so the file
		// keeps its identity: open editors follow it, undo history survives, the
		// graph re-points, and no delete/create pair is fabricated. Everything
		// below this is the fallback for when a true rename cannot apply.
		//
		// This path used to be read-old + trash-old + create-new unconditionally,
		// which Obsidian cannot distinguish from "the user deleted a note and made
		// a different one". That produced two user-visible bugs — a trashed open
		// file yanked the editor to an unrelated note, and the merge base was
		// destroyed so every later edit became a conflict copy.
		//
		// `vault.rename`, NOT `fileManager.renameFile`: the latter also rewrites
		// `[[links]]` in other notes, and for a remote-origin rename the SERVER
		// already did that (`genesis_relocate_live` enqueues the rewrite for
		// non-obsidian origins). Rewriting again here would break the
		// exactly-one-rewriter invariant and double-apply.
		let from = normalizePath(priorPath);
		let to = normalizePath(newPath);
		const gone = this.goneSinceNow(id);
		const noteAt = () => normalizePath(this.noteIdMap?.pathForId(id) ?? to);
		while (oldFile && !this.app.vault.getAbstractFileByPath(to)) {
			const target = to;
			try {
				const parent = parentFolder(to);
				if (parent) await this.ensureFolder(parent);
				if (switched()) return;
				// Both paths: Obsidian's rename event carries old and new, and the
				// guard in `handleRename` keys off the OLD one. Marked before the
				// call because the event can dispatch synchronously inside it.
				this.files.mark(from, "remotelyRenamed", ECHO_COOLDOWN_MS);
				this.files.mark(to, "remotelyRenamed", ECHO_COOLDOWN_MS);
				this.assertInboundPath(to, "file");
				await this.renameInVault(oldFile, from, to);
				rlog().info(
					"pull",
					`Id-keyed move (true rename): ${noteRef(from)} -> ${noteRef(to)} (id=${id})`,
				);
				// The per-note half of a server folder move: remove the folder it
				// emptied (removeEmptyFolders keeps user-intended empty folders).
				await this.tidyLeftFolders(from);
				if (switched()) return;
				if (gone()) {
					// The delete found no file at `to` yet. Text the row did not have is
					// an edit nobody asked about: it goes to a copy.
					const text = await this.app.vault.read(oldFile);
					const known = synced.hash !== undefined && fnv1a(text) === synced.hash;
					await this.takeAwayLate(oldFile, id, known ? text : "");
					return;
				}
				// Renamed again meanwhile: the file is where the note was. Left there it
				// has no row, and an edit in it would pass for synced text (#868).
				const next = noteAt();
				if (next === to || normalizePath(oldFile.path) !== to) return;
				if (this.refusesInboundFile(next)) return;
				from = to;
				to = next;
			} catch (e) {
				// Destination appeared underneath us, a permission error, whatever —
				// clear the echo markers so a LATER genuine user rename of either
				// path is not swallowed, then fall through to the copy/trash path.
				this.files.clearMarker(from, "remotelyRenamed");
				this.files.clearMarker(to, "remotelyRenamed");
				if (switched()) return;
				// Moved by someone else meanwhile: not at its old path, not ours.
				if (normalizePath(oldFile.path) !== from) return;
				// Renamed again meanwhile, and the folder it was to go to can be gone
				// with that (#868). Whoever renamed it found no file at `to`, so the
				// file is still ours to bring to where the note is now.
				const next = noteAt();
				const outcome = next === to ? "falling back to copy+trash" : "the note moved on";
				rlog().warn(
					"pull",
					`True rename failed, ${outcome}: ${noteRef(from)} -> ${noteRef(to)} — ${errMsg(e, [from, to])}`,
				);
				// Renamed back: the file is where it belongs. Or nowhere it may go.
				if (next === from || this.refusesInboundFile(next)) return;
				if (next === to) break;
				to = next;
			} finally {
				// Moved, or trashed below. Renamed again meanwhile: still on its way.
				// Moved by the user: theirs until the rename event has been handled.
				const ours = [from, target].includes(normalizePath(oldFile.path));
				if (ours && noteAt() === target) this.followingFiles.delete(id);
			}
		}

		// FALLBACK. Reached when the destination is already occupied (a concurrent
		// flush won the race) or the rename above threw. Obsidian never learns the
		// two files are one note here, so the leaf redirect below is still needed.
		// Captured BEFORE the trash — afterwards Obsidian's own delete-fallback has
		// usually already moved the leaf off oldFile.
		const leavesToRedirect: WorkspaceLeaf[] = oldFile
			? this.app.workspace
					.getLeavesOfType("markdown")
					.filter(
						(leaf) => leaf.view instanceof MarkdownView && leaf.view.file === oldFile,
					)
			: [];
		if (oldFile) {
			// MID-FLIGHT VANISH GUARD (round 4, e2e test_10 CI run 28915097812):
			// the old file can be trashed CONCURRENTLY while this function is
			// suspended on the manifest await above — the rename's own delete
			// tombstone, deferred to a pull, races these file ops. A rejection
			// here must not escape: handleStreamEvent's hoisted call is outside
			// its try/catch, so an escape kills the ENTIRE upsert — no relocation,
			// no CRDT-branch materialize, no file, silently (received=yes
			// materialized=no). Degrade instead: a failed trash means the
			// tombstone already removed the file (the outcome the trash wanted) —
			// still flush the content we read; a failed read means no local
			// content — fall through to the caller's isSynced-gated
			// materializeRelocated backstop.
			const note = { path: to, noteId: id, synced };
			const redirectLeaves = () => {
				const newFile = this.app.vault.getAbstractFileByPath(note.path);
				if (!(newFile instanceof TFile)) return;
				for (const leaf of leavesToRedirect) void leaf.openFile(newFile);
			};
			try {
				// The note already has its text at the new path, so the old file's
				// is not flushed there: an edit that never synced is only here
				// (#840).
				if (await this.holdsContent(note.path)) {
					const gone = await this.putAwayOldCopy(from, oldFile, note, switched, (text) =>
						this.trashKeeping(oldFile, text, note.path, switched),
					);
					if (switched()) return;
					rlog().info(
						"pull",
						`Id-keyed move: ${noteRef(newPath)} already holds content, old file ${gone ? "trashed" : "kept"}: ${noteRef(priorPath)} (id=${id})`,
					);
					if (gone) redirectLeaves();
					return;
				}
				// Its text is safe first, and only then is the file trashed: the
				// copy can fail, and a save can land in between (#868). Before the
				// flush, which can write the doc's own text instead of this one, or
				// record this one as synced though the server never got it.
				let content: string | undefined;
				const away = await this.putAwayOldCopy(from, oldFile, note, switched, (text) => {
					content = text;
					return this.trashKeeping(oldFile, text, note.path, switched);
				});
				if (switched()) return;
				if (gone()) return; // deleted meanwhile: no file to make anew
				if (content === undefined) {
					if (away) throw new Error("the old file is gone");
					return; // not kept anywhere else: it stays, as a stuck move
				}
				// CREATE-ONLY GUARD (final review CRITICAL-1): the cachedRead/
				// trashFile awaits above are a suspend window. flushFromCrdt's
				// modify-if-exists semantics would overwrite content a CONCURRENT
				// doc-triggered flush already wrote to newPath during that window
				// with these old-file bytes, which are never newer. Re-check right
				// before flushing — mirrors materializeRelocated's own exists check.
				//
				// NARROWED to "already holds CONTENT" (e2e test_34, 0-byte clobber).
				// The guard's premise is that an existing newPath means a concurrent
				// flush already wrote a BETTER body. That is false when the concurrent
				// flush wrote an EMPTY one: CRDT discovery calls
				// flushFromCrdt(newPath, content) for a note this device has never had
				// on disk, and flushFromCrdt's own content-loss guard is gated on
				// `file instanceof TFile` — so on its CREATE branch an empty body is
				// written with no guard at all. A bare exists() check then made THIS
				// path discard the only copy of the real body, leaving B with a 0-byte
				// note forever (wait_for_delivery's non-empty guard never satisfies →
				// 120s timeout, 5 of 7 red nights).
				//
				// "Exists" is not "has content". Yielding to a non-empty target keeps
				// the original protection intact.
				const existingAtNew = this.app.vault.getAbstractFileByPath(note.path);
				if (existingAtNew && !(existingAtNew instanceof TFile)) {
					// A folder squatting the note path: not ours to overwrite, and
					// flushFromCrdt would fail on it. Same skip as before.
					rlog().info(
						"pull",
						`Id-keyed move: skipping disk flush for ${noteRef(note.path)} — a non-file already occupies the path`,
					);
				} else if (await this.holdsContent(note.path)) {
					rlog().info(
						"pull",
						`Id-keyed move: skipping stale disk flush for ${noteRef(note.path)} — already holds content (a concurrent flush won the race)`,
					);
				} else {
					await this.flushFromCrdt(note.path, content);
				}
				rlog().info(
					"pull",
					`Id-keyed move: ${noteRef(from)} -> ${noteRef(note.path)} (id=${id})`,
				);
				// Point any leaf the trash just orphaned at the note's new home. The
				// leaf reference was captured before the trash on purpose (see
				// above) — re-deriving "which leaf was on oldFile" here would find
				// nothing, because Obsidian has typically already reassigned it.
				redirectLeaves();
			} catch (e) {
				rlog().warn(
					"pull",
					`Id-keyed move file ops failed (old file vanished mid-flight?): ${noteRef(from)} -> ${noteRef(note.path)} — ${errMsg(e, [from, note.path])}`,
				);
				// No disk content to flush here, and the caller's isSynced-gated
				// materializeRelocated backstop may ALSO decline (fresh-boot
				// receiver, STEP2 not landed yet) — leaving the note invisible on
				// this device until the next scheduled poll, up to 5 minutes
				// (final review MINOR-7). Kick an immediate op-log catch-up so
				// that window is one replay instead — the missed op carries the
				// relocated note's content.
				void this.catchupViaSeqReplay();
			}
		}
	}

	/** Apply one merged cursor-feed entry. Attachments route to their own
	 *  primitive; note entries are reshaped into a `SyncOp` and applied through
	 *  the single `applyOp` path (Phase C). The feed's `type` is stripped. */
	async applySyncChange(c: SyncChange): Promise<boolean> {
		if (c.type === "attachment") {
			const ac: AttachmentChange = {
				path: c.path,
				mime_type: c.mime_type,
				size_bytes: c.size_bytes,
				mtime: c.mtime,
				updated_at: c.updated_at,
				deleted: c.deleted,
				...(c.content_hash ? { content_hash: c.content_hash } : {}),
			};
			// The row's seq rides beside the change, not in it: it only fences a
			// tombstone (`serverTombstones`).
			return this.applyAttachmentChange(ac, undefined, undefined, c.seq);
		}
		return this.applyOp({
			kind: c.deleted ? "delete" : "upsert",
			id: c.id,
			path: c.path,
			seq: c.seq,
			title: c.title,
			content: c.content,
			content_hash: c.content_hash,
			folder: c.folder,
			tags: c.tags,
			mtime: c.mtime,
			updated_at: c.updated_at,
			version: c.version,
			parse_status: c.parse_status,
			parse_reason: c.parse_reason,
		});
	}

	/** Per note, the newest seq at which the feed had it alive this session. Its
	 *  sync row can be behind: it follows the file's write, and a move meanwhile
	 *  can leave it at the older one. */
	private readonly feedSeq = this.track(["vault", "destroy"], new Map<string, number>());

	/** THE single deterministic apply for markdown sync (Phase C). Every op —
	 *  live fan-out or catch-up replay — converges through here, dispatched by
	 *  `kind`. Owns id learning/retirement and id-keyed relocation; delegates the
	 *  materialize/merge/tombstone/resurrection logic to the shared `applyChange`
	 *  core. Attachments are NOT ops (they stay on the binary channel). */
	async applyOp(op: SyncOp): Promise<boolean> {
		if (op.kind === "upsert" && op.seq !== undefined)
			this.feedSeq.set(op.id, Math.max(op.seq, this.feedSeq.get(op.id) ?? 0));
		// Folder-marker rows leak into the op feed with a null path (markers carry
		// no path_ciphertext server-side). They are unappliable client-side and
		// previously THREW inside applyChange's shouldIgnore (`null.startsWith`),
		// landing an rlog error ("Skipped note null"). Skip them quietly.
		if (!op.path) return false;
		// The op is the vault's that is active now (both callers check their own
		// fence before handing it over); the relocation below awaits a manifest.
		const switched = this.vaultFence();
		// A note THIS device just deleted must not be resurrected by a stale
		// UPSERT replayed before the server's tombstone lands in the feed
		// (delete-wins window, backend #970). Two guards, keyed differently — the
		// same pair the retired catchupViaSocket loop held: recentlyDeleted (by
		// note_id, ~60s TTL) covers a delete already SENT/dequeued; hasPendingDelete
		// (by path) covers one still sitting in the offline queue (a fromZero replay
		// can deliver the stale upsert while the delete is unsent and the id's TTL
		// has lapsed). A tombstone op for the same id still falls through and applies
		// (idempotent delete), so convergence isn't blocked.
		if (
			op.kind === "upsert" &&
			(this.isLocallyDeleted(op.id) ||
				this.queue.hasPendingEvidencedDelete(
					normalizePath(op.path),
					this.settings.vaultId ?? undefined,
				))
		) {
			rlog().info("crdt", `op-replay skip (recent/pending local delete): ${op.id}`);
			return false;
		}
		// note_id-keyed CRDT rework: learn this note's stable id from the op. A
		// tombstone clears the mapping instead of recording it: a note later
		// recreated at the same path is a NEW note server-side and must mint a
		// fresh id, not resurrect the deleted one's — mirrors the CRDT doc
		// teardown-on-delete rationale elsewhere in this file (no ghost lineage
		// across a delete). The clear is DEFERRED to after applyChange (below):
		// its delete branch needs the path→id mapping to classify the note as
		// CRDT-managed and tear its room down, so retiring the id here would blind it.
		// A TOMBSTONED id (deleted here or by the server) comes back only through
		// the seq fence, and the fence also guards the disk write below: a
		// replayed pre-delete upsert used to re-materialize the stale body even
		// though the doc stayed dead. The clearing event is a sequenced row NEWER
		// than the delete: a restore (safer delete, Engram#2233) keeps the id.
		// See docs/context/crdt-tombstone-seq-fence.md. Optional calls: partial
		// registry doubles in tests lack them.
		// A delete op for an id already tombstoned (its file is gone, so
		// applyChange's teardown will not run) still teaches the real delete seq.
		if (op.kind === "delete" && !(await this.moveEnded(op.path, op.id))) return false;
		if (op.kind === "delete" && op.seq !== undefined) this.crdt?.raiseFence?.(op.id, op.seq);
		const deletedAt = op.kind === "upsert" ? this.crdt?.deletedAtSeq?.(op.id) : undefined;
		if (deletedAt !== undefined) {
			// Our own delete still waits in the CRDT op queue (offline, or the
			// topic is down): the id is dead whatever the feed says, however long
			// ago recentlyDeleted lapsed.
			if (this.crdtHasPendingDelete?.(op.id)) {
				rlog().info("crdt", `op skip (own delete still queued): ${op.id}`);
				return false;
			}
			// A live broadcast carries no seq, so it cannot tell a restore from a
			// late pre-delete upsert. Let the seq replay deliver the row instead.
			if (op.seq === undefined) {
				rlog().info(
					"crdt",
					`op skip (unsequenced upsert for deleted id, seq heal): ${op.id}`,
				);
				this.scheduleSeqHeal();
				return false;
			}
			// The other leg of a rename (a different path, seq >= fence) revives.
			// A same-path row needs a strictly newer seq.
			const renameLeg = this.clearTombstoneOnRelocation(op.id, op.path, op.seq);
			if (!renameLeg) {
				if (op.seq <= deletedAt) {
					rlog().info(
						"crdt",
						`op skip (seq ${op.seq} <= delete fence ${deletedAt}): ${op.id}`,
					);
					return false;
				}
				this.crdt?.revive(op.id, op.seq);
			}
		}
		if (op.kind === "upsert") {
			// Id-keyed move: the server sends a note's stable id at a NEW path, but
			// this device still holds that id at a DIFFERENT local path. A rename
			// moves one row server-side (delete old + resurrect at new, same id), so
			// the seq-ordered op feed carries only the upsert at the new path — never
			// a separate delete for the old one. Relocate the old file so it isn't
			// orphaned as a duplicate (e2e test_10). See moveIfIdRelocated.
			// eventTs (final review IMPORTANT-2): without this, a pull-applied
			// relocation never recorded lastRelocationTs for the id, so a LATER
			// stale/reordered WS broadcast carrying the pre-rename path found no
			// timestamp to compare against and relocated backward (cross-channel
			// ping-pong). op.updated_at is an ISO-8601 string (seconds precision on
			// the wire); normalize to the same epoch-ms basis moveIfIdRelocated's
			// WS callers already use (event.timestamp, epoch ms) via Date.parse.
			// An unparseable value degrades to "no timestamp" (undefined) rather
			// than NaN, which would poison every future comparison for this id
			// (NaN is never < anything, so the guard would silently stop
			// protecting it for the rest of the session).
			const claimed = this.resolvePathClaim(op.id, op.path, op.seq);
			if (claimed !== op.path) {
				op = { ...op, path: claimed };
			} else {
				const relocationTs = Date.parse(op.updated_at ?? "");
				// Renamed again while its file moved: this row's path is the old one.
				const at = await this.moveIfIdRelocated(
					op.id,
					op.path,
					Number.isNaN(relocationTs) ? undefined : relocationTs,
				);
				if (switched()) return false;
				if (at !== op.path) op = { ...op, path: at };
			}
			this.noteIdMap?.set(op.path, op.id);
			// Learned from the server's own feed — it unquestionably has a note
			// row for this id, so future edits may route through CRDT (see
			// confirmedNoteIds doc comment). A tombstone deliberately does NOT
			// un-confirm: the id itself is retired (a recreate mints a fresh one),
			// so there's nothing to revoke.
			this.confirmNoteId(op.id);
			// A note degraded on ANOTHER device surfaces here too: read parse status
			// off the op before the NoteChange mapping erases it (that shape is also
			// fed by the legacy GET /notes/changes, which never had these fields).
			// Deleted entries skip this (a tombstone has no parse status). Ignored
			// paths skip it too: applyChange below drops them, so a Sync Center card
			// for an ignored note would be misleading (review minor #5).
			if (!this.shouldIgnore(op.path)) {
				this.recordParseStatus(op.path, "note", op.parse_status, op.parse_reason);
			}
		}
		const nc: NoteChange = {
			path: op.path,
			title: op.title,
			content: op.content,
			content_hash: op.content_hash,
			folder: op.folder,
			tags: op.tags,
			// applyChange reads neither field; sentinels only satisfy the shape.
			mtime: op.mtime ?? 0,
			updated_at: op.updated_at ?? "",
			deleted: op.kind === "delete",
			version: op.version,
			seq: op.seq,
			...(op.kind === "delete" && op.id ? { note_id: op.id } : {}),
		};
		const applied = await this.applyChange(nc);
		// Retire the id now that applyChange has consumed the mapping (see the
		// deferral note above). Idempotent with applyChange's own md teardown.
		if (op.kind === "delete") this.noteIdMap?.forgetRemoteDelete(op.path, op.id ?? null);
		if (deletedAt !== undefined) {
			const normalized = normalizePath(op.path);
			if (!applied && !this.isCanvasPath(normalized)) {
				// Nothing landed: put the tombstone back. (Canvas reports false by
				// design; it converges over the room applyChange just enrolled.)
				await this.crdt?.removeDoc(op.id, deletedAt);
			} else if (applied) {
				this.loadRevivedDoc(op.id, normalized);
			}
		}
		return applied;
	}

	/** Report what one manifest delete pass trashed (`ids`: the note id, null for
	 *  a file without one). The count ships from every device, diagnostics off
	 *  included; the ids only with diagnostics on. Never a path. As `info` this
	 *  never reached Loki, so a pass that trashed a user's only copies was
	 *  invisible. */
	private reportManifestTrash(ids: (string | null)[]): void {
		if (ids.length === 0) return;
		const noteIds = ids.filter((id) => id !== null);
		rlog().anomaly("sync", "manifest_trash", { files: ids.length, notes: noteIds.length });
		if (noteIds.length === 0) return;
		const shown = noteIds.slice(0, MANIFEST_TRASH_IDS_LOGGED).join(",");
		rlog().warn("pull", `Reconcile: trashed as server-deleted | note_ids=${shown}`);
	}

	/** Manifest-diff reconcile: trash files the server deleted while we were
	 *  away (in baseline, absent from the manifest) and drop their baseline, then
	 *  seed markers for folders the server can't derive (empty / non-syncable
	 *  only). Does NOT pull content and does NOT push — content arrives via the
	 *  seq-replay catch-up, and offline-created (never-synced) files push via
	 *  pushModifiedFiles.
	 *
	 *  A manifest snapshot is the ONLY way to catch a server-delete once the
	 *  op-log has GC'd the tombstone — a replay-from-0 cannot see it — so this is
	 *  a standalone step in every catch-up path (fullSync, poll). Idempotent; a
	 *  per-file trash failure is logged, never thrown, and leaves the baseline
	 *  entry intact (clearing it would reclassify the file as offline-created and
	 *  resurrect it on the next push). A null manifest (pre-B1 backend / 404) is
	 *  a no-op. `manifest` may be passed pre-fetched (catchUp shares one across
	 *  its reconcile + live-bound-heal steps); omit it and it fetches its own. */
	private async reconcileFromManifest(
		manifest?: ManifestResponse | null,
		authGenAtFetch?: number,
		rowSeqAtFetch?: number,
		/** Filled with the notes kept for want of proof (`resendUnprovenNotes`). */
		unproven: string[] = [],
	): Promise<void> {
		// #283: capture the identity-swap counter BEFORE the manifest is read so a
		// swap racing the fetch is detectable. When catchUp supplies a pre-fetched
		// manifest it passes the gen it captured before ITS OWN fetch; the
		// self-fetch path below captures it here.
		const authGen = authGenAtFetch ?? this.authGeneration;
		const rowSeq = rowSeqAtFetch ?? this.rowWriteSeq;
		const switched = this.vaultFence();
		const m = manifest === undefined ? await this.api.getManifest() : manifest;
		if (!m) return;

		// A manifest that resolved across an OAuth/identity swap can be a STALE
		// snapshot missing notes the server still holds (a same-vault token
		// refresh, so the vaultId guard can't see it — #283). Trashing those as
		// "server-deleted" is local data loss. Skip only the DESTRUCTIVE pass;
		// seedEmptyFolders below is non-destructive LOCAL→SERVER and stays. A real
		// server-delete still arrives as an op-log tombstone (the primary delete
		// path, unaffected by this skip); only the GC'd-tombstone backstop is
		// deferred, re-running on a later clean catch-up. The skip errs toward
		// KEEPING a note (the opposite of #283) and self-corrects on next server
		// activity, so nothing is lost.
		if (this.authGeneration === authGen) {
			const serverPaths = new Set<string>([
				...m.notes.map((n) => normalizePath(n.path)),
				...m.attachments.map((a) => normalizePath(a.path)),
			]);

			const listed = new Map(m.notes.map((n) => [normalizePath(n.path), n.id]));
			const listedIds = new Set(listed.values());

			const trashed: (string | null)[] = [];

			// Renamed here and still listed at its old path: not deleted. By path,
			// since the shared index can hand the id back to the old path, and no
			// id is then left at the new one to look the rename up by (#825).
			const renamed = new Set<string>();
			for (const id of this.pendingLocalMoves.keys()) {
				const at = this.renamedHere(id, this.noteIdMap?.pathForId(id) ?? null);
				if (at && listedIds.has(id)) renamed.add(at);
			}

			// §F structural pass over local syncable files.
			for (const file of this.app.vault.getFiles()) {
				if (!this.isSyncable(file) || this.shouldIgnore(file.path)) continue;
				const np = normalizePath(file.path);
				if (serverPaths.has(np)) {
					await this.proveFromManifest(file, np, listed.get(np));
					continue; // in manifest → content handled by catch-up
				}
				if (!this.syncState.has(np)) continue; // never synced → pushModifiedFiles handles it
				// Synced AFTER the manifest fetch began (an upload acked while it was
				// in flight): absent because it is newer than the snapshot, not
				// because the server deleted it. Trashing it here deleted 15
				// just-uploaded notes during a prod first sync (2026-10-17). A real
				// delete is caught by the op-log tombstone or the next catch-up.
				if ((this.rowWrittenAt.get(np) ?? 0) > rowSeq) continue;
				// Moved here by a local rename or folder op the server has not
				// confirmed: absent because the server still has it at the old
				// path, not because anyone deleted it.
				if (this.isPendingLocalMoveTarget(np)) continue;
				if (renamed.has(np)) continue;
				// Listed at another path: renamed elsewhere, not deleted. The replay
				// moves the file; trashing it here would leave the note to a second
				// download, and a canvas whose doc is already whole gets none.
				const id = this.noteIdMap?.get(np);
				if (id && isNotePath(np) && listedIds.has(id)) continue;
				// Nothing says the server ever had this note, so its absence is not
				// a delete, and this may be the only copy: keep it.
				if (this.isUnprovenNote(np)) {
					unproven.push(np);
					continue;
				}

				// In baseline but gone from the server → server-deleted while away.
				try {
					const kept = await this.keepUnconfirmedText(
						file,
						id ?? null,
						"manifest delete",
					);
					if (switched()) return;
					if (kept === false) continue;
					await this.trashRemotelyDeleted(file);
					this.dropPath(np);
					trashed.push(id ?? null);
				} catch (e) {
					rlog().error(
						"pull",
						`Reconcile trash failed (retried next run): ${noteRef(file.path)} — ${errMsg(e, file.path)}`,
						e instanceof Error ? e.stack : undefined,
					);
				}
			}
			this.reportManifestTrash(trashed);
		} else {
			rlog().info(
				"pull",
				"Reconcile: skipped delete pass — identity swap raced the manifest fetch (retried next catch-up)",
			);
		}

		// Markers for folders the server can't derive. getFiles() never sees
		// folders, so without this a pre-existing vault's empty folders never
		// reach the server. Best-effort.
		await this.seedEmptyFolders();
	}

	/** Re-converge any LIVE-BOUND note whose server content (per the manifest)
	 *  diverges from our recorded baseline — independent of the seq cursor.
	 *
	 *  The socket seq-replay advances `catchupSeq` past every op it sees
	 *  (monotonic, so a permanently-unappliable op can't stall the feed). A
	 *  live-bound note whose convergence FAILED on a prior catch-up (e.g. a
	 *  background reconnect replay that consumed the edit op before the live
	 *  Y.Doc could take it) is therefore never re-delivered by cursor alone.
	 *  Before the REST purge, fullSync's pull had a SEPARATE cursor from the
	 *  socket replay, so it re-delivered the diverged note and converged it; the
	 *  cursor unification removed that. This restores it: a manifest snapshot
	 *  re-detects the divergence every catch-up and re-fires the STEP1
	 *  re-handshake (cooldown-gated, so a repeat detection is cheap). Only
	 *  live-bound notes (the editor owns the body, so disk writes are unsafe)
	 *  need it — idle divergences heal through the normal op-log apply.
	 *
	 *  Recording: this leg STAGES the manifest's `content_hash` into
	 *  `pendingConvergence` (fix wave 1) rather than recording it directly —
	 *  the manifest carries hashes only (keyed HMAC, uncomputable
	 *  client-side), so this leg can never itself prove the doc holds the
	 *  server's ops. `commitCrdtConvergence` commits the stage once a real
	 *  STEP2/update frame actually applies. Best-effort; never throws into
	 *  catchUp. */
	/** Phase E1 (#1065): whole-vault seq integer diff. Flags a manifest note row
	 *  whose seq the replay has ALREADY consumed (row.seq <= catchupSeq) but
	 *  that this path never recorded — a silent apply-loss (the test_10
	 *  "received=yes materialized=no" class) — and rewinds the cursor so the
	 *  next replay re-serves it. Rows beyond the cursor need nothing: the
	 *  imminent replay fetches them anyway. A syncState entry without `seq` is
	 *  NOT flagged (the entry's existence proves a materialize happened;
	 *  replay writes and seq-carrying live ops both record seq — an entry
	 *  without one predates the field). Returns the behind-row count.
	 *  ponytail: one rewind per distinct discrepancy per session
	 *  (lastValidatorRewind) — a re-served row whose apply still refuses to
	 *  record stays behind forever and must not rewind-loop every poll. */
	private validateFromManifest(manifest: ManifestResponse | null): number {
		if (!manifest?.notes?.length) return 0;
		const cursor = this.getCatchupSeq();
		let minBehind = Number.POSITIVE_INFINITY;
		let behind = 0;
		for (const entry of manifest.notes) {
			const seq = entry.seq;
			if (typeof seq !== "number" || !Number.isFinite(seq) || seq > cursor) continue;
			const path = normalizePath(entry.path);
			const stored = this.syncState.get(path);
			const recorded = stored ? (stored.seq ?? Number.POSITIVE_INFINITY) : -1;
			if (seq > recorded) {
				// Content-hash-aware (mirrors the #296 equal-seq fence): a row can
				// carry a NEWER server seq with the SAME content_hash we already
				// recorded (a meta/seq-only advance). The content is converged; only
				// the seq bookkeeping lagged. Stamp it rather than re-serve — catch-up
				// would otherwise fall through (not stale because the seq is newer, not
				// diverged because the hash matches) and never record it, so the
				// validator re-served the same rows every poll forever (the prod
				// no-progress stall on device a75644e9). A shared-seq FRESHER update
				// carries a DIFFERENT content_hash, so this can never fence out unseen
				// content — only a genuine hash mismatch is re-served.
				if (stored?.serverHash !== undefined && stored.serverHash === entry.content_hash) {
					this.patchSyncedRow(path, { seq });
					continue;
				}
				behind++;
				if (seq < minBehind) minBehind = seq;
			}
		}
		if (behind === 0) return 0;
		const target = minBehind - 1;
		if (target === this.lastValidatorRewind) {
			rlog().warn(
				"pull",
				`manifest validator: ${behind} row(s) still behind after a re-serve — not rewinding again (cursor=${cursor})`,
			);
			return behind;
		}
		this.lastValidatorRewind = target;
		rlog().warn(
			"pull",
			`manifest validator: ${behind} consumed-but-unrecorded row(s) — rewinding cursor ${cursor} → ${target} to re-serve`,
		);
		// Handed to runSeqReplayOnce (the sole cursor writer) rather than
		// written directly — a direct setCatchupSeq would race an in-flight
		// replay's per-page cursor persist and be silently clobbered. Clamped:
		// a seq-0 row yields target -1, which means replay-from-genesis.
		this.seqRewindFloor = Math.max(0, target);
		return behind;
	}

	private async healDivergedLiveBoundNotes(manifest: ManifestResponse | null): Promise<number> {
		if (!manifest || !this.crdt) return 0;
		let poked = 0;
		for (const entry of manifest.notes) {
			const path = normalizePath(entry.path);
			if (!this.isLiveBound(path)) continue;
			const stored = this.syncState.get(path);
			// E1 (#1065): head equality is op-level proof the doc already holds
			// the server state — terminates the STEP1-refire ceiling for open
			// notes whose serverHash never recorded (unverified heals).
			if (entry.crdt_head && stored?.crdtHead === entry.crdt_head) continue;
			// Already converged (serverHash matches the server's current hash) → skip.
			if (entry.content_hash && stored?.serverHash === entry.content_hash) continue;

			const noteId = this.noteIdMap?.get(path) ?? entry.id ?? null;
			if (!noteId) continue;

			try {
				if (entry.content_hash) {
					// content: null — the manifest carries a hash only (keyed HMAC,
					// uncomputable client-side), so this stage cannot be
					// content-verified; commitCrdtConvergence keeps the pre-wave-5
					// best-effort behavior for it (commit on the next non-empty frame).
					// The entry's own seq: committing without one erased the row's
					// (`hasServerNoteProof`).
					this.stageAndConverge(
						"manifest",
						noteId,
						path,
						entry.content_hash,
						null,
						undefined,
						entry.seq,
					);
				} else {
					// No hash to stage: still fire the re-handshake (pre-extraction
					// behavior — the stage was conditional, the converge was not).
					this.socketConverge(path, noteId, "manifest");
				}
				poked++;
			} catch (e) {
				rlog().warn(
					"crdt",
					`live-bound heal failed for ${noteRef(path)}: ${errMsg(e, path)}`,
				);
			}
		}
		return poked;
	}

	/** Apply a single remote change to the vault (last-write-wins for the
	 *  legacy/oversized REST-note path; CRDT notes converge earlier and return).
	 *  Returns true when a file was actually created, modified, or trashed.
	 *  When forceOverwrite is true, bypass the anti-stale version guard. */
	async applyChange(change: NoteChange, forceOverwrite = false): Promise<boolean> {
		if (this.shouldIgnore(change.path)) {
			devLog().log("pull", `applyChange SKIP (ignored): ${change.path}`);
			return false;
		}
		if (this.refusesInboundFile(change.path)) return false;

		// An op-log row is authoritative (unlike a broadcast, whose inline ""
		// can be a fabricated meta projection — see handleStreamEvent's ingress
		// guard): a row proving a hash maps to "" teaches it, so later
		// inline-"" broadcasts carrying that exact hash are trusted without a
		// round-trip. Replaces the learn-by-fetch the E3 purge deleted.
		if (!change.deleted && change.content === "" && change.content_hash) {
			this.emptyContentHash = change.content_hash;
		}

		// A write lands where the note lives here (see inboundLandingPath), so
		// every record below is made against the file that holds the bytes.
		const normalized = change.deleted
			? normalizePath(change.path)
			: this.inboundLandingPath(change.path);

		if (change.deleted) {
			devLog().log("pull", `applyChange DELETE: ${change.path}`);

			// A CRDT-managed note carries a note_id we learned from the server's
			// own feed (single-authority: every synced .md is CRDT-owned). null
			// for the legacy GET /notes/changes path, which never learns an id,
			// or for a purely-local file no device ever synced. applySyncChange
			// defers its tombstone map-clear until AFTER this call so the id is
			// still resolvable here.
			const crdtNoteId = this.noteIdMap?.get(normalized) ?? null;
			const deleteSeq = change.seq ?? this.syncState.get(normalized)?.seq;
			const crdtManaged = !!this.crdt && crdtNoteId !== null;

			// Delete local file if it exists
			const existing = this.app.vault.getFileByPath(normalized);
			if (existing) {
				// Resurrection guard: if the local file has unsynced edits, the
				// user has modified it since we last wrote a syncState entry —
				// either they recreated the path after another device deleted it,
				// or they edited a still-live file that another device has now
				// tombstoned. Either way, honouring the tombstone here would
				// destroy user work. Skip the delete and push the local file so
				// the server records the resurrection over its own tombstone.
				//
				// Hash-based check (not mtime): mtime tolerance is unreliable on
				// retest-fast paths where the local mtime is only ms ahead of the
				// tombstone's recorded mtime. Comparing localHash to syncedHash
				// captures user intent directly — "does what's on disk differ from
				// what we last synced?"
				const localContent = await this.app.vault.cachedRead(existing);
				let kept: SafeText | undefined = this.readBeforeDelete(normalized, localContent);
				if (kept && crdtManaged) kept.asks = this.asksAboutLateText(normalized, crdtNoteId);
				const localHash = fnv1a(localContent);
				const lastSynced = this.syncState.get(normalized);
				const hasUnsyncedEdits =
					!lastSynced ||
					lastSynced.hash !== localHash ||
					(crdtManaged && this.isUnconfirmed(normalized, crdtNoteId));
				if (hasUnsyncedEdits) {
					// The hash proxy misfires for CRDT-managed notes: a
					// CRDT-DELIVERED body frequently has no syncState baseline
					// (syncedHash=none, #203), so `hasUnsyncedEdits` misreads
					// authoritative server content as local drift and resurrects a
					// note the server legitimately deleted (e2e test_47, and the
					// folder-rename cleanup class test_34/78). For a CRDT note the
					// tombstone IS authoritative — never re-push it. Distinguish
					// genuine local drift (disk diverged from the recorded CRDT
					// baseline) via needsColdReconcile: no drift → honour the
					// tombstone directly; genuine drift → preserve it as a keep-both
					// conflict copy FIRST (data-integrity: the server owns the
					// delete, but we must not silently destroy un-synced edits),
					// then honour it. Only the legacy (non-CRDT) note keeps the
					// original skip-and-resurrect behaviour.
					if (!crdtManaged) {
						rlog().info(
							"pull",
							`Tombstone skipped (resurrection): ${noteRef(change.path)}` +
								` | localHash=${localHash}` +
								` | syncedHash=${lastSynced?.hash ?? "none"}` +
								` | localLen=${localContent.length}`,
						);
						devLog().log(
							"pull",
							`applyChange DELETE skipped (resurrection): ${change.path}` +
								` (localHash=${localHash} !== syncedHash=${lastSynced?.hash ?? "none"})`,
						);
						try {
							await this.pushFile(existing, true);
						} catch (e) {
							rlog().error(
								"pull",
								`Resurrection push failed: ${noteRef(change.path)} | err=${errMsg(e, change.path)}`,
							);
						}
						return false;
					}
					const safe = await this.keepUnconfirmedText(
						existing,
						crdtNoteId,
						"catch-up delete",
					);
					if (safe === false) return false;
					kept = safe;
					// fall through to trash below
				}
				await this.applyRemoteRemoval(existing, { seq: change.seq, kept });
				rlog().info("pull", `Deleted: ${noteRef(change.path)}`);
				// Tear the CRDT room down so a note recreated at this path starts
				// fresh (no ghost lineage). Gated on note_id + .md — a legacy note
				// (crdtNoteId null) or attachment is a no-op, so the non-CRDT trash
				// path is unchanged. Clears the map too (idempotent with
				// applySyncChange's deferred clear).
				if (crdtNoteId && this.isCrdtEligiblePath(normalized)) {
					this.noteIdMap?.forgetRemoteDelete(normalized, change.note_id ?? null);
					await this.teardownCrdtDoc(crdtNoteId, deleteSeq, normalized);
				}
				return true;
			}
			return false;
		}

		// Meta-only changes must be resolved to a body before apply — reaching
		// here without content is a caller bug, not a recoverable state.
		const content = change.content;
		if (content === undefined) {
			throw new Error(`applyChange: missing content for ${change.path}`);
		}

		// C1's own predicates, hoisted above the anti-stale guard so both share
		// ONE computation (fix wave 4 — never resolve noteId twice, a drift
		// hazard). See C1 below for why noteId can be null (legacy
		// /notes/changes path, or a note discovered without ever learning an
		// id — src/sync.ts's discovery branch a few lines down never calls
		// noteIdMap.set).
		const crdtOwnsBody = !!(this.crdt && this.isCrdtEligiblePath(normalized));
		const noteId = this.noteIdMap?.get(normalized) ?? null;

		// Anti-stale guard (review 2026-07-15, data-loss race): a push landing
		// DURING a pull — the bounded post-pull drain, or a debounced edit —
		// bumps syncState past entries this pull fetched BEFORE that push.
		// Applying such an entry would blind-overwrite the just-pushed edit
		// (local == baseline, so no conflict fires). Server versions are
		// monotonic per note: an entry at or below the version we already
		// synced carries nothing new. Gated on the file existing locally so a
		// stale syncState row (crash, manual delete) can never mask a real
		// re-materialization; forceOverwrite (explicit keep-remote) bypasses.
		//
		// LEGACY / no-id-only (fix wave 4, D3 gate forensics CI run
		// 29917773065): this guard's `known >= change.version` has no seq
		// awareness, so it could mask a checkpoint-lagged-but-genuinely-newer
		// CRDT row (`applyChange skip (stale v1 <= synced v1)` — the row the
		// CRDT block's own seq-first staleRow fence, wave 3, would correctly
		// have judged NOT stale). Skipped here ONLY when CRDT owns the body
		// AND we have a resolved noteId — those rows are judged by that
		// seq-first fence instead. A CRDT row with NO resolvable noteId still
		// falls through to the no-noteId sub-branch below (~5262), which does
		// a raw content-snapshot write with no Yjs convergence — that sub-case
		// keeps this version guard as its only stale protection.
		if (!forceOverwrite && !(crdtOwnsBody && noteId) && change.version !== undefined) {
			const known = this.syncState.get(normalized)?.version;
			if (
				known !== undefined &&
				known >= change.version &&
				this.app.vault.getFileByPath(normalized)
			) {
				rlog().info(
					"pull",
					`applyChange skip (stale v${change.version} <= synced v${known}): ${noteRef(change.path)}`,
				);
				return false;
			}
		}

		// C1: CRDT-managed markdown — the crdt: topic owns the body. Skip the
		// legacy disk-write for markdown notes when CRDT is active. This prevents
		// the dual-write hazard where a note_changed broadcast and the crdt: update
		// both try to write the same file. Deletes (handled above) and attachments
		// (routed via applyAttachmentChange) are unaffected. One exception: when
		// LOCAL and REMOTE both diverged from the last-synced state (a real
		// conflict), the local edit is merged, or kept in a drift-copy below,
		// instead of silently backfilling over it.
		if (crdtOwnsBody) {
			// Canvas converges via the Yjs handshake ONLY. Its authoritative content
			// lives in the Yjs doc; the seq-feed `content` is vestigial for canvas
			// (the backend keeps notes.content stale, Phase B, and its deliver-out +
			// fan-out are .md-gated), so we must NEVER write `content` to disk here —
			// that would stamp an empty/stale canvas over the real one. Enroll to pull
			// the state over STEP1/STEP2 (the manager projects it via projectCanvas);
			// a migrated REST-era canvas with no server Yjs state is seeded by the
			// first client that opens it (the push path). Unlike markdown, canvas
			// enrolls even when idle — it has no content-fallback delivery — through
			// the heal pool, which budgets it and closes the room on convergence
			// (#658); later live deltas ride the note_yjs_update fan-out room-free.
			if (this.isCanvasPath(normalized)) {
				if (noteId) {
					// Recorded by `commitCrdtConvergence`, once disk holds the canvas.
					// A row older than what is recorded has nothing to add.
					const known = this.syncState.get(normalized)?.seq;
					if (change.content_hash && !(known != null && (change.seq ?? known) < known)) {
						this.stageConvergence(
							noteId,
							normalized,
							change.content_hash,
							null,
							change.version,
							change.seq,
						);
					}
					this.openRoomPooled(normalized, noteId, "canvas");
				}
				rlog().info(
					"pull",
					`CRDT canvas: enroll for Yjs convergence ${noteRef(change.path)}`,
				);
				return false;
			}
			// noteId resolved above (shared with the anti-stale guard). This is
			// populated for the merged-feed caller (applySyncChange learns `id`
			// right before calling applyChange) but may be unknown for the
			// legacy /notes/changes path (no `id` field on NoteChange) — skip
			// enrolling gracefully in that case; the body is still materialized
			// below directly from the pulled content.
			// Discovery: a CRDT-managed note we don't have on disk yet. Enroll it
			// (sync-step-1) so the body arrives over the CRDT handshake — the server
			// seeds the room from notes.content when it has no CRDT state. We never
			// legacy-write here (CRDT owns the body), so without enrolling a brand-new
			// note would be invisible on this device (the announce is edge-triggered
			// and can be missed if we weren't subscribed when the other device opened
			// the room). An already-local note is left to its existing CRDT routing.
			if (!this.app.vault.getFileByPath(normalized)) {
				// Enroll (STEP1) ONLY when the note is live-bound (open in the
				// editor). An idle discovered note gets its body room-free via the
				// flushFromCrdt below (the /changes payload already carries it), so
				// skipping STEP1 keeps a large vault from opening a room per note on
				// connect (the enrollment storm). Send stays intact — an idle CRDT
				// note ships local edits without enrollment.
				if (noteId && this.isLiveBound(normalized)) this.openRoom(noteId, "pull");
				// RENAME TRACE (3/3). This branch CREATES a file because nothing is
				// at the target. For a rename that is the wrong verb -- the note
				// exists, elsewhere -- and this is the line users see as "it deleted
				// and remade my note". Record where the map thinks this id lives, so
				// a create that should have been a move is identifiable.
				const idHome = noteId ? (this.noteIdMap?.pathForId(noteId) ?? null) : null;
				rlog().diag(
					"pull",
					`rename-trace 3/3 CREATING ${noteRef(change.path)} id=${noteId ?? "none"} ` +
						`mapSaysIdLivesAt=${noteRef(idHome)}`,
				);
				rlog().info("pull", `CRDT discovery: enrolling new note ${noteRef(change.path)}`);
				// (return true below: this leg CREATES the file — the branch-wide
				// `return false` violated the "true when a file was actually
				// created" contract and made every pulled md note count as a
				// no-op in the download progress/recap.)
				// The /changes payload already carries the authoritative body, so
				// materialize it now — awaited within this pull, so a caller that
				// pulls-then-checks (e.g. triggerFullSync) sees the file immediately.
				//
				// Previously only EMPTY notes were written here and non-empty ones were
				// deferred to the CRDT seed-from-REST handshake. But that handshake can
				// silently never complete under load (a lost STEP1/STEP2, or a room the
				// server never seeded), stranding the note invisible forever — the
				// renamed-note-at-a-new-path case (e2e test_10/test_34) is exactly a
				// discovery, and deferring left the new path missing on B. We already
				// hold the body here, so write it. CRDT stays the single writer for LIVE
				// edits; its later STEP2 (identical content) is a harmless idempotent
				// re-flush suppressed by markRecentlyFlushed.
				// Propagate the write result instead of hardcoding `return true`.
				// The old unconditional true meant a gate-blocked no-op still
				// counted as a materialised file (2026-08-13).
				// #570 strand-heal rule: when the doc already has history (a fan-out
				// applied edits before this row arrived; the syncState row it left
				// is the cheap tell, so a fresh first sync opens no extra Y.Doc),
				// disk follows the DOC, not the REST row. Writing the row (edit k)
				// over a doc at edit j left disk holding text the doc lacks: the
				// next disk edit diffed k into j as a client copy (#578), and with
				// no later fan-out disk stayed at k.
				// writeCrdtNote writes the doc's text when the doc has history: branch
				// on what it actually wrote, not on a snapshot taken before it.
				this.beginDiscoveryWrite(normalized);
				let body: string | null;
				try {
					body = await this.writeCrdtNote(
						normalized,
						content,
						undefined,
						undefined,
						undefined,
						noteId ?? change.note_id ?? undefined,
					);
				} finally {
					// No await between here and `markServerKnown` below, so no gap.
					this.endDiscoveryWrite(normalized);
				}
				if (body === null) return false;
				if (body === content) this.rememberDiscoveryBase(normalized, content);
				// The doc can trail the row (its fan-out was lost). This note is idle
				// and never enrolled, and the feed cursor moves past the row, so
				// nothing else would ever bring disk up to the server: re-handshake,
				// the same converge the existing-file leg fires for a diverged row.
				if (body !== content && noteId && change.content_hash) {
					this.stageAndConverge(
						"doc_behind_row",
						noteId,
						normalized,
						change.content_hash,
						null,
						change.version,
						change.seq,
					);
				}
				// This row came off the server's own op-log feed, so the server
				// demonstrably holds it (#339). Without a head `hasServerNote` says
				// otherwise, and pushFile's write routing takes the genesis branch
				// (the `!hasServerNote` arm) instead of the live-CRDT arm — on a
				// first sync that re-uploads the WHOLE freshly-pulled vault (prod
				// 2026-08-13: "122 files to upload" from an empty local vault).
				// This is the branch a fresh vault actually takes;
				// commitCrdtConvergence never runs here.
				this.markServerKnown(normalized);
				return true;
			} else {
				// The note exists locally and CRDT owns its body for LIVE edits — but
				// this pull entry is the authoritative safety net. The old behavior
				// (enroll and return, never comparing) meant a missed crdt_doc_ready
				// announce was missed FOREVER: enrollment is once-per-session, so
				// nothing ever backfilled the content (2026-07-07: "Obsidian never
				// got any updates"). When the hashes prove we are behind, write the
				// body we are already holding; markRecentlyFlushed suppresses the
				// echo and the converged serverHash keeps dedupe quiet. The later
				// idempotent STEP2 re-flush is suppressed by the same window.
				// A cold (not live-bound) note stays room-free — we do not eagerly
				// STEP1 every CRDT note in the vault on connect (the enrollment
				// storm). Divergence is still handled below: a clean local file
				// backfills via REST (flushFromCrdt), a live-bound one re-handshakes.
				if (noteId && this.isLiveBound(normalized)) this.openRoom(noteId, "pull");
				const stored = this.syncState.get(normalized);
				// Directional fence (CI 29877041947): hash INEQUALITY is
				// direction-blind — a replayed/enumerated row older than what this
				// device already applied (live op recorded in FileSyncState.seq, or
				// a row converged earlier) also mismatches, and treating that as
				// "we are behind" backfills a checkpoint-lagged projection over
				// newer live content (the ModifyTest 40B/23B revert ping-pong; 1805
				// backfills in one suite run). A row at or below the path's
				// high-water seq is history: skip the whole diverged block —
				// nothing is recorded, so a genuinely newer row still converges on
				// a later pass.
				//
				// seq is AUTHORITATIVE whenever the ROW carries it (2026-07-22 D3
				// gate forensics, CI run 29917773065 then 29920053637; issue #282's
				// family): seq is the vault op-log position and strictly increases
				// per materialized change, so a seq-bearing row is judged by seq
				// ALONE — never falls back to version, even when this path has no
				// recorded stored.seq yet. With no stored.seq there is nothing to be
				// behind of, so the row is NOT stale (fixes CI run 29920053637: a
				// seq-bearing row was skipped as `stale row (seq 33/- v1/1)` because
				// stored.seq was undefined and the OLD condition — "both sides carry
				// seq" — fell back to version equality). version is the fallback
				// ONLY for a seq-LESS row (legacy /notes/changes shape) — version is
				// checkpoint-lagged for CRDT notes (advances on checkpoint/
				// materialization, not every live delta — see the socket converge's
				// docstring), so an EQUAL-version row can legitimately carry content
				// this device never saw.
				//
				// The equal-SEQ case is now HASH-AWARE (2026-07-22, supersedes the
				// fence half of PR #280). The backend does NOT advance seq per live
				// update — MULTIPLE live CRDT updates SHARE ONE seq (backend
				// crdt_persistence.ex:180 "GUARANTEE BOUNDARY: this seq does not
				// advance per live update … the plugin's behind-detector cannot see
				// a loss WITHIN a shared seq"). So an equal-seq row can legitimately
				// carry NEW content this device never saw (B's own push echoed at
				// seq N, then a server merge of A's concurrent edit lands at the
				// SAME seq N with different content). A blunt `<=` drops it and loses
				// A's edit forever. A row is "stale/history" only if we ALREADY hold
				// its exact content: a strictly-LOWER seq is genuinely behind (stale
				// regardless of content), but an EQUAL-seq row is stale ONLY when its
				// content_hash is absent OR matches stored.serverHash. A differing
				// equal-seq hash falls through to the divergence/re-handshake leg
				// below.
				//
				// The version-fallback branch (seq-LESS legacy /notes/changes rows)
				// has the SAME `<=`-drops-unseen-content shape and is a candidate for
				// the same hash-aware fix — deliberately OUT OF SCOPE here (this
				// targets the proven shared-seq CRDT bug, not the legacy seq-less
				// path). Left as `<=`.
				const contentMatches =
					!change.content_hash || stored?.serverHash === change.content_hash;
				const staleRow =
					change.seq !== undefined
						? stored?.seq !== undefined &&
							(change.seq < stored.seq ||
								(change.seq === stored.seq && contentMatches))
						: stored?.version !== undefined &&
							change.version !== undefined &&
							change.version <= stored.version;
				if (staleRow) {
					rlog().info(
						"pull",
						`CRDT catch-up: stale row (seq ${change.seq ?? "-"}/${stored?.seq ?? "-"} v${change.version ?? "-"}/${stored?.version ?? "-"}) — history, skip ${noteRef(change.path)}`,
					);
				} else if (change.content_hash && stored?.serverHash !== change.content_hash) {
					if (this.isLiveBound(normalized)) {
						// An open, bound editor is the sole CRDT writer for the note —
						// writing disk under it would fight the binding. Socket-native
						// re-handshake (single-path D3, fix wave 1): ALWAYS fire STEP1 on
						// a diverged row (no text-verify skip — text equality doesn't
						// prove the doc holds the server's ops; see socketConverge
						// docstring). Recording moves entirely out of this leg: it STAGES
						// what it would record into `pendingConvergence`, and
						// `commitCrdtConvergence` commits it only once a real inbound
						// frame proves the ops landed (op-level proof, not a guess).
						// `crdtRehandshakeAttempts` stays purely diagnostic (the logged
						// attempt count) — this leg never writes serverHash itself.
						const key = noteId ?? normalized;
						const prevAttempt = this.crdtRehandshakeAttempts.get(key);
						const attempts =
							prevAttempt?.hash === change.content_hash
								? prevAttempt.attempts + 1
								: 1;
						rlog().warn(
							"pull",
							`CRDT catch-up: diverged + live-bound, socket re-handshake (attempt ${attempts}) ${noteRef(change.path)}`,
						);
						this.crdtRehandshakeAttempts.set(key, {
							hash: change.content_hash,
							attempts,
						});
						if (noteId) {
							// A fresh content_hash overwrites any prior stage — a new
							// episode, never a stale commit of superseded server content.
							// content: the row's own plaintext. It does NOT gate the
							// commit — the fix-wave-5 content-verify is gone (the row is
							// checkpoint-lagged, so a doc that converged newer than it
							// wedged the stage forever). Its only remaining reader is
							// `markServerKnown`: a non-empty staged content is proof the
							// server holds a row for this note (#339).
							this.stageAndConverge(
								"diverged_open",
								noteId,
								normalized,
								change.content_hash,
								content,
								change.version,
								change.seq,
							);
						}
					} else {
						// Backfill is ONLY a catch-up for a CLEAN local file. If the
						// LOCAL content also moved off the last-synced hash, both
						// sides diverged — that is a conflict, and overwriting here
						// silently destroys the local edit with the conflict flow
						// never consulted (e2e test_14 skip regression, 2026-07-08).
						// Route it to the drift-copy below (#306 Phase A): capture
						// the local drift as a "(conflict)" copy, then converge the
						// main file to the server via the room.
						if (noteId && !(await this.settleUndecided(noteId))) return false;
						const localFile = this.app.vault.getFileByPath(normalized);
						const localNow = localFile
							? await this.app.vault.cachedRead(localFile)
							: null;
						// Re-read the row AFTER the awaited file read: `stored` was taken
						// before it, and the engine's own flush (genesis apply) can write disk
						// and stamp a new baseline in between (backend e2e test_101). Every
						// check below reads this one snapshot.
						const fresh = this.syncState.get(normalized);
						// Row content == the last-synced BASELINE while its hash
						// diverges: the content is NOT evidence of a remote change.
						// Two indistinguishable cases share this shape — (a) our OWN
						// create/edit row echoing back while the next local edit is
						// in flight, and (b) a checkpoint-LAGGED row whose content
						// projection trails fresh tail ops the hash already reflects
						// (the test_34 meta-projection class; e2e test_82 round 4:
						// B's resumed replay consumed exactly such a row and went
						// deaf on the stale bytes). NEVER conflict on it (round 2's
						// spurious self-conflict + 20s auto-resolve stalled the real
						// push), NEVER record it (round 4's silent consume) —
						// converge via the room: Yjs deltas are correct in both
						// cases (a no-op round-trip for the pure echo). content:
						// null — the doc may rightly converge NEWER than this row,
						// so the commit is the best-effort next-frame kind.
						if (
							noteId &&
							fresh !== undefined &&
							fresh.hash !== undefined &&
							content !== undefined &&
							fnv1a(content) === fresh.hash &&
							// The wipe-class quiet-record below takes precedence: no
							// CAS base ever recorded AND disk already equals the row
							// bytes — a re-handshake per such row is the storm.
							!(fresh.serverHash === undefined && localNow === content)
						) {
							rlog().info(
								"pull",
								`CRDT catch-up: baseline-content row (echo/lagged), socket re-handshake ${noteRef(change.path)}`,
							);
							this.stageAndConverge(
								"baseline_row",
								noteId,
								normalized,
								change.content_hash,
								null,
								change.version,
								change.seq,
							);
							// Diverged: a converge was FIRED that will rewrite this file —
							// report it as a pulled file, or the recap says "Already up to
							// date" while bodies are actively rewritten (review finding 5).
							return true;
						}
						// needsColdReconcile judges against the current row and ignores
						// bytes an in-flight flushFromCrdt is writing (see `fresh`).
						// No hasUndeliveredOps gate, unlike the delete sites: this
						// converges rather than trashing, and never-consumed disk drift
						// is not in the ops.
						const localDiverged =
							localNow !== null &&
							localNow !== content &&
							this.needsColdReconcile(normalized, localNow);
						if (localDiverged && this.creatingPaths.has(normalized)) {
							// Disk is this note's own pre-create bytes, not a local edit
							// (see `creatingPaths`). Parked; `endCreate` replays it.
							this.deferredDuringCreate.set(normalized, { change, noteId });
							rlog().info(
								"pull",
								`CRDT catch-up: own create in flight, deferring ${noteRef(change.path)}`,
							);
							return false;
						}
						if (localDiverged && localNow !== null) {
							// Both the file and the server moved off the last-synced
							// text. An edit that fits waits in the file for the server's
							// state and is merged with it (#835).
							if (
								noteId &&
								(await this.mergesWithRow(normalized, noteId, localNow, content))
							) {
								rlog().info(
									"pull",
									`CRDT catch-up: local+remote both diverged, merge on converge ${noteRef(change.path)}`,
								);
								this.stageConvergence(
									noteId,
									normalized,
									change.content_hash,
									content,
									change.version,
									change.seq,
									true,
								);
								// No event may come for this edit: the commit pushes it.
								this.holdForConvergence(normalized);
								await this.convergeColdNoteRoomFree(
									noteId,
									normalized,
									change,
									content,
									change.content_hash,
								);
								return true;
							}
							// They overlap, or nothing tells what the edit was made from:
							// keep the local text as a "(conflict)" copy (existing
							// convention, shared with the tombstone/foreign-delete sites)
							// and converge the main file to the server via the room, no
							// modal (#306 Phase A).
							rlog().warn(
								"pull",
								`CRDT catch-up: local+remote both diverged, drift-copy + converge ${noteRef(change.path)}`,
							);
							let copy: string | null = null;
							try {
								copy = await this.keepHeldText(normalized, localNow);
							} catch (e) {
								rlog().warn(
									"conflict",
									`drift-copy capture failed for ${noteRef(normalized)}: ${errMsg(e, normalized)}`,
								);
								this.reportCopyFailed(normalized, e);
							}
							if (copy === null) {
								// The local edit could NOT be backed up. Do NOT converge:
								// socketConverge would overwrite the main file with the
								// server version, destroying the only remaining copy of
								// the local edit. Leave disk untouched. The catch-up cursor
								// still moves past this row, so convergence waits for the
								// note's next remote op or handshake.
								rlog().warn(
									"conflict",
									`drift-copy failed — leaving ${noteRef(normalized)} intact, deferring convergence to next catch-up`,
								);
								return false;
							}
							// Until the server's text is here, nothing may count as synced.
							// The load that follows settles the note with this same copy.
							if (this.isUnsyncedNewFile(normalized))
								this.patchSyncedRow(normalized, { hash: 0, unbanked: "undecided" });
							new Notice(
								t(
									"Engram: sync conflict on {path} — your local edit was saved as {copy}",
									{
										path: normalized,
										copy,
									},
								),
							);
							if (noteId) {
								this.stageAndConverge(
									"conflict_copy",
									noteId,
									normalized,
									change.content_hash,
									content,
									change.version,
									change.seq,
								);
							}
							// Diverged: a converge was FIRED that will rewrite this file —
							// report it as a pulled file, or the recap says "Already up to
							// date" while bodies are actively rewritten (review finding 5).
							return true;
						}

						if (
							noteId &&
							fresh?.serverHash === undefined &&
							localNow !== null &&
							localNow === content
						) {
							// No CAS base was EVER recorded for this path (post-wipe
							// re-adoption / a first-fan-out vs C1-seed race) and disk
							// already holds the row's exact bytes: record the
							// bookkeeping quietly, no round-trip. NOT the reviewed-out
							// text-equality fast path: with no recorded convergence
							// history there is no seq fence to mask and no doc lineage
							// this recording could contradict — while firing a
							// re-handshake per such row re-created the connect storm on
							// mass divergence (an account swap re-keys every row's
							// per-user HMAC hash → hundreds of enrolls → server rate
							// limit → real heals starved; CI run 29942250643).
							// Deliberately NO seq stamp: if this row was itself a
							// checkpoint-lagged projection (fresh hash, stale bytes
							// that happen to match disk), the E1 validator's
							// consumed-but-unrecorded net re-serves it next pass —
							// by then the projection caught up and the identical/
							// diverged branches consume it properly.
							rlog().info(
								"pull",
								`CRDT catch-up: no-CAS-base quiet record (disk==row) ${noteRef(change.path)}`,
							);
							this.patchSyncedRow(normalized, {
								hash: fnv1a(content),
								version: change.version,
								serverHash: change.content_hash,
							});
						} else if (
							noteId &&
							content !== "" &&
							(await this.isUnconvergedEmptyPlaceholder(noteId, normalized, localNow))
						) {
							// #477: this note is a 0-BYTE PLACEHOLDER this device wrote
							// itself, and the row carries the body it was waiting for.
							// Do exactly what the discovery leg does one pass earlier —
							// write the body, flip the server-known oracle, record
							// nothing else — instead of paying a `crdt_doc_state`
							// round-trip (plus a room whenever that read falls back) to
							// fetch a body this very row already carries.
							//
							// The bookkeeping is deliberately IDENTICAL to discovery's,
							// which is what makes it safe: no `serverHash`, no `seq`. A
							// row can lag its own `content_hash` (fresh hash, stale
							// bytes — the test_82 deaf class), and recording that hash
							// would mark the note in sync at bytes we cannot verify,
							// after which every later row carrying that hash compares
							// equal and is skipped. Permanently. Recording nothing keeps
							// the note eligible for a real, proof-carrying converge.
							//
							// `isUnconvergedEmptyPlaceholder` is where the safety lives —
							// see its contract for why an empty file is NOT on its own
							// sufficient license to write.
							rlog().info(
								"pull",
								`CRDT catch-up: filling empty placeholder from row ${noteRef(change.path)}`,
							);
							// A staged episode from an earlier pass is now superseded: its
							// STEP2 would commit an OLDER serverHash/version/seq over what
							// this row just materialized, walking `seq` backward and
							// re-serving rows already consumed. `commitCrdtConvergence` is
							// a no-op with nothing staged.
							this.pendingConvergence.delete(noteId);
							this.crdtRehandshakeAttempts.delete(noteId);
							if (!(await this.flushFromCrdt(normalized, content))) return false;
							this.rearmHeldPush(noteId);
							// Same feed, same proof (#339): a row off the server's own
							// op-log is the server telling us it holds this note. Merges
							// (never replaces), so the placeholder's head survives.
							this.markServerKnown(normalized);
							// This leg WROTE the body to disk — report it (contract:
							// "true when a file was actually created, modified…").
							return true;
						} else if (noteId) {
							// CRDT-enrolled COLD note — nobody has this open in an
							// editor. It still needs the server's Yjs ops (never the
							// feed's plaintext `content`: that snapshot is
							// checkpoint-lagged and can revert a fresher live merge,
							// the D2 stomp class — Yjs merge is monotonic, a
							// content write is not).
							//
							// #1409: getting those ops used to mean a room. The
							// stage-then-fire pattern below fired a STEP1, the backend
							// routed it through `ensure_room`, and a bulk first sync
							// allocated one room per cold note that fell through to
							// catch-up — measured as 100% of the rooms a 250-note
							// import opened, and 81-583 per 1,000 notes under CI load.
							// `crdt_doc_state` returns the same state off the persisted
							// snapshot + tail with no room; the apply is the same
							// monotonic merge STEP2's would have been.
							//
							// Falls back to the room handshake on ANY failure — an old
							// backend that doesn't know the frame, a rate limit, a
							// dropped socket. Convergence is the invariant; the room is
							// only the expensive way to reach it.
							//
							// The same edit made on both devices: as one that differs, it
							// waits for the server's, or the doc would hold it twice.
							if (localNow !== null && this.needsColdReconcile(normalized, localNow))
								this.stageConvergence(
									noteId,
									normalized,
									change.content_hash,
									content,
									change.version,
									change.seq,
									true,
								);
							await this.convergeColdNoteRoomFree(
								noteId,
								normalized,
								change,
								content,
								change.content_hash,
							);
						} else {
							// No note_id (legacy GET /notes/changes path — no id to pull
							// a CRDT delta for): fall back to the content-snapshot
							// backfill, unchanged from before.
							rlog().warn(
								"pull",
								`CRDT catch-up: pull backfilling diverged note (no note_id) ${noteRef(change.path)}`,
							);
							// Gate the bookkeeping on the write, same as the discovery
							// branch. Stamping a hash for content that never reached disk
							// tells the engine disk matches the server, so the resulting
							// divergence is invisible and never repaired — a quieter
							// version of the 2026-08-13 failure. Unreachable today (the
							// replay bails before this when the gate is shut), which is
							// precisely why it must not depend on that staying true.
							// `false` is the honest answer under this function's contract
							// ("true when a file was actually created/modified") — the
							// same reason flushFromCrdt itself stopped returning true
							// for a gate-blocked no-op.
							// A new file no sync has recorded goes through the first-load
							// interlock, so its text is kept in a copy (#804).
							const held = this.isUnsyncedNewFile(normalized) ? "" : undefined;
							if (!(await this.flushFromCrdt(normalized, content, held)))
								return false;
							this.stampSyncedRow(normalized, {
								hash: fnv1a(content),
								version: change.version,
								serverHash: change.content_hash,
								seq: change.seq,
							});
							// Same feed, same proof (#339): a backfilled row is still the
							// server telling us it holds this note.
							//
							// AFTER the stamp, not before: `stampSyncedRow` REPLACES the
							// row by contract, so a head set first is dropped by the very
							// next line. Inert on this leg — it is reached only with no
							// note_id, and `crdtHead` is only ever written by paths that
							// have one — but the ordering is the correct one to copy, and
							// the wrong one is silent.
							this.markServerKnown(normalized);
							// This leg WROTE the body to disk — report it (contract:
							// "true when a file was actually created, modified…").
							return true;
						}
					}
				} else {
					rlog().info(
						"pull",
						`CRDT-managed: re-enroll for catch-up ${noteRef(change.path)}`,
					);
				}
			}
			// A CRDT-managed note (markdown OR canvas since #306) is fully handled
			// above: markdown double-divergence by the merge or drift-copy (#835),
			// canvas by the Yjs handshake. The LWW write below serves only the
			// legacy/oversized REST notes that remain outside the CRDT domain.
			return false;
		}

		// Create or update the file
		const existing = this.app.vault.getFileByPath(normalized);
		if (existing) {
			// Legacy/oversized REST notes only (CRDT notes returned above): last
			// write wins — skip if the disk already matches, otherwise overwrite.
			const localContent = await this.app.vault.cachedRead(existing);
			const localHash = fnv1a(localContent);
			if (localContent === content) {
				// Content identical — nothing to do
				devLog().log("pull", `applyChange SKIP (identical): ${change.path}`);
				this.stampSyncedRow(normalized, {
					hash: localHash,
					version: change.version,
					serverHash: change.content_hash,
					// E1 (#1065): record the row's seq so the manifest validator can
					// integer-diff this path (a legacy change without one keeps the
					// prior value rather than erasing it).
					seq:
						typeof change.seq === "number"
							? change.seq
							: this.syncState.get(normalized)?.seq,
				});
				if (change.version != null) {
					this.baseStore?.set(normalized, content, change.version);
				}
				rlog().info("pull", `Unchanged: ${noteRef(change.path)}`);
				return false;
			}

			// Apply remote change (no conflict, or keep-remote chosen)
			devLog().log("pull", `applyChange OVERWRITE: ${change.path} (len=${content.length})`);
			if (
				this.isUnrecordedText(normalized, localContent, content) &&
				!(await this.saveReplaced(normalized, localContent))
			) {
				this.waitForSave(existing, this.noteIdMap?.get(normalized));
				return false;
			}
			if (
				(await this.replaceKeepingEdits(existing, content, { read: localContent })) === null
			)
				return false;
			this.replaced.done(normalized);
			this.stampSyncedRow(normalized, {
				hash: fnv1a(content),
				version: change.version,
				serverHash: change.content_hash,
				// E1 (#1065): seq recorded for the manifest validator's integer diff.
				seq:
					typeof change.seq === "number"
						? change.seq
						: this.syncState.get(normalized)?.seq,
			});
			if (change.version != null) {
				this.baseStore?.set(normalized, content, change.version);
			}
			rlog().info(
				"pull",
				`Applied: ${noteRef(change.path)} | localLen=${localContent.length} | remoteLen=${content.length}`,
			);
			return true;
		}
		// New file — create it
		devLog().log("pull", `applyChange CREATE: ${normalized} (len=${content.length})`);
		try {
			if ((await this.createFileWithFolders(normalized, content)) === null) return false;
		} catch (createErr) {
			rlog().error(
				"pull",
				`applyChange CREATE FAILED: ${noteRef(normalized)}`,
				createErr instanceof Error ? createErr.stack : undefined,
			);
			throw createErr;
		}
		this.stampSyncedRow(normalized, {
			hash: fnv1a(content),
			version: change.version,
			serverHash: change.content_hash,
			// E1 (#1065): seq recorded for the manifest validator's integer diff.
			seq: typeof change.seq === "number" ? change.seq : undefined,
		});
		if (change.version != null) {
			this.baseStore?.set(normalized, content, change.version);
		}
		rlog().info("pull", `Created: ${noteRef(change.path)} | len=${content.length}`);
		return true;
	}

	/** Which of one op-log page's attachment rows the vault already holds
	 *  byte-identical: `server path -> content_hash`. The replay skips those
	 *  rows instead of downloading each whole file only to find it unchanged
	 *  (the slow first sync into a matching old vault).
	 *
	 *  Proof, never a guess, since the row hash is an HMAC this client cannot
	 *  compute (see `serverStillHasOurBytes`):
	 *   - the synced row already pairs that content_hash with the bytes the
	 *     file still has (the pairing `handleBlobMissing` relies on): no request;
	 *   - otherwise the server compares the file's v2 plaintext digest with the
	 *     row (`matchAttachmentDigests`, one call for the page) and the match is
	 *     recorded as this path's hash + serverHash, as a download would.
	 *  Only a path whose rows in the page are all live counts (a tombstone
	 *  between them must still trash), keyed to its last row's hash; earlier
	 *  rows of a proven path are superseded and skipped with it. Anything
	 *  unproven, including a backend without the endpoint or a failed call,
	 *  downloads as before. */
	private async proveIdenticalAttachments(rows: SyncChange[]): Promise<Map<string, string>> {
		const proven = new Map<string, string>();
		const lastHash = new Map<string, string>();
		// The last row's plaintext size: a local file of another size cannot
		// hold its bytes, so it is neither read nor hashed (a steady-state
		// poll's remote edits mostly change the size).
		const lastSize = new Map<string, number>();
		const ruledOut = new Set<string>();
		for (const c of rows) {
			if (c.type !== "attachment" || !c.path) continue;
			if (c.deleted || !c.content_hash) ruledOut.add(c.path);
			else {
				lastHash.set(c.path, c.content_hash);
				lastSize.set(c.path, c.size_bytes);
			}
		}
		if (lastHash.size === 0) return proven;
		const switched = this.vaultFence();
		const ask: Array<{ path: string; plaintext_digest: string }> = [];
		const local = new Map<string, { landing: string; hash: number }>();
		// Only once there are attachment rows to check: this loads the wasm core.
		const askServer = await this.api.canMatchAttachmentDigests();
		for (const [path, rowHash] of lastHash) {
			if (ruledOut.has(path) || this.shouldIgnore(path)) continue;
			if (this.refusesInboundFile(path, inboundAttachmentProblem)) continue;
			const landing = this.inboundLandingPath(path);
			const file = this.app.vault.getFileByPath(landing);
			if (!file) continue;
			const size = lastSize.get(path);
			if (typeof size === "number" && file.stat.size !== size) continue;
			// A blob this device saw missing: only the download proves it is
			// back (and clears the issue) or, still missing, re-arms the heal.
			if (this.issues.get(landing)?.category === "blob_missing") continue;
			const stored = this.syncState.get(landing);
			if (!askServer && stored?.serverHash !== rowHash) continue;
			let bytes: ArrayBuffer;
			try {
				bytes = await this.app.vault.readBinary(file);
			} catch (e) {
				// Unreadable here: the download path reports it as it always has.
				devLog().log(
					"pull",
					`identical check: read failed for ${noteRef(path)}: ${errMsg(e, path)}`,
				);
				continue;
			}
			const hash = fnv1aBase64(bytes);
			if (stored?.serverHash === rowHash && stored.hash === hash) {
				proven.set(path, rowHash);
				continue;
			}
			if (!askServer) continue;
			ask.push({ path, plaintext_digest: await plaintextDigestHex(bytes) });
			local.set(path, { landing, hash });
		}
		const byRecord = proven.size;
		if (ask.length > 0) {
			let matches: Map<string, string>;
			try {
				matches = await this.api.matchAttachmentDigests(ask);
			} catch (e) {
				rlog().warn(
					"pull",
					`Attachment identical check failed, downloading instead: ${errMsg(e)} | asked=${ask.length}`,
				);
				matches = new Map();
			}
			if (switched()) return new Map();
			for (const [path, { landing, hash }] of local) {
				const rowHash = lastHash.get(path);
				// A match for any other hash proves a different version.
				if (rowHash === undefined || matches.get(path) !== rowHash) continue;
				this.patchSyncedRow(landing, { hash, serverHash: rowHash });
				proven.set(path, rowHash);
			}
		}
		if (proven.size > 0)
			rlog().info(
				"pull",
				`Attachments already identical, not downloaded: ${proven.size} | by_record=${byRecord} by_server=${proven.size - byRecord} asked=${ask.length}`,
			);
		return proven;
	}

	/** Apply a remote attachment change to the vault.
	 *  If contentBase64 is provided (from WebSocket), use it directly. Otherwise fetch it.
	 *  Returns true when a file was actually created, modified, or trashed. */
	async applyAttachmentChange(
		change: AttachmentChange,
		contentBase64?: string,
		contentBytes?: ArrayBuffer,
		/** The feed row's seq, for a tombstone (`serverTombstones`). */
		seq?: number,
	): Promise<boolean> {
		if (this.shouldIgnore(change.path)) return false;
		if (this.refusesInboundFile(change.path, inboundAttachmentProblem)) return false;

		// Fetched from the server's path (`change.path`), landed and recorded
		// where the file lives here (see inboundLandingPath).
		const normalized = change.deleted
			? normalizePath(change.path)
			: this.inboundLandingPath(change.path);

		if (change.deleted) {
			const existing = this.app.vault.getFileByPath(normalized);
			if (existing) {
				await this.applyRemoteRemoval(existing, { dropBase: false, seq });
				rlog().info("pull", `Attachment deleted: ${noteRef(change.path)}`);
				return true;
			}
			return false;
		}

		// Fetch content if not provided
		let serverHash = change.content_hash;
		let resolvedBase64 = contentBase64;
		let resolvedBytes = contentBytes;
		if (resolvedBase64 === undefined && resolvedBytes === undefined) {
			// A download is seconds long. Landed after a switch, its row would
			// tell the new vault this file is synced, and that vault's next
			// reconcile trashes it as server-deleted.
			const switched = this.vaultFence();
			let fetched: AttachmentDetail;
			try {
				fetched = await this.api.getAttachment(change.path);
			} catch (e) {
				if (switched()) return false;
				if (isVerifyPending(e)) {
					// Not a failure: the server is still verifying a fresh upload. The
					// cursor has moved past this row (or will), so rewind it to just
					// before so the next replay re-serves it. Without a seq (socket
					// event) the next pull or reconcile re-delivers it.
					if (seq !== undefined)
						this.seqRewindFloor = Math.min(
							this.seqRewindFloor ?? seq - 1,
							Math.max(0, seq - 1),
						);
					rlog().info(
						"pull",
						`Attachment verify pending, will retry: ${noteRef(change.path)}`,
					);
					return false;
				}
				if (!isBlobMissing(e)) throw e;
				await this.handleBlobMissing(normalized, change.content_hash, e);
				return false;
			}
			if (switched()) return false;
			resolvedBase64 = fetched.content_base64;
			resolvedBytes = fetched.bytes;
			// Prefer the value that came WITH the bytes we are about to write:
			// it describes exactly this payload, whereas `change.content_hash`
			// describes whatever the event announced.
			serverHash = fetched.content_hash ?? serverHash;
		}
		// Track the synced bytes so a later push echo-suppresses instead of
		// re-uploading this attachment (keyed identically to the push side:
		// fnv1a over the base64, which fnv1aBase64 computes from raw bytes
		// without building the string). Only base64 needs decoding.
		let buffer: ArrayBuffer;
		let hash: number;
		if (resolvedBytes !== undefined) {
			buffer = resolvedBytes;
			hash = fnv1aBase64(resolvedBytes);
		} else if (resolvedBase64 !== undefined) {
			buffer = base64ToArrayBuffer(resolvedBase64);
			hash = fnv1a(resolvedBase64);
		} else {
			throw new Error(`Attachment download carried no content: ${noteRef(change.path)}`);
		}
		const existing = this.app.vault.getFileByPath(normalized);
		// Recording the SERVER's hash is what lets the next broadcast for this
		// path be answered without re-downloading the blob (Engram#961). Merge,
		// never replace: a bare `set` would drop it again on the following
		// write, which is the same bug that kept force-push unprovable.
		const rowPatch = serverHash ? { hash, serverHash } : { hash };
		// Runs only once the vault holds these bytes. The server served them, so
		// a blob_missing issue is stale now, and not before: a failed write must
		// leave it visible.
		const settle = () => {
			this.patchSyncedRow(normalized, rowPatch);
			if (this.issues.get(normalized)?.category === "blob_missing")
				this.issues.clear(normalized);
		};

		if (existing) {
			// Skip if content is identical — prevents modify event and push-back loop
			if (existing.stat.size === buffer.byteLength) {
				const localBuffer = await this.app.vault.readBinary(existing);
				if (this.arrayBuffersEqual(localBuffer, buffer)) {
					settle();
					rlog().info(
						"pull",
						`Attachment unchanged: ${noteRef(change.path)} | bytes=${buffer.byteLength}`,
					);
					return false;
				}
			}
			this.markRecentlyFlushed(normalized);
			await this.app.vault.modifyBinary(existing, buffer);
			settle();
			rlog().info(
				"pull",
				`Attachment applied: ${noteRef(change.path)} | bytes=${buffer.byteLength}`,
			);
			return true;
		}
		await this.createBinaryFileWithFolders(normalized, buffer);
		settle();
		rlog().info(
			"pull",
			`Attachment created: ${noteRef(change.path)} | bytes=${buffer.byteLength}`,
		);
		return true;
	}

	/** `pushFile`, with its outcome spelled out instead of folded into a
	 *  boolean. `failed` carries whether retrying can help: 408, 429, 5xx and
	 *  no response at all are transient; any other refusal (400, 401, 402, 403,
	 *  404, 409, 413, 415, 422 ...) is definitive. `refused` (never sent: plan
	 *  skip, plan pre-gate, standing park) is definitive too. `not_sent` is only
	 *  a push that did not run now but would later (in flight, deferred). */
	private async pushOutcome(
		file: TFile,
		force: boolean,
		route: "any" | "server",
	): Promise<PushOutcome> {
		let report: PushReport | undefined;
		const ok = await this.pushFile(
			file,
			force,
			false,
			undefined,
			(r) => {
				report = r;
			},
			route,
		);
		if (ok) return { kind: "sent_ok" };
		if (!report) return { kind: "not_sent" };
		if (report.kind === "refused") return { kind: "refused" };
		const { status, terminal } = categorizeError(report.error);
		const transient =
			!terminal &&
			(status === undefined || status === 408 || status === 429 || status >= 500);
		return { kind: "failed", status, transient };
	}

	/** The server kept this attachment's row but lost its bytes (410
	 *  blob_missing, engram-app/Engram#2159). Terminal: never retried as a
	 *  pull, and the local file is never touched. If the local copy is provably
	 *  the bytes the row describes, re-upload it so the server heals from this
	 *  device (backend #2160 writes identical bytes onto a row whose blob is
	 *  missing); otherwise, or until the heal takes, park a visible issue.
	 *
	 *  The proof has to be server evidence: the row's content_hash is an HMAC
	 *  this client cannot compute. The synced row pairs the serverHash of our
	 *  last converge with the fnv hash of the bytes we held then, so the row
	 *  hash matching that serverHash AND the file still hashing the same proves
	 *  it. An unknown row hash proves nothing, and uploading then could replace
	 *  newer content the server is able to restore.
	 *
	 *  Bounded, because a replay from cursor 0 can hit thousands of these at
	 *  once (the #2159 vault had 7,440). `blobHeal` (persisted on the synced
	 *  row, per row hash) counts heal pushes: a definitive outcome (healed, the
	 *  copy differs, the push refused for good, or the server still 410s after
	 *  taking the bytes) settles it; a transient one (network or 5xx on the
	 *  push or the confirming GET) leaves it retryable, at most
	 *  BLOB_HEAL_MAX_ATTEMPTS pushes in all. A failed local read counts nothing.
	 *  BLOB_HEAL_PUSHES_PER_PASS caps the pushes one catch-up pass may start,
	 *  and a proven row past it keeps its issue for `drainPendingBlobHeals`.
	 *  The claim on the path is taken synchronously, before the first await,
	 *  so a live event and the drain racing on one path cannot both push. */
	private async handleBlobMissing(
		normalized: string,
		rowHash: string | undefined,
		cause: unknown,
	): Promise<void> {
		const file = this.app.vault.getFileByPath(normalized);
		const synced = this.syncState.get(normalized);
		// Cheap checks first: past the budget, settled, or out of attempts for
		// this row hash, the file is never read (a 7,000-row replay must not hash
		// every file).
		const candidate =
			file !== null &&
			rowHash !== undefined &&
			synced?.serverHash === rowHash &&
			this.blobHealEligible(normalized, synced, rowHash) &&
			this.blobHealsThisPass < this.blobHealBudget;
		let local:
			| "absent"
			| "unread"
			| "unreadable"
			| "matches"
			| "differs"
			| "unhealed"
			| "refused" = file ? "unread" : "absent";
		if (candidate) {
			this.blobHealsInFlight.add(normalized);
			try {
				local = await this.healMissingBlob(file, normalized, rowHash, synced);
				if (local === "matches") return;
			} finally {
				this.blobHealsInFlight.delete(normalized);
			}
		}
		// A standing refusal (park, plan limit, auth) stays the visible reason:
		// replacing a park with blob_missing would un-park the file and let the
		// next sweep re-send it just to be refused again.
		const standing = this.issues.get(normalized);
		if (
			standing &&
			standing.category !== "blob_missing" &&
			issueDisposition(standing.category) !== "transient"
		) {
			rlog().warn(
				"pull",
				`Attachment blob missing on server: ${noteRef(normalized)} | local=${local} | kept=${standing.category}`,
			);
			return;
		}
		const classified = categorizeError(cause);
		const now = Date.now();
		this.issues.record({
			path: normalized,
			kind: "attachment",
			category: classified.category,
			status: classified.status,
			message: classified.message,
			...(rowHash ? { rowHash } : {}),
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		rlog().warn(
			"pull",
			`Attachment blob missing on server: ${noteRef(normalized)} | local=${local}`,
		);
	}

	/** Whether `rowHash` may still get a heal push on `path`: not claimed by a
	 *  heal in flight, not settled, and under BLOB_HEAL_MAX_ATTEMPTS. */
	private blobHealEligible(path: string, row: FileSyncState, rowHash: string): boolean {
		if (this.blobHealsInFlight.has(path)) return false;
		const h = row.blobHeal;
		return h?.rowHash !== rowHash || (!h.done && h.attempts < BLOB_HEAL_MAX_ATTEMPTS);
	}

	/** One heal attempt for a claimed candidate. Returns "matches" only when
	 *  the server is proven to serve the blob again ("unhealed" when the copy
	 *  matched but the heal did not take). Every outcome but an unreadable file
	 *  is recorded on `blobHeal`; that one is left eligible for a later pass. */
	private async healMissingBlob(
		file: TFile,
		normalized: string,
		rowHash: string,
		synced: FileSyncState,
	): Promise<"unreadable" | "matches" | "differs" | "unhealed" | "refused"> {
		let localHash: number;
		try {
			localHash = fnv1aBase64(await this.app.vault.readBinary(file));
		} catch (e) {
			rlog().warn(
				"pull",
				`Heal read failed: ${noteRef(normalized)} | ${errMsg(e, normalized)}`,
			);
			return "unreadable";
		}
		const prior = synced.blobHeal?.rowHash === rowHash ? synced.blobHeal.attempts : 0;
		const settle = (attempts: number, done: boolean) =>
			this.patchSyncedRow(normalized, { blobHeal: { rowHash, attempts, done } });
		// This copy can never heal that row hash.
		if (localHash !== synced.hash) {
			settle(prior, true);
			return "differs";
		}
		this.blobHealsThisPass += 1;
		settle(prior + 1, false);
		const before = this.syncState.get(normalized);
		rlog().warn(
			"pull",
			`Attachment blob missing on server, re-uploading: ${noteRef(normalized)}`,
		);
		// Forced: the local echo guard would skip these unchanged bytes, which are
		// exactly the ones the server needs back. A 200 alone proves nothing (a
		// backend without the heal answers 200 and keeps no bytes), so only a
		// follow-up GET that serves the blob counts.
		// The server route, never direct: the device holding the bytes is
		// usually the uploader, on the same build, so a direct retry of a write
		// that failed its read-back would loop (spec 2026-12-09 section 4).
		const pushed = await this.pushOutcome(file, true, "server");
		if (pushed.kind === "not_sent") {
			// Nothing went out (a user edit's push holds the path, say): refund the
			// attempt and the budget slot, and leave the row eligible.
			this.blobHealsThisPass -= 1;
			this.patchSyncedRow(normalized, { blobHeal: synced.blobHeal });
			return "unhealed";
		}
		if (pushed.kind === "refused") {
			// The plan or a standing park forbids this upload, and pushFile has
			// already put that reason in the Sync Center: keep it (overwriting a
			// park un-parks it, and the next sweep re-sends megabytes to be refused
			// again). Settled: retrying cannot help. Both clearing events re-upload
			// on their own: a plan upgrade runs resyncSkippedAttachments (which
			// bypasses the gate, and that upload heals the blob too), and a file
			// change moves the park stamp but also breaks this proof.
			this.patchSyncedRow(normalized, {
				blobHeal: { rowHash, attempts: prior, done: true },
			});
			return "refused";
		}
		const served = pushed.kind === "sent_ok" ? await this.attachmentServes(normalized) : null;
		if (served === "yes") {
			settle(prior + 1, true);
			rlog().info("pull", `Attachment blob healed from this device: ${noteRef(normalized)}`);
			return "matches";
		}
		// Not healed: undo pushFile's stamp so the row still says what we knew.
		if (before) this.syncState.set(normalized, before);
		// Settled for good on a definitive refusal, or a server that took the
		// bytes and still 410s; a transient failure leaves it retryable.
		const definitive = pushed.kind === "failed" ? !pushed.transient : served === "missing";
		settle(prior + 1, definitive);
		return "unhealed";
	}

	/** Whether the server now serves this attachment's bytes ("missing" on
	 *  another 410 blob_missing, "transient" on any other failure). Downloads
	 *  them: the cost of proving a heal, bounded by BLOB_HEAL_PUSHES_PER_PASS. */
	private async attachmentServes(path: string): Promise<"yes" | "missing" | "transient"> {
		try {
			await this.api.getAttachment(path);
			return "yes";
		} catch (e) {
			rlog().warn("pull", `Heal check failed: ${noteRef(path)} | ${errMsg(e, path)}`);
			return isBlobMissing(e) ? "missing" : "transient";
		}
	}

	/** Spend what is left of this pass's heal budget on rows that were proven
	 *  candidates but fell past an earlier pass's budget. The queue is the open
	 *  blob_missing issues themselves (already persisted, one per file, so it is
	 *  bounded by the vault): an entry drops out once its file is gone, its row
	 *  hash moved (the synced serverHash no longer equals the hash the 410 was
	 *  recorded against), or it is settled for that hash. Each entry re-GETs
	 *  first: the server may have restored it, and the heal path needs a fresh
	 *  410 anyway. At most the leftover budget of entries is touched per pass. */
	private async drainPendingBlobHeals(): Promise<void> {
		let left = this.blobHealBudget - this.blobHealsThisPass;
		for (const issue of this.issues.all()) {
			if (left <= 0) return;
			if (issue.category !== "blob_missing" || !issue.rowHash) continue;
			// Never healable: the row is refused at this path, so the issue is false.
			if (this.refusesInboundFile(issue.path, inboundAttachmentProblem)) {
				this.issues.clear(issue.path);
				continue;
			}
			const synced = this.syncState.get(issue.path);
			if (
				synced?.serverHash !== issue.rowHash ||
				!this.blobHealEligible(issue.path, synced, issue.rowHash) ||
				!this.app.vault.getFileByPath(issue.path)
			)
				continue;
			left -= 1;
			try {
				await this.applyAttachmentChange({
					path: issue.path,
					mime_type: "",
					size_bytes: 0,
					mtime: 0,
					updated_at: "",
					deleted: false,
					content_hash: issue.rowHash,
				});
			} catch (e) {
				rlog().warn(
					"pull",
					`Pending heal skipped: ${noteRef(issue.path)} | ${errMsg(e, issue.path)}`,
				);
			}
		}
	}

	/** Start a catch-up pass's budget of heal uploads. */
	private beginBlobHealPass(): void {
		this.blobHealsThisPass = 0;
	}

	/** Create a note's file at `normalized` -- or MOVE it there, if the note this
	 *  path now claims already has a file somewhere else.
	 *
	 *  Every path that materializes a note funnels through here, which is why the
	 *  check belongs here and not in any one of them. A remote rename arrives as
	 *  identity first, and several paths race to put bytes at the new location:
	 *  the id-keyed mover, the discovery create, the CRDT flush. Whichever wins,
	 *  the others see an occupied target and fall back to create-here +
	 *  trash-there. The bytes end up right and the FILE does not: Obsidian sees a
	 *  brand-new note, so open tabs close, backlinks re-resolve and the creation
	 *  date resets. That is the "it makes a new file and deletes the other one"
	 *  report, and it is the same report whichever path happened to win.
	 *
	 *  Obsidian does have the function this wants -- `vault.rename` -- but no
	 *  caller could reach it, because by the time anyone knew the new path they
	 *  had already lost the old one. Resolving the note's id back to its current
	 *  file is what makes the move expressible at all.
	 *
	 *  `vault.rename`, not `fileManager.renameFile`: the server rewrote links for
	 *  a rename it originated, and renameFile would rewrite them again (the
	 *  exactly-one-rewriter invariant). renameFile would be correct only against
	 *  a server that does not rewrite at all. */
	/** Write a note's file (modify it, or create it with its folders) and
	 *  return what went to disk, null when nothing did, or undefined
	 *  when the file no longer holds `still` (then nothing is written). The one
	 *  write path for CRDT notes (`writeCrdtNote`); see `textForWrite`. */
	private async writeNoteFile(
		normalized: string,
		file: TAbstractFile | null,
		content: string,
		latest?: () => Promise<string | null>,
		mark?: (text: string) => void,
		still = "",
		tried?: WriteTry,
	): Promise<NoteWrite | null | undefined> {
		this.assertInboundPath(normalized, "file");
		if (!(file instanceof TFile)) {
			return this.arrivals.run(normalized, tried?.id, () =>
				this.createFileWithFolders(normalized, content, latest, mark, tried),
			);
		}
		const text = await this.textForWrite(content, latest, mark);
		const wrote = await this.replaceIfStill(file, still, text);
		return wrote ? { disk: text, synced: text } : undefined;
	}

	/** THE way server text gets over a file's text: replaced only while it is
	 *  exactly `still`; false when it is not. `process` compares and writes in one
	 *  step (and keeps an open editor's scroll position); without it (old
	 *  Obsidian) a small gap between the two stays. */
	private async replaceIfStill(file: TFile, still: string, text: string): Promise<boolean> {
		assertVaultPath(file.path, "write");
		if (this.app.vault.process) {
			let wrote = false;
			await this.app.vault.process(file, (now) => {
				wrote = sameBytes(now, still);
				return wrote ? text : now;
			});
			return wrote;
		}
		if (!sameBytes(await this.app.vault.cachedRead(file), still)) return false;
		await this.app.vault.modify(file, text);
		return true;
	}

	/** `replaceIfStill` for the writes that did not read the file themselves (a
	 *  moved file, a lost create race, a REST-only note): the text there is kept
	 *  first when it is an edit (`takeInUnseen`). Null when the file kept changing
	 *  or its edit could not be kept: nothing was written.
	 *  `checked`: the text the caller has already dealt with. */
	private async replaceKeepingEdits(
		file: TFile,
		content: string,
		opts: {
			latest?: () => Promise<string | null>;
			mark?: (text: string) => void;
			checked?: string;
			/** The text the caller has just read, not dealt with yet. */
			read?: string;
			/** The file appeared under a create: text no sync recorded counts too. */
			raced?: boolean;
		} = {},
	): Promise<string | null> {
		const normalized = normalizePath(file.path);
		let seen = opts.checked;
		for (let round = 0; round < HELD_TEXT_ROUNDS; round++) {
			const disk =
				round > 0
					? await this.app.vault.read(file)
					: (opts.checked ?? opts.read ?? (await this.app.vault.cachedRead(file)));
			if (disk !== opts.checked) {
				const server = (await opts.latest?.()) ?? content;
				const raced = opts.raced === true && this.holdsLocalText(normalized, server, disk);
				// Only text that comes from the doc brings back what the doc took in.
				const noteId = opts.latest && !raced ? this.noteIdMap?.get(normalized) : undefined;
				const changed = raced || (seen !== undefined && seen !== disk);
				if ((await this.takeInUnseen(normalized, file, noteId, disk, changed)) === "leave")
					return null;
			}
			seen = disk;
			const text = await this.textForWrite(content, opts.latest, opts.mark);
			if (await this.replaceIfStill(file, disk, text)) return text;
		}
		return null;
	}

	/** The text for ONE disk call, asked immediately before it (Engram#2271):
	 *  `latest` (a CRDT note's doc text) over the caller's `content`, so a
	 *  write that runs after an await, or after another write, never lands a
	 *  snapshot the doc has moved past. `mark` registers it as in flight. */
	private async textForWrite(
		content: string,
		latest?: () => Promise<string | null>,
		mark?: (text: string) => void,
	): Promise<string> {
		const text = (await latest?.()) ?? content;
		mark?.(text);
		return text;
	}

	/** A file that just followed its identity from `from` to `to` may carry
	 *  an edit this device has not pushed. The id map moves first and the file
	 *  after, so an edit seen in between finds the old path unmapped: its push
	 *  is refused and queued with no note id ("Mint refused but edit
	 *  PRESERVED"). Writing the server's text over the moved file then lost that
	 *  edit (e2e test_107, restart case). Resolved like any disk-vs-server
	 *  divergence, against the merge base (the text this device last synced):
	 *  - disk at the base, or equal to the server: null, the caller writes the
	 *    server's text as before;
	 *  - a sure merge (`mergeSure`): the merged text is written and
	 *    pushed, and the queued edit follows the note to its new path. When
	 *    only the path moved on the server, the merge IS the local edit;
	 *  - no sure merge: null (the server's text is written) after the local
	 *    text is kept beside it as a conflict copy.
	 *  No base text: the synced hash decides, but only a MATCH counts as "the
	 *  server is unchanged". A CRDT note's recorded hash need not equal the
	 *  text it wrote, so a mismatch proves nothing; trusting it turned a
	 *  path-only move into a keep-both (e2e run 43846246580). The base text
	 *  is the real answer and is preferred. */
	private async keepUnpushedEditOnMove(
		from: string,
		to: string,
		file: TFile,
		serverText: string,
		disk: string,
		round = 0,
	): Promise<string | null> {
		if (disk === serverText) return null;
		const baseText = this.baseStore?.get(to)?.content ?? this.baseStore?.get(from)?.content;
		let merged: string | null = null;
		if (baseText !== undefined) {
			if (disk === baseText) return null;
			merged = mergeSure(baseText, disk, serverText);
		} else {
			const row = this.syncState.get(to) ?? this.syncState.get(from);
			if (row === undefined || row.hash === fnv1a(disk)) return null;
			// The server holds exactly what was synced: only the path moved.
			if (row.hash === fnv1a(serverText)) merged = disk;
		}
		if (merged === null) {
			const copy = await this.keepHeldText(to, disk);
			rlog().warn(
				"conflict",
				`Moved note had an unpushed edit that does not merge: keep-both | ${noteRef(to)} copy=${noteRef(copy)}`,
			);
			return null;
		}
		rlog().warn(
			"push",
			`Moved note kept its unpushed edit (merged): ${noteRef(from)} -> ${noteRef(to)}`,
		);
		if (merged !== disk && !(await this.replaceIfStill(file, disk, merged))) {
			// Saved again meanwhile: the same question about the newer text.
			if (round >= HELD_TEXT_ROUNDS) throw new Error("the file keeps changing");
			const now = await this.app.vault.read(file);
			return this.keepUnpushedEditOnMove(from, to, file, serverText, now, round + 1);
		}
		const queued = this.queue.get(from, this.settings.vaultId ?? undefined);
		const id = this.noteIdMap?.get(to);
		if (queued && id) await this.requeueAtCurrentPath({ ...queued, noteId: id });
		this.rememberFileFor(to);
		this.handleModify(file);
		return merged;
	}

	/** Returns what was written, or null when nothing was: the create race was
	 *  lost by an empty body, or the file there holds an edit that could not be
	 *  kept (`replaceKeepingEdits`). `latest`/`mark`: see `textForWrite`; every
	 *  disk call here (the move, the create, the race fallback) uses it.
	 *  `tried.gone`: the note was deleted meanwhile. The delete found no file, or
	 *  trashed it, so this must not leave one: nothing would ever remove it (#902). */
	private async createFileWithFolders(
		normalized: string,
		content: string,
		latest?: () => Promise<string | null>,
		mark?: (text: string) => void,
		tried?: Pick<WriteTry, "id" | "gone">,
	): Promise<NoteWrite | null> {
		const gone = () => tried?.gone?.() === true;
		this.assertInboundPath(normalized, "file");
		const moved = this.fileMovedByPendingOp(normalized);
		if (moved) {
			const text = await this.replaceKeepingEdits(moved, content, { latest, mark });
			if (text === null) return null;
			this.rememberFileFor(moved.path);
			return { disk: text, synced: text };
		}
		const folder = normalized.includes("/")
			? normalized.substring(0, normalized.lastIndexOf("/"))
			: "";
		if (folder) {
			await this.ensureFolder(folder);
		}
		// Where did the note claiming this path come from? NOT asked of the map:
		// the map has already been moved, so it answers `normalized` for this id
		// and the old name is gone from it. `relocatedFrom` is the only remaining
		// record, captured at the instant identity moved.
		// One at a time per target: a second write for the same note re-checks
		// after the first moved the file, finds nothing left to move, and
		// takes the create below (its race fallback modifies the moved file).
		const followed = await this.identityMoves.run(normalized, async () => {
			const cameFrom =
				this.relocatedFrom.get(normalized)?.from ?? this.staleOriginFor(normalized);
			if (!cameFrom || cameFrom === normalized) return undefined;
			// Another note may have taken the old name since. Its text is then no
			// edit of this note: left unsynced, it was sent over this note's text.
			const mover = this.noteIdMap?.get(normalized);
			const foreign = !!mover && this.heldByAnother(cameFrom, mover);
			const existing = this.app.vault.getFileByPath?.(cameFrom);
			if (!existing || this.app.vault.getAbstractFileByPath?.(normalized)) return undefined;
			await this.renameFollowingIdentity(cameFrom, normalized);
			// Re-check rather than assume: a failed move falls through to the
			// create below, which is the old behaviour and still converges.
			const moved = this.app.vault.getFileByPath?.(normalized);
			if (!moved) return undefined;
			const checked = await this.app.vault.cachedRead(moved);
			if (gone() && tried?.id) {
				await this.takeAwayLate(moved, tried.id, content);
				return null;
			}
			if (foreign) {
				// Whose edit it is cannot be told: neither note may take it in, and
				// it may not be lost either. In a copy, unless one of them has it.
				const known =
					checked === content ||
					this.isUnchangedSynced(normalized, checked) ||
					this.isUnchangedSynced(cameFrom, checked);
				if (!known) await this.keepHeldText(normalized, checked);
			} else {
				const kept = await this.keepUnpushedEditOnMove(
					cameFrom,
					normalized,
					moved,
					content,
					checked,
				);
				if (kept !== null) return { disk: kept, synced: content };
			}
			const text = await this.replaceKeepingEdits(moved, content, { latest, mark, checked });
			if (text === null) return null;
			this.rememberFileFor(normalized);
			return { disk: text, synced: text };
		});
		if (followed !== undefined) return followed;
		let late: { file: TFile; text: string } | undefined;
		try {
			const text = await this.textForWrite(content, latest, mark);
			if (gone()) {
				await this.removeEmptyFolders(normalized);
				return null;
			}
			const made = await this.app.vault.create(normalized, text);
			if (gone()) late = { file: made, text };
			else {
				// The load-bearing call. A note received this session is created here
				// and nowhere else, so without this the registry only ever knows notes
				// that were on disk at startup -- which is exactly the hole e2e
				// test_93 fell through while a manual test on an older note passed.
				this.rememberFileFor(normalized);
				return { disk: text, synced: text };
			}
		} catch (e) {
			// Not its file to write any more, whoever won.
			if (gone()) return null;
			// A concurrent materialization path (pull vs WS delivery) can create
			// this file between the caller's existence check and our create —
			// vault.create then rejects "File already exists." (e2e round 5,
			// run 28919928915 catch-up bursts). The body landing on disk is the
			// goal, so degrade to modify with the same content; rethrow the rest.
			const raced = this.app.vault.getAbstractFileByPath(normalized);
			if (raced instanceof TFile) {
				// An empty body never overwrites what the winner wrote. It started
				// with no file on disk, so flushFromCrdt's empty-write guard never
				// ran; a real remote clear arrives with the file present and goes
				// through that guard (backend e2e test_bidirectional_multi_file).
				if (
					content.trim() === "" &&
					(await this.app.vault.cachedRead(raced)).trim() !== ""
				) {
					rlog().warn(
						"crdt",
						`empty create lost the create race; kept the winner's body for ${noteRef(normalized)}`,
					);
					return null;
				}
				// The winner wrote first: this write lands after it, so it must hold
				// the newest text, not the snapshot this create started with.
				const text = await this.replaceKeepingEdits(raced, content, {
					latest,
					mark,
					raced: true,
				});
				if (text === null) return null;
				this.rememberFileFor(normalized);
				return { disk: text, synced: text };
			}
			throw e;
		}
		// Outside the `try`: when this fails, no create was lost to a race.
		if (tried?.id) await this.takeAwayLate(late.file, tried.id, late.text);
		return null;
	}

	/** Create a binary file, ensuring parent folders exist. */
	private async createBinaryFileWithFolders(
		normalized: string,
		data: ArrayBuffer,
	): Promise<void> {
		this.assertInboundPath(normalized, "file");
		const moved = this.fileMovedByPendingOp(normalized);
		if (moved) {
			this.markRecentlyFlushed(moved.path);
			await this.app.vault.modifyBinary(moved, data);
			return;
		}
		const folder = normalized.includes("/")
			? normalized.substring(0, normalized.lastIndexOf("/"))
			: "";
		if (folder) {
			await this.ensureFolder(folder);
		}
		this.markRecentlyFlushed(normalized);
		await this.app.vault.createBinary(normalized, data);
	}

	/** The file a pending folder op of ours moved away from `path`, if any.
	 *  Until the op is acked the server still names the old path, so an
	 *  inbound write (a peer's edit, a fan-out flush, a catch-up row) can
	 *  arrive for it. Creating a file there forked the note: a second file at
	 *  the old path while the moved one lacked the edit, and a non-bijective
	 *  id map (e2e runs 43862890570, 43881468416). Every inbound create goes
	 *  through the two create helpers, so this one check covers them all: the
	 *  write lands in the moved file instead. */
	private fileMovedByPendingOp(path: string): TFile | null {
		const normalized = normalizePath(path);
		const at = this.inboundLandingPath(normalized);
		if (at === normalized) return null;
		const file = this.app.vault.getAbstractFileByPath(at);
		return file instanceof TFile ? file : null;
	}

	/** Where an inbound write for `path` lands on this device: `path`, unless
	 *  our pending folder op moved the file away from it (the moved file
	 *  exists, nothing is at `path`). Until the op is acked the server still
	 *  names the old path. The ONE decision for it: applyChange,
	 *  applyAttachmentChange and writeCrdtNote resolve through it up front, so
	 *  the bytes, the sync row, the base and the unpushed-edit checks all
	 *  meet the moved file (review @ 23b5eee2 MEDIUM-2: the redirect lived
	 *  in the create helpers only, and the callers recorded at the old path).
	 *  The create helpers keep `fileMovedByPendingOp` as a backstop. */
	private inboundLandingPath(path: string): string {
		const normalized = normalizePath(path);
		const to = this.folderOps.movedPathFor(normalized);
		if (to === null || this.app.vault.getAbstractFileByPath(normalized)) return normalized;
		if (!(this.app.vault.getAbstractFileByPath(to) instanceof TFile)) return normalized;
		rlog().anomaly("sync", "pending_op_old_path_write");
		rlog().warn(
			"pull",
			`Write for a path our pending folder op moved, applied to the moved file: ${noteRef(normalized)} -> ${noteRef(to)}`,
		);
		return to;
	}

	/** Recursively create folder if it doesn't exist. */
	private async ensureFolder(rawPath: string): Promise<void> {
		const path = cleanFolderPath(rawPath);
		if (!path) return;
		this.assertInboundPath(path, "folder");
		await this.makeFolders(path);
	}

	/** Make `path` and its parents, marked as ours. No check of the path. */
	private async makeFolders(path: string): Promise<void> {
		if (this.app.vault.getAbstractFileByPath(path)) return;
		if (path.includes("/")) await this.makeFolders(parentOf(path));

		// Marked before the call: the vault `create` event can dispatch inside it.
		// A lost or late event leaves the mark at most ECHO_COOLDOWN_MS; expiry
		// fails safe (the create then reads as user-made: folder kept).
		this.files.mark(normalizePath(path), "engineCreated", ECHO_COOLDOWN_MS);
		try {
			await this.app.vault.createFolder(path);
		} catch (e) {
			this.files.clearMarker(normalizePath(path), "engineCreated");
			// Check-then-create races a concurrent materialization of a sibling
			// note into the same new folder: N notes delivered in a burst each
			// ensureFolder the same path and the losers reject "Folder already
			// exists." (e2e test_34, run 28919928915 — the dropped note then
			// missed the 30s delivery window). Losing the race means the folder
			// IS there — the outcome we wanted — so swallow ONLY that case.
			if (this.app.vault.getAbstractFileByPath(path)) return;
			if (/already exists/i.test(errMsg(e))) return;
			throw e;
		}
	}

	/** Live-sync entry for a server-side folder-marker change (folders.batch
	 *  channel event). Re-polls /folders/explicit and materializes new empty
	 *  folders immediately instead of waiting for the next pull. A rename
	 *  (sent only with folder_ops off, where no folder_changed follows) leaves
	 *  its old folder the same way folder_changed does (`leaveMovedFolder`),
	 *  else an explicit folder under it pins the emptied old path. After a
	 *  GOOD re-poll (this one or the next, `leaveRenamedFolders`), whose fresh
	 *  list is the authority: a batch has no seq and no serial lane, so a late
	 *  one (renamed and back) must not leave a folder the server lists again.
	 *  Re-reads are coalesced (`folderResync`): every device gets one
	 *  broadcast per create batch, so a burst of N costs two reads, not N. */
	async resyncFolders(batch: FoldersBatch = {}): Promise<void> {
		if (this.syncBlocked) return;
		const from =
			batch.op === "rename" && typeof batch.from === "string"
				? cleanFolderPath(batch.from)
				: "";
		const to = typeof batch.folder === "string" ? cleanFolderPath(batch.folder) : "";
		// Case-only rename: on a case-insensitive disk both names are one
		// directory, and leaving the old one would trash the new.
		if (from && !this.shouldIgnore(from) && from.toLowerCase() !== to.toLowerCase()) {
			// Applied after the next GOOD poll (`leaveRenamedFolders`), this one
			// or a later one: a failed re-poll must not lose it.
			this.pendingFolderLeaves.add(from);
		}
		const switched = this.vaultFence();
		await this.folderResync();
		// An empty folder's delete sends no folder_changed.
		if (batch.op === "delete" && !switched()) this.folderFreed();
	}

	/** One explicit-list read at a time plus one trailing read for every
	 *  broadcast that arrived during it. The trailing read starts after the
	 *  last broadcast, so the final server state is always read; each read is
	 *  still its own numbered poll (`fenceOwnFolderWrites`). */
	private folderResync = createCoalescedRunner(async () => {
		if (this.syncBlocked) return;
		await this.syncExplicitFolders();
	});

	/** Pull the server's explicit empty-folder markers, persist them, and
	 *  materialize each on disk. Skips ignored paths (so we never recreate
	 *  .obsidian/, .trash/, .git/, or user-ignored folders). Failures are
	 *  warn-logged and swallowed — folder sync is best-effort, doesn't fail
	 *  the broader pull. */
	private async syncExplicitFolders(): Promise<void> {
		if (!this.explicitFolders) return;
		const poll = ++this.folderPolls;
		this.activeFolderPolls.add(poll);
		try {
			await this.pullExplicitFolders(poll);
		} finally {
			this.activeFolderPolls.delete(poll);
			this.pruneFolderWrites();
		}
	}

	private async pullExplicitFolders(poll: number): Promise<void> {
		if (!this.explicitFolders) return;
		// Adopted after a switch, the old vault's list becomes the new vault's
		// tracked set, and the new vault's next pass trashes every folder on it
		// that the new vault does not list.
		const switched = this.vaultFence();
		// Owed deletes this list can settle: not those whose create is still
		// running, which may land after the list was read.
		const settled = [...this.failedFolderDeletes].filter(
			(p) => ![...this.sentFolderCreates].some((sent) => sent.has(p)),
		);
		let names: string[];
		try {
			names = await this.api.listExplicitFolders();
		} catch (e) {
			devLog().log("pull", `listExplicitFolders failed: ${errMsg(e)}`);
			rlog().warn("pull", `listExplicitFolders failed: ${errMsg(e)}`);
			return;
		}
		if (switched()) return;
		// Nothing left to delete: kept, it would delete a folder made there later
		// on another device. The server's own list, before the fence edits it.
		if (settled.length > 0) {
			const onServer = new Set(names.map(cleanFolderPath));
			for (const p of settled) if (!onServer.has(p)) this.failedFolderDeletes.delete(p);
		}
		names = this.fenceOwnFolderWrites(names, poll);

		// Online again: send the creates that failed (an offline local create
		// or rename), so the list below names them and nothing trashes them.
		const listed = new Set(names);
		// Judged again: a folder that was empty when its create failed may have
		// filled with a dependency tree since. The new place of a moved marker
		// always goes, or its old one is never deleted.
		const uploadable = new Set([
			...this.uploadableFolders(this.failedFolderCreates),
			...this.explicitMoves.values(),
		]);
		const owed = [...this.failedFolderCreates].filter((p) => {
			const keep =
				!listed.has(p) &&
				this.app.vault.getAbstractFileByPath(p) instanceof TFolder &&
				!this.shouldIgnore(p) &&
				uploadable.has(p);
			if (!keep) this.failedFolderCreates.delete(p);
			return keep;
		});
		if (owed.length > 0) {
			names.push(...(await this.createFoldersNow(owed)).landed);
			if (switched()) return;
			// A create of this device's that landed during that await is in the
			// local set but not in this list: fence again, or the trash pass
			// below drops and trashes the folder the user just made.
			names = this.fenceOwnFolderWrites(names, poll);
		}
		if (switched()) return;

		// A folder we previously tracked that the server no longer lists was
		// deleted on another device (web). Trash it locally so the delete
		// propagates. Guarded — only an EMPTY folder still on disk (a note may
		// have since landed inside it) and never an ignored path
		// (.obsidian/, .trash/, …).
		const kept = new Set(names);
		const removed = this.explicitFolders
			.all()
			.filter((prev) => !kept.has(prev) && !this.shouldIgnore(prev));

		// Drop the tracked set to the server's list BEFORE trashing any folder.
		// trashFile dispatches Obsidian's vault "delete" event, which routes to
		// handleFolderDelete; if the folder were still tracked there it would echo
		// a real DELETE /folders back to the server (the folder-level twin of the
		// #970 own-device delete-echo guard). Removing it from the set first makes
		// handleFolderDelete's membership guard suppress the echo — and covers the
		// "user deleted all folders → []" case without a special guard.
		await this.explicitFolders.replaceAll(names);

		// Each dropped name walks up through what it empties
		// (`removeEmptyFolders`, which stops at a folder still listed), so a
		// dropped chain M, M/D, M/D/s goes whole, whatever the list order. A
		// dropped name the list keeps in another case is the same directory on
		// a case-insensitive disk (a case-only rename): never trash it.
		const keptFolded = new Set(names.map((n) => n.toLowerCase()));
		for (const prev of removed) {
			if (switched()) return;
			if (keptFolded.has(prev.toLowerCase())) continue;
			this.droppedExplicitFolders.add(prev);
			try {
				await this.removeEmptyFolders(`${prev}/_`);
			} catch (e) {
				devLog().log("pull", `trash removed folder(${prev}) failed: ${errMsg(e)}`);
			}
		}

		for (const name of names) {
			if (switched()) return;
			if (this.shouldIgnore(name)) continue;
			// Fenced above, but a delete can start during the awaits since: a
			// rename while this loop makes another folder must not re-make it.
			if (this.ownDeleteCovers(name, poll)) continue;
			// The server lists it, so the folder exists now (a user re-made it,
			// e.g. in the web app): no moved-away record may still cover it.
			if (this.isMovedAway(name)) this.forgetMovedAway(name);
			this.droppedExplicitFolders.delete(name);
			// The old marker of a local rename: never re-made on disk, deleted
			// once its new marker landed (`explicitMoves`).
			const movedTo = this.explicitMoves.get(cleanFolderPath(name));
			if (movedTo !== undefined) {
				if (this.owesFolderCreate(movedTo)) continue;
				this.explicitMoves.delete(cleanFolderPath(name));
				this.failedFolderDeletes.add(cleanFolderPath(name));
			}
			// Locally deleted, server delete failed: retry it instead of resurrecting.
			if (this.failedFolderDeletes.has(cleanFolderPath(name))) {
				// Never delete the marker of a folder that exists locally.
				if (this.app.vault.getAbstractFileByPath(name)) {
					this.failedFolderDeletes.delete(cleanFolderPath(name));
					continue;
				}
				const write = this.beginFolderWrite(cleanFolderPath(name), false);
				try {
					await this.api.deleteFolder(name);
					this.failedFolderDeletes.delete(cleanFolderPath(name));
					await this.explicitFolders.delete(name);
					this.endFolderWrite(write, true);
					if (!switched()) this.folderFreed();
					reportFolderDeleteCleared(this.failedFolderDeletes.size);
				} catch (e) {
					this.endFolderWrite(write, false);
					devLog().log("pull", `deleteFolder retry(${name}) failed: ${errMsg(e)}`);
				}
				continue;
			}
			try {
				await this.ensureFolder(name);
			} catch (e) {
				devLog().log("pull", `ensureFolder(${name}) failed: ${errMsg(e)}`);
			}
		}
		// A moved marker the server no longer lists has nothing left to delete.
		const nowListed = new Set(names.map(cleanFolderPath));
		for (const old of [...this.explicitMoves.keys()]) {
			if (!nowListed.has(old)) this.explicitMoves.delete(old);
		}
		await this.leaveRenamedFolders();
	}

	/** Explicit-list polls started so far; numbers each poll. */
	private folderPolls = 0;

	/** Polls whose list is fetched or being applied right now. */
	private activeFolderPolls = this.track(["vault", "destroy"], new Set<number>());

	/** Marker writes this device sent (cleaned path -> the write). A poll
	 *  whose list was read before a write landed can hold the state from
	 *  before it, so for these paths `fenceOwnFolderWrites` lets the local
	 *  answer win: a delete in flight or just landed is not re-made on disk
	 *  (the staging H -> H2 ghost: the create's broadcast poll listed H, the
	 *  engine re-made it, and `seedEmptyFolders` pushed it back), and a
	 *  create just landed is not trashed. Cleared once no running poll is
	 *  older than the write (`pruneFolderWrites`), when the write fails (the
	 *  failed-create and failed-delete sets own it then), and on vault
	 *  switch. */
	private ownFolderWrites = this.track(["vault", "destroy"], new Map<string, FolderWrite>());

	private beginFolderWrite(path: string, present: boolean): FolderWrite {
		const write: FolderWrite = { path, present, landedAt: Number.POSITIVE_INFINITY };
		this.ownFolderWrites.set(path, write);
		return write;
	}

	/** The write answered: landed (polls numbered up to now may predate it)
	 *  or not (forgotten). A newer write to the same path replaces it. */
	private endFolderWrite(write: FolderWrite, landed: boolean): void {
		this.endFolderWrites([write], () => landed);
	}

	/** `endFolderWrite` for a batch: one prune for all of them, not one walk
	 *  of the map per write (500 x 500 steps on a 500-folder batch). */
	private endFolderWrites(
		writes: readonly FolderWrite[],
		landed: (w: FolderWrite) => boolean,
	): void {
		let pruneNeeded = false;
		for (const write of writes) {
			if (this.ownFolderWrites.get(write.path) !== write) continue;
			if (!landed(write)) {
				this.ownFolderWrites.delete(write.path);
				continue;
			}
			write.landedAt = this.folderPolls;
			pruneNeeded = true;
		}
		if (pruneNeeded) this.pruneFolderWrites();
	}

	/** Forget landed writes that no running poll can predate: every later
	 *  poll reads a list that already has them. */
	private pruneFolderWrites(): void {
		const oldest = Math.min(...this.activeFolderPolls);
		for (const [path, w] of this.ownFolderWrites) {
			if (w.landedAt < oldest) this.ownFolderWrites.delete(path);
		}
	}

	/** True if this device deleted `name`'s marker and poll `poll` may
	 *  predate that delete: its listing of `name` is stale. */
	private ownDeleteCovers(name: string, poll: number): boolean {
		const w = this.ownFolderWrites.get(cleanFolderPath(name));
		return w !== undefined && !w.present && poll <= w.landedAt;
	}

	/** The list of poll `poll`, with this device's own writes it may predate
	 *  applied on top: a deleted marker is dropped, a created one the local
	 *  set holds is kept. */
	private fenceOwnFolderWrites(names: string[], poll: number): string[] {
		if (this.ownFolderWrites.size === 0) return names;
		const stale = (w: FolderWrite | undefined) => w !== undefined && poll <= w.landedAt;
		const out = names.filter((n) => !this.ownDeleteCovers(n, poll));
		const listed = new Set(out.map(cleanFolderPath));
		for (const w of this.ownFolderWrites.values()) {
			if (stale(w) && w.present && !listed.has(w.path) && this.explicitFolders?.has(w.path)) {
				out.push(w.path);
			}
		}
		return out;
	}

	/** Old folders of `folders.batch` renames, waiting for a good explicit
	 *  list: a failed re-poll must not lose the leave (the next successful
	 *  poll applies it). Cleared as each is applied, and on vault switch. */
	private pendingFolderLeaves = this.track(["vault", "destroy"], new Set<string>());

	/** Folders the server no longer has while still on disk: explicit names it
	 *  dropped from its list (they held content), and emptied ones
	 *  `removeEmptyFolders` kept. `seedEmptyFolders` must not POST them back as new
	 *  explicit folders, which would spread a deleted or moved folder to
	 *  every device. Cleared when the server lists the name again, when the
	 *  folder is removed, when the user makes a folder there, and on vault
	 *  switch. */
	private droppedExplicitFolders = this.track(["vault", "destroy"], new Set<string>());

	/** Folders the server refused for good (a name it does not take).
	 *  `seedEmptyFolders` runs on every catch-up and would send all of them
	 *  again. Until a restart, a vault switch or a create that lands. The
	 *  folder limit lifts, so it holds them in the gate instead. */
	private refusedFolderCreates = this.track(["vault", "destroy"], new Set<string>());

	/** Apply the pending batch-rename leaves against the fresh list: skipped
	 *  when the old folder is not on disk (own echo) or the list still names
	 *  it or a path under it (a late batch, renamed and back). */
	private async leaveRenamedFolders(): Promise<void> {
		for (const from of [...this.pendingFolderLeaves]) {
			this.pendingFolderLeaves.delete(from);
			if (!(this.app.vault.getAbstractFileByPath(from) instanceof TFolder)) continue;
			const under = `${from}/`;
			if (this.explicitFolders?.all().some((n) => n === from || n.startsWith(under)))
				continue;
			await this.leaveMovedFolder(from, null);
		}
	}

	/** Obsidian leaves dotfiles and some links out of its index, so a folder it
	 *  shows as empty can still hold files. True when the disk lists anything
	 *  but OS junk that Obsidian does not show, or cannot be read. */
	private async hasHiddenFiles(folder: string): Promise<boolean> {
		try {
			const { files, folders } = await this.app.vault.adapter.list(folder);
			const unseen = (p: string) =>
				this.app.vault.getAbstractFileByPath(normalizePath(p)) === null;
			return (
				folders.some(unseen) ||
				files.some((f) => !OS_JUNK_FILES.has(f.slice(f.lastIndexOf("/") + 1)) && unseen(f))
			);
		} catch (e) {
			rlog().warn("sync", `Folder left alone, disk unreadable: ${errMsg(e, folder)}`);
			return true;
		}
	}

	/** Remove empty parent folders after a file deletion, walking up the tree.
	 *  Stops on any folder marked explicit (kind='folder' on the server) — the
	 *  user-intended empty stays. */
	private async removeEmptyFolders(filePath: string): Promise<void> {
		let folder = filePath.includes("/") ? filePath.substring(0, filePath.lastIndexOf("/")) : "";

		while (folder) {
			const existing = this.app.vault.getAbstractFileByPath(folder);
			if (!(existing instanceof TFolder)) break;
			if (existing.children.length > 0) break;
			// Machine-made: kept, even one the user chose to sync.
			if (
				machineFolderOf(folder, (p) => this.hasFile(p)) ||
				(await this.hasHiddenFiles(folder))
			) {
				// Still here, gone on the server: the seed must not send it back.
				this.droppedExplicitFolders.add(folder);
				break;
			}

			// User has marked this folder as intentionally empty (created in the
			// web app or via Obsidian's New folder). Don't strip it; the marker
			// would just come back on the next pull. Unless the server MOVED it
			// (folder ops): the marker went with the folder, so the emptied old
			// path is dropped from the local set first, and its trash then sends
			// no folder DELETE (deleteFolderNow only deletes tracked folders).
			if (this.explicitFolders?.has(folder)) {
				if (!this.isMovedAway(folder)) break;
				await this.explicitFolders.delete(folder);
			}

			// A folder made offline whose server create is still owed is the
			// user's, like an explicit one.
			if (this.owesFolderCreate(folder)) break;

			// Last, with no await before the trash: a file can land, or the folder
			// be renamed, during the ones above, and the trash would take it along.
			const now = this.app.vault.getAbstractFileByPath(folder);
			if (!(now instanceof TFolder) || now.children.length > 0) break;
			await this.trashInVault(now);
			this.movedAwayFolders.delete(folder);
			this.droppedExplicitFolders.delete(folder);

			// Walk up to parent
			folder = folder.includes("/") ? folder.substring(0, folder.lastIndexOf("/")) : "";
		}
	}

	/** Wait budget for the pre-sync auth check under rate limiting: room for
	 *  one typical Retry-After (the bulk-create cap names ~30 s), not long
	 *  enough to park a sync for minutes. Past it the sync fails as rate
	 *  limited and the next trigger retries. */
	private static readonly AUTH_CHECK_RATE_LIMIT_BUDGET_MS = 60_000;

	/** Verify auth before a full sync or push-all, to give a clear error on a
	 *  bad credential. A rate-limited ping is a busy server, NOT an auth
	 *  failure: wait what it asked (jittered, `retryRateLimited`) and re-check.
	 *  Incident 2026-11-30: a 429 here was logged "Auth failed (429)" and the
	 *  full sync after a settings change failed outright. */
	private async checkAuthBeforeSync(caller: "fullSync" | "pushAll"): Promise<void> {
		const result = await retryRateLimited(
			() => this.api.ping(),
			(r) => (r.rateLimited ? { retryAfterMs: r.retryAfterMs } : undefined),
			{
				sleep: (ms) => this.sleep(ms),
				budgetMs: SyncEngine.AUTH_CHECK_RATE_LIMIT_BUDGET_MS,
				onWait: (wait, asked, streak) => {
					if (streak === 1) reportRateLimited("auth_check", streak, wait, asked);
				},
			},
		);
		if (result.ok) return;
		this.lastError = result.error ?? t("Connection failed");
		this.emitStatus();
		if (result.rateLimited) {
			devLog().log("error", `${caller} rate limited: ${this.lastError}`);
			rlog().warn("lifecycle", `${caller} deferred: rate limited`);
		} else {
			devLog().log("error", `${caller} auth failed: ${this.lastError}`);
			rlog().error("lifecycle", `Auth failed: ${this.lastError}`);
		}
		throw new Error(this.lastError);
	}

	// --- Full sync (startup) ---

	/** Full bidirectional sync: pull remote changes, then push local changes. */
	async fullSync(): Promise<{ pulled: number; pushed: number }> {
		// Thin wrapper so the sweep is marked without reindenting the whole body.
		return this.inBulkSweep(() => this.fullSyncInner());
	}

	private async fullSyncInner(): Promise<{ pulled: number; pushed: number }> {
		if (this.syncBlocked) {
			devLog().log("sync-blocked", "fullSync short-circuited — gate closed");
			return { pulled: 0, pushed: 0 };
		}
		devLog().log("lifecycle", "fullSync start");
		rlog().info("lifecycle", "FullSync started");
		await this.checkAuthBeforeSync("fullSync");

		// Drop stale per-vault bookkeeping if the active vault changed since
		// syncState was recorded (must run before prePullSync is snapshotted).
		await this.invalidateIfVaultChanged();

		// Journaled renames/deletes go first (#247): a pull over a rename still
		// in the journal writes the note back at its old path, and the push leg
		// would upload the renamed file as a second note.
		await this.replayGateJournal();

		// Snapshot lastSync before pull — pull updates it to server_time,
		// which would cause pushModifiedFiles to miss files modified between
		// the old and new lastSync values.
		const prePullSync = this.lastSync;

		const pull = await this.catchUp({ reportProgress: true });
		const pulled = pull.files;
		const push = await this.pushModifiedFiles(prePullSync);
		const pushed = push.pushed;
		await this.recheckNameTaken();

		// Close out the progress UI (mirrors pushAll's terminal "complete").
		// The recap's "N synced" reads `current`, so it must count BOTH legs —
		// a download-only sync (pushed=0) still synced `pulled` notes and must
		// not report "Nothing needed syncing". Both legs are FILE counts (the
		// plan's unit). `failed` carries both legs too — the recap used to
		// hardcode 0 and claim "All synced" over real genesis-batch failures.
		// pushModifiedFiles already flushed the plan-skip tally into
		// lastBatchSkipped, so surface it here as `skipped` (disjoint from
		// failed — informational skips never increment the failure counter).
		const synced = pulled + pushed;
		this.onSyncProgress?.({
			phase: "complete",
			current: synced,
			total: synced,
			failed: pull.failed + push.failed,
			skipped: this.lastBatchSkipped,
		});

		// Persist syncState updated during push (pull already saved its own)
		if (pushed > 0) {
			await this.saveData({ lastSync: this.lastSync });
		}

		devLog().log("lifecycle", `fullSync done — pulled=${pulled} pushed=${pushed}`);
		rlog().info("lifecycle", `FullSync done — pulled=${pulled} pushed=${pushed}`);
		void this.runCtimeSweep();
		return { pulled, pushed };
	}

	/** Push all files that have been modified since last sync, plus any
	 *  syncable file that the engine has never seen (no syncState entry).
	 *  The untracked branch covers the first-sync case and the post
	 *  vault-change case where we cleared sync state — neither would
	 *  otherwise touch the push path because lastSync is empty and the
	 *  mtime comparison short-circuits. */
	/** A live CRDT frame for `noteId` was refused — the crdt topic is down, or
	 *  the note's create-ack has not arrived. The edit itself is durable in the
	 *  Y.Doc; this records the durable delivery nudge, the same entry
	 *  `enqueueCrdtEdit` writes for pushFile's channel-down seams, so the queue
	 *  drain ships it once the socket AND the sync gate allow: room-free for an
	 *  idle note, over the live room for an open one.
	 *
	 *  Replaced the wiring's in-memory "re-enroll every unsent doc on rejoin" set
	 *  (#516). That set STEP1'd each tracked doc on every rejoin — one server
	 *  room per note, ignoring the sync gate — and put ~500 rooms/minute on a
	 *  prod task on 2026-09-14. It was also lossy: memory-only and capped at
	 *  500, so a restart or the 501st held note silently dropped the recovery.
	 *
	 *  Not recorded when something else already delivers it:
	 *  - a pending CRDT op (a create awaiting its ack) — the ack flushes the
	 *    doc's held state, and recording it too left one entry per note typed
	 *    before its ack, lingering until the next reconnect;
	 *  - an existing entry for the path: a queued delete wins, a legacy upsert
	 *    replays disk, and a crdt upsert for the same id is this same nudge.
	 *    That also makes a burst of refused frames one entry, not one write
	 *    per keystroke.
	 *  The exception is a crdt entry under a RETIRED id (the server answered a
	 *  create under a different id): it is replaced, or it would block every
	 *  record for the note's live id. */
	recordUndeliveredCrdtEdit(noteId: string): void {
		const path = this.noteIdMap?.pathForId(noteId);
		if (!path) return;
		if (this.crdtHasPendingOp?.(noteId)) return;
		const vaultId = this.settings.vaultId ?? undefined;
		const existing = this.queue.get(path, vaultId);
		if (existing && !(existing.crdt && existing.noteId !== noteId)) return;
		void this.enqueueChange({
			path,
			action: "upsert",
			noteId,
			crdt: true,
			timestamp: Date.now(),
			kind: "note",
			vaultId,
		});
	}

	/** Persist a content-free, crdt-tagged upsert to the durable queue. Both of
	 *  pushFile's channel-down seams must produce an IDENTICAL entry so
	 *  runFlushQueue's socket-converge branch delivers them the same way —
	 *  keep the producers in lockstep here rather than duplicating the object
	 *  literal, so a new field can't be added to one seam and forgotten on the
	 *  other. */
	private async enqueueCrdtEdit(file: TFile, noteId: string): Promise<void> {
		await this.enqueueChange({
			path: file.path,
			action: "upsert",
			noteId,
			crdt: true,
			mtime: msToSeconds(file.stat.mtime),
			timestamp: Date.now(),
			kind: "note",
			vaultId: this.settings.vaultId ?? undefined,
		});
	}

	/** Record or clear a note's frontmatter parse issue from a backend
	 *  parse_status/parse_reason. Called on every push success + feed apply. When
	 *  the note parses cleanly we clear ONLY a prior frontmatter issue for the path
	 *  (a real error issue recorded elsewhere must survive). Fires a debounced
	 *  Notice ONLY on the ok->degraded transition into the "frontmatter"
	 *  category (a note that newly degrades with a user-fixable frontmatter
	 *  problem), so a steady-state degraded vault stays quiet, a re-recorded
	 *  already-degraded note does not re-notify, and a generic "other"
	 *  category failure (e.g. note_processing_failed) never enters the
	 *  Notice path at all. */
	recordParseStatus(
		path: string,
		kind: "note" | "attachment",
		parseStatus: "ok" | "degraded" | undefined,
		parseReason: ParseReason | null | undefined,
	): void {
		const mapped = parseStatusToIssue(parseStatus, parseReason);
		if (!mapped) {
			const existing = this.issues.get(path);
			if (existing && (existing.category === "frontmatter" || existing.parseReason)) {
				this.issues.clear(path);
			}
			return;
		}
		const wasDegraded = this.issues.get(path)?.category === "frontmatter";
		const now = Date.now();
		this.issues.record({
			path,
			kind,
			category: mapped.category,
			message: mapped.message,
			parseReason: mapped.parseReason,
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		if (!wasDegraded && mapped.category === "frontmatter") {
			this.pendingDegraded.add(path);
			if (this.degradedNoticeTimer) this.time.clearTimeout(this.degradedNoticeTimer);
			this.degradedNoticeTimer = this.time.setTimeout(
				() => this.flushDegradedNotice(),
				DEGRADED_NOTICE_DEBOUNCE_MS,
			);
		}
	}

	/** Flush the pending degraded-transition burst into a single Notice.
	 *  Single note: names the file with an "Open note" link. Multiple: a
	 *  count pointing at Sync Center. Mirrors the clickable-Notice pattern in
	 *  limit-toast.ts. */
	private flushDegradedNotice(): void {
		this.degradedNoticeTimer = null;
		const paths = [...this.pendingDegraded];
		this.pendingDegraded.clear();
		if (paths.length === 0) return;
		if (paths.length === 1) {
			const [path] = paths as [string];
			const notice = new Notice(
				t('Engram: frontmatter problem in "{name}"', {
					name: path.split("/").pop() ?? path,
				}),
				DEGRADED_NOTICE_DURATION_MS,
			);
			const noticeEl = (notice as unknown as { noticeEl?: HTMLElement }).noticeEl;
			const link = noticeEl?.createEl("a", { text: t("Open note") });
			link?.addEventListener("click", () => void this.app.workspace.openLinkText(path, ""));
		} else {
			new Notice(
				t("Engram: {count} notes have frontmatter problems. Open Sync Center to fix.", {
					count: paths.length,
				}),
				DEGRADED_NOTICE_DURATION_MS,
			);
		}
	}

	/** Single source of truth for the "pushing" progress event. Both push paths
	 *  (pushModifiedFiles and pushAll) emit the identical shape; routing them
	 *  through one helper stops the two from drifting when the reporting changes. */
	private emitPushing(
		current: number,
		total: number,
		failed: number,
		currentPath?: string,
	): void {
		this.onSyncProgress?.({ phase: "pushing", current, total, failed, currentPath });
	}

	/** Shared push pipeline: every file — genesis notes, server-known notes,
	 *  attachments — rides ONE bounded per-file loop (a PUSH_BATCH_SIZE-wide
	 *  sliding window). pushFile's socket-native genesis (crdt_create)
	 *  owns brand-new notes; the retired crdt_create_batch RPC was a second,
	 *  lesser copy of that path (per-file rewrite: per-file work units,
	 *  per-file progress, per-file failure isolation — a failure strands one
	 *  file, not a 25-note chunk).
	 *
	 *  mode "force" (pushAll) writes per-file sync-log entries; "incremental"
	 *  (pushModifiedFiles) doesn't. In BOTH modes a per-file throw is counted
	 *  and recorded as an issue, never propagated — one bad file (or one
	 *  crdt_create timeout) must not abort the rest of a first sync. Progress
	 *  is emitted per completed file. */
	private async pushPartitioned(
		toSync: TFile[],
		mode: "incremental" | "force",
		base: { pushed: number; failed: number } = { pushed: 0, failed: 0 },
		serverAttachmentHashes?: Map<string, string>,
	): Promise<{ pushed: number; failed: number }> {
		const total = toSync.length;
		let pushed = 0;
		let failed = 0;
		// Sliding window, not slices: each worker takes the next file the moment
		// its last one settles. Slices with a Promise.all barrier let one slow
		// file (a large attachment, a crdt_create queued behind the server's
		// serial channel process) idle the other nine slots, and every slice
		// boundary drained the pipeline for a full round trip (#1877 item 7).
		// A throw that escapes a file's own try (onVaultScopedError, emitPushing)
		// aborts the sweep, as it did under slices; `stop` keeps the other
		// workers from taking more files, and allSettled below waits out the
		// in-flight ones before rejecting so nothing keeps running unawaited.
		// The list belongs to the vault it was made for: once that vault is
		// dropped or switched, the rest must not go to whatever comes next.
		const switched = this.vaultFence();
		let next = 0;
		let stop = false;
		const worker = async (): Promise<void> => {
			for (
				let f = toSync[next++];
				f !== undefined && !stop && !switched();
				f = toSync[next++]
			) {
				try {
					// Bulk: the gate can close MID-sweep (the first failed create),
					// after the candidate list was taken, so it is re-checked per file
					// or the rest of a 7.8k-file sweep goes out into a failing server.
					const ok = await this.pushFileBulk(
						f,
						mode === "force",
						false,
						serverAttachmentHashes,
					);
					if (ok) {
						pushed++;
						if (mode === "force") this.logEntry("push", f.path, "ok");
					} else if (mode === "force") {
						this.logEntry("skip", f.path, "skipped", undefined, "unchanged");
					}
				} catch (e) {
					failed++;
					this.onVaultScopedError?.(e);
					const msg = errMsg(e);
					this.logEntry("push", f.path, "error", msg);
					this.issues.record({
						path: f.path,
						kind: this.isBinaryFile(f) ? "attachment" : "note",
						category: "other",
						// IssueStore keys its version-floor filter on this.
						status: statusOf(e),
						message: msg,
						firstFailedAt: Date.now(),
						lastFailedAt: Date.now(),
						attempts: 1,
					});
				}
				this.emitPushing(
					base.pushed + pushed,
					base.pushed + total,
					base.failed + failed,
					f.path,
				);
			}
		};
		const settled = await Promise.allSettled(
			Array.from({ length: Math.min(PUSH_BATCH_SIZE, toSync.length) }, () =>
				worker().catch((e: unknown) => {
					stop = true;
					throw e;
				}),
			),
		);
		const aborted = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
		if (aborted) throw aborted.reason;
		// ONE line per sweep. warn (reaches Loki) only for the loop's signature,
		// the same sweep firing with pushed=0 and everything skipped, or for a
		// failure; a sweep that did its job is info.
		const sweepSuspect = failed > 0 || (total > 0 && pushed === 0);
		rlog()[sweepSuspect ? "warn" : "info"](
			"push",
			`Sweep done (${mode}) — pushed=${pushed} skipped=${total - pushed - failed} failed=${failed} of ${total}`,
		);
		return { pushed, failed };
	}

	/** Push files modified since `sinceTimestamp` (default: `lastSync`) — both
	 *  genuinely-modified tracked files and never-before-synced local-only
	 *  notes (always included regardless of mtime). A brand-new note's first
	 *  push routes through pushFile's socket-native genesis (crdt_create) when
	 *  wired. Public: also called directly by the connect path (onLayoutReady,
	 *  Plan B1 Task 6), which no longer runs fullSync's REST pull leg but still
	 *  needs this push leg to create/upload local-only notes on (re)connect. */
	/** The one in-flight pushModifiedFiles run. The connect-path startup sync
	 *  and a user-driven sync (fullSync via the progress modal) can both call
	 *  this concurrently; two loops interleaving independent counters was the
	 *  progress bar "jumping 40→100→30" bug — and double-pushed every file.
	 *
	 *  Coalesce-with-rerun (same shape as catchupViaSeqReplay's single-flight):
	 *  a concurrent caller JOINS the running push AND schedules exactly one
	 *  follow-up run after it settles. Join-only (no rerun) swallowed a file
	 *  created after the running push snapshotted its file list — e2e test_39's
	 *  concurrent-push note sat unpushed until the next poll cycle. */
	private pushModifiedInFlight: Promise<{ pushed: number; failed: number }> | null = null;
	private pushModifiedAgain = false;

	async pushModifiedFiles(
		sinceTimestamp?: string,
	): Promise<{ pushed: number; failed: number; joined?: boolean }> {
		if (this.pushModifiedInFlight) {
			this.pushModifiedAgain = true;
			// `joined`: this caller's result is the SAME physical work as the run
			// it joined — callers that report counts (the startup Notice) use it
			// to avoid double-reporting what another surface already reported
			// (review finding 8).
			return this.pushModifiedInFlight.then((r) => ({ ...r, joined: true }));
		}
		this.pushModifiedInFlight = (async () => {
			try {
				let out = await this.pushModifiedFilesInner(sinceTimestamp);
				// Untracked (never-synced) files are always included regardless of
				// `since`, so the rerun's default window is enough for the joiner's
				// trigger; N joiners coalesce into ONE rerun. The rerun continues
				// the progress counters from `out` (base offsets) so the Uploading
				// row never snaps back to 0 mid-sync (review finding 7).
				while (this.pushModifiedAgain) {
					this.pushModifiedAgain = false;
					const more = await this.pushModifiedFilesInner(undefined, out);
					out = { pushed: out.pushed + more.pushed, failed: out.failed + more.failed };
				}
				return out;
			} finally {
				// Inside the async body — cleared synchronously after the LAST
				// pushModifiedAgain check with no await in between, so a joiner can
				// never set the flag into a window where it gets wiped unseen (the
				// .finally-on-the-promise variant had exactly that microtask race:
				// review finding 6).
				this.pushModifiedInFlight = null;
				this.pushModifiedAgain = false;
			}
		})();
		return this.pushModifiedInFlight;
	}

	/** Files a push sweep should visit: every never-synced (untracked) file,
	 *  plus tracked files modified after `sinceMs`. An untracked note whose
	 *  crdt_create is still pending in the op queue is left to the queue: the
	 *  queue delivers it, and if it ever DROPS it the file is still untracked,
	 *  so the next sweep picks it up. Pushing it here too would double every
	 *  create on exactly the slow uplink that held them.
	 *
	 *  Files whose folder the server refused go last, the one refused longest
	 *  ago first: each folder hold ends with room for a few tries, and the same
	 *  few in front would starve one that fits. */
	private pushCandidates(sinceMs: number): TFile[] {
		const files = this.app.vault.getFiles().filter((f: TFile) => {
			if (!this.isSyncable(f) || this.skipsUpload(f.path)) return false;
			if (!this.isTracked(f.path)) {
				// The server deleted this path after the row we held, and the file
				// was not touched since: a copy the delete failed to remove, never a
				// new file. Uploading it re-creates what the server deleted.
				if (this.isServerDeletedCopy(f)) return false;
				// At a plan cap, or under the create backoff, an untracked file
				// may be held (`bulkCreateHeld`): skip it here, before pushFile
				// reads it.
				if (this.bulkCreateHeld(f)) return false;
				const id = this.noteIdMap?.get(f.path);
				return !(id && this.crdtHasPendingOp?.(id));
			}
			// A local rename the server never confirmed (relocating, persisted) is
			// not an mtime change: a crash before its create landed would leave the
			// note at its old server path for good. Left to the queue while a
			// create is pending, like an untracked file.
			if (this.syncState.get(f.path)?.relocating === true) {
				const id = this.noteIdMap?.get(f.path);
				if (!(id && this.crdtHasPendingOp?.(id))) return true;
			}
			return f.stat.mtime > sinceMs;
		});
		if (this.refusedFolders.size === 0) return files;
		const turn = new Map([...this.refusedFolders.keys()].map((folder, i) => [folder, i + 1]));
		const turnOf = (f: TFile) => turn.get(parentFolder(f.path)) ?? 0;
		return files.sort((a, b) => turnOf(a) - turnOf(b));
	}

	/** Files modified before this are the startup push's job (it runs
	 *  `pushModifiedFiles` with the gate open, and `fullSync` does when the gate
	 *  opens later), so the sweep only re-reads tracked files edited since. It
	 *  advances after every clean sweep. Untracked files ignore it entirely. */
	private selfHealSince = 0; // set to construction time in the constructor

	/** When `selfHealSweep` (and the re-send it starts) must not run. */
	private selfHealBlocked(): boolean {
		return (
			this.syncBlocked ||
			// A half-indexed vault (before setReady) lists only some files, and
			// pushing them would race the catch-up that applies remote deletes
			// first (#738). Startup's own pushModifiedFiles covers this window.
			!this.ready ||
			this.offline ||
			this.pulling ||
			this.seqReplayRunning ||
			this.pushModifiedInFlight !== null ||
			this.bulkDepth > 0
		);
	}

	/** Self-heal: push whatever the server is missing, without user action.
	 *
	 *  Runs after every crdt: topic (re)join and on the periodic poll. Reuses
	 *  `pushModifiedFiles`, so a note goes through the same genesis
	 *  crdt_create as any first push (room-free, #1409) and an attachment
	 *  through the same upload. Picks up what nothing else would: a create the
	 *  op queue dropped, an attachment parked past RETRY_CAP, a file whose push
	 *  failed while no queue entry was written.
	 *
	 *  Never runs while the sync gate is closed (a first-run user who has not
	 *  chosen a direction must not have their vault pushed), while offline, or
	 *  while any pull/push/full sync is already running: those own the vault
	 *  for their duration and a sweep that joined them would schedule a second
	 *  pass for nothing. Cheap when converged: one `getFiles()` filter, no reads.
	 */
	/** The one way a trigger (a poll, a join, a timer, a plan change) starts
	 *  `selfHealSweep`: never rejects into its caller; a failure is logged
	 *  with `why`, the trigger's name. */
	async runSelfHealSweep(why: string): Promise<void> {
		try {
			await this.selfHealSweep();
		} catch (e) {
			rlog().warn("sync", `self-heal sweep (${why}) failed: ${errMsg(e)}`);
		}
	}

	async selfHealSweep(): Promise<{
		ran: boolean;
		candidates: number;
		pushed: number;
		failed: number;
	}> {
		const idle = { ran: false, candidates: 0, pushed: 0, failed: 0 };
		if (this.selfHealBlocked()) return idle;
		await this.redeliverUnackedDocs();
		const startedAt = this.time.now();
		const candidates = this.pushCandidates(this.selfHealSince);
		if (candidates.length === 0) {
			this.selfHealSince = startedAt;
			return { ...idle, ran: true };
		}
		const untracked = candidates.filter((f) => !this.isTracked(f.path)).length;
		const wired = this.crdt;
		const { pushed, failed } = await this.pushModifiedFiles(
			new Date(this.selfHealSince).toISOString(),
		);
		// A failed file keeps its old mtime; leave the window open so the next
		// sweep re-reads it instead of stepping past it.
		// The same while no note can go out (`setCrdtRefused` in main.ts): that is no
		// failure, but nothing was sent.
		if (failed === 0 && wired && this.crdt) this.selfHealSince = startedAt;
		// Only when the sweep actually healed or hit something: a converged
		// vault re-reading its own edits is not news. Counts only, never a path.
		if (pushed > 0 || failed > 0) {
			rlog().anomaly("sync", "self_heal_sweep", {
				candidates: candidates.length,
				untracked,
				pushed,
				failed,
			});
		}
		return { ran: true, candidates: candidates.length, pushed, failed };
	}

	private async pushModifiedFilesInner(
		sinceTimestamp?: string,
		base: { pushed: number; failed: number } = { pushed: 0, failed: 0 },
	): Promise<{ pushed: number; failed: number }> {
		// A renamed file still in the gate journal (#247) has no sync-state at its
		// new path, so the sweep below would upload it as a brand-new note.
		await this.replayGateJournal();
		// Same for a file a folder move left behind (`stuckMoves`).
		await this.retryStuckMoves();
		// Use ?? not || so an empty-string prePullSync (first connect, never
		// synced) is preserved and maps to epoch below — || would discard "" and
		// fall back to this.lastSync, which pull() just advanced to server_time,
		// gating every tracked file behind `mtime > now` and skipping them all.
		const since = sinceTimestamp ?? this.lastSync;
		const sinceMs = since ? new Date(since).getTime() : 0;
		let pushed = 0;

		const toSync = this.pushCandidates(sinceMs);
		devLog().log("push", `pushModifiedFiles: ${toSync.length} files modified since ${since}`);
		// warn, not info: client `info` never reaches Loki. A bulk sweep firing
		// repeatedly is the signature of a re-upload loop, and in 2026-08 that
		// signature was invisible server-side for 90 minutes.
		rlog().warn("push", `PushModified: ${toSync.length} files modified since ${since}`);

		// Drive the progress UI the same way pushAll does, so the Merge path
		// shows progress too (the engine emits nothing otherwise).
		const total = toSync.length;
		if (total > 0) {
			this.emitPushing(base.pushed, base.pushed + total, base.failed);
		}

		const outcome = await this.pushPartitioned(toSync, "incremental", base);
		pushed += outcome.pushed;

		this.flushAttachmentLimitedToast();
		this.flushFailureSummaryToast();
		// `failed` counts per-file failures (throws are caught + counted in
		// pushPartitioned). It used to be silently dropped here, letting
		// fullSync's recap claim "All synced" over real failures.
		return { pushed, failed: outcome.failed };
	}

	/** Compute what a sync would do without executing it (dry-run preview).
	 *
	 *  mode:
	 *  - "full"     — bidirectional: compute toPush, toPull, conflicts, deletions
	 *  - "push-all" — push only: compute toPush, skip toPull
	 *  - "pull-all" — pull only: compute toPull, skip toPush
	 *
	 *  Server state comes from ONE from-genesis op-log enumeration
	 *  (`enumerateServerState`) — delta and inventory in a single walk. The
	 *  REST-era split (manifest for inventory, GET /notes/changes for the
	 *  delta, epoch-widening when the manifest was missing) died with those
	 *  endpoints (#304). Per-path classification:
	 *  - identical bytes (row carries content)            → clean, skip
	 *  - server unchanged (row hash == recorded serverHash):
	 *      local unchanged → clean · local changed → toPush
	 *  - server changed: local unchanged → toPull · both changed → conflict
	 */
	async computeSyncPlan(mode: "push-all" | "pull-all" | "full"): Promise<SyncPlan> {
		// Both sides read ONE ignore-filtered view: enumerateServerState filters
		// the server rows, the loop below the local files. Before, only the local
		// side was filtered, so a server note at an ignored path read as "server
		// has it, local missing": a pull the sync then skipped.
		const server = await this.enumerateServerState();
		const serverNotes = server.notes;
		const serverAttachments = server.attachments;
		const ignored = new Set(server.ignored);

		// Enumerate local files
		const syncable: TFile[] = [];
		for (const f of this.app.vault.getFiles()) {
			if (!this.isSyncable(f)) continue;
			if (this.shouldIgnore(f.path)) {
				if (this.isCountedIgnore(f.path)) ignored.add(f.path);
				continue;
			}
			// Held back from upload; a path the server has is still compared.
			const listed = serverNotes.has(f.path) || serverAttachments.has(f.path);
			if (!listed && this.skipsUpload(f.path)) ignored.add(f.path);
			else syncable.push(f);
		}

		const localNotes: string[] = [];
		const localAttachments: string[] = [];
		for (const f of syncable) {
			if (this.isBinaryFile(f)) {
				localAttachments.push(f.path);
			} else {
				localNotes.push(f.path);
			}
		}

		const localNoteSet = new Set(localNotes);
		const localAttachSet = new Set(localAttachments);

		// Categorise server note rows — each path classified exactly once.
		const toPullNotes: string[] = [];
		const conflictNotes: string[] = [];
		const toDeleteLocal: string[] = [];
		const toPushNotes: string[] = [];

		for (const [path, row] of serverNotes) {
			if (row.deleted) {
				// Server tombstone — mark for local deletion if present.
				if (localNoteSet.has(path)) toDeleteLocal.push(path);
				continue;
			}
			if (!localNoteSet.has(path)) {
				toPullNotes.push(path);
				continue;
			}
			const file = this.app.vault.getFileByPath(path);
			if (!file) {
				toPullNotes.push(path);
				continue;
			}
			const content = await this.app.vault.cachedRead(file);
			const localHash = fnv1a(content);
			// Identical bytes — nothing to do, regardless of bookkeeping.
			if (row.content !== undefined && localHash === fnv1a(row.content)) continue;
			const synced = this.syncState.get(path);
			const localChanged = synced?.hash !== undefined && localHash !== synced.hash;
			// The row's content_hash is the server-side HMAC — uncomputable
			// locally, but recorded as serverHash on every commit, so equality
			// proves the server hasn't moved since our last converge.
			const serverUnchanged =
				row.contentHash !== undefined &&
				synced?.serverHash !== undefined &&
				row.contentHash === synced.serverHash;
			if (serverUnchanged) {
				if (localChanged) toPushNotes.push(path);
				// else: neither side moved (row content just wasn't compared) — clean.
			} else if (localChanged) {
				conflictNotes.push(path);
			} else {
				toPullNotes.push(path);
			}
		}

		// Local-only notes → push. A path with ANY server row (even a tombstone)
		// is not "new" — the tombstone branch owns it (delete-wins; pushing would
		// fight the <60s recreate refusal).
		for (const path of localNotes) {
			if (serverNotes.has(path)) continue;
			// ...nor is a path the server DEMONSTRABLY holds, however stale the
			// enumeration above is. `crdtHead` is written only by a server-delivered
			// head or a confirmed create (see `markServerKnown`), so a non-null head
			// means the row exists server-side and this snapshot is merely older than
			// the pull that just landed the file.
			//
			// Without this, any re-plan DURING a sync — and a reconnect fires one —
			// offers the freshly downloaded vault straight back as an upload. That is
			// the "N files to upload" symptom (prod 2026-08-13; seen again 2026-08-19
			// as the preview flipping mid-run to upload what it had just downloaded).
			//
			// #424 fixed the WRITE-ROUTING half of this (pushFile consults
			// `hasServerNote`) and left the planner classifying on the snapshot alone:
			// one question asked of two predicates, only one of them wired up. That
			// split is why `test_90` stayed green — it asserts `pushed == 0`,
			// downstream of the miscount — while the number the modal renders stayed
			// wrong. Keep these two reading the same oracle.
			if (this.getCrdtHead(path) != null) continue;
			toPushNotes.push(path);
		}

		// Categorise server attachment rows
		const toPullAttachments: string[] = [];
		const toDeleteLocalAttach: string[] = [];
		for (const [path, { deleted }] of serverAttachments) {
			if (deleted) {
				if (localAttachSet.has(path)) toDeleteLocalAttach.push(path);
				continue;
			}
			if (!localAttachSet.has(path)) toPullAttachments.push(path);
		}

		const toPushAttachments: string[] = [];
		for (const path of localAttachments) {
			if (!serverAttachments.has(path)) toPushAttachments.push(path);
		}

		const liveNotePaths = [...serverNotes.entries()]
			.filter(([, v]) => !v.deleted)
			.map(([k]) => k);
		const liveAttachPaths = [...serverAttachments.entries()]
			.filter(([, v]) => !v.deleted)
			.map(([k]) => k);
		const serverPaths = [...liveNotePaths, ...liveAttachPaths];
		const localFolderCount = countFolders([...localNotes, ...localAttachments]);
		const serverFolderCount = countFolders(serverPaths);

		return {
			vaultName: this.app.vault.getName(),
			serverNoteCount: liveNotePaths.length,
			serverAttachmentCount: liveAttachPaths.length,
			serverFolderCount,
			localNoteCount: localNotes.length,
			localAttachmentCount: localAttachments.length,
			localFolderCount,
			localPaths: [...localNotes, ...localAttachments],
			serverPaths,
			toPush: {
				notes: mode === "pull-all" ? [] : toPushNotes,
				attachments: mode === "pull-all" ? [] : toPushAttachments,
			},
			toPull: {
				notes: mode === "push-all" ? [] : toPullNotes,
				attachments: mode === "push-all" ? [] : toPullAttachments,
			},
			conflicts: mode === "push-all" || mode === "pull-all" ? [] : conflictNotes,
			toDeleteLocal: [...toDeleteLocal, ...toDeleteLocalAttach],
			toDeleteRemote: [], // computed during execution (local deletes since last sync)
			ignoredCount: ignored.size,
		};
	}

	/** Push every local syncable file to the server.
	 *
	 *  @param opts.replaceRemote — if true, delete EVERY remote note and
	 *    attachment first, then upload all local files, so the server ends up an
	 *    exact mirror of the local vault. Used by the "Delete all on remote, then
	 *    upload local files" sync direction. This literally wipes the server
	 *    before re-uploading (shared files are deleted then recreated); the user
	 *    confirms via the type-delete gate. Defaults to false (plain push that
	 *    leaves remote-only files untouched).
	 */
	/** Ids of the server's notes at `paths`, or null when the server cannot say.
	 *  Replace-remote matches notes by id, and a local file held back from upload
	 *  may have none here: without this the server's copy reads as an extra, is
	 *  deleted, and nothing uploads it again. */
	private async serverIdsAt(paths: ReadonlySet<string>): Promise<Set<string> | null> {
		const manifest = await this.api.getManifest().catch(() => null);
		const at = manifest?.notes?.filter((n) => paths.has(normalizePath(n.path)));
		if (!at || at.some((n) => !n.id)) {
			rlog().warn("push", "replace-remote: no usable manifest; keeping server-only notes");
			return null;
		}
		return new Set(at.flatMap((n) => (n.id ? [n.id] : [])));
	}

	/** Snapshot the syncable local paths right now. Callers capture this BEFORE
	 *  markSyncGateAccepted opens the gate, then pass it to pushAll({replaceRemote})
	 *  so the wipe uses local-truth-at-sync-start and a gate-open live delivery
	 *  can't shield a remote extra from the wipe (test_86). */
	snapshotLocalPaths(): Set<string> {
		return new Set(
			this.app.vault
				.getFiles()
				.filter((f: TFile) => this.isSyncable(f) && !this.shouldIgnore(f.path))
				.map((f: TFile) => normalizePath(f.path)),
		);
	}

	/** The server's current content hash per attachment path, fetched ONCE per
	 *  bulk sweep so a forced push can prove convergence instead of re-sending
	 *  every attachment in the vault. One request for the whole vault.
	 *
	 *  Returns undefined on any failure — including a `since_seq`-elided
	 *  manifest body. Undefined means "unproven", so force falls back to
	 *  re-uploading: the fail-safe direction is wasted bandwidth, never a
	 *  skipped upload the server actually needed.
	 *
	 *  COST: this is a SECOND manifest fetch per pushAll — `reconcile()` makes
	 *  its own afterwards. They are not interchangeable (this one asks what the
	 *  server had BEFORE the push; reconcile asks what it has after), so they
	 *  cannot be collapsed. Deliberate trade: ~240KB of manifest on the
	 *  incident vault against ~478MB of re-uploaded attachments. Only manual
	 *  full pushes pay it — the incremental path never calls this.
	 *
	 *  Not ignore-filtered, and it need not be: the map is only ever looked up
	 *  by the paths of local files being pushed, which already passed
	 *  shouldIgnore, so a row at an ignored path is never read. */
	private async fetchServerAttachmentHashes(): Promise<Map<string, string> | undefined> {
		try {
			const manifest = await this.api.getManifest();
			if (!manifest?.attachments) return undefined;
			const map = new Map<string, string>();
			for (const entry of manifest.attachments) {
				if (entry.content_hash) map.set(normalizePath(entry.path), entry.content_hash);
			}
			return map;
		} catch (e) {
			// Never fail a push because the optimization's input was unavailable.
			rlog().warn(
				"push",
				`Attachment convergence check unavailable, forcing full re-upload: ${errMsg(e)}`,
			);
			return undefined;
		}
	}

	async pushAll(
		opts: {
			replaceRemote?: boolean;
			localSnapshot?: Set<string>;
			ignoreRevision?: number;
		} = {},
	): Promise<number> {
		// Thin wrapper so the sweep is marked without reindenting the whole body.
		return this.inBulkSweep(() => this.pushAllInner(opts));
	}

	private async pushAllInner(
		opts: {
			replaceRemote?: boolean;
			localSnapshot?: Set<string>;
			ignoreRevision?: number;
		} = {},
	): Promise<number> {
		if (this.syncBlocked) {
			devLog().log("sync-blocked", "pushAll short-circuited — gate closed");
			return 0;
		}
		this.syncLog?.clear();

		await this.checkAuthBeforeSync("pushAll");

		// Drop stale per-vault bookkeeping if the active vault changed.
		await this.invalidateIfVaultChanged();

		// Replace mode: enumerate the server's live note-ids + attachment-paths
		// (a from-0 op-log replay — the same authoritative server-set the
		// pull-all-delete path uses) so we can delete the server-ONLY extras
		// AFTER the push below. Captured here, BEFORE the push, so a note we are
		// about to (re)upload is never in the "server-only" set, and the local-id
		// set is snapshot-truth-at-sync-start (a genesis adoption re-minting an id
		// during the push cannot retroactively orphan a locally-present note).
		// The actual deletes run push-FIRST (below) — push-then-delete avoids the
		// 2026-07-08 wipe-before-enumerate vault-wipe incident.
		let replaceExtras: { ids: string[]; attachments: string[] } | null = null;
		// The ignore list decides which server rows are "extras". If it changes
		// between the snapshot and the deletes, the run would delete rows the
		// preview promised to keep, so the delete pass is skipped instead.
		const ignoreRevisionAtStart = opts.ignoreRevision ?? this.ignoreRevision();
		this.replaceStopped = false;
		const ignoreListChanged = (): boolean => {
			if (this.replaceStopped || this.ignoreRevision() === ignoreRevisionAtStart)
				return this.replaceStopped;
			this.replaceStopped = true;
			rlog().error(
				"push",
				"replace-remote: ignore list changed during the sync; skipping the remaining server-extra deletes (the push still ran)",
			);
			return true;
		};
		if (opts.replaceRemote) {
			// The server-extra DELETE decision MUST come from an EXCLUSIVE replay: a
			// coalesced replay returns EMPTY sets, which here would silently under-
			// delete (no data loss, but the replace is incomplete). On persistent
			// contention, abort the delete pass entirely (replaceExtras stays null) —
			// the push below still runs (re-uploading local files is non-destructive).
			const replay = await this.catchupViaSeqReplayExclusive({
				fromZero: true,
				enumerateOnly: true,
			});
			if (!replay) {
				rlog().error(
					"push",
					"replace-remote extras enumeration never ran exclusively (persistent replay contention); skipping server-extra deletes — the push still ran",
				);
			} else if (!ignoreListChanged()) {
				const { serverIds, serverAttachmentPaths } = replay;
				const snap = opts.localSnapshot ?? this.snapshotLocalPaths();
				const localIds = new Set<string>();
				for (const path of snap) {
					const id = this.noteIdMap?.get(path);
					if (id) localIds.add(id);
				}
				replaceExtras = {
					ids: [...serverIds].filter((id) => !localIds.has(id)),
					attachments: [...serverAttachmentPaths].filter(
						(p) => !snap.has(normalizePath(p)),
					),
				};
			}
		}

		const files = this.app.vault.getFiles();
		let toSync = files.filter((f: TFile) => this.isSyncable(f) && !this.skipsUpload(f.path));
		if (replaceExtras && replaceExtras.ids.length > 0) {
			const sending = new Set(toSync.map((f) => f.path));
			const held = files.filter(
				(f) =>
					this.isSyncable(f) &&
					!this.isBinaryFile(f) &&
					!this.shouldIgnore(f.path) &&
					!sending.has(f.path),
			);
			if (held.length > 0) {
				const keep = await this.serverIdsAt(
					new Set(held.map((f) => normalizePath(f.path))),
				);
				replaceExtras.ids = keep ? replaceExtras.ids.filter((id) => !keep.has(id)) : [];
			}
		}
		// When a pre-gate snapshot is supplied (replace-remote), upload ONLY files
		// that existed before the sync gate opened. A note the gate-open race
		// delivered into the vault is a REMOTE extra (the delete step below removes
		// it server-side) — re-pushing it here would resurrect it (test_86) or 404
		// via the delete-wins guard. Scoping both push and the extras enumeration
		// to the snapshot makes the op exactly "remote := local-at-sync-start".
		if (opts.localSnapshot) {
			const snap = opts.localSnapshot;
			toSync = toSync.filter((f: TFile) => snap.has(normalizePath(f.path)));
		}

		let pushed = 0;
		let failed = 0;
		const total = toSync.length;

		devLog().log("push", `pushAll: ${total} files`);
		// warn, not info — see PushModified above (sweep entry is the loop tell).
		rlog().warn("push", `PushAll started — ${total} files`);

		this.emitPushing(0, total, 0);

		// Only worth a round trip if this sweep actually carries attachments —
		// a notes-only vault should not pay a whole-vault manifest fetch for a
		// map nothing will read.
		const outcome = await this.pushPartitioned(
			toSync,
			"force",
			undefined,
			toSync.some((f: TFile) => this.isBinaryFile(f))
				? await this.fetchServerAttachmentHashes()
				: undefined,
		);
		pushed += outcome.pushed;
		failed += outcome.failed;

		// Replace mode: every local file is now (re)pushed, so delete the
		// server-ONLY extras enumerated above. Note-ids go over the durable CRDT
		// op-log (`crdtDelete`); attachments are legitimately off the CRDT path (a
		// spec non-goal), so they use the REST attachment-delete `wipeRemote` used.
		// A locally-present note/attachment was just (re)pushed and is excluded
		// from these sets, so nothing local is deleted. Failures are logged, not
		// thrown, so a partial delete never aborts the sync.
		if (replaceExtras) {
			const delTotal = replaceExtras.ids.length + replaceExtras.attachments.length;
			let delDone = 0;
			this.onSyncProgress?.({ phase: "deleting", current: 0, total: delTotal, failed: 0 });
			for (const id of replaceExtras.ids) {
				if (ignoreListChanged()) break;
				try {
					await this.crdtDelete?.(id);
					this.notesCapGate?.open(); // a note was freed
					this.logEntry("delete", id, "ok", undefined, "replace-remote");
				} catch (e) {
					this.logEntry("delete", id, "error", errMsg(e));
				}
				this.onSyncProgress?.({
					phase: "deleting",
					current: ++delDone,
					total: delTotal,
					failed: 0,
				});
			}
			// Attachment deletes go through the offline queue, not a fire-once
			// loop: the drain batches them, and a 429/5xx/offline failure is
			// retried on the queue's backoff instead of logged and dropped. The
			// server-only extras were enumerated from the manifest, which is this
			// path's sync evidence.
			for (const path of replaceExtras.attachments) {
				if (ignoreListChanged()) break;
				await this.enqueueChange({
					path,
					action: "delete",
					kind: "attachment",
					timestamp: Date.now(),
					vaultId: this.settings.vaultId ?? undefined,
					evidenced: true,
				});
				this.logEntry("delete", path, "ok", undefined, "replace-remote:queued");
				this.onSyncProgress?.({
					phase: "deleting",
					current: ++delDone,
					total: delTotal,
					failed: 0,
					currentPath: path,
				});
			}
			if (replaceExtras.attachments.length > 0) await this.flushQueue();
		}

		// Flush first so the terminal "complete" can report the plan-skipped
		// tally (flush stashes it into lastBatchSkipped before resetting the
		// live counter). skipped and failed are disjoint — plan-skips never hit
		// the `failed` counter (pushFile returns false for them, no failed++).
		this.flushAttachmentLimitedToast();
		this.flushFailureSummaryToast();

		this.onSyncProgress?.({
			phase: "complete",
			current: pushed,
			total,
			failed,
			skipped: this.lastBatchSkipped,
		});

		const skipped = total - pushed - failed;
		devLog().log(
			"push",
			`pushAll done — pushed=${pushed}, skipped=${skipped}, failed=${failed}`,
		);
		rlog().info(
			"push",
			`PushAll done — pushed=${pushed}, skipped=${skipped}, failed=${failed}`,
		);

		// Post-push reconciliation
		const reconcileResult = await this.reconcile();
		if (reconcileResult) {
			const { missing, diverged } = reconcileResult;
			const toFix = [...missing, ...diverged];
			if (toFix.length > 0) {
				devLog().log("reconcile", `fixing ${toFix.length} files after pushAll`);
				rlog().warn(
					"reconcile",
					`Fixing ${toFix.length} files after pushAll (${missing.length} missing, ${diverged.length} diverged)`,
				);
				// Same snapshot fence as the main push loop: when replace-remote
				// supplied a pre-gate snapshot, reconcile must not re-push a path
				// outside it. reconcile re-enumerates getFiles(), so a gate-open
				// race note (a server extra the delete step removed) would otherwise
				// be classified "missing" and resurrected here (delete-wins masks it).
				const snap = opts.localSnapshot;
				for (const path of toFix) {
					if (snap && !snap.has(normalizePath(path))) {
						continue;
					}
					const file = this.app.vault.getFileByPath(normalizePath(path));
					if (file) {
						await this.pushFileBulk(file, true);
					}
				}
			}
		}

		// Persist all hashes accumulated during pushAll + reconcile
		await this.saveData({ lastSync: this.lastSync });

		return pushed;
	}

	/** Reconcile local vault against server manifest.
	 *  Returns null if server doesn't support the manifest endpoint.
	 *
	 *  The manifest's content_hash is an opaque server-side HMAC — it can
	 *  NEVER be computed locally (the old implementation compared an MD5 of
	 *  local content against it, which could not match). Divergence is
	 *  instead detected from two locally-knowable facts:
	 *    - local edits: fnv1a(local) differs from the stored synced hash
	 *    - server drift: the manifest hash differs from the stored serverHash
	 *      (only meaningful when a serverHash was recorded — pre-rev sync
	 *      state stays quiet rather than re-pushing the whole vault). */
	async reconcile(): Promise<ReconcileResult | null> {
		devLog().log("reconcile", "start");
		rlog().info("reconcile", "Reconcile started");
		// Reconcile is a post-push REPAIR pass — by the time it runs, every
		// file has already been uploaded. Letting a manifest failure escape
		// turned a sync that fully succeeded into a reported failure, and the
		// user's natural response to a failed sync is to run it again: that is
		// how a false failure becomes a re-upload loop. Scope the failure to
		// the step that owns it and answer `null`, which is the already-
		// established "could not reconcile" result every caller handles.
		let manifest: Awaited<ReturnType<typeof this.api.getManifest>>;
		try {
			manifest = await this.api.getManifest();
		} catch (e) {
			// Loud, not swallowed: the repair pass did not run, and a caller
			// reading only the push result would never know.
			rlog().warn("reconcile", `Reconcile skipped — manifest unavailable: ${errMsg(e)}`);
			return null;
		}
		if (!manifest) {
			devLog().log("reconcile", "server does not support manifest — skipping");
			rlog().info("reconcile", "Server does not support manifest — skipping");
			return null;
		}

		const serverNotes = new Map(manifest.notes.map((n) => [n.path, n.content_hash]));
		const missing: string[] = [];
		const diverged: string[] = [];

		// Check local files against server manifest
		const files = this.app.vault.getFiles();
		const syncable = files.filter(
			(f: TFile) =>
				this.isSyncable(f) &&
				!this.isBinaryFile(f) &&
				(serverNotes.has(f.path) || !this.skipsUpload(f.path)),
		);

		for (const file of syncable) {
			const serverHash = serverNotes.get(file.path);
			if (!serverHash) {
				missing.push(file.path);
			} else {
				serverNotes.delete(file.path);
				const stored = this.syncState.get(normalizePath(file.path));
				const content = await this.app.vault.cachedRead(file);
				const locallyModified = stored === undefined || stored.hash !== fnv1a(content);
				const serverDrifted =
					stored?.serverHash !== undefined && stored.serverHash !== serverHash;
				if (locallyModified || serverDrifted) {
					diverged.push(file.path);
				}
			}
		}

		// Remaining server entries are files not in the local vault
		// The manifest is a separate REST source with no shared enumeration site;
		// this report is its one user-facing count ("N only on server"), so it is
		// filtered here, through the same shouldIgnore as everything else.
		const extraOnServer = [...serverNotes.keys()].filter((p) => !this.shouldIgnore(p));

		devLog().log(
			"reconcile",
			`done — missing=${missing.length} diverged=${diverged.length} extraOnServer=${extraOnServer.length}`,
		);
		rlog().info(
			"reconcile",
			`Reconcile done — missing=${missing.length} diverged=${diverged.length} extraOnServer=${extraOnServer.length}`,
		);
		return { missing, diverged, extraOnServer };
	}

	// --- Offline queue ---

	/** Flush priority for a path.
	 *
	 *  A live-bound path is one the user has open in an editor — the single case
	 *  where queue latency is directly visible — so it outranks everything even
	 *  during a bulk sweep. Otherwise, work generated inside a bulk sweep sinks
	 *  to Background so an interactive edit made mid-import is not stuck behind
	 *  thousands of retries. */
	private priorityForPath(path: string): number {
		if (this.isLiveBound?.(path)) return QueuePriority.OpenNote;
		return this.bulkDepth > 0 ? QueuePriority.Background : QueuePriority.Normal;
	}

	/** Run `fn` with queue entries it produces marked as bulk work. A counter
	 *  rather than a boolean so a nested sweep cannot clear the mark while the
	 *  outer one is still running.
	 *
	 *  The two sweeps (fullSync, pushAll) do NOT nest today — fullSyncInner
	 *  pushes via `pushModifiedFiles`, not `pushAll`. This used to be justified
	 *  as "fullSync calls pushAll", which stopped being true and misled a
	 *  reader into believing the force path ran on every full sync. The counter
	 *  stays because it is correct for free; the claim does not. */
	private async inBulkSweep<T>(fn: () => Promise<T>): Promise<T> {
		this.bulkDepth += 1;
		try {
			return await fn();
		} finally {
			this.bulkDepth -= 1;
		}
	}

	/** Why the queue is not draining, or null when nothing is queued. Surfaced
	 *  in the Sync Center so a held queue reads as a reason instead of a
	 *  spinner. */
	queuedReason(): QueuedReason | null {
		return computeQueuedReason({
			queued: this.activeQueueSize(),
			inFlight: this.pushing.size,
			offline: this.offline,
			syncBlocked: this.syncBlocked,
			updateRequired: isUpgradeRequired(),
		});
	}

	/** Queue a change for retry and go offline.
	 *
	 *  Assigns a flush priority when the caller did not: the note the user has
	 *  open jumps ahead of everything else, so a bulk import cannot make the file
	 *  being edited wait behind thousands of background entries. */
	private async enqueueChange(entry: QueueEntry): Promise<void> {
		await this.queue.enqueue({
			...entry,
			// The id travels with the entry so a replay can follow the note if the
			// server moves it while the entry waits.
			noteId: entry.noteId ?? this.queuedNoteId(entry),
			priority: entry.priority ?? this.priorityForPath(entry.path),
		});
		// Enqueuing a retry does NOT by itself mean we're disconnected — a single
		// file's server-side error (e.g. a storage 502) leaves the backend
		// perfectly reachable. The offline transition is decided separately via
		// maybeGoOffline(), only on true connection loss.
		this.emitStatus();
	}

	/** Record a terminal (non-retryable) flush failure in the Sync Center and
	 *  dequeue the entry so it doesn't retry forever. Reached only from the legacy
	 *  note/attachment catch since Phase E3 — the crdt drain branch makes no
	 *  fallible HTTP call anymore (it settles via the socket round-trip). */
	private async recordTerminalIssue(
		entry: QueueEntry,
		classified: ReturnType<typeof categorizeError>,
	): Promise<void> {
		const now = Date.now();
		const file = entry.kind === "attachment" ? this.app.vault.getFileByPath(entry.path) : null;
		this.issues.record({
			path: entry.path,
			kind: entry.kind ?? "note",
			category: classified.category,
			status: classified.status,
			message: classified.message,
			upgradeUrl: classified.upgradeUrl,
			parkedAt: file ? this.parkStamp(file) : undefined,
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		this.tallyIssue(classified.category, classified.userMessage);
		await this.queue.dequeue(entry);
	}

	/** The CRDT op queue gave up on an op. Creates are counted by the drop
	 *  reporter alone: a dropped create is recoverable (self-heal re-pushes the
	 *  untracked file), and one line per op was 815 lines from a single prod
	 *  first sync. A dropped DELETE has no fallback (the server copy survives
	 *  and comes back on the next pull), so it is logged by id AND surfaced in
	 *  the Sync Center, never dropped silently (backend `delete_failed`, #2359). */
	onCrdtOpDropped(op: CrdtOp, reason: string): void {
		if (op.kind === "create") return;
		rlog().warn("crdt", `crdt_${op.kind} dropped (${reason}) without delivery: ${op.docId}`);
		if (op.kind !== "delete") return;
		const path = (op.payload as { path?: string } | undefined)?.path;
		if (!path) return;
		const now = Date.now();
		this.issues.record({
			path,
			kind: "note",
			category: "server",
			message: `Delete was not delivered to the server (${reason}). Delete the note again to retry.`,
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		this.emitStatus();
	}

	/** An evidenced delete queued in a vault other than the active one: held
	 *  for that vault, never sent here. Cleared by that vault becoming active
	 *  (it drains), `dropHeldDeletes` (vault deleted, account change) or
	 *  HELD_DELETE_MAX_AGE_MS. */
	private isHeldDelete(entry: QueueEntry): boolean {
		const owner = this.entryVaultId(entry);
		const active = this.settings.vaultId;
		return (
			entry.action === "delete" &&
			entry.evidenced === true &&
			!!owner &&
			!!active &&
			owner !== active
		);
	}

	/** Queue entries this vault can act on: held other-vault deletes are not
	 *  "waiting" here and must not hold the status or the ctime sweep. */
	private activeQueueSize(): number {
		let n = 0;
		for (const e of this.queue.all()) if (!this.isHeldDelete(e)) n++;
		return n;
	}

	/** Named clearing event for held deletes: a vault was deleted (pass its id:
	 *  all its entries go, held or not) or the account changed (no id: every
	 *  held delete goes, they belong to another identity's vaults). */
	dropHeldDeletes(reason: "vault_deleted" | "account_changed", vaultId?: string): void {
		let n = 0;
		for (const e of this.queue.all()) {
			const owner = this.entryVaultId(e);
			const drop = vaultId ? owner === vaultId : this.isHeldDelete(e);
			if (drop && this.queue.cancel(e.path, owner)) n++;
		}
		if (n > 0) rlog().warn("queue", `Dropped ${n} queued deletes: ${reason}`);
		this.emitStatus();
	}

	/** Consecutive rate-limited failures (429, or 503 with Retry-After), so a
	 *  server that sends no usable Retry-After is backed off progressively. */
	private rateLimitStreak = 0;

	/** The ONE rate-limit disposition for a REST failure, shared by the live
	 *  push and the queue drain: re-queue `entry` for when the server asked
	 *  (floored, never a hot loop), with NO attempt charged, no Sync Center
	 *  issue and no failure tally. A busy server must never park work. */
	private async deferRateLimited(
		entry: QueueEntry,
		classified: ReturnType<typeof categorizeError>,
	): Promise<void> {
		this.rateLimitStreak += 1;
		const wait = rateLimitWaitMs(classified.retryAfterMs, this.rateLimitStreak);
		if (entry.kind === "attachment" && entry.action === "upsert") {
			this.uploadHoldUntil = Math.max(this.uploadHoldUntil, this.time.now() + wait);
		}
		// Start of a storm only: a long one would otherwise log per entry.
		if (this.rateLimitStreak === 1) {
			reportRateLimited("push", this.rateLimitStreak, wait, classified.retryAfterMs);
		}
		await this.queue.enqueue({
			...entry,
			priority: entry.priority ?? this.priorityForPath(entry.path),
			nextAttemptAt: this.time.now() + wait,
		});
		this.scheduleQueueRetry();
		this.emitStatus();
	}

	/** No attachment upload goes out before this time: the server limits uploads
	 *  per account, so after one 429 every other file would be refused too
	 *  (2026-12-23: 1,898 refused uploads from one first sync). */
	private uploadHoldUntil = 0;

	/** The last upload the account's storage had no room for. A bulk caller does
	 *  not send a file at least that big again until `until`: each would be
	 *  refused too (3,349 refusals from one device, 2026-10-26). A single user
	 *  event still goes out, as the probe. */
	private storageFull: { size: number; until: number; issue: SyncIssue } | null = null;

	private noteStorageFull(file: TFile): void {
		const issue = this.issues.get(file.path);
		if (issue?.category !== "quota") return;
		const size = Math.min(file.stat.size, this.storageFullFor(file)?.size ?? file.stat.size);
		this.storageFull = { size, until: this.time.now() + STORAGE_FULL_HOLD_MS, issue };
	}

	private storageFullFor(file: TFile): { size: number; issue: SyncIssue } | null {
		const full = this.storageFull;
		if (!full || full.until <= this.time.now() || file.stat.size < full.size) return null;
		return full;
	}

	/** List `file` as over the storage limit, as the server's refusal would. */
	private parkOverQuota(file: TFile): void {
		const full = this.storageFullFor(file);
		if (!full || this.issues.get(file.path)?.category === "quota") return;
		const now = Date.now();
		this.issues.record({
			...full.issue,
			unsent: true,
			path: file.path,
			parkedAt: this.parkStamp(file),
			firstFailedAt: now,
			lastFailedAt: now,
			attempts: 1,
		});
		this.tallyIssue("quota", full.issue.message);
	}

	private uploadEntry(file: TFile, force = false): QueueEntry {
		return {
			path: file.path,
			action: "upsert",
			kind: "attachment",
			mtime: msToSeconds(file.stat.mtime),
			timestamp: Date.now(),
			vaultId: this.settings.vaultId ?? undefined,
			...(force ? { forced: true } : {}),
		};
	}

	private uploadsHeld(): boolean {
		return this.uploadHoldUntil > this.time.now();
	}

	/** Queue `file` unread for when the hold ends. False: not pushed. */
	private async holdUpload(file: TFile, force = false): Promise<false> {
		await this.queue.enqueue({
			...this.uploadEntry(
				file,
				force || this.queue.get(file.path, this.settings.vaultId ?? undefined)?.forced,
			),
			priority: this.priorityForPath(file.path),
			nextAttemptAt: this.uploadHoldUntil,
		});
		return false;
	}

	/** The vault itself is gone, not this file: let the plugin layer check and
	 *  ask for another vault (`onVaultScopedError`). */
	private reportVaultNotFound(e: unknown): void {
		if (isVaultNotFound(e)) this.onVaultScopedError?.(e);
	}

	/** The folder cap holds this queued upload: leave it to the self-heal sweep,
	 *  which sends the untracked file once the hold ends. */
	private async dequeueFolderHeld(entry: QueueEntry): Promise<boolean> {
		if (!this.folderHeld(normalizePath(entry.path))) return false;
		await this.queue.dequeue(entry);
		return true;
	}

	/** Send a queued note edit as a live push would, and say what is left to do.
	 *  `done`: the file is at its synced baseline, is gone, or something durable
	 *  sends it. `parked`: refused or given up, its issue stays. `wait`: keep it. */
	private async replayOverChannel(
		entry: QueueEntry,
		file: TFile,
	): Promise<"done" | "parked" | "wait"> {
		if (!this.crdt || !(this.crdtLive?.() ?? true)) return "wait";
		// The drain is a bulk caller: the create backoff holds it like a sweep.
		if (this.bulkCreateHeld(file)) return this.capHoldsNote(file.path) ? "done" : "wait";
		let report: PushReport | undefined;
		const forced = entry.forced === true;
		const answer = await this.pushFile(file, forced, false, undefined, (r) => {
			report = r;
		});
		const id = this.noteIdMap?.get(normalizePath(file.path)) ?? null;
		// The op queue holds its create, or a plan cap holds the file for the
		// self-heal sweep.
		if ((id !== null && this.crdtHasPendingOp?.(id)) || this.capHoldsNote(file.path))
			return "done";
		if (this.isParked(file)) return "parked";
		// pushFile queues its own retry, a new generation. This one is still here:
		// it gave up.
		if (report?.kind === "failed") return this.queue.has(entry) ? "parked" : "wait";
		if (this.app.vault.getFileByPath(file.path) !== file) return "done";
		// A forced send goes out even when the text is the synced one, so a
		// matching baseline does not prove it went.
		if (forced && !answer) return "wait";
		// The baseline is the proof, not pushFile's answer: false is also "already
		// synced", true is also "held on disk by the load gate".
		const row = this.syncState.get(this.rowPathOf(file, id));
		const text = await this.app.vault.cachedRead(file);
		return row && !row.relocating && row.hash === fnv1a(text) ? "done" : "wait";
	}

	/** Decide the fate of a queue entry whose flush just failed, and act on it.
	 *  runFlushQueue's legacy note/attachment catch routes here (the crdt drain
	 *  branch stopped making HTTP calls in Phase E3). Terminal
	 *  errors (413, auth, plan-limit) park immediately; transient errors (network,
	 *  5xx) bump a PERSISTED attempt count and park only once they exhaust
	 *  RETRY_CAP — previously both paths hardcoded attempts=1, so a persistently-
	 *  failing entry retried forever and never surfaced as parked. Returns "retry"
	 *  (re-queued with the bumped count; caller stops this flush pass) or "parked"
	 *  (issue recorded + dequeued; caller keeps flushing the rest). */
	private async handleFlushFailure(entry: QueueEntry, e: unknown): Promise<"parked" | "retry"> {
		// The push in flight when the version-floor refusal latched: leave the
		// entry exactly as it was (no attempt bump, no issue). It drains after
		// the refusal clears, like the rest of the held queue.
		if (isHttpStatus(e, 426) && isUpgradeRequired()) return "retry";
		this.reportVaultNotFound(e);
		if (
			e instanceof LimitExceededError &&
			this.entryVaultId(entry) === (this.settings.vaultId ?? undefined)
		) {
			this.tripPlanLimit(e.reason, parentFolder(normalizePath(entry.path)));
		}
		const classified = categorizeError(e);
		// Rate limited: the server is shedding load, not refusing this entry.
		// Wait what it asked for and keep the attempt count, so a busy server
		// can never push a delete into "parked" (where the server copy survives).
		if (classified.rateLimited) {
			await this.deferRateLimited(entry, classified);
			return "retry";
		}
		const attempts = (entry.attempts ?? 0) + 1;
		if (shouldRetryAfterFailure(classified, attempts)) {
			// Transient and under the cap: persist the bumped count (survives
			// reload) and stop this pass. Deliberately records NO issue — a
			// transient blip stays silent until it exhausts its retries.
			await this.queue.enqueue({
				...entry,
				attempts,
				nextAttemptAt:
					this.time.now() +
					expBackoff(OFFLINE_RETRY_BASE_MS, attempts - 1, OFFLINE_RETRY_MAX_MS),
			});
			this.maybeGoOffline(e);
			return "retry";
		}
		// Retries exhausted on a TRANSIENT failure: the entry leaves the queue.
		// The file stays untracked, so the self-heal sweep retries it later, but
		// the give-up itself must be visible server-side. Counts only.
		if (!classified.terminal) {
			rlog().anomaly("queue", "offline_queue_gave_up", {
				attempts,
				attachment: entry.kind === "attachment",
				network: classified.category === "network",
			});
		}
		// Terminal, or transient past RETRY_CAP. A crdt entry's content lives in
		// the durable Y.Doc (keyed by noteId, not in this content-free entry), so
		// re-enroll it to re-drive delivery over the CRDT channel — the edit is
		// never lost even though REST couldn't carry it (e.g. a 413 too-large
		// /updates that the channel handshake can still merge). Then record a Sync
		// Center issue + dequeue so it stops looping.
		if (entry.crdt && entry.noteId)
			this.openRoomPooled(entry.path, entry.noteId, "undelivered");
		await this.recordTerminalIssue(entry, classified);
		if (
			classified.category === "quota" &&
			this.entryVaultId(entry) === (this.settings.vaultId ?? undefined)
		) {
			const file = this.app.vault.getFileByPath(entry.path);
			if (file) this.noteStorageFull(file);
		}
		return "parked";
	}

	/** Flip to offline ONLY when the failure indicates true connection loss
	 *  (no HTTP response). A per-file HTTP status error is that file's problem,
	 *  surfaced in the Sync Center — it must not report the whole plugin as
	 *  disconnected. */
	private maybeGoOffline(cause: unknown): void {
		if (shouldGoOffline(cause)) this.goOffline();
	}

	/** Transition to offline mode and start health checking. */
	private goOffline(): void {
		if (this.offline) return;
		this.offline = true;
		this.catchupPending = true;
		this.catchupEpoch++;
		// A walk already running began before this drop: have it run another pass
		// that starts after it (the only pass whose completion may clear the gate).
		if (this.seqReplayRunning) this.seqReplayAgain = true;
		this.lastError = "";
		devLog().log("lifecycle", `went offline — queue=${this.queue.size}`);
		rlog().warn("lifecycle", `Went offline — queue=${this.queue.size}`);
		this.emitStatus();
		this.startHealthCheck();
	}

	/** Transition back to online mode. */
	private goOnline(): void {
		if (!this.offline) return;
		this.offline = false;
		this.lastError = "";
		this.stopHealthCheck();
		devLog().log("lifecycle", `went online — flushing queue (${this.queue.size} entries)`);
		rlog().info("lifecycle", `Went online — flushing queue (${this.queue.size} entries)`);
		this.emitStatus();
		// Flush the queue now that we're online
		this.flushQueue().catch((e) => {
			// biome-ignore lint/suspicious/noConsole: error boundary
			console.error("Engram Sync: queue flush failed", e);
			rlog().error("queue", `Flush failed after reconnect: ${errMsg(e)}`);
		});
	}

	/** Start health checks while offline, with exponential backoff (5s → 10s →
	 *  … capped at 60s) so a long outage doesn't hammer the server every 30s.
	 *  The backoff resets when we reconnect (stopHealthCheck). */
	private startHealthCheck(): void {
		if (this.healthCheckTimer) return;
		const tick = () => {
			this.healthCheckTimer = this.time.setTimeout(() => {
				void (async () => {
					try {
						if (await this.api.health()) {
							this.goOnline();
							return;
						}
					} catch {
						// Still offline
					}
					this.healthCheckFailures++;
					tick();
				})();
			}, healthCheckDelay(this.healthCheckFailures));
		};
		tick();
	}

	/** Stop health checks and reset the backoff. */
	private stopHealthCheck(): void {
		if (this.healthCheckTimer) {
			this.time.clearTimeout(this.healthCheckTimer);
			this.healthCheckTimer = null;
		}
		this.healthCheckFailures = 0;
	}

	/** Flush queued changes oldest-first. Stops on first failure. */
	/** Retry every transient (auto-retryable) failure now — including ones
	 *  already parked past RETRY_CAP — by re-enqueuing a content-free entry and
	 *  flushing. Non-transient failures — actionable (too_large, auth, conflict)
	 *  and informational (needs_pro, quota) — are left alone; retrying can't fix
	 *  them. Wired to "Retry all now". */
	async retryFailedNow(): Promise<number> {
		for (const issue of this.issues.all()) {
			if (issueDisposition(issue.category, issue.parseReason) !== "transient") continue;
			const file = this.app.vault.getFileByPath(normalizePath(issue.path));
			if (!file) {
				// File no longer exists locally — the failure is moot.
				this.issues.clear(issue.path);
				continue;
			}
			await this.enqueueChange({
				path: issue.path,
				action: "upsert",
				kind: issue.kind,
				mtime: msToSeconds(file.stat.mtime),
				timestamp: Date.now(),
				vaultId: this.settings.vaultId ?? undefined,
			});
		}
		return this.flushQueue();
	}

	/** Single-flight wrapper around the queue drain. `goOnline()` fires a flush
	 *  fire-and-forget while other callers (post-pull catch-up, retryFailedNow,
	 *  and the e2e `restore_online` helper) may also await one. Two passes over
	 *  the same queue snapshot race: they double-push the same entries (each
	 *  duplicate collides on the server's note-path index) and, when a push
	 *  errors, one pass trips `maybeGoOffline()` + `break` mid-drain — so the
	 *  queue oscillates and never empties (root cause of the test_24
	 *  offline-replay flake). Coalesce to a single in-flight drain; concurrent
	 *  callers join it instead of competing. Mirrors the "coalesce concurrent
	 *  pulls" fix (#119). */
	flushQueue(): Promise<number> {
		if (this.flushInFlight) return this.flushInFlight;
		const pending = this.drainUntilStable().finally(() => {
			this.flushInFlight = null;
		});
		this.flushInFlight = pending;
		return pending;
	}

	/** Drain in re-snapshotting passes until the queue is empty or a pass makes
	 *  no progress / goes offline. Because callers coalesce onto one in-flight
	 *  flush, an entry enqueued WHILE a flush runs (e.g. retryFailedNow queues
	 *  then calls flushQueue, or a file edit lands mid-drain) would otherwise sit
	 *  stranded until the next unrelated trigger — its snapshot predates the
	 *  entry. Re-looping lets the active drain pick it up. */
	private async drainUntilStable(): Promise<number> {
		let total = 0;
		// ONE flush entry point: every trigger (health check, rejoin, timers)
		// lands here, so the catch-up precondition lives here and nowhere else.
		if (this.catchupPending && this.catchupExpected() && !this.syncBlocked) {
			if (this.crdtCatchupSince !== null) {
				await this.catchupViaSeqReplay().catch((e: unknown) => {
					rlog().warn("queue", `pre-flush catch-up failed: ${errMsg(e)}`);
				});
			}
			// Still owed: this attempt was a miss. Past the cap, release the gate.
			if (this.catchupPending && ++this.catchupMisses >= CATCHUP_MISS_CAP) {
				rlog().warn(
					"queue",
					`Catch-up did not complete in ${CATCHUP_MISS_CAP} flush attempts; releasing held replays`,
				);
				this.catchupPending = false;
				this.catchupMisses = 0;
				this.joinOwed = false;
				this.releasedUnpulled = true;
			}
		}
		for (let pass = 0; this.queue.size > 0 && pass < MAX_DRAIN_PASSES; pass++) {
			const before = this.queue.all();
			const flushed = await this.runFlushQueue();
			total += flushed;
			// A pass that "flushed" entries but removed none of them is not progress
			// (a replay whose dequeue missed looped forever, 10 POST/s, 2026-11-18).
			// Stop; scheduleQueueRetry owns the backoff for entries that carry one.
			if (flushed > 0 && before.every((e) => this.queue.has(e))) break;
			// Stop on no progress (queue empty or all remaining entries failing)
			// or once a push tripped maybeGoOffline — don't hammer the server.
			if (flushed === 0 || this.offline) break;
		}
		this.scheduleQueueRetry();
		return total;
	}

	/** Arm one timer for the earliest backed-off entry. Offline, the health
	 *  check owns recovery (goOnline flushes); a closed gate reopens through
	 *  its own flush. Re-armed after every drain, so it never stacks. */
	private scheduleQueueRetry(): void {
		if (this.queueRetryTimer !== null) {
			this.time.clearTimeout(this.queueRetryTimer);
			this.queueRetryTimer = null;
		}
		// Refused for an old version: no timer. Admission re-drives the drain
		// (main.ts's upgrade-state listener); reload / backend switch drain from
		// the crdt: join kick.
		if (this.offline || this.syncBlocked || isUpgradeRequired()) return;
		let due = Number.POSITIVE_INFINITY;
		const active = this.settings.vaultId;
		for (const e of this.queue.all()) {
			// A held other-vault delete is not due here; arming for it would spin.
			const owner = this.entryVaultId(e);
			if (owner && active && owner !== active) continue;
			if (e.nextAttemptAt !== undefined && e.nextAttemptAt < due) due = e.nextAttemptAt;
		}
		if (due === Number.POSITIVE_INFINITY) return;
		this.queueRetryTimer = this.time.setTimeout(
			() => {
				this.queueRetryTimer = null;
				void this.flushQueue().catch((e: unknown) => {
					rlog().warn("queue", `backoff retry flush failed: ${errMsg(e)}`);
				});
			},
			// Past due right after a drain: something held it, so do not spin.
			due > this.time.now() ? due - this.time.now() : BLOCKED_SWEEP_RETRY_MS,
		);
	}

	/** The id of the note a queue entry is about, if the id map knows it. Notes
	 *  only: attachments have no note id. */
	private queuedNoteId(e: QueueEntry): string | undefined {
		if (e.kind === "attachment") return undefined;
		return this.noteIdMap?.get(normalizePath(e.path)) ?? undefined;
	}

	/** A NOTE upsert delivered by a path-addressed REST call (not the crdt
	 *  socket). Attachments are not held: their path-keyed upload has no note id
	 *  to re-resolve by, and holding them would stall uploads whenever the socket
	 *  is slow to rejoin. */
	private isRestReplay(e: QueueEntry): boolean {
		return e.action === "upsert" && e.kind !== "attachment" && this.isPathAddressed(e);
	}

	/** The periodic poll's queue leg (main.ts). A REST-only or never-joined
	 *  session has no join to flush held replays, so the poll is a trigger: 3 of
	 *  them (about 15 min at FALLBACK_POLL_MS) release the gate. */
	async pollFlush(): Promise<void> {
		if (this.offline || this.syncBlocked || this.queue.size === 0) return;
		await this.flushQueue();
	}

	/** Is this entry held right now? No catch-up port means no catch-up can ever
	 *  clear the gate, so nothing is held. */
	private holdsRestReplay(e: QueueEntry): boolean {
		if (this.isPathAddressed(e) && this.underPendingFolderOp(e)) return true;
		return this.catchupPending && this.catchupExpected() && this.isRestReplay(e);
	}

	/** A replay that names its note by path (everything but an id-bound crdt
	 *  entry, which rides the socket by note id). */
	private isPathAddressed(e: QueueEntry): boolean {
		return !(e.crdt && e.noteId);
	}

	/** The entry's file sits where a pending folder op moved it: the server
	 *  still has it at the op's `from`, so a path-addressed replay at the new
	 *  path is refused (409) or lands beside the real row. Held until the op
	 *  leaves the queue (onFolderOpLeft flushes), and never longer than
	 *  `HOLD_MAX_MS`: past that the op is abandoned to the per-file fallback,
	 *  the path a flag-off server takes (delta review MEDIUM-2 on #689). Also
	 *  holds attachments, which the catch-up gate exempts: a 3-minute bound,
	 *  not a stall. */
	private underPendingFolderOp(e: QueueEntry): boolean {
		const cur = e.noteId ? this.noteIdMap?.pathForId(e.noteId) : null;
		const { state, op } = this.folderOps.holdReplay(normalizePath(cur ?? e.path));
		if (state === "free" || !op) return false;
		if (state === "first") {
			rlog().warn(
				"queue",
				`Replay held: its folder op is not answered yet (${noteRef(op.from)} -> ${noteRef(op.to)})`,
			);
		} else if (state === "expired") {
			rlog().warn(
				"queue",
				`Folder op unanswered for ${HOLD_MAX_MS / 60_000} min with replays waiting: renaming per file`,
			);
			void this.folderOps.abandon(op, "replay_held").catch((err: unknown) => {
				rlog().warn("queue", `per-file fallback for a held replay failed: ${errMsg(err)}`);
			});
		}
		return true;
	}

	/** A catch-up exists or is still coming (the startup join is owed). */
	private catchupExpected(): boolean {
		return this.crdtCatchupSince !== null || this.joinOwed;
	}

	/** Load the persisted queue at startup. REST replays in it may target paths
	 *  the server moved while the app was closed: gate them like an offline
	 *  spell. The single place the persisted queue enters the engine. */
	loadQueue(saved: QueueEntry[]): void {
		const entries = saved.filter((e) => isVaultPath(e.path));
		logDroppedNonVault("the offline queue", saved.length - entries.length);
		// Entries saved by an older plugin carry no note id. Resolve it NOW, from the
		// id map, while the map still names the path the entry was made under: once
		// a pull moves the file the old path no longer resolves.
		this.queue.load(entries.map((e) => ({ ...e, noteId: e.noteId ?? this.queuedNoteId(e) })));
		if (this.queue.all().some((e) => this.isRestReplay(e))) {
			this.catchupPending = true;
			this.joinOwed = true;
		}
	}

	/** The server refused a replay's old path after the cap released the gate
	 *  with no pull. Keep the entry queued and hold it for the next complete
	 *  catch-up; surface an issue (entry still queued) after
	 *  `STALE_HOLD_ISSUE_AT` refusals. True = the caller must skip the entry. */
	private holdAfterStaleRelease(entry: QueueEntry): boolean {
		if (!this.releasedUnpulled || !this.isRestReplay(entry)) return false;
		const n = (this.staleHolds.get(entry.path) ?? 0) + 1;
		this.staleHolds.set(entry.path, n);
		this.catchupPending = true;
		this.catchupMisses = CATCHUP_MISS_CAP - 1;
		if (n === STALE_HOLD_ISSUE_AT) {
			const now = Date.now();
			this.issues.record({
				path: entry.path,
				kind: "note",
				category: "other",
				message:
					"This edit is waiting: the server moved the note and the move has not synced yet. It stays queued.",
				firstFailedAt: now,
				lastFailedAt: now,
				attempts: n,
			});
		}
		return true;
	}

	/** The entry's note now lives at another path (the pull moved it): re-key the
	 *  entry there, so the edit goes to the NEW path instead of being dropped or
	 *  sent to the old one. Identity is the note id the entry carries. */
	private async requeueAtCurrentPath(entry: QueueEntry): Promise<boolean> {
		const cur = entry.noteId ? this.noteIdMap?.pathForId(entry.noteId) : null;
		if (!cur || normalizePath(cur) === normalizePath(entry.path)) return false;
		if (!this.app.vault.getFileByPath(cur)) return false;
		const owner = this.entryVaultId(entry);
		// Enqueue before dequeue (a crash between them must not lose the edit), and
		// never overwrite an entry already at the new path: it is as new or newer
		// (a queued delete is the user's later intent) and covers the same file.
		// The one exception: a crdt marker there cannot carry an oversized REST
		// body, so the REST replay takes the slot (the marker's edit is durable in
		// its Y.Doc and rides the next handshake).
		const there = this.queue.get(cur, owner);
		if (!there || (there.crdt && this.isRestReplay(entry))) {
			await this.queue.enqueue({ ...entry, path: cur, nextAttemptAt: undefined });
		}
		await this.queue.dequeue(entry);
		rlog().info(
			"queue",
			`Replay re-keyed to the moved path: ${noteRef(entry.path)} -> ${noteRef(cur)}`,
		);
		return true;
	}

	private async runFlushQueue(): Promise<number> {
		const entries = this.queue.all();
		if (entries.length === 0) return 0;
		devLog().log("queue", `flush start — ${entries.length} entries`);
		rlog().info("queue", `Queue flush start — ${entries.length} entries`);

		// Due attachment deletes are started together so EngramApi coalesces them
		// into batch-delete requests; awaiting them one by one below would send
		// one request per entry (the 407-DELETE burst, 2026-10-31). Same gates
		// as the loop: anything not started here goes through the loop as before.
		const now = this.time.now();
		const active = this.settings.vaultId;
		const startedDeletes = new Map<QueueEntry, Promise<unknown>>();
		if (!this.syncBlocked && !isUpgradeRequired()) {
			for (const entry of entries) {
				const owner = this.entryVaultId(entry);
				if (
					entry.action === "delete" &&
					entry.kind === "attachment" &&
					entry.evidenced &&
					(entry.nextAttemptAt ?? 0) <= now &&
					!this.holdsRestReplay(entry) &&
					!(owner && active && owner !== active)
				) {
					const p = this.api.deleteAttachment(entry.path, owner ?? null);
					p.catch(() => {}); // observed by the loop below; not unhandled
					startedDeletes.set(entry, p);
				}
			}
		}

		let flushed = 0;
		const switched = this.vaultFence();
		for (const entry of entries) {
			// Sync gate closed (signed out / onboarding not accepted): stop pushing.
			// Checked per-entry so a drain already in flight when the gate closes
			// (e.g. sign-out mid-drain) halts instead of finishing the snapshot with
			// a now-empty bearer — the exact 401 spam this gate prevents. Remaining
			// entries stay queued and drain when the gate reopens (re-auth →
			// applySyncGate → fullSync → pushModifiedFiles → flushQueue).
			if (this.syncBlocked) break;
			// Refused by the server's version floor: every push fails locally, so
			// draining would only burn RETRY_CAP and drop the user's edits. Hold.
			if (isUpgradeRequired()) break;

			// Backing off after a transient failure: skip it and keep draining
			// the entries behind it (head-of-line blocking, 2026-10-09). The
			// retry timer brings the drain back when it comes due.
			if ((entry.nextAttemptAt ?? 0) > this.time.now()) continue;
			if (entry.kind === "attachment" && entry.action === "upsert" && this.uploadsHeld()) {
				if (this.queue.has(entry))
					await this.queue.enqueue({ ...entry, nextAttemptAt: this.uploadHoldUntil });
				continue;
			}

			// A REST replay targets a PATH. Until the post-offline catch-up has
			// landed, that path may be stale (server-side folder rename): hold it.
			if (this.holdsRestReplay(entry)) continue;

			// The entry was created under a DIFFERENT vault. `this.api` points at
			// whichever vault is active now, so delivering it executes against the
			// wrong one — and for a delete that is destructive: an offline delete
			// of `Notes/x.md` queued in vault A fires `deleteNote("Notes/x.md")`
			// against vault B once the consent gate reopens, destroying an
			// unrelated note at the same path. The entries have always carried a
			// `vaultId`, but it was used only as a DEDUP key, never to gate
			// delivery. `CrdtOpQueue.dropIfForeignVault` already does exactly this
			// for the CRDT outbox; the REST queue was the one that did not (#1409
			// review).
			const owner = this.entryVaultId(entry);
			const active = this.settings.vaultId;
			if (owner && active && owner !== active) {
				// A user DELETE made in that vault is held, not dropped: it replays
				// when that vault is active again (a vault switch mid-way through a
				// folder delete must not resurrect the rest). Never SENT here.
				// Upserts re-read disk, so dropping them loses nothing.
				if (this.isHeldDelete(entry)) {
					if (Date.now() - entry.timestamp <= HELD_DELETE_MAX_AGE_MS) continue;
					rlog().warn(
						"queue",
						`Held delete EXPIRED after ${HELD_DELETE_MAX_AGE_MS / 86_400_000} days ` +
							`(vault ${owner.slice(0, 8)} never active again): ${noteRef(entry.path)}`,
					);
					// Never silent: the server copy in that vault survives.
					const now = Date.now();
					this.issues.record({
						path: entry.path,
						kind: entry.kind ?? "attachment",
						category: "other",
						message:
							`Delete was held for vault ${owner.slice(0, 8)} for ` +
							`${HELD_DELETE_MAX_AGE_MS / 86_400_000} days and expired; the server copy ` +
							"in that vault was not deleted.",
						firstFailedAt: now,
						lastFailedAt: now,
						attempts: 1,
					});
				}
				rlog().warn(
					"queue",
					`Dropping queued op for ${noteRef(entry.path)} — queued under a different ` +
						`vault (${owner.slice(0, 8)}), active is ${active.slice(0, 8)}`,
				);
				await this.queue.dequeue(entry);
				continue;
			}

			try {
				if (entry.action === "delete") {
					// FENCE (#416 review finding 0): the drain is a delete-push path
					// too. Entries persisted before the fence shipped (or by a
					// pre-fence plugin — the incident's poisoned queues) carry no
					// evidence stamp; replaying them blind re-runs the incident
					// around the handleDelete fence. Drop them loudly: the server
					// copy survives and the next pull reconciles.
					//
					// DELIBERATE migration cost (#419 pre-merge review): a LEGIT
					// delete queued by the one release that had the evidence rule
					// but not this stamp is indistinguishable from a poisoned entry
					// and gets dropped too — the deleted file resurrects once and
					// the user deletes it again. Poisoned entries and legit ones
					// cannot be told apart retroactively (both dropped their
					// syncState at delete time); dropping is the side whose failure
					// is recoverable.
					if (!entry.evidenced) {
						rlog().warn(
							"queue",
							`Queued delete DROPPED (no evidence stamp): ${noteRef(entry.path)}`,
						);
					} else {
						try {
							if (entry.kind === "attachment") {
								await (startedDeletes.get(entry) ??
									this.api.deleteAttachment(
										entry.path,
										this.entryVaultId(entry) ?? null,
									));
							} else {
								await this.api.deleteNote(entry.path);
							}
						} catch (e) {
							// 404 means already deleted — dequeue and continue
							if (!isAlreadyGone(e)) throw e;
						}
					}
				} else if (entry.kind === "attachment") {
					// Legacy entries may have content inline (kept as-is, JSON only);
					// new entries are content-free and re-read the bytes from disk.
					let content: string | (() => string) | undefined = entry.contentBase64;
					let queuedHash = entry.contentBase64 ? fnv1a(entry.contentBase64) : 0;
					let mimeType = entry.mimeType;
					let mtime = entry.mtime;
					let bytes: ArrayBuffer | undefined;
					if (!content) {
						const file = this.app.vault.getFileByPath(entry.path);
						if (!file) {
							await this.queue.dequeue(entry);
							this.issues.clear(entry.path);
							flushed++;
							continue;
						}
						// Same plan pre-gate as the live push. Matters more for raw
						// uploads: the server can refuse those before reading the body,
						// which reaches us as a connection reset (retried forever as
						// `network`) rather than the terminal 413/402.
						const gate = this.preGateAttachment(file);
						if (gate) {
							await this.recordTerminalIssue(entry, {
								...gate,
								userMessage: gate.message,
								terminal: true,
							});
							continue;
						}
						if (await this.dequeueFolderHeld(entry)) continue;
						if (
							!this.isTracked(normalizePath(entry.path)) &&
							this.storageFullFor(file)
						) {
							this.parkOverQuota(file);
							await this.queue.dequeue(entry);
							continue;
						}
						const read = await this.app.vault.readBinary(file);
						bytes = read;
						content = () => arrayBufferToBase64(read);
						queuedHash = fnv1aBase64(read);
						mimeType = this.getMimeType(file);
						mtime = msToSeconds(file.stat.mtime);
					}
					// This drain had NO content guard at all, so a queue entry that
					// failed to settle re-uploaded the same bytes on every flush —
					// one of the two paths behind the 2026-08-21 loop that held
					// prod at ~30% CPU. Mirror the live path's echo skip.
					const queuedNp = normalizePath(entry.path);
					const queuedRow = this.syncState.get(queuedNp);
					// Read or answered across a vault switch: this vault decides nothing
					// for the next one. The entry stays queued under its own vault.
					if (switched()) break;
					if (!entry.forced && queuedRow !== undefined && queuedHash === queuedRow.hash) {
						// info: a dedupe hit is the healthy outcome. It was warn while
						// #675 was undiagnosed; the queue now dequeues unstamped
						// entries, and remote-log coalesces any repeat that remains.
						rlog().info(
							"queue",
							`Echo skip (attachment): ${noteRef(entry.path)} | hash=${queuedHash}`,
						);
					} else {
						const attResp = await this.api.pushAttachment(
							entry.path,
							content,
							mimeType!,
							mtime!,
							bytes,
						);
						if (switched()) break;
						// MERGE, don't replace (review finding 6 wanted the evidence
						// stamp; a bare `set` also wiped any serverHash already
						// recorded for the path, which is the one fact a later force
						// push needs).
						this.patchSyncedRow(queuedNp, {
							hash: queuedHash,
							...(attResp?.attachment?.content_hash
								? { serverHash: attResp.attachment.content_hash }
								: {}),
						});
					}
				} else {
					// Durable CRDT delivery (Phase E3 — REST /updates deleted): the
					// edit lives durably in the Y.Doc (IndexedDB, keyed by noteId);
					// the queue entry is only the delivery nudge. With the channel
					// LIVE, one re-handshake ships it — the server answers the
					// client STEP1 with [STEP2, server-STEP1], and the client's
					// reply to the server's STEP1 carries the pending local ops.
					// The entry is NOT dequeued here: firing is not proof (the
					// STEP1 can be lost to a socket drop and enroll() surfaces no
					// failure). It settles in `commitCrdtConvergence` when an
					// inbound frame for the note proves the room round-tripped —
					// see `pendingQueueDeliveries`. With the channel DOWN there is
					// no delivery path at all: leave the entry queued (not a
					// failure, no retry-count bump) until a later flush finds the
					// channel up.
					if (entry.crdt && entry.noteId) {
						// The note was deleted (or its id retired) while this sat queued.
						// A CRDT delete goes to the op queue, never here, so nothing else
						// removes the entry: its doc is torn down, the room-free send
						// fails, the fallback enroll no-ops for a removed id, and no
						// inbound frame ever settles it. A rename keeps the id mapped.
						if (this.noteIdMap && this.noteIdMap.pathForId(entry.noteId) === null) {
							await this.queue.dequeue(entry);
							continue;
						}
						// The socket is the ONLY delivery path for a crdt entry — the
						// edit lives durably in the Y.Doc, so a whole-doc REST replay
						// could only stomp newer server state. Channel live → converge
						// now; down → leave the entry queued until a later flush finds
						// it up. (A noteId-less crdt entry — ancient plugin versions —
						// still falls through to the one-shot content replay below.)
						if (this.crdt && (this.crdtLive?.() ?? false)) {
							// Room-FREE first (#1493). This drain is what put 314 rooms
							// resident against a cap of 64: one re-handshake per queued
							// note, each allocating a server room for a note nobody has
							// open. A LIVE-BOUND note keeps the handshake — it already
							// has the room, so the round trip costs no extra residency,
							// and its ops ride the live socket either way.
							//
							// The server's ack IS the delivery proof, so this leg
							// dequeues inline rather than parking in
							// `pendingQueueDeliveries` to wait for an inbound frame that
							// a room-free write never produces.
							if (
								!this.isLiveBound(normalizePath(entry.path)) &&
								(await this.deliverQueuedOpsRoomFree(entry))
							) {
								this.resetHealBackoff(entry.noteId);
								await this.queue.dequeue(entry);
								this.issues.clear(entry.path);
								flushed++;
								continue;
							}

							this.pendingQueueDeliveries.set(entry.noteId, entry);
							this.socketConverge(
								normalizePath(entry.path),
								entry.noteId,
								"queue_fallback",
							);
						}
						continue;
					}

					// Note upsert — legacy entries have content; new entries are content-free
					let content = entry.content;
					let mtime = entry.mtime;
					let replayCtime: number | undefined;
					if (content === undefined) {
						const file = this.app.vault.getFileByPath(entry.path);
						if (!file && (await this.requeueAtCurrentPath(entry))) {
							flushed++;
							continue;
						}
						if (!file && this.noteIdMap && !entry.crdt && !entry.noteId) {
							// (Needs an id map: without one there is no identity to follow.)
							// No id to follow and the file is gone: it may well have been MOVED
							// (the pull renamed it), with the edit inside. Dropping it would
							// lose that edit silently, so keep it queued and tell the user.
							const now = Date.now();
							this.issues.record({
								path: entry.path,
								kind: "note",
								category: "other",
								message:
									"This edit is waiting: its note was renamed or moved and could not be matched. It stays queued.",
								firstFailedAt: now,
								lastFailedAt: now,
								attempts: 1,
							});
							continue;
						}
						if (!file) {
							// The file is gone (deleted, or renamed away during the offline
							// window). A crdt entry's edit still lives in the durable Y.Doc
							// (keyed by noteId, not this stale path), so re-enroll to deliver
							// it over the CRDT channel instead of silently dropping it; a
							// non-crdt entry has nothing left to send.
							if (entry.crdt && entry.noteId)
								this.openRoomPooled(entry.path, entry.noteId, "undelivered");
							await this.queue.dequeue(entry);
							this.issues.clear(entry.path);
							flushed++;
							continue;
						}
						if (!entry.crdt && (await this.dequeueFolderHeld(entry))) continue;
						content = await this.app.vault.cachedRead(file);
						mtime = msToSeconds(file.stat.mtime);
						replayCtime = fileTimes(file).ctime;
					}
					if (switched()) break;
					// A note the live channel can carry goes the way a live edit goes,
					// never over HTTP: a whole-body POST of an edit made offline can
					// overwrite, or double, what others wrote meanwhile (Engram#2489).
					const noteFile = this.app.vault.getFileByPath(entry.path);
					if (
						noteFile &&
						this.isCrdtEligible(noteFile) &&
						!exceedsCrdtNoteLimit(content, MAX_CRDT_NOTE_BYTES)
					) {
						const sent = await this.replayOverChannel(entry, noteFile);
						if (switched()) break;
						if (sent === "wait") continue;
						await this.queue.dequeue(entry);
						if (sent === "parked") continue;
						this.issues.clear(entry.path);
						flushed++;
						continue;
					}
					// Mint-and-send the client id like a live push — and adopt the id
					// the server echoes back. The replay path never adopted, so a
					// create-race during the offline window left the CRDT receive
					// path keyed to a dead local id (2026-07-07 incident class).
					const replayNp = normalizePath(entry.path);
					let replayId = this.noteIdMap?.get(replayNp) ?? null;
					if (!replayId && this.noteIdMap) {
						// MINT REFUSAL (#972/#217 parity) — see shouldDeferMint. Live
						// pushes and batch genesis refuse to mint for an engine-flushed
						// path whose id relocated away; the replay path must too, or a
						// stale queued entry mints a FRESH id and duplicates the note
						// server-side. Leave it queued — the next flush (after the echo
						// window) re-resolves against the settled map.
						if (this.shouldDeferMint(replayNp)) {
							rlog().info(
								"queue",
								`Replay mint refused (engine-flushed, id relocated away): ${noteRef(entry.path)}`,
							);
							continue;
						}
						replayId = this.noteIdMap.mint(replayNp);
					}
					// CAS base, mirroring pushFile: a queued edit may be STALE (the
					// server moved on during the offline window) — without base_hash
					// it sails past the v0.5.642 gate and overwrites content this
					// client never saw. Same 3-shape cascade as pushFile (several
					// tests pin pushNote's exact arguments.length).
					const replayState = this.syncState.get(replayNp);
					const replayBase = replayState?.serverHash;
					// Echo skip, same predicate as the live push (pushFile): the row's
					// hash is the last content that landed server-side (stamped only
					// after a 2xx or a pull), cleared with the row on delete/rename/
					// vault switch. Identical bytes need no POST; a failed push never
					// stamped, so it still retries.
					if (
						replayState !== undefined &&
						!replayState.relocating &&
						!entry.crdt &&
						!entry.forced &&
						replayState.hash === fnv1a(content)
					) {
						rlog().warn(
							"queue",
							`Echo skip (replay): ${noteRef(entry.path)} | hash=${replayState.hash}`,
						);
						await this.queue.dequeue(entry);
						this.issues.clear(entry.path);
						flushed++;
						continue;
					}
					const resp =
						replayCtime !== undefined
							? await this.api.pushNote(
									entry.path,
									content,
									mtime!,
									replayState?.version,
									replayId ?? undefined,
									replayBase,
									replayCtime,
								)
							: replayBase !== undefined
								? await this.api.pushNote(
										entry.path,
										content,
										mtime!,
										replayState?.version,
										replayId ?? undefined,
										replayBase,
									)
								: replayId
									? await this.api.pushNote(
											entry.path,
											content,
											mtime!,
											undefined,
											replayId,
										)
									: await this.api.pushNote(entry.path, content, mtime!);
					if (switched()) break;
					if ("conflict" in resp && this.holdAfterStaleRelease(entry)) continue;
					if ("conflict" in resp) {
						// Hand the conflict to the single-note flow, which owns 3-way
						// merge + resolution — previously a conflicting replay was
						// silently dequeued and the local edit vanished from the
						// pipeline with no conflict handling at all. pushFile re-reads
						// current disk content (fresher than the queued snapshot).
						const conflicted = this.app.vault.getFileByPath(entry.path);
						if (conflicted) await this.pushFile(conflicted, true);
					}
					// Record fresh sync state — without this the replayed push
					// leaves a stale version (next push 409s avoidably) and no
					// serverHash (hash-skip dedupe misses the echo).
					if (!("conflict" in resp) && content !== undefined) {
						const np = normalizePath(entry.path);
						this.stampSyncedRow(np, {
							hash: fnv1a(content),
							version: resp.note.version,
							serverHash: resp.note.content_hash,
						});
						if (resp.note.version != null) {
							this.baseStore?.set(np, content, resp.note.version);
						}
						if (resp.note.id) {
							this.noteIdMap?.set(np, resp.note.id);
							this.refireEnrollmentOnFirstConfirm(resp.note.id, entry.path, content);
							this.confirmNoteId(resp.note.id);
						}
					}
				}
				await this.queue.dequeue(entry);
				this.issues.clear(entry.path);
				reportRateLimitCleared("push", this.rateLimitStreak);
				this.rateLimitStreak = 0;
				flushed++;
			} catch (e) {
				// Terminal or retries-exhausted parks (issue + dequeue); a transient
				// under RETRY_CAP re-queues with a backoff. Either way the pass moves
				// on to the next entry, unless the failure took us OFFLINE: then
				// every remaining push would fail the same way.
				if (isHttpStatus(e, 409) && this.holdAfterStaleRelease(entry)) continue;
				await this.handleFlushFailure(entry, e);
				if (this.offline) break;
			}
		}

		devLog().log(
			"queue",
			`flush done — ${flushed}/${entries.length} flushed, ${this.queue.size} remaining`,
		);
		rlog().info(
			"queue",
			`Queue flush done — ${flushed}/${entries.length} flushed, ${this.queue.size} remaining`,
		);
		this.emitStatus();
		return flushed;
	}

	/** Fast byte-level comparison of two ArrayBuffers. */
	private arrayBuffersEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
		if (a.byteLength !== b.byteLength) return false;
		const va = new Uint8Array(a);
		const vb = new Uint8Array(b);
		for (let i = 0; i < va.length; i++) {
			if (va[i] !== vb[i]) return false;
		}
		return true;
	}

	/** Plugin unload: attachment deletes not yet acknowledged (in the batch
	 *  window, queued behind a chunk, or in flight) may never be. Move them into the durable queue and write it now, so a
	 *  quit right after a delete replays it on the next start instead of
	 *  losing it (the file would otherwise resurrect on the next pull). No
	 *  network here: the auth provider is being retired. */
	stashPendingAttachmentDeletes(): Promise<void> {
		const taken = this.api.attachmentDeletes?.takeUnacked() ?? [];
		if (taken.length === 0) return Promise.resolve();
		for (const p of taken) {
			void this.queue.enqueue({
				path: p.path,
				action: "delete",
				kind: "attachment",
				timestamp: Date.now(),
				vaultId: p.vaultId ?? undefined,
				// Only evidence-checked paths reach deleteAttachment.
				evidenced: true,
			});
		}
		return this.queue.persist();
	}

	/** Cancel all pending debounce, cooldown, and health check timers. */
	destroy(): void {
		this.flushHealRoomCounts();
		// Every tracked collection registered for "destroy", timers cancelled by
		// the dispose hooks at their declarations. `syncState` is registered for
		// "vault" only and so is deliberately spared here: it is the persisted
		// sync baseline, not transient state.
		this.sweep("destroy");
		this.files.destroy();
		// Standalone timer handles — not collections, so they stay explicit.
		if (this.moveSweepTimer !== null) {
			this.time.clearTimeout(this.moveSweepTimer);
			this.moveSweepTimer = null;
		}
		if (this.seqHealTimer !== null) {
			this.time.clearTimeout(this.seqHealTimer);
			this.seqHealTimer = null;
		}
		if (this.postPullDrainTimer !== null) {
			this.time.clearTimeout(this.postPullDrainTimer);
			this.postPullDrainTimer = null;
		}
		if (this.degradedNoticeTimer) this.time.clearTimeout(this.degradedNoticeTimer);
		this.degradedNoticeTimer = null;
		if (this.replacedNoticeTimer !== null) this.time.clearTimeout(this.replacedNoticeTimer);
		this.replacedNoticeTimer = null;
		this.stopHealthCheck();
		if (this.queueRetryTimer !== null) this.time.clearTimeout(this.queueRetryTimer);
		this.queueRetryTimer = null;
		this.clearRedeliverRetry();
		this.queue.destroy();
	}
}

/** Add `path` to a folder's conflict copies, if it is one. */
function listCopy(copies: Map<string, string[]>, path: string): void {
	const prefix = copyPrefixOf(path, "conflict");
	if (prefix === null) return;
	const same = copies.get(prefix);
	if (same) same.push(path);
	else copies.set(prefix, [path]);
}

/** A path compared without case or Unicode-normalization differences. */
function foldPath(path: string): string {
	return path.normalize("NFC").toLowerCase();
}

/** The lowest seq of the notes the manifest lists in each folder, also in the
 *  folders below it. O(notes), once per manifest. */
function lowestSeqByFolder(manifest: ManifestResponse | null | undefined): Map<string, number> {
	const out = new Map<string, number>();
	for (const n of manifest?.notes ?? []) {
		if (n.seq === undefined) continue;
		for (let f = parentFolder(normalizePath(n.path)); f; f = parentFolder(f)) {
			// A folder that has a lower one passed it to those above it.
			if ((out.get(f) ?? Number.POSITIVE_INFINITY) <= n.seq) break;
			out.set(f, n.seq);
		}
	}
	return out;
}

/** The manifest's notes grouped by their direct parent folder (server
 *  paths), for `localPathForFolder`. O(notes), once per manifest. */
function notesByFolder(
	manifest: ManifestResponse,
): Map<string, { id: string; name: string; path: string }[]> {
	const out = new Map<string, { id: string; name: string; path: string }[]>();
	for (const n of manifest.notes ?? []) {
		if (!n.id) continue;
		const cut = n.path.lastIndexOf("/");
		const folder = cut < 0 ? "" : n.path.slice(0, cut);
		const list = out.get(folder) ?? [];
		list.push({ id: n.id, name: n.path.slice(cut + 1), path: n.path });
		out.set(folder, list);
	}
	return out;
}
