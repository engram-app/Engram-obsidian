/**
 * Engram HTTP client.
 *
 * Uses Obsidian's requestUrl() which bypasses CORS and works on mobile.
 */

import { type RequestUrlResponse, requestUrl } from "obsidian";
import { AttachmentDeleteBatcher } from "./attachment-delete-batcher";
import {
	AttachmentTransfer,
	baseField,
	DirectFallback,
	type StorageFetch,
} from "./attachment-transfer";
import type { AuthProvider } from "./auth";
import { interpretHealthProbe, type PreflightResult } from "./auth-state";
import {
	errorBody,
	headerLookup,
	isHttpStatus,
	NotAuthenticatedError,
	rateLimitOf,
	rawMessage,
	redactSecrets,
	statusOf,
} from "./error-util";
import { t } from "./i18n";
import type { LegalNotice } from "./legal-notices";
import { parseLimitExceededError } from "./limit-error";
import { BeaconBuffer } from "./observability/beacon";
import { newTraceContext } from "./observability/traceGen";
import type { BillingUsage } from "./plan-usage";
import { pluginVersion } from "./plugin-version";
import { type PushLogsResult, type RemoteLogEntry, rlog } from "./remote-log";
import type {
	AttachmentDetail,
	AttachmentResponse,
	DeleteResponse,
	ManifestResponse,
	NoteDetail,
	NoteResponse,
	SearchResponse,
	VaultInfo,
	VaultRegistrationResponse,
	VersionConflictResponse,
} from "./types";
import {
	clearUpgradeRefusal,
	isUpgradeRequired,
	notifyUpgradeRequired,
	parseRefusal,
	type RefusalProbe,
	upgradeRequiredError,
} from "./upgrade-required";
import { isNewerVersion } from "./version-compare";
import { whenWasmCore } from "./wasm-core";
import { RequestTimeoutError, withTimeout } from "./with-timeout";

// Moved to base64.ts (the transfer code needs them without this module);
// re-exported so existing importers are unaffected.
export { arrayBufferToBase64, arrayBufferToBase64Js, base64ToArrayBuffer } from "./base64";
// Moved to with-timeout.ts for the same reason (wasm-core.ts needs it).
export { RequestTimeoutError, withTimeout } from "./with-timeout";

/** Slugs must match the backend's Engram.Feedback; it 422s anything else. */
export type FeedbackCategory = "bug" | "idea" | "confusing" | "love";

export interface FeedbackFields {
	message: string;
	category: FeedbackCategory | null;
	/** 1 (very unhappy) to 5 (very happy). */
	mood: number | null;
	contactOk: boolean;
}

/** `ping()` reply. `rateLimited` (429, or 503 with Retry-After) is a busy
 *  server, never an auth failure; `retryAfterMs` is what it asked for. */
export interface PingResult {
	ok: boolean;
	error?: string;
	rateLimited?: boolean;
	retryAfterMs?: number;
}

/** `POST /folders` reply. `folders`: root-first ancestor chain with server
 *  ids, present only on a folder-ops server (Engram#2523 S4). */
export type CreateFolderResponse = {
	folder: { name: string; count: number };
	folders?: { id: string; parent_id: string | null; name: string }[];
};

/** `POST /folders/batch`: `input` as sent, `name` as stored (sanitized). */
export type CreateFoldersResponse = {
	folders: { input: string; name: string; count: number }[];
	rejected: string[];
};

/** `POST /folders/batch` takes at most this many folders per call. */
export const MAX_BATCH_FOLDERS = 500;

/** `POST /attachments/hash-match` takes at most this many pairs per call
 *  (the server's `Engram.Batch.batch_request_max/0`). */
export const ATTACHMENT_HASH_MATCH_MAX = 500;

/** A `POST /notes` body over this many characters gets the transfer deadline. A
 *  smaller one keeps the short deadline, so a dead line shows soon. */
const LARGE_NOTE_BODY = 1024 * 1024;
/** `GET /notes/<path>`, the read of a whole note. */
const NOTE_READ = /^\/notes\/(?!by-id\/|changes(?:\?|$))/;

export class EngramApi {
	/** Deadline for note/metadata requests. Instance fields (not consts) so
	 *  tests can shrink them; attachments get a longer one — a large upload on
	 *  a slow link legitimately outlives the note deadline. */
	requestTimeoutMs = 15_000;
	attachmentTimeoutMs = 120_000;

	/** In-flight sendRequest calls, so a channel-disconnect signal can probe
	 *  for wedged connections and fail them early (see failWedgedRequests). */
	private readonly inflight = new Set<{
		startedAt: number;
		abandon: (e: Error) => void;
		shielded: boolean;
	}>();

	/** Single-flight latch for failWedgedRequests (see there). */
	private wedgeProbeInFlight = false;

	private vaultId: string | null = null;
	private deviceId: string | null = null;
	private authProvider: AuthProvider | null = null;
	// Dark-launch gate for distributed tracing. Disabled cost must stay a
	// single boolean check, see sendRequest.
	private tracingEnabled = false;
	/** The server advertised `features.raw_attachment_upload` on its user-topic
	 *  join reply. Off until it says so: a self-hosted backend can be older
	 *  than this plugin. */
	private rawAttachmentUpload = false;
	/** Whether this backend has said anything about raw uploads yet (join
	 *  reply, or a refusal proving it can't). Until then a file too big for
	 *  base64 JSON waits rather than 413 and park. */
	private rawAttachmentUploadKnown = false;
	/** Same, for `features.raw_attachment_download` (`GET ?raw=1` + metadata
	 *  headers instead of a base64 JSON body). */
	private rawAttachmentDownload = false;
	/** The backend's release from `/api/health`, re-learned on every user-topic
	 *  join (`learnServerVersion`). Null while unknown. */
	private serverVersion: string | null = null;
	// Cached from the most recent sendRequest call so the beacon transport
	// thunk (invoked later, on the buffer's own flush timer) can post with a
	// still-valid token without re-awaiting the auth provider.
	private lastToken = "";
	/** Coalescing beacon buffer for `obsidian.push` spans. Transport thunk
	 *  returns null (drop, no network) whenever tracing is disabled. */
	readonly beacon: BeaconBuffer;

	constructor(
		private baseUrl: string,
		private apiKey: string,
	) {
		this.baseUrl = EngramApi.normalizeBaseUrl(baseUrl);
		this.beacon = new BeaconBuffer(() => {
			// No credential = drop the batch. The beacon posts with window.fetch,
			// so it bypasses the getAuthToken guard and would 401 on its own.
			if (!this.tracingEnabled || !this.lastToken || isUpgradeRequired()) return null;
			return {
				baseUrl: this.baseUrl,
				token: this.lastToken,
				vaultId: this.getActiveVaultId() ?? "",
				deviceId: this.deviceId ?? "",
			};
		});
	}

	/** Enable/disable trace header injection + the obsidian.push beacon. When
	 *  false, sendRequest does no id generation, no timing capture, no header,
	 *  and enqueues nothing: cost is exactly one boolean check. */
	setTracingEnabled(enabled: boolean): void {
		this.tracingEnabled = enabled;
	}

	setRawAttachmentUpload(enabled: boolean): void {
		this.rawAttachmentUpload = enabled;
		this.rawAttachmentUploadKnown = true;
	}

