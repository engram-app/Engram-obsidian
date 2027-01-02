import type { PlanState } from "./plan-state";

/** Which backend this vault syncs to. Explicit state, never inferred from apiUrl. */
export type BackendMode = "cloud" | "selfhost";

/** Fields owned by exactly one backend. Switching backends stashes and restores
 *  precisely this set. `withClearedAuth` clears the credential subset of it.
 *  Both consume this list so the two can never drift: a field added here but
 *  missed there would be cleared on switch and never restored. */
export const BACKEND_SCOPED_FIELDS = [
	"apiUrl",
	"apiKey",
	"refreshToken",
	"pendingRefreshToken",
	"userEmail",
	"authMethod",
	"vaultId",
	"remoteVaultName",
	"accessToken",
	"accessTokenExpiresAt",
	"accessTokenVaultId",
	// Plan/tier limits are pushed by the backend over its own WebSocket, so they
	// belong to whichever backend sent them. Leaving this out kept a Cloud paid
	// tier in force after switching to a self-hosted server.
	"planState",
] as const;

export type BackendScopedField = (typeof BACKEND_SCOPED_FIELDS)[number];

/** Plugin settings stored in data.json */
export interface EngramSyncSettings {
	/** Engram base URL (e.g. "http://localhost:4000") */
	apiUrl: string;
	/** Bearer token for Engram (e.g. "engram_abc123...") */
	apiKey: string;
	/** Ignore rules, one per line — literal path prefixes ("folder/") or
	 *  suffixes (".pdf"); neither glob nor regex (see SyncEngine.shouldIgnore).
	 *  Defaults: .obsidian/, .trash/, .git/ */
	ignorePatterns: string;
	/** Machine-made folders (machine-folders.ts) the user chose to sync anyway. */
	syncAnywayFolders: string[];
	/** Debounce delay in ms for modify events */
	debounceMs: number;
	/** Single diagnostics switch. When on: ship sync/error events AND verbose
	 *  vault/editor/WS activity to the server, AND attach distributed-tracing
	 *  headers to requests. Metadata only, never note content. Default OFF.
	 *  Collapses the former remoteLoggingEnabled / diagnosticMode / tracingEnabled
	 *  trio (migrated in settings-migrate.ts). */
	diagnosticsEnabled: boolean;
	/** When diagnostics was last switched on (epoch ms). Diagnostics turns itself
	 *  off DIAGNOSTICS_TTL_MS later, so a forgotten toggle cannot upload for
	 *  months. Null while off. See reconcileDiagnosticsWindow. */
	diagnosticsEnabledAt: number | null;
	/** Minimum severity that ships while `diagnosticsEnabled` is on. Entries
	 *  below this threshold are dropped before buffering, so they never occupy
	 *  the ring buffer or spend send budget. This is a VOLUME
	 *  dial, orthogonal to the on/off switch above. Default "warn": info and
	 *  debug are an explicit choice, and reset to "warn" when diagnostics
	 *  expires. */
	remoteLogLevel: "error" | "warn" | "info" | "debug";
	/** 0 lifts the remote logger's send budget and circuit breaker
	 *  (remote-log.ts LOG_LIMITS); any other value or absent keeps them. Not in
	 *  the UI: the backend e2e suite seeds 0 because its oracle reads info
	 *  lines from a session-long device. */
	remoteLogBudget?: number;
	/** Server-assigned vault ID. Populated after registration. Null until first sync. */
	vaultId: string | null;
	/** Server-side name for the selected vault, mirrored from the registration
	 *  response or the vault picker. Used as the cloud-side label in the sync
	 *  preview modal. Optional for migration — older saves predate this field. */
	remoteVaultName?: string;
	/** Stable client-generated vault identifier (SHA-256 of vault absolute path).
	 *  Generated once on first load, persisted forever. Used for idempotent registration. */
	clientId: string;
	/** OAuth refresh token (device flow). When set, OAuth takes precedence over apiKey. */
	refreshToken?: string;
	/** The refresh token this device chose to replace `refreshToken`, tied to it
	 *  by `bindPending` (read it with `pendingFor`, never directly), saved
	 *  before the server is asked. Set only while no definite answer has come:
	 *  a lost reply is recovered by sending the same pair again. */
	pendingRefreshToken?: string;
	/** Cached OAuth access token, persisted so a reload within its lifetime can
	 *  reuse it instead of refreshing (which would consume the single-use
	 *  refresh token on every restart). */
	accessToken?: string;
	/** Epoch ms when the cached access token expires. */
	accessTokenExpiresAt?: number;
	/** The vaultId the cached access token was minted for. Binds the token to
	 *  its session: if the active vault changes (account swap) without the token
	 *  being refreshed, the stale token must NOT be reused — it belongs to the
	 *  old user and would 404 against the new vault. */
	accessTokenVaultId?: string | null;
	/** Email of the OAuth-authenticated user (for display). */
	userEmail?: string;
	/** Active auth method. */
	authMethod?: "oauth" | "api_key" | null;
	/** Last-known plan/limit state pushed by the backend over the WebSocket.
	 *  Null until the first plan event is received (or older backend). */
	planState?: PlanState | null;
	/** `document@version` keys of notice-only legal changes already shown
	 *  (legal-notices.ts), so each appears once. */
	seenLegalNotices?: string[];
	/** Per vault (clientId): how many outside-vault imports the notice last
	 *  counted (outside-vault-imports.ts), so it fires once per new batch. */
	outsideImportsShown?: Record<string, number>;
	/** Which backend is active. Optional so `migrateBackendMode` can detect a
	 *  pre-migration install. Deliberately absent from DEFAULT_SETTINGS for that
	 *  reason; always present after first load. */
	backendMode?: BackendMode;
	/** The other backend's stashed URL and credentials, so switching modes is
	 *  reversible without re-authenticating. */
	inactiveBackend?: BackendSlot;
}

