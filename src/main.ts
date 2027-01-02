/**
 * Engram Sync — Obsidian plugin for bidirectional note sync with Engram.
 *
 * Pushes vault changes to Engram for indexing/search.
 * Pulls MCP-created notes and changes from other devices.
 */
import {
	FileSystemAdapter,
	MarkdownView,
	Notice,
	normalizePath,
	Platform,
	Plugin,
	requestUrl,
	TFile,
	TFolder,
} from "obsidian";
import { EngramApi, withTimeout } from "./api";
import {
	ApiKeyAuth,
	type AuthProvider,
	bindPending,
	OAuthAuth,
	pendingFor,
	type RefreshFn,
	seededAccessToken,
} from "./auth";
import { ackScopeFor, isCleartextRemote, migrateCloudApiUrl, withClearedAuth } from "./auth-state";
import { migrateBackendMode, offersUpgrades, switchMode } from "./backend-mode";
import { BaseStore } from "./base-store";
import {
	connectRetryDelayMs,
	isRetryableJoinReason,
	makeCrdtCatchupSender,
	NoteChannel,
} from "./channel";
import { IndexRoom } from "./crdt/index-room";
import { liveBindingPlugin, setLiveBindingCoordinator } from "./crdt/live/live-binding";
import { CrdtLiveViews } from "./crdt/live/live-views";
import { NoteIdMap } from "./crdt/note-id-map";
import type { ProviderRegistry } from "./crdt/provider-registry";
import { ensureDocSchema } from "./crdt/schema";
import { type CrdtWiring, createCrdtWiring } from "./crdt/wiring";
import { type CrdtOpPayload, makeCrdtOpSend, NotesCapGate, planLimitOf } from "./crdt-op-dispatch";
import { type CrdtOp, CrdtOpQueue, makeDropReporter } from "./crdt-op-queue";
import { createDebugApi, installDebugApi, uninstallDebugApi } from "./debug-api";
import { destroyDevLog, devLog, initDevLog } from "./dev-log";
import { DeviceFlowModal } from "./device-flow-modal";
import { clientContext } from "./device-name";
import { isMarkdownPath } from "./file-kind";
import { fileTimes, liveEditTimes } from "./file-times";
import type { FolderIndexSnapshot, FolderOp } from "./folder-ops";
import { setLogSink } from "./has-logging";
import { noteRef } from "./note-ref";
import {
	credentialsInPlaintext,
	loadSecrets,
	type SecretStore,
	secretStoreOf,
	settingsForDisk,
	signedOutBySync,
	storePendingRefresh,
} from "./secret-store";
import { PromiseTracker, setActiveTracker } from "./track-promise";

/** Replaced by esbuild at build time (see esbuild.config.mjs `define`). */
declare const DEV_MODE: boolean;

import { sha256Hex } from "./content-hash";
import { registerDiagnostics } from "./diagnostics";
import { errMsg, isHttpStatus } from "./error-util";
import { ExplicitFolders } from "./explicit-folders";
import { currentLocale, obsidianLocale, t, tInto } from "./i18n";
import { userErrorMessage } from "./i18n/user-error";
import type { SavedIgnore } from "./ignored-files";
import { type LegalNotice, noticeKey, noticesToShow, noticeText } from "./legal-notices";
import { isPlanJoinReason } from "./limit-copy";
import { LimitExceededError } from "./limit-error";
import { notifyLimitExceeded } from "./limit-toast";
import { announceOutsideVaultImports, outsideImportsNoticeFragment } from "./outside-vault-imports";
import {
	clearPendingLink,
	type DeviceFlowResult,
	exchangeDeviceCode,
	loadPendingLink,
	type PendingLink,
} from "./pending-link";
import { parsePlanState } from "./plan-state";
import { atomicWriteJson, resilientReadJson } from "./plugin-data-io";
import { setPluginVersion } from "./plugin-version";
import { PreviewUnavailableError } from "./preview-error";
import type { PullRetry } from "./pull-retry";
import { destroyRemoteLog, initRemoteLog, LOG_LIMIT_STORE_KEY, rlog } from "./remote-log";
import { SearchModal } from "./search-modal";
import { SEARCH_VIEW_TYPE, SearchView } from "./search-view";
import { checkServerTooOldForSocket } from "./server-too-old";
import { EngramSyncSettingTab } from "./settings";
import {
	migrateDiagnosticsEnabled,
	reconcileDiagnosticsWindow,
	stripRetiredSettings,
} from "./settings-migrate";
import { createSingleFlight } from "./single-flight";
import { type GateEvent, reconcileColdStart, SyncEngine } from "./sync";
import { joinReporter, reportPlanLoadFailure } from "./sync-diagnostics";
import { channelConnectionKey, computeSyncFingerprint } from "./sync-fingerprint";
import { SyncLog } from "./sync-log";
import { SyncLogModal } from "./sync-log-modal";
import { planLoadErrorMessage, SyncPreviewModal } from "./sync-preview-modal";
import {
	describePlannedWork,
	type PlannedPhase,
	plannedPhases,
	SyncProgressModal,
} from "./sync-progress-modal";
import { ENGRAM_CLOUD_URL, engramWebUrl, SUPPORT_EMAIL } from "./tabs/urls";
import { DefaultTimeProvider } from "./time-provider";
import type { BackendMode, QueueEntry, SyncChoice, SyncIssue, SyncPlan } from "./types";
import {
	DEFAULT_SETTINGS,
	type EngramSyncSettings,
	type FileSyncState,
	type SyncPreviewContext,
	type SyncStatus,
} from "./types";
import { checkForPluginUpdate } from "./update-check";
import {
	clearUpgradeRefusal,
	isUpgradeRequired,
	makeRefusalListener,
	openUpgradeUi,
	type PersistedRefusal,
	persistedRefusal,
	refusalAccountGone,
	refusalKind,
	restoreRefusal,
	setUpgradeAction,
	setUpgradeStateListener,
	startRefusalRecheck,
	stopRefusalRecheck,
	upgradeRequiredMinVersion,
} from "./upgrade-required";
import { isVaultPath, logDroppedNonVault } from "./vault-path";
import { wasmCore, whenWasmCore } from "./wasm-core";

/** Generate a stable client ID for vault registration.
 *  Uses SHA-256 of the vault's absolute path (desktop) or name (mobile fallback). */
async function generateClientId(app: import("obsidian").App): Promise<string> {
	const adapter = app.vault.adapter;
	const basePath = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : undefined;
	const input = basePath || app.vault.getName();
	return sha256Hex(input);
}

interface PluginData {
	settings: EngramSyncSettings;
	lastSync: string;
	/** Per-install device id (random UUID). Sent as X-Device-Id on every REST
	 *  call so the server can stamp it into `note_changed` delete broadcasts
	 *  (#970), letting us drop our own fanout echoes. Device-local; NOT a
	 *  user-facing setting. Distinct from settings.clientId (a path hash that
	 *  collides across devices). */
	deviceId?: string;
	offlineQueue?: QueueEntry[];
	/** Durable outbound CRDT ops (create/delete) held across reloads. Mirrors
	 *  offlineQueue: flat pending list, restored on startup, pruned past TTL. */
	crdtOpQueue?: CrdtOp[];
	catchupSeq?: number;
	/** Composite-cursor id paired with `catchupSeq` (#312) so an interrupted
	 *  replay resumes at `(seq, id)` and can't skip an equal-seq move sibling. */
	catchupId?: string | null;
	/** Manifest change_seq watermark of the last fully-processed catch-up pass
	 *  (Phase E1 #1065) — sent as ?since_seq= to short-circuit an unchanged vault. */
	manifestSeq?: number;
	/** Vault whose one-time ctime sweep finished on this device. */
	ctimeSweepVaultId?: string;
	/** New unified sync state (hash + version per file). */
	syncState?: Record<string, FileSyncState>;
	/** The server vaultId that `syncState` was recorded under. Used to
	 *  auto-invalidate stale state when the active vault changes. */
	syncStateVaultId?: string | null;
	/** Legacy hash-only format. Read-only: no longer written (the wholesale
	 *  save drops it); still imported on load when `syncState` is absent. */
	syncedHashes?: Record<string, number>;
	/** Persistent failures surfaced in the Sync Center "Issues" panel. */
	syncIssues?: SyncIssue[];
	/** Attachment downloads `catchupSeq` has moved past, tried again. */
	pullRetries?: PullRetry[];
	/** User-explicit per-file ignores (Sync Center "Ignore" button). */
	ignoredFiles?: SavedIgnore[];
	/** Hash fingerprint of (apiKey/refreshToken + vaultId) that the user
	 *  has confirmed via SyncPreviewModal. When `null` or out-of-date,
	 *  the plugin closes the sync gate and shows the modal. */
	syncGateAcceptedFor?: string | null;
	/** Path -> note_id sidecar (NoteIdMap.toJSON()). See src/crdt/note-id-map.ts. */
	noteIds?: Record<string, string>;
	/** The server vaultId `noteIds` was recorded under (#1409). Identity is
	 *  per-vault, so seeding this cache into a DIFFERENT vault makes
	 *  `crdt_create` propose foreign ids — see the seed site for the full
	 *  chain. `syncState` has carried the same guard (`syncStateVaultId`)
	 *  since it was added; `noteIds` was the one that never got it. */
	noteIdsVaultId?: string | null;
	/** Renames/deletes made while sync was gated (#247), not yet replayed. */
	gateJournal?: GateEvent[];
	/** The vault `gateJournal` was recorded for; any other vault drops it. */
	gateJournalVaultId?: string | null;
	/** Folder ops the server has not answered (Engram#2523 S4). Each carries
	 *  its vault; another vault's op is dropped unsent. */
	folderOps?: FolderOp[];
	/** A latched server refusal (upgrade-required.ts), re-latched on load. */
	refusal?: PersistedRefusal | null;
	/** The folder id <-> path index as last applied to disk, and its vault, so
	 *  a restart can follow a remote folder move before its first manifest. */
	folderIndex?: FolderIndexSnapshot;
}

/** Whether setupNoteStream() may keep the existing stream instead of
 *  rebuilding it. The short-circuit exists to protect a HEALTHY socket from
 *  unrelated saveSettings() churn (#169) — so beyond the connection-identity
 *  key match it must require the stream to have CONNECTED at least once
 *  (sync: topic joined). A stream that exists but NEVER connected can be a
 *  doomed channel built mid-auth-swap (new settings, old authProvider →
 *  old-user + new-vault join the server refuses with no retry, e2e test_48
 *  run 28919928915); reusing it strands the plugin until the next full setup.
 *
 *  `everConnected` (final review IMPORTANT-3), not "currently connected": the
 *  caller must pass a flag that stays true across a transient disconnect, not
 *  the raw live-status flag, which flips false on every blip. Gating reuse on
 *  raw current-connectedness tore down the entire CRDT stack on any
 *  saveSettings() during a blip (the #169 churn + live-doc clobber family) —
 *  the doomed channel this guard exists to catch NEVER connected at all, so
 *  a sticky "connected at least once this stream" flag still catches it
 *  (everConnected=false) while surviving a healthy stream's later blips
 *  (everConnected stays true). Exported standalone (pure) so the decision is
 *  unit-testable without a plugin instance. */
export function shouldReuseLiveStream(
	hasStream: boolean,
	everConnected: boolean,
	connectionKey: string,
	liveChannelKey: string | null,
): boolean {
	return hasStream && everConnected && connectionKey === liveChannelKey;
}

/** The language to fill in on the account from Obsidian's, if any. Only when the
 *  account has none (null): the web app's explicit choice wins, and an older
 *  backend omits the field entirely (undefined), so it is left alone. Never when
 *  Obsidian cannot say (storing the "en" fallback would read as a choice), and
 *  once per session, so a rejected value is not re-sent on every reconnect. */
export function localeToReport(
	account: string | null | undefined,
	obsidian: string | undefined,
	attempted: boolean,
): string | undefined {
	return account === null && !attempted ? obsidian : undefined;
}

/** Whether a channel may be built for the identity `getMe()` just authenticated
 *  as. connectChannel() freezes the channel's topic userId from the getMe() id
 *  at construction, while the socket later authenticates with this.authProvider's
 *  token. On an OAuth rebind (settings mutated before the provider caught up —
 *  including a rebind BACK to a previously-used account where the email-based
 *  channelConnectionKey coincides, so shouldReuseLiveStream can't tell the
 *  identities apart) getMe() can resolve against the STALE provider, freezing a
 *  prior user's id into the topic while the socket authenticates as the current
 *  user → the backend rejects the crdt: join "unauthorized" with no client-
 *  visible retry (e2e-clerk test_84, the residual #229/#996 flavor). Refuse to
 *  build a channel whose authenticated identity disagrees with the identity we
 *  intend to connect as. Only guarded when an expected email is known (OAuth);
 *  api-key auth carries no email and is single-identity, so an absent expected
 *  or authenticated email accepts (can't verify, no worse than before). Case-
 *  insensitive so a benign casing diff never triggers a false rebuild loop.
 *  Exported pure so the decision is unit-testable without a plugin instance. */
export function channelIdentityMatches(
	expectedEmail: string | undefined,
	authenticatedEmail: string | undefined,
): boolean {
	if (!expectedEmail || !authenticatedEmail) return true;
	return expectedEmail.toLowerCase() === authenticatedEmail.toLowerCase();
}

/** Should this crdt: join rejection raise a user-facing toast?
 *
 *  Only plan reasons toast at all. Of those, only the ones we RETRY need a
 *  latch: #455's fix cycles the socket on a retryable rejection so the
 *  join-failure backoff can re-attempt it, and without a latch a user who
 *  never finishes onboarding gets a fresh 10-second Notice on every retry,
 *  forever. `unauthorized` was safe to cycle precisely because it never
 *  toasted; `onboarding_required` is not.
 *
 *  A NON-retried plan reason (`account_suspended`, `account_deleted`,
 *  `api_access_not_available`) deliberately stays unlatched. Those never cycle
 *  the socket, so they never spammed — and latching them would make a lapsed
 *  subscriber's toast a one-shot that Obsidian auto-dismisses after ten
 *  seconds, silent on every later reconnect, with no way back: the latch clears
 *  only on a SUCCESSFUL join, which a suspended account cannot achieve.
 *
 *  Pure: it decides, it does not record. The caller owns `alreadyNoticed`, so a
 *  second call site (a log line, say) cannot silently consume the latch and
 *  swallow the real toast.
 *
 *  Exported so the decision is unit-testable without a plugin instance,
 *  matching channelIdentityMatches above. */
export function shouldNoticeJoinRejection(
	reason: string | undefined,
	alreadyNoticed: ReadonlySet<string>,
): reason is string {
	if (!reason || !isPlanJoinReason(reason)) return false;
	if (!isRetryableJoinReason(reason)) return true;
	return !alreadyNoticed.has(reason);
}

/** Whether a rejected crdt join should fail the open preview at once. Only
 *  reasons no wait can clear: retryable ones (onboarding_required,
 *  rotation_in_progress) and rate_limited keep the preview waiting, since the
 *  socket cycles and rejoins on its own. */
export function shouldFailPreviewOnJoinRejection(reason: string | undefined): reason is string {
	if (!reason) return false;
	if (isRetryableJoinReason(reason)) return false;
	return reason === "crdt_proto_too_old" || isPlanJoinReason(reason);
}

/** Files the startup pass reads at once. */
const COLD_READS = 4;

export default class EngramSyncPlugin extends Plugin {
	settings: EngramSyncSettings = DEFAULT_SETTINGS;
	api: EngramApi = new EngramApi("", "");
	/** Dev-build only: registry of outstanding async work, exposed through the
	 *  debug snapshot so a wedged sync shows up as a long-lived pending entry
	 *  instead of having to be inferred from logs. Null in production. */
	promiseTracker: PromiseTracker | null = null;

	/** The vaultId whose display name has been confirmed against the server this
	 *  session. Cleared on every real vault change. See resolveRemoteVaultName. */
	private verifiedVaultNameFor: string | null = null;
	authProvider: AuthProvider | null = null;
	syncEngine: SyncEngine = null!;
	/** Path -> note_id sidecar, hydrated from data.json on load. Used by later
	 *  tasks to mint ids for new notes, learn ids from pull responses, and key
	 *  the CRDT manager by note_id instead of path. */
	/** The live channel, for seams that outlive a single socket. `noteStream` is
	 *  the same object under a narrower interface; the index room needs the
	 *  concrete type for `sendIndexCrdt`. */
	private indexChannel: NoteChannel | null = null;

	/** The per-vault index room (#362): the shared `filemeta_v0` doc that IS
	 *  note identity. Constructed once and re-pointed at each new socket, since
	 *  the doc outlives the connection — a frame produced while the socket is
	 *  down is buffered by the provider and flushed on rejoin. */
	indexRoom: IndexRoom = this.makeIndexRoom();

	/** Path -> note_id identity. Backed by `indexRoom.store` as of #362, so it
	 *  is a view onto the shared doc rather than a private map hydrated from
	 *  data.json. data.json is now a CACHE of it, not the source of truth. */
	noteIdMap: NoteIdMap = this.makeNoteIdMap();

	/** The id of the note open at `path`, a new one when it has none. */
	private noteIdToOpen(path: string): string {
		// Optional-chained for test doubles without an engine.
		return this.syncEngine?.noteShownAt(path) ?? this.noteIdMap.getOrMint(path);
	}

	private makeNoteIdMap(): NoteIdMap {
		const map = new NoteIdMap(this.indexRoom.store);
		// `clear()` is the shared wipe for BOTH vault-change routes — the picker
		// and the `invalidateIfVaultChanged` backstop — and its own docstring
		// warns that "a wipe that exists on only one path re-opens #200". Since
		// clear() became local-only it cannot drop the committed doc, so it has
		// to trigger the room replacement that can.
		map.onReset = () => {
			// An emptied map is valid for whatever vault is active NOW, so this
			// is the one moment its provenance legitimately changes. Every
			// vault-change route funnels through clear() (the picker and the
			// `invalidateIfVaultChanged` backstop), and both set `vaultId`
			// before wiping, so `settings.vaultId` here is already the new one.
			this.noteIdsOwner = this.settings.vaultId ?? null;
			this.resetIndexRoomForVault();
		};
		return map;
	}

	/** Which vault `noteIdMap`'s entries were minted under — its PROVENANCE, not
	 *  the vault that happens to be active.
	 *
	 *  This used to be read from `settings.vaultId` at save time, which made the
	 *  load-time gate essentially unfireable: there are ~10 fire-and-forget
	 *  `savePluginData` call sites, so the instant any path set `vaultId = B`
	 *  while the map still held A's entries, the next save wrote A's map STAMPED
	 *  B and the gate then compared `B !== B` and seeded the foreign map. The
	 *  gate could only ever fire if the process died before any save — the
	 *  narrowest window in the system (#1409 review).
	 *
	 *  It now changes at exactly one moment: when the map is emptied. */
	private noteIdsOwner: string | null = null;

	/** `?.` alone: before the first connectChannel there is no channel, and the
	 *  provider correctly BUFFERS the frame for the next connect. */
	private makeIndexRoom(): IndexRoom {
		return new IndexRoom({
			send: (b64) => this.indexChannel?.sendIndexCrdt(b64) ?? false,
			// Releases folder ops restored from data.json (see onIndexRoomSynced).
			onSynced: () => {
				void this.syncEngine?.onIndexRoomSynced().catch((e: unknown) => {
					rlog().warn("sync", `Folder op release after index sync failed: ${errMsg(e)}`);
				});
			},
		});
	}

	/** REPLACE the index room when the vault changes.
	 *
	 *  Not `store.clear()`. Two bugs lived there. Clearing the committed map is a
	 *  real Yjs deletion on the SHARED doc, so it broadcast "delete every path"
	 *  to whichever room the socket was still joined to — the OLD vault, or the
	 *  NEW one if the frame was buffered past the rejoin. And reusing one Y.Doc
	 *  across vaults strands every later claim: its clock is already ahead of the
	 *  new room, so Yjs parks the update as a pending struct awaiting deps that
	 *  live in the other vault, and the server acks it happily.
	 *
	 *  A fresh doc has a fresh clientID and an empty clock, and a discarded doc
	 *  nobody observes broadcasts nothing. */
	/** THE one place the active vault changes (#1409 consolidation).
	 *
	 *  There were two implementations: this one (reached from the sync-preview
	 *  modal's picker) and `applyVaultSwitch` in `connection-sections.ts`,
	 *  reached from the Connection page dropdown. Neither was ever mode-specific
	 *  — both run identically on Cloud and self-host — but they agreed on ONE of
	 *  eight steps.
	 *  The dropdown runs on a first pick AND when the stored vault no longer
	 *  exists server-side — a real vault change carrying a full stale map — so
	 *  the seven it skipped were live bugs, not dead code. Chief among them the
	 *  path -> note_id map, which is per-vault identity: carrying it over makes
	 *  `crdt_create` propose the old vault's ids (the #1318 collision class).
	 *
	 *  Persistence and UI follow-ups stay with the callers on purpose: the
	 *  picker uses `savePluginData` precisely to AVOID `saveSettings`
	 *  re-firing the sync-gate chain and stacking a second modal, while the
	 *  dropdown wants exactly that chain. That difference is intentional; the
	 *  state transition below is not allowed to differ.
	 *
	 *  Caller must have already established that `id` differs from the active
	 *  vault — a no-op "switch" to the vault you are already on must not wipe
	 *  anything. */
	async switchVault(id: string, name?: string): Promise<void> {
		this.syncEngine.updateSettings(this.settings);
		// Per-file hashes, lastSync, cursors, the note-id map, the accepted-gate
		// fingerprint, the reconcile throttle and the strand-heal counts are ALL
		// scoped to the outgoing vault. This method used to spell out its own
		// copy of that list, which is how the auth paths and this one drifted
		// apart in the first place — one list, one owner.
		await this.discardVaultScopedState(id, name);
		this.syncEngine.setSyncBlocked(true, "vault_switch");
	}

	resetIndexRoomForVault(): void {
		this.indexRoom.destroy();
		this.indexRoom = this.makeIndexRoom();
		this.noteIdMap.rebind(this.indexRoom.store);
		this.indexChannel = null;
	}
	syncLog: SyncLog = new SyncLog();
	/** Per-install device id sent as X-Device-Id on every REST call so the
	 *  server can stamp it into `note_changed` delete broadcasts (#970) for
	 *  fanout-echo suppression. Random UUID minted on first load, persisted
	 *  top-level in PluginData (device-local; NOT a user-facing setting). A
	 *  reinstall/reset mints a new id → one clean re-bootstrap. */
	deviceId: string | null = null;
	private syncInterval: number | null = null;
	/** Durable outbound CRDT op queue (create/delete). Plugin-lifetime; its `send`
	 *  dispatches over the CURRENT `noteStream`, and `onCrdtJoined` flushes it. */
	private crdtOpQueue: CrdtOpQueue | null = null;
	noteStream: NoteChannel | null = null;
	private statusBarEl: HTMLElement | null = null;
	private settingTab: EngramSyncSettingTab | null = null;
	private liveConnected = false;
	/** Sticky per-stream "has this channel EVER connected" flag (final review
	 *  IMPORTANT-3). Set true on the first onStatusChange(true) after a stream
	 *  is created; unlike liveConnected it does NOT flip false on a transient
	 *  disconnect — only when a genuinely NEW stream is about to be built
	 *  (setupNoteStream teardown, or auth fully cleared). setupNoteStream()
	 *  gates reuse on this instead of liveConnected so a saveSettings() during
	 *  a mid-blip disconnect doesn't tear down a healthy CRDT stack. */
	private everConnected = false;
	// Bumped every setupNoteStream() and on unload. connectChannel() captures it and aborts if
	// it changed before its async getMe() resolved — otherwise a re-auth (e.g.
	// OAuth swap) that calls setupNoteStream() again while a prior connect is
	// in flight would let the stale connect spawn a SECOND NoteChannel that was
	// never disconnected. That orphan reconnects forever with the old identity,
	// getting `unauthorized` join refusals and churning the socket — dropping
	// live broadcasts that land in the reconnect gaps (#646).
	private channelEpoch = 0;

	/** channelConnectionKey() of the currently-live note stream, or null when no
	 *  stream is up. setupNoteStream() short-circuits when a live stream already
	 *  matches this key, so an unrelated saveSettings() (search-mode toggle, UI
	 *  pref, refresh-token rotation) no longer tears down a healthy socket + CRDT
	 *  stack. That churn was starving CRDT delivery (empty-flush clobber under a
	 *  reconnect that raced note reconciliation). */
	private liveChannelKey: string | null = null;
	/** Connection identity (backend|account|vault) the PERSISTENT CRDT stack
	 *  (manager + wiring + liveViews + Y.Docs) was built for. Provider model: the
	 *  doc layer outlives the socket. A socket reconnect swaps only the transport
	 *  (a fresh NoteChannel, re-pointed at the surviving wiring via the box) — the
	 *  Y.Docs are NEVER destroyed, so reconnect is a clean syncStep1 diff, not a
	 *  full re-push that doubles the lineage. The stack is torn down ONLY when
	 *  THIS key changes (real vault/account/backend switch) or on unload. */
	private crdtStackKey: string | null = null;

