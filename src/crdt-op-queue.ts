import { expBackoff, rateLimitWaitMs } from "./backoff";
/**
 * CRDT outbound op queue: a durable, bounded, in-memory hold-and-retry buffer
 * for CRDT socket ops (create / delete / msg).
 *
 * Ops enqueued while the channel is not joined are HELD; nothing is sent until
 * `onJoined()` fires. Sends are retried with exponential backoff on failure,
 * coalesced per docId (one pending op per docId, newest supersedes older),
 * bounded in count, and dropped once they age past a TTL.
 *
 * Pure logic: all side-effecting deps (send, clock, drop-notify) are injected,
 * and retries are driven off the injected clock via `tick()`. No real timers,
 * no real sockets, fully deterministic under test.
 *
 * Persistence (mirrors `offline-queue.ts`): register `setPersist(fn)` and every
 * mutation (enqueue / ack-delete / drop) schedules a debounced write of the flat
 * pending `CrdtOp[]`. `load(ops)` restores them on startup — pruning any op past
 * `opTtlMs` (never resurrect stale ops after a long downtime) and honoring
 * `maxQueue`. `dispose()` cancels the pending timer on unload.
 */

/** One outbound CRDT op. `attempts` counts failed send attempts so far. */
export type CrdtOp = {
	id: string;
	kind: "create" | "delete" | "msg";
	docId: string;
	payload: unknown;
	enqueuedAt: number;
	attempts: number;
	/** Vault this op was minted against. A docId is only meaningful WITHIN a
	 *  vault, so an op that outlives a vault switch must not be delivered blind
	 *  on the new vault's topic. Optional: ops persisted before this field
	 *  existed have none and are delivered as before. */
	vaultId?: string | null;
	/** A delete whose base (`baseSv`) is still being read from the note's doc.
	 *  It is saved like any op, so quitting meanwhile does not lose it, and it
	 *  is never sent: without the base the server could not refuse it when the
	 *  note was edited elsewhere. The finished delete replaces it. */
	staged?: true;
};

/** Why an op was dropped without being acked. */
/** May a bound (TTL, `maxQueue`, `maxAttempts`) drop `op`? Never a delete
 *  (#745): it has no fallback, so dropping one lets the next pull resurrect
 *  the note. Staleness is the server's call instead (`base_sv`). The ONE rule
 *  every bound in this queue applies. */
function droppable(op: CrdtOp): boolean {
	return op.kind !== "delete";
}

export type DropReason = "ttl" | "overflow" | "max-attempts" | "vault-changed";

/** Result of an outbound send attempt. `held`: not sent because a known,
 *  account-wide condition would refuse it (the plan note cap). The op is kept,
 *  uncharged and un-aged, and re-checked after the max backoff.
 *  `rate_limited`: the server shed this frame (`rate_limited` reply). Not the
 *  op's fault, so it is uncharged and un-aged too, and the WHOLE queue pauses
 *  (sending the rest into the same bucket only burns their attempts). */
export type SendResult =
	| "ok"
	| "error"
	| "timeout"
	| "held"
	| HeldFor
	| "rate_limited"
	| RateLimitedReply;

/** `held` with a known end: a create the server's named create wait holds
 *  (`NotesCapGate.namedWaitMs`). Only THIS op waits that long; the queue keeps
 *  going, so deletes are not stuck behind a create-only limit. */
export interface HeldFor {
	kind: "held";
	retryAfterMs: number;
}

/** A `rate_limited` reply that named its wait (`retry_after_ms`, e.g. the
 *  per-vault bulk-create cap). Same disposition as "rate_limited", but the
 *  pause honours the server's wait. */
export interface RateLimitedReply {
	kind: "rate_limited";
	retryAfterMs: number;
}

/** Max distinct pending docId ops. Bounds memory across long offline spells;
 *  overflow drops the oldest pending create or msg rather than growing
 *  unbounded. Deletes are never dropped, so they alone may exceed it. */
export const MAX_QUEUE = 500;

