import { errMsg } from "../error-util";
import { docKindFor } from "../file-kind";
import { noteRef } from "../note-ref";
import { rlog } from "../remote-log";
import type { SyncEngine } from "../sync";
import { isDestroyedError } from "./destroyed-error";
import { InvariantChecker, type InvariantViolation } from "./invariants";
import { LineageRecovery } from "./lineage-recovery";
import type { NoteIdMap } from "./note-id-map";
import { ProviderRegistry, type ResendStore } from "./provider-registry";
import { fromB64 } from "./wire";

/** SyncEngine members the CRDT wiring actually touches. Structural so tests can
 *  pass a lightweight fake without standing up the whole engine. */
type WiringSyncEngine = Pick<
	SyncEngine,
	| "flushFromCrdt"
	| "flushStrandedNote"
	| "isUnchangedSynced"
	| "keepConflictCopy"
	| "holdText"
	| "setConfirmed"
	| "settleRow"
	| "settleOlderWork"
	| "writeNoteIfDiskStill"
	| "materializeEmptyDiscovered"
	| "reconcileNoteIdMapFromManifest"
	| "isSyncBlocked"
	| "ensureNoteIdMapped"
	| "repairOrphanedClaim"
	| "clearPushedBaselineForId"
	| "applyPushedNoteUpdate"
	| "discoverAnnouncedNote"
	| "applyLiveOpWithSeq"
	| "commitCrdtConvergence"
	| "recordUndeliveredCrdtEdit"
	| "loadServerState"
	| "captureDiskDrift"
	| "prepareLineageReset"
	| "adoptResetLineage"
	| "readLineageAdoptState"
> &
	Partial<
		Pick<
			SyncEngine,
			| "isLoadUndecided"
			| "settleUndecided"
			| "serverHoldsNote"
			| "serverTookText"
			| "editAwaitsServer"
			| "serverChanged"
			| "baselineDiffers"
			| "baselineMark"
			| "baseOfFile"
		>
	>;

/** How often the structural invariants are swept. Cheap (set arithmetic over
 *  in-memory state), so this is about log volume, not CPU. */
const INVARIANT_CHECK_INTERVAL_MS = 60_000;