	/** Fires whenever the status bar text/state changes — used by the settings
	 *  panel to keep its top status row in sync with sync engine + WebSocket
	 *  connection state without requiring tab navigation. Single-slot. */
	onStatusBarChange: (() => void) | null = null;

	/** Planned phases for the in-progress manual sync (set by
	 *  runSyncWithProgress). Lets the settings-pane progress bar render the same
	 *  plan-aware, clamped counts as the modal instead of the raw examine-count
	 *  denominator. Null between syncs and during background syncs (no plan). */
	activeSyncPhases: PlannedPhase[] | null = null;

	/** Whether the WebSocket channel is currently connected (for settings UI). */
	isLiveConnected(): boolean {
		return this.liveConnected;
	}

	private baseStore: BaseStore | null = null;
	private explicitFolders: ExplicitFolders | null = null;
	private crdtManager: ProviderRegistry | null = null;
	private crdtEnrollment: ProviderRegistry | null = null;
	/** CRDT data-plane glue (manager/channel/enrollment + id->path callbacks +
	 *  strand-heal), extracted from the inline setupNoteStream block. Rebuilt on
	 *  each channel setup; disposed on teardown/unload to clear its heal timer. */
	private crdtWiring: CrdtWiring | null = null;
	/** The server refused the crdt: topic, and no join has worked since. */
	private crdtRefused = false;
	/** localeToReport: the account language is reported at most once per session. */
	private localeReported = false;
	/** Guards the "plugin needs update" Notice from firing more than once per
	 *  session. A crdt_proto_too_old rejoin error can fire on every reconnect;
	 *  showing repeated toasts would be noisy. */
	private crdtProtoTooOldNoticeShown = false;
	/** Plan-reason join rejections already toasted for this channel session.
	 *  Cleared by onCrdtTopicJoined — see shouldNoticeJoinRejection. */
	private readonly planJoinNoticeShown = new Set<string>();
	private crdtLiveViews: CrdtLiveViews | null = null;

	/** Saved fingerprint from prior session — null on first load or after
	 *  auth/vault change. Compared against current fingerprint to decide
	 *  whether the sync gate should be open. */
	private syncGateAcceptedFor: string | null = null;
	/** The live SyncPreviewModal, if one is open. Held so healDeadVault can
	 *  close a preview that sits on a just-nulled vault before reopening the
	 *  picker (the syncPreviewGuard makes a reopen a no-op while it lives). */
	private openPreviewModal: { close(): void; setPlanError(msg: string): void } | null = null;
	/** The sticky "sync is not set up yet" notice, so a repeat replaces it
	 *  and opening the gate clears it (#527). */
	private setupNotice: Notice | null = null;
	/** When the app-resume path last reopened the preview (#527 throttle). */
	private lastSetupRepromptAt = Number.NEGATIVE_INFINITY;

	/** Timestamp (ms) of the last noteIdMap manifest-reconcile attempt.
	 *  Reconciling on EVERY reconnect (not just the first) is required so a
	 *  note another device created during a disconnect is discovered — see
	 *  reconcileNoteIdMapFromManifest — but firing a manifest fetch on every
	 *  connect during a reconnect storm (flaky wifi, deploy-drain churn) is
	 *  the same class of load that caused the 2026-07-09 pool-exhaustion
	 *  incident (docs/context/crdt-sync-pool-exhaustion-loop-2026-07-09.md).
	 *  RECONCILE_THROTTLE_MS bounds a storm to one reconcile per window while
	 *  a genuine reconnect after a real gap still reconciles and discovers.
	 *  Reset to 0 on vault change so the new vault reconciles immediately. */
	private lastMapReconcileAt = 0;
	/** Bumped per crdt: join; a join parked until setReady runs only if still latest. */
	private crdtJoinGen = 0;

	private static readonly RECONCILE_THROTTLE_MS = 30_000;

	/** Single-flight guard so a vault switch (or any racing trigger) cannot
	 *  stack two SyncPreviewModal instances. A second call while one preview is
	 *  open is a silent no-op. See single-flight.ts. */
	private readonly syncPreviewGuard = createSingleFlight();

	/** Notify-only update nudge for users who don't enable auto-update. Fetches
	 *  the published manifest, and if it's ahead of the installed version shows a
	 *  clickable Notice that opens the Community plugins tab (where Obsidian's own
	 *  Update button lives). Never self-installs — that's Obsidian's job, and
	 *  store policy forbids plugins doing it themselves. */
	private async nudgeIfUpdateAvailable(): Promise<void> {
		const latest = await checkForPluginUpdate(this.manifest.version);
		if (!latest) return;
		// Obsidian's global helper, not activeWindow.createFragment(): the latter
		// is what the eslint autofix suggests, but `activeWindow` is typed as a
		// plain Window, so the call resolves to `any` and cascades a dozen
		// no-unsafe-* errors. The bare global is declared in obsidian.d.ts.
		const frag = createFragment();
		let link!: HTMLAnchorElement;
		tInto(
			frag as unknown as HTMLElement,
			"Engram Vault Sync {version} is available. {link}.",
			"link",
			(parent) => {
				link = parent.createEl("a", { text: t("Update in settings"), href: "#" });
			},
			{ vars: { version: latest } },
		);
		const notice = new Notice(frag, 15000);
		link.addEventListener("click", (e) => {
			e.preventDefault();
			this.openCommunityPluginsUpdate();
			notice.hide();
		});
	}

	/** One sticky Notice per pending legal change (see legal-notices.ts). Best
	 *  effort: email and the web app also carry these, so a failed fetch only
	 *  waits for the next check. */
	private readonly legalNoticeToasts = new Map<string, Notice>();
	/** Drives the refusal self-recheck; destroyed in onunload. */
	private readonly refusalTime = new DefaultTimeProvider();
	/** Account the latched refusal belongs to (see refusalAccountGone). */
	private refusalAccount: string | null = null;
	/** Set first in onunload. A check still in flight then must not write
	 *  data.json: it would overwrite the next instance's rotated token. */
	private unloaded = false;

	private async showLegalNotices(): Promise<void> {
		if (!this.hasAuthConfigured()) return;
		let notices: LegalNotice[];
		try {
			notices = await this.api.getLegalNotices();
		} catch (err) {
			rlog().warn("legal", `legal notice check failed: ${String(err)}`);
			return;
		}
		if (this.unloaded) return;
		const seen = this.settings.seenLegalNotices ?? [];
		const show = noticesToShow(notices, seen);
		if (show.length === 0) return;
		for (const n of show) {
			const frag = createFragment();
			frag.appendText(`${noticeText(n, currentLocale())} `);
			// A material change needs acceptance, so link where that happens.
			if (n.material) {
				frag.createEl("a", { text: t("Review and accept"), href: n.accept_url });
			} else {
				frag.createEl("a", { text: t("Read it"), href: n.url });
			}
			// Replace, never stack: a material notice repeats daily until accepted.
			this.legalNoticeToasts.get(noticeKey(n))?.hide();
			// 0 = stays until clicked: a legal change must not flash past.
			this.legalNoticeToasts.set(noticeKey(n), new Notice(frag, 0));
		}
		// savePluginData, not saveSettings: the latter rebuilds the channel.
		this.settings.seenLegalNotices = [...new Set([...seen, ...show.map(noticeKey)])];
		await this.savePluginData(this.syncEngine.getLastSync());
	}

	/** One sticky notice per vault when a past sync bug imported files from
	 *  outside the vault into `file/...` (outside-vault-imports.ts). Reads the
	 *  vault tree only; never moves, deletes or uploads anything. */
	private async announceOutsideVaultImports(): Promise<void> {
		if (this.unloaded) return;
		const key = this.settings.clientId;
		await announceOutsideVaultImports({
			root: this.app.vault.getRoot(),
			shownCount: this.settings.outsideImportsShown?.[key],
			// 0 = stays until clicked: the user has to act on it.
			show: (found) => new Notice(outsideImportsNoticeFragment(found), 0),
			save: async (count) => {
				this.settings.outsideImportsShown = {
					...this.settings.outsideImportsShown,
					[key]: count,
				};
				// savePluginData, not saveSettings: the latter rebuilds the channel.
				await this.savePluginData(this.syncEngine.getLastSync());
			},
		});
	}

	private dismissLegalNotices(): void {
		for (const n of this.legalNoticeToasts.values()) n.hide();
		this.legalNoticeToasts.clear();
	}

	/** Take the user to the Community plugins settings tab and refresh Obsidian's
	 *  update check so its own Update button is populated on arrival. All internal
	 *  APIs are feature-detected; a shape change degrades to a no-op, never a throw. */
	private openCommunityPluginsUpdate(): void {
		const app = this.app as unknown as {
			setting?: { open(): void; openTabById(id: string): void };
			plugins?: { checkForUpdates?: () => unknown };
		};
		try {
			app.plugins?.checkForUpdates?.();
		} catch {
			// best-effort badge refresh; the tab still opens below
		}
		app.setting?.open();
		app.setting?.openTabById("community-plugins");
	}