	setRawAttachmentDownload(enabled: boolean): void {
		this.rawAttachmentDownload = enabled;
	}

	/** The server advertised `features.direct_attachments` for this
	 *  connection's credential: attachments go straight to storage, sealed
	 *  here (attachment-transfer.ts). Off until it says so, and every direct
	 *  failure the spec lists falls back to the server route per file. */
	private directAttachments = false;
	/** `features.chunked_attachment_upload`: the server's parts route, for a
	 *  file over the single-request ceiling when direct is off or refused. */
	private chunkedAttachmentUpload = false;

	/** The server advertised `features.attachment_base_hash`: it compares an
	 *  upload's `base_hash` with the live version. Until then none is sent. */
	private attachmentBaseHash = false;

	setAttachmentBaseHash(enabled: boolean): void {
		this.attachmentBaseHash = enabled;
	}

	/** Whether uploads carry the version they replace. */
	sendsAttachmentBase(): boolean {
		return this.attachmentBaseHash;
	}

	setDirectAttachments(enabled: boolean): void {
		this.directAttachments = enabled;
	}

	/** The socket's `attachment_formats` ([2] or [2, 3]): a direct upload
	 *  seals v3 only when the server lists it (undefined: v2). */
	setAttachmentFormats(formats: unknown): void {
		this.transfer.setAttachmentFormats(formats);
	}

	setChunkedAttachmentUpload(enabled: boolean): void {
		this.chunkedAttachmentUpload = enabled;
	}

	/** Attachment transfer requests that ended, ever. A waiter reads its movement
	 *  to tell a large file on its way from a transfer that hangs. A failed one
	 *  counts: its fallback request gets a deadline of its own. */
	transferSteps = 0;

	/** Direct and chunked transfer over this client's auth and timeouts. */
	readonly transfer = new AttachmentTransfer(
		(method, path, body) => this.request(method, path, body),
		(req) => this.storageFetch(req),
	);

	/** One request to a presigned storage URL: no Engram auth header, any
	 *  status resolved, and a transport error rethrown with the URL's secrets
	 *  redacted (requestUrl puts the URL in some of its messages). */
	private readonly storageFetch: StorageFetch = async (req) => {
		// The transport error is not kept as a `cause`: its message can hold the
		// presigned URL, and a cause would carry it to every log that walks it.
		let failure: string;
		try {
			const resp = await withTimeout(
				requestUrl({
					url: req.url,
					method: req.method,
					headers: req.headers,
					body: req.body,
					throw: false,
				}),
				this.attachmentTimeoutMs,
			);
			return {
				status: resp.status,
				arrayBuffer: resp.status < 300 ? resp.arrayBuffer : new ArrayBuffer(0),
				text: "",
			};
		} catch (e) {
			failure = redactSecrets(rawMessage(e));
		} finally {
			this.transferSteps += 1;
		}
		throw new Error(`Storage ${req.method} failed: ${failure}`);
	};

	/** The one place the active vault changes. The auth provider holds its own
	 *  copy (it is built with the vault), so a switch moves it too: otherwise
	 *  REST keeps the old vault while the socket joins the new one. Clearing
	 *  does NOT reach the provider: a request with no X-Vault-ID is served from
	 *  the user's DEFAULT vault, so naming the gone vault (a 404) is the safe
	 *  failure. Sync itself is blocked when the vault is cleared. */
	setVaultId(id: string | null): void {
		this.vaultId = id;
		if (id) this.authProvider?.setVaultId?.(id);
	}

	/** Set the per-install device id sent as X-Device-Id on every REST call
	 *  (used for delete-broadcast echo suppression, #970). */
	setDeviceId(id: string | null): void {
		this.deviceId = id && id.length > 0 ? id : null;
	}

	setAuthProvider(provider: AuthProvider | null): void {
		this.authProvider = provider;
		// The cached beacon token belongs to the old credential source; keeping
		// it would let a pending beacon batch post it under the new identity.
		this.lastToken = "";
	}

	getActiveVaultId(): string | null {
		if (this.authProvider) {
			return this.authProvider.getVaultId();
		}
		return this.vaultId;
	}

	/** The credential for the next request, or a throw when there isn't one.
	 *
	 *  An empty token would go out as `Authorization: Bearer ` — the HTTP layer
	 *  strips trailing whitespace from field values, so the server receives a
	 *  bare `Bearer`, fails the `"Bearer " <> token` match in the Auth plug and
	 *  logs `reason=no_auth`. An unlinked install (authProvider nulled by
	 *  clearAuthAndPromptRelink / a backend switch, empty apiKey) otherwise
	 *  loops those 401s forever across folder pushes, log pushes and beacons —
	 *  including the log push carrying the complaint about the 401s. Failing
	 *  here instead keeps every one of those off the wire; a single guard in the
	 *  shared path covers all callers. */
	private async getAuthToken(): Promise<string> {
		const token = this.authProvider ? await this.authProvider.getToken() : this.apiKey;
		if (!token) {
			throw new NotAuthenticatedError("Not authenticated: no API key or access token");
		}
		return token;
	}

	/** Strip trailing slashes and append /api if not already present. Public:
	 *  the single normalizer for every surface that builds an API base
	 *  (device flow, OAuth token refresh) — copies of this logic once lived
	 *  inline at those sites. The channel's WS origin is the inverse shape
	 *  (strips /api); see wsOrigin in channel.ts. */
	static normalizeBaseUrl(url: string): string {
		const base = url.replace(/\/+$/, "");
		return base.endsWith("/api") ? base : `${base}/api`;
	}

	/** Probe an arbitrary candidate URL's `/api/health` WITHOUT committing it as
	 *  the active backend. Used by the self-hosted settings preflight so the user
	 *  gets background confirmation a URL points at a real Engram server before
	 *  they commit to it. No auth — `/health` is public. */
	static async probeHealth(rawUrl: string): Promise<PreflightResult> {
		const base = EngramApi.normalizeBaseUrl(rawUrl);
		try {
			const resp = await withTimeout(
				requestUrl({ url: `${base}/health`, method: "GET", throw: false }),
				10_000,
			);
			let body: unknown = null;
			try {
				body = resp.json;
			} catch {
				body = null;
			}
			return interpretHealthProbe(resp.status, body);
		} catch {
			return { kind: "unreachable" };
		}
	}

	updateConfig(baseUrl: string, apiKey: string): void {
		const normalized = EngramApi.normalizeBaseUrl(baseUrl);
		// A new backend has not said what it supports yet; its join reply will.
		// Same backend: keep them. saveSettings lands here on every write (OAuth
		// rotation included) while setupNoteStream reuses the live socket, so no
		// join reply would come to turn them back on.
		const switched = normalized !== this.baseUrl;
		if (switched) {
			this.rawAttachmentUpload = false;
			this.rawAttachmentUploadKnown = false;
			this.rawAttachmentDownload = false;
			this.attachmentBatchDelete = false;
			this.directAttachments = false;
			this.attachmentBaseHash = false;
			this.setAttachmentFormats(undefined);
			this.chunkedAttachmentUpload = false;
			this.serverVersion = null;
		}
		this.baseUrl = normalized;
		this.apiKey = apiKey;
		// A backend switch wipes every persisted token (withClearedAuth) for
		// exactly this reason: a pending beacon batch must never ship the old
		// backend's JWT to the new origin.
		this.lastToken = "";
		// Last, so a listener reacting to the clear never sees the old
		// backend's address or credentials on this client.
		if (switched) clearUpgradeRefusal();
	}

