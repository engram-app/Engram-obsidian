/**
 * One refused upload must not become thousands (prod, 2026-12-23).
 *
 *  - A deleted vault: every upload answers 404 `vault_not_found`. The error was
 *    recorded on the file and never reached the dead-vault heal, so one device
 *    sent about 6,500 refused uploads a day.
 *  - A rate limit: the server limits uploads per account, but the sweep went on
 *    to send every remaining file. One first sync got 1,898 replies of 429.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { destroyRemoteLog } from "../src/remote-log";
import { SyncEngine } from "../src/sync";
import { ManualTimeProvider } from "../src/time-provider";
import { DEFAULT_SETTINGS } from "../src/types";

const FILES = 60;
const VAULT_GONE = {
	status: 404,
	json: { error: "Vault not found", code: "vault_not_found" },
};
const LIMITED = { status: 429, headers: { "retry-after": "30" } };

function harness(reply: (n: number) => unknown | null) {
	const files = new Map(
		Array.from({ length: FILES }, (_, i) => `Assets/${i}.png`).map((p) => [
			p,
			new TFile(p, 1000),
		]),
	);
	const sent: string[] = [];
	const stored = new Set<string>();
	const time = new ManualTimeProvider(1);
	const settings = { ...DEFAULT_SETTINGS, debounceMs: 1, vaultId: "v1" as string | null };
	const api = {
		pushAttachment: mock(async (path: string) => {
			sent.push(path);
			await Promise.resolve();
			const err = reply(sent.length);
			if (err) throw err;
			stored.add(path);
			return { attachment: { content_hash: `h-${path}` } };
		}),
		health: mock().mockResolvedValue(true),
		ping: mock().mockResolvedValue({ ok: true }),
		getRateLimit: mock().mockResolvedValue(0),
	} as unknown as EngramApi;
	const app = {
		vault: {
			configDir: ".obsidian",
			readBinary: mock(async (f: TFile) => new TextEncoder().encode(f.path).buffer),
			cachedRead: mock(async () => ""),
			getFiles: () => [...files.values()],
			getFileByPath: (p: string) => files.get(p) ?? null,
			getAbstractFileByPath: (p: string) => files.get(p) ?? null,
			getName: () => "Test Vault",
		},
		fileManager: { trashFile: mock(async () => {}) },
		workspace: { getActiveViewOfType: () => null },
	} as any;
	const engine = new SyncEngine(
		app,
		api,
		settings as any,
		mock().mockResolvedValue(undefined),
		time,
	);
	engine.setReady();
	return { engine, sent, stored, time, settings };
}

afterEach(async () => {
	await destroyRemoteLog();
});

describe("a deleted vault", () => {
	test("a refused upload reaches the dead-vault heal, and the sweep stops with the vault", async () => {
		const h = harness(() => VAULT_GONE);
		// What the heal does once the vault list confirms it.
		const seen = mock(() => void h.engine.resetForVaultChange());
		h.engine.onVaultScopedError = seen;

		await h.engine.pushModifiedFiles();

		expect(seen).toHaveBeenCalled();
		expect(h.sent.length).toBeLessThanOrEqual(10);
	});

	test("so does one refused from the queue", async () => {
		const h = harness(() => VAULT_GONE);
		const seen = mock();
		h.engine.onVaultScopedError = seen;
		await h.engine.queue.enqueue({
			path: "Assets/0.png",
			action: "upsert",
			kind: "attachment",
			mtime: 1,
			timestamp: 1,
			vaultId: "v1",
		});

		await h.engine.flushQueue();

		expect(seen).toHaveBeenCalledTimes(1);
	});

	test("a 404 about the file itself is not reported as a missing vault", async () => {
		const h = harness(() => ({ status: 404, json: { error: "not_found" } }));
		const seen = mock();
		h.engine.onVaultScopedError = seen;
		await h.engine.pushModifiedFiles();
		expect(seen).not.toHaveBeenCalled();
	});

	// The hook used to be set inside the engine's save callback, under
	// `data.lastSync !== undefined`: never reached when no sync succeeds.
	test("the plugin sets the heal hook at load, not after a successful sync", () => {
		const main = readFileSync(join(import.meta.dir, "..", "src", "main.ts"), "utf8");
		const start = main.indexOf("this.syncEngine = new SyncEngine(");
		const end = main.indexOf("\n\t\t});", start);
		const hook = main.indexOf("this.syncEngine.onVaultScopedError =");
		expect(start).toBeGreaterThan(-1);
		expect(end).toBeGreaterThan(start);
		expect(hook).toBeGreaterThan(end);
	});
});

describe("a rate limit", () => {
	test("the sweep stops sending; every file still arrives once the wait is over", async () => {
		let limited = true;
		const h = harness((n) => (limited && n > 5 ? LIMITED : null));

		await h.engine.pushModifiedFiles();

		// 5 stored, then at most the window already in flight is refused.
		expect(h.stored.size).toBe(5);
		expect(h.sent.length).toBeLessThanOrEqual(5 + 10);
		expect(h.engine.queue.all().length).toBe(FILES - 5);

		// Still held: a drain sends nothing.
		const before = h.sent.length;
		await h.engine.flushQueue();
		expect(h.sent.length).toBe(before);

		limited = false;
		h.time.advance(60_000);
		await h.engine.flushQueue();
		expect(h.stored.size).toBe(FILES);
		expect(h.engine.queue.all()).toEqual([]);
	});

	test("a drain stops at the first refusal too", async () => {
		const h = harness(() => LIMITED);
		for (let i = 0; i < 20; i++) {
			await h.engine.queue.enqueue({
				path: `Assets/${i}.png`,
				action: "upsert",
				kind: "attachment",
				mtime: 1,
				timestamp: i + 1,
				vaultId: "v1",
			});
		}
		await h.engine.flushQueue();
		expect(h.sent.length).toBe(1);
		expect(h.engine.queue.all().length).toBe(20);
	});
});