/** One backend's complete configuration. */
export type BackendSlot = Pick<EngramSyncSettings, BackendScopedField>;

/** Which search backend the panel uses. */
export type SearchMode = "semantic" | "keyword" | "hybrid";

/** A normalized, note-level search result shared across all modes. */
export interface UnifiedSearchResult {
	source_path: string;
	title?: string;
	/** Snippet text shown in the result list / preview. */
	text: string;
	/** Heading trail (semantic / hybrid-semantic side only). */
	heading_path?: string;
	score: number;
	/** How this note matched: semantic vector, keyword/lexical, or both (hybrid). */
	matchType?: "semantic" | "keyword" | "both";
}

export const DEFAULT_SETTINGS: EngramSyncSettings = {
	apiUrl: "",
	apiKey: "",
	ignorePatterns: "",
	syncAnywayFolders: [],
	debounceMs: 2000,
	diagnosticsEnabled: false,
	diagnosticsEnabledAt: null,
	remoteLogLevel: "warn",
	vaultId: null,
	clientId: "",
	planState: null,
};

/** Structured reason a note's frontmatter failed to parse cleanly. Mirrors the
 *  backend `parse_reason` shape (snake_case on the wire). `snippet` is already
 *  capped <=200 chars server-side. */
export interface ParseReasonDetail {
	key: string | null;
	line: number | null;
	snippet: string;
}
export interface ParseReason {
	code: "frontmatter_invalid_yaml" | "frontmatter_unparseable_key" | "note_processing_failed";
	message: string;
	detail: ParseReasonDetail | null;
}

/** A note as returned by POST /notes */
export interface NoteResponse {
	note: {
		id: string;
		user_id: string;
		path: string;
		title: string;
		folder: string;
		tags: string[];
		mtime: number;
		created_at: string;
		updated_at: string;
		version?: number;
		/** Opaque server-side content hash (HMAC) — store per path, never compute locally. */
		content_hash?: string;
		parse_status?: "ok" | "degraded";
		parse_reason?: ParseReason | null;
	};
	chunks_indexed: number;
}

/** A note change row applied by `applyChange`. Sourced from the op-log feed
 *  (`crdt_catchup_since` → `applyOp`) after the REST changes endpoints were
 *  removed (#304). `content` may be absent on meta-only rows — callers must
 *  resolve the body before applying a non-deleted change. `content_hash` is
 *  the server's opaque hash; compare it to the stored per-path serverHash. */
export interface NoteChange {
	path: string;
	title: string;
	content?: string;
	content_hash?: string;
	folder: string;
	tags: string[];
	mtime: number;
	updated_at: string;
	deleted: boolean;
	version?: number;
	/** Vault-global change seq of the source row (present on replayed/enumerated
	 *  feed rows via applyOp; absent on shapes that predate the seq feed). Feeds
	 *  the per-path stale-row fence in applyChange. */
	seq?: number;
	/** The row's note id, when the feed carries one (seq replay). Lets a remote
	 *  delete tell a held local mint at the same path apart from the deleted
	 *  note (`NoteIdMap.forgetRemoteDelete`). */
	note_id?: string;
}

