/**
 * Incident 2026-11-30: a desktop on 1.40.0 got 429 on the pre-sync ping, logged
 * "Auth failed (429)" and the full sync after a settings change failed. A busy
 * server is not an auth failure: the check waits what the server asked, then
 * retries, and only gives up (as rate limited, never as auth) past its budget.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import type { EngramApi } from "../src/api";
import { initRemoteLog, rlog } from "../src/remote-log";
import { SyncEngine } from "../src/sync";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS } from "../src/types";

const limited = (retryAfterMs?: number) => ({
	ok: false,
	error: "Too many requests. Wait a moment and try again.",
	rateLimited: true,
	retryAfterMs,
});

const engines: SyncEngine[] = [];
afterEach(() => {
	for (const e of engines) e.destroy();
	engines.length = 0;
});

function setup(ping: ReturnType<typeof mock>) {
	const clock = new ManualTimeProvider();
	const api = { ping } as unknown as EngramApi;
	const app = { vault: { configDir: ".obsidian" } } as any;
	const engine = new SyncEngine(app, api, { ...DEFAULT_SETTINGS }, mock(), clock);
	engines.push(engine);
	return { engine, clock };
}

/** Let awaited microtasks run between clock advances. */
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("pre-sync auth check under rate limiting", () => {
	test("a 429 waits the server's Retry-After and retries, then passes", async () => {
		const ping = mock()
			.mockResolvedValueOnce(limited(10_000))
			.mockResolvedValueOnce({ ok: true });
		const { engine, clock } = setup(ping);

		let done = false;
		const run = (engine as any).checkAuthBeforeSync("fullSync").then(() => (done = true));
		await settle();
		expect(ping).toHaveBeenCalledTimes(1);
		clock.advance(9_999);
		await settle();
		expect(ping).toHaveBeenCalledTimes(1); // still honouring Retry-After
		clock.advance(3_000); // past 10 s plus any jitter
		await settle();
		await run;
		expect(done).toBe(true);
		expect(ping).toHaveBeenCalledTimes(2);
	});

	test("past the budget it fails as rate limited, never as an auth failure", async () => {
		const lines: string[] = [];
		initRemoteLog().configure(
			async (entries) => void lines.push(...entries.map((e) => e.message)),
			"1.0.0",
			"desktop",
		);
		const ping = mock().mockResolvedValue(limited(5 * 60_000));
		const { engine } = setup(ping);

		await expect((engine as any).checkAuthBeforeSync("fullSync")).rejects.toThrow(
			"Too many requests",
		);
		// A 5 min Retry-After does not fit the wait budget: one try, no sleep.
		expect(ping).toHaveBeenCalledTimes(1);
		await rlog().flush();
		expect(lines.some((l) => l.includes("Auth failed"))).toBe(false);
	});

	test("a real auth failure is still reported as one", async () => {
		const ping = mock().mockResolvedValue({ ok: false, error: "Invalid API key" });
		const { engine } = setup(ping);
		await expect((engine as any).checkAuthBeforeSync("fullSync")).rejects.toThrow(
			"Invalid API key",
		);
		expect(ping).toHaveBeenCalledTimes(1);
	});
});
