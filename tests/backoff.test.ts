import { describe, expect, test } from "bun:test";
import {
	expBackoff,
	RATE_LIMIT_FLOOR_MS,
	RATE_LIMIT_MAX_MS,
	rateLimitWaitMs,
	retryRateLimited,
	withJitter,
} from "../src/backoff";

const rngOf = (v: number) => () => v;

describe("withJitter", () => {
	test("spreads a delay over [ms/2, ms]", () => {
		expect(withJitter(1000, rngOf(0))).toBe(500);
		expect(withJitter(1000, rngOf(0.999999))).toBeCloseTo(1000, 0);
	});

	test("two clients with different draws do not retry in lockstep", () => {
		expect(withJitter(8000, rngOf(0.1))).not.toBe(withJitter(8000, rngOf(0.9)));
	});
});

describe("rateLimitWaitMs", () => {
	test("never waits less than the server's Retry-After", () => {
		for (const r of [0, 0.5, 0.99]) {
			expect(rateLimitWaitMs(30_000, 1, { rng: rngOf(r) })).toBeGreaterThanOrEqual(30_000);
		}
	});

	test("adds at most 20% jitter on top of Retry-After", () => {
		expect(rateLimitWaitMs(30_000, 1, { rng: rngOf(0.999999) })).toBeLessThanOrEqual(36_000);
	});

	test("without Retry-After, backs off exponentially per streak with jitter", () => {
		const at = (streak: number) => rateLimitWaitMs(undefined, streak, { rng: rngOf(0.999999) });
		expect(at(2)).toBeGreaterThan(at(1));
		expect(at(3)).toBeGreaterThan(at(2));
		// Jittered: the low draw lands at half the exponential step.
		expect(rateLimitWaitMs(undefined, 3, { rng: rngOf(0) })).toBe(
			expBackoff(5_000, 2, 5 * 60_000) / 2,
		);
	});

	// Delta check on PR 735: a socket retry_after_ms (or HTTP Retry-After) at
	// the 5 min clamp plus 20% jitter parked a queue for 6 min.
	test("never parks longer than the max, jitter included", () => {
		for (const r of [0, 0.5, 0.999999]) {
			const wait = rateLimitWaitMs(RATE_LIMIT_MAX_MS, 1, { rng: rngOf(r) });
			expect(wait).toBeLessThanOrEqual(RATE_LIMIT_MAX_MS);
			expect(wait).toBeGreaterThanOrEqual(RATE_LIMIT_MAX_MS);
		}
		// Below the clamp, the jitter still spreads a fleet out.
		expect(rateLimitWaitMs(260_000, 1, { rng: rngOf(0.999999) })).toBe(RATE_LIMIT_MAX_MS);
		expect(rateLimitWaitMs(200_000, 1, { rng: rngOf(0.5) })).toBe(220_000);
	});

	test("never drops under the floor, even for Retry-After: 0", () => {
		expect(rateLimitWaitMs(0, 1, { rng: rngOf(0) })).toBe(RATE_LIMIT_FLOOR_MS);
	});
});

describe("retryRateLimited", () => {
	const limitedOf = (r: { rl?: number | null }) =>
		r.rl === undefined ? undefined : { retryAfterMs: r.rl ?? undefined };

	test("returns at once when the first attempt is not rate limited", async () => {
		let calls = 0;
		const slept: number[] = [];
		const r = await retryRateLimited(
			async () => {
				calls++;
				return {};
			},
			limitedOf,
			{ sleep: async (ms) => void slept.push(ms), budgetMs: 60_000, rng: rngOf(0) },
		);
		expect(r).toEqual({});
		expect(calls).toBe(1);
		expect(slept).toEqual([]);
	});

	test("waits the server's Retry-After, then retries", async () => {
		const replies = [{ rl: 10_000 }, {}];
		const slept: number[] = [];
		const r = await retryRateLimited(async () => replies.shift()!, limitedOf, {
			sleep: async (ms) => void slept.push(ms),
			budgetMs: 60_000,
			rng: rngOf(0),
		});
		expect(r).toEqual({});
		expect(slept).toEqual([10_000]);
	});

	test("gives up with the rate-limited result once the wait budget is spent", async () => {
		let calls = 0;
		const slept: number[] = [];
		const r = await retryRateLimited(
			async () => {
				calls++;
				return { rl: 40_000 };
			},
			limitedOf,
			{ sleep: async (ms) => void slept.push(ms), budgetMs: 60_000, rng: rngOf(0) },
		);
		expect(r).toEqual({ rl: 40_000 });
		// 40 s fits the 60 s budget once; a second 40 s wait would not.
		expect(calls).toBe(2);
		expect(slept).toEqual([40_000]);
	});
});
