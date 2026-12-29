import { VaultSwitchedError } from "./attachment-delete-batcher";
import { expBackoff } from "./backoff";
import { errorBody, rateLimitOf, statusOf } from "./error-util";
import { t } from "./i18n";
import { userErrorMessage } from "./i18n/user-error";
import { LimitExceededError } from "./limit-error";
import { formatBytes } from "./plan-usage";
import type { ParseReason, SyncIssue, SyncIssueCategory } from "./types";
import { isUpgradeRequired } from "./upgrade-required";

/** What a folder-limit 402 is saved as (`LimitExceededError`). */
const FOLDER_LIMIT_MESSAGE = "Engram limit: folders_cap_exceeded";

/** Persistent store of sync failures keyed by file path.
 *
 *  Lives across plugin reloads so the user always sees "what's broken and why"
 *  in the Sync Center. Failures recorded here are the source of truth for the
 *  Issues panel; the offline queue retries network/server failures, but
 *  terminal failures (e.g. 413 Payload Too Large) are kept here without
 *  re-enqueueing so they don't loop forever.
 */

export class IssueStore {
	private issues: Map<string, SyncIssue> = new Map();

	/** Record a new failure or merge into the existing one for `path`. */
	record(issue: SyncIssue): void {
		// Refused by the server's version floor: every push path fails with a
		// 426, which is not this file's problem. The Sync Center banner names
		// the one cause; per-file cards would contradict it. The held queue
		// keeps the work. An unconfirmed (proxy) 426 is still recorded.
		if (issue.status === 426 && isUpgradeRequired()) return;
		const existing = this.issues.get(issue.path);
		if (existing) {
			this.issues.set(issue.path, {
				...issue,
				firstFailedAt: existing.firstFailedAt,
				attempts: existing.attempts + 1,
			});
			return;
		}
		this.issues.set(issue.path, { ...issue });
	}

	/** Look up the current issue for `path`, if any. */
	get(path: string): SyncIssue | undefined {
		return this.issues.get(path);
	}

	/** Keep the issue but let the file be sent again (a re-check). */
	unpark(path: string): void {
		const issue = this.issues.get(path);
		if (issue) this.issues.set(path, { ...issue, parkedAt: undefined });
	}

	/** Remove the issue for `path` (called on successful push/pull). */
	clear(path: string): void {
		this.issues.delete(path);
	}

	clearAll(): void {
		this.issues.clear();
	}

	all(): SyncIssue[] {
		return Array.from(this.issues.values());
	}

	count(category?: SyncIssueCategory): number {
		if (!category) return this.issues.size;
		let n = 0;
		for (const issue of this.issues.values()) {
			if (issue.category === category) n++;
		}
		return n;
	}

	byCategory(): Partial<Record<SyncIssueCategory, SyncIssue[]>> {
		const groups: Partial<Record<SyncIssueCategory, SyncIssue[]>> = {};
		for (const issue of this.issues.values()) {
			const bucket = groups[issue.category] ?? [];
			bucket.push(issue);
			groups[issue.category] = bucket;
		}
		return groups;
	}

	/** Plain-JSON snapshot for persistence. */
	serialize(): SyncIssue[] {
		return this.all();
	}

	/** Rebuild from persisted JSON. Tolerant of unknown/malformed input. */
	hydrate(data: unknown): void {
		this.issues.clear();
		if (!Array.isArray(data)) return;
		for (const raw of data) {
			if (!isPersistedIssue(raw)) continue;
			// 1.47 and older saved a folder-limit refusal as `needs_pro`, which
			// is never sent again.
			this.issues.set(
				raw.path,
				raw.category === "needs_pro" && raw.message === FOLDER_LIMIT_MESSAGE
					? { ...raw, category: "folder_limit" }
					: raw,
			);
		}
	}
}

/** The Sync Center row for a queued delete that has failed MAX_ATTEMPTS sends
 *  and keeps retrying (a delete is never dropped). One row per path, written
 *  once: a repeat leaves the standing row alone. Returns whether it wrote. */
export function recordDeleteRetrying(store: IssueStore, path: string, now: number): boolean {
	if (store.get(path)) return false;
	store.record({
		path,
		kind: "note",
		category: "network",
		message: t("Deletion not delivered yet, retrying"),
		firstFailedAt: now,
		lastFailedAt: now,
		attempts: 1,
	});
	return true;
}

/** The delete left the queue (landed, refused, superseded, discarded): drop
 *  its retrying row. Only that row: a refusal (`stale_base`) records its own
 *  conflict row at the same path, which must stay. Returns whether it cleared. */
export function clearDeleteRetrying(store: IssueStore, path: string): boolean {
	const row = store.get(path);
	if (row?.kind !== "note" || row.category !== "network") return false;
	store.clear(path);
	return true;
}