/** Ops older than this (by `enqueuedAt`) are stale and dropped, never sent.
 *  Age counts only time the channel was JOINED: `onJoined` credits held time
 *  back, so an outage cannot expire the outbox. A dropped CREATE is not lost:
 *  pushFile never stamps sync state for a queued create, so the file stays
 *  untracked and the self-heal sweep (`SyncEngine.selfHealSweep`) re-pushes it
 *  against current disk truth. A DELETE never expires (`expired`). */
export const OP_TTL_MS = 5 * 60 * 1000;

/** Give up (drop + notify) after this many failed send attempts. */
export const MAX_ATTEMPTS = 8;

/** First retry delay; each subsequent retry doubles it up to MAX_BACKOFF_MS. */
export const BASE_BACKOFF_MS = 500;

/** Ceiling on retry backoff so a persistently-failing op still gets retried
 *  roughly twice a minute rather than backing off into hours. */
export const MAX_BACKOFF_MS = 30_000;

export type CrdtOpQueueOptions = {
	maxQueue: number;
	opTtlMs: number;
	maxAttempts: number;
	baseBackoffMs: number;
	maxBackoffMs: number;
};

export type CrdtOpQueueDeps = {
	send: (op: CrdtOp) => Promise<SendResult>;
	now: () => number;
	onDrop?: (op: CrdtOp, reason: DropReason) => void;
	/** A delete just failed its `maxAttempts`th send. It keeps retrying (it is
	 *  never dropped); this fires once per retry budget so the caller can show
	 *  it without a line per failure. */
	onDeleteStuck?: (op: CrdtOp) => void;
	/** A delete left the queue: delivered, refused, superseded or discarded. */
	onDeleteSettled?: (op: CrdtOp) => void;
	/** The vault the plugin is syncing RIGHT NOW. Ops stamped with a different
	 *  vault are dropped at send time rather than delivered on its topic. */
	currentVaultId?: () => string | null;
	options?: Partial<CrdtOpQueueOptions>;
	/** Debounce window for persist writes, coalescing rapid mutations. */
	persistDelayMs?: number;
	/** Jitter source for the rate-limit pause (default Math.random). Tests pin it. */
	rng?: () => number;
};

/** Default persist debounce (matches OfflineQueue). */
export const PERSIST_DELAY_MS = 1000;

const DEFAULT_OPTIONS: CrdtOpQueueOptions = {
	maxQueue: MAX_QUEUE,
	opTtlMs: OP_TTL_MS,
	maxAttempts: MAX_ATTEMPTS,
	baseBackoffMs: BASE_BACKOFF_MS,
	maxBackoffMs: MAX_BACKOFF_MS,
};

/** Internal record: the op plus the clock time at which it may next be sent. */
type Entry = { op: CrdtOp; nextAttemptAt: number };

export class CrdtOpQueue {
	/** Keyed by docId → at most one pending op per doc (newest supersedes). */
	private entries: Map<string, Entry> = new Map();
	private joined = false;
	/** When the channel was last seen down (construction counts: nothing is
	 *  joined yet). Neither the TTL nor the attempt budget may be spent while
	 *  nothing can be delivered: on rejoin every held op's age is credited the
	 *  time it spent held. Cleared by `onJoined`; set by `onLeft`. */
	private readonly held: HeldClock;
	/** Re-entrancy guard so overlapping flush/tick calls don't double-send. */
	private flushing = false;
	/** Queue-wide pause after a `rate_limited` reply (see RateLimitPause). */
	private readonly rateLimit: RateLimitPause;

	private readonly send: (op: CrdtOp) => Promise<SendResult>;
	private readonly now: () => number;
	private readonly onDrop?: (op: CrdtOp, reason: DropReason) => void;
	private readonly onDeleteStuck?: (op: CrdtOp) => void;
	private readonly onDeleteSettled?: (op: CrdtOp) => void;
	private readonly currentVaultId?: () => string | null;
	private readonly opts: CrdtOpQueueOptions;

	private persistFn: ((ops: CrdtOp[]) => Promise<void> | void) | null = null;
	private persistTimer: number | null = null;
	private readonly persistDelayMs: number;