	/** Surface a `426` — this plugin is below the backend's minimum version —
	 *  and report whether that is what happened, so the caller rethrows the
	 *  original error unchanged. Nothing branches on a 426 programmatically;
	 *  the user-visible half is the notice, which latches to once per session.
	 *
	 *  Returning true short-circuits the generic per-request warn, so the ONE
	 *  record kept names the route. Two reasons that matters:
	 *
	 *  - 426 is a generic HTTP status. A proxy in front of a self-hosted backend
	 *    can emit a bare one for reasons unrelated to this feature, and the user
	 *    then gets "this plugin is too old" that updating cannot fix. Without
	 *    the route there is nothing to diagnose it from.
	 *  - `/api/logs` is itself on the vault-scoped pipeline, so a below-floor
	 *    client 426s on its own log push. Warning per-request would have the
	 *    remote-log ring re-buffering nothing but its own refusals.
	 *
	 *  The route is folded into the latched warn rather than dropped, because
	 *  the latch already bounds it to one line per session. */
	private noteIfUpgradeRequired(
		e: unknown,
		status: number | undefined,
		method: string,
		path: string,
	): boolean {
		if (status !== 426 && status !== 403) return false;
		const r = parseRefusal(errorBody(e));
		// The backend sends the wait as a `retry-after` HEADER, never in the body.
		// Read raw: `retryAfterMs` clamps to 5 min (a 429 backoff), which would turn
		// the backend's hour into a 10-minute probe cadence.
		const raw = headerLookup((e as { headers?: Record<string, string> }).headers)(
			"retry-after",
		);
		const retryAfterS = raw && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : null;
		// The backend refuses a paused account with HTTP 403 (`account_paused`),
		// the version floor with 426. Any OTHER 403 (permission denied, ...)
		// is not a refusal and must not latch.
		if (status === 403 && !(r.confirmed && r.kind === "account_paused")) return false;
		notifyUpgradeRequired(r.minVersion, { method, route: beaconRoute(path) }, r.confirmed, {
			kind: r.kind,
			retryAfterS,
			updateTo: r.updateTo,
		});
		return true;
	}

	/** The refusal self-recheck's probe (upgrade-required.ts): the cheapest
	 *  authed GET, sent past the local refusal guard. Only a 2xx is `clear`; a
	 *  426 is still `refused`; anything else (5xx, timeout, 401, offline) teaches
	 *  nothing, so it is `unknown` and can never clear or enter a refusal. */
	async probeRefusal(): Promise<RefusalProbe> {
		try {
			// Vault-scoped on purpose: GET /vaults sits outside `:authed_api`, so it
			// answers 200 to a paused or too-old client and would falsely clear.
			await this.request("GET", "/folders", undefined, undefined, true);
			return "clear";
		} catch (e) {
			return statusOf(e) === 426 ? "refused" : "unknown";
		}
	}

	/** Send free-form feedback from the plugin's Feedback tab. */
	async sendFeedback(feedback: FeedbackFields, appVersion: string): Promise<void> {
		await this.request("POST", "/feedback", {
			kind: "general",
			message: feedback.message,
			...(feedback.category ? { category: feedback.category } : {}),
			...(feedback.mood ? { mood: feedback.mood } : {}),
			contact_ok: feedback.contactOk,
			source: "plugin",
			app_version: appVersion,
		});
	}

	private async request(
		method: string,
		path: string,
		body?: unknown,
		extraHeaders?: Record<string, string>,
		bypassRefusal = false,
	): Promise<RequestUrlResponse> {
		// A 426 is permanent until the plugin is updated, which means a reload.
		// Once refused (here or on a socket join), every later call would 426
		// too: refuse locally instead of sending. Without this the remote logger
		// re-buffered each refused batch and retried it forever (1,330 POST
		// /api/logs in 12h from one install, 2026-10-18).
		if (!bypassRefusal && isUpgradeRequired()) throw upgradeRequiredError();
		try {
			return await this.sendRequest(method, path, body, extraHeaders);
		} catch (e) {
			const status = statusOf(e);
			// 402 = tier limit exceeded. Convert to a typed error carrying the
			// structured body (reason / limit_key / limit / current / upgrade_url)
			// so callers can route on reason (toast handler, Sync Center) without
			// re-parsing JSON. Placed BEFORE the 401 retry and generic-throw paths
			// so 402 always gets the rich error — see spec §4.6.
			if (status === 402) {
				throw parseLimitExceededError(e);
			}
			if (this.noteIfUpgradeRequired(e, status, method, path)) {
				// A 403 pause becomes the local 426-shaped refusal so every
				// caller's existing "refused: hold, don't fail" routing applies.
				throw status === 403 ? upgradeRequiredError() : e;
			}
			// On 401, the cached access token may be stale (e.g. server-side TTL
			// shorter than the expires_in we trusted). Invalidate and retry once
			// with a freshly-refreshed token. Static-key providers have no
			// recovery path, so retry only when invalidateAccessToken is supported.
			if (status === 401 && this.authProvider?.invalidateAccessToken) {
				this.authProvider.invalidateAccessToken();
				// Single-shot retry (recursing into request() could 401-loop), but it
				// must keep the 402 mapping and failure logging of the primary path —
				// a 401-then-402 (token refresh revealing a lapsed plan) otherwise
				// escapes as a raw rejection and is retried forever instead of parked.
				try {
					return await this.sendRequest(method, path, body, extraHeaders);
				} catch (e2) {
					const retryStatus = statusOf(e2);
					if (retryStatus === 402) {
						throw parseLimitExceededError(e2);
					}
					// 426 must be handled here too, for the same reason 402 is.
					// `Auth` runs BEFORE `RequirePluginVersion` server-side, so a
					// stale cached token yields 401-then-426 — i.e. every launch
					// that refreshes a token puts the version refusal on THIS
					// path, not the primary one. Missing it here made the notice
					// unreachable in the single most likely real-world shape.
					if (this.noteIfUpgradeRequired(e2, retryStatus, method, path)) {
						throw retryStatus === 403 ? upgradeRequiredError() : e2;
					}
					if (path !== LOGS_ROUTE)
						rlog().warn(
							"api",
							`${method} ${beaconRoute(path)} failed after 401 retry — status=${retryStatus ?? "none"} vault=${this.vaultId ?? "none"}`,
						);
					throw e2;
				}
			}
			// Log every non-2xx with method/status/vault so failures are legible
			// (a 404 here meaning "token's user doesn't own this vault" is easy
			// to misread as a missing note otherwise). Token itself is never logged.
			// Never for the log push itself: its failure would feed its own buffer.
			if (path !== LOGS_ROUTE)
				rlog().warn(
					"api",
					`${method} ${beaconRoute(path)} failed — status=${status ?? "none"} vault=${this.vaultId ?? "none"}`,
				);
			throw e;
		}
	}