interface CategorizedError {
	category: SyncIssueCategory;
	status?: number;
	/** Raw diagnostic text (often the server's English). Logs only. */
	message: string;
	/** What the user may be shown: translated, never the raw message. */
	userMessage: string;
	/** If true, the offline queue should NOT retry this — user action required. */
	terminal: boolean;
	/** Billing/upgrade URL when the failure is a tier limit (needs_pro). */
	upgradeUrl?: string;
	/** A 429: the server is shedding load, the request itself is fine. The
	 *  queue waits `retryAfterMs` (when the server sent one) and does NOT
	 *  count it toward RETRY_CAP. */
	rateLimited?: boolean;
	retryAfterMs?: number;
}

/** Map a backend 402 `reason` to a SyncIssueCategory. Unknown reasons default
 *  to `needs_pro` (every 402 is a plan limit with an upgrade path). */
export function limitReasonToCategory(reason: string): SyncIssueCategory {
	switch (reason) {
		case "attachment_must_be_text":
		case "attachments_disabled":
			return "needs_pro";
		case "attachments_quota_exceeded":
			return "quota";
		case "file_too_large":
			return "too_large";
		case "folders_cap_exceeded":
			return "folder_limit";
		// Note/vault-cap 402s come from POST /api/notes, not the attachment path.
		// Map them to the neutral `other` bucket so they aren't rendered as the
		// attachment-flavored needs_pro surface nor counted in the attachment skip
		// toast. Still terminal via categorizeError's LimitExceededError branch.
		case "notes_cap_exceeded":
		case "vaults_cap_exceeded":
			return "other";
		default:
			return "needs_pro";
	}
}

/** Classify a thrown error from a push/pull call. */
export function categorizeError(err: unknown): CategorizedError {
	// Any LimitExceededError (a 402 plan-limit) is terminal — re-pushing will
	// keep failing until the user's tier changes. Map the backend `reason` to a
	// category so the Sync Center renders the right group (e.g. "Upgrade to sync
	// attachments" for needs_pro, the storage-cap card for quota), and so the
	// push loop knows not to enqueue the file for retry.
	if (err instanceof LimitExceededError) {
		const category = limitReasonToCategory(err.reason);
		return {
			category,
			status: 402,
			message: err.message,
			userMessage: userErrorMessage(err),
			terminal: true,
			upgradeUrl: err.upgradeUrl ?? undefined,
		};
	}
	const status = typeof err === "object" && err !== null ? statusOf(err) : undefined;
	// Prefer the backend's structured error message (e.g. "failed to upload to
	// storage backend") over the bare "Request failed, status N" — the server
	// message is what makes a failure actionable in the Sync Center / a Notice.
	const message = extractServerMessage(err) ?? (err instanceof Error ? err.message : String(err));

	const userMessage = userErrorMessage(err);

	if (status === 413)
		return { category: "too_large", status, message, userMessage, terminal: true };
	// The MIME/extension whitelist. The same file can only be refused again.
	if (status === 415)
		return { category: "unsupported", status, message, userMessage, terminal: true };
	// 401/403 are terminal: api.ts already does a single inline refresh-and-retry on
	// 401, so a status reaching here means the credential is permanently invalid
	// (revoked key, expired session that won't refresh, wrong vault). Re-enqueueing
	// would loop forever — user must re-auth via Sync Center.
	if (status === 401 || status === 403)
		return { category: "auth", status, message, userMessage, terminal: true };
	if (isBlobMissing(err))
		return { category: "blob_missing", status, message, userMessage, terminal: true };
	if (err instanceof VaultSwitchedError)
		// Never sent: the vault changed under a batched delete. Not a network
		// failure (must not flip us offline); the queue's vault guard decides.
		return { category: "other", message, userMessage, terminal: false };
	const limited = rateLimitOf(err, Date.now());
	if (limited)
		return {
			category: "server",
			status,
			message,
			userMessage,
			terminal: false,
			rateLimited: true,
			retryAfterMs: limited.retryAfterMs,
		};
	if (status !== undefined && status >= 500)
		return { category: "server", status, message, userMessage, terminal: false };
	if (status === undefined) return { category: "network", message, userMessage, terminal: false };
	return { category: "other", status, message, userMessage, terminal: false };
}

/** Pull the backend's `error` field out of an Obsidian requestUrl rejection.
 *  The body arrives as parsed `.json` or raw `.text` depending on platform —
 *  mirror parseLimitExceededError's tolerance. Returns undefined when there's
 *  no usable string message. */
export function extractServerMessage(err: unknown): string | undefined {
	const body = errorBody(err);
	if (typeof body.error === "string" && body.error.length > 0) return body.error;
	return undefined;
}

