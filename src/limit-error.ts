/**
 * LimitExceededError — thrown by api.ts when the backend returns HTTP 402.
 *
 * Carries the standardized 402 body shape (spec §4.6) so call sites can route
 * on `reason` for toasts (`limit-copy.ts`), launch the upgrade flow via
 * `upgradeUrl`, or surface tier context in the Sync Center without re-parsing.
 *
 * Field nullability matches the wire shape:
 *   - `reason` is always present (we default to `"unknown"` when the body is
 *     malformed so the toast handler always has something to map).
 *   - The others may be absent for certain reasons (e.g. boolean limits like
 *     `attachments_disabled` don't carry a numeric `current`).
 */

import { browserSafeUrl } from "./auth-state";
import { errorBody } from "./error-util";

export class LimitExceededError extends Error {
	readonly name = "LimitExceededError";
	/** HTTP status that produced this error. Always 402 (the limit status). */
	readonly status = 402;

	constructor(
		public readonly reason: string,
		public readonly upgradeUrl: string | null,
		public readonly limitKey: string | null,
		public readonly limit: number | boolean | null,
		public readonly current: number | null,
	) {
		super(`Engram limit: ${reason}`);
	}
}

/** Build a LimitExceededError from a 402 (an Obsidian requestUrl rejection,
 *  or a per-file answer inside a batch reply). The body may arrive as `.json` (parsed) or `.text` (raw) depending on
 *  platform; we try both, defaulting safe values when either is missing so the
 *  caller always gets a typed error rather than a confusing decode crash. */
export function parseLimitExceededError(e: unknown): LimitExceededError {
	const body = errorBody(e);
	const pick = <T>(key: string): T | null => (body[key] !== undefined ? (body[key] as T) : null);
	// Fall back to `error` when `reason` is absent. Not every 402 uses the
	// LimitResponse shape: RequireApiWriteEnabled and EnforcePatCreation emit
	// {"error": "..."} with no reason, so keying on `reason` alone sent both to
	// the generic "Limit reached" toast and made their copy unreachable.
	return new LimitExceededError(
		typeof body.reason === "string"
			? body.reason
			: typeof body.error === "string" && body.error !== "limit_exceeded"
				? body.error
				: "unknown",
		// Handed to window.open, so only a browser-safe link survives.
		browserSafeUrl(body.upgrade_url),
		pick<string>("limit_key"),
		pick<number | boolean>("limit"),
		pick<number>("current"),
	);
}