/** `GET /notes/<path>`: the fields the plugin reads. */
export interface NoteDetail {
	id?: string;
	content?: string;
	content_hash?: string;
	version?: number;
}

/** A note row on the op-log feed (`crdt_catchup_since`, folded by
 *  `enumerateServerState` / replayed by `applySyncChange`). `content` is absent
 *  on meta-only rows; `content_hash` is the server's opaque hash. `seq` is the
 *  per-vault monotonic change sequence. */
export interface SyncNoteChange {
	type: "note";
	id: string;
	seq: number;
	path: string;
	title: string;
	content?: string;
	content_hash?: string;
	folder: string;
	tags: string[];
	mtime: number;
	updated_at: string;
	deleted: boolean;
	version?: number;
	parse_status?: "ok" | "degraded";
	parse_reason?: ParseReason | null;
}

/** The single markdown-sync op shape (Phase C). BOTH the live fan-out and the
 *  catch-up replay produce this; `applyOp` is the sole apply path for it.
 *  `kind` replaces the wire `deleted` flag. `seq` is the per-vault monotonic
 *  sequence (absent on live ops until Phase D wires it through). Attachments are
 *  NOT ops — they stay on the content-addressed binary channel. */
export interface SyncOp {
	kind: "upsert" | "delete";
	id: string;
	path: string;
	seq?: number;
	title: string;
	content?: string;
	content_hash?: string;
	folder: string;
	tags: string[];
	/** Absent when the source event carried none. NEVER fabricate a client
	 *  clock here: any consumer comparing against server time (the relocation
	 *  staleness guard) is poisoned in the stale direction by a now-stamp. */
	mtime?: number;
	updated_at?: string;
	version?: number;
	parse_status?: "ok" | "degraded";
	parse_reason?: ParseReason | null;
}

/** An attachment row on the op-log feed — metadata only, no bytes. */
export interface SyncAttachmentChange {
	type: "attachment";
	id: string;
	seq: number;
	path: string;
	mime_type: string;
	size_bytes: number;
	mtime: number;
	updated_at: string;
	deleted: boolean;
	version?: number;
	/** Server's opaque content hash. Not sent by the feed yet; passed through
	 *  so a feed that carries it lets a 410 blob_missing heal from this copy. */
	content_hash?: string;
}

/** A single entry in the merged ordered feed — note or attachment, tagged. */
export type SyncChange = SyncNoteChange | SyncAttachmentChange;

/** Response from DELETE /notes/{path} */
export interface DeleteResponse {
	deleted: boolean;
	path: string;
}

/** A note change event from the WebSocket stream */
export interface NoteStreamEvent {
	event_type: "upsert" | "delete";
	path: string;
	timestamp: number;
	kind?: "note" | "attachment";
	/** Opaque device identity of the REST caller that caused this change
	 *  (server-stamped from the X-Device-Id header, #970). Lets a device drop
	 *  its own fanout echo — REST changes have no socket to exclude
	 *  server-side, which is how the 2026-07-08 replace-remote wipe applied
	 *  its own delete echoes locally. */
	device_id?: string;
	/** The note's stable note_id, carried by the server's `note_changed` /
	 *  `notes.batch` upsert broadcasts. Since CRDT rooms are keyed by note_id
	 *  (not path), a device that has never seen this note needs the id from the
	 *  broadcast itself to enroll in its room — without it, it can neither join
	 *  the room nor (under the C1 skip) apply the body, and the change is
	 *  received but never materialized. */
	id?: string;
	/** Inline note data — present when the server includes content in the broadcast.
	 *  Dual-field transition: protocol-rev backends send BOTH content and
	 *  content_hash for one release, then drop content. */
	content?: string;
	content_hash?: string;
	title?: string;
	folder?: string;
	tags?: string[];
	mtime?: number;
	updated_at?: string;
	version?: number;
	/** The row's vault change seq, when the server stamps broadcasts with it
	 *  (Engram#2233). Absent from older servers. Same meaning as a replay row's
	 *  seq: it lets a delete fence its tombstone and a restore pass the fence. */
	seq?: number;
	/** An attachment upsert announcing that the row's bytes failed the
	 *  server's read-back (a direct-to-storage write, Engram#2896): the row
	 *  keeps `content_hash` but serves nothing (410 blob_missing). */
	blob_missing?: boolean;
}