	private async sendRequest(
		method: string,
		path: string,
		body?: unknown,
		extraHeaders?: Record<string, string>,
	): Promise<RequestUrlResponse> {
		const token = await this.getAuthToken();
		this.lastToken = token;
		// Scope tracing to mutations only: GET requests are zero-cost (no tracing).
		// Gate BEFORE any tracing work: disabled or GET = one boolean check, nothing else.
		// No id generation, no header, no timing capture, no network.
		const traced = this.tracingEnabled && method.toUpperCase() !== "GET";
		const trace = traced ? newTraceContext() : null;
		const startUs = trace ? Date.now() * 1000 : 0;
		const headers: Record<string, string> = {
			Authorization: `Bearer ${token}`,
			...(trace ? { traceparent: trace.traceparent } : {}),
			...extraHeaders,
		};
		// Use the *active* vault (OAuth provider's bound vault, or the raw field
		// for API-key auth) — NOT the raw this.vaultId. For OAuth installs the
		// field can be empty while the provider holds the real vault, which made
		// vault-scoped REST calls (notably /search) fall back to the user's
		// default vault server-side (VaultPlug defaults when X-Vault-ID is absent).
		// A caller that captured its vault earlier (batched attachment deletes)
		// pins it; the active vault may have moved on since.
		const activeVaultId = extraHeaders?.["X-Vault-ID"] ?? this.getActiveVaultId();
		if (activeVaultId) {
			headers["X-Vault-ID"] = activeVaultId;
		}
		if (this.deviceId) {
			headers["X-Device-Id"] = this.deviceId;
		}
		// Reported so the backend can refuse clients below its compatibility
		// floor (426 plugin_upgrade_required). Omitted, never sent empty — see
		// plugin-version.ts.
		const version = pluginVersion();
		if (version) {
			headers["X-Plugin-Version"] = version;
		}
		const raw = body instanceof ArrayBuffer;
		if (body !== undefined) {
			headers["Content-Type"] = raw ? "application/octet-stream" : "application/json";
		}
		// Deadline classes. Only actual byte transfers earn 120s. Attachments:
		// upload (POST /attachments) and download (GET /attachments/<path>).
		// And whole large notes, below.
		// Everything else is note/metadata traffic on the short deadline —
		// the REST bulk-page class (batch push, change feeds) died with the
		// socket-only migration (#304).
		const attachmentTransfer =
			(path.startsWith("/attachments") &&
				path !== "/attachments/batch-delete" &&
				path !== "/attachments/rename" &&
				(method === "POST" || method === "GET")) ||
			// Parts and the direct batch calls: an 8 MiB part, or a complete
			// that has storage assemble up to 50 files.
			path.startsWith("/attachment-uploads");
		const payload = raw ? body : body !== undefined ? JSON.stringify(body) : undefined;
		// A note over the socket's limit is a transfer too. Known by its size on the
		// way up; on the way down (`getNote`) only the answer would tell.
		const noteTransfer =
			(path === "/notes" &&
				typeof payload === "string" &&
				payload.length > LARGE_NOTE_BODY) ||
			(method === "GET" && NOTE_READ.test(path));
		const transfer = attachmentTransfer || noteTransfer;
		const timeoutMs = transfer ? this.attachmentTimeoutMs : this.requestTimeoutMs;
		const pending = requestUrl({
			url: `${this.baseUrl}${path}`,
			method,
			headers,
			body: payload,
			throw: false,
		}).then(throwIfHttpError);
		let abandonReject: (e: Error) => void = () => {};
		const abandoned = new Promise<never>((_, rej) => {
			abandonReject = rej;
		});
		// `shielded`: a slow-but-healthy transfer legitimately hangs
		// past the probe age, so the wedge probe must never abort it — its own
		// 120s deadline is the only ceiling. (Bulk pages are NOT shielded:
		// ponytail — a WS flap can abort a slow healthy bulk page, which just
		// retries; shielding them would regress the wedged-pull fast recovery.)
		const entry = {
			startedAt: Date.now(),
			abandon: abandonReject,
			shielded: transfer,
		};
		this.inflight.add(entry);
		try {
			return await withTimeout(Promise.race([pending, abandoned]), timeoutMs);
		} finally {
			this.inflight.delete(entry);
			if (attachmentTransfer) this.transferSteps += 1;
			// Fire-and-forget: enqueue is O(1), touches no network on this path
			// (the buffer batches/flushes on its own timer), and never blocks or
			// fails the request above, including on the error path, so a failed
			// push still yields a trace.
			if (trace) {
				const noteId = beaconNoteId(path);
				this.beacon.enqueue({
					trace_id: trace.traceId,
					parent_span_id: trace.spanId,
					name: "obsidian.push",
					start_us: startUs,
					end_us: Date.now() * 1000,
					attributes: {
						"engram.surface": "obsidian",
						"engram.event_type": method.toLowerCase(),
						// Which note and which route — the 2026-07-14 deaf-note hunt
						// stalled on beacons that carried neither. note_id is a
						// non-sensitive UUID; route has UUIDs collapsed to :id so its
						// cardinality stays bounded.
						...(noteId ? { "engram.note_id": noteId } : {}),
						"engram.route": beaconRoute(path),
					},
				});
			}
		}
	}

	/** Fail in-flight requests older than maxAgeMs IF a fresh /health probe
	 *  answers while they still hang — proof the connection they rode is wedged
	 *  (half-open after a deploy drain), not that the server is down. Called on
	 *  channel disconnect (the earliest wedge signal the plugin gets), so
	 *  recovery runs in ~probe time instead of the full request deadline. If
	 *  the probe fails, the server may be genuinely unreachable: leave the
	 *  requests to their normal deadline. Returns how many were failed. */
	async failWedgedRequests(maxAgeMs = 4_000): Promise<number> {
		// Single-flight: reconnect flaps fire this repeatedly; concurrent probes
		// would double-count the same stale entries.
		if (this.wedgeProbeInFlight) {
			return 0;
		}
		this.wedgeProbeInFlight = true;
		try {
			const now = Date.now();
			const stale = [...this.inflight].filter(
				(e) => !e.shielded && now - e.startedAt >= maxAgeMs,
			);
			if (stale.length === 0) {
				return 0;
			}
			if (!(await this.health())) {
				return 0;
			}
			let failed = 0;
			for (const e of stale) {
				// Delete BEFORE abandoning: sendRequest's finally-cleanup runs a
				// microtask later, so without this a racing settle could be
				// double-counted.
				if (this.inflight.delete(e)) {
					e.abandon(new RequestTimeoutError(maxAgeMs));
					failed++;
				}
			}
			if (failed > 0) {
				rlog().warn("api", `Failed ${failed} wedged request(s) after healthy probe`);
			}
			return failed;
		} finally {
			this.wedgeProbeInFlight = false;
		}
	}

	/** Health check — no auth required. Bounded like every other request: the
	 *  offline health-check loop awaits this, so a wedged probe would freeze
	 *  offline recovery. */
	async health(): Promise<boolean> {
		try {
			const resp = await withTimeout(
				requestUrl({
					url: `${this.baseUrl}/health`,
					method: "GET",
				}),
				this.requestTimeoutMs,
			);
			return resp.status === 200;
		} catch {
			return false;
		}
	}