/** A 410 `{code: "blob_missing"}`: the server still has the attachment's row
 *  but lost its stored bytes (engram-app/Engram#2159). Permanent until the
 *  bytes are restored, so it is never retried like a 5xx. Keyed on the code,
 *  not the bare status: a 410 from anything else proves nothing about the blob. */
export function isBlobMissing(err: unknown): boolean {
	return statusOf(err) === 410 && errorBody(err).code === "blob_missing";
}

/** A 409 on an attachment upload that named the version it replaces
 *  (`base_hash`): the server holds another one, and wrote nothing. Keyed on the
 *  code: uploads answer 409 for other reasons too. */
export function isVersionConflict(err: unknown): boolean {
	return statusOf(err) === 409 && errorBody(err).error === "version_conflict";
}

/** The content hash of the version that refused the upload. */
export function serverVersionOf(conflict: unknown): string | undefined {
	const held = errorBody(conflict).server_attachment as { content_hash?: unknown } | null;
	return typeof held?.content_hash === "string" ? held.content_hash : undefined;
}

/** A 503 on an attachment GET while the server's verify job is still reading
 *  the fresh upload back: `{code: "verify_pending"}` (both the server route
 *  and download-targets send it). Transient by construction, so a pull treats
 *  it as "not yet", never as a failure. Keyed on the code, not Retry-After: a
 *  503 + Retry-After with another code (dek_unavailable, rotation, a deploy
 *  edge) is load shedding (`rateLimitOf`) and stays an error. */
export function isVerifyPending(err: unknown): boolean {
	return statusOf(err) === 503 && errorBody(err).code === "verify_pending";
}

/** Whether a push/pull failure means the backend is genuinely unreachable
 *  (true connection loss) — the ONLY thing that should flip the whole plugin
 *  offline. A per-file HTTP status error (incl. 5xx like a storage 502) is that
 *  file's problem, recorded in the Sync Center; it must NOT mark us offline. */
export function shouldGoOffline(err: unknown): boolean {
	return categorizeError(err).category === "network";
}

/** Max retry attempts before a non-terminal failure is parked as
 *  needs-attention (stops the re-enqueue loop for a persistently-failing file,
 *  e.g. a broken storage backend). */
export const RETRY_CAP = 5;

/** Whether a failed push should be re-queued for retry. Terminal errors never
 *  retry; non-terminal errors retry until they hit RETRY_CAP, then park. */
export function shouldRetryAfterFailure(classified: CategorizedError, attempts: number): boolean {
	if (classified.terminal) return false;
	return attempts < RETRY_CAP;
}

/** How the Sync Center treats an issue:
 *  - `informational` — a terminal plan-limit fact (needs_pro, quota). Nothing
 *    the user can do file-by-file; surfaced for awareness with an upgrade path.
 *    Must NOT be re-enqueued for retry (retrying can't change the plan).
 *  - `actionable` — permanent until the user acts (too_large, auth, conflict).
 *    Also never auto-retried.
 *  - `transient` — clears itself via automatic retry (server, network, other).
 *  Drives the Sync Center split and the "Retry all now" filter. */
export type IssueDisposition = "informational" | "actionable" | "transient";

export function issueDisposition(
	category: SyncIssueCategory,
	parseReason?: ParseReason | null,
): IssueDisposition {
	// A per-entry server-side processing failure is bucketed under "other" but,
	// unlike a genuine transient error, will NOT self-heal on an identical
	// re-push. Render it as actionable so it doesn't sit under "Retrying
	// automatically" with copy that contradicts its own behavior (review minor
	// #3). Every other "other" issue (e.g. a real 5xx push error) is unaffected
	// and stays transient via the switch below.
	if (parseReason?.code === "note_processing_failed") return "actionable";
	switch (category) {
		case "needs_pro":
		case "quota":
			return "informational";
		case "too_large":
		case "unsupported":
		case "auth":
		case "conflict":
		case "copy_failed":
		case "name_taken":
		case "frontmatter":
		case "blob_missing":
			return "actionable";
		default:
			return "transient";
	}
}

/** Plain-language explanation + what-to-do for each failure category, shown on
 *  the Sync Center cards so a failure is understandable without decoding HTTP
 *  status codes. */