/** A queued change waiting to be pushed when connectivity returns. */
export interface QueueEntry {
	path: string;
	/** The queued push was FORCED (push-all reconcile, blob-heal re-upload): a
	 *  repair that must reach the server even when disk equals the synced hash. */
	forced?: boolean;
	/** An "upload all" attachment: the server's hash its listing showed, which is
	 *  the version the user chose to replace. */
	listedHash?: string;
	/** Generation id assigned by OfflineQueue; copies of the same queued change
	 *  (backoff re-enqueue) keep it, a new edit gets a fresh one. */
	qid?: number;
	action: "upsert" | "delete";
	/** Note content (only for text upserts). */
	content?: string;
	/** Base64 content (only for attachment upserts). */
	contentBase64?: string;
	/** MIME type (only for attachment upserts). */
	mimeType?: string;
	/** File mtime in seconds (only for upserts). */
	mtime?: number;
	/** When this entry was queued (epoch ms). */
	timestamp: number;
	/** Whether this is a note or attachment. */
	kind?: "note" | "attachment";
	/** Vault ID for dedup isolation. */
	vaultId?: string;
	/** Delete entries only: set when the enqueueing code path had passed the
	 *  #416 evidence rule. The queue drain DROPS delete entries without it —
	 *  pre-fence/legacy entries must not replay the incident around the
	 *  handleDelete fence. */
	evidenced?: boolean;
	/** Set on a channel-down CRDT edit: deliver via /updates ops (encode the
	 *  note's Y.Doc by noteId), falling back to the legacy push only when ops
	 *  are unavailable. */
	noteId?: string;
	crdt?: boolean;
	/** Transient-failure retry count, persisted so a permanently-failing entry
	 *  is parked after RETRY_CAP attempts instead of retrying forever across
	 *  reloads. Absent = never failed. */
	attempts?: number;
	/** Flush order (see `QueuePriority` in offline-queue.ts). Lower runs sooner.
	 *  Absent = Normal, which is what every entry persisted before this field
	 *  existed reads as — so an upgrade never demotes pending work below a bulk
	 *  import. */
	priority?: number;
	/** Epoch ms before which the drain skips this entry: exponential backoff
	 *  after a transient failure, so one failing entry cannot block the rest.
	 *  Absent = due now. */
	nextAttemptAt?: number;
}

/** A single search result from Engram's `POST /api/search`.
 *  The grouped/web-card response uses `path` + `snippet`; older/raw-chunk
 *  responses use `source_path` + `text`. The plugin tolerates both. */
export interface SearchResult {
	/** Web-card shape (current backend). */
	path?: string;
	snippet?: string;
	/** Raw-chunk shape (older / api-contract.md). */
	text?: string;
	source_path?: string;
	title?: string;
	heading_path?: string;
	folder?: string;
	tags?: string[];
	wikilinks?: string[];
	score: number;
	vector_score?: number;
	rerank_score?: number;
	match_count?: number;
}

/** Response from POST /search */
export interface SearchResponse {
	query: string;
	results: SearchResult[];
}

/** Sync engine status for UI updates. */
export type SyncState = "idle" | "syncing" | "error" | "offline";

export interface SyncStatus {
	state: SyncState;
	/** Number of files waiting in debounce queue. */
	pending: number;
	/** Number of changes queued for retry (offline queue). */
	queued: number;
	/** Last sync ISO timestamp, or empty string if never synced. */
	lastSync: string;
	/** Error message when state is "error". */
	error?: string;
}

/** Attachment metadata as returned by POST /attachments */
export interface AttachmentResponse {
	attachment: {
		id: string;
		user_id: string;
		path: string;
		mime_type: string;
		size_bytes: number;
		mtime: number;
		/** The server's opaque content hash for the bytes we just sent. Record
		 *  it (as `FileSyncState.serverHash`) — it is the ONLY way a later
		 *  force push can prove the server still holds our copy, since the hash
		 *  is HMAC-keyed off a DEK this client never has and so can never be
		 *  computed locally. Optional: a pre-2026-08-23 backend omits it. */
		content_hash?: string;
		created_at: string;
		updated_at: string;
	};
}

/** Full attachment as returned by GET /attachments/{path}. Exactly one of
 *  `content_base64` (JSON body) and `bytes` (raw `?raw=1` download, which also
 *  carries no `id`/`created_at`) is set. */