	/** Learn the backend's release: one `/health` GET per user-topic join,
	 *  never per push. Forgotten first, so a failed or late probe leaves it
	 *  unknown, and a reply from a backend switched away from is dropped. */
	async learnServerVersion(): Promise<void> {
		const base = this.baseUrl;
		this.serverVersion = null;
		try {
			const resp = await withTimeout(
				requestUrl({ url: `${base}/health`, method: "GET", throw: false }),
				this.requestTimeoutMs,
			);
			const v = (resp.json as { version?: unknown } | undefined)?.version;
			if (this.baseUrl === base && typeof v === "string") this.serverVersion = v;
		} catch {
			// Unknown stays unknown: room-free pushes send the full state.
		}
	}

	/** Backend 0.59.0 (#2088, `apply_checked`) refuses a `crdt_doc_update`
	 *  whose base it lacks as `missing_dependencies`. Earlier ones ACK it and
	 *  park it as pending structs, so the edit is silently lost: they must keep
	 *  getting the full state. Unknown, unparseable or pre-release = false. */
	refusesUnappliableDocUpdate(): boolean {
		const v = this.knownServerVersion();
		return v !== null && !isNewerVersion("0.59.0", v);
	}

	/** True only when the backend's release is known and below `min`. Unknown,
	 *  unparseable or pre-release = false: never claim a server is too old on a
	 *  guess. */
	serverOlderThan(min: string): boolean {
		const v = this.knownServerVersion();
		return v !== null && isNewerVersion(min, v);
	}

	/** The learned release when it is a clean `x.y.z`, else null. */
	knownServerVersion(): string | null {
		const v = this.serverVersion;
		return v !== null && /^\d+\.\d+\.\d+$/.test(v) ? v : null;
	}

	/** Get the current authenticated user (id + email). Used to determine channel topic. */
	/** Plan caps AND current usage, for the Sync Center plan panel.
	 *
	 *  Advisory only, per the endpoint's own docstring: `Billing.check_limit/3`
	 *  and the plugs stay the authority, and a stale read here can never grant
	 *  anything. The one behaviour it steers is WHEN new notes are offered again
	 *  (`NotesCapGate.checkNotesRoom`); whether they are accepted is the server's.
	 *
	 *  Separate from the plan state on the channel join, which carries the caps
	 *  but no usage, and only refreshes on rejoin. Usage moves every time the
	 *  user writes a note, so it is fetched when the panel renders.
	 *
	 *  `"notes"` asks for the note count alone, which the server reads without
	 *  computing the rest. A server older than the parameter ignores it and
	 *  answers in full, so read only `usage.notes` from such a call. */
	async getBillingUsage(fields?: "notes"): Promise<BillingUsage> {
		const query = fields ? `?fields=${fields}` : "";
		const resp = await this.request("GET", `/billing/usage${query}`);
		const body = resp.json as Partial<BillingUsage> | undefined;
		if (!body || typeof body.usage !== "object" || body.usage === null) {
			// With the status: the server answered, it was not unreachable.
			throw Object.assign(new Error("Malformed /billing/usage response: missing usage"), {
				status: resp.status,
			});
		}
		return { tier: String(body.tier ?? "free"), usage: body.usage };
	}

	/** Pending legal changes (see legal-notices.ts). `[]` from a backend that
	 *  predates the field, or self-host, where there are none. */
	async getLegalNotices(): Promise<LegalNotice[]> {
		const resp = await this.request("GET", "/onboarding/status");
		const notices = (resp.json as { legal_notices?: unknown } | undefined)?.legal_notices;
		return Array.isArray(notices) ? (notices as LegalNotice[]) : [];
	}

	/** `locale` is the account's UI language: null when none is stored, absent
	 *  (undefined) on a backend older than the field. */
	async getMe(): Promise<{ id: string; email: string; locale?: string | null }> {
		const resp = await this.request("GET", "/me");
		const user = (resp.json as { user?: { id: string; email: string; locale?: string | null } })
			.user;
		// A shape mismatch (proxy error page, wrong server) must be a legible
		// error, not an opaque TypeError on a nested dereference.
		if (!user) throw new Error("Malformed /me response: missing user");
		return user;
	}

	/** Store the account's UI language (`PATCH /me`). */
	async setLocale(locale: string): Promise<void> {
		await this.request("PATCH", "/me", { locale });
	}

	/** Register this vault with the backend. Returns existing vault if client_id matches.
	 *  Throws with status 402 if user has reached their vault limit (free tier). */
	async registerVault(name: string, clientId: string): Promise<VaultRegistrationResponse> {
		const resp = await this.request("POST", "/vaults/register", {
			name,
			client_id: clientId,
		});
		return resp.json as VaultRegistrationResponse;
	}

	/** Fetch all vaults accessible by the current user. Throws the underlying
	 *  request error (with `.status` for HTTP responses) so callers can render
	 *  401/timeout/5xx distinctly from "successful empty list". */
	async listVaults(): Promise<VaultInfo[]> {
		const resp = await this.request("GET", "/vaults");
		const vaults = (resp.json as { vaults?: VaultInfo[] }).vaults;
		// NOT `?? []`: a malformed 200 must stay distinct from a genuine empty
		// list (see the doc comment above).
		if (!Array.isArray(vaults)) throw new Error("Malformed /vaults response: missing vaults");
		return vaults;
	}

	/** Authenticated ping — verifies both connectivity and API key. */
	async ping(): Promise<PingResult> {
		try {
			await this.request("GET", "/folders");
			return { ok: true };
		} catch (e: unknown) {
			const status = statusOf(e);
			if (status === 401 || status === 403) {
				return { ok: false, error: t("Invalid API key") };
			}
			// A busy server, not a bad credential: say so, and pass on what it
			// asked so the caller can wait instead of failing the sync
			// (2026-11-30: a 429 here was logged "Auth failed (429)").
			const limited = rateLimitOf(e, Date.now());
			if (limited) {
				return {
					ok: false,
					error: t("Too many requests. Wait a moment and try again."),
					rateLimited: true,
					...(limited.retryAfterMs !== undefined
						? { retryAfterMs: limited.retryAfterMs }
						: {}),
				};
			}
			// Surface the real HTTP status (e.g. a 404 from a stale token at the
			// wrong vault) instead of a blanket "Connection failed" — the status
			// is the difference between "server down" and "auth/vault mismatch".
			if (typeof status === "number") {
				return { ok: false, error: t("Request failed ({status})", { status }) };
			}
			return { ok: false, error: t("Connection failed") };
		}
	}

	/** Fill file creation times on notes that already exist server-side. One
	 *  bulk call per <=500 entries; the server only fills NULLs, so re-sends are
	 *  harmless. 404 on a backend that predates the endpoint. */
	async setNoteCtimes(entries: { path: string; ctime: number }[]): Promise<{ updated: number }> {
		const resp = await this.request("POST", "/notes/ctime", { entries });
		return resp.json as { updated: number };
	}