export interface CrdtWiringDeps {
	/** Path <-> note_id sidecar. The wire is id-keyed; disk I/O is path-keyed,
	 *  so every callback resolves id -> path through `pathForId`. */
	noteIdMap: NoteIdMap;
	syncEngine: WiringSyncEngine;
	/** Outbound transport for CRDT frames (the note WS channel's `sendCrdt`).
	 *  Returns whether the socket took the frame; `onStored` runs when the
	 *  server replies that it stored it. */
	sendCrdt: (docId: string, frame: string, gen: number, onStored: () => void) => unknown;
	/** `crdt_rebase` over the current socket (`NoteChannel.crdtRebase`). Absent:
	 *  lineage recovery cannot run (tests that do not exercise it). */
	crdtRebase?: (
		docId: string,
		gen: number,
		b64: string,
	) => Promise<{ gen: number; outcome: string }>;
	/** A note's doc was replaced by a newer lineage: re-bind any editor showing
	 *  `path` to the new doc (`CrdtLiveViews.rebindPath`). */
	onLineageReset?: (path: string) => void;
	/** True when a live editor binding owns `path` on disk — flushes skip it so
	 *  the binding stays authoritative. Backed lazily by CrdtLiveViews (which is
	 *  constructed after this wiring), so it must be a closure, not a value. */
	isBound: (path: string) => boolean;
	/** Every currently bound path. Enumerable counterpart to `isBound`, so the
	 *  invariant checker can assert properties across the whole binding set
	 *  rather than one path at a time. Same lazy-closure reason as `isBound`.
	 *  Optional: a caller that omits it simply reports no bound paths, which
	 *  makes the binding invariants vacuous rather than throwing. */
	boundPaths?: () => string[];
	/** Fix wave 6: called whenever a remote-merge flush is skipped BECAUSE
	 *  `path` is bound (i.e. right where the editor binding painted the
	 *  update instead of a disk write). Headless/unfocused Obsidian (CI)
	 *  doesn't promptly flush a programmatically-updated editor buffer to
	 *  disk on its own — this is the nudge: the caller (main.ts, which HAS
	 *  Obsidian API access — this file deliberately doesn't) requests
	 *  Obsidian's own save pipeline for the bound view, debounced. Optional;
	 *  omitted in tests that don't exercise it. Never throws (the caller's
	 *  contract, not enforced here). */
	onBoundUpdate?: (path: string) => void;
	/** What the OPEN editor for `path` currently shows, or null when there is no
	 *  readable view for it. Backed by CrdtLiveViews, same lazy-closure reason
	 *  as `isBound`.
	 *
	 *  Needed because `onBoundUpdate` nudges Obsidian to save the EDITOR BUFFER,
	 *  and that buffer is only current for what the live binding paints — the
	 *  body. Frontmatter is observed by nothing, so nudging on a remote
	 *  frontmatter change writes the STALE block to disk and `seedContentInto`
	 *  puts it back in the doc: a silent revert (#483 defect 1). Comparing the
	 *  editor (not disk) is what makes it safe to type frontmatter locally.
	 *  Optional: omitted means "cannot confirm", which `boundFlushDecision`
	 *  resolves toward writing rather than reverting. */
	boundEditorText?: (path: string) => string | null;
	/** True once `noteId`'s crdt_create has been server-acked (its DB row
	 *  exists) — CrdtManagerOptions.canSendLive. A brand-new note's live edits
	 *  land in the Y.Doc immediately (never lost) but must NOT stream a
	 *  crdt_msg before the row exists: the server silently drops it
	 *  (note_not_found). Omitted in tests defaults to always-send (matches
	 *  pre-gate behavior). */
	canSendLive?: (noteId: string) => boolean;
	/** Debounce before a stranded-flush batch reconciles + retries. */
	strandHealDebounceMs?: number;
	/** IndexedDB store namespace (CrdtManagerOptions.dbPrefix). Production omits
	 *  it — each real device has its own browser origin. Set only by tests that
	 *  run two "devices" against one shared fake-indexeddb process. */
	dbPrefix?: string;
	/** See `ProviderRegistryOpts.resendStore` (#658). */
	resendStore?: ResendStore;
	/** See ProviderRegistryOpts.ackScope. */
	ackScope?: () => string;
	/** See ProviderRegistryOpts.lcaFor (tests only). */
	lcaFor?: (noteId: string) => string | null;
	/** A disk merge that conflicted (kept both). */
	onDirtyMerge?: (noteId: string) => void;
}

export interface CrdtWiring {
	/** The provider-model engine — plays the old manager/channel/enrollment roles. */
	manager: ProviderRegistry;
	channel: ProviderRegistry;
	enrollment: ProviderRegistry;
	/** Inbound CRDT frame handler (channel.onCrdtMessage). */
	onCrdtMessage: (docId: string, b64: string, gen: number) => void;
	/** The server refused a frame with `lineage_stale` (channel.onLineageStale). */
	onLineageStale: (docId: string, gen: number) => void;
	/** Remote room-open announce handler (channel.onCrdtDocReady). `path` is
	 *  carried on the announce (backend addition) so an empty note can be
	 *  discovered immediately; absent on pre-path backends. */
	onCrdtDocReady: (docId: string, path?: string) => void;
	/** Server dropped a crdt_msg we sent for an unknown note_id (backend #955,
	 *  plugin #202) — the create-race cross-wire signature. Handler kicks the
	 *  sync engine's coalesced live id-map reconcile (channel.onCrdtNoteNotFound). */
	onCrdtNoteNotFound: (docId: string) => void;
	/** Server-pushed Yjs update for an IDLE note, fanned out over the per-vault
	 *  channel regardless of CRDT-room enrollment (channel.onNoteYjsUpdate).
	 *  `seq` (Phase D2 gap-heal, Task 3) routes through
	 *  SyncEngine.applyLiveOpWithSeq — see its definition for the decision. */
	onNoteYjsUpdate: (
		noteId: string,
		b64: string,
		head: string,
		seq: number | null | undefined,
		gen: number,
	) => void;
	/** Reconcile the noteIdMap from the manifest, then retry every stranded
	 *  flush. Exposed for tests + teardown; production fires it via the debounce
	 *  timer set in the manager's onFlushToDisk. */
	drainStrandedFlushes: () => Promise<void>;
	/** Run the structural invariant sweep once, on demand (Sync Center / e2e
	 *  probe). The periodic sweep runs on its own timer from wiring setup. */
	checkInvariants: () => Promise<InvariantViolation[]>;
	/** Reset per-id strand-heal retry counters. Call when the noteIdMap was just
	 *  reconciled wholesale (reconnect) — stranded ids deserve fresh attempts
	 *  against the now-current map, not counters left over from before the drift
	 *  was fixed (final review MINOR-6). */
	clearStrandHealAttempts: () => void;
	/** Clear the pending strand-heal timer (call from the plugin's onunload). */
	dispose: () => void;
}