export interface AttachmentDetail {
	id?: string;
	path: string;
	content_base64?: string;
	bytes?: ArrayBuffer;
	mime_type: string;
	size_bytes: number;
	mtime: number;
	/** Server's opaque content hash — record it as `FileSyncState.serverHash`
	 *  on receive, so a later broadcast carrying the same hash can skip
	 *  re-fetching these bytes. Optional: a pre-2026-08-23 backend omits it. */
	content_hash?: string;
	created_at?: string;
	updated_at: string;
}

/** An attachment change row applied by `applyAttachmentChange`, sourced from
 *  the op-log feed (`crdt_catchup_since` → `applyOp`). */
export interface AttachmentChange {
	path: string;
	mime_type: string;
	size_bytes: number;
	mtime: number;
	updated_at: string;
	deleted: boolean;
	/** Server's opaque content hash, when the source carried one. Recorded as
	 *  `FileSyncState.serverHash` so the next broadcast for this path can be
	 *  answered without re-downloading the blob. */
	content_hash?: string;
}

/** A single entry in the sync manifest (path + content hash). */
export interface ManifestEntry {
	/** Stable server note_id (backend render_manifest projects it, T3.6+). The
	 *  authoritative id->path source the plugin reconciles noteIdMap from so
	 *  inbound CRDT frames (keyed by note_id) can resolve a disk path. Optional
	 *  to tolerate a pre-T3.6 self-host backend that omitted it. */
	id?: string;
	path: string;
	content_hash: string;
	version?: number;
	/** Vault-global change seq of the row's last write (Phase E1 #1065) — the
	 *  integer-diff validation hook. Optional: a pre-E1 backend omits it. */
	seq?: number;
	/** CRDT head fingerprint (notes only, Phase E1) — equality with the
	 *  locally-recorded crdtHead proves a live-bound doc converged without
	 *  content transfer. Optional: pre-E1 backend / attachment rows omit it. */
	crdt_head?: string;
}

/** Per-file sync metadata tracked by the plugin. */
export interface FileSyncState {
	/** FNV-1a 32-bit content hash of last synced content. */
	hash: number;
	/** Server version counter (monotonic, from backend). */
	version?: number;
	/** Last server content_hash seen for this path (opaque HMAC, from push
	 *  responses / changes pages / broadcasts). Never computed locally. */
	serverHash?: string;
	/** An attachment's uploads that got no answer (`hash` form): the server may
	 *  hold any of them. Gone with the next recorded `hash`, except those sent
	 *  after a version of our own that comes back down. */
	sentHashes?: number[];
	/** Heal pushes this device made for `rowHash` after a 410 blob_missing,
	 *  and whether the outcome is final (healed, or refused for good). Bounds
	 *  re-uploads of a lost blob per row hash; see SyncEngine.handleBlobMissing. */
	blobHeal?: { rowHash: string; attempts: number; done: boolean };
	/** Last CRDT head marker (sha256(state_vector) url-b64) synced for this
	 *  path via cold-receive. Separate namespace from serverHash (which is the
	 *  /changes content_hash). Absent = never cold-synced. */
	crdtHead?: string;
	/** Per-path high-water mark of the vault-global change `seq` observed for
	 *  this path (live fan-out ops and replayed rows). Used ONLY to reject
	 *  OLDER rows for the same path in catch-up (a replayed/enumerated row at
	 *  or below this mark is history, not divergence — backfilling it reverts
	 *  newer live-applied content). Never advances the global replay cursor. */
	seq?: number;
	/** The server listed this path as a note, under this device's id for it,
	 *  while disk held the text the row records. Says only that the server had
	 *  the note (see SyncEngine.hasServerNoteProof), nothing about content. */
	serverNote?: true;
	/** Set by a LOCAL rename until its relocating `crdt_create` is acked: the
	 *  server still holds the note at the old path (see SyncEngine.renamePath). */
	relocating?: true;
	/** The note changed type, and the server's state in the new one is still to be
	 *  fetched (SyncEngine.heldForServer). The feed does not bring it again. */
	stateOwed?: true;
	/** With `relocating`: the note and the paths it left. A restart loses the
	 *  rename's fence and claim; they are rebuilt from this
	 *  (SyncEngine.restoreLocalMoves). Absent on rows from 1.46.1 and older. */
	movedFrom?: { id: string; paths: string[] };
	/** Only in the saved rows: the note whose file is at this path on its way to
	 *  another one. By then the id map gives the path to the next note, or to none,
	 *  and after a restart nothing else says whose file it is
	 *  (SyncEngine.adoptOwners). A row that went ahead of its file is saved here, at
	 *  the file's path (#978). Absent on rows of older versions: the path decides. */
	owner?: string;
	/** `hash: 0` set on purpose, not a head-only placeholder. `true`: the
	 *  server dropped a frame, so re-send (`clearPushedBaselineForId`).
	 *  `"never_sent"`: a kept note queued for its first upload
	 *  (`resendUnprovenNotes`, SyncEngine.awaitsUpload). `"undecided"`: the
	 *  doc holds the server's first text and the file this device's own, not
	 *  settled yet. Only `SyncEngine.settleUndecided` clears that one; the
	 *  others end with the next recorded hash (`patchSyncedRow`, or a
	 *  whole-row stamp). */
	unbanked?: true | "never_sent" | "undecided";
	/** With `"undecided"`: the file's text is an older one no sync recorded, and it
	 *  could not be saved yet. It goes to the folder for replaced notes, not into
	 *  a conflict copy (`SyncEngine.saveReplaced`). */
	oldText?: true;
	/** This note holds local text the server has not confirmed. `hash` says only
	 *  what the note's doc took from disk, never that the server has it. Written
	 *  with the row, so a crash cannot keep one without the other. Cleared only
	 *  by a server confirmation (see SyncEngine.settleRow), never by a send or
	 *  a skipped push. Absent on rows of older versions: confirmed, unless the
	 *  registry's resend list has the note. */
	unconfirmed?: true;
	/** A save of this note went over REST (past the socket's size limit), and its
	 *  Y.Doc has not been seen to hold that text yet. Until then the doc may be
	 *  older than the file: nothing is folded into it, and it writes nothing
	 *  over the file (see SyncEngine.flushBehindSave). */
	docBehind?: true;
	/** The merge base that was recorded together with `hash`
	 *  (`ProviderRegistry.baseMark`). Absent: `hash` was recorded without one, so
	 *  the note's doc may lack that text, or by an older version. */
	baseMark?: string;
}