	/** Push a note to Engram.
	 *  When version is provided, the server uses optimistic concurrency control:
	 *  returns 409 with the current server state if the version doesn't match.
	 *  `clientId` carries a plugin-minted note_id (UUIDv7) for a note whose id
	 *  isn't yet known server-side — sent as the body `id` field, which the
	 *  server adopts as the note's primary key on first create (note_id-keyed
	 *  CRDT rework, Task 5). Harmless to send for an existing note: the server
	 *  already has an id and ignores it. */
	async pushNote(
		path: string,
		content: string,
		mtime: number,
		version?: number,
		clientId?: string,
		baseHash?: string,
		ctime?: number,
	): Promise<NoteResponse | VersionConflictResponse> {
		const body: Record<string, unknown> = { path, content, mtime };
		// File creation time (seconds). Omitted when unknown so the server keeps
		// whatever it has; older backends ignore the key.
		if (ctime !== undefined) body.ctime = ctime;
		if (version !== undefined) body.version = version;
		if (clientId !== undefined) body.id = clientId;
		// CAS guard (backend v0.5.642): the server content_hash this client last
		// synced. A stale base 409s instead of merging — a client that missed a
		// delivery must not "convergently" delete content it never saw.
		if (baseHash !== undefined) body.base_hash = baseHash;
		try {
			const resp = await this.request("POST", "/notes", body);
			return resp.json as NoteResponse;
		} catch (e) {
			if (isHttpStatus(e, 409)) {
				const err = e as { json?: VersionConflictResponse; text?: string };
				if (err.json) return err.json;
				if (err.text) {
					// A mangled 409 body (proxy error page, truncation) must stay a
					// classifiable conflict, not become a bare SyntaxError with no
					// .status that callers misread as connection loss.
					try {
						return JSON.parse(err.text) as VersionConflictResponse;
					} catch {
						throw e;
					}
				}
			}
			throw e;
		}
	}

	/** A note as the server reads it now, with its text. */
	async getNote(path: string): Promise<NoteDetail> {
		const resp = await this.request("GET", `/notes/${encodePath(path)}`);
		return resp.json as NoteDetail;
	}

	/** Delete a note. */
	async deleteNote(path: string): Promise<DeleteResponse> {
		const encoded = encodePath(path);
		const resp = await this.request("DELETE", `/notes/${encoded}`);
		return resp.json as DeleteResponse;
	}

	// --- CRDT ops transport: fully socket-native — REST /updates deleted in
	// Phase E3, the /vault/heads capability probe deleted with the pre-CRDT
	// backend floor. The crdt: channel is the only Yjs path. ---

	// --- Attachment methods ---

	/** Push a binary attachment. Sends the raw `bytes` when the server takes
	 *  them, saving the base64 inflation on the wire and the decode on the
	 *  server; otherwise base64 JSON. `contentBase64` may be a thunk so the
	 *  ~65-125 ms/MB encode only runs when the JSON body is actually sent. */
	async pushAttachment(
		path: string,
		contentBase64: string | (() => string),
		mimeType: string,
		mtime: number,
		bytes?: ArrayBuffer,
		/** `server`: never direct. A heal of a blob that failed its read-back
		 *  re-uploads through the server route (server-sealed, verified at
		 *  once), or the same client-side sealing bug would loop. */
		route: "any" | "server" = "any",
		/** The server's hash of the version this device last saw, never of the new
		 *  bytes. When the file changed since, the server refuses the upload
		 *  (`isVersionConflict`) instead of replacing a version nobody here read. */
		lastSeenHash?: string,
	): Promise<AttachmentResponse | null> {
		const baseHash = this.attachmentBaseHash ? lastSeenHash : undefined;
		// A delete of this path still pending or in flight must land first, or
		// the server could apply it after this upload and delete the new file.
		await this.attachmentDeletes.settled(path);
		if (bytes && this.directAttachments && route === "any") {
			try {
				return await this.transfer.upload(path, bytes, mimeType, mtime, baseHash);
			} catch (e) {
				if (!(e instanceof DirectFallback)) throw e;
				rlog().info("api", `Direct upload using the server route | reason=${e.reason}`);
			}
		}
		// Past what one request can carry: the parts route, so no file size is
		// left without a working route.
		if (
			bytes &&
			this.chunkedAttachmentUpload &&
			!(this.rawAttachmentUpload
				? bytes.byteLength <= BODY_MAX_BYTES
				: fitsJsonBody(bytes.byteLength))
		) {
			return this.transfer.chunkedUpload(path, bytes, mimeType, mtime, baseHash);
		}
		if (this.rawAttachmentUpload && bytes) {
			const qs = new URLSearchParams({
				path,
				mime_type: mimeType,
				mtime: String(mtime),
				...baseField(baseHash),
			});
			try {
				const resp = await this.request("POST", `/attachments?${qs}`, bytes);
				return resp.json as AttachmentResponse;
			} catch (e) {
				// The socket's advertisement can outlive the task that answers the
				// POST (rolling deploy, rollback): an older backend reads no body
				// from octet-stream and says content_base64 is missing. That proves
				// the server can't take raw, so stop sending it. A 415 nobody can
				// explain proves nothing about the server: retry just this upload
				// as JSON and keep raw on (2026-10-19, it disabled raw for a whole
				// session and every file over ~8 MB then 413'd as JSON).
				const refusal = rawRefusal(e);
				if (!refusal) throw e;
				if (refusal === "server") this.rawAttachmentUpload = false;
				const fits = fitsJsonBody(bytes.byteLength);
				rlog().warn(
					"api",
					`Raw attachment upload refused (${refusalCause(e)}); ${
						fits
							? "falling back to base64 JSON"
							: "too large for base64 JSON, not retrying"
					} | raw=${this.rawAttachmentUpload ? "kept" : "off"}`,
				);
				if (!fits) throw e;
			}
		}
		if (!this.rawAttachmentUploadKnown && bytes && !fitsJsonBody(bytes.byteLength)) {
			// No status: categorizeError reads it as retryable, not a terminal 413.
			throw new Error("Attachment waits for the server's upload features");
		}
		// compat(server): raw_attachment_upload - remove when the backend floor has it (#1877)
		const resp = await this.request("POST", "/attachments", {
			path,
			content_base64: typeof contentBase64 === "function" ? contentBase64() : contentBase64,
			mime_type: mimeType,
			mtime,
			...baseField(baseHash),
		});
		return resp.json as AttachmentResponse;
	}

	/** Get an attachment. Downloads the raw bytes when the server offers them
	 *  (no base64 envelope to parse and decode); otherwise base64 JSON. */
	async getAttachment(path: string): Promise<AttachmentDetail> {
		if (this.directAttachments) {
			try {
				return await this.transfer.download(path);
			} catch (e) {
				if (!(e instanceof DirectFallback)) throw e;
				if (e.reason !== "via_server")
					rlog().info(
						"api",
						`Direct download using the server route | reason=${e.reason}`,
					);
			}
		}
		const encoded = encodePath(path);
		if (this.rawAttachmentDownload) {
			const resp = await this.request("GET", `/attachments/${encoded}?raw=1`);
			const header = headerLookup(resp.headers);
			const updatedAt = header("x-engram-updated-at");
			if (updatedAt !== undefined) {
				const bytes = resp.arrayBuffer;
				const mtime = header("x-engram-mtime");
				return {
					path,
					bytes,
					content_hash: header("x-engram-content-hash"),
					mime_type: header("x-engram-mime-type") ?? "",
					size_bytes: bytes.byteLength,
					mtime: mtime === undefined ? 0 : Number(mtime),
					updated_at: updatedAt,
				};
			}
			// The socket's advertisement can outlive the task that answers the
			// GET (rolling deploy, rollback). Stop asking for raw either way. An
			// older backend ignores ?raw=1 and sends the JSON body, which is the
			// answer already; one that serves bytes without the metadata headers
			// gets this one fetched again as JSON.
			rlog().warn(
				"api",
				"Raw attachment download lacks metadata; falling back to base64 JSON",
			);
			this.rawAttachmentDownload = false;
			if (header("content-type")?.includes("application/json")) {
				return resp.json as AttachmentDetail;
			}
		}
		// compat(server): raw_attachment_download - remove when the backend floor has it (#1877)
		const resp = await this.request("GET", `/attachments/${encoded}`);
		return resp.json as AttachmentDetail;
	}