	async onload(): Promise<void> {
		initDevLog();
		// Route HasLogging output to both existing destinations, so a class that
		// extends it needs no logger wiring of its own. devLog is tree-shaken in
		// production; rlog respects the diagnostics switch and level threshold.
		setLogSink((level, category, message) => {
			devLog().log(category, message);
			// "debug" stops at the local ring buffer on purpose. rlog has no debug
			// method, and shipping debug volume to Loki is exactly the cardinality
			// problem the remoteLogLevel dial exists to avoid.
			if (level === "error") rlog().error(category, message);
			else if (level === "warn") rlog().warn(category, message);
			else if (level === "info") rlog().info(category, message);
		});
		if (DEV_MODE) {
			this.promiseTracker = new PromiseTracker();
			setActiveTracker(this.promiseTracker);
		}
		devLog().log("lifecycle", "plugin loading");
		// Ahead of every transport, because both read it lazily on the wire: the
		// api client stamps X-Plugin-Version per request and the channel puts
		// plugin_version on the socket URL. Set it late and the first requests
		// of a launch go out unversioned.
		setPluginVersion(this.manifest.version);
		// Reuses the soft nudge's destination: a hard "too old to sync" refusal
		// and a "newer version available" nudge want the same place, and that
		// path is already feature-detected against Obsidian internals.
		setUpgradeAction(() => this.openCommunityPluginsUpdate());
		setUpgradeStateListener(
			makeRefusalListener({
				repaint: () => {
					if (this.syncEngine) this.updateStatusBar(this.syncEngine.getStatus());
				},
				// Persist the latch so a restart neither forgets a refusal nor
				// needs a server round trip to drop one (restoreRefusal).
				persist: async () => {
					this.refusalAccount = this.settings.userEmail ?? null;
					if (this.syncEngine) await this.savePluginData(this.syncEngine.getLastSync());
				},
				rebuildSocket: () => {
					this.everConnected = false;
					this.setupNoteStream();
				},
				flushQueue: async () => {
					if (this.syncEngine) await this.syncEngine.flushQueue();
				},
				warn: (m) => rlog().warn("queue", m),
			}),
		);
		// Self-recheck of a refusal (upgrade-required.ts). Unlinked: nothing to
		// ask the server with, so learn nothing and keep backing off.
		startRefusalRecheck({
			time: this.refusalTime,
			probe: async () => (this.hasAuthConfigured() ? this.api.probeRefusal() : "unknown"),
		});
		rlog().info("lifecycle", `onload start — v${this.manifest.version}`);
		activeDocument.body.classList.add("engram-vault-sync-active");
		await this.loadSettings();

		// Store users get a silent "update available" badge in Settings; users who
		// don't enable auto-update never see it. Nudge them once per launch with a
		// notify-only Notice (no self-install — Obsidian policy owns that path).
		this.app.workspace.onLayoutReady(() => void this.nudgeIfUpdateAvailable());

		this.api = new EngramApi(this.settings.apiUrl, this.settings.apiKey);
		if (this.settings.vaultId) {
			this.api.setVaultId(this.settings.vaultId);
		}
		// Wire the per-install device id (minted in loadSettings) onto the real
		// api instance before any sync runs, so every REST call carries X-Device-Id.
		this.api.setDeviceId(this.deviceId);
		this.api.setTracingEnabled(this.settings.diagnosticsEnabled);

		this.authProvider = this.createAuthProvider();
		if (this.authProvider) {
			this.api.setAuthProvider(this.authProvider);
		}

		// Remote logging for mobile debugging
		const remoteLogger = initRemoteLog();
		remoteLogger.configure(
			(entries) => this.api.pushLogs(entries),
			this.manifest.version,
			Platform.isMobile ? "mobile" : "desktop",
			clientContext(),
		);
		remoteLogger.setLevelThreshold(this.settings.remoteLogLevel);
		remoteLogger.setUnlimited(this.settings.remoteLogBudget === 0);
		// The hour/day windows and any pause outlive a restart, so a crash or
		// reload loop cannot hand the logger a fresh budget each time.
		remoteLogger.setStore({
			load: (): unknown => this.app.loadLocalStorage(LOG_LIMIT_STORE_KEY),
			save: (state) => this.app.saveLocalStorage(LOG_LIMIT_STORE_KEY, state),
		});
		remoteLogger.setEnabled(this.settings.diagnosticsEnabled);
		// Diagnostics expires on its own (reconcileDiagnosticsWindow); a desktop
		// session can stay open for days, so check while running, not just on load.
		this.registerInterval(
			window.setInterval(() => void this.expireDiagnosticsIfDue(), 10 * 60_000),
		);
		remoteLogger.setClientContext(this.deviceId, this.settings.vaultId);
		rlog().info(
			"lifecycle",
			`Plugin loading | v${this.manifest.version} | ${Platform.isMobile ? "mobile" : "desktop"}`,
		);
		// The wasm core is not loaded here: connecting live sync or the first
		// attachment work loads it (src/wasm-core.ts), so onload never waits for it.

		this.syncEngine = new SyncEngine(this.app, this.api, this.settings, async (data) => {
			// Merge whichever of {lastSync, catchupSeq, manifestSeq} the engine handed us into
			// the in-memory engine state, then persist the WHOLE PluginData via
			// savePluginData (saveData overwrites data.json wholesale). Each field
			// the payload omits falls through to the engine's current value, so a
			// lastSync-only write never clobbers catchupSeq and vice-versa.
			if (data.lastSync !== undefined) {
				this.syncEngine.setLastSync(data.lastSync);
			}
			if (data.catchupSeq !== undefined) {
				this.syncEngine.setCatchupSeq(data.catchupSeq);
			}
			if (data.catchupId !== undefined) {
				this.syncEngine.setCatchupId(data.catchupId);
			}
			if (data.manifestSeq !== undefined) {
				this.syncEngine.setManifestSeq(data.manifestSeq);
			}
			if (data.ctimeSweepVaultId !== undefined) {
				this.syncEngine.setCtimeSweepVaultId(data.ctimeSweepVaultId);
			}
			await this.savePluginData(this.syncEngine.getLastSync());
		});

		// Vault-scoped errors are swallowed inside the sync flows (one bad file
		// must not abort a sync) — this side-channel lets the dead-vault heal see
		// them anyway (review finding 2). healDeadVault self-discriminates: only
		// a 404 whose vault is truly absent from the server list heals.
		// Set here, never in the save callback above: that one runs with a
		// `lastSync` only after a sync succeeds, and against a deleted vault none
		// does, so a restarted plugin would never heal (2026-12-23: 6,500
		// refused uploads a day from one device).
		this.syncEngine.onVaultScopedError = (e) => void this.healDeadVault(e);

		this.syncEngine.syncLog = this.syncLog;

		// Boot-stage CRDT ports (one patch; the channel-join stage wires the rest).
		// NOTE: the old editorDetach/editorRebind wiring is gone. The editor
		// binding is now a CM6 ViewPlugin (live-binding.ts) that owns its own
		// per-view lifecycle and re-resolves its note_id on every update, so a
		// genesis ADOPT (path -> serverId remap) is picked up automatically and no
		// doc is ever torn down under an open editor (persistent-doc model).
		this.syncEngine.setCrdtPorts({
			// Level-triggered CRDT-liveness check for the push path. The manager
			// port is edge-triggered (set on crdt: join, cleared on disconnect) and
			// can go stale — set, but the channel dead-but-set after an auth swap.
			// Reading the live join state at push time lets pushFile fall back to
			// REST instead of dropping the update into a channel the server no
			// longer routes (#915). Reads this.noteStream at call time, so it
			// always reflects the current channel; null stream → not live → REST.
			live: () => this.noteStream?.isCrdtConnected() ?? false,
			// Path -> note_id sidecar (Task 4/5 of the note_id-keyed CRDT rework).
			// this.noteIdMap is already loaded from data.json by loadSettings()
			// above (called before onload reaches this point), so this wiring sees
			// the persisted map, not an empty one.
			noteIdMap: this.noteIdMap,
			// Own device id (minted in loadSettings, sent as X-Device-Id by the API
			// client) — lets the engine drop server fanout echoes of its own REST
			// deletes (#970).
			deviceId: this.deviceId,
		});

		// Base content store for 3-way merge (lazy-loaded after layout ready)
		const basesPath = `${this.manifest.dir}/sync-bases.json`;
		this.baseStore = new BaseStore(this.app.vault.adapter, basesPath);
		this.syncEngine.baseStore = this.baseStore;

		// Persisted explicit-folders set (server's kind='folder' markers).
		// Loaded alongside baseStore; consulted by removeEmptyFolders + the
		// vault folder-create/delete handlers.
		const explicitFoldersPath = `${this.manifest.dir}/explicit-folders.json`;
		this.explicitFolders = new ExplicitFolders(this.app.vault.adapter, explicitFoldersPath);
		this.syncEngine.explicitFolders = this.explicitFolders;

		this.syncEngine.onStatusChange = (status) => {
			this.updateStatusBar(status);
		};

		// Persist plan state to settings whenever the channel reports a new one.
		// MUST use savePluginData (a plain disk write), NOT saveSettings:
		// saveSettings() calls setupNoteStream(), which tears down and recreates
		// the WebSocket channel. Since plan state arrives FROM that channel's
		// message handler (onPlanState), saveSettings would destroy the channel
		// mid-message → reconnect → re-join user:* → plan arrives → repeat, a
		// reconnect loop that leaves the socket permanently "not connected".
		this.syncEngine.onPlanStatePersist = (p) => {
			this.settings.planState = p;
			void this.savePluginData(this.syncEngine.getLastSync());
		};

		// Wire up queue persistence
		this.syncEngine.queue.onPersist(async (entries) => {
			await this.savePluginData(this.syncEngine.getLastSync(), entries);
		});

		// Durable outbound CRDT op queue (create/delete). ONE plugin-lifetime
		// instance whose `send` dispatches over the CURRENT noteStream; the wiring
		// (onJoined flush, retry tick, enqueue hook) is set below/in connectChannel.
		// Drops ship as anomalies (warn, even with diagnostics off), aggregated
		// per reason and flushed on the retry tick below.
		const dropReporter = makeDropReporter((reason, counts) => {
			switch (reason) {
				case "ttl":
					return rlog().anomaly("crdt", "crdt_op_dropped_ttl", counts);
				case "overflow":
					return rlog().anomaly("crdt", "crdt_op_dropped_overflow", counts);
				case "max-attempts":
					return rlog().anomaly("crdt", "crdt_op_dropped_max_attempts", counts);
				case "vault-changed":
					return rlog().anomaly("crdt", "crdt_op_dropped_vault_changed", counts);
			}
		});
		// One gate for the whole plugin: a single plan-limit refusal holds every
		// create it covers, direct and queued. The user is told once, not on each
		// 10 min probe.
		const notesCapGate = new NotesCapGate(
			() => Date.now(),
			(reason) => {
				notifyLimitExceeded(
					new LimitExceededError(
						reason,
						null,
						planLimitOf(reason) === "notes" ? "notes_cap" : "folders_cap",
						null,
						null,
					),
					offersUpgrades(this.settings),
				);
				rlog().warn("crdt", `plan cap reached (${reason}), creates paused`);
			},
		);
		this.crdtOpQueue = new CrdtOpQueue({
			send: makeCrdtOpSend({
				currentVaultId: () => this.settings.vaultId ?? null,
				capGate: notesCapGate,
				capBlocksCreate: (path) => this.syncEngine.capBlocksCreate(path),
				waitsForMove: (path) => this.syncEngine.createWaitsForMove(path),
				channel: () => this.noteStream,
				// #1409 (review H4): re-read disk and build the genesis body at SEND
				// time so a replayed create (rate-limit backoff, pre-join hold, a
				// long reconnect) still carries a body instead of always falling
				// back to the room-opening disk-seed on delivery.
				buildGenesisFrame: (path, noteId) =>
					this.syncEngine.buildGenesisFrame(path, noteId),
				onCreated: (localId, serverId, path, seeded, genesis, genesisOutcome) =>
					this.syncEngine.applyCrdtCreateAck(
						localId,
						serverId,
						path,
						seeded,
						genesis,
						genesisOutcome,
					),
				beginCreate: (path, noteId) => this.syncEngine.beginCreate(path, noteId),
				endCreate: (path) => this.syncEngine.endCreate(path),
				pathNow: (path, noteId) => this.syncEngine.createPathNow(path, noteId),
				onPostAckError: (docId, path, error) =>
					// The row exists, so the create is not retried — but the ack's
					// bookkeeping (id map, oracle, confirm, held-edit flush) did NOT
					// complete, which can strand edits the user already typed. Logged
					// at warn so it reaches Loki; info-level client logs do not.
					rlog().warn(
						"crdt",
						`crdt_create post-ack step failed for ${docId} ${noteRef(path)}: ${errMsg(error, path)}`,
					),
				onTerminal: (op, reason, reply) => {
					// A create/delete that retrying cannot fix. Surface it (error log) so
					// it never silently vanishes; the queue then drops it (no infinite retry).
					rlog().error(
						"crdt",
						`crdt_${op.kind} terminally failed (${reason}), dropping op for ${op.docId}`,
					);
					// A name conflict also parks the file and tells the user.
					this.syncEngine.onCrdtOpTerminal(op, reason, reply);
				},
				onLimit: (op, reason) => {
					// The user toast lives on notesCapGate's onTrip (once per closure,
					// not once per op).
					rlog().info(
						"crdt",
						`crdt_${op.kind} blocked by plan cap (${reason}), surfaced, retrying: ${op.docId}`,
					);
				},
			}),
			now: () => Date.now(),
			// Read live, never captured: the queue re-checks each op against the
			// vault we are syncing RIGHT NOW, at send time.
			currentVaultId: () => this.settings.vaultId ?? null,
			onDrop: (op, reason) => {
				dropReporter.onDrop(op, reason);
				// No ack will ever clear the create's own-body base: forget it.
				if (op.kind === "create") this.syncEngine.forgetOwnGenesis(op.docId);
				this.syncEngine.onCrdtOpDropped(op, reason);
			},
			onDeleteStuck: (op) => this.syncEngine.onCrdtDeleteStuck(op),
			onDeleteSettled: (op) => this.syncEngine.onCrdtDeleteSettled(op),
		});
		// Persist on every mutation (mirrors OfflineQueue); the flat op list is
		// re-listed in savePluginData's wholesale blob via crdtOpQueue.all().
		this.crdtOpQueue.setPersist(() => {
			void this.savePluginData(this.syncEngine.getLastSync());
		});
		// Drive retries: a due op past its backoff is re-sent on each tick (no-op
		// until joined). registerInterval auto-clears on unload.
		this.registerInterval(
			window.setInterval(() => {
				void this.crdtOpQueue?.tick().finally(() => dropReporter.flush());
				// Folder ops: retry unanswered ops, expire held inbound changes.
				void this.syncEngine.folderOps.tick();
			}, 5000),
		);
		// Wire the SyncEngine's durable create/delete enqueue hook to the queue.
		// The pending-op probe feeds the evidence rule's supersede exception: a
		// create-then-delete must coalesce in-queue, not resurrect (#416 review).
		// CREATE-only and CURRENT-vault-only (pre-merge review of #419): the
		// supersede branch's safety argument — "the delete either supersedes the
		// queued create or no-ops server-side" — collapses for a pending EDIT or
		// a foreign-vault op, where the enqueued delete could reach a note the
		// server genuinely owns despite this device having no sync evidence.
		// The owner check mirrors the queue's OWN delivery semantics: an
		// unstamped/null owner WILL be delivered, so the probe must count it, or
		// a delete for such a doc is refused while its queued create still fires
		// (round-3 review finding 1). See CrdtOpQueue.hasPending.
		this.syncEngine.setCrdtHasPendingOp(
			(docId) =>
				this.crdtOpQueue?.hasPending(docId, "create", this.settings.vaultId ?? null) ??
				false,
		);
		// This device's own delete, still waiting to be delivered: a restore
		// replay must not revive the id while it sits here (#642 review).
		this.syncEngine.setCrdtHasPendingDelete(
			(docId) =>
				this.crdtOpQueue?.hasPending(docId, "delete", this.settings.vaultId ?? null) ??
				false,
		);
		const newOp = (kind: CrdtOp["kind"], docId: string, payload: CrdtOpPayload): CrdtOp => ({
			id: crypto.randomUUID(),
			kind,
			docId,
			payload,
			enqueuedAt: Date.now(),
			attempts: 0,
			// A docId only means anything inside its vault; stamp the op so a
			// switch cannot deliver it blind on another vault's topic.
			vaultId: this.settings.vaultId ?? null,
		});
		this.syncEngine.setCrdtPorts({
			capGate: notesCapGate,
			enqueue: ({ kind, docId, path, baseSv, onlyNew, last }) =>
				this.crdtOpQueue?.enqueue(newOp(kind, docId, { path, baseSv, onlyNew }), last),
			stageDelete: ({ docId, path, seq }) =>
				this.crdtOpQueue?.enqueue({
					...newOp("delete", docId, { path, seq }),
					staged: true,
				}),
			dropStagedDelete: (docId) => this.crdtOpQueue?.dropStaged(docId),
		});

		// Restore last sync timestamp, offline queue, and sync state
		const saved = await this.loadPluginData();
		if (saved?.lastSync) {
			this.syncEngine.setLastSync(saved.lastSync);
		}
		if (saved?.catchupSeq !== undefined) {
			this.syncEngine.setCatchupSeq(saved.catchupSeq);
		}
		if (saved?.catchupId !== undefined) {
			this.syncEngine.setCatchupId(saved.catchupId);
		}
		if (saved?.manifestSeq !== undefined) {
			this.syncEngine.setManifestSeq(saved.manifestSeq);
		}
		if (saved?.ctimeSweepVaultId !== undefined) {
			this.syncEngine.setCtimeSweepVaultId(saved.ctimeSweepVaultId);
		}
		if (saved?.offlineQueue?.length) {
			this.syncEngine.loadQueue(saved.offlineQueue);
		}
		if (saved?.crdtOpQueue?.length) {
			const ops = saved.crdtOpQueue.filter((op) => {
				const path = (op.payload as { path?: unknown } | null)?.path;
				return typeof path !== "string" || isVaultPath(path);
			});
			logDroppedNonVault("the CRDT op queue", saved.crdtOpQueue.length - ops.length);
			this.crdtOpQueue?.load(ops);
		}
		if (saved?.folderOps?.length) this.syncEngine.restoreFolderOps(saved.folderOps);
		this.refusalAccount = saved?.refusal?.account ?? null;
		restoreRefusal(saved?.refusal, this.manifest.version, this.settings.userEmail ?? null);
		this.syncEngine.restoreFolderIndex(saved?.folderIndex);
		if (saved?.syncStateVaultId !== undefined) {
			this.syncEngine.setSyncStateVaultId(saved.syncStateVaultId);
		}
		if (saved?.syncState) {
			// New format — hash + version per file
			this.syncEngine.importSyncState(saved.syncState);
		} else if (saved?.syncedHashes) {
			// Legacy format — migrate hash-only data
			this.syncEngine.importHashes(saved.syncedHashes);
			devLog().log("lifecycle", "Migrated legacy syncedHashes → syncState");
		}
		this.hydrateGateJournal(saved);
		this.syncEngine.issues.hydrate(saved?.syncIssues);
		this.syncEngine.pullRetries.hydrate(saved?.pullRetries);
		this.syncEngine.ignoredFiles.hydrate(saved?.ignoredFiles);

		// Seed plan state from persisted settings WITHOUT re-syncing. A normal
		// reload is not an upgrade — hydratePlanState sets the field but skips the
		// capability-gain check so we don't spuriously re-push parked attachments
		// every launch.
		if (this.settings.planState) {
			this.syncEngine.hydratePlanState(this.settings.planState);
		}

		// Register settings tab
		this.settingTab = new EngramSyncSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		// Register vault events (create is registered in onLayoutReady to avoid
		// processing the startup burst — Obsidian fires 'create' for every existing
		// file when the vault loads)
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				this.syncEngine.handleModify(file);
			}),
		);

		// Task 7B: enroll each opened markdown note into the CRDT handshake so the
		// state-vector exchange fires and the note pulls remote history (down-sync).
		// `active-leaf-change` fires whenever the user switches tabs/panes — we
		// filter to the active file and enroll once per path per channel session.
		// The once-per-doc guard inside CrdtEnrollment and CrdtChannel ensures the
		// STEP1 handshake fires exactly once even if the same note is opened
		// repeatedly, and resets on channel reconnect for a fresh handshake.
		// Enrollment is skipped while the sync gate is closed: the handshake would
		// pull remote content before the user has chosen a direction, which could
		// overwrite local files after a vault switch. After the gate opens,
		// markSyncGateAccepted calls crdtEnrollment.resetAll() so gated-away
		// STEP1s re-fire and remote state re-flushes.
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				if (this.syncEngine.isSyncBlocked()) return;
				const file = this.app.workspace.getActiveFile();
				if (file instanceof TFile && isMarkdownPath(file.path) && isVaultPath(file.path)) {
					// Resolve-or-mint: opening a brand-new never-synced note has no
					// note_id yet, and enroll (Task 6) is keyed by id, not path.
					// Minting here (same NoteIdMap instance pushFile mints into)
					// keeps behavior identical to the old path-keyed enroll — the
					// note gets a live handshake immediately on open rather than
					// waiting for the next tab-switch after its first save.
					this.crdtEnrollment?.enroll(this.noteIdToOpen(file.path), "active_leaf");
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFolder) {
					void this.syncEngine.handleFolderDelete(file);
				} else {
					void this.syncEngine.handleDelete(file);
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				void this.syncEngine.handleRename(file, oldPath);
				// Task 6: no CrdtManager.renameDoc call — the CRDT doc is keyed by
				// the note's stable note_id (SyncEngine.handleRename already moved
				// that mapping via noteIdMap.rename), so a rename never touches the
				// doc/IndexedDB entry at all. Closing/reopening it here would
				// destroy the live history the id-keying was built to preserve.
				this.crdtLiveViews?.refresh();
			}),
		);

		registerDiagnostics(this);

		// Mobile lifecycle: flush + persist on background, recover the socket on
		// foreground. Mobile OSes suspend the WebSocket while backgrounded, so on
		// resume the channel may be silently half-dead, so onResume probes it (and
		// pulls a pending reconnect forward) instead of waiting ~30s for the next
		// heartbeat tick, which is what made the first post-unlock sync feel laggy.
		this.registerDomEvent(activeDocument, "visibilitychange", () => {
			if (activeDocument.visibilityState === "hidden") {
				this.syncEngine.flushHealRoomCounts();
				void this.crdtWiring?.manager.flushAcked();
				void rlog().flush();
				void this.savePluginData(this.syncEngine.getLastSync());
				// A silent sync-bases.json write failure degrades 3-way merge to
				// 2-way after the next reload — leave a trace.
				void this.baseStore?.save().catch((e) => {
					devLog().log("base-store", `save failed: ${errMsg(e)}`);
				});
			} else if (activeDocument.visibilityState === "visible") {
				this.noteStream?.onResume();
				this.maybeRepromptSetupOnResume(Date.now());
				void this.resumeDeviceLink("foreground");
			}
		});

		// Add commands
		this.addCommand({
			id: "sync-now",
			name: t("Sync now"),
			callback: async () => {
				try {
					new Notice(t("Engram sync: syncing..."));
					const { pulled, pushed } = await this.syncEngine.fullSync();
					new Notice(
						t("Engram Sync: pulled {pulled}, pushed {pushed}", { pulled, pushed }),
					);
				} catch (e) {
					this.handleSyncError("Manual sync", e, { notice: true });
				}
			},
		});

		this.addCommand({
			id: "disconnect",
			name: t("Disconnect (clear login)"),
			callback: async () => {
				await this.clearAuthAndPromptRelink("manual disconnect command", false);
				new Notice(t("Engram: disconnected. Open Engram settings to reconnect."));
			},
		});

		this.addCommand({
			id: "push-all",
			name: t("Push entire vault"),
			callback: async () => {
				try {
					const count = await this.syncEngine.pushAll();
					new Notice(t("Engram Sync: pushed {count} files", { count }));
				} catch (e) {
					this.handleSyncError("Push all", e, { notice: true });
				}
			},
		});

		this.addCommand({
			id: "check-sync",
			name: t("Check sync status"),
			callback: async () => {
				try {
					new Notice(t("Engram sync: checking..."));
					const result = await this.syncEngine.reconcile();
					if (!result) {
						new Notice(
							t(
								"Engram sync: server does not support reconciliation (update backend)",
							),
						);
						return;
					}
					const { missing, diverged, extraOnServer } = result;
					if (
						missing.length === 0 &&
						diverged.length === 0 &&
						extraOnServer.length === 0
					) {
						new Notice(t("Engram sync: everything in sync"));
					} else {
						const parts: string[] = [];
						if (missing.length > 0)
							parts.push(t("{count} missing on server", { count: missing.length }));
						if (diverged.length > 0)
							parts.push(t("{count} diverged", { count: diverged.length }));
						if (extraOnServer.length > 0)
							parts.push(
								t("{count} only on server", { count: extraOnServer.length }),
							);
						new Notice(t("Engram Sync: {details}", { details: parts.join(", ") }));
					}
				} catch (e) {
					this.handleSyncError("Sync check", e, { notice: true });
				}
			},
		});

		this.addCommand({
			id: "pull-all",
			name: t("Pull all from server (force overwrite)"),
			callback: async () => {
				try {
					new Notice(t("Engram sync: pulling all from server..."));
					const count = await this.syncEngine.pullAll();
					new Notice(
						this.syncEngine.pullProblem ??
							t("Engram Sync: pulled {count} files from server", { count }),
					);
				} catch (e) {
					this.handleSyncError("Pull all", e, { notice: true });
				}
			},
		});

		this.addCommand({
			id: "show-sync-log",
			name: t("Show sync log"),
			callback: () => {
				new SyncLogModal(this.app, this.syncLog).open();
			},
		});

		// Register search view
		this.registerView(SEARCH_VIEW_TYPE, (leaf) => new SearchView(leaf, this.api));

		this.addCommand({
			id: "send-feedback",
			name: t("Send feedback"),
			callback: () => this.openFeedback(),
		});

		this.addCommand({
			id: "search",
			name: t("Semantic search"),
			callback: () => {
				new SearchModal(this.app, this.api).open();
			},
		});

		this.addCommand({
			id: "open-search-sidebar",
			name: t("Open search sidebar"),
			callback: async () => {
				await this.revealSearchSidebar();
			},
		});

		this.addRibbonIcon("brain-circuit", t("Engram search"), async () => {
			await this.revealSearchSidebar();
		});

		this.addCommand({
			id: "open-sync-center",
			name: t("Open sync center"),
			callback: () => {
				this.openSyncCenterSettings();
			},
		});

		// Start periodic sync if configured
		this.startSyncInterval();

		// Status bar (click to sync)
		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.setText(t("Engram: ready"));
		this.statusBarEl.addClass("engram-status-bar-clickable");

		this.registerDomEvent(this.statusBarEl, "click", () => {
			// Refused by the server's version floor: syncing cannot work, so the
			// click goes where the fix is. Falls through if no action is wired.
			if (refusalKind() === "update_required" && openUpgradeUi()) return;
			if (!this.hasAuthConfigured()) {
				// Signed out: a silent dead click here was the incident's limbo —
				// route to settings where the re-link lives.
				this.openConnectionSettings();
				return;
			}

			if (this.syncEngine.isSyncBlocked()) {
				// Gate is closed — open SyncPreviewModal so the user can pick
				// a direction. doSyncWithFirstSyncCheck handles plan compute,
				// modal open, and dispatch.
				void this.doSyncWithFirstSyncCheck();
				return;
			}

			new Notice(t("Engram sync: syncing..."));
			this.syncEngine
				.fullSync()
				.then(({ pulled, pushed }) => {
					new Notice(
						t("Engram Sync: pulled {pulled}, pushed {pushed}", { pulled, pushed }),
					);
				})
				.catch((e) => this.handleSyncError("Manual sync", e, { notice: true }));
		});

		// The live editor<->Y.Text binding, registered ONCE for the plugin's
		// lifetime. CodeMirror creates one ViewPlugin instance per EditorView and
		// re-creates it whenever Obsidian rebuilds a leaf's editor, so the binding
		// survives file switches / heavy-load editor rebuilds with no poll and no
		// re-bind race (the old Compartment wedge class is gone). It reaches the
		// ProviderRegistry + noteIdMap through the coordinator set at stack build.
		this.registerEditorExtension([liveBindingPlugin]);
		this.registerEvent(this.app.workspace.on("file-open", (file) => this.handleFileOpen(file)));
		// Frontmatter + reading-mode hooks (NOT the editor text binding) still key
		// off leaf/layout changes; refresh() re-attaches them for the current leaves.
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => this.crdtLiveViews?.refresh()),
		);
		this.registerEvent(
			this.app.workspace.on("layout-change", () => this.crdtLiveViews?.refresh()),
		);
		// WebSocket live sync
		this.setupNoteStream();

		// Initial sync on startup (after workspace is ready)
		// Pending legal changes: at launch, then daily for vaults left open.
		// Registered here, after `api` and `syncEngine` exist: onLayoutReady runs
		// the callback at once when the plugin is enabled mid-session.
		this.app.workspace.onLayoutReady(() => void this.showLegalNotices());
		// After loadPluginData dropped the poisoned sync-state keys: tell the
		// user where a past bug put files from outside the vault.
		this.app.workspace.onLayoutReady(() => void this.announceOutsideVaultImports());
		this.registerInterval(
			window.setInterval(() => void this.showLegalNotices(), 24 * 60 * 60 * 1000),
		);

		this.app.workspace.onLayoutReady(() => this.onLayoutReady());
	}

	private async onLayoutReady(): Promise<void> {
		devLog().log("lifecycle", "layout ready — starting initial sync");
		rlog().info("lifecycle", "Layout ready — starting initial sync");

		// Register create handler here — vault.on('create') fires for every
		// existing file during vault load, so we wait until layout is ready
		// to avoid processing thousands of no-op events on startup.
		this.registerEvent(
			this.app.vault.on("create", (file) => {
				if (file instanceof TFolder) {
					void this.syncEngine.handleFolderCreate(file);
				} else {
					this.syncEngine.handleModify(file);
				}
			}),
		);

		await this.baseStore?.load();
		await this.explicitFolders?.load();

		let registered = false;
		let gateOpen = false;
		if (this.hasAuthConfigured()) {
			try {
				registered = await this.registerVault();
				if (registered) {
					gateOpen = await this.applySyncGate();
				} else {
					rlog().info("lifecycle", "Vault not registered — skipping initial sync");
				}
			} catch (e) {
				// biome-ignore lint/suspicious/noConsole: error boundary
				console.error("Engram Sync: startup setup failed", e);
				rlog().error("lifecycle", `Startup setup failed: ${errMsg(e)}`);
			}
		}

		// Engine setup is complete: baseStore loaded, vault registered (or
		// skipped), sync gate evaluated, listeners armed. Flip readiness
		// now so handlers can respond to vault events. The sync gate
		// (`syncBlocked`) independently controls whether handlers push;
		// readiness must not depend on a user-driven modal choice.
		// A closed gate silences every push and pull path in the engine, and
		// until now said so only through a status-bar label. On 2026-08-29 a
		// device was repointed at another backend + vault, the fingerprint
		// changed, the gate shut, and it read as a dead sync engine for
		// hours. Speak up at the moment the user's edit meets the gate.
		this.syncEngine.onSyncBlockedEdit = () => this.notifySyncGateClosed();

		this.syncEngine.setReady();

		if (!registered) {
			// No-op unless signed out with a link left over from before a reload.
			await this.resumeDeviceLink("reload");
			return;
		}

		// The cold-start loop below resolve-or-mints a note_id for EVERY
		// markdown file. With a stale/empty map that mass-mints wrong ids —
		// the highest-volume offender in the 2026-07-07 cross-file-overwrite
		// incident class. Reconcile from the server manifest FIRST so
		// existing notes resolve to their real server ids; a failed fetch
		// (offline startup) degrades to the old behavior instead of blocking.
		// Also warms the manifest snapshot the destructive-op guard uses.
		if (gateOpen) await this.reconcileThenReplayGateJournal();

		if (gateOpen) void this.reconcileColdNotes();

		if (gateOpen) {
			// User has already accepted a direction for this fingerprint —
			// run an incremental sync without showing the modal.
			try {
				// Plan B1 Task 6: catch-up runs over the socket (already-known
				// notes' diverged heads), not a REST pull. The genesis path
				// (pushFile's crdt_create branch, wired above) still creates a
				// brand-new/never-synced note's server row on push, so
				// pushModifiedFiles below still needs to run to actually push
				// those local-only notes and any other local edits.
				//
				// Only run catch-up once the crdt: topic is joined: its
				// sendRequest is refused pre-join (the deaf-note race), and if the
				// join has not landed yet onCrdtTopicJoined (channel.onCrdtJoined)
				// runs the catch-up when it fires, so skipping here is safe.
				if (this.noteStream?.isCrdtConnected()) {
					await this.syncEngine.catchupViaSeqReplay();
				}
				// ponytail: not sequenced after the crdtOpQueue flush (that flush is
				// driven by the independent onCrdtJoined event; coordinating the two
				// async flows is racy and not worth it). Not a stranding hazard: an
				// offline-created note here routes through pushFile's genesis branch,
				// which itself enqueues a durable crdt_create when the topic is not yet
				// joined (sync.ts:2546). The queue is the safety net either way.
				const res = await this.syncEngine.pushModifiedFiles();
				// joined = this call rode another surface's run (e.g. the modal
				// sync); that surface reports the same numbers — don't double up.
				if (res.pushed > 0 && !res.joined) {
					new Notice(t("Engram Sync: pushed {pushed}", { pushed: res.pushed }));
				}
			} catch (e) {
				this.handleSyncError("Startup sync", e);
			}
		} else {
			// Gate closed — show the preview modal so user picks a direction.
			await this.doSyncWithFirstSyncCheck();
		}
	}

	/** True while a link attempt owns the pending code (modal or resume check),
	 *  so two of them never spend the single-use code. */
	private linking = false;
	/** The link screen while it is open, so an unload can close it. */
	private linkScreen: DeviceFlowModal | null = null;

	/** Sign in: run the link screen, then save the login and offer first sync.
	 *  Reports its own failure, so a button handler cannot swallow one. */
	async linkDevice(resume?: PendingLink): Promise<void> {
		if (this.linking) {
			// A request from a closed link screen can take seconds to finish.
			new Notice(t("Engram: still checking your last sign-in. Try again in a few seconds."));
			return;
		}
		this.linking = true;
		try {
			const screen = new DeviceFlowModal(this.app, this, resume);
			this.linkScreen = screen;
			const result = await screen.waitForResult();
			if (result) await this.completeDeviceLink(result, screen.apiUrl);
		} catch (e) {
			this.notifySignInFailed(e);
		} finally {
			this.linkScreen = null;
			this.linking = false;
		}
	}

	/** False once the user moved on during a link: another server, another
	 *  login or API key, or this plugin instance is gone. */
	private stillWantsLink(apiUrl: string): boolean {
		return (
			!this.unloaded &&
			!this.hasAuthConfigured() &&
			EngramApi.normalizeBaseUrl(this.settings.apiUrl) === apiUrl
		);
	}

	/** Save the tokens that `apiUrl` answered with. They can arrive seconds after
	 *  the link screen closed, so they are dropped when no longer wanted: saved
	 *  next to another server's URL, the next refresh would send them there.
	 *  True when they were saved. */
	private async completeDeviceLink(result: DeviceFlowResult, apiUrl: string): Promise<boolean> {
		if (!this.stillWantsLink(apiUrl)) {
			devLog().log("device-flow", "tokens dropped: sign-in state changed meanwhile");
			if (!this.unloaded) {
				new Notice(
					t(
						"Engram: your server or login changed, so the last sign-in was not used. Sign in again if you still need it.",
					),
				);
			}
			return false;
		}
		await this.saveOAuthTokens(result.refresh_token, result.vault_id, result.user_email);
		this.settingTab?.rerender();
		// Go straight into the first-sync preview. Linking connects the
		// account but syncs nothing, and the preview is where that gets said
		// AND acted on — so it replaces the old "you're linked, now click
		// here" screen rather than sitting behind it. Tokens are persisted
		// above, so the sync can authenticate.
		void this.doSyncWithFirstSyncCheck();
		return true;
	}

	/** Collect a link whose screen is gone: Obsidian was reloaded or discarded
	 *  while the user was in the browser, or they closed the screen on return.
	 *  After a reload a link that is not collected yet gets its screen back. */
	private async resumeDeviceLink(from: "reload" | "foreground"): Promise<void> {
		if (this.unloaded || this.linking) return;
		if (this.hasAuthConfigured()) {
			clearPendingLink(this.app);
			return;
		}
		const apiUrl = EngramApi.normalizeBaseUrl(this.settings.apiUrl);
		const pending = loadPendingLink(this.app, apiUrl);
		if (!pending) return;
		let reopen = false;
		this.linking = true;
		try {
			const outcome = await exchangeDeviceCode(apiUrl, pending.device_code);
			// The next instance owns the stored link now.
			if (this.unloaded) return;
			devLog().log("device-flow", `resume after ${from}: ${outcome.status}`);
			if (outcome.status === "linked") {
				clearPendingLink(this.app);
				if (!(await this.completeDeviceLink(outcome.result, apiUrl))) return;
				// The only trace that this path is what links people (#682).
				const age_s = Math.round((Date.now() - pending.started_at) / 1000);
				rlog().anomaly("auth", "device_link_resumed", { age_s }, from);
			} else if (outcome.status === "expired") {
				clearPendingLink(this.app);
			} else {
				reopen = from === "reload" && this.stillWantsLink(apiUrl);
			}
		} catch (e) {
			this.notifySignInFailed(e);
		} finally {
			this.linking = false;
		}
		if (reopen) await this.linkDevice(pending);
	}

	private notifySignInFailed(e: unknown): void {
		devLog().log("error", `sign-in failed: ${errMsg(e)}`);
		new Notice(t("Engram: sign-in failed ({error})", { error: userErrorMessage(e) }));
	}

	/** Shared error boundary for user-initiated sync entry points (palette
	 *  commands, status-bar click, startup sync, sync after settings change).
	 *  A limit hit always gets the upgrade toast; anything else lands in
	 *  console + rlog, plus a failure Notice only when the user explicitly
	 *  asked for the sync (`notice: true`) — background syncs must not toast
	 *  every offline launch. */
	private handleSyncError(context: string, e: unknown, opts?: { notice?: boolean }): void {
		if (e instanceof LimitExceededError) {
			notifyLimitExceeded(e, offersUpgrades(this.settings));
			rlog().info("lifecycle", `${context} blocked — limit reached (${e.reason})`);
			return;
		}
		// biome-ignore lint/suspicious/noConsole: error boundary
		console.error(`Engram Sync: ${context} failed`, e);
		rlog().error(
			"lifecycle",
			`${context} failed: ${errMsg(e)}`,
			e instanceof Error ? e.stack : undefined,
		);
		// A 404 on a vault-scoped call can mean the ACTIVE vault no longer
		// exists server-side (deleted from the web app / another device). The
		// old behavior — surface "HTTP 404" and keep the dead id — strands the
		// plugin forever: the accepted-gate fingerprint still matches, so every
		// later sync goes straight back to the dead vault and 404s again. Verify
		// against the authoritative vault list and self-heal by reopening the
		// picker (same recovery the web SPA's reconcileActiveVault does).
		void this.healDeadVault(e);
		if (opts?.notice) {
			new Notice(t("Engram sync: sync failed"));
		}
	}

	/** True while a dead-vault check/heal is running — a burst of vault-scoped
	 *  404s (folders + attachments + notes all fail together) must trigger ONE
	 *  heal, not one per failed request. */
	private healingVault = false;

	/** If `e` is an HTTP 404 and the active vault id is absent from the
	 *  server's vault list, the vault is gone: clear the id, re-block sync,
	 *  and reopen the preview in the vault picker so the user re-picks or
	 *  creates one. A 404 for any OTHER reason (note not found etc.) is left
	 *  alone — the vault-list check is the discriminator. */
	private async healDeadVault(e: unknown): Promise<void> {
		if (!isHttpStatus(e, 404)) return;
		await this.unlinkVaultIfGone();
	}

	/** The server says the active vault is not there (a 404, or a refused
	 *  channel join): check its vault list and unlink the vault if it is gone. */
	private async unlinkVaultIfGone(): Promise<void> {
		const vaultId = this.settings.vaultId;
		if (this.healingVault || !vaultId) return;
		this.healingVault = true;
		try {
			// ONLY the probe is allowed to fail silently: it is the one step whose
			// failure means "nothing to conclude". A refused join asks again on
			// every reconnect, a refused upload on the next one.
			let vaults: Awaited<ReturnType<typeof this.api.listVaults>>;
			try {
				vaults = await this.api.listVaults();
			} catch {
				return;
			}
			if (this.unloaded || vaults.some((v) => v.id === vaultId)) return;
			await this.unlinkDeletedVault(vaultId);
		} finally {
			this.healingVault = false;
		}
	}

	/** The vault is gone from the server: stop all sync for it, forget what was
	 *  scoped to it and ask for another one. Local files stay as they are. */
	private async unlinkDeletedVault(vaultId: string): Promise<void> {
		// The user switched vaults, or another signal unlinked it first.
		if (this.settings.vaultId !== vaultId) return;
		try {
			rlog().warn(
				"lifecycle",
				`Active vault ${vaultId} no longer exists server-side — clearing and reopening the picker`,
			);
			// Or the channel reconnects to the dead vault's topics forever.
			this.dropNoteStream();
			// Every note_id in the map addresses a vault that no longer exists.
			// Nulling the id alone would carry the map into whichever vault the
			// picker lands on next (#1409 review). Awaited before the save, so
			// data.json holds the wiped state.
			await this.discardVaultScopedState(null); // also blocks sync
			// Finding 9: a preview/picker already open sits on the now-nulled
			// vault, and the syncPreviewGuard makes the reopen below a silent
			// no-op while it lives. Close it first so the picker reopens fresh.
			this.openPreviewModal?.close();
			this.openPreviewModal = null;
			// Not saveSettings, which re-triggers registration.
			await this.savePluginData(this.syncEngine.getLastSync());
			new Notice(
				t(
					"Engram: this vault no longer exists on the server. Pick or create a vault to continue.",
				),
			);
			await this.doSyncWithFirstSyncCheck({ startInVaultPicker: true });
		} catch (err) {
			// The heal itself broke. Surfaced, not swallowed: sync is now in an
			// undefined state and a silent failure here is unobservable.
			rlog().error("lifecycle", `Dead-vault heal failed midway: ${errMsg(err)}`);
		}
	}

	onunload(): void {
		// Retire the provider FIRST: a plugin update/reload replaces this whole
		// instance, and an in-flight refresh resolving post-unload would persist
		// over the NEW instance's data.json and fork the rotating token chain
		// (two live refreshers → server reuse detection revokes the family).
		this.unloaded = true;
		// A Modal is not a child of the plugin: left open it would keep spending
		// the device code that the next instance waits on.
		this.linkScreen?.close();
		// A connect still waiting (getMe, the wasm core) must not open a socket
		// for an instance that is gone.
		this.channelEpoch++;
		// Before anything is torn down: deletes still in the batch window go
		// to the durable queue (best effort, like savePluginData below).
		void this.syncEngine?.stashPendingAttachmentDeletes().catch((e: unknown) => {
			devLog().log("lifecycle", `stash pending deletes failed: ${errMsg(e)}`);
		});
		this.retireAuthProvider();
		this.dismissSetupNotice();
		this.dismissLegalNotices();
		this.crdtWiring?.dispose();
		devLog().log("lifecycle", "plugin unloading");
		rlog().info("lifecycle", "Plugin unloading");
		activeDocument.body.classList.remove("engram-vault-sync-active");
		// Flush any buffered obsidian.push spans before teardown. The buffer's
		// own 2s timer would otherwise never fire post-unload.
		this.api.beacon.flush();
		// Best-effort save before teardown — hashes must be exported before
		// destroy. Guarded: if onload threw before syncEngine was assigned, the
		// `= null!` initializer is still a lie and this would throw mid-unload.
		if (this.syncEngine) {
			void this.savePluginData(this.syncEngine.getLastSync());
		}
		this.baseStore?.prune();
		void this.baseStore?.save().catch((e) => {
			devLog().log("base-store", `save failed: ${errMsg(e)}`);
		});
		this.crdtOpQueue?.dispose();
		this.syncEngine?.destroy();
		// Publish any claim staged in the final tick BEFORE the socket goes. It
		// used to run after disconnect, so the frame was refused, buffered, and
		// then thrown away with the provider — the id survived in data.json but
		// the vault was never told.
		this.noteIdMap.flushNow();
		this.noteStream?.disconnect();
		setLiveBindingCoordinator(null);
		// destroy() captures each bound doc's content SYNCHRONOUSLY before it
		// returns, so it is safe to fire destroyAll() right after even though we
		// cannot await here (onunload is synchronous) — the flush already holds the
		// real content, not an empty read of a torn-down doc.
		void this.crdtLiveViews?.destroy();
		this.crdtLiveViews = null;
		// Publish anything staged in the final tick BEFORE the socket goes, then
		// detach the room's listeners. Without the flush a claim made in the last
		// tick commits into a doc whose provider is already discarded.
		this.indexRoom.destroy();
		void this.crdtManager?.destroyAll();
		// CrdtChannel has no teardown — it is a stateless frame dispatcher with no
		// open resources; the WebSocket it dispatches over is owned by the Phoenix
		// channel and torn down via noteStream?.disconnect().
		if (this.syncInterval) {
			window.clearInterval(this.syncInterval);
			this.syncInterval = null;
		}
		void destroyRemoteLog();
		// The debug API closes over the CRDT stack; leaving the global behind after
		// unload hands the next instance's console a handle to dead objects.
		uninstallDebugApi();
		// Detach the sink BEFORE the loggers go away: a HasLogging subclass torn
		// down after this point would otherwise write into a destroyed devLog.
		setLogSink(null);
		setActiveTracker(null);
		// Same rule uninstallDebugApi states: a module-level closure over the
		// instance being unloaded outlives it. The 426 that can land after this
		// point comes from `destroyRemoteLog()` below — it awaits a final
		// flush() -> pushLogs -> EngramApi.request, inside a voided promise, so
		// it settles after this synchronous line. (NOT the beacon flush: that
		// uses window.fetch and never reads .status, so it cannot reach
		// notifyUpgradeRequired.) Without this, the notice's Update button
		// would call into a dead `this.app`.
		setUpgradeAction(null);
		setUpgradeStateListener(null);
		stopRefusalRecheck();
		// `?.`: onunload must never throw, even before field init (early unload).
		this.refusalTime?.destroy();
		this.promiseTracker?.destroy();
		this.promiseTracker = null;
		destroyDevLog();
		// Yjs stamps globalThis['__ $YJS$ __'] = true on import to guard against
		// duplicate copies (yjs#438). Obsidian reloads the plugin module graph on
		// update without restarting the renderer, so that flag outlives us and the
		// next load's yjs import fires a spurious "Yjs was already imported" error.
		// We bundle exactly one copy, so clear the marker on teardown to keep reloads
		// quiet. The flag is re-set when the new instance imports yjs. yjs sets the
		// marker on the realm global; in the Obsidian renderer that is `window`.
		(window as unknown as Record<string, unknown>)["__ $YJS$ __"] = undefined;
	}

	async loadSettings(): Promise<void> {
		const data = await this.loadPluginData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data?.settings);
		// Collapse the legacy remoteLoggingEnabled / diagnosticMode / tracingEnabled
		// toggles into the single diagnosticsEnabled (on if any legacy one was on),
		// then drop the stale keys so the next save persists only the new shape.
		const rawSettings = data?.settings as Record<string, unknown> | undefined;
		this.settings.diagnosticsEnabled = migrateDiagnosticsEnabled(rawSettings);
		// Stamp (or expire) the 24h diagnostics window. Persisted by the next save.
		reconcileDiagnosticsWindow(this.settings, Date.now());
		// Retired keys (see RETIRED_SETTING_KEYS for what and why) are dropped
		// here so the next save persists only the current shape.
		stripRetiredSettings(this.settings as unknown as Record<string, unknown>);
		this.syncGateAcceptedFor = data?.syncGateAcceptedFor ?? null;
		// SEED the existing map rather than replacing it. The instance is bound to
		// `indexRoom.store`, and every holder (sync engine, live views) captures
		// the instance — swapping it here would leave them pointed at a map that
		// is no longer the vault's identity.
		//
		// data.json is now a cache: it warms the store so the plugin can resolve
		// ids offline, before the room has synced. Whatever the room brings down
		// merges over it — CRDT, so a stale cached entry loses to a real claim
		// rather than fighting it.
		// SEED, not set. `set` stages a claim and publishes it; a Y.Map is
		// last-write-wins by causality with no notion of "cache" versus "claim",
		// so republishing data.json on every launch overwrote fresher claims from
		// other devices and — through id-keyed removal — published DELETES of the
		// paths those claims lived at. The cache is evidence about the past, and
		// it is not allowed to make a claim.
		// #1409 ROOT CAUSE. This cache is per-VAULT identity, and it used to be
		// seeded unconditionally. Reload the plugin (a BRAT update, an Obsidian
		// restart) after the active vault changed and the PREVIOUS vault's
		// path -> note_id entries came straight back, outliving every in-session
		// wipe (`resetForVaultChange` -> `noteIdMap.clear()` -> the index-room
		// replacement) because those all run against memory, not this file.
		//
		// `crdt_create` then proposes the old vault's ids. The server cannot
		// reuse a foreign-vault id (the #1318 collision class), answers with a
		// fresh one, `serverId !== noteId` fails the seeded fast path, and the
		// fallback broadcasts a sync_update that opens a room PER NOTE.
		// Measured on a real 423-item import: 225 rooms for 317 notes, all
		// source=edit, ZERO crdt_update_log rows — every room redundant.
		//
		// A MISSING recorded id is adopted, not discarded: pre-upgrade data.json
		// has no `noteIdsVaultId`, and dropping a valid cache on upgrade would
		// force a needless re-mint of every note.
		const cachedIdsVault = data?.noteIdsVaultId;
		const activeVault = this.settings.vaultId ?? null;
		if (
			cachedIdsVault !== undefined &&
			cachedIdsVault !== null &&
			activeVault !== null &&
			cachedIdsVault !== activeVault
		) {
			rlog().warn(
				"lifecycle",
				`Dropping cached note-id map from vault ${cachedIdsVault} — active vault is ${activeVault}`,
			);
		} else {
			this.noteIdMap.seed(data?.noteIds);
			// Carry the recorded provenance forward. An absent stamp (pre-upgrade
			// data.json) adopts the active vault, matching the seed we just did.
			this.noteIdsOwner = cachedIdsVault ?? activeVault;
		}
		// Migrate a stored Cloud apiUrl off the legacy SPA host (app.engram.page,
		// which 405s API POSTs post-cutover) onto the canonical REST host. Same
		// backend + credentials — only the edge hostname moved, so auth is kept.
		// Mint/migrate everything in a single load/save round-trip so first load
		// writes data.json at most once (avoids redundant double-writes).
		let dirty = false;
		const migratedUrl = migrateCloudApiUrl(this.settings.apiUrl, ENGRAM_CLOUD_URL);
		if (migratedUrl && migratedUrl !== this.settings.apiUrl) {
			this.settings.apiUrl = migratedUrl;
			dirty = true;
		}
		// Infer backendMode for installs that predate it. Runs AFTER the URL
		// migration above so a legacy Cloud host is already normalized and gets
		// classified as cloud, not self-hosted.
		if (migrateBackendMode(this.settings, ENGRAM_CLOUD_URL)) {
			dirty = true;
		}
		// Generate stable client ID on first load (persisted forever)
		if (!this.settings.clientId) {
			this.settings.clientId = await generateClientId(this.app);
			dirty = true;
		}
		// Mint per-install device id on first load. Distinct from clientId (a
		// path hash that collides across devices); device id is a fresh random
		// UUID sent as X-Device-Id for delete-broadcast echo suppression (#970).
		this.deviceId = data?.deviceId ?? null;
		if (!this.deviceId) {
			this.deviceId = crypto.randomUUID();
			dirty = true;
		}
		// Credentials live in Obsidian SecretStorage when available. Plaintext
		// left in data.json by an older version is migrated by this save.
		this.secretStore = secretStoreOf(this.app);
		const migrateSecrets = loadSecrets(this.settings, rawSettings, this.secretStore);
		if (dirty || migrateSecrets) {
			const next = { ...data, settings: this.settings, deviceId: this.deviceId };
			await this.writePluginData(next);
			// Write twice on migration: atomicWriteJson demotes the previous
			// primary to data.json.bak, which still holds the plaintext.
			if (migrateSecrets) await this.writePluginData(next);
		}
		// Another device moved the login into its own keychain and synced the
		// stripped data.json here. Explain once per device (localStorage is
		// per vault and never synced) instead of a silent sign-out.
		const SYNC_SIGNOUT_SEEN = "engram-secret-storage-signout-notice";
		if (
			signedOutBySync(this.settings, rawSettings, this.secretStore) &&
			!this.app.loadLocalStorage(SYNC_SIGNOUT_SEEN)
		) {
			this.app.saveLocalStorage(SYNC_SIGNOUT_SEEN, "1");
			new Notice(
				t(
					"Engram: sign in again on this device. Engram now keeps your login in this device's secure storage instead of the synced plugin settings.",
				),
				0,
			);
		}
		// Obsidian before 1.11.4 has no SecretStorage, so the login stays in
		// data.json inside the vault folder. Keep it working (minAppVersion is
		// 1.8.7), but say so once per device.
		const PLAINTEXT_LOGIN_SEEN = "engram-plaintext-login-notice";
		if (
			credentialsInPlaintext(this.settings, this.secretStore) &&
			!this.app.loadLocalStorage(PLAINTEXT_LOGIN_SEEN)
		) {
			this.app.saveLocalStorage(PLAINTEXT_LOGIN_SEEN, "1");
			new Notice(
				t(
					"Engram: this version of Obsidian cannot store your sign-in securely, so it is saved in the vault's plugin settings. Update Obsidian to keep it out of the vault folder.",
				),
				0,
			);
		}
		// Stored before http was refused for public hosts: keep syncing, but say
		// so once per launch. New entries are refused (isSaveableUrl).
		if (isCleartextRemote(this.settings.apiUrl)) {
			new Notice(
				t(
					"Engram: your server address uses http://, so your sign-in token travels unencrypted over the internet. Change it to https:// in Engram settings.",
				),
				0,
			);
		}
		// NOTE: this.api is replaced with a configured instance in onload() right
		// after loadSettings() returns; the device id is wired there via
		// setDeviceId(this.deviceId), before any sync runs.
	}

	/**
	 * Install or remove `window.__engramDebug` to match the diagnostics setting.
	 *
	 * Called from saveSettings (the user toggled diagnostics) and after the CRDT
	 * stack is rebuilt (the registry it closes over was replaced). Cheap and
	 * idempotent, so both callers can fire it unconditionally.
	 */
	private refreshDebugApi(): void {
		const registry = this.crdtManager;
		if (!this.settings.diagnosticsEnabled || !registry) {
			uninstallDebugApi();
			return;
		}
		installDebugApi(
			createDebugApi({
				registry: {
					hasDoc: (id) => registry.hasDoc(id),
					projectedText: (id) => registry.projectedText(id),
					hasHistory: (id) => registry.hasHistory(id),
					encodeStateVector: (id) => registry.encodeStateVector(id),
					isSynced: (id) => registry.isSynced(id),
					hasPendingGap: (id) => registry.hasPendingGap(id),
					hasUndeliveredOps: (id) => registry.hasUndeliveredOps(id),
					enrolled: registry.enrolled,
					removedIds: registry.removedIds,
					residentIds: () => [...registry.docs.keys()],
				},
				idForPath: (path) => this.noteIdMap.get(path),
				pathForId: (id) => this.noteIdMap.pathForId(id),
				readDisk: async (path) => {
					const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
					if (!(file instanceof TFile)) return null;
					const content = await this.app.vault.read(file);
					return { length: content.length, mtime: file.stat.mtime, content };
				},
				// exportSyncState() copies the whole map per call. Acceptable: this
				// runs only when a human invokes the console API, never on a sync path.
				syncStateFor: (path) => this.syncEngine.exportSyncState()[normalizePath(path)],
				isLiveBound: (path) => this.crdtLiveViews?.isBound(path) ?? false,
				pendingPromises: () => this.promiseTracker?.pending() ?? [],
			}),
		);
	}

	async saveSettings(): Promise<void> {
		// Sign-out / account switch: a pause belongs to the account that earned it.
		if (
			isUpgradeRequired() &&
			refusalAccountGone(
				this.refusalAccount,
				this.settings.userEmail ?? null,
				this.hasAuthConfigured(),
			)
		)
			clearUpgradeRefusal();
		// Signed in by any route: an older device link must not sign this vault in
		// again after the user clears the login.
		if (this.hasAuthConfigured()) clearPendingLink(this.app);
		reconcileDiagnosticsWindow(this.settings, Date.now());
		this.api.updateConfig(this.settings.apiUrl, this.settings.apiKey);
		this.api.setVaultId(this.settings.vaultId);
		this.api.setTracingEnabled(this.settings.diagnosticsEnabled);
		this.syncEngine.updateSettings(this.settings);
		rlog().setLevelThreshold(this.settings.remoteLogLevel);
		rlog().setEnabled(this.settings.diagnosticsEnabled);
		this.refreshDebugApi();
		this.startSyncInterval();
		this.setupNoteStream();
		await this.savePluginData(this.syncEngine.getLastSync());

		// Re-evaluate sync gate against the new auth+vault. If the fingerprint
		// changed, this re-blocks the engine; the modal fire below will collect
		// the user's choice and unblock on acceptance.
		if (this.hasAuthConfigured()) {
			this.registerVault()
				.then(async (registered) => {
					if (!registered) {
						// Registration failed (e.g. vault cap) but auth is present.
						// Still re-evaluate the gate: a prior sign-out set it closed,
						// and skipping applySyncGate here would strand the engine
						// permanently blocked once the user re-auths. applySyncGate
						// unblocks iff the auth+vault fingerprint is accepted.
						await this.applySyncGate();
						return;
					}
					const gateOpen = await this.applySyncGate();
					if (!gateOpen) {
						return this.doSyncWithFirstSyncCheck();
					}
					// Gate already open — run an incremental sync silently.
					try {
						const { pulled, pushed } = await this.syncEngine.fullSync();
						if (pulled > 0 || pushed > 0) {
							new Notice(
								t("Engram Sync: pulled {pulled}, pushed {pushed}", {
									pulled,
									pushed,
								}),
							);
						}
					} catch (e) {
						this.handleSyncError("Sync after settings change", e);
					}
				})
				.catch((e) => this.handleSyncError("Sync after settings change", e));
		} else {
			// No auth (signed out / API key cleared): quiesce outbound sync.
			// setupNoteStream above already dropped the WS/CRDT stack; block the
			// queue engine (gates enqueue + flush) and stop remote-log POSTs so
			// nothing hits the server with an empty bearer until re-auth.
			this.syncEngine.setSyncBlocked(true, "signed_out");
			rlog().setEnabled(false);
		}
	}

	/** Register this vault with the backend. Must be called before sync starts.
	 *  Returns true if registration succeeded (or vault was already registered).
	 *  Returns false if the user hit their vault limit (402). */
	private async registerVault(): Promise<boolean> {
		if (this.settings.vaultId) {
			this.api.setVaultId(this.settings.vaultId);
			return true;
		}

		try {
			const result = await this.api.registerVault(
				this.app.vault.getName(),
				this.settings.clientId,
			);

			// #1409 (root cause). Reaching here means `settings.vaultId` was
			// FALSY, so this registration just bound the install to a vault it
			// was not bound to a moment ago. Two live paths null the vaultId
			// without touching identity state — the 404 "vault no longer exists"
			// heal and `onVaultDeleted` — and neither runs
			// `resetForVaultChange`, so the path -> note_id map survives into a
			// vault that has no such notes.
			//
			// The consequence is not cosmetic: `crdt_create` then proposes the
			// PREVIOUS vault's ids, the server cannot reuse a foreign-vault id
			// and answers with a fresh one, `serverId !== noteId` fails the
			// seeded fast path, and the else-leg's routeModify broadcasts a
			// sync_update that opens a room PER NOTE. Measured on a real
			// 423-item import: 225 rooms for 317 notes, all source=edit, with
			// ZERO crdt_update_log rows written — every one of them redundant,
			// because the roomless genesis seed had already stored the state.
			// It is also the #1318 cross-vault collision class the SERVER had
			// to grow a re-mint for.
			//
			// Wiping is unconditionally correct on THIS branch specifically: a
			// vault we just registered into holds no notes of ours, so every
			// entry in the map is provably about a different vault.
			//
			// The wipe used to be gated on `carried > 0` — a non-empty note-id
			// map — which read as a cheap "first install is a silent no-op"
			// optimisation and was a bug: the map is only ONE of the things
			// `resetForVaultChange` clears. lastSync and the catch-up cursor are
			// scoped to the vault too, and `onVaultDeleted` empties the map
			// without touching them. Registering after that took the guard's
			// false branch and inherited a watermark from a DIFFERENT vault, so
			// the first catch-up resumed from a seq that means nothing here and
			// skipped every note below it. The guard now covers only the log,
			// which is all it was ever justified for — on a genuine first
			// install the wipe is a no-op, not an optimisation worth a branch.
			const carried = Object.keys(this.noteIdMap.toJSON()).length;
			if (carried > 0) {
				rlog().warn(
					"lifecycle",
					`Registered a new vault (${result.id}) while holding ${carried} note-id ` +
						`mappings from a previous vault — wiping per-vault identity state`,
				);
			}
			// The full transition, not just the map: the sync gate's accepted
			// fingerprint, the reconcile throttle and the strand-heal counts are
			// all keyed to the outgoing vault as well.
			await this.discardVaultScopedState(result.id, result.name);

			await this.saveSettings();
			rlog().info("lifecycle", `Vault registered: id=${result.id} slug=${result.slug}`);
			return true;
		} catch (e: unknown) {
			if (e instanceof LimitExceededError) {
				notifyLimitExceeded(e, offersUpgrades(this.settings));
				rlog().info(
					"lifecycle",
					`Vault registration blocked — limit reached (${e.reason})`,
				);
				return false;
			}
			// biome-ignore lint/suspicious/noConsole: error boundary
			console.error("Engram Sync: vault registration failed", e);
			rlog().error("lifecycle", `Vault registration failed: ${errMsg(e)}`);
			return false;
		}
	}

	/** True once we have surfaced a data.json recovery/corruption Notice this
	 *  session, so the two load paths (loadSettings + onload restore) don't
	 *  double-toast the user. */
	private dataRecoveryNotified = false;

	/** Obsidian SecretStorage, or null before Obsidian 1.11.4. Set in loadSettings. */
	private secretStore: SecretStore | null = null;

	/** Absolute (vault-relative) path of the plugin's data.json. Matches the
	 *  path Obsidian's own loadData()/saveData() use. */
	private pluginDataPath(): string {
		return normalizePath(`${this.manifest.dir}/data.json`);
	}

	/** Resilient replacement for this.loadData(). Reads data.json, falling back
	 *  to the .bak/.tmp sidecars if the primary was truncated or corrupted (the
	 *  outage scenario: a non-atomic saveData() interrupted mid-write leaves a
	 *  0-byte data.json, which the stock loadData() JSON.parse turns into an
	 *  onload-aborting throw). On a successful recovery the primary is healed in
	 *  place; on unrecoverable corruption the user is warned and we fall back to
	 *  defaults rather than crashing the whole plugin. */
	private async loadPluginData(): Promise<Partial<PluginData> | null> {
		const path = this.pluginDataPath();
		const { data, source } = await resilientReadJson<Partial<PluginData>>(
			this.app.vault.adapter,
			path,
		);
		if (source === "backup" || source === "tmp") {
			rlog().error(
				"lifecycle",
				`data.json was unreadable; recovered settings from ${source} sidecar`,
			);
			// Heal the primary so the next load is clean and the recovered state
			// is the canonical copy again.
			if (data !== null) {
				try {
					await atomicWriteJson(this.app.vault.adapter, path, data);
				} catch (e) {
					rlog().error(
						"lifecycle",
						`Failed to heal data.json after recovery: ${errMsg(e)}`,
					);
				}
			}
			if (!this.dataRecoveryNotified) {
				this.dataRecoveryNotified = true;
				new Notice(
					t("Engram: recovered plugin settings from a backup after a corrupted save."),
				);
			}
		} else if (source === "corrupt") {
			rlog().error(
				"lifecycle",
				"data.json and its backups were all unreadable; falling back to defaults",
			);
			if (!this.dataRecoveryNotified) {
				this.dataRecoveryNotified = true;
				new Notice(
					t(
						"Engram: plugin settings file was corrupted and could not be recovered. You may need to reconnect in settings.",
					),
				);
			}
		}
		return data;
	}

	/** Resilient replacement for this.saveData(). Writes data.json atomically
	 *  (stage .tmp, demote current to .bak, rename .tmp over primary) so an
	 *  interrupted write can never leave a 0-byte data.json. */
	private async writePluginData(data: Partial<PluginData>): Promise<void> {
		const disk = data.settings
			? { ...data, settings: settingsForDisk(data.settings, this.secretStore) }
			: data;
		await atomicWriteJson(this.app.vault.adapter, this.pluginDataPath(), disk);
	}

	/** Narrow diagnostics-only setter for the first-run modal's opt-in checkbox.
	 *  Deliberately NOT the full saveSettings() (review finding on #528): that
	 *  path re-registers the vault, re-evaluates the sync gate, and can re-fire
	 *  doSyncWithFirstSyncCheck. Fine for an actual settings-tab save, but this
	 *  callback fires on every checkbox click WHILE that same modal is still
	 *  open, and toggling diagnostics changes nothing the gate or vault
	 *  registration cares about. applyVaultChange avoids saveSettings for the
	 *  identical reason (main.ts ~3106). */
	private async applyDiagnosticsToggle(enabled: boolean): Promise<void> {
		this.settings.diagnosticsEnabled = enabled;
		reconcileDiagnosticsWindow(this.settings, Date.now());
		this.api.setTracingEnabled(enabled);
		rlog().setLevelThreshold(this.settings.remoteLogLevel);
		rlog().setEnabled(enabled);
		this.refreshDebugApi();
		await this.savePluginData(this.syncEngine.getLastSync());
	}

	/** Turn diagnostics off once its 24h window has passed. Same narrow apply
	 *  as the first-run toggle: nothing the gate or vault registration cares
	 *  about changes. */
	private async expireDiagnosticsIfDue(): Promise<void> {
		if (!reconcileDiagnosticsWindow(this.settings, Date.now())) return;
		await this.applyDiagnosticsToggle(false);
	}

	/** Startup, gate open: reconcile the id map from the manifest, THEN apply
	 *  renames/deletes made before setReady or in an earlier session (#247).
	 *  After the reconcile, so a stale map still resolves a renamed note's real
	 *  id; and the caller runs it before the cold-start loop and
	 *  pushModifiedFiles, which would mint a fresh id for the renamed file and
	 *  push it as a second note. A failed reconcile (offline) still replays. */
	async reconcileThenReplayGateJournal(): Promise<void> {
		try {
			await this.syncEngine.reconcileNoteIdMapFromManifest();
		} catch (e) {
			rlog().warn("crdt", `cold-start map reconcile failed: ${errMsg(e)}`);
		}
		await this.syncEngine.replayGateJournal();
	}

	/** Restore a gate journal (#247) persisted by an earlier session, but only
	 *  into the vault it was recorded for: replaying one vault's renames and
	 *  deletes into another would act on the wrong notes. */
	hydrateGateJournal(saved: Pick<PluginData, "gateJournal" | "gateJournalVaultId"> | null): void {
		if (!saved?.gateJournal) return;
		if (saved.gateJournalVaultId !== (this.settings.vaultId ?? null)) return;
		this.syncEngine.importGateJournal(saved.gateJournal);
	}

	private async savePluginData(lastSync: string, offlineQueue?: QueueEntry[]): Promise<void> {
		await this.writePluginData({
			settings: this.settings,
			lastSync,
			// Top-level, device-local; saveData() overwrites data.json wholesale,
			// so every field must be re-listed here or it's wiped on the next save.
			deviceId: this.deviceId ?? undefined,
			// Socket op-log replay cursor (seq). Re-listed for the wholesale-save
			// reason (like deviceId) or the next saveData() wipes it; 0 = replay
			// from genesis.
			catchupSeq: this.syncEngine.getCatchupSeq(),
			// Composite-cursor id paired with catchupSeq (#312) — re-listed for the
			// wholesale-save reason.
			catchupId: this.syncEngine.getCatchupId(),
			// Manifest since_seq watermark (E1 #1065) — re-listed for the same
			// wholesale-save reason.
			manifestSeq: this.syncEngine.getManifestSeq(),
			// Re-listed for the wholesale-save reason: wiped otherwise, re-sweeping.
			ctimeSweepVaultId: this.syncEngine.getCtimeSweepVaultId(),
			// persistable(), not all(): note bodies from legacy entries must not be
			// written back into data.json — see OfflineQueue.persistable.
			offlineQueue: offlineQueue ?? this.syncEngine.queue.persistable(),
			// Re-listed on every wholesale save (like offlineQueue) or the next
			// saveData() wipes the durable CRDT ops.
			crdtOpQueue: this.crdtOpQueue?.all() ?? [],
			// Re-listed for the wholesale-save reason: unanswered folder ops.
			folderOps: this.syncEngine.exportFolderOps(),
			refusal: persistedRefusal(this.settings.userEmail ?? null),
			folderIndex: this.syncEngine.exportFolderIndex(),
			syncState: this.syncEngine.exportSyncState(),
			syncStateVaultId: this.syncEngine.getSyncStateVaultId(),
			syncIssues: this.syncEngine.issues.serialize(),
			pullRetries: this.syncEngine.pullRetries.serialize(),
			ignoredFiles: this.syncEngine.ignoredFiles.serialize(),
			syncGateAcceptedFor: this.syncGateAcceptedFor,
			noteIds: this.noteIdMap.toJSON(),
			// The map's PROVENANCE, so a later load into a different vault can
			// refuse it (#1409). Deliberately NOT `settings.vaultId` — see
			// `noteIdsOwner`.
			noteIdsVaultId: this.noteIdsOwner,
			gateJournal: this.syncEngine.exportGateJournal(),
			gateJournalVaultId: this.settings.vaultId ?? null,
		});
	}

	/** Close the live channel for good: the next `setupNoteStream` builds a new
	 *  one even for the same vault, and a connect still in flight gives up. */
	private dropNoteStream(): void {
		this.channelEpoch++;
		this.noteStream?.disconnect();
		this.noteStream = null;
		this.liveConnected = false;
		this.everConnected = false;
	}

	/**
	 * Clear all persisted login state and drop back to the unlinked state so the
	 * user can re-link. Used by both the auto-heal path (the server definitively
	 * rejected the stored refresh token) and the manual "Disconnect" command.
	 * Idempotent — a no-op once auth is already cleared.
	 */
	private async clearAuthAndPromptRelink(reason: string, notify: boolean): Promise<void> {
		if (!this.settings.refreshToken && !this.settings.apiKey) return;
		rlog().info("auth", `Clearing auth + prompting re-link (${reason})`);
		// First: an answer landing during the awaits below would restore the login.
		this.retireAuthProvider();
		Object.assign(this.settings, withClearedAuth(this.settings));
		// `withClearedAuth` nulls `vaultId` — which makes this a vault change,
		// and every one of those has to wipe the vault-scoped identity state.
		// It did not, so a re-link that lands on a DIFFERENT vault (a different
		// account, or the same account's second vault) inherited the previous
		// vault's note-id map and proposed its ids there. Passed the already-
		// nulled value rather than a literal so this stays true if the cleared
		// set ever changes.
		await this.discardVaultScopedState(this.settings.vaultId ?? null);
		this.api.setAuthProvider(null);
		this.replaceAuthProvider(null);
		this.dropNoteStream();
		// An open preview modal is now waiting on an enumeration that can never
		// succeed — flip it to the sign-in error instead of letting it spin out
		// the 8s enumerate budget and blame the connection.
		this.openPreviewModal?.setPlanError(planLoadErrorMessage(false));
		await this.savePluginData(this.syncEngine.getLastSync());
		this.updateStatusBar(this.syncEngine.getStatus());
		if (notify) {
			new Notice(t("Engram: your login expired — open Engram settings to reconnect."));
		}
	}

	/**
	 * Fired by OAuthAuth when the server DEFINITIVELY rejects the stored refresh
	 * token (revoked / rotated-away / expired → 4xx). Self-heals the previously
	 * stuck "token invalid" state: without this, the plugin replayed a dead token
	 * forever with no recovery and no unlink button.
	 */
	private handleAuthInvalidated(): void {
		void this.clearAuthAndPromptRelink("server rejected refresh token", true);
	}

	/** Fired once by OAuthAuth when a refresh was answered with another account's
	 *  tokens. Nothing was saved and nobody is signed out: only the user can tell
	 *  which account belongs here. Stays until dismissed, because sync is off. */
	private handleWrongAccount(): void {
		new Notice(
			t(
				"Engram: the server answered for a different account, so sync is paused. Your sign-in was kept. To fix this, sign out and sign in again in Engram settings.",
			),
			0,
		);
	}

	/**
	 * Rework #6: file-open keeps the instant local bind (unchanged, always
	 * synchronous), then fires the mid-session divergence heal for the opened
	 * note fire-and-forget — NOT awaited, so the open path is never blocked.
	 * This restores the coverage the deleted `verifyConvergenceOnOpen` had (a
	 * note that missed a live announce/STEP2 during a fan-out storm) without
	 * its per-open synchronous REST manifest-hash check that caused the lag.
	 */
	private handleFileOpen(file: TFile | null): void {
		this.crdtLiveViews?.refresh();
		if (file && isMarkdownPath(file.path) && isVaultPath(file.path)) {
			void this.syncEngine.healNoteOnOpen(file.path);
		}
	}

	private createAuthProvider(): AuthProvider | null {
		if (this.settings.refreshToken) {
			const refreshFn: RefreshFn = async (token, next) => {
				const apiUrl = EngramApi.normalizeBaseUrl(this.settings.apiUrl);
				// Bounded: getToken() serializes EVERY api call behind this refresh,
				// so a wedged half-open refresh silences the whole plugin (no HTTP
				// at all — the test_57 300s fullSync stall signature). A timeout
				// rejects with no `status`, which OAuthAuth already classifies as
				// transient (keep token, retry later).
				const resp = await withTimeout(
					requestUrl({
						url: `${apiUrl}/auth/token/refresh`,
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							refresh_token: token,
							next_refresh_token: next,
						}),
						throw: false,
					}),
					15_000,
				);
				if (resp.status < 200 || resp.status >= 300) {
					// Carry the HTTP status so OAuthAuth can distinguish a definitive
					// rejection (revoked/expired token → 4xx, clear + re-link) from a
					// transient failure (5xx/network → keep the token, retry later).
					const e = new Error(`Refresh failed: ${resp.status}`) as Error & {
						status?: number;
					};
					e.status = resp.status;
					throw e;
				}
				return resp.json as {
					access_token: string;
					refresh_token: string;
					expires_in: number;
				};
			};
			// Only reuse a persisted access token if it was minted for the
			// active vault; otherwise it's a stale token from a prior account
			// and would 404 against this vault. Drop it and let getToken refresh.
			const seed = seededAccessToken(this.settings);
			if (this.settings.accessToken && !seed.token) {
				rlog().warn(
					"auth",
					`Discarding persisted access token — minted for vault ${this.settings.accessTokenVaultId ?? "unknown"}, active vault ${this.settings.vaultId ?? "none"}; will refresh`,
				);
			}
			return new OAuthAuth(
				this.settings.refreshToken,
				this.settings.vaultId,
				this.settings.userEmail ?? null,
				refreshFn,
				async ({ refreshToken, accessToken, expiresAt }) => {
					// Token rotation must NOT call saveSettings — that path
					// disconnects + reconnects the WebSocket, which triggers a
					// fresh refresh, which rotates again, which... loops forever.
					// Persist the new tokens in place and write to disk without
					// reconfiguring the api/channel.
					//
					// Await the save: OAuthAuth.doRefresh awaits this callback
					// before resolving the access token, so the rotated refresh
					// token is durable on disk before any further request — or
					// plugin update — can race against it. Without the await,
					// a BRAT update between rotation and flush left the disk
					// holding a server-invalidated token (forced re-login).
					//
					// Persisting the access token + expiry too lets a reload
					// within the access-token lifetime skip the refresh entirely,
					// so a restart/update no longer consumes the single-use
					// refresh token (the cause of the load-time 401 loop).
					this.settings.refreshToken = refreshToken;
					// Answered: the same save drops the pending token.
					this.settings.pendingRefreshToken = undefined;
					this.settings.accessToken = accessToken;
					this.settings.accessTokenExpiresAt = expiresAt;
					// Bind the cached token to the vault it was minted for, so a
					// later account swap can't resurrect a stale token.
					this.settings.accessTokenVaultId = this.settings.vaultId;
					rlog().info("auth", "Tokens rotated — persisting refresh + access");
					await this.savePluginData(this.syncEngine.getLastSync());
				},
				seed.token,
				seed.expiresAt,
				() => this.handleAuthInvalidated(),
				{
					initial: pendingFor(
						this.settings.pendingRefreshToken,
						this.settings.refreshToken,
					),
					save: async (next, refreshToken) => {
						// Not next to a login this provider does not own.
						if (this.settings.refreshToken !== refreshToken) return;
						this.settings.pendingRefreshToken = bindPending(next, refreshToken);
						// The keychain is enough: data.json grows with the vault, and
						// this runs before every refresh.
						if (storePendingRefresh(this.settings, this.secretStore)) return;
						// Not saveSettings, for the reason given above.
						await this.savePluginData(this.syncEngine.getLastSync());
					},
				},
				() => this.handleWrongAccount(),
			);
		}

		if (this.settings.apiKey) {
			return new ApiKeyAuth(this.settings.apiKey, this.settings.vaultId);
		}

		return null;
	}

	/** Drop every piece of state scoped to the OUTGOING vault and adopt `vaultId`.
	 *
	 *  The reset half of `switchVault`, split out because the auth paths reach a
	 *  vault change through a different door: they are mid-credential-swap, so
	 *  they must NOT re-enter the settings save or the sync gate that
	 *  `switchVault` drives — they do their own, later in the same call. What
	 *  they DO need is identical: the note-id map, its provenance, the cursors
	 *  and the index room, or the new vault inherits ids that mean nothing on it.
	 *
	 *  Six of nine vault-changing paths used to skip all of this. */
	async discardVaultScopedState(vaultId: string | null, remoteVaultName?: string): Promise<void> {
		// `remoteVaultName` is vault-scoped like everything else below, and it
		// was the one piece this method did not own. Six of the callers here
		// reach a vault change WITHOUT going through `switchVault` (the auth
		// paths, by design, per the note above), and `switchVault` was the only
		// place the name was ever written. So repointing an install through
		// OAuth or device-link moved the id and left the previous vault's name
		// behind, permanently: it looked like the name was set once and never
		// again.
		//
		// Only on an ACTUAL change. Three callers pass the current id as a
		// plain state reset (`settings.vaultId ?? null`), and wiping a correct
		// name on those would trade one wrong display for another.
		const vaultChanged = this.settings.vaultId !== vaultId;
		this.settings.vaultId = vaultId;
		if (vaultChanged) {
			this.settings.remoteVaultName = remoteVaultName;
			// Whatever was confirmed belonged to the OUTGOING vault.
			this.verifiedVaultNameFor = null;
		}
		// EngramApi keeps its OWN copy and stamps it on every request. Setting it
		// here rather than leaving it to a later `saveSettings` closes the window
		// where the awaited reset below runs while requests still carry the
		// OUTGOING vault's header.
		this.api.setVaultId(vaultId);
		// No vault, no sync: a server-side vault delete (`onVaultDeleted`) left
		// sync running, and the self-heal sweep would push every file, untracked
		// after the wipe below, with no vault to send it to. Only on a real
		// change: a plain reset of an unbound install is not a lost vault.
		if (vaultChanged && vaultId === null) {
			this.syncEngine.setSyncBlocked(true, "vault_cleared");
		}
		// A startup pass still waiting was for the outgoing vault's files.
		this.coldPassWaits = false;
		await this.syncEngine.resetForVaultChange();
		this.syncGateAcceptedFor = null;
		this.lastMapReconcileAt = 0;
		this.crdtWiring?.clearStrandHealAttempts();
	}

	/** Re-read the active vault's name from the server, correcting a stale one.
	 *  Resolves to the name now on screen, or null if there is nothing to show.
	 *
	 *  `remoteVaultName` is a cache of server state with no invalidation. It is
	 *  written by whichever caller happened to know the name, and the auth paths
	 *  deliberately do not — they carry an id only — so the cache can only ever
	 *  be wrong in the direction of "the vault you were on before". Two surfaces
	 *  render it (the Connection tab row, the Sync Center stat) and both used to
	 *  trust it forever. This is the invalidation, owned here because the
	 *  settings are.
	 *
	 *  Silent on failure: a vault name is cosmetic, and keeping the last known
	 *  one on an offline render beats putting an error where a name goes. */
	async resolveRemoteVaultName(): Promise<string | null> {
		const id = this.settings.vaultId;
		if (!id) return null;
		// Verify once per vault per session. Both callers run on every render of
		// their surface, so without this, flipping settings tabs issued a
		// listVaults round-trip per flip to re-confirm a string that had not
		// moved. The staleness this reintroduces is narrow: a rename performed
		// elsewhere while the plugin runs. The bug being fixed is caused by the
		// vault CHANGING, and `discardVaultScopedState` clears the marker for
		// exactly that.
		if (this.verifiedVaultNameFor === id) return this.settings.remoteVaultName ?? null;
		try {
			const current = (await this.api.listVaults()).find((v) => v.id === id);
			// The vault can change while that request is in flight (a device link
			// or account swap resolves mid-await), and writing then would stamp the
			// OUTGOING vault's name onto the incoming id — the same stale-name bug
			// this method exists to fix, just with a narrower window.
			if (this.settings.vaultId !== id) return this.settings.remoteVaultName ?? null;
			// Marked only on a SUCCESSFUL read, so an offline render retries on the
			// next one instead of caching a failure for the session.
			this.verifiedVaultNameFor = id;
			// Not found means deleted, or owned by a different account after a
			// sign-in swap. Leave the stale name rather than blanking the row: the
			// Change button is the recovery, and the picker labels that case.
			if (!current || current.name === this.settings.remoteVaultName) {
				return this.settings.remoteVaultName ?? null;
			}
			this.settings.remoteVaultName = current.name;
			// savePluginData, NOT saveSettings. saveSettings rebuilds the note
			// channel (setupNoteStream) and re-runs the sync gate, which can fire
			// doSyncWithFirstSyncCheck and put a modal on screen. This runs on
			// every Sync Center and Connection tab render, and a vault's display
			// name is cosmetic — correcting it must not drop the socket or
			// interrupt the user. Same reasoning as the vault picker's write path.
			await this.savePluginData(this.syncEngine.getLastSync());
			return current.name;
		} catch {
			return this.settings.remoteVaultName ?? null;
		}
	}

	async saveOAuthTokens(refreshToken: string, vaultId: string, userEmail: string): Promise<void> {
		// #283: mark the identity swap so an in-flight catch-up manifest fetch
		// straddling this call refuses its destructive delete-reconcile (a stale
		// snapshot from the old identity would trash live notes as server-deleted).
		this.syncEngine.bumpAuthGeneration();
		// Another account: deletes held for the previous one's vaults are not
		// ours to send any more.
		if (this.settings.userEmail && this.settings.userEmail !== userEmail) {
			this.syncEngine.dropHeldDeletes("account_changed");
		}
		// Before the first write: an answer landing during the awaits below would
		// put the old login's tokens over the new one.
		this.retireAuthProvider();
		this.settings.refreshToken = refreshToken;
		this.settings.pendingRefreshToken = undefined;
		this.settings.userEmail = userEmail;
		this.settings.authMethod = "oauth";
		// A device link or account swap moves us to a DIFFERENT vault, so the
		// note-id map, cursors and index room must all be reset — note_ids are
		// unique only WITHIN a vault. This used to be a raw assignment, so the
		// install kept the previous vault's identity state and proposed foreign
		// ids on the new one (#1409 review). Awaited before the settings save
		// below, which rebuilds the note channel.
		await this.discardVaultScopedState(vaultId);
		// Fresh login — discard any stale persisted access token so the next
		// request mints one against the new refresh token.
		this.settings.accessToken = undefined;
		this.settings.accessTokenExpiresAt = undefined;
		this.settings.accessTokenVaultId = undefined;

		// Wire the new auth provider onto this.api BEFORE saveSettings(). saveSettings()
		// rebuilds the note channel (setupNoteStream → connectChannel), which freezes
		// the channel's topic userId from this.api.getMe() at construction. If the
		// provider is still the OLD user's when that getMe() runs, the new channel is
		// minted as crdt:<oldUserId>:<newVaultId> while the socket later authenticates
		// with the NEW user's token → the backend rejects the join "unauthorized" and
		// live sync stays silently dead until a reload. (Unlike the e2e swap helper,
		// this path has no second setupNoteStream, so shouldReuseLiveStream can't
		// recover the doomed channel — see tests/main-stream-reuse.test.ts.)
		this.replaceAuthProvider(this.createAuthProvider());
		await this.commitAuthProviderSwap();
	}

	/** Swap the active backend (Cloud <-> self-hosted). A mode switch is a full
	 *  identity swap, exactly like an OAuth login or logout, so it follows the
	 *  same sequence those do rather than a hand-rolled subset:
	 *
	 *    1. bumpAuthGeneration FIRST (#283) — a catch-up manifest fetch already in
	 *       flight against the OLD backend must refuse its destructive
	 *       delete-reconcile, or notes live in the incoming backend get trashed as
	 *       "server-deleted" against the outgoing backend's stale snapshot.
	 *    2. swap the credential set (switchMode stashes outgoing, restores incoming).
	 *    3. REBUILD the auth provider from the restored credentials. Nulling it
	 *       without rebuilding leaves an OAuth backend with no credential source at
	 *       all until Obsidian is reloaded, while the UI still reads "Signed in".
	 *    4. commitAuthProviderSwap: wire the provider onto the api BEFORE
	 *       saveSettings rebuilds the note channel, then persist.
	 *
	 *  Returns false when already in the target mode. */
	async switchBackendMode(target: BackendMode): Promise<boolean> {
		// Drain any in-flight refresh BEFORE switchMode captures the outgoing
		// credential slot. The server may have already consumed the old token;
		// settling lets the rotation persist into settings so the stash holds
		// the LIVE token — stashing the consumed one would replay a dead token
		// on switch-back and trip reuse detection (revoking the whole family).
		if (this.authProvider instanceof OAuthAuth) await this.authProvider.settle();
		if (!switchMode(this.settings, target, ENGRAM_CLOUD_URL)) return false;
		// Now, not after the awaits below: a refresh started there would send the
		// outgoing backend's token to the incoming one.
		this.retireAuthProvider();

		// `BACKEND_SCOPED_FIELDS` includes `vaultId`, so `switchMode` just moved
		// us to a different vault on a different SERVER. Nothing here reset the
		// identity state, so the install carried the outgoing backend's note-id
		// map into the incoming one — and `setupNoteStream` below reconnected the
		// SAME index-room Y.Doc, advertising vault A's `filemeta_v0` entries into
		// vault B's room, which is verbatim what `resetIndexRoomForVault`'s own
		// docstring warns about (#1409 review).
		await this.discardVaultScopedState(this.settings.vaultId ?? null);
		this.syncEngine.bumpAuthGeneration();
		this.noteStream?.disconnect();
		this.replaceAuthProvider(this.createAuthProvider());
		await this.commitAuthProviderSwap();
		return true;
	}

	async clearOAuthTokens(): Promise<void> {
		// #283: same identity-swap guard as saveOAuthTokens — a logout swaps the
		// provider too, so a straddling manifest fetch must not delete-reconcile.
		this.syncEngine.bumpAuthGeneration();
		this.syncEngine.dropHeldDeletes("account_changed");
		// A sign-out must not leave the OTHER backend's credentials sitting in
		// data.json: that file replicates to every machine syncing .obsidian.
		this.settings.inactiveBackend = undefined;
		this.settings.refreshToken = undefined;
		this.settings.pendingRefreshToken = undefined;
		this.settings.userEmail = undefined;
		this.settings.authMethod = null;
		this.settings.accessToken = undefined;
		this.settings.accessTokenExpiresAt = undefined;
		this.settings.accessTokenVaultId = undefined;

		// Same ordering invariant as saveOAuthTokens (see the comment there):
		// swap the provider onto this.api BEFORE saveSettings() rebuilds the note
		// channel, or the rebuild freezes the OUTGOING OAuth user's id into the
		// topic while the socket authenticates with the apiKey identity → the
		// backend rejects the join "unauthorized" and live sync stays dead until
		// a reload.
		this.replaceAuthProvider(
			this.settings.apiKey
				? new ApiKeyAuth(this.settings.apiKey, this.settings.vaultId)
				: null,
		);
		await this.commitAuthProviderSwap();
	}

	/** Reveal the search sidebar, creating its leaf on first use. Shared by the
	 *  palette command and the ribbon icon (previously byte-identical copies). */
	private async revealSearchSidebar(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(SEARCH_VIEW_TYPE);
		if (existing[0]) {
			void this.app.workspace.revealLeaf(existing[0]);
			return;
		}
		const leaf = this.app.workspace.getRightLeaf(false);
		if (leaf) {
			await leaf.setViewState({ type: SEARCH_VIEW_TYPE, active: true });
			void this.app.workspace.revealLeaf(leaf);
		}
	}

	/** Retire the outgoing provider before any swap replaces it. Two live
	 *  OAuthAuth instances refreshing the same rotating token chain fork it,
	 *  and the server's reuse detection revokes the whole family — which is
	 *  what killed a prod first-sync mid-flight on 2026-08-12. Disposal also
	 *  keeps a refresh already in flight on the OLD instance from persisting
	 *  its (forked) result over the NEW instance's tokens on disk. */
	private retireAuthProvider(): void {
		if (this.authProvider instanceof OAuthAuth && !this.authProvider.isDisposed()) {
			this.authProvider.dispose();
		}
	}

	/** The ONLY way to overwrite this.authProvider: retire the outgoing
	 *  instance, then assign. A raw assignment that skips retirement is how
	 *  the two-live-refresher fork silently returns — route every new swap
	 *  path through here. (auth-state.ts's resetAuthProvider closure disposes
	 *  on its own because it types the plugin structurally.) */
	private replaceAuthProvider(next: AuthProvider | null): void {
		this.retireAuthProvider();
		this.authProvider = next;
	}

	/** Shared tail of saveOAuthTokens/clearOAuthTokens: wire the (already
	 *  swapped) provider onto the api BEFORE saveSettings() rebuilds the note
	 *  channel — the rebuild freezes the channel topic's userId from
	 *  api.getMe() at construction, so a stale provider mints a doomed
	 *  crdt:<oldUser>:<vault> topic the backend rejects "unauthorized" and
	 *  live sync stays dead until reload. Then persist and hand the provider
	 *  to the live stream. */
	private async commitAuthProviderSwap(): Promise<void> {
		// Unconditional: wiring null on sign-out matters as much as wiring the
		// new provider — a skipped rewire leaves the api holding the previous
		// (now disposed) instance, and every later call throws "OAuthAuth
		// disposed" instead of running unauthenticated.
		this.api.setAuthProvider(this.authProvider);

		await this.saveSettings();

		if (this.authProvider && this.noteStream) {
			this.noteStream.setAuthProvider(this.authProvider);
			this.noteStream.setAuthProbe(() => this.api.getMe());
		}
	}

	setupNoteStream(): void {
		// Short-circuit when a live stream already matches the current connection
		// identity (backend + account + vault). saveSettings() calls this on EVERY
		// settings write — a search-mode toggle or an OAuth refresh-token rotation
		// would otherwise tear down and rebuild a healthy socket + CRDT stack. That
		// reconnect churn raced note reconciliation and clobbered live docs (empty
		// flush on a transient disconnect). Only rebuild when the identity changes.
		const connectionKey = channelConnectionKey(this.settings);
		if (
			shouldReuseLiveStream(
				this.noteStream !== null,
				this.everConnected,
				connectionKey,
				this.liveChannelKey,
			)
		) {
			return;
		}
		this.liveChannelKey = connectionKey;
		// A rejection recorded on the old stream says nothing about the new one.
		this.syncEngine.setCrdtJoinRejected(null);
		// A genuinely new stream is about to be built below — the "ever
		// connected" flag is per-stream, not per-plugin-lifetime.
		this.everConnected = false;

		// Tear down any existing CRDT instances before disconnecting the channel.
		// Without this, repeated calls (settings save / reconnect) leak Y.Doc and
		// IndexeddbPersistence listeners — each overwrites the references but the
		// old objects stay alive with their observers still firing.
		// Provider model: tear the persistent CRDT stack down ONLY on a real identity
		// change (vault/account/backend switch). A plain transport reconnect (same
		// identity) KEEPS the manager + Y.Docs — only the socket below is rebuilt.
		// Destroying the stack on every reconnect was the wedge: it forced a full
		// re-push that doubled the lineage server-side, and no LRU/doc-level fix
		// could survive the whole manager being nuked.
		if (connectionKey !== this.crdtStackKey) {
			setLiveBindingCoordinator(null);
			// Sync content capture (see onunload) makes destroy-then-destroyAll safe
			// without an await here (setupNoteStream is synchronous).
			void this.crdtLiveViews?.destroy();
			this.crdtLiveViews = null;
			this.crdtWiring?.dispose();
			this.crdtWiring = null;
			void this.crdtManager?.destroyAll();
			this.crdtManager = null;
			this.crdtEnrollment?.resetAll();
			this.crdtEnrollment = null;
			this.crdtStackKey = null;
			// Clear the SyncEngine references explicitly (setConnected(false) is
			// transition-gated and can no-op under offline retention), so a destroyed
			// manager never outlives its session as a zombie.
			this.syncEngine.setCrdtPorts({ manager: null, enrollment: null });
			this.crdtRefused = false;
		}

		// Disconnect existing channel + invalidate any in-flight connectChannel()
		// (its async getMe() may still be pending) so it can't spawn a zombie.
		this.crdtOpQueue?.onLeft();
		this.syncEngine.folderOps.onSyncStatus(false);
		this.noteStream?.disconnect();
		this.noteStream = null;
		this.channelEpoch++;

		// Keep the remote logger's client context current. vaultId can change on a
		// vault switch or first-run registration after onload, so refresh it here;
		// setupNoteStream fires on every settings save, reconnect, or vault switch.
		rlog().setClientContext(this.deviceId, this.settings.vaultId);

		const hasAuth = this.settings.apiKey || this.settings.refreshToken;
		if (!this.settings.apiUrl || !hasAuth) {
			this.liveConnected = false;
			this.updateStatusBar(this.syncEngine.getStatus());
			return;
		}

		this.connectChannel();
	}

	/** The note_ids of every note the user can see: markdown leaves in any
	 *  view mode (reading-only leaves have no CM editor, so no live binding),
	 *  canvas leaves (never bound), and live bindings outside any markdown leaf
	 *  (a canvas file-node embed, a hover editor). Input to
	 *  `SyncEngine.reopenRoomsOnRejoin`, the one owner of which rooms survive a
	 *  rejoin (#658). */
	private openCrdtNoteIds(): string[] {
		const paths = new Set<string>(this.crdtLiveViews?.boundPaths() ?? []);
		for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView)) continue;
			const file = view.file;
			if (file instanceof TFile && file.extension === "md") paths.add(file.path);
		}
		for (const path of this.openCanvasPaths()) paths.add(path);
		return [...paths].filter(isVaultPath).map((path) => this.noteIdToOpen(path));
	}

	/** Cold-start reconcile: diff on-disk content into the CRDT
	 *  doc for any markdown file that changed while the app was closed
	 *  (external editor, another sync app, OS). Runs after readiness is
	 *  set so the resulting applyLocalEdit fires normally through the CRDT
	 *  route. Only runs when registered and the sync gate is open so that
	 *  content is never transmitted before the user picks a direction.
	 *  Storm gate: we only reconcile ACTUALLY-drifted notes (a baseline
	 *  exists AND disk differs). A fresh note (no baseline) is uploaded by
	 *  the bounded REST fullSync — the backend bind/3 then seeds CRDT from
	 *  its content — and an in-sync note is already converged, so neither
	 *  opens a Y.Doc here. That keeps cold start from minting a doc per
	 *  markdown file on every connect (the reconnect-storm amplifier).
	 *
	 *  The docs come with the channel setup, which can still wait for a reply when
	 *  the startup gets here: then the pass runs once they exist (#845). */
	private async reconcileColdNotes(): Promise<void> {
		const crdt = this.crdtManager;
		this.coldPassWaits = !crdt;
		if (!crdt) {
			rlog().info("crdt", "startup pass waits for the docs");
			return;
		}
		const failed = (file: TFile) => (e: unknown) =>
			rlog().warn(
				"crdt",
				`reconcileColdStart: failed for ${noteRef(file.path)}: ${errMsg(e, file.path)}`,
			);
		const folds: Promise<void>[] = [];
		const check = async (file: TFile): Promise<void> => {
			const diskContent = await this.app.vault.cachedRead(file);
			// Another vault or account meanwhile: not its files to look at.
			if (this.crdtManager !== crdt) return;
			// Resolve-or-mint the note_id up front — reconcileColdStart (Task 6)
			// routes every CRDT call by id, not path.
			const noteId = this.syncEngine.startupNoteOf(file);
			if (noteId === null) return;
			// Cheap drift gate BEFORE opening any Y.Doc.
			if (!this.syncEngine.needsColdReconcile(file.path, diskContent)) return;
			// Never uploaded: the sweep creates it, like a fresh note.
			if (this.syncEngine.awaitsUpload(file.path)) return;
			// Its first load was cut off: keep both texts, do not diff.
			if (this.syncEngine.isLoadUndecided(noteId)) {
				folds.push(this.syncEngine.settleUndecided(noteId).then(() => {}, failed(file)));
				return;
			}
			folds.push(
				reconcileColdStart(
					{
						path: file.path,
						noteId,
						diskContent,
					},
					{
						applyLocalEdit: (id, content) =>
							this.syncEngine.foldColdEdit(file, id, content),
						getText: crdt.getText.bind(crdt),
						projectedText: crdt.projectedText.bind(crdt),
						// STEP1 only for a live-bound (open) note. A drifted-but-idle
						// note propagates its captured edit via the room-free /updates
						// send (applyLocalEdit → manager.onUpdate) — no enrollment storm.
						enroll: (id) => {
							if (this.crdtLiveViews?.isBound(file.path)) {
								this.crdtEnrollment?.enroll(id, "drift");
							}
						},
					},
					() => {
						rlog().warn(
							"crdt",
							`reconcileColdStart: Y.Doc corrupted for ${noteRef(file.path)} — falling back to disk content`,
						);
						new Notice(
							t(
								'Engram Sync: sync state for "{name}" was unreadable — using the on-disk copy.',
								{ name: file.path.split("/").pop() ?? file.path },
							),
							8000,
						);
					},
				).catch(failed(file)),
			);
		};
		// A few reads at a time: an open note's own read must not wait behind a
		// whole vault's. The server's text would come in first, and the file's
		// edit then be diffed against it.
		const files = this.coldReconcileFiles().values();
		const reader = async () => {
			for (const file of files) {
				if (this.crdtManager !== crdt) return;
				await check(file).catch(failed(file));
			}
		};
		await Promise.all(Array.from({ length: COLD_READS }, reader));
		await Promise.all(folds);
	}

	private coldPassWaits = false;

	/** The notes cold-start reconcile walks: vault markdown only. The loop
	 *  resolve-or-mints per file and getOrMint throws on a non-vault path, so
	 *  one such entry would skip every later note's reconcile. */
	private coldReconcileFiles(): TFile[] {
		return this.app.vault.getMarkdownFiles().filter((f) => isVaultPath(f.path));
	}

	/** Paths of the canvas files open in a leaf. */
	private openCanvasPaths(): string[] {
		const paths: string[] = [];
		for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
			const file = (leaf.view as { file?: unknown }).file;
			if (file instanceof TFile) paths.push(file.path);
		}
		return paths;
	}

	/**
	 * Reconcile the id-map, re-arm CRDT enrollments, and run the socket catch-up
	 * on a crdt: topic (re)join. Invoked ONLY from channel.onCrdtJoined, i.e. after
	 * the crdt: join is server-acked (crdtJoined=true), so catchupViaSeqReplay's
	 * crdt_catchup_since sendRequest is guaranteed past the join gate. Wiring the
	 * catch-up to the sync-topic onStatusChange (which acks first) let the
	 * sendRequest reject with "crdt topic not joined" and silently drop with no
	 * retry, the deaf-note class:
	 * idle notes and notes another device created during the disconnect never
	 * converged. CRDT socket only, no REST fallback.
	 */
	/** While the server refuses the crdt: topic, notes sync by file: the server's
	 *  text arrives in full with each change, edits wait on disk, and an open
	 *  editor is plain Obsidian. A doc could not keep up (a change it missed only
	 *  comes over that topic), and its older text would end up in the file. Not for
	 *  a dropped or a not yet made connection: then the docs hold the edits. */
	private setCrdtRefused(refused: boolean): void {
		if (this.crdtRefused === refused) return;
		this.crdtRefused = refused;
		this.syncEngine.setCrdtPorts({ manager: refused ? null : this.crdtManager });
		setLiveBindingCoordinator(refused ? null : this.crdtLiveViews);
		this.crdtLiveViews?.pokeEditors();
	}

	private async onCrdtTopicJoined(): Promise<void> {
		// A join finally succeeded, so the plan-reason toasts are re-armed: if the
		// backend starts refusing us again later, that is new information and the
		// user should hear about it (#455).
		this.planJoinNoticeShown.clear();
		// Repair a stale noteIdMap from the server manifest BEFORE re-enrolling and
		// catch-up: live pull and catch-up resolve the disk path via
		// noteIdMap.pathForId, and after the id-keying cutover a cursor-bearing
		// device never re-ran bootstrap(), so its map stayed stale and inbound
		// frames stranded ("no known path"). Throttled: a reconnect storm must not
		// fire a manifest fetch per reconnect (the 2026-07-09 pool-exhaustion class,
		// see lastMapReconcileAt). Stamp the timestamp BEFORE the await so a burst
		// arriving faster than one round-trip sees the throttle already engaged.
		const now = Date.now();
		if (now - this.lastMapReconcileAt > EngramSyncPlugin.RECONCILE_THROTTLE_MS) {
			this.lastMapReconcileAt = now;
			try {
				const n = await this.syncEngine.reconcileNoteIdMapFromManifest();
				if (n > 0) {
					rlog().info("crdt", `noteIdMap reconciled from manifest: ${n} notes`);
				}
			} catch (e) {
				rlog().warn(
					"crdt",
					`noteIdMap manifest reconcile failed (live pull may strand until next sync): ${errMsg(e)}`,
				);
			}
		}
		// Which rooms survive the rejoin was settled BEFORE the providers
		// reconnected (`reopenRoomsOnRejoin` in the crdt-joined handler), so each
		// open note sent one STEP1. Re-enrolling here sent a second (#658).
		//
		// A reconnect just reconciled the noteIdMap above, so any note_id stranded by
		// map drift deserves fresh retry attempts against the now-current map, not a
		// counter left over from before the drift was fixed.
		this.crdtWiring?.clearStrandHealAttempts();
		// A note edited while the socket was down and then switched away from has
		// no leaf, so the rejoin does not keep its room. Its refused edit was
		// recorded in the durable queue (`recordUndeliveredCrdtEdit`), and the
		// queue flush below delivers it — room-free, since nobody has it open.
		// Re-enrolling it here instead cost a server room per held note (#516).
		// Sole convergence path on (re)connect: replay the seq-ordered op-log from
		// our persisted cursor. Every op missed while away is delivered IN ORDER
		// with FULL content, so it can't pend the way the old state-vector delta
		// could (deaf-note, e2e test_85). Discovery rides the same feed: a note
		// another device created during the disconnect arrives as an op and
		// materializes. Never throws into the caller; a socket-drop mid-replay is
		// logged and resumed from the persisted cursor on the next join.
		try {
			await this.syncEngine.catchupViaSeqReplay();
		} catch (e) {
			rlog().warn("crdt", `socket seq-replay on reconnect failed: ${errMsg(e)}`);
		}
		// Edits the load gate held while the server state was unreachable.
		this.syncEngine.retryHeldLocalEdits();
		// Drain the durable queue now that the crdt topic is LIVE (Phase E3):
		// the socket is the ONLY delivery path for queued crdt edits, and the
		// drain deliberately skips them while the topic is down — without this
		// kick, an edit captured during the pre-join window (e.g. held behind
		// its create-ack) waits for the next periodic flush (~20s+), which
		// stalled e2e test_82's push past the assert window (CI 29945060029).
		// The old REST /updates fallback delivered regardless of topic state,
		// masking the missing kick.
		void this.syncEngine.flushQueue();
		// Self-heal: push anything the server still lacks (a create the op queue
		// dropped, an attachment parked past its retry cap). Before this, only
		// startup or a manual sync ever re-picked an untracked file, so a first
		// sync that lost creates mid-flap stayed partial forever (2026-10-09).
		// Gated inside on the sync gate and on any sync already running.
		await this.syncEngine.runSelfHealSweep("join");
	}

	private missingStorageShown = false;

	private stopForMissingStorage(): void {
		this.syncEngine.setLocalStoreMissing();
		if (this.missingStorageShown) return;
		this.missingStorageShown = true;
		rlog().anomaly("crdt", "indexeddb_missing");
		new Notice(planLoadErrorMessage(true, new PreviewUnavailableError("no_local_store")), 0);
	}

	/** Attempt to connect the WebSocket channel with retry on getMe() failure. */
	private connectChannel(attempt = 0, epoch = this.channelEpoch): void {
		rlog().info(
			"channel",
			`connectChannel(attempt=${attempt}) — apiKeyLen=${this.settings.apiKey?.length ?? 0} refreshTokenLen=${this.settings.refreshToken?.length ?? 0} hasAuthProvider=${this.authProvider !== null} authProviderType=${this.authProvider?.constructor.name ?? "none"} vaultId=${this.settings.vaultId ?? "null"}`,
		);

		// Names the step that failed: everything below lands in one catch, and
		// blaming getMe() for a missing `indexedDB` hid the cause of #799.
		let step = "getMe()";
		this.api
			.getMe()
			.then(async (user) => {
				step = "channel setup";
				// A newer setupNoteStream() superseded this connect while getMe()
				// was in flight — abort so we don't create an orphan channel.
				if (epoch !== this.channelEpoch) {
					rlog().info("channel", "connectChannel aborted — superseded by newer setup");
					return;
				}
				// Identity guard: the topic userId is frozen from this getMe() id at
				// construction while the socket later authenticates with
				// this.authProvider's token. If the provider is still a PRIOR
				// identity's when getMe() resolves (an OAuth rebind that mutated
				// settings before the provider caught up, incl. a rebind BACK to a
				// previously-used account where the email-based channelConnectionKey
				// coincides), building now would mint crdt:<wrongUserId>:<vaultId> and
				// the backend rejects the join "unauthorized". Retry (epoch-guarded,
				// capped backoff) until the provider catches up or a newer
				// setupNoteStream() supersedes. Never adopt a channel whose
				// authenticated identity disagrees with the one we intend to connect
				// as. See channelIdentityMatches.
				if (!channelIdentityMatches(this.settings.userEmail, user.email)) {
					rlog().warn(
						"channel",
						// No addresses: an email is PII and nothing downstream scrubs it.
						"connectChannel identity mismatch: getMe() differs from the configured account; provider not yet swapped, retrying",
					);
					if (epoch === this.channelEpoch) {
						window.setTimeout(
							() => this.connectChannel(attempt + 1, epoch),
							connectRetryDelayMs(attempt),
						);
					}
					return;
				}
				const locale = localeToReport(user.locale, obsidianLocale(), this.localeReported);
				if (locale) {
					this.localeReported = true;
					this.api
						.setLocale(locale)
						.catch((e: unknown) =>
							rlog().warn("channel", `locale report failed: ${errMsg(e)}`),
						);
				}
				const channel = new NoteChannel(
					this.settings.apiUrl,
					this.settings.apiKey,
					user.id,
					this.settings.vaultId,
					this.deviceId,
				);
				channel.setAuthProbe(() => this.api.getMe());
				channel.onHandshakeRefused = () => void checkServerTooOldForSocket(this.api);
				channel.currentVaultId = () => this.settings.vaultId ?? null;

				channel.onEvent = (event) => {
					// Never awaited (frames keep arriving), but never silent: a
					// rejected event used to vanish here, so a failed apply left no
					// trace at all (0.106.0 staging matrix row 12).
					this.syncEngine.handleStreamEvent(event).catch((e: unknown) => {
						rlog().warn(
							"ws",
							`Stream event failed: ${event.event_type} ${event.kind ?? "note"} ${noteRef(event.path)}: ${errMsg(e, event.path)}`,
						);
					});
				};

				channel.onStatusChange = (connected) => {
					this.liveConnected = connected;
					// Folder-op age counts only time the sync channel is joined.
					this.syncEngine.folderOps.onSyncStatus(connected);
					if (connected) this.everConnected = true;
					if (!connected) {
						// A dropped channel is the earliest wedge signal: any HTTP
						// request in flight on a now-half-open pooled connection would
						// otherwise hang to its full deadline (issue #244 follow-up).
						// Probe /health on a fresh connection and fail the wedged ones
						// now so pull/push recovery runs in seconds.
						void this.api.failWedgedRequests();
					}
					this.updateStatusBar(this.syncEngine.getStatus());
					if (connected) {
						// Forget confirmed-note-id status: across a (re)connect the
						// server's view may have diverged (another device deleted/renamed
						// a note, or the backing store was reset). A stale "confirmed"
						// entry routes a note's first write to CRDT, which the server
						// silently drops for a note it has no row for. Clearing biases the
						// next write back to durable REST; the crdt-join catch-up re-
						// confirms whatever changed.
						this.syncEngine.clearConfirmedNoteIds();
						// The noteIdMap reconcile, CRDT re-enrollment, and socket catch-up
						// do NOT run here. This is the SYNC-topic ack, which fires BEFORE
						// the crdt: topic join sets crdtJoined=true. Running catch-up now
						// makes catchupViaSeqReplay's crdt_catchup_since sendRequest reject
						// with "crdt topic not joined" and silently drop, the deaf-note
						// reconnect race. They run
						// from channel.onCrdtJoined (onCrdtTopicJoined) instead, which fires
						// only after the crdt: join is server-acked.
					} else {
						// The docs stay wired, whether or not this session ever joined. Y.Doc +
						// IndexedDB are offline-native: edits accumulate there and the next
						// STEP1/STEP2 handshake delivers them. channel.send() drops frames on
						// the closed socket (readyState guard in channel.ts), the OPS survive.
						rlog().info(
							"crdt",
							"Disconnected: edits wait in the docs for the next join",
						);
						// Always invalidate synced marks on disconnect: a mark means
						// "doc reflected server state at some past connection" — a
						// disconnect invalidates that because another device may have
						// written content while offline. T1's gate then declines
						// empty-doc seeds offline (correct: the edit waits),
						// and re-establishes marks when a non-empty STEP2 arrives
						// after reconnect.
						this.crdtManager?.clearSynced();
						// Provider model: mark every resident provider offline so local edits
						// buffer (flushed via syncStep1 on the next setConnected(true)) and
						// no frame is written to a dead socket.
						this.crdtManager?.setConnected(false);
						// The index room too. `connect()` fires syncStep1 on the
						// false->true edge, so a room left marked connected across a
						// drop never re-handshakes on rejoin — the write-only bug,
						// deferred to the first disconnect instead of fixed.
						this.indexRoom.setConnected(false);
						// Held ops must not spend their attempts or TTL against a dead
						// socket (2026-10-09: a minute of outage dropped a first sync).
						this.crdtOpQueue?.onLeft();
					}
				};

				// Told directly: no need to check the vault list, which another
				// server node may still have cached.
				channel.onVaultDeleted = () => {
					const gone = channel.getVaultId();
					if (!gone) return;
					// Dropped on the server's word alone. An unlisted vault may be one
					// this login lost access to: its deletes stay held for 7 days.
					this.syncEngine.dropHeldDeletes("vault_deleted", gone);
					void this.unlinkDeletedVault(gone);
				};

				// A device that was offline during the delete learns it here.
				channel.onVaultRefused = () => {
					if (epoch === this.channelEpoch) void this.unlinkVaultIfGone();
				};

				channel.onFoldersChanged = (batch) => {
					this.syncEngine.resyncFolders(batch).catch((e) => {
						rlog().warn("pull", `Live folder resync failed: ${errMsg(e)}`);
					});
				};

				channel.onPlanState = (raw) => {
					const parsed = parsePlanState(raw, Date.now());
					// Defer off the channel's synchronous message-handler tick:
					// applyPlanState can persist + re-sync, and must never run
					// re-entrantly inside the WebSocket onmessage that delivered it.
					if (parsed) queueMicrotask(() => this.syncEngine.applyPlanState(parsed));
				};

				// Epoch-guarded: a superseded channel's late join reply must not
				// re-enable a feature the backend-switch reset turned off.
				channel.onServerFeatures = (f) => {
					if (epoch !== this.channelEpoch) return;
					this.api.setRawAttachmentUpload(f.rawAttachmentUpload);
					this.api.setRawAttachmentDownload(f.rawAttachmentDownload);
					this.api.setAttachmentBatchDelete(f.attachmentBatchDeleteOrigin);
					this.api.setAttachmentHashMatch(f.attachmentHashMatch);
					this.api.setAttachmentBaseHash(f.attachmentBaseHash);
					this.api.setDirectAttachments(f.directAttachments);
					this.api.setAttachmentFormats(f.attachmentFormats);
					this.api.setChunkedAttachmentUpload(f.chunkedAttachmentUpload);
					void this.syncEngine.setFolderOpsEnabled(f.folderOps);
					// Once per join, not per push: gates room-free diffs.
					void this.api.learnServerVersion();
				};

				// Engram#2523 S4: folder ids on note creates, folder_changed inbound.
				channel.onCreated = (p, id) => this.syncEngine.claimNote(p, id);
				channel.onIndexV1 = (on) => this.syncEngine.setIndexV1(on);
				channel.onCreateFolderId = (p, id) => this.syncEngine.learnFolderOf(p, id);
				channel.onCreateFolders = (rows) => this.syncEngine.learnFolderChain(rows);
				channel.onFolderChanged = (c) => void this.syncEngine.onFolderChanged(c);

				this.noteStream = channel;
				this.indexChannel = channel;
				// Every create / edit message carries the file's own stat times.
				channel.setFileTimes((docId, path, live) => {
					const p = path ?? this.noteIdMap.pathForId(docId);
					const file = p ? this.app.vault.getFileByPath(p) : null;
					const isLiveBound = p ? (this.crdtLiveViews?.isBound(p) ?? false) : false;
					return live ? liveEditTimes(file, isLiveBound) : fileTimes(file);
				});
				if (this.authProvider) {
					// setAuthProbe already wired above at construction (same channel
					// object, same closure), so re-wiring it here would be a no-op.
					this.noteStream.setAuthProvider(this.authProvider);
				}

				// Plan B1 Task 6: wire the socket-native create/delete/catchup senders
				// into the engine. Harmless to wire unconditionally — each sender is
				// only consulted once the engine's own crdt manager is set (vaultId
				// bound), so this is a no-op on a legacy/non-CRDT connection.
				this.syncEngine.setCrdtPorts({
					create: (...args) => channel.crdtCreate(...args),
					// Direct AWAITED delete for handleRename's ordered tombstone->
					// resurrect relocation (the durable-queue delete is still wired
					// below for the non-rename / offline paths). Delete (and durable
					// create genesis) otherwise route through the plugin-lifetime
					// crdtOpQueue, wired once in onload, not per-channel here.
					delete: (id) => channel.crdtDeleteAcked(id),
					// Single-path convergence: seq-ordered op-log replayed over the
					// socket. Vault-mismatch guard (#314) + composite-cursor
					// forwarding (#312), extracted to a tested helper so a dropped
					// arg can't silently make the fix inert (TS bivariance accepts a
					// shorter closure).
					catchupSince: makeCrdtCatchupSender(channel, () => this.settings.vaultId),
					// Room-free full-state read for a diverged COLD note (#1409).
					// Same vault guard as catchupSince: a stale channel would
					// answer out of the WRONG vault's rows (#314).
					docState: (id, gen, adopt) => {
						if (channel.getVaultId() !== this.settings.vaultId) {
							throw new Error("crdt_doc_state: channel vault mismatch");
						}
						return channel.crdtDocState(id, gen, adopt);
					},
					// Room-free delivery of a queued edit for an IDLE note (#1493).
					// Same vault guard, and it matters MORE here than on the read:
					// a stale channel would apply this device's ops into the WRONG
					// vault's note, which is a write, not a wasted fetch.
					docUpdate: (id, b64, updateId, gen) => {
						if (channel.getVaultId() !== this.settings.vaultId) {
							throw new Error("crdt_doc_update: channel vault mismatch");
						}
						return channel.crdtDocUpdate(id, b64, updateId, gen);
					},
					docUpdateDiffs: () => this.api.refusesUnappliableDocUpdate(),
					// #1409: release the server's room as soon as this device is
					// done with the note, instead of leaving it to the 5-minute
					// idle drain. Same vault guard as the two above — releasing
					// against a stale channel would drop ANOTHER vault's room.
					release: (id) => {
						if (channel.getVaultId() !== this.settings.vaultId) return;
						channel.crdtRelease(id);
					},
					// Same vault guard: a folder op is a write.
					folderOp: (op) =>
						channel.getVaultId() === this.settings.vaultId
							? channel.folderOp(op)
							: Promise.resolve({ kind: "held" }),
				});

				// Wire CRDT transport through this channel.
				// Only wire when vaultId is known: the crdt: topic is keyed by
				// vaultId, and doc_id is the note's bare note_id, matching the
				// backend's note_id resolution. Without a vaultId the crdt:
				// topic join is silently a no-op, and CRDT updates go
				// nowhere, so this.crdt must stay null: note edits then wait on disk.
				//
				// The docs are wired here, before any join (an offline start needs them),
				// and unwired while the server refuses the topic (`setCrdtRefused`).
				if (this.settings.vaultId) {
					const dbPrefix = this.settings.vaultId;
					// The note docs live in IndexedDB. iOS Lockdown Mode removes the
					// global from every web view, and no retry in this session brings
					// it back: say so instead of looping (#799).
					if (typeof indexedDB === "undefined") {
						this.stopForMissingStorage();
						return;
					}
					// One-time schema upgrade: wipe v1 CRDT stores if needed.
					if (typeof indexedDB.databases === "function") {
						await ensureDocSchema(dbPrefix, window.localStorage, {
							list: () => indexedDB.databases(),
							drop: (name) =>
								new Promise<void>((resolve) => {
									const req = indexedDB.deleteDatabase(name);
									req.onsuccess = req.onerror = req.onblocked = () => resolve();
								}),
						});
					} else {
						rlog().warn(
							"crdt",
							"indexedDB.databases() not available — skipping v1 schema wipe",
						);
					}
					// Re-check epoch after the async wipe — a superseding setupNoteStream
					// during a long schema wipe must not be overwritten by this stale continuation.
					if (epoch !== this.channelEpoch) {
						rlog().info(
							"channel",
							"connectChannel aborted after ensureDocSchema — superseded by newer setup",
						);
						return;
					}
					// The CRDT stack projects every note's frontmatter through the wasm
					// core's canonical serializer (the backend's, byte for byte), so it
					// starts only once the core has loaded, failed or passed its deadline
					// (then the codec keeps its JS render). Usually milliseconds. The socket
					// connects after the handlers below are set, so no join is missed.
					if (!this.crdtWiring && !wasmCore()) {
						await whenWasmCore();
						if (epoch !== this.channelEpoch) {
							rlog().info("channel", "connectChannel aborted after wasm core load");
							return;
						}
					}
					// Task 6 (note_id-keyed CRDT): the CrdtManager/CrdtChannel/CrdtEnrollment
					// trio and their id->path resolving callbacks (plus the strand-heal
					// self-heal and the onCrdtMessage/onCrdtDocReady handlers) live in
					// createCrdtWiring — see src/crdt/wiring.ts. Everything below (the
					// Obsidian-bound CrdtLiveViews and the onCrdtJoined/JoinError control-
					// plane) stays here because it touches plugin lifecycle, not keying.
					// Provider model: the persistent CRDT stack (manager + wiring +
					// liveViews + Y.Docs) is built ONCE per identity and OUTLIVES the
					// socket. A reconnect rebuilds only the transport (a fresh
					// NoteChannel, below) and re-points it at this surviving wiring — the
					// Y.Docs are NEVER destroyed, so reconnect is a clean syncStep1 diff,
					// not a full re-push that doubles the lineage (the "one breaks, all
					// break" wedge). `sendCrdt` reads `this.noteStream` (assigned just
					// above) at call time so a swapped socket is transparent.
					if (!this.crdtWiring) {
						const wiring = createCrdtWiring({
							// #658: notes with edits past the server-acked mark survive an
							// unloaded doc and a restart.
							resendStore: {
								load: (key): unknown => this.app.loadLocalStorage(key),
								save: (key, value) => this.app.saveLocalStorage(key, value),
							},
							ackScope: () =>
								ackScopeFor(this.settings.apiUrl, this.settings.vaultId),
							noteIdMap: this.noteIdMap,
							syncEngine: this.syncEngine,
							onDirtyMerge: (noteId) =>
								rlog().warn(
									"crdt",
									`LCA merge conflict for ${noteId}: keeping both (conflict copy)`,
								),
							// `?? false`: a null socket (mid-reconnect) must read as REFUSED so
							// the edit is recorded in the durable queue and delivered on
							// rejoin — never silently dropped as if sent.
							sendCrdt: (docId, frame, gen, onStored) =>
								this.noteStream?.sendCrdt(docId, frame, gen, onStored) ?? false,
							// Lineage recovery's rebase (a write): same vault guard as
							// docUpdate, read off the CURRENT socket.
							crdtRebase: (docId, gen, b64) => {
								const stream = this.noteStream;
								if (!stream || stream.getVaultId() !== this.settings.vaultId) {
									return Promise.reject(
										new Error("crdt_rebase: no channel for this vault"),
									);
								}
								return stream.crdtRebase(docId, gen, b64);
							},
							onLineageReset: (path) => this.crdtLiveViews?.rebindPath(path),
							// crdtLiveViews is constructed just below; read the field at call
							// time, never capture a value.
							isBound: (path) => this.crdtLiveViews?.isBound(path) ?? false,
							boundPaths: () => this.crdtLiveViews?.boundPaths() ?? [],
							// Fix wave 6: nudge Obsidian's save pipeline after a remote merge
							// paints into an unfocused bound editor (CI doesn't flush it).
							onBoundUpdate: (path) =>
								this.crdtLiveViews?.requestSaveForBoundPath(path),
							// Lets the flush path tell "the editor already shows this" from
							// "the editor is about to write a stale copy over it" (#483).
							// Gate live crdt_msg on the note's create-ack. hasServerNote
							// (crdtHead-backed) survives reconnect; confirmedNoteIds does not.
							canSendLive: (id) => this.syncEngine.hasServerNote(id),
						});
						this.crdtWiring = wiring;
						this.crdtManager = wiring.manager;
						this.crdtEnrollment = wiring.enrollment;
						// Now, not at the first join: an offline start has edits to keep as
						// well. Until a join they wait in the docs, as after a disconnect.
						// Without it the engine could not see an edit that is only in the
						// file, and an opened note's old text was saved over it.
						this.syncEngine.setCrdtPorts({
							manager: this.crdtManager,
							enrollment: this.crdtEnrollment,
						});
						this.crdtLiveViews = new CrdtLiveViews({
							app: this.app,
							manager: this.crdtManager,
							enrollment: this.crdtEnrollment,
							// Resolve-or-mint: the editor binding needs a note_id immediately
							// on open, even for a brand-new never-pushed note.
							resolveId: (path) => this.noteIdToOpen(path),
							resolveExistingId: (path) => this.noteIdMap.get(path),
							pathForId: (id) => this.noteIdMap.pathForId(id),
							// Refused: the editor let go of the doc but stays open, and
							// Obsidian saves it.
							flushToDisk: async (path, content) => {
								if (!this.crdtRefused)
									await this.syncEngine.flushReleased(path, content);
							},
							isLoadUndecided: (id) => this.syncEngine.isLoadUndecided(id),
							holdsUnrecorded: (id, shown) =>
								this.syncEngine.holdsUnrecorded(id, shown),
							openUndecided: (id, editor) =>
								this.syncEngine.openUndecided(id, editor),
							keepFileEdit: (id, view) => this.syncEngine.keepFileEdit(id, view),
							editorSettled: (id, view, left) =>
								this.syncEngine.editorSettled(id, view, left),
							editorWaits: (id, view) => this.syncEngine.editorWaits(id, view),
							holdText: (path, text) => void this.syncEngine.holdText(path, text),
							loadMergeBase: (path, server) =>
								this.syncEngine.loadMergeBase(path, server),
							keepConflictCopy: (path, text, own) =>
								this.syncEngine.keepConflictCopy(
									path,
									text,
									undefined,
									undefined,
									own,
								),
							onReleaseError: (path, err) =>
								rlog().warn(
									"crdt",
									`Last-release flush failed for ${noteRef(path)} (doc left resident): ${errMsg(err, path)}`,
								),
						});
						// Point the editor ViewPlugin at this stack's coordinator. Set on the
						// module singleton the plugin reads; cleared to null on teardown so a
						// stale stack can't be hit.
						setLiveBindingCoordinator(this.crdtLiveViews);
						this.noteIdMap.onIdChanged = (path) => this.crdtLiveViews?.rebindPath(path);
						// Tell the sync engine which paths have a live editor binding so its
						// disk-modify handler skips re-feeding disk content into the Y.Text
						// for open notes (the binding owns them).
						this.syncEngine.setCrdtPorts({
							liveBound: (path) => this.crdtLiveViews?.isBound(path) ?? false,
							viewed: (path) => this.openCanvasPaths().includes(path),
						});
						// Remember the identity this stack belongs to. setupNoteStream tears
						// the stack down ONLY when this key changes (real vault/account/backend
						// switch), never on a plain transport reconnect.
						this.crdtStackKey = channelConnectionKey(this.settings);
						if (this.coldPassWaits && !this.syncEngine.isSyncBlocked())
							void this.reconcileColdNotes();
					}
					// Bind whatever leaves are open now — a fresh stack saw none at build;
					// a reconnect re-checks in case the open set changed while offline.
					this.crdtLiveViews?.refresh();
					this.refreshDebugApi();
					// Re-point the NEW channel's inbound callbacks at the PERSISTENT wiring
					// every (re)connect. The wiring (and its box.channel) outlives the socket.
					const wiring = this.crdtWiring;
					if (wiring) {
						channel.onCrdtMessage = wiring.onCrdtMessage;
						channel.onLineageStale = wiring.onLineageStale;
						channel.onCrdtDocReady = wiring.onCrdtDocReady;
						channel.onCrdtNoteNotFound = wiring.onCrdtNoteNotFound;
						channel.onNoteYjsUpdate = wiring.onNoteYjsUpdate;
					}
					// The per-vault index room (#362). Re-pointed on every reconnect
					// alongside the note handlers, for the same reason: the room
					// outlives the socket, so a new channel needs its inbound route.
					const indexRoom = this.indexRoom;
					if (indexRoom) {
						channel.onIndexMessage = (b64) => indexRoom.receive(b64);
						// A refused index frame is a lost path->id claim until something
						// re-offers it (#433). Re-offer ONLY what can succeed on a retry.
						//
						// `rate_limited` is transient by definition: the same frame is
						// accepted once the budget refills, so it is re-offered.
						//
						// `index_frame_rejected` is NOT purely terminal, and the wire cannot
						// tell. Server-side it is a catch-all covering poison frames (bad
						// base64, oversized, implausible state vector) AND transient causes
						// like `ensure_index_room` failing to start the room. Re-offering a
						// poison frame forever would leave a buffer that can never empty,
						// which pins the doc resident, so this drops and logs.
						//
						// Dropping is survivable BECAUSE the rejoin handshake re-offers
						// whatever the server lacks: the claim is still in the local doc.
						// The right fix is for the backend to split the poison reasons out
						// so this can retry the transient ones; until then the log line is
						// the operator-visible signal.
						channel.onIndexFrameRejected = (b64, reason) => {
							if (reason === "rate_limited") {
								indexRoom.requeue(b64);
								return;
							}
							rlog().error(
								"crdt",
								`index frame refused terminally (${reason}) — claim dropped, not retried`,
							);
						};
					}
					channel.onCrdtJoined = () => {
						this.syncEngine.setCrdtJoinRejected(null);
						this.setCrdtRefused(false);
						joinReporter.joined();
						rlog().info("crdt", "crdt: topic joined");
						// Advertise syncStep1 for the index doc HERE, not when the socket
						// was assigned. `sendIndexCrdt` refuses until the crdt: topic join
						// is acked, so connecting earlier guaranteed a refused frame (and
						// its warn) on every single connect — routine noise reported as a
						// problem, for a frame the provider then re-sent anyway.
						// connect() alone: it flips connected false->true, and the
						// provider sends syncStep1 on exactly that edge. Calling
						// setConnected(true) first consumed the edge and skipped the
						// handshake — the write-only bug, reintroduced by the fix.
						this.indexRoom.connect();
						// Provider model: the crdt: topic is now joined, so frames can go out.
						// Mark every resident provider connected — this re-advertises each
						// via syncStep1 (a state-vector diff, never a full re-push) AND
						// flushes any frames buffered while offline. This is the reconnect
						// convergence trigger; the enroll/catch-up below layer on id-map
						// reconcile + seq replay.
						// #658: settle which rooms survive BEFORE the providers reconnect,
						// so each kept room sends exactly one STEP1.
						this.syncEngine.reopenRoomsOnRejoin(this.openCrdtNoteIds());
						this.crdtManager?.setConnected(true);
						// Deliver any HELD folder ops, then create/delete ops, then reconcile the
						// id-map, re-enroll open notes, run the socket catch-up, and
						// finally the self-heal sweep. The sweep skips any note whose
						// create is still pending here (pushCandidates), so flushing
						// first is what lets it see only what the queue could NOT deliver.
						// The double-crdt_create guard lives elsewhere: the queue coalesces
						// to one create per docId, pushFile's genesis branch is gated on
						// !hasServerNote (a later edit after the ack's head-flip routes as a
						// crdt_msg, not a re-create), and a genuine duplicate is rejected
						// server-side as id_conflict (terminal). Flushing here is simply the
						// sole convergence trigger on (re)connect; wiring it here (not the
						// sync-topic onStatusChange, which acks first) is what fixes the
						// deaf-note race. See onCrdtTopicJoined.
						// #738: a restart's join can land while Obsidian is still
						// indexing the vault, and every step below reads it (folder
						// moves, the manifest reconcile's orphan sweep, the catch-up,
						// the queue flush). Run them only once setReady has run. A later
						// join supersedes a parked one, and a socket that dropped while
						// waiting leaves the work to the next join.
						const joinGen = ++this.crdtJoinGen;
						void (async () => {
							if (!this.syncEngine.isReady()) {
								rlog().info(
									"crdt",
									"crdt join before vault indexed: rejoin deferred",
								);
								await this.syncEngine.whenReady();
								if (joinGen !== this.crdtJoinGen || !channel.isCrdtConnected())
									return;
							}
							// Folder ops FIRST: a queued create under a folder this device
							// moved offline would otherwise make the server mint a second
							// folder row at the target, and the op is then refused as a
							// conflict (the whole folder goes per file). Safe because a
							// folder op re-keys queued creates to their new paths
							// (rekeyMoved). Re-sends unanswered ops and drops held inbound
							// changes (this join's manifest re-teaches the server's folders).
							// Each step runs even if an earlier one throws (a failing
							// per-file fallback must not skip the note-op queue). The order
							// holds only when `features.folder_ops` arrived before this join;
							// if it lands later, queued creates go first and the op falls
							// back per file (converges, loses the O(1) win on that path).
							const step = async (
								name: string,
								run: () => Promise<unknown> | undefined,
							) => {
								try {
									await run();
								} catch (e) {
									rlog().warn("crdt", `rejoin step ${name} failed: ${errMsg(e)}`);
								}
							};
							await step("folder ops", () => this.syncEngine.folderOps.onReconnect());
							// A delete made just before the drop, or before a quit, first
							// gets its base, so this flush sends it.
							await step("staged deletes", async () => {
								if (this.crdtOpQueue)
									await this.syncEngine.finishStagedDeletes(this.crdtOpQueue);
							});
							await step("note ops", () => this.crdtOpQueue?.onJoined());
							await step("catch-up", () => this.onCrdtTopicJoined());
						})();
					};
					// A refused crdt: join: a plan reason, a transient error, or this
					// plugin being too old.
					channel.onCrdtJoinError = (reason, min) => {
						joinReporter.rejected(reason, min);
						// Tell the preview so it fails fast with the real reason.
						if (shouldFailPreviewOnJoinRejection(reason))
							this.syncEngine.setCrdtJoinRejected(reason);
						rlog().warn(
							"crdt",
							`crdt: topic join rejected (reason=${reason ?? "unknown"}) — note edits wait for the next join`,
						);
						// A join rejected on a PLAN reason is not a transient backend
						// wobble the user should sit through silently: it means their
						// auth method is not entitled and no amount of retrying helps.
						// Everything else keeps the log-only behaviour, since the
						// edits wait and the rejoin recovers them: not worth a toast.
						// Latched: #455's fix cycles the socket on a recoverable reason so
						// the backoff can retry the join, and an unlatched toast would
						// then fire on every retry until the user quits Obsidian.
						if (shouldNoticeJoinRejection(reason, this.planJoinNoticeShown)) {
							this.planJoinNoticeShown.add(reason);
							notifyLimitExceeded(
								new LimitExceededError(reason, null, null, null, null),
								offersUpgrades(this.settings),
							);
						}
						this.setCrdtRefused(true);
						// Invalidate any handshake marks so a future re-join starts clean.
						this.crdtManager?.clearSynced();
						// Provider model: no crdt: topic → providers offline (buffer, don't send).
						this.crdtManager?.setConnected(false);
						this.indexRoom.setConnected(false);
						this.crdtOpQueue?.onLeft();
						// A later same-socket rejoin must re-fire STEP1s; resetAll clears the once-per-session guard.
						this.crdtEnrollment?.resetAll();
						if (reason === "crdt_proto_too_old") {
							// The server requires a newer CRDT protocol than this plugin
							// speaks — surface a user-visible notice, but only once per
							// session to avoid toast spam on every reconnect.
							if (!this.crdtProtoTooOldNoticeShown) {
								this.crdtProtoTooOldNoticeShown = true;
								new Notice(
									t(
										"Engram sync: live sync requires a plugin update — please update the Engram vault sync plugin.",
									),
									10000,
								);
								rlog().warn(
									"crdt",
									`crdt_proto_too_old: server requires proto >= ${min ?? "unknown"}; update the plugin`,
								);
							}
						}
					};
				} else {
					rlog().info(
						"crdt",
						"vaultId is null — CRDT disabled; note edits wait for a vault",
					);
				}

				void channel.connect();
			})
			.catch((e) => {
				// biome-ignore lint/suspicious/noConsole: error boundary
				console.error(`Engram Sync: ${step} failed for channel`, e);
				rlog().error("channel", `${step} failed (attempt ${attempt + 1}): ${errMsg(e)}`);

				// Retry forever (capped exponential backoff) — a finite attempt cap
				// left live sync permanently dead after a >30s backend outage, with
				// no recovery until plugin reload. Only a newer setupNoteStream()
				// (epoch bump) may abandon the loop.
				if (epoch === this.channelEpoch) {
					window.setTimeout(
						() => this.connectChannel(attempt + 1, epoch),
						connectRetryDelayMs(attempt),
					);
				}
			});
	}

	/** The engine's quiescence snapshot plus the CRDT op queue (owned here).
	 *  Read over CDP by the backend e2e harness's `await_quiescent` barrier. */
	syncQuiescence(): ReturnType<SyncEngine["quiescence"]> & { crdtOps: number } {
		return { ...this.syncEngine.quiescence(), crdtOps: this.crdtOpQueue?.size() ?? 0 };
	}

	/** Dispatch a user's SyncChoice to the appropriate engine method.
	 *  Returns true if a sync ran (regardless of success); false if the choice
	 *  was a no-op (`cancel`, `change-vault`). Caller is responsible for the
	 *  side effects of `change-vault` (clearing vaultId + reopening the picker). */
	async runSyncFromChoice(choice: SyncChoice): Promise<boolean> {
		switch (choice) {
			case "cancel":
			case "change-vault": // change-vault side effects are the caller's responsibility
				return false;

			case "smart-merge": {
				await this.markSyncGateAccepted({ replayGateJournal: true });
				const { pulled, pushed } = await this.syncEngine.fullSync();
				new Notice(t("Engram Sync: pulled {pulled}, pushed {pushed}", { pulled, pushed }));
				return true;
			}

			case "pull-all-delete-local": {
				await this.markSyncGateAccepted();
				const pulled = await this.syncEngine.pullAll({ deleteLocalExtras: true });
				new Notice(
					this.syncEngine.pullProblem ??
						t("Engram Sync: pulled {pulled} (local extras deleted)", { pulled }),
				);
				return true;
			}

			case "pull-all-keep-local": {
				await this.markSyncGateAccepted();
				const pulled = await this.syncEngine.pullAll({ deleteLocalExtras: false });
				new Notice(
					this.syncEngine.pullProblem ?? t("Engram Sync: pulled {pulled}", { pulled }),
				);
				return true;
			}

			case "push-all-delete-remote": {
				// Snapshot local files BEFORE opening the gate: markSyncGateAccepted
				// lets queued live WS events into the vault, and a race-delivered
				// remote note would otherwise look "local" to the replace-remote
				// push and dodge the server-only delete (test_86 gate-open race).
				// See SyncEngine.beginReplaceRemote.
				const localSnapshot = this.syncEngine.beginReplaceRemote();
				const ignoreRevision = this.syncEngine.ignoreRevision();
				await this.markSyncGateAccepted();
				const pushed = await this.syncEngine.pushAll({
					replaceRemote: true,
					localSnapshot,
					ignoreRevision,
				});
				new Notice(
					this.syncEngine.replaceStopped
						? t(
								"Replacing the remote stopped early: the ignore list changed during sync. Some remote notes were not removed; run it again.",
							)
						: (this.syncEngine.replaceProblem ??
								t("Engram Sync: replaced remote with local ({pushed} uploaded)", {
									pushed,
								})),
				);
				return true;
			}

			case "push-all-keep-remote": {
				await this.markSyncGateAccepted();
				const pushed = await this.syncEngine.pushAll({ replaceRemote: false });
				new Notice(t("Engram Sync: pushed {pushed}", { pushed }));
				return true;
			}
		}
	}

	/** Run a sync choice with a live progress modal. Opens SyncProgressModal
	 *  immediately so feedback ("Preparing…") shows the instant the preview
	 *  closes — no dead gap — then streams engine progress into it and restores
	 *  the prior progress callback when the sync settles. The modal's "Run in
	 *  background" closes it while the sync keeps running. No-op choices
	 *  (cancel / change-vault) skip the modal entirely. */
	async runSyncWithProgress(
		choice: SyncChoice,
		opts: { plan?: SyncPlan | null; firstSync?: boolean } = {},
	): Promise<boolean> {
		if (choice === "cancel" || choice === "change-vault") {
			return this.runSyncFromChoice(choice);
		}
		const intro = opts.plan
			? describePlannedWork(choice, opts.plan, opts.firstSync ?? false)
			: undefined;
		const phases = opts.plan ? plannedPhases(choice, opts.plan) : undefined;
		const modal = new SyncProgressModal(this.app, {
			intro,
			phases,
			webUrl: engramWebUrl(this.settings.apiUrl),
			offerUpgrade: offersUpgrades(this.settings),
		});
		const prev = this.syncEngine.onSyncProgress;
		// Stash the plan so the settings-pane bar (prev callback) renders the same
		// plan-aware counts as the modal, not the raw examine-count denominator.
		this.activeSyncPhases = phases ?? null;
		this.syncEngine.onSyncProgress = (progress) => {
			modal.update(progress);
			prev?.(progress);
		};
		modal.open();
		try {
			return await this.runSyncFromChoice(choice);
		} catch (e) {
			// Don't leave the modal stuck on "Preparing…" — close it so the
			// caller's error Notice is the visible signal.
			modal.close();
			throw e;
		} finally {
			this.syncEngine.onSyncProgress = prev;
			this.activeSyncPhases = null;
		}
	}

	/** True when both `apiUrl` and at least one of `apiKey` (self-hosted /
	 *  static key) or `refreshToken` (OAuth device flow) are set. Used to gate
	 *  startup sync, post-saveSettings sync, the status-bar click handler, and
	 *  the periodic sync interval — all of which need to fire for OAuth users
	 *  too, not just static-key users. */
	hasAuthConfigured(): boolean {
		return (
			Boolean(this.settings.apiUrl) &&
			Boolean(this.settings.apiKey || this.settings.refreshToken)
		);
	}

	/** Re-evaluate the sync gate against the current auth+vault fingerprint.
	 *  Sets engine.syncBlocked accordingly. Returns true if the gate is open
	 *  (sync allowed), false if blocked. Idempotent — safe to call repeatedly. */
	async applySyncGate(): Promise<boolean> {
		const fp = await computeSyncFingerprint(this.settings);
		const accepted = fp !== "" && fp === this.syncGateAcceptedFor;
		this.syncEngine.setSyncBlocked(
			!accepted,
			accepted ? "fingerprint_accepted" : "fingerprint_unaccepted",
		);
		// Open gate: setup is done. Signed out: the notice's link leads nowhere.
		if (accepted || !this.hasAuthConfigured()) this.dismissSetupNotice();
		this.updateStatusBar(this.syncEngine.getStatus());
		// Reopened for the fingerprint the user already accepted: apply what the
		// closed window journaled (#247) before any caller's push sweep runs.
		// A no-op before setReady; startup replays right after setReady instead.
		if (accepted) await this.syncEngine.replayGateJournal();
		return accepted;
	}

	/** Mark the current fingerprint as accepted (called after the user picks
	 *  a real sync direction in the modal). Persists the fingerprint and
	 *  unblocks the engine. `replayGateJournal` is for smart-merge only: it
	 *  propagates local changes, so renames/deletes made while the gate was
	 *  closed go with it (#247). Every other direction says which side wins on
	 *  its own, and replaying local deletes on top would override that. */
	async markSyncGateAccepted({ replayGateJournal = false } = {}): Promise<void> {
		const fp = await computeSyncFingerprint(this.settings);
		if (fp === "") {
			rlog().warn(
				"lifecycle",
				"markSyncGateAccepted called with empty fingerprint — auth or vault not configured",
			);
			return;
		}
		const context = this.derivePreviewContext();
		const waitedMs = this.syncEngine.blockedForMs();
		this.syncGateAcceptedFor = fp;
		// Only when this call is what opens the gate: re-picking a direction on
		// an open gate must not drop a backlog that is mid-drain.
		if (this.syncEngine.isSyncBlocked() && !replayGateJournal) {
			this.syncEngine.discardGateJournal();
		}
		this.syncEngine.setSyncBlocked(false, "user_accepted");
		this.dismissSetupNotice();
		// Before the catch-up below: a pull over a rename still in the journal
		// would write the note back at its old path.
		if (replayGateJournal) await this.syncEngine.replayGateJournal();
		// Counts only, no paths. How long a user sat at the first-sync modal is
		// otherwise unobservable (the gate-CLOSED warnings carry no duration).
		// Only a real closed→open transition: re-picking a direction on an
		// already-open gate also lands here and is not an opening.
		if (waitedMs !== null) {
			rlog().info(
				"lifecycle",
				`sync_gate_opened waited_s=${Math.round(waitedMs / 1000)} context=${context}`,
			);
		}
		// Re-fire gated-away STEP1 handshakes now that writes are allowed.
		// Active-leaf-change enrollment was skipped while the gate was closed;
		// resetAll clears the once-per-session guards so the next enroll re-issues STEP1.
		this.crdtEnrollment?.resetAll();
		// Edits past the server-acked mark the closed gate held back (#658).
		this.syncEngine.resendUnackedOnGateOpen();
		// Pull what the gate held back (#425). A blocked replay now bails before
		// walking, which preserves the catch-up cursor — so those feed rows are
		// still waiting, and until now nothing asked for them on unblock. The
		// pull only happened if the user separately triggered a FullSync, which
		// is exactly the path that left a vault empty in prod on 2026-08-13.
		// After setSyncBlocked(false), never before, or this bails on the gate
		// it is meant to be draining.
		//
		// Deliberately fire-and-forget and WITHOUT an onFileApplied: this call is
		// the safety net, not the UI. When the user came through the preview modal
		// the follow-on sync owns the progress surface, and the replay's tick
		// fan-out means whichever of the two starts first still feeds that
		// surface. Awaiting here would instead stall the modal's own dismissal
		// behind a full vault pull. The trade is that an accept with no follow-on
		// sync pulls silently — correct, just quiet.
		void this.syncEngine.catchupViaSeqReplay().catch((e) => {
			rlog().warn("lifecycle", `gate-open catch-up failed: ${errMsg(e)}`);
		});
		await this.savePluginData(this.syncEngine.getLastSync());
		this.updateStatusBar(this.syncEngine.getStatus());
	}

	/** Decide which header copy the SyncPreviewModal should use based on the
	 *  saved gate fingerprint. Never accepted before = first-time onboarding;
	 *  accepted but for a different fingerprint = vault/account switched;
	 *  otherwise the user is re-reviewing. */
	private derivePreviewContext(): SyncPreviewContext {
		if (this.syncGateAcceptedFor == null) return "first-time";
		return "vault-switch";
	}

	/** A notice that stays until dismissed, with one text link. A link, not a
	 *  button: a button sat awkwardly inside the notice. The notice hides
	 *  when `onClick` returns true. */
	private stickyNoticeWithLink(
		message: string,
		linkText: string,
		onClick: () => boolean,
	): Notice {
		const notice = new Notice(message, 0);
		const noticeEl = (notice as unknown as { noticeEl?: HTMLElement }).noticeEl;
		if (!noticeEl) return notice;
		const link = noticeEl.createEl("a", {
			text: linkText,
			href: "#",
			cls: "engram-notice-link",
		});
		link.addEventListener("click", (evt) => {
			evt.preventDefault();
			if (onClick()) notice.hide();
		});
		return notice;
	}

	/** The preview for a closed gate, or the vault picker when there is no
	 *  vault to preview (a dead-vault heal whose picker was dismissed). */
	private reopenSyncSetup(): void {
		void this.doSyncWithFirstSyncCheck(
			this.settings.vaultId ? {} : { startInVaultPicker: true },
		);
	}

	/** The modal was closed without a choice, so nothing will sync (#527).
	 *  Sticky, with its own way back: the status bar used to be the only
	 *  route, and Obsidian mobile does not render one. Cleared when the gate
	 *  opens, on sign-out and on unload. */
	private notifySetupUnfinished(): void {
		this.dismissSetupNotice();
		this.setupNotice = this.stickyNoticeWithLink(
			t("Engram: sync is not set up yet, so nothing in this vault will sync."),
			t("Finish sync setup"),
			() => {
				// A preview is already up: the guard would make a reopen a silent
				// no-op, so keep the notice as the way back.
				if (this.openPreviewModal) return false;
				this.setupNotice = null;
				this.reopenSyncSetup();
				return true;
			},
		);
	}

	private dismissSetupNotice(): void {
		this.setupNotice?.hide();
		this.setupNotice = null;
	}

	/** Coming back to the mobile app with setup never finished reopens the
	 *  preview, at most once per 10 minutes. Resuming is not a restart there,
	 *  so the startup prompt never fires again (#527).
	 *
	 *  Mobile only: desktop has the status bar, and a modal grabbing focus
	 *  on alt-tab is its own bug report. First-time only: a gate paused by a
	 *  vault or backend switch is a choice already made, not unfinished setup.
	 *  Silent while signed out: sign-out closes the gate on purpose. */
	private maybeRepromptSetupOnResume(now: number): void {
		if (!Platform.isMobile || !this.hasAuthConfigured()) return;
		if (!this.syncEngine.isSyncBlocked() || this.derivePreviewContext() !== "first-time")
			return;
		// Not stamped while a preview is open, or the guard's no-op would
		// spend the window.
		if (this.openPreviewModal) return;
		if (now - this.lastSetupRepromptAt < 10 * 60_000) return;
		this.lastSetupRepromptAt = now;
		this.reopenSyncSetup();
	}

	/** Tell the user their edit went nowhere, and point at where to fix it.
	 *  Fired at most once per gate closure by the engine.
	 *
	 *  Deliberately a notice with a link rather than opening the modal
	 *  outright: the trigger is a keystroke in a note, and a modal stealing
	 *  focus mid-sentence is its own bug report.
	 *
	 *  Silent while signed out: sign-out also closes the gate, and a user who
	 *  signed out on purpose (say, to set up another vault) expects edits not
	 *  to sync. Telling them so is noise, and the link would lead nowhere. */
	private notifySyncGateClosed(): void {
		if (!this.hasAuthConfigured()) return;
		// The Connection tab is where "Finish sync setup" resumes sync.
		this.stickyNoticeWithLink(
			t(
				"Engram: sync is paused. This edit was not synced. Choose a sync direction to resume.",
			),
			t("Open Engram settings"),
			() => {
				this.openConnectionSettings();
				return true;
			},
		);
	}

	/** Compute a sync plan and show SyncPreviewModal. Used after every
	 *  saveSettings once auth + vault are configured. First-sync is just
	 *  one case of the preview UX. */
	async doSyncWithFirstSyncCheck(opts: { startInVaultPicker?: boolean } = {}): Promise<void> {
		// Single-flight: if a preview is already open (e.g. a vault switch fired
		// two saveSettings gate-chains), this call is a silent no-op so we never
		// stack two modals.
		await this.syncPreviewGuard(async () => {
			try {
				const context = this.derivePreviewContext();
				// Open the modal immediately in a loading state, then stream the
				// plan in when computeSyncPlan resolves. Previously we awaited the
				// full server round-trip (manifest + changes) BEFORE opening, so
				// the modal appeared to hang on slow connections.
				const modal = new SyncPreviewModal(this.app, null, {
					remoteVaultName: this.settings.remoteVaultName,
					showChangeVault: true,
					context,
					// The fact, not the copy variable: this decides whether the
					// modal warns that nothing will sync until you choose.
					gateClosed: this.syncEngine.isSyncBlocked(),
					initialView: opts.startInVaultPicker ? "vault-picker" : "preview",
					attachmentsTextOnly:
						this.syncEngine.getPlanState()?.attachmentsTextOnly ?? false,
					listVaults: () => this.api.listVaults(),
					// registerVault, NOT createVault: it is idempotent by client_id, so
					// a retried or double-submitted create resolves to the SAME vault
					// instead of making another one. createVault always makes a new
					// vault, which is how one sync produced two vaults on 2026-08-20
					// (292 notes orphaned in the first, 319 re-uploaded into the
					// second). The modal mints one client_id per form visit.
					createVault: async (name, clientId) => {
						const reg = await this.api.registerVault(name, clientId);
						// /vaults/register returns the vault flat, without created_at.
						// The picker only reads id/name/slug/is_default; created_at is
						// filled so the shape stays a VaultInfo for every consumer.
						return { ...reg, created_at: new Date().toISOString() };
					},
					applyVaultChange: async (id, name) => {
						// The picker lists EVERY vault including the active one, so a
						// user can "change" to the vault they are already on. That is
						// not a vault change: falling through would wipe lastSync and
						// the per-vault state for no reason, and the empty lastSync
						// then pulls back anything deleted-but-not-yet-pushed.
						if (id === this.settings.vaultId) {
							this.settings.remoteVaultName = name;
							return this.syncEngine.computeSyncPlan("full");
						}
						// Persist the new vault target without going through
						// saveSettings — that path would re-fire
						// doSyncWithFirstSyncCheck for the closed gate and stack
						// a second modal on top of this one.
						await this.switchVault(id, name);
						await this.savePluginData(this.syncEngine.getLastSync());
						// Re-render the settings tab so the vault name span and
						// any other vault-derived UI pick up the switch.
						this.settingTab?.rerender();
						// Rebuild the stream for the NEW vault before computing the
						// plan: the preview enumerates server state off the crdt:
						// op-log socket, which is vault-scoped. The connection key
						// includes the vault, so this tears down the old vault's
						// channel and rejoins crdt: for the new one. setupNoteStream
						// (unlike saveSettings) does NOT re-fire doSyncWithFirstSyncCheck,
						// so it won't stack a second modal. computeSyncPlan's
						// enumerateServerState waits for the new join to land before
						// enumerating (SyncEngine.enumerateWaitMs).
						this.resetIndexRoomForVault();
						this.setupNoteStream();
						return this.syncEngine.computeSyncPlan("full");
					},
					onDiagnosticsToggle: (enabled) => void this.applyDiagnosticsToggle(enabled),
				});

				// Compute the plan off the critical path and stream it into the
				// already-open modal. A failure surfaces in the modal's loading
				// view rather than blocking the open.
				void this.syncEngine
					.computeSyncPlan("full")
					.then((plan) => modal.setPlan(plan))
					.catch((e) => {
						modal.setPlanError(planLoadErrorMessage(this.hasAuthConfigured(), e));
						reportPlanLoadFailure(e);
						rlog().error("lifecycle", `Sync plan compute failed: ${errMsg(e)}`);
					});

				this.openPreviewModal = modal;
				const choice = await modal.awaitChoice();
				this.openPreviewModal = null;

				// Dismissing without a choice leaves the gate CLOSED, and the gate
				// stops every sync path (sync.ts isSyncBlocked callers) — not just
				// this run. The vault then silently syncs nothing at all, so say so
				// once, here, instead of relying on the user noticing a small label
				// change in the status bar they were not looking at.
				if (choice === "cancel" && this.syncEngine.isSyncBlocked()) {
					this.notifySetupUnfinished();
				}

				await this.runSyncWithProgress(choice, {
					plan: modal.getPlan(),
					firstSync: context === "first-time",
				});
			} catch (e) {
				// biome-ignore lint/suspicious/noConsole: error boundary
				console.error("Engram Sync: sync failed", e);
				// This boundary wraps BOTH the preview and the sync run it
				// dispatches — "preview failed" here mislabeled real sync failures.
				new Notice(t("Engram: sync failed. Open the sync log for details."));
				rlog().error("lifecycle", `Sync (preview or run) failed: ${errMsg(e)}`);
			}
		});
	}

	/** Persist current sync engine state (issues, ignored files, etc.) to plugin
	 *  data. Public so Sync Center button handlers can save without owning a
	 *  reference to the private savePluginData method. */
	async persistEngineState(): Promise<void> {
		await this.savePluginData(this.syncEngine.getLastSync());
	}

	/** Open the plugin settings on the Sync Center tab. */
	/** Register/unregister the preview modal that auth invalidation should poke
	 *  with the sign-in error. Public so BOTH entry points (first-sync command
	 *  and Sync Center) share the seam — the Sync Center modal missing it left
	 *  the incident's 8s-spin-then-blame-connection limbo alive there. */
	trackPreviewModal(modal: { close(): void; setPlanError(msg: string): void }): void {
		this.openPreviewModal = modal;
	}

	untrackPreviewModal(modal: { close(): void; setPlanError(msg: string): void }): void {
		if (this.openPreviewModal === modal) this.openPreviewModal = null;
	}

	openFeedback(): void {
		this.settingTab?.setInitialTab("feedback");
		const setting = (
			this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }
		).setting;
		setting.open();
		setting.openTabById(this.manifest.id);
	}

	openConnectionSettings(): void {
		this.settingTab?.setInitialTab("connection");
		const setting = (
			this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }
		).setting;
		setting.open();
		setting.openTabById(this.manifest.id);
	}

	openSyncCenterSettings(): void {
		this.settingTab?.setInitialTab("sync-center");
		const setting = (
			this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }
		).setting;
		setting.open();
		setting.openTabById(this.manifest.id);
	}

	/** Update status bar text and tooltip based on sync state + WebSocket connection. */
	private updateStatusBar(status: SyncStatus): void {
		if (!this.statusBarEl) return;

		const blocked = this.syncEngine?.isSyncBlocked() ?? false;

		let text: string;
		let tooltip: string;

		// Never completed a sync => this user is mid-SETUP, not mid-anything-else.
		// "paused" and "signed out" both imply a working state that lapsed, which
		// sends a first-run user off looking for what broke instead of finishing
		// the two steps they abandoned.
		const neverSynced = !status.lastSync;
		const updateRequired = isUpgradeRequired();

		if (refusalKind() === "account_paused") {
			text = t("Engram: account paused");
			tooltip = t("Not syncing: this account is paused. Contact {email}.", {
				email: SUPPORT_EMAIL,
			});
		} else if (updateRequired) {
			// First: the server's version floor refuses every sync path, so any
			// other state here ("live", "ready") would be a lie. Persistent until
			// a clearing event in upgrade-required.ts; the Notice fades.
			const min = upgradeRequiredMinVersion();
			text = t("Engram: update required");
			tooltip = min
				? t(
						"Not syncing: this plugin version is too old (needs {version} or newer). Click to update.",
						{
							version: min,
						},
					)
				: t("Not syncing: this plugin version is too old. Click to update.");
		} else if (!this.hasAuthConfigured()) {
			// Signed out (or never linked): "ready" here was a lie the 2026-08-12
			// incident shipped — after a forced sign-out the bar claimed ready
			// while every sync path was dead.
			text = neverSynced ? t("Engram: not connected") : t("Engram: signed out");
			tooltip = neverSynced
				? t("Not connected yet. Click to open settings and link this vault.")
				: t("Not signed in. Click to open settings and reconnect.");
		} else if (blocked && status.state !== "syncing") {
			// Sync gate closed — user has not picked a direction in SyncPreviewModal
			// for the current auth+vault fingerprint. Show a click-to-resolve nag.
			const label = neverSynced ? t("Engram: finish setup") : t("Engram: sync paused");
			text =
				status.pending > 0
					? t("{label} ({count} queued)", { label, count: status.pending })
					: label;
			tooltip = neverSynced
				? t(
						"Setup is not finished — nothing will sync until you choose a sync direction. Click to finish.",
					)
				: t("Sync paused — click to choose a sync direction");
		} else if (status.state === "offline") {
			text =
				status.queued > 0
					? t("Engram: offline ({count} queued)", { count: status.queued })
					: t("Engram: offline");
			tooltip = t("Server unreachable — changes will sync when connected");
		} else if (status.state === "error") {
			text = t("Engram: error");
			tooltip = status.error || t("Unknown error");
		} else if (status.state === "syncing") {
			text =
				status.pending > 0
					? t("Engram: syncing ({count})", { count: status.pending })
					: t("Engram: syncing");
			tooltip = t("Sync in progress...");
		} else if (status.pending > 0) {
			text = t("Engram: pending ({count})", { count: status.pending });
			tooltip = t("{count} files queued", { count: status.pending });
		} else if (this.liveConnected) {
			text = t("Engram: live");
			tooltip = t("WebSocket connected — live sync active");
		} else {
			text = "Engram: ready";
			tooltip = t("Click to sync");
		}

		const errorCount = this.syncLog?.errorCount() ?? 0;
		// hasAuthConfigured guard: dead auth PRODUCES logged sync errors, so
		// without it the error badge overwrites "signed out" in exactly the
		// forced-sign-out state the branch above exists for.
		if (
			errorCount > 0 &&
			status.state === "idle" &&
			!blocked &&
			!updateRequired &&
			this.hasAuthConfigured()
		) {
			text = t("Engram: ⚠ {count} sync errors", { count: errorCount });
		}

		if (status.lastSync) {
			const date = new Date(status.lastSync);
			tooltip += `\n${t("Last sync: {when}", { when: date.toLocaleString() })}`;
		}

		this.statusBarEl.setText(text);
		this.statusBarEl.setAttribute("aria-label", tooltip);

		this.onStatusBarChange?.();
	}

	private static readonly FALLBACK_POLL_MS = 5 * 60 * 1000;

	private startSyncInterval(): void {
		if (this.syncInterval) {
			window.clearInterval(this.syncInterval);
			this.syncInterval = null;
		}

		if (!this.hasAuthConfigured()) return;

		this.syncInterval = window.setInterval(() => {
			void (async () => {
				try {
					// Socket-only fallback poll (no REST): reconcile manifest
					// server-deletes/folder-markers + replay the op-log. No-ops when
					// the socket is down; a wedged socket recovers on reconnect.
					const { files: pulled, deletes } = await this.syncEngine.catchUp();
					// deletes counted separately (finding: a delete-only poll used to
					// trash local files with NO user-visible indication).
					if (pulled + deletes > 0) {
						new Notice(
							t("Engram Sync: pulled {count} changes", { count: pulled + deletes }),
						);
					}
				} catch (e) {
					// biome-ignore lint/suspicious/noConsole: error boundary
					console.error("Engram Sync: periodic catch-up failed", e);
				}
				// Held REST replays need a trigger even when no socket ever joins.
				await this.syncEngine.pollFlush().catch((e: unknown) => {
					rlog().warn("queue", `poll flush failed: ${errMsg(e)}`);
				});
				// Then push what the server still lacks, whether or not the pull
				// leg worked. Gated inside on the sync gate, offline, and any sync
				// already running.
				await this.syncEngine.runSelfHealSweep("poll");
			})();
		}, EngramSyncPlugin.FALLBACK_POLL_MS);
		this.registerInterval(this.syncInterval);
	}
}