/** A single entry in the sync log ring buffer. */
export interface SyncLogEntry {
	timestamp: Date;
	action: "push" | "pull" | "delete" | "conflict" | "skip" | "error";
	path: string;
	result: "ok" | "error" | "skipped";
	error?: string;
	details?: string;
}

export type SyncIssueCategory =
	| "too_large"
	| "unsupported"
	| "auth"
	| "server"
	| "network"
	| "conflict"
	/** The copy that keeps this device's text could not be written. */
	| "copy_failed"
	/** The server already holds this name (another note or folder). */
	| "name_taken"
	| "needs_pro"
	| "quota"
	/** Its folder would be one more than the plan allows. Held, then re-sent. */
	| "folder_limit"
	| "frontmatter"
	| "blob_missing"
	| "other";

/** A file the sync engine could not push or pull. Persisted across reloads
 *  so the user has a stable list of "what's broken and why" instead of
 *  failures vanishing into the offline queue. */
export interface SyncIssue {
	/** Listed by the storage hold, never sent: tried again once the hold ends. */
	unsent?: boolean;
	path: string;
	kind: "note" | "attachment";
	category: SyncIssueCategory;
	/** HTTP status if the failure was an HTTP response. */
	status?: number;
	message: string;
	/** File size in bytes — set when category is "too_large". */
	sizeBytes?: number;
	/** Billing/upgrade URL — set when category is "needs_pro". */
	upgradeUrl?: string;
	/** The file's size, mtime and plan when it was refused for good
	 *  (`parkStamp`): an attachment the server will not take, or a note whose
	 *  name is taken. While they match, the file is not re-pushed. */
	parkedAt?: string;
	/** Structured parse failure detail — set when category is "frontmatter". */
	parseReason?: ParseReason;
	/** The row content_hash a 410 blob_missing was recorded against, when
	 *  known. Lets the pending-heal drain tell a still-current row from one
	 *  that moved on. */
	rowHash?: string;
	firstFailedAt: number;
	lastFailedAt: number;
	attempts: number;
}

/** Vault information returned by GET /vaults */
export interface VaultInfo {
	id: string;
	name: string;
	slug: string;
	is_default: boolean;
	created_at: string;
}

