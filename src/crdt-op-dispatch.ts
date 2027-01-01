/**
 * The `send` function for the durable CrdtOpQueue: dispatches a held CRDT op
 * (create / delete) over the current channel and maps the outcome to the
 * queue's tri-state result. Pure aside from the injected `channel()` /
 * `onCreated()` / `onTerminal()` hooks, so the error taxonomy is unit-testable
 * without a real socket.
 *
 * Error taxonomy (backend reasons from crdt_channel.ex handle_in):
 *  - resolve / server :ok            → "ok"  (delivered; queue drops it)
 *  - RETRYABLE reject                → "error" / "timeout" (queue retries):
 *      rate_limited, any unstructured failure (socket not joined, disconnect,
 *      network), a request timeout.
 *  - LIMIT reject                    → "error" (RETRYABLE) AND routed through
 *      onLimit so the user is TOLD via the limit toast: notes_cap_reached is a
 *      plan cap that is TRANSIENT (freeing a note / upgrading clears it), so it
 *      must retry (bounded) and self-deliver once cleared, not drop after one
 *      attempt. It also closes the shared NotesCapGate, so no other create is
 *      sent until a note is freed or the hold expires.
 *      recently_deleted moved from RETRYABLE to TERMINAL (finding 1): a
 *      delete-wins reject retried past its window resurrects the note.
 *  - TERMINAL reject                 → "ok" to REMOVE it (retrying cannot help)
 *      BUT routed through onTerminal so it is logged/surfaced, never silently
 *      vanished: id_conflict, version_conflict, bad_doc_id,
 *      implausible_state_vector, stale_base, bad_base. A name conflict
 *      (`isNameTaken`) is also parked by the caller so it is not re-sent until
 *      the file changes; a `stale_base` delete restores the note.
 *
 * A truly-stuck retryable/limit create is still bounded: the queue drops it
 * after MAX_ATTEMPTS (onDrop "max-attempts") or OP_TTL_MS. A delete is never
 * dropped (#745): it retries at MAX_BACKOFF_MS until the server takes it.
 */

import { rateLimitWaitMs } from "./backoff";
import type { GenesisOutcome } from "./channel";
import type { CrdtOp, SendResult } from "./crdt-op-queue";
import { clampRetryAfterMs } from "./error-util";
import { parentFolder } from "./folder-ops";

/** Server reasons where a retry cannot succeed. remove the op (surfaced).
 *  recently_deleted is TERMINAL for creates (review finding 1): the path was
 *  deleted on another device inside the delete-wins window — retrying past the
 *  window would RESURRECT the note everywhere. The local copy converges via
 *  the tombstone on the next catch-up replay. */
export const TERMINAL_REASONS: ReadonlySet<string> = new Set([
	"id_conflict",
	"version_conflict",
	"bad_doc_id",
	"implausible_state_vector",
	"recently_deleted",
	// A delete refused because the note gained content this device never saw
	// (#745). The note stays; the reply carries its row to restore it.
	"stale_base",
	"bad_base",
]);

/** Server reasons meaning another note or folder already holds the NAME:
 *  `id_conflict` (crdt_create of a known id onto a taken path: a note rename,
 *  or a deleted note's id coming back at a taken path) and `conflict`
 *  (folder_op: a different live folder holds the target). The one classifier
 *  every create, note rename and folder rename goes through. Terminal, and
 *  never a create backoff: the server is fine, only this name is taken. The
 *  caller parks the file until the user changes it (`SyncEngine.parkNameTaken`). */
const NAME_TAKEN_REASONS: ReadonlySet<string> = new Set(["id_conflict", "conflict"]);

export function isNameTaken(reason: string | null | undefined): boolean {
	return !!reason && NAME_TAKEN_REASONS.has(reason);
}

/** What a plan limit holds back: new notes, everything in a new folder, or
 *  new empty folders alone. */
export type PlanLimit = "notes" | "folders" | "emptyFolders";

/** THE map from a wire reason to the plan limit it names. The socket says
 *  `*_reached`, REST 402s say `*_exceeded`, and `POST /folders` answers 422
 *  `folder_limit`. These are TRANSIENT: the user can clear them (free a note,
 *  delete a folder, upgrade), so the file is held and sent again, never dropped
 *  like a terminal reason.
 *
 *  `folder_limit` holds empty folders only: a server from before the limit
 *  covered every folder sends it too, and still takes notes in new folders. */