	/** Move an attachment's server row to `newPath` (O(1) server side, no
	 *  bytes). Throws the HTTP error: callers fall back on 404 and others. */
	async renameAttachment(oldPath: string, newPath: string): Promise<void> {
		// A delete still pending for either path must land first: one for the
		// new path applied after the move would delete the moved row.
		await this.attachmentDeletes.settled(oldPath);
		await this.attachmentDeletes.settled(newPath);
		await this.request("POST", "/attachments/rename", { old_path: oldPath, new_path: newPath });
	}

	/** Delete an attachment. Coalesced into batch requests, see
	 *  attachment-delete-batcher.ts for the vault, ordering and echo rules. */
	async deleteAttachment(path: string, vaultId?: string | null): Promise<DeleteResponse> {
		// `vaultId`: the caller's durable-queue stamp. Default is the same
		// source, this.vaultId (main.ts mirrors settings.vaultId into it).
		await this.attachmentDeletes.delete(path, vaultId === undefined ? this.vaultId : vaultId);
		return { deleted: true, path };
	}

	/** The server advertised `features.attachment_batch_delete_origin`. Until
	 *  then (or on an older backend) deletes go out one by one, serially. */
	private attachmentBatchDelete = false;

	/** The server advertised `features.attachment_hash_match`. Until then (or
	 *  on an older backend) `matchAttachmentDigests` asks nothing and matches
	 *  nothing, so every attachment row downloads as before. */
	private attachmentHashMatch = false;

	setAttachmentHashMatch(enabled: boolean): void {
		this.attachmentHashMatch = enabled;
	}

	/** Whether `matchAttachmentDigests` would ask the server anything, so a
	 *  caller can skip computing digests for a backend that cannot compare.
	 *  The digest is engram_core's (wasm): this loads the core on first use,
	 *  and without one there is nothing to ask. */
	async canMatchAttachmentDigests(): Promise<boolean> {
		return this.attachmentHashMatch && (await whenWasmCore()) !== undefined;
	}

	/** Which local attachments the server holds byte-identical: `path ->
	 *  content_hash` for the pairs whose live row has exactly those bytes
	 *  (`POST /attachments/hash-match`; `plaintext_digest` from
	 *  `plaintextDigestHex`). Read-only, so no idempotency key. Split into
	 *  requests of at most ATTACHMENT_HASH_MATCH_MAX pairs (the server's batch
	 *  cap). Throws on an HTTP error; the caller falls back to downloading. */
	async matchAttachmentDigests(
		items: Array<{ path: string; plaintext_digest: string }>,
	): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		if (!this.attachmentHashMatch) return out;
		for (let i = 0; i < items.length; i += ATTACHMENT_HASH_MATCH_MAX) {
			const resp = await this.request("POST", "/attachments/hash-match", {
				items: items.slice(i, i + ATTACHMENT_HASH_MATCH_MAX),
			});
			const { matches } = resp.json as {
				matches?: Array<{ path?: unknown; content_hash?: unknown }>;
			};
			for (const m of matches ?? []) {
				if (typeof m.path === "string" && typeof m.content_hash === "string")
					out.set(m.path, m.content_hash);
			}
		}
		return out;
	}

	setAttachmentBatchDelete(enabled: boolean): void {
		this.attachmentBatchDelete = enabled;
	}

	readonly attachmentDeletes = new AttachmentDeleteBatcher({
		send: async (paths, vaultId) => {
			await this.request(
				"POST",
				"/attachments/batch-delete",
				{ paths },
				{ "X-Idempotency-Key": crypto.randomUUID(), ...vaultHeader(vaultId) },
			);
		},
		sendOne: async (path, vaultId) => {
			await this.request(
				"DELETE",
				`/attachments/${encodePath(path)}`,
				undefined,
				vaultHeader(vaultId),
			);
		},
		batchEnabled: () => this.attachmentBatchDelete,
		// The same vault source the sync engine stamps on queue entries.
		activeVaultId: () => this.vaultId,
		setTimeout: (cb, ms) => window.setTimeout(cb, ms),
		clearTimeout: (id) => window.clearTimeout(id),
	});

	/** Send any coalescing attachment deletes now (unload, tests). */
	flushAttachmentDeletes(): Promise<void> {
		return this.attachmentDeletes.flush();
	}

	/** Search indexed notes.
	 *
	 *  `mode` is the server's wire vocabulary, NOT the plugin's: the backend
	 *  reads "keyword" | "vector" | "hybrid" and silently falls back to hybrid
	 *  for anything else (`parse_mode/1`). The plugin's own mode is called
	 *  "semantic"; sending that word verbatim would quietly get hybrid instead,
	 *  so the translation happens at the one call site in search-engine.ts. */
	async search(
		query: string,
		limit?: number,
		tags?: string[],
		folder?: string,
		mode?: "keyword" | "vector" | "hybrid",
	): Promise<SearchResponse> {
		const body: {
			query: string;
			limit?: number;
			tags?: string[];
			folder?: string;
			mode?: string;
		} = { query };
		if (limit !== undefined) body.limit = limit;
		if (tags?.length) body.tags = tags;
		if (folder) body.folder = folder;
		if (mode) body.mode = mode;
		const resp = await this.request("POST", "/search", body);
		return resp.json as SearchResponse;
	}

	/** Fetch sync manifest for reconciliation.
	 *  Returns null if the server doesn't support this endpoint (404). */
	/** `vaultId` pins the vault read (as the attachment batch delete does), for
	 *  a caller that applies the result to one vault's state. */
	async getManifest(sinceSeq?: number, vaultId?: string): Promise<ManifestResponse | null> {
		const qs =
			typeof sinceSeq === "number" && Number.isFinite(sinceSeq) && sinceSeq >= 0
				? `?since_seq=${sinceSeq}`
				: "";
		try {
			const resp = await this.request(
				"GET",
				`/sync/manifest${qs}`,
				undefined,
				vaultId ? { "X-Vault-ID": vaultId } : undefined,
			);
			return resp.json as ManifestResponse;
		} catch (e) {
			if (isHttpStatus(e, 404)) {
				return null;
			}
			throw e;
		}
	}

	/** Push batched log entries to the server for remote debugging. Typed as
	 *  the real wire shape — an inline copy of it here had already drifted
	 *  (missing conn_id/device_id/vault_id/seq that ARE sent). */
	async pushLogs(entries: RemoteLogEntry[]): Promise<PushLogsResult | undefined> {
		const resp = await this.request("POST", LOGS_ROUTE, { logs: entries });
		// Accepted either way; an unreadable body only means no throttle hint.
		try {
			return resp.json as PushLogsResult | undefined;
		} catch {
			return undefined;
		}
	}

	// --- Explicit folder markers (kind='folder' rows) ---

	/** Create an explicit empty folder marker. Server is idempotent — repeated
	 *  calls return 200 instead of 201 but the same shape. A folder-ops server
	 *  adds `folders`, the folder's ancestor chain with ids (Engram#2523). */
	async createFolder(folder: string): Promise<CreateFolderResponse> {
		const resp = await this.request("POST", "/folders", { folder });
		return resp.json as CreateFolderResponse;
	}

	/** Create up to 500 explicit folder markers in one call (`POST
	 *  /folders/batch`): one unit of the per-user create budget, one
	 *  `folders.batch` broadcast. Idempotent per folder like `createFolder`. */
	async createFolders(folders: string[]): Promise<CreateFoldersResponse> {
		const resp = await this.request("POST", "/folders/batch", { folders });
		return resp.json as CreateFoldersResponse;
	}

	/** Delete an explicit empty folder marker. Server always 204 — idempotent.
	 *  Slashes are preserved as path separators; each segment is URL-encoded so
	 *  spaces and other reserved characters survive routing. */
	async deleteFolder(path: string): Promise<void> {
		const segments = path.split("/").map(encodeURIComponent).join("/");
		await this.request("DELETE", `/folders/${segments}`);
	}

	/** Fetch the list of explicit folder marker names. Plugin-only endpoint
	 *  (the frontend lists folders through a different surface). */
	async listExplicitFolders(): Promise<string[]> {
		const resp = await this.request("GET", "/folders/explicit");
		const body = resp.json as { folders?: { name: string }[] };
		return (body.folders ?? []).map((f) => f.name);
	}
}