export interface SyncPlan {
	vaultName: string;
	serverNoteCount: number;
	serverAttachmentCount: number;
	serverFolderCount: number;
	localNoteCount: number;
	localAttachmentCount: number;
	localFolderCount: number;
	/** Every syncable path that currently exists locally. Used by the deletion
	 *  preview tree to decide whether a folder is fully going away or just
	 *  losing some leaves. */
	localPaths: string[];
	/** Every path the server has in this vault. Same role as localPaths, for
	 *  the push-all-delete-remote preview. */
	serverPaths: string[];
	toPush: { notes: string[]; attachments: string[] };
	toPull: { notes: string[]; attachments: string[] };
	conflicts: string[];
	toDeleteLocal: string[];
	toDeleteRemote: string[];
	/** Files (notes + attachments) present on either side but skipped by the
	 *  ignore list, counted once per path. Every other count and list above
	 *  already excludes them; this keeps the totals explainable. */
	ignoredCount: number;
}

export interface SyncProgress {
	phase: "deleting" | "pushing" | "pulling" | "attachments" | "complete";
	current: number;
	total: number;
	failed: number;
	/** Plan-gated / informational attachments that were skipped (not failures).
	 *  Counted separately from `failed` so the completion summary can show a
	 *  three-way ✓ synced · ⤳ skipped (plan) · ✕ failed tally. Optional —
	 *  non-complete phases and older callers omit it (treated as 0). */
	skipped?: number;
	/** "pulling" only: live files found already current on this device, so
	 *  nothing was downloaded for them. Never part of `current`, which counts
	 *  downloads (the plan's unit, the recap's number). Absent when 0. */
	checked?: number;
	/** Current file being processed (optional, for display). */
	currentPath?: string;
}

/** 409 conflict response from the server when expected_version mismatches. */
export interface VersionConflictResponse {
	conflict: true;
	/** Present when the 409 is a delete-wins refusal (backend: a create at a
	 *  path deleted within the window with identical content). No server_note
	 *  accompanies it — the client converges by trashing its local copy. */
	reason?: "recently_deleted";
	server_note: {
		id: string;
		path: string;
		title: string;
		content: string;
		content_hash?: string;
		folder: string;
		tags: string[];
		mtime: number;
		created_at: string;
		updated_at: string;
		version: number;
		parse_status?: "ok" | "degraded";
		parse_reason?: ParseReason | null;
	};
}

/** Response from GET /sync/manifest */
export interface ManifestResponse {
	notes: ManifestEntry[];
	attachments: ManifestEntry[];
	total_notes: number;
	total_attachments: number;
	/** Cursor-pull bootstrap watermark (backend PR B1) — the change seq the
	 *  manifest reflects, used to seed the cursor for the first delta pull. */
	change_seq?: number;
	/** Phase E1 (#1065): true when `?since_seq=` matched the server watermark —
	 *  nothing changed, and the notes/attachments body is OMITTED. */
	unchanged?: boolean;
	/** Engram#2523 S4: every live folder row (folder-ops servers only). */
	folders?: { id: string; parent_id: string | null; name: string }[];
}

/** Response from POST /api/vaults/register */
export interface VaultRegistrationResponse {
	id: string;
	name: string;
	slug: string;
	is_default: boolean;
}

/** Result of reconciliation — files that differ between local and server. */
export interface ReconcileResult {
	missing: string[];
	diverged: string[];
	extraOnServer: string[];
}

/** Why the SyncPreviewModal opened. Controls header copy.
 *  - "first-time": user has never accepted a sync gate before.
 *  - "vault-switch": gate fingerprint exists but doesn't match (vault/account changed).
 *  - "review": gate already accepted; user re-opened (Sync Center, status bar). */
export type SyncPreviewContext = "first-time" | "vault-switch" | "review";

/** User's chosen sync direction in the SyncPreviewModal.
 *  Drives dispatch in main.ts → runSyncFromChoice. */
export type SyncChoice =
	| "smart-merge"
	| "pull-all-delete-local"
	| "pull-all-keep-local"
	| "push-all-delete-remote"
	| "push-all-keep-remote"
	| "cancel"
	| "change-vault";

/** Subset of SyncChoice values that delete data on either side. Used by the
 *  modal to gate behind the typed-DELETE confirm view. */
export const DESTRUCTIVE_CHOICES = new Set<SyncChoice>([
	"pull-all-delete-local",
	"push-all-delete-remote",
]);