const PLAN_LIMITS: ReadonlyMap<string, PlanLimit> = new Map([
	["notes_cap_reached", "notes"],
	["notes_cap_exceeded", "notes"],
	["folders_cap_reached", "folders"],
	["folders_cap_exceeded", "folders"],
	["folder_limit", "emptyFolders"],
]);

export function planLimitOf(reason: string | null | undefined): PlanLimit | undefined {
	return reason ? PLAN_LIMITS.get(reason) : undefined;
}

/** How long one plan-limit reject holds what it refused. */
export const NOTES_CAP_HOLD_MS = 10 * 60 * 1000;

/** Whether the account has room for another note. "unknown": the server does
 *  not publish its count. */
export type NotesRoom = "room" | "full" | "unknown";

/** First hold after a failed create (create_failed, rate_limited, timeout,
 *  transport). Doubles per failed probe up to CREATE_BACKOFF_MAX_MS. */
export const CREATE_BACKOFF_BASE_MS = 30 * 1000;
export const CREATE_BACKOFF_MAX_MS = 10 * 60 * 1000;

/** One plan limit's hold: runs `holdMs` per refusal, and tells the user once
 *  until `forget`. */
class LimitHold {
	private until = 0;
	told = false;
	/** Refused, and not known to be over: outlives the clock. */
	held = false;

	constructor(
		private readonly now: () => number,
		private readonly holdMs: number,
	) {}

	active(): boolean {
		return this.now() < this.until;
	}

	/** Start (or restart) the hold. True when the user was not told yet. */
	trip(): boolean {
		this.until = this.now() + this.holdMs;
		this.held = true;
		const first = !this.told;
		this.told = true;
		return first;
	}

	/** Over, but a fresh refusal is no news. */
	end(): void {
		this.until = 0;
		this.held = false;
	}

	/** Over, and a fresh refusal is told again. */
	forget(): void {
		this.end();
		this.told = false;
	}
}

/**
 * Vault-wide breaker for the plan note cap. The cap belongs to the ACCOUNT, not
 * the op: once one create is refused, every create will be until a note is freed
 * or the plan changes. Without a shared gate each create rediscovered the cap on
 * its own and retried it, so a vault over the cap hammered the server for as long
 * as Obsidian stayed open (prod 2026-10-17: a 10k+ note first sync pinned web).
 *
 * Closes on a cap reject. Reopens on a delete ack (a note was freed), on
 * `reset()` (plan change, vault switch, auth swap), or when the server's own
 * note count says there is room, which covers a delete on another device.
 * `checkNotesRoom` asks for that count, at most once per `holdMs`, so a full
 * account uploads nothing to find out. A server without the count is still
 * probed with one create per `holdMs`.
 *
 * The user is told when the cap is first hit and again after notes were freed
 * (`open`/`reset`), but not when a later check or probe finds it still full.
 *
 * It is also the vault-wide CREATE BACKOFF (`backoff` / `createAcked`). A
 * failing server fails every create, not one: prod 2026-10-22 (vault f4cd93e6)
 * re-sent ~7k creates per sweep and per rejoin into a server already out of DB
 * connections. One failed create holds BULK creates (the self-heal sweep and
 * the op queue) for 30s; the hold doubles, to 10 min, only when 2+ DISTINCT
 * notes fail inside one hold window, so one bad note (a per-note
 * create_failed, a note that always times out) can never escalate it. The
 * first acked create reopens it. A single push of a note the user just
 * created or edited is never held (`isCapClosed`): it is the probe.
 *
 * And the FOLDER cap, per vault: a note or file refused because its folder
 * would be a new one holds only what sits in folders the server does not have
 * (`holdsFolder`). Everything else still goes. Deleting a note frees no folder,
 * so only `folderFreed`, `resetFolders` or the clock ends it, and the user is
 * told again only after something refused got in (`folderAccepted`).
 */