	constructor(deps: CrdtOpQueueDeps) {
		this.send = deps.send;
		this.now = deps.now;
		this.onDrop = deps.onDrop;
		this.onDeleteStuck = deps.onDeleteStuck;
		this.onDeleteSettled = deps.onDeleteSettled;
		this.currentVaultId = deps.currentVaultId;
		this.opts = { ...DEFAULT_OPTIONS, ...deps.options };
		this.persistDelayMs = deps.persistDelayMs ?? PERSIST_DELAY_MS;
		this.held = new HeldClock(this.now);
		this.rateLimit = new RateLimitPause(this.now, {
			baseMs: this.opts.baseBackoffMs,
			maxMs: this.opts.maxBackoffMs,
			rng: deps.rng,
		});
	}

	/** Number of distinct pending ops (docIds). */
	size(): number {
		return this.entries.size;
	}

	/** Flat snapshot of pending ops (mirrors OfflineQueue.all()), for the
	 *  wholesale savePluginData blob. Every save must re-list it or the next
	 *  write wipes it. */
	all(): CrdtOp[] {
		return this.pending();
	}

	/** Is a `kind` op for `docId` pending that WILL be delivered to `vaultId`?
	 *  Mirrors the queue's own delivery rule (dropIfForeignVault): an unstamped
	 *  or null owner means "current vault" and is delivered, so it counts. */
	hasPending(docId: string, kind: CrdtOp["kind"], vaultId: string | null): boolean {
		const op = this.entries.get(docId)?.op;
		if (!op || op.kind !== kind) return false;
		const owner = op.vaultId ?? null;
		return owner === null || owner === vaultId;
	}

	/** Deletes still waiting for their base that belong to `vaultId`. */
	stagedDeletes(vaultId: string | null): CrdtOp[] {
		return this.pending().filter(
			(op) => op.staged && this.hasPending(op.docId, "delete", vaultId),
		);
	}

	/** Give up a delete that never got its base. */
	dropStaged(docId: string): void {
		const op = this.entries.get(docId)?.op;
		if (!op?.staged) return;
		this.entries.delete(docId);
		this.settled(op);
		this.schedulePersist();
	}

	/** Register a callback to persist the flat pending op list. */
	setPersist(fn: (ops: CrdtOp[]) => Promise<void> | void): void {
		this.persistFn = fn;
	}

	/**
	 * Restore persisted ops on startup. Prunes any op already past `opTtlMs`
	 * (fires onDrop "ttl") so a long downtime never resurrects stale ops (a
	 * delete never expires, see `expired`), and
	 * never restores more than `maxQueue` (oldest-first, dropping the excess).
	 * `attempts`/`nextAttemptAt` are transient scheduling state and are reset:
	 * a reloaded op gets a fresh retry budget and is due immediately.
	 */
	load(ops: CrdtOp[]): void {
		this.entries.clear();
		const now = this.now();
		for (const op of ops) {
			if (this.expired(op, now)) {
				this.onDrop?.(op, "ttl");
				continue;
			}
			if (this.entries.size >= this.opts.maxQueue) this.evictOldest();
			this.entries.set(op.docId, { op: { ...op, attempts: 0 }, nextAttemptAt: 0 });
		}
	}

	/** Cancel any pending persist timer. Call on plugin unload. */
	dispose(): void {
		if (this.persistTimer !== null) {
			window.clearTimeout(this.persistTimer);
			this.persistTimer = null;
		}
	}

	/**
	 * Add an op. Coalesced by docId: a newer op replaces any pending op for the
	 * same doc (delete supersedes create, latest msg wins). A brand-new docId
	 * beyond `maxQueue` evicts the oldest pending op (onDrop "overflow").
	 * Does not send until the channel is joined. `last`: it goes after all that is
	 * queued now, also when it replaces an older op.
	 */
	enqueue(op: CrdtOp, last = false): void {
		const existing = this.entries.get(op.docId);
		if (existing) {
			// Supersede in place; Map keeps the original FIFO slot for this docId.
			if (last) this.entries.delete(op.docId);
			this.entries.set(op.docId, { op, nextAttemptAt: 0 });
			if (op.kind !== "delete") this.settled(existing.op);
			this.schedulePersist();
			return;
		}
		if (this.entries.size >= this.opts.maxQueue) {
			this.evictOldest();
		}
		this.entries.set(op.docId, { op, nextAttemptAt: 0 });
		this.schedulePersist();
	}