const DEFAULT_STRAND_HEAL_DEBOUNCE_MS = 750;
const STRAND_HEAL_MAX_ATTEMPTS = 5;

/** Pure retry/give-up decision for one strand-heal drain pass (e2e test_43
 *  burst mechanism, round 3 — see `drainStrandedFlushes`). Given the ids
 *  stranded since the last heal and a path resolver (called
 *  AFTER the caller's manifest reconcile), partitions each id into: flush now
 *  (path resolved), retry (path still unknown, under the attempt cap), or
 *  give up (cap exceeded — content stays safe in the Y.Doc; no disk write, no
 *  further retry this session). `attempts` is mutated in place so repeated
 *  calls across drain cycles accumulate the count per id correctly. Exported
 *  standalone (no Obsidian API dependency) so the retry logic is unit-testable
 *  without standing up the full wiring. */
export function partitionStrandedFlushes(
	pending: Iterable<string>,
	resolvePath: (id: string) => string | null,
	attempts: Map<string, number>,
	maxAttempts: number,
): {
	toFlush: Array<{ id: string; path: string }>;
	toRetry: string[];
	toGiveUp: string[];
} {
	const toFlush: Array<{ id: string; path: string }> = [];
	const toRetry: string[] = [];
	const toGiveUp: string[] = [];
	for (const id of pending) {
		const path = resolvePath(id);
		if (path) {
			attempts.delete(id);
			toFlush.push({ id, path });
			continue;
		}
		const attempt = (attempts.get(id) ?? 0) + 1;
		attempts.set(id, attempt);
		if (attempt >= maxAttempts) {
			toGiveUp.push(id);
		} else {
			toRetry.push(id);
		}
	}
	return { toFlush, toRetry, toGiveUp };
}

/**
 * Build the CRDT data-plane glue that used to live inline in main.ts: the
 * CrdtManager / CrdtChannel / CrdtEnrollment trio with their id -> path
 * resolving callbacks, the two channel handlers (`onCrdtMessage`,
 * `onCrdtDocReady`), and the stranded-flush self-heal (#187).
 *
 * Kept OUT of here (they stay in main.ts) because they touch Obsidian or
 * plugin-lifecycle state, not the keying/CRDT layer:
 *   - CrdtLiveViews (app + workspace) — reached via the `isBound` closure;
 *   - `onCrdtJoined` / `onCrdtJoinError` — set plugin flags + show Notices +
 *     call reopenRoomsOnRejoin; they delegate the manager activation to
 *     `syncEngine.setCrdtManager(wiring.manager)`;
 *   - the connect/disconnect reconcile in `onStatusChange` — per-session flags
 *     + catch-up pull.
 */