export class NotesCapGate {
	private readonly notes: LimitHold;
	private readonly folders: LimitHold;
	private readonly emptyFolders: LimitHold;
	/** The server can say whether notes fit, so the clock alone never reopens. */
	private notesCounted = false;
	private notesAsked = false;
	/** Bumped when the note hold changes: an answer from before is stale. */
	private notesEpoch = 0;
	private backoffUntil = 0;
	private backoffMs = 0;
	private windowStart = 0;
	private windowIds = new Set<string>();
	private windowEscalated = false;
	/** End of a hold whose length the SERVER named (`retry_after_ms`). */
	private namedUntil = 0;
	/** Whether the server has `folder`, as far as this device knows right now.
	 *  Set by the engine; O(1). */
	hasFolder: (folder: string) => boolean = () => false;
	/** The server refused to make `folder`. Set by the engine. */
	onFolderRefused: (folder: string) => void = () => {};
	/** The server refused a note at the cap. Set by the engine. */
	onNoteRefused: () => void = () => {};

	constructor(
		private readonly now: () => number,
		private readonly onTrip?: (reason: string) => void,
		holdMs = NOTES_CAP_HOLD_MS,
	) {
		this.notes = new LimitHold(now, holdMs);
		this.folders = new LimitHold(now, holdMs);
		this.emptyFolders = new LimitHold(now, holdMs);
	}

	/** Closed for BULK creates: the cap, or the create backoff. */
	isClosed(): boolean {
		return this.isCapClosed() || this.isBackedOff();
	}

	/** Closed by the create backoff or a server-named wait, not the cap. */
	isBackedOff(): boolean {
		const now = this.now();
		return now < this.backoffUntil || now < this.namedUntil;
	}

	/** How long bulk creates stay held when ONLY a server-named rate limit holds
	 *  them, so the op queue waits exactly that instead of its 30 s held
	 *  re-check; undefined when the gate is open or held by anything else. */
	namedWaitMs(): number | undefined {
		const now = this.now();
		if (this.isCapClosed() || now < this.backoffUntil || now >= this.namedUntil)
			return undefined;
		return this.namedUntil - now;
	}

	/** Closed by the plan note cap alone. What a single user push checks. */
	isCapClosed(): boolean {
		return this.notes.active() || (this.notesCounted && this.notes.held);
	}

	/** Never asked, or full and a hold has passed since. */
	notesCheckDue(): boolean {
		return !this.notes.active() && (!this.notesAsked || this.notes.held);
	}

	/** Before a bulk push of new notes: ask the server whether notes fit, the
	 *  first time and then once per hold while full. `ask` answers "unknown" for
	 *  a server that has no count, and rejects when it could not be reached:
	 *  that keeps a running hold. Never rejects. */
	async checkNotesRoom(ask: () => Promise<NotesRoom>): Promise<void> {
		if (!this.notesCheckDue()) return;
		const epoch = this.notesEpoch;
		let room: NotesRoom | null = null;
		try {
			room = await ask();
		} catch {
			// Not reached: the next bulk push asks again.
		}
		if (epoch !== this.notesEpoch) return;
		this.notesAsked = room !== null;
		if (room === null) return;
		this.notesCounted = room !== "unknown";
		if (room === "full" && this.notes.trip()) this.onTrip?.("notes_cap_reached");
		if (room === "room") this.notes.end();
	}

	/** No new note waits, so nothing would ask: let the next one go at once.
	 *  If the account is still full, its refusal closes the gate again. */
	nothingWaits(): void {
		if (this.notesCheckDue()) this.notes.end();
	}

	/** `noteId`'s create was refused by the server for a retryable reason.
	 *  Opens a hold at the current level if none is running. Inside a running
	 *  hold, a SECOND distinct id doubles it once (from the window's start):
	 *  that is a server failing every note, not one note failing.
	 *
	 *  `retryAfterMs` is the wait a `rate_limited` reply named. The server said
	 *  when it takes creates again, so hold exactly that (within the shared
	 *  1 s floor and 5 min cap, no jitter) and never escalate: a first sync
	 *  must resume as soon as the server allows (staging t106: a 5.3 s wait
	 *  became a 60 s hold, resent after 76.8 s). */
	backoff(noteId: string, retryAfterMs?: number): void {
		const now = this.now();
		if (retryAfterMs !== undefined) {
			const until = now + rateLimitWaitMs(retryAfterMs, 1, { rng: () => 0 });
			this.namedUntil = Math.max(this.namedUntil, until);
			return;
		}
		if (now >= this.backoffUntil) {
			this.backoffMs ||= CREATE_BACKOFF_BASE_MS;
			this.windowStart = now;
			this.windowIds = new Set([noteId]);
			this.windowEscalated = false;
			this.backoffUntil = now + this.backoffMs;
			return;
		}
		this.windowIds.add(noteId);
		if (this.windowEscalated || this.windowIds.size < 2) return;
		this.windowEscalated = true;
		this.backoffMs = Math.min(this.backoffMs * 2, CREATE_BACKOFF_MAX_MS);
		this.backoffUntil = this.windowStart + this.backoffMs;
	}