	/** Channel joined: flush all held ops FIFO, retrying failures via backoff.
	 *
	 *  Time spent held (since construction or the last `onLeft`) is credited
	 *  back to each op's age, so the TTL measures time the op COULD have been
	 *  delivered, not wall time. Held ops are due immediately. */
	async onJoined(): Promise<void> {
		const span = this.held.join();
		if (span) {
			for (const entry of this.entries.values()) {
				entry.op.enqueuedAt = creditAge(entry.op.enqueuedAt, span);
				entry.nextAttemptAt = 0;
			}
			this.schedulePersist();
		}
		this.joined = true;
		await this.flush();
	}

	/** Channel left (disconnect, join error, teardown). Stops sending at once,
	 *  including the rest of an in-flight pass, and pauses the TTL until the
	 *  next `onJoined`. Idempotent. */
	onLeft(): void {
		this.joined = false;
		this.held.leave();
	}

	/**
	 * Drive retries: send every op that is due (nextAttemptAt <= now) and not
	 * TTL-expired. Call after advancing the clock. No-op until joined.
	 */
	async tick(): Promise<void> {
		await this.flush();
	}

	/** Evict the oldest CREATE if there is one, else the oldest droppable op.
	 *  A dropped create is recoverable (its file stays untracked, so the
	 *  self-heal sweep re-pushes it). A delete is never evicted (`droppable`):
	 *  a queue holding only deletes grows past `maxQueue`, bounded by the
	 *  notes in the vault (an offline 600-note folder delete lost its oldest
	 *  100 deletes here, and those notes came back on the next pull). */
	private evictOldest(): void {
		let victim: string | undefined;
		let oldest: string | undefined;
		for (const [docId, e] of this.entries) {
			if (e.op.kind === "create") {
				victim = docId;
				break;
			}
			if (oldest === undefined && droppable(e.op)) oldest = docId;
		}
		victim ??= oldest;
		if (victim === undefined) return;
		const entry = this.entries.get(victim);
		this.entries.delete(victim);
		if (entry) this.onDrop?.(entry.op, "overflow");
		this.schedulePersist();
	}

	/** Drop and notify if the op belongs to a vault we are no longer syncing.
	 *
	 *  Checked HERE, at send time, rather than by a hook on the vault switch: the
	 *  crdt: topic rejoin flushes this queue, and on the OAuth-relogin route that
	 *  happens BEFORE any sync-start hook runs, so a switch-time clear was already
	 *  too late. Checking per op also keeps a same-vault reset non-destructive --
	 *  a queued delete has no REST fallback, so dropping the whole outbox on any
	 *  vault-state reset resurrected deleted notes.
	 *
	 *  Goes through onDrop like every other undelivered removal, so a discarded op
	 *  leaves the same warn-level trail the others do. */
	private dropIfForeignVault(docId: string, entry: Entry): boolean {
		const current = this.currentVaultId?.() ?? null;
		const owner = entry.op.vaultId ?? null;
		// No stamp (pre-upgrade op) or no current vault: nothing to compare.
		if (!owner || !current || owner === current) return false;
		this.entries.delete(docId);
		this.onDrop?.(entry.op, "vault-changed");
		this.settled(entry.op);
		this.schedulePersist();
		return true;
	}

	/** A rate-limit pause is held time, like a channel outage: credit it back
	 *  to every op's age so the TTL cannot expire the outbox while the server
	 *  sheds load. Runs once per pause, when the pause has ended. */
	private creditRateLimitPause(): void {
		const pause = this.rateLimit.takeEnded();
		if (!pause) return;
		for (const e of this.entries.values()) e.op.enqueuedAt = creditAge(e.op.enqueuedAt, pause);
		this.schedulePersist();
	}

	/** Drop and notify if the op has aged past its TTL. Returns true if dropped. */
	private dropIfExpired(docId: string, entry: Entry): boolean {
		if (!this.expired(entry.op, this.now())) return false;
		this.entries.delete(docId);
		this.onDrop?.(entry.op, "ttl");
		this.schedulePersist();
		return true;
	}