export function remediation(
	category: SyncIssueCategory,
	reason?: ParseReason | null,
	/** The file limit that refused these files, when known. */
	limitBytes?: number,
): { title: string; hint: string } {
	// A per-entry server-side processing failure is bucketed under "other" but,
	// unlike a genuine transient error, will NOT self-heal on an identical
	// re-push. Give it accurate, non-retrying copy so we don't tell the user it
	// is "retrying automatically" (review minor #3).
	if (reason?.code === "note_processing_failed") {
		return {
			title: t("Note couldn't be processed"),
			hint: t(
				"The server couldn't process this note. Check its contents, then edit and save to try again.",
			),
		};
	}
	switch (category) {
		case "needs_pro":
			return {
				// Every Engram Cloud plan syncs every attachment type, so this is
				// a server capability refusal, not a tier one.
				title: t("Attachment not accepted"),
				hint: t("This server isn't accepting this attachment for your account."),
			};
		case "quota":
			return {
				title: t("Attachment storage full"),
				hint: t("You've used all the attachment storage on your plan. Upgrade for more."),
			};
		case "too_large":
			return {
				title: t("Too large for the server"),
				hint:
					limitBytes !== undefined
						? t(
								"Your plan's file limit is {limit}. Compress or split the file, then it will sync.",
								{
									limit: formatBytes(limitBytes),
								},
							)
						: t(
								"The file is over the server's size limit. Compress or split it, then it will sync.",
							),
			};
		case "unsupported":
			return {
				title: t("File type not accepted"),
				hint: t(
					"The server does not accept this type of file. It will retry if the file changes.",
				),
			};
		case "folder_limit":
			return {
				title: t("Folder limit reached"),
				hint: t(
					"These files are in new folders. They stay on this device and sync once there is room. Delete folders or upgrade.",
				),
			};
		case "auth":
			return {
				title: t("Sign-in expired"),
				hint: t("Reconnect your account to resume syncing."),
			};
		case "conflict":
			return {
				title: t("Unresolved conflict"),
				hint: t("Open the file to resolve the conflict, then sync again."),
			};
		case "copy_failed":
			return {
				title: t("Couldn't save a second copy"),
				hint: t(
					"This note differs from the one on the server, and saving a copy of your version failed. Nothing was overwritten. Free up some space or shorten the note's name, then sync again.",
				),
			};
		case "name_taken":
			return {
				title: t("Name already taken"),
				hint: t(
					"Another note on the server already has this name. Rename this note and it will sync.",
				),
			};
		case "frontmatter":
			return {
				title: t("Frontmatter needs a fix"),
				hint: t(
					"The note synced, but its frontmatter could not be fully parsed. Open it to fix the highlighted line.",
				),
			};
		case "blob_missing":
			return {
				title: t("Missing on the server"),
				hint: t(
					"The server lost this file's stored content and will try to restore it. Nothing on this device was changed.",
				),
			};
		case "server":
			return {
				title: t("Server error"),
				hint: t("A temporary server problem — retrying automatically."),
			};
		case "network":
			return {
				title: t("Network unavailable"),
				hint: t("Can't reach the server — retrying automatically."),
			};
		default:
			return {
				title: t("Sync failed"),
				hint: t("An unexpected error — retrying automatically."),
			};
	}
}

/** Turn a backend parse_status/parse_reason into the fields of a SyncIssue,
 *  or null when the note parsed cleanly. frontmatter_* codes are the
 *  actionable "frontmatter" category; note_processing_failed is a generic
 *  batch failure -> the transient "other" bucket. */
export function parseStatusToIssue(
	parseStatus: "ok" | "degraded" | undefined,
	parseReason: ParseReason | null | undefined,
): { category: SyncIssueCategory; message: string; parseReason?: ParseReason } | null {
	if (parseStatus !== "degraded") return null;
	const category: SyncIssueCategory =
		parseReason?.code === "note_processing_failed" ? "other" : "frontmatter";
	// Translated where the issue is created, not where it is rendered: the
	// message is persisted with the issue, so a language switch leaves an
	// already-recorded issue in its original language until it recurs.
	const message = parseReason?.message ?? t("Frontmatter could not be parsed");
	return parseReason ? { category, message, parseReason } : { category, message };
}

const HEALTH_CHECK_BASE_MS = 5_000;
const HEALTH_CHECK_MAX_MS = 60_000;

/** Exponential backoff for the offline health-check probe: 5s, 10s, 20s, …
 *  capped at 60s. `failures` is the count of consecutive failed probes. */
export function healthCheckDelay(failures: number): number {
	return expBackoff(HEALTH_CHECK_BASE_MS, failures, HEALTH_CHECK_MAX_MS);
}

function isPersistedIssue(value: unknown): value is SyncIssue {
	if (typeof value !== "object" || value === null) return false;
	const v = value as Record<string, unknown>;
	return (
		typeof v.path === "string" &&
		(v.kind === "note" || v.kind === "attachment") &&
		typeof v.category === "string" &&
		typeof v.message === "string" &&
		typeof v.firstFailedAt === "number" &&
		typeof v.lastFailedAt === "number" &&
		typeof v.attempts === "number"
	);
}