	/** A create was acked: the server is healthy again. */
	createAcked(): void {
		this.backoffUntil = 0;
		this.backoffMs = 0;
		this.namedUntil = 0;
		this.windowIds.clear();
	}

	/** Held by the folder cap: a note or file in `folder` needs a new folder. */
	holdsFolder(folder: string): boolean {
		return folder !== "" && this.folders.active() && !this.hasFolder(folder);
	}

	/** Held by the folder cap: `folder` as an empty folder of its own. */
	holdsEmptyFolder(folder: string): boolean {
		return this.foldersHeld() && !this.hasFolder(folder);
	}

	/** Whether the folder cap holds anything back. */
	foldersHeld(): boolean {
		return this.folders.active() || this.emptyFolders.active();
	}

	/** The server refused something with `reason`; `folder` is the one it would
	 *  have had to make. A reason that is no plan limit does nothing. */
	trip(reason: string, folder = ""): void {
		const limit = planLimitOf(reason);
		if (!limit) return;
		if (limit === "notes") {
			this.notesEpoch++;
			this.onNoteRefused();
		} else if (folder) this.onFolderRefused(folder);
		const first = this[limit].trip();
		// "Notes and files in new folders" was said already: it covers this.
		if (first && !(limit === "emptyFolders" && this.folders.told)) this.onTrip?.(reason);
	}

	/** A note was freed. The server keeps the folder it was in. */
	open(): void {
		this.notesEpoch++;
		// Room for one is not room for all that waits: the next bulk push asks.
		if (this.notes.held) this.notesAsked = false;
		this.notes.forget();
	}

	/** A folder was freed, so what waits may fit. True when anything waited. */
	folderFreed(): boolean {
		const held = this.foldersHeld();
		this.folders.end();
		this.emptyFolders.end();
		return held;
	}

	/** A folder refused before got in: the next refusal is news. Not while a
	 *  hold runs: that is a create sent before the refusal. */
	folderAccepted(): void {
		if (this.foldersHeld()) return;
		this.folders.forget();
		this.emptyFolders.forget();
	}

	/** The folder cap is another vault's now. */
	resetFolders(): void {
		this.folders.forget();
		this.emptyFolders.forget();
	}

	reset(): void {
		this.open();
		this.notesAsked = false;
		this.resetFolders();
		this.createAcked();
	}
}

/**
 * Extract the server `reason` from a sendRequest rejection. sendRequest rejects
 * with `Error("request failed: {json}")` on a server error reply; anything else
 * (timeout, "not joined", disconnect) has no structured reason → null.
 */
export function crdtOpFailureReason(err: unknown): string | null {
	const reason = crdtOpFailureBody(err)?.reason;
	return typeof reason === "string" ? reason : null;
}