	/** Has `op` aged out? A delete never does, however old (#745): it has no
	 *  fallback, so dropping it lets the next pull resurrect the note, and a TTL
	 *  by wall clock dropped every delete queued before the app was closed for
	 *  5+ min. Staleness is the server's call instead: the delete carries the
	 *  state this device last saw (`baseSv`), and the server refuses it if the
	 *  note changed since. The ONE rule both `load` and the send loop apply. */
	private expired(op: CrdtOp, now: number): boolean {
		return droppable(op) && now - op.enqueuedAt > this.opts.opTtlMs;
	}

	/** Flat snapshot of pending ops, for persistence. */
	private pending(): CrdtOp[] {
		return [...this.entries.values()].map((e) => e.op);
	}

	/** Debounced persist: coalesces rapid mutations into one write. */
	private schedulePersist(): void {
		if (!this.persistFn || this.persistTimer !== null) return;
		this.persistTimer = window.setTimeout(() => {
			this.persistTimer = null;
			void this.persistFn?.(this.pending());
		}, this.persistDelayMs);
	}

	private backoffFor(attempts: number): number {
		// attempts = number of failures so far (>=1): base, base*2, base*4, ...
		return expBackoff(this.opts.baseBackoffMs, attempts - 1, this.opts.maxBackoffMs);
	}

	private async flush(): Promise<void> {
		if (!this.joined || this.flushing) return;
		this.flushing = true;
		try {
			// Snapshot keys so eviction/supersede during iteration is safe.
			for (const docId of [...this.entries.keys()]) {
				// The channel dropped mid-pass: every remaining send would fail
				// instantly and burn an attempt against a dead socket.
				if (!this.joined) break;
				if (this.rateLimit.paused()) break;
				this.creditRateLimitPause();
				const entry = this.entries.get(docId);
				if (!entry) continue;
				if (this.dropIfExpired(docId, entry)) continue;
				if (this.dropIfForeignVault(docId, entry)) continue;
				if (entry.op.staged) continue;
				if (entry.nextAttemptAt > this.now()) continue;
				await this.attempt(docId, entry);
			}
		} finally {
			this.flushing = false;
		}
	}

	private async attempt(docId: string, entry: Entry): Promise<void> {
		const result = await this.send(entry.op);
		// The op may have been superseded/evicted while send was in flight;
		// only act on it if this exact entry is still the pending one.
		if (this.entries.get(docId) !== entry) return;
		// Left while the send was in flight: the failure says nothing about the
		// op, only about the socket. Keep it, uncharged, for the next join.
		if (!this.joined && result !== "ok") return;

		if (
			result === "rate_limited" ||
			(typeof result === "object" && result.kind === "rate_limited")
		) {
			// Uncharged, like `held`: a server busy for longer than
			// MAX_ATTEMPTS backoffs must not drop a queued delete (the server
			// copy would survive). Waits what the reply asked, when it asked.
			entry.nextAttemptAt = this.rateLimit.hit(
				typeof result === "object" ? result.retryAfterMs : undefined,
			);
			this.schedulePersist();
			return;
		}
		if (result === "ok") {
			this.rateLimit.delivered();
			this.entries.delete(docId);
			this.settled(entry.op);
			this.schedulePersist();
			return;
		}
		if (result === "held" || typeof result === "object") {
			// Not a failure of this op: nothing was sent. Spending its attempts or
			// TTL here would drop every queued create during a 10 min cap hold.
			entry.op.enqueuedAt = this.now();
			entry.nextAttemptAt =
				this.now() +
				(typeof result === "object" ? result.retryAfterMs : this.opts.maxBackoffMs);
			// Persist the refreshed age, or a reload TTL-drops it by the old one.
			this.schedulePersist();
			return;
		}
		entry.op.attempts += 1;
		// A delete keeps retrying at the backoff ceiling (`droppable`): 8 failed
		// sends (a deploy, a shed `busy`) used to drop it for good.
		if (entry.op.attempts >= this.opts.maxAttempts && droppable(entry.op)) {
			this.entries.delete(docId);
			this.onDrop?.(entry.op, "max-attempts");
			this.schedulePersist();
			return;
		}
		if (entry.op.attempts === this.opts.maxAttempts) this.onDeleteStuck?.(entry.op);
		entry.nextAttemptAt = this.now() + this.backoffFor(entry.op.attempts);
	}