export function createCrdtWiring(deps: CrdtWiringDeps): CrdtWiring {
	const { noteIdMap, syncEngine } = deps;
	const debounceMs = deps.strandHealDebounceMs ?? DEFAULT_STRAND_HEAL_DEBOUNCE_MS;

	// Stranded ids (unknown id -> no disk path), coalesced so a burst of
	// stranded flushes shares ONE reconcile. Ids only: the drain writes the doc's
	// projection at drain time, never a snapshot from strand time (#569).
	const strandedFlushes = new Set<string>();
	let strandHealTimer: number | null = null;
	// Per-id heal attempt count (e2e test_43 burst mechanism, round 3): a single
	// manifest fetch can race a just-created note's own commit — the server
	// confirms the note exists moments later than this device's first heal
	// attempt reads the manifest. Without a retry, that one-shot miss permanently
	// stranded the id (content stays in the Y.Doc, but nothing ever calls
	// healUnknownNoteId again this session). Capped so a genuinely orphaned id
	// (never resolves) stops retrying.
	const strandHealAttempts = new Map<string, number>();

	async function drainStrandedFlushes(): Promise<void> {
		const pending = new Set(strandedFlushes);
		strandedFlushes.clear();
		try {
			await syncEngine.reconcileNoteIdMapFromManifest();
		} catch (e) {
			rlog().warn("crdt", `strand-heal reconcile failed: ${errMsg(e)}`);
		}
		const { toFlush, toRetry, toGiveUp } = partitionStrandedFlushes(
			pending,
			(id) => noteIdMap.pathForId(id),
			strandHealAttempts,
			STRAND_HEAL_MAX_ATTEMPTS,
		);
		for (const id of toGiveUp) {
			rlog().warn(
				"crdt",
				`onFlushToDisk: giving up on note_id=${id} after ` +
					`${STRAND_HEAL_MAX_ATTEMPTS} heal attempts — retained in Y.Doc`,
			);
		}
		// Re-queue unresolved ids for another debounced heal cycle instead of
		// dropping them after one manifest fetch — a just-created note (e.g. one
		// of several in a rapid burst) can commit server-side moments after this
		// device's first reconcile read the manifest.
		for (const id of toRetry) {
			rlog().warn(
				"crdt",
				`onFlushToDisk: still no path for note_id=${id} after heal — retrying`,
			);
			healUnknownNoteId(id);
		}
		for (const { id, path } of toFlush) {
			if (deps.isBound(path)) continue; // live editor owns disk
			// The primary onFlushToDisk path throws on a refused write; this healed
			// path can't await (fire-and-forget batch), so surface refusal/failure
			// via rlog instead of discarding it — content stays safe in the Y.Doc.
			syncEngine
				.flushStrandedNote(path, id)
				.then((ok) => {
					if (!ok)
						rlog().warn(
							"crdt",
							`strand-heal flush refused for ${noteRef(path)} — retained in Y.Doc`,
						);
				})
				.catch((e) =>
					rlog().warn(
						"crdt",
						`strand-heal flush failed for ${noteRef(path)}: ${errMsg(e, path)} — retained in Y.Doc`,
					),
				);
		}
	}

	/** Re-resolve a stranded inbound CRDT note (unknown id -> no disk path) by
	 *  reconciling the noteIdMap from the server manifest, then retrying the
	 *  flush. Debounced so a burst of stranded flushes shares ONE reconcile.
	 *  Self-heals a mid-session map drift the once-per-connect reconcile misses. */
	function healUnknownNoteId(noteId: string): void {
		strandedFlushes.add(noteId);
		if (strandHealTimer !== null) return;
		strandHealTimer = window.setTimeout(() => {
			strandHealTimer = null;
			void drainStrandedFlushes();
		}, debounceMs);
	}

	// The provider-model engine plays all three old roles (manager + channel +
	// enrollment) — see provider-registry.ts. Its `send` wraps deps.sendCrdt with
	// the create-ack gate and durable recording of refused ops; a refused frame
	// also buffers in the provider and flushes on rejoin. There is NO onUpdate/box indirection: the
	// provider sends its own local updates through this `send`.
	// Lineage recovery (docs/context/crdt-lineage-generation.md). Late-bound:
	// it needs the registry built just below.
	let recovery: LineageRecovery | null = null;
	const recoverLineage = (noteId: string, gen: number): void => {
		// Gate shut: the adopt could not write disk. The next refused frame
		// after the gate opens starts it again.
		if (!recovery || syncEngine.isSyncBlocked()) return;
		void recovery.recover(noteId, gen);
	};
	const registry = new ProviderRegistry({
		onLineageMismatch: recoverLineage,
		dbPrefix: deps.dbPrefix,
		resendStore: deps.resendStore,
		ackScope: deps.ackScope,
		lcaFor: deps.lcaFor,
		onDirtyMerge: deps.onDirtyMerge,
		// The registry write-back goes through the engine's one guarded write. An
		// open editor owns the note's disk: nudge its save instead.
		writeIfDiskStill: async (noteId, expectedDisk, text) => {
			const path = noteIdMap.pathForId(noteId);
			if (!path) return null;
			if (deps.isBound(path)) {
				deps.onBoundUpdate?.(path);
				return null;
			}
			return syncEngine.writeNoteIfDiskStill(path, expectedDisk, text);
		},
		onMergeConflict: async (noteId, diskText) => {
			const path = noteIdMap.pathForId(noteId);
			return path
				? syncEngine.keepConflictCopy(path, diskText, "disk edit overlaps the doc")
				: false;
		},
		holdText: async (noteId, text) => {
			const path = noteIdMap.pathForId(noteId);
			if (path) await syncEngine.holdText(path, text);
		},
		onConfirmed: (noteId, confirmed) => syncEngine.setConfirmed(noteId, confirmed),
		onLoaded: (noteId) => syncEngine.settleRow(noteId),
		onUnsettled: (noteId) => syncEngine.settleOlderWork(noteId),
		send: (docId, frame, kind, gen, onStored) => {
			// Create-before-edit: hold OPS until the note's server row exists. Never
			// hold a "handshake" frame (syncStep1, or the syncStep2 written in reply
			// to one) — see FrameKind in note-provider.ts. Holding the pull made
			// socketConverge's diverged-note re-handshake a silent no-op for every
			// note discovered via note_changed whose Yjs fan-out was missed (#1130,
			// e2e test_48): hasServerNote stayed false forever, so the heal frame was
			// dropped and the note never caught up.
			//
			// A refused frame's edit stays in the Y.Doc; the durable queue records
			// that it still has to be delivered (#516 — see
			// `SyncEngine.recordUndeliveredCrdtEdit`).
			if (kind === "op" && deps.canSendLive && !deps.canSendLive(docId)) {
				syncEngine.recordUndeliveredCrdtEdit(docId);
				return false;
			}
			// sendCrdt's return is P1's delivered/dropped signal (unknown-typed on the
			// dep); false === the socket refused the frame.
			const ok = deps.sendCrdt(docId, frame, gen, onStored) !== false;
			if (!ok && kind === "op") syncEngine.recordUndeliveredCrdtEdit(docId);
			return ok;
		},
		onFlushToDisk: async (noteId, content, fmChanged, firstLoad) => {
			let path = noteIdMap.pathForId(noteId);
			if (!path) {
				// Unknown id: content is safe in the Y.Doc; heal the id from the
				// manifest and retry so a drift self-heals instead of stranding.
				healUnknownNoteId(noteId);
				return undefined;
			}
			// The editor owns disk for a bound path; a remote merge just painted in,
			// so nudge Obsidian's own save (fix wave 6) instead of double-writing.
			//
			// "Painted in" covers the BODY only. Nothing observes the frontmatter
			// shared types, so on a remote FRONTMATTER change the nudge saves the
			// editor's stale block over the new one and seedContentInto writes it
			// back into the doc — reverted, not merely delayed (#483 defect 1).
			//
			// `fmChanged` comes from the registry, which compares this projection's
			// block against the previous one. It deliberately does NOT ask the
			// editor: in Live Preview the CM document is body-only, so it carries
			// no fence and every note WITH frontmatter looked changed — turning the
			// nudge into a direct write under a live editor on the default mode.
			const undecided = syncEngine.isLoadUndecided?.(noteId) === true;
			if (undecided) {
				if ((await syncEngine.settleUndecided?.(noteId)) === false) return false;
				// Go on: the write that settled it may have begun before `content` (#971).
				path = noteIdMap.pathForId(noteId) ?? path;
			}
			if (deps.isBound(path) && !fmChanged) {
				deps.onBoundUpdate?.(path);
				return undefined;
			}
			// Return false on a real write failure so applyRemoteUpdate rejects and
			// the caller leaves crdtHead unadvanced (#235).
			// A closed note's first server state: disk may hold input the load
			// gate held, so the write merges it in (or keeps a copy), never over it.
			// Settling has done that already.
			const loaded = firstLoad && !undecided && !deps.isBound(path) ? noteId : undefined;
			return (await syncEngine.flushFromCrdt(path, content, loaded, noteId)) === false
				? false
				: undefined;
		},
		// Adopt-first seed gate: never re-encode content the server already holds.
		isUnchangedSynced: (noteId, content) => {
			const path = noteIdMap.pathForId(noteId);
			return path ? syncEngine.isUnchangedSynced(path, content) : false;
		},
		// The load gate: a server-known note with an empty doc takes no local
		// input until the server's state is loaded (see awaitsServerState).
		// Not `canSendLive` alone: while a local rename waits for its create no op
		// may be sent, but the server has the text (#833).
		serverHolds: (noteId) =>
			deps.canSendLive?.(noteId) === true || syncEngine.serverHoldsNote?.(noteId) === true,
		loadUndecided: (noteId) =>
			syncEngine.isLoadUndecided?.(noteId) === true ||
			syncEngine.editAwaitsServer?.(noteId) === true,
		serverChanged: (noteId) => {
			if (syncEngine.serverChanged?.(noteId) !== true) return false;
			const path = noteIdMap.pathForId(noteId);
			return path === null || !deps.isBound(path); // an open note's room has it live
		},
		isOpen: (noteId) => {
			const path = noteIdMap.pathForId(noteId);
			return path !== null && deps.isBound(path);
		},
		baseOfFile: (noteId, docText) => syncEngine.baseOfFile?.(noteId, docText) ?? null,
		baselineDiffers: (noteId, text) => syncEngine.baselineDiffers?.(noteId, text) === true,
		onAwaitingServer: (noteId) => void syncEngine.loadServerState(noteId),
		baselineMark: (noteId) => syncEngine.baselineMark?.(noteId),
		onPersistError: (noteId, err) => {
			rlog().warn(
				"crdt",
				`IndexedDB persist error for ${noteRef(noteIdMap.pathForId(noteId))} (id=${noteId}) — sync continues in-memory: ${errMsg(err, noteIdMap.pathForId(noteId))}`,
			);
		},
		// Convergence commit (idempotent; no-op when nothing staged). The text-verify
		// gate inside is being retired — the provider already converged via STEP2.
		onSynced: (noteId) => void syncEngine.commitCrdtConvergence(noteId),
		// Empty first STEP2 = the server's "genuinely empty note" signal; materialize
		// off the handshake so a slow content STEP2 can't race an empty file (#547).
		onEmptyStep2: (noteId) => {
			const path = noteIdMap.pathForId(noteId);
			if (!path) {
				rlog().warn(
					"crdt",
					`onEmptyStep2: no known path for note_id=${noteId} — skipping materialize`,
				);
				return;
			}
			void syncEngine.materializeEmptyDiscovered(path, noteId);
		},
		docKind: (noteId) => {
			const path = noteIdMap.pathForId(noteId);
			return path ? docKindFor(path) : undefined;
		},
	});

	const rebase = deps.crdtRebase;
	if (rebase) {
		recovery = new LineageRecovery({
			registry,
			rebase,
			captureDrift: async (noteId) => {
				if (!(await syncEngine.captureDiskDrift(noteId)))
					throw new Error("disk holds an edit kept nowhere");
			},
			readAdoptState: (noteId, gen) => syncEngine.readLineageAdoptState(noteId, gen),
			keepConflictCopy: async (noteId, text) => {
				const path = noteIdMap.pathForId(noteId);
				return path
					? syncEngine.keepConflictCopy(path, text, "lineage expired, local text differs")
					: false;
			},
			prepareReset: (noteId, text) => syncEngine.prepareLineageReset(noteId, text),
			afterReset: async (noteId, gen) => {
				const path = noteIdMap.pathForId(noteId);
				if (path) deps.onLineageReset?.(path);
				await syncEngine.adoptResetLineage(noteId, gen);
			},
			rehandshake: (noteId) => {
				if (registry.enrolled.has(noteId)) {
					registry.reset(noteId);
					registry.enroll(noteId, "lineage_current");
				} else void registry.flushHeldState(noteId).catch(() => undefined);
			},
		});
	}

	// The one engine plays all three old roles.
	const manager = registry;
	const channel = registry;
	const enrollment = registry;

	// docId is the bare note_id (Task 6) — forwarded to handleFrame directly.
	const onCrdtMessage = (docId: string, b64: string, gen: number): void => {
		channel.receive(docId, b64, gen).catch((e) => {
			// A frame for a DELETED note is expected, not a fault: the server can
			// fan out or reply for a note this device just tore down. Swallow
			// exactly this error and nothing else — dropping it here is the whole
			// point of the tombstone, so it must not
			// masquerade as a malformed-frame warning.
			if (isDestroyedError(e)) {
				rlog().info("crdt", `frame dropped for deleted note_id=${docId}`);
				return;
			}
			// Malformed frame / doc-open failure: log + drop — never leak an
			// unhandled rejection from the inbound hot path.
			rlog().warn(
				"crdt",
				`handleFrame failed for note_id=${docId}: ${errMsg(e)} — frame dropped`,
			);
		});
	};

	// Vault-channel fan-out (P1): applies a server-pushed Yjs update to an IDLE
	// note (no dedicated CRDT room) without ever STEP1-enrolling it. The sync
	// engine itself guards confirmed/live-bound state and isolates failures.
	// Wrapped in applyLiveOpWithSeq (Phase D2 gap-heal, Task 3): the apply
	// ALWAYS runs (every branch); the per-path seq is stamped ONLY when the
	// apply reports the op actually landed ("applied"), so a pended/deferred
	// op can never fence-mask the replay row that carries its content.
	const onNoteYjsUpdate = (
		noteId: string,
		b64: string,
		head: string,
		seq: number | null | undefined,
		gen: number,
	): void => {
		void syncEngine.applyLiveOpWithSeq(noteId, seq, () =>
			syncEngine.applyPushedNoteUpdate(noteId, fromB64(b64), head, gen),
		);
	};

	// Discovery: when another device opens a room (server announces
	// crdt_doc_ready), enroll the note here so a sync-step-1 fires and we pull it
	// even if we've never opened it.
	const onCrdtDocReady = (docId: string, announcedPath?: string): void => {
		// While the sync gate is closed, skip enrollment: STEP2 ops would integrate
		// into the Y.Doc but never flush, and after gate-accept the re-handshake
		// delivers zero new ops. Gating here keeps gated-period state out of the doc
		// entirely; the announce re-fires via pull discovery once the gate opens.
		if (syncEngine.isSyncBlocked()) return;
		// Live heal for the create-race: an announce naming an id the map cannot
		// resolve means another writer owns this note under an identity we never
		// learned — enrollment alone would sync a doc we can't flush (no path).
		// Kick the coalesced manifest reconcile so the mapping lands now, not at
		// the next cold start.
		syncEngine.ensureNoteIdMapped(docId);
		// Empty-note discovery (e2e test_27): an empty note's genesis emits ZERO
		// Y.Doc ops, so no note_yjs_update ever fans out — the announce carries only
		// the id and (now) the path. Without this the note is found ~30s later via
		// the level-triggered pull. When the announce carries a path, run a per-note
		// discovery+adopt now so the empty-materialize backstop writes the file in
		// seconds. discoverAnnouncedNote is gate-safe, skips notes already on disk /
		// live-bound / locally deleted, and NEVER opens a dedicated room (that was
		// the connect-storm) — it reuses the socket catch-up delta path and isolates
		// its own failure, so the fire-and-forget call can't throw out of here.
		if (announcedPath !== undefined)
			void syncEngine.discoverAnnouncedNote(docId, announcedPath);
		// Vault-channel fan-out: an IDLE note (not open in an editor) converges over
		// the note_yjs_update broadcast (applyPushedNoteUpdate) — it must NOT open a
		// dedicated room. This announce-driven enroll was the primary connect-storm
		// source: pre-fan-out, every crdt_doc_ready fanned an enroll to every device.
		// Enroll (STEP1) ONLY when a live editor binding owns the note, matching every
		// other enroll gate. An unmapped id can't be open, so pathForId null → skip.
		const path = noteIdMap.pathForId(docId);
		if (path !== null && deps.isBound(path)) enrollment.enroll(docId, "doc_ready");
	};

	// Backend #955 (plugin #202): the server tells us when a crdt_msg we sent
	// was dropped for an unknown note_id — heal the id map immediately.
	// ensureNoteIdMapped is NOT disk-write-free (its reconcile can reach
	// sweepPendingOrphans → trashFile); it is intrinsically gate-safe (#204),
	// and we gate here too, matching the sibling onCrdtDocReady.
	const onCrdtNoteNotFound = (docId: string): void => {
		if (syncEngine.isSyncBlocked()) return;
		// Healing the map is only half of it: the dropped frame's content was
		// already banked as the echo baseline when routeModify consumed it, so a
		// re-mapped note would still echo-skip its own undelivered bytes forever.
		// Un-bank first — the reconcile below can re-key the map out from under
		// the lookup this needs. Not when the server had it all: the frame was a
		// handshake for a note deleted there meanwhile. Un-banked, the delete that
		// follows took the server's own text for an unsent edit (plugin #885).
		if (!syncEngine.serverTookText?.(docId)) syncEngine.clearPushedBaselineForId(docId);
		// THIS reply — not the announce — is the server stating it has no row for
		// the id, which is what licenses re-driving the create (#1550). Handled
		// before the reconcile because that sweep cannot see an orphan at all:
		// it iterates the notes the server LISTS, and an id the server has never
		// had appears in none of them.
		if (syncEngine.repairOrphanedClaim(docId)) return;
		syncEngine.ensureNoteIdMapped(docId);
	};

	// The mint guard must be able to tell a live claim from a headstone. Wired
	// here because it is the one place that holds both the identity store and
	// the registry that owns tombstones; SyncStore itself must not reach for the
	// registry. Without it, a note recreated at the path of a REMOTELY deleted
	// one resolves to that note's destroyed doc and cannot sync until reload.
	// Optional-chained for the test doubles, which hand in a bare NoteIdMap-shaped
	// object with no store. Production always has one — NoteIdMap constructs its
	// own when the index room does not supply it.
	noteIdMap.store?.setTombstoneCheck?.((noteId) => registry.removedIds.has(noteId));

	// Runtime invariants (invariant). Violations report at WARN — the level
	// that actually reaches Loki — so structural drift surfaces in prod instead
	// of being inferred from a downstream symptom weeks later.
	const invariants = new InvariantChecker({
		getContext: () => ({
			removedNoteIds: registry.removedIds,
			residentNoteIds: new Set(registry.docs.keys()),
			enrolledNoteIds: registry.enrolled,
			liveBoundPaths: new Set(deps.boundPaths?.() ?? []),
			mappedPaths: new Set(Object.keys(noteIdMap.toJSON())),
			pathForId: (id) => noteIdMap.pathForId(id),
			idForPath: (path) => noteIdMap.get(path),
		}),
		onViolation: (v) => {
			rlog().warn("crdt", `invariant violated [${v.id}]: ${v.detail}`);
		},
	});
	invariants.startPeriodicChecks(INVARIANT_CHECK_INTERVAL_MS);

	function dispose(): void {
		invariants.stop();
		if (strandHealTimer !== null) {
			window.clearTimeout(strandHealTimer);
			strandHealTimer = null;
		}
	}

	return {
		manager,
		channel,
		enrollment,
		onCrdtMessage,
		onLineageStale: recoverLineage,
		onCrdtDocReady,
		onCrdtNoteNotFound,
		onNoteYjsUpdate,
		drainStrandedFlushes,
		/** On-demand invariant sweep (Sync Center / e2e probe). */
		checkInvariants: () => invariants.checkAll(),
		clearStrandHealAttempts: () => strandHealAttempts.clear(),
		dispose,
	};
}