/** The structured error reply a sendRequest rejection carries, or null. */
export function crdtOpFailureBody(err: unknown): Record<string, unknown> | null {
	const msg = err instanceof Error ? err.message : String(err);
	const m = msg.match(/request failed: (\{.*\})/s);
	if (!m?.[1]) return null;
	try {
		const body: unknown = JSON.parse(m[1]);
		return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** The wait a `rate_limited` socket reply asked for (`retry_after_ms`, sent by
 *  the per-vault bulk-create cap), clamped like an HTTP Retry-After; undefined
 *  when it named none or a malformed one. */
export function crdtOpRetryAfterMs(err: unknown): number | undefined {
	return clampRetryAfterMs(crdtOpFailureBody(err)?.retry_after_ms);
}

/** The two acked socket calls the queue dispatches over. */
export type CrdtOpChannel = {
	crdtCreate(
		docId: string,
		path: string,
		b64?: string,
		onlyNew?: boolean,
	): Promise<{ docId: string; seeded: boolean; genesisOutcome: GenesisOutcome }>;
	crdtDeleteAcked(docId: string, baseSv?: string): Promise<{ doc_id: string }>;
};

/** What a queued note op carries besides its docId. `baseSv` (deletes only):
 *  base64 Yjs state vector of the note as this device last saw it, so the
 *  server can refuse a delete that would lose an edit made elsewhere since.
 *  `onlyNew` (creates only): see `NoteChannel.crdtCreate`. */
export type CrdtOpPayload = {
	path?: string;
	baseSv?: string;
	onlyNew?: boolean;
	/** Staged deletes only: the newest seq this device held for the note. */
	seq?: number;
};

/** A create/delete handed to the durable queue (`SyncEngine.crdtEnqueue`). */
export type CrdtEnqueueOp = {
	kind: "create" | "delete";
	docId: string;
	path: string;
	baseSv?: string;
	onlyNew?: boolean;
	/** Not before anything queued now (`CrdtOpQueue.enqueue`). */
	last?: boolean;
};

/** A delete whose base is still being read (`CrdtOp.staged`). */
export type StagedDelete = { docId: string; path: string; seq?: number };

/** The bytes a genesis frame was built from, kept alongside the wire frame so
 *  a `seeded: true` reply can apply the EXACT SAME update locally (review
 *  H4) instead of re-deriving it — a second `encodeGenesisUpdate` call mints
 *  a DIFFERENT throwaway Y.Doc/clientID, which would be a causally
 *  UNRELATED lineage to what the server actually stored, not an equivalent
 *  one: any future incremental edit built against one could not integrate
 *  into the other (its origin pointers reference ops the receiving doc has
 *  never seen), risking the exact corruption class this fix exists to
 *  prevent, just deferred to the note's next real edit instead of its
 *  create. */
export type GenesisFrame = { b64: string; update: Uint8Array; content: string };

export type CrdtSendHooks = {
	/** The current channel, or null when no socket is up (→ hold + retry). */
	channel: () => CrdtOpChannel | null;
	/** The vault the plugin is syncing now. A create acked after it changed was
	 *  made in the old vault: done, but its id must not bind in the new one. */
	currentVaultId?: () => string | null;
	/** #1409 (review H4): build the genesis body for a create op, called right
	 *  before `crdtCreate`. Re-reads disk AT SEND TIME rather than trusting a
	 *  snapshot captured when the op was originally enqueued — a queued create
	 *  can replay much later (rate-limit backoff, a long reconnect), and
	 *  persisting the body into the op itself would bloat the (IndexedDB-
	 *  backed) queue with content that's stale by the time it matters.
	 *  Returns undefined when the note doesn't qualify (canvas, live-bound,
	 *  oversized, gone, unreadable) or CRDT is unset — the create still
	 *  sends, just without a body; `onCreated`'s existing disk-seed path
	 *  delivers it instead, exactly like before this fix. Optional so a
	 *  caller/test that never wires it keeps the old bodyless-create
	 *  behaviour.
	 *
	 *  `noteId` is the id the create will actually be made under (`op.docId`) —
	 *  NOT re-derived from `path` inside. The frame's safety gate asks "does this
	 *  device already hold lineage for this note", and asking that about a
	 *  DIFFERENT id than the one being created is the doubling bug wearing a
	 *  disguise: a rename or id-map reconcile between enqueue and replay makes
	 *  `map.get(path)` disagree with `op.docId`, and the gate would then clear a
	 *  note whose real doc has history. */
	buildGenesisFrame?: (path: string, noteId: string) => Promise<GenesisFrame | undefined>;
	/** A create acked: serverId is the AUTHORITATIVE id (differs on ADOPT).
	 *  `genesisOutcome` says what the server DID with the frame — the caller must
	 *  not decide whether to transmit a body from `seeded` alone (#476).
	 *  `seeded` + `genesis` (present only when a frame was actually sent) let
	 *  the caller apply the SAME bytes locally instead of re-seeding from
	 *  disk over crdt_msg — which would open the very room #1409 exists to
	 *  avoid — mirroring pushFile's own seeded-gated local apply. May seed
	 *  the body asynchronously; awaited so a queued create materializes WITH
	 *  its content, and a post-ack throw is swallowed (the row already
	 *  exists). */
	onCreated: (
		localId: string,
		serverId: string,
		path: string,
		seeded: boolean,
		genesis?: GenesisFrame,
		genesisOutcome?: GenesisOutcome,
	) => void | Promise<void>;
	/** A post-ack step (`onCreated`) threw. The create is NOT retried — the row
	 *  already exists — but the failure must be visible: that same step confirms
	 *  the id and flushes edits held by the `canSendLive` gate, so a silent
	 *  throw strands keystrokes the user already typed. */
	onPostAckError?: (docId: string, path: string, error: unknown) => void;
	/** Bracket a create's whole send-to-ack round trip, so catch-up does not
	 *  read the note's own pre-create disk bytes as a local edit (SyncEngine
	 *  `creatingPaths`). `endCreate` runs on every exit. */
	beginCreate?: (path: string, noteId: string) => void;
	endCreate?: (path: string) => Promise<void>;
	/** Where the note of a create queued for `path` is by now. Sent under a name it has
	 *  left, the create can reach the server after the one for its new name, and undo that
	 *  rename. Production wires `SyncEngine.createPathNow`. */
	pathNow?: (path: string, noteId: string) => string;
	/** A terminally-failed op about to be dropped. surface it (error log).
	 *  `reply` is the server's whole error body (a `stale_base` delete's
	 *  carries the live note row as `change`). */
	onTerminal: (op: CrdtOp, reason: string, reply?: Record<string, unknown>) => void;
	/** A retryable PLAN-LIMIT reject (e.g. notes_cap_reached). Surface to the user
	 *  (limit toast) so they know the op is blocked; the op is still RETRIED
	 *  (bounded) so it delivers once they free a note / upgrade. */
	onLimit?: (op: CrdtOp, reason: string) => void;
	/** Shared with the push path. A cap reject closes it and a delete ack
	 *  reopens it. Blocking is decided by `capBlocksCreate`, not here. */
	capGate?: NotesCapGate;
	/** Whether the cap blocks a create for this path. Only a row-adding create
	 *  is blocked: a queued RENAME of a synced note relocates its row and must
	 *  still go out. Production wires `SyncEngine.capBlocksCreate`. */
	capBlocksCreate?: (path: string) => boolean;
	/** True while a create for `path` must wait for another rename of this device:
	 *  its own pending folder op (the server still has the folder at the op's
	 *  `from`, and a create for a known id at the new path is a per-note rename
	 *  ahead of the op, e2e test_107), or that of the note that had the name.
	 *  Held like the cap: kept, uncharged, re-checked.
	 *  Production wires `SyncEngine.createWaitsForMove`. */
	waitsForMove?: (path: string) => boolean;
};

/** Build the queue's `send`. */
export function makeCrdtOpSend(hooks: CrdtSendHooks): (op: CrdtOp) => Promise<SendResult> {
	// Surface each op's limit block ONCE: the queue retries it on backoff up to
	// MAX_ATTEMPTS, and a toast per retry would spam the user.
	const limitSurfaced = new Set<string>();
	const send = async (op: CrdtOp): Promise<SendResult> => {
		// Only a create the SERVER refused trips the backoff: a local throw
		// (building the genesis frame) says nothing about the server.
		let reachedServer = false;
		const ch = hooks.channel();
		if (!ch) return "error"; // no socket yet. hold and retry on the next tick
		const sentFor = hooks.currentVaultId?.() ?? null;
		// The vault changed while this op was in flight: its reply is about the
		// OLD vault, so nothing may act on it in the new one.
		const vaultSwitched = () => (hooks.currentVaultId?.() ?? null) !== sentFor;
		const payload = op.payload as CrdtOpPayload | undefined;
		const queuedFor = payload?.path ?? "";
		const pathNow = () =>
			op.kind === "create" ? (hooks.pathNow?.(queuedFor, op.docId) ?? queuedFor) : queuedFor;
		const path = pathNow();
		// The account is at its note cap: the server would refuse this create too.
		if (op.kind === "create" && hooks.capBlocksCreate?.(path)) {
			// Held by a server-named rate limit alone: retry this create when it
			// ends, not at the 30 s held re-check. "held", not "rate_limited": the
			// named wait is the per-vault CREATE limiter, so deletes keep flowing.
			const retryAfterMs = hooks.capGate?.namedWaitMs();
			return retryAfterMs === undefined ? "held" : { kind: "held", retryAfterMs };
		}
		if (op.kind === "create" && hooks.waitsForMove?.(path)) return "held";
		try {
			if (op.kind === "create") {
				hooks.beginCreate?.(path, op.docId);
				try {
					const genesis = await hooks.buildGenesisFrame?.(path, op.docId);
					// Renamed while its text was read: again, under the new name.
					if (!vaultSwitched() && pathNow() !== path) return await send(op);
					reachedServer = true;
					// Under another name than it was queued for, it is also what moves the
					// note, if an earlier one made it and its answer was lost.
					const {
						docId: serverId,
						seeded,
						genesisOutcome,
					} = payload?.onlyNew && path === queuedFor
						? await ch.crdtCreate(op.docId, path, genesis?.b64, true)
						: genesis
							? await ch.crdtCreate(op.docId, path, genesis.b64)
							: await ch.crdtCreate(op.docId, path);
					// The server is taking creates again: reopen bulk resends.
					hooks.capGate?.createAcked();
					if (vaultSwitched()) {
						limitSurfaced.delete(op.id);
						return "ok";
					}
					try {
						await hooks.onCreated(
							op.docId,
							serverId,
							path,
							seeded,
							genesis,
							genesisOutcome,
						);
					} catch (e) {
						// crdt_create already ACKED: the row exists (possibly remapped).
						// A post-ack step throwing must NOT retry the create — that would
						// duplicate/misroute the row.
						//
						// It must not be SILENT either. `onCreated` also runs
						// `adoptCreateAck`, which sets the id map, flips the
						// has-server-note oracle, confirms the id, and flushes edits held
						// by the `canSendLive` gate. A throw loses all of that, including
						// keystrokes the user already typed, and the bare `catch {}` wrote
						// nothing anywhere — unobservable by construction (#1409 review).
						hooks.onPostAckError?.(op.docId, path, e);
					}
				} finally {
					await hooks.endCreate?.(path);
				}
			} else if (op.kind === "delete") {
				await ch.crdtDeleteAcked(op.docId, payload?.baseSv);
				hooks.capGate?.open(); // a note was freed, so a create may fit again
			} else {
				// crdt_msg is a separate task; this queue never enqueues it. Drop
				// defensively rather than retry an op kind we don't dispatch.
				limitSurfaced.delete(op.id);
				return "ok";
			}
			limitSurfaced.delete(op.id); // op resolved — drop its once-only marker
			return "ok";
		} catch (err) {
			const reason = crdtOpFailureReason(err);
			const limit = planLimitOf(reason);
			if (reason && limit) {
				// The folder cap is per vault: this refusal says nothing about the
				// vault that is open now.
				if (limit !== "notes" && vaultSwitched()) {
					limitSurfaced.delete(op.id);
					return "ok";
				}
				hooks.capGate?.trip(reason, parentFolder(path));
				if (!limitSurfaced.has(op.id)) {
					limitSurfaced.add(op.id);
					hooks.onLimit?.(op, reason); // tell the user, once
				}
				return "error"; // RETRYABLE (bounded): the cap clears when a note is freed
			}
			if (reason && TERMINAL_REASONS.has(reason)) {
				limitSurfaced.delete(op.id); // dropped — no more retries to throttle
				// Acting on it would restore a `stale_base` row, or park a name,
				// in the wrong vault.
				if (vaultSwitched()) return "ok";
				// The refusal is about the name that was sent.
				const sent = path === queuedFor ? op : { ...op, payload: { ...payload, path } };
				hooks.onTerminal(sent, reason, crdtOpFailureBody(err) ?? undefined); // must not vanish; must not retry forever
				return "ok"; // remove from the queue
			}
			// Retryable and not the op's fault (create_failed, rate_limited, a
			// timeout, transport): hold EVERY create, not just this one.
			const retryAfterMs = reason === "rate_limited" ? crdtOpRetryAfterMs(err) : undefined;
			if (op.kind === "create" && reachedServer)
				hooks.capGate?.backoff(op.docId, retryAfterMs);
			if (reason === "rate_limited") {
				// Uncharged; the queue pauses, for the server's wait if it named one.
				return retryAfterMs === undefined
					? "rate_limited"
					: { kind: "rate_limited", retryAfterMs };
			}
			const msg = err instanceof Error ? err.message : String(err);
			return /timeout/i.test(msg) ? "timeout" : "error";
		}
	};
	return send;
}