const UUID_SEGMENT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** First UUID in a request path — the note/attachment the call is about, or
 *  null. UUIDs are non-sensitive; beaconRoute reduces everything else in the
 *  path to `:seg`, so no vault segment leaves this function. */
export function beaconNoteId(path: string): string | null {
	UUID_SEGMENT.lastIndex = 0;
	return UUID_SEGMENT.exec(path)?.[0]?.toLowerCase() ?? null;
}

/** Route segments that are OURS. Everything else in a request path is the
 *  user's — `/notes/Medical/biopsy.md` is three segments of vault structure. */
const STATIC_ROUTE_SEGMENTS = new Set([
	"api",
	"attachments",
	"changes",
	"explicit",
	"folders",
	"health",
	"heads",
	"logs",
	"manifest",
	"me",
	"notes",
	"register",
	"search",
	"sync",
	"updates",
	"vault",
	"vaults",
]);

/** Request path reduced to its ROUTE SHAPE — a bounded-cardinality label safe
 *  for span attributes.
 *
 *  Collapsing UUIDs alone was not enough, and the old comment ("paths are never
 *  sent raw") was wrong: `deleteNote`/`deleteAttachment` build the path from the
 *  vault-relative note path, so `/notes/Medical/Divorce settlement draft.md`
 *  went out whole, truncated at 64 bytes. The server's BeaconSanitizer rejects
 *  a path smuggled into `engram.note_id` but admits `engram.route` on length
 *  alone, so it landed as an OTel attribute in Tempo.
 *
 *  Allowlist, not denylist: an unrecognised segment is assumed to be the user's.
 *  A new route that forgets to register here reads `:seg`, which costs one
 *  unhelpful label — the other direction costs a folder name. */
export function beaconRoute(path: string): string {
	const bare = (path.split("?")[0] ?? path).replace(UUID_SEGMENT, ":id");
	return bare
		.split("/")
		.map((seg) => {
			if (!seg || seg === ":id") return seg;
			// Case-SENSITIVE. Our own route segments are lowercase, so folding case
			// buys nothing and costs the whole point: a vault folder named `Notes`,
			// `Search` or `Health` matched the allowlist and was emitted verbatim.
			return STATIC_ROUTE_SEGMENTS.has(seg) ? seg : ":seg";
		})
		.join("/")
		.slice(0, 64);
}

/** Obsidian's own `throw: true` rejection carries only `status` + `headers`:
 *  the body is gone, so a 426 floor refusal, 402 limit or 409 conflict body was
 *  unreadable. Requests go out with `throw: false` and this rebuilds the same
 *  rejection (same message, `status`, `headers`) plus the raw `text`. */
function vaultHeader(vaultId: string | null): Record<string, string> {
	return vaultId ? { "X-Vault-ID": vaultId } : {};
}

/** The remote logger's endpoint. Its failures are never logged remotely. */
const LOGS_ROUTE = "/logs";

function throwIfHttpError(resp: RequestUrlResponse): RequestUrlResponse {
	if (resp.status < 400) return resp;
	let text: string | undefined;
	try {
		text = resp.text;
	} catch {
		// Undecodable body: the status alone still routes the error.
	}
	throw Object.assign(new Error(`Request failed, status ${resp.status}`), {
		status: resp.status,
		headers: resp.headers,
		text,
	});
}

/** Backend `EngramWeb.Endpoint.max_body_bytes`: the cap on one request body,
 *  raw or JSON. Not advertised to clients, so mirrored here. */
const BODY_MAX_BYTES = 11_000_000;
/** Room for the rest of the JSON envelope (path, mime_type, mtime). */
const JSON_ENVELOPE_SLACK = 8_192;

/** Whether `n` bytes, base64-encoded in the JSON upload body, fit the server's
 *  body cap. Past ~8.2 MB they don't, and a JSON retry is a certain 413. */
function fitsJsonBody(n: number): boolean {
	return Math.ceil(n / 3) * 4 + JSON_ENVELOPE_SLACK <= BODY_MAX_BYTES;
}

/** Why a raw (octet-stream) attachment upload was refused for its encoding
 *  rather than its content. `server`: the server provably can't take raw (an
 *  older backend's "content_base64 is required" 422, or Plug.Parsers' own
 *  Unsupported Media Type 415). `request`: a 415 without the MIME/extension
 *  whitelist code, which says nothing about the server. `null`: anything else,
 *  including the whitelist 415s, which JSON would get too. */
function rawRefusal(e: unknown): "server" | "request" | null {
	const status = statusOf(e);
	const body = errorBody(e);
	if (status === 422) return body.error === "content_base64 is required" ? "server" : null;
	if (status !== 415) return null;
	if (body.error === "mime_not_allowed" || body.error === "extension_not_allowed") return null;
	const detail = (body.errors as { detail?: unknown } | undefined)?.detail;
	return detail === "Unsupported Media Type" ? "server" : "request";
}

/** `status=N error=X` for a refusal log line. The body's `error` is a
 *  server-chosen code, capped in length in case a proxy answered instead. */
function refusalCause(e: unknown): string {
	const error = errorBody(e).error;
	const shown = typeof error === "string" ? error.slice(0, 80) : "<no parseable body>";
	return `status=${statusOf(e) ?? "none"} error=${shown}`;
}

/** Encode a vault path for use in a URL path segment list. Encodes each
 *  segment but preserves the "/" separators — Phoenix's Plug.Static rejects
 *  %2F-encoded slashes with a 400 (InvalidPathError) before routing/auth, so
 *  encodeURIComponent over the whole path breaks any file in a subfolder. */
function encodePath(path: string): string {
	return path.split("/").map(encodeURIComponent).join("/");
}