	private settled(op: CrdtOp): void {
		if (op.kind === "delete") this.onDeleteSettled?.(op);
	}
}

/** A span in which nothing could be delivered. */
export type HeldSpan = { from: number; until: number };

/** Credit a held span back to an op's age, counting only the part the op was
 *  actually queued for (an op enqueued mid-span is not aged negative). Shared
 *  by every socket op queue: ages count delivery time, never wall time. */
export function creditAge(queuedAt: number, span: HeldSpan): number {
	const heldFor = span.until - Math.max(span.from, queuedAt);
	return heldFor > 0 ? queuedAt + heldFor : queuedAt;
}

/** When a queue's channel went down, so its ops' age can be credited the
 *  held time on rejoin (construction counts as down: nothing is joined yet).
 *  Shared by the note-op queue and folder ops. */
export class HeldClock {
	private since: number | null;

	/** `since`: when it went down (default now). */
	constructor(
		private readonly now: () => number,
		since: number = now(),
	) {
		this.since = since;
	}

	isHeld(): boolean {
		return this.since !== null;
	}

	/** The channel went down (idempotent: the first leave starts the span). */
	leave(): void {
		this.since ??= this.now();
	}

	/** The channel joined: the held span, once (null when it was not held). */
	join(): HeldSpan | null {
		if (this.since === null) return null;
		const span = { from: this.since, until: this.now() };
		this.since = null;
		return span;
	}
}

/** The queue-wide pause after a `rate_limited` reply, shared by every socket
 *  op queue (note ops here, folder ops in folder-ops.ts). A rate limit is not
 *  the op's fault, so it spends no attempt: the WHOLE queue pauses, the pause
 *  grows per reply in a row (reset by the next delivered op), and the paused
 *  time is credited back to queued ops' age once it ends. The socket reply
 *  carries no Retry-After; the wait is `rateLimitWaitMs`, the same jittered
 *  formula as an HTTP rate limit. */
export class RateLimitPause {
	private until = 0;
	private streak = 0;
	/** Start of the pause not yet credited back to queued ops' age. */
	private from: number | null = null;

	constructor(
		private readonly now: () => number,
		private readonly wait: { baseMs: number; maxMs: number; rng?: () => number },
	) {}

	paused(): boolean {
		return this.now() < this.until;
	}

	/** A `rate_limited` reply: start or extend the pause; returns when it ends.
	 *  `askedMs` is the reply's `retry_after_ms`, when it named one. */
	hit(askedMs?: number): number {
		this.streak += 1;
		this.until = this.now() + rateLimitWaitMs(askedMs, this.streak, this.wait);
		this.from ??= this.now();
		return this.until;
	}

	/** An op was delivered: the next rate limit starts a fresh streak. */
	delivered(): void {
		this.streak = 0;
	}

	/** The ended pause not yet credited to queued ops' age, once (null while
	 *  none ended or it is still running). */
	takeEnded(): HeldSpan | null {
		if (this.from === null || this.paused()) return null;
		const ended = { from: this.from, until: this.until };
		this.from = null;
		return ended;
	}
}

/** Aggregates op drops into ONE report per reason per flush, so a 150-op
 *  overflow ships as one line instead of 150 (the remote log buffer holds
 *  200). Drops used to be warn-only, invisible with diagnostics off, which is
 *  why the 2026-10-09 first sync lost ~600 creates without a single client
 *  log line. Counts only; the caller maps each reason to a LITERAL anomaly
 *  code (`crdt_op_dropped_<reason>`) so the codes stay greppable. */
export function makeDropReporter(
	emit: (reason: DropReason, counts: { count: number; creates: number }) => void,
): { onDrop: (op: CrdtOp, reason: DropReason) => void; flush: () => void } {
	const tally = new Map<DropReason, { count: number; creates: number }>();
	return {
		onDrop: (op, reason) => {
			const t = tally.get(reason) ?? { count: 0, creates: 0 };
			t.count += 1;
			if (op.kind === "create") t.creates += 1;
			tally.set(reason, t);
		},
		flush: () => {
			for (const [reason, counts] of tally) emit(reason, counts);
			tally.clear();
		},
	};
}
