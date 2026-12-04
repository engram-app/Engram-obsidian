/** Capped exponential backoff: base, base*2, base*4, ... never above `capMs`.
 *  `attempt` is the count of consecutive failures so far (0 = first delay).
 *  The one implementation — this arithmetic existed in three attempt-counted
 *  variants (offline health probe, connect preflight retry, CRDT op queue).
 *  The channel's two in-place doubling accumulators are a different shape
 *  (stateful, reset on distinct events) and deliberately stay local. */
export function expBackoff(baseMs: number, attempt: number, capMs: number): number {
	return Math.min(baseMs * 2 ** attempt, capMs);
}

/** "Equal jitter": a delay drawn from [ms/2, ms]. Keeps at least half the
 *  backoff (so a retry is never instant) while spreading a fleet of clients
 *  that failed together, so they do not come back in lockstep. */
export function withJitter(ms: number, rng: () => number = Math.random): number {
	return ms / 2 + rng() * (ms / 2);
}

/** Shortest wait after a rate-limited response, whatever the server asked:
 *  a `Retry-After: 0` must never become a hot loop. */
export const RATE_LIMIT_FLOOR_MS = 1_000;
/** Backoff start for a rate limit that names no Retry-After. */
export const RATE_LIMIT_BASE_MS = 5_000;
/** The longest rate-limit wait, jitter included: the backoff ceiling and the
 *  largest Retry-After honoured (`RETRY_AFTER_MAX_MS` in error-util is this). */
export const RATE_LIMIT_MAX_MS = 5 * 60_000;
/** Jitter added on top of a server-named Retry-After, as a fraction of it. */
const RETRY_AFTER_JITTER = 0.2;

/** The ONE wait after a rate-limited (429, or 503 with Retry-After) HTTP reply.
 *  `askedMs` is the server's Retry-After (`retryAfterMs` in error-util), or
 *  undefined when it named none; `streak` counts consecutive rate-limited
 *  replies (1 = first). A named Retry-After is a floor, plus up to 20% jitter;
 *  without one, exponential backoff with jitter. Never under the floor, never
 *  over RATE_LIMIT_MAX_MS (a Retry-After is clamped to it first, so the cap
 *  only trims jitter and never retries before the server asked).
 *
 *  Incident 2026-11-30: folder seeding re-POSTed 1,038 times in an hour, 0.3 s
 *  apart, every one a 429, because it had no wait at all. */
export function rateLimitWaitMs(
	askedMs: number | undefined,
	streak: number,
	opts: { baseMs?: number; maxMs?: number; rng?: () => number } = {},
): number {
	const rng = opts.rng ?? Math.random;
	const wait =
		askedMs !== undefined
			? askedMs + rng() * askedMs * RETRY_AFTER_JITTER
			: withJitter(
					expBackoff(
						opts.baseMs ?? RATE_LIMIT_BASE_MS,
						Math.max(0, streak - 1),
						opts.maxMs ?? RATE_LIMIT_MAX_MS,
					),
					rng,
				);
	return Math.min(RATE_LIMIT_MAX_MS, Math.max(RATE_LIMIT_FLOOR_MS, wait));
}

/** What a rate-limited reply asked for; see `rateLimitOf` in error-util. */
export interface RateLimit {
	retryAfterMs?: number;
}

/** Run `op` and, while `limitedOf` says its result was rate limited, wait
 *  (`rateLimitWaitMs`) and run it again. Stops once the next wait would exceed
 *  `budgetMs` in total and returns that last rate-limited result, so the
 *  caller still decides what a give-up means. For callers that must finish in
 *  one go (a sync's auth check); a background pass that can simply stop and
 *  come back later keeps a cooldown instead (seedEmptyFolders). */
export async function retryRateLimited<T>(
	op: () => Promise<T>,
	limitedOf: (result: T) => RateLimit | undefined,
	opts: {
		sleep: (ms: number) => Promise<void>;
		budgetMs: number;
		rng?: () => number;
		onWait?: (waitMs: number, askedMs: number | undefined, streak: number) => void;
	},
): Promise<T> {
	let spent = 0;
	for (let streak = 1; ; streak++) {
		const result = await op();
		const limited = limitedOf(result);
		if (!limited) return result;
		const wait = rateLimitWaitMs(limited.retryAfterMs, streak, { rng: opts.rng });
		if (spent + wait > opts.budgetMs) return result;
		opts.onWait?.(wait, limited.retryAfterMs, streak);
		await opts.sleep(wait);
		spent += wait;
	}
}
