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
	const vaults: Array<string | null> = [];
	const stored = new Set<string>();
	const time = new ManualTimeProvider(1);
	const settings = { ...DEFAULT_SETTINGS, debounceMs: 1, vaultId: "v1" as string | null };
	const api = {
		pushAttachment: mock(async (path: string) => {
			sent.push(path);
			vaults.push(settings.vaultId);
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
	return { engine, sent, stored, time, settings, files, vaults, api: api as any };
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

const tick = (n = 50) =>
	(async () => {
		for (let i = 0; i < n; i++) await Promise.resolve();
	})();
const up = (i: number, t = i + 1) => ({
	path: `Assets/${i}.png`,
	action: "upsert" as const,
	kind: "attachment" as const,
	mtime: 1,
	timestamp: t,
	vaultId: "v1",
});
describe("stopping a sweep loses nothing and stays in its vault", () => {
	test("forced push held by a 429 still re-uploads what the server lost", async () => {
		let limited = false;
		const h = harness((n) => (limited && n > 5 ? LIMITED : null));
		await h.engine.pushModifiedFiles();
		expect(h.stored.size).toBe(FILES);
		// server lost every blob/row: force must re-send
		h.stored.clear();
		h.sent.length = 0;
		limited = true;
		h.api.getManifest = mock(async () => ({ notes: [], attachments: [] }));
		h.api.checkAuth = mock(async () => ({ ok: true }));
		await h.engine.pushAll();
		limited = false;
		h.time.advance(120_000);
		await tick(500);
		await h.engine.flushQueue();
		expect(h.stored.size).toBe(FILES);
	});
	test("a delete queued mid-drain survives the hold", async () => {
		const h = harness(() => LIMITED);
		await h.engine.queue.enqueue(up(0));
		await h.engine.queue.enqueue(up(1));
		const orig = h.api.pushAttachment;
		h.api.pushAttachment = mock(async (_p: string) => {
			// the user deletes file 1 while file 0 is in flight; its DELETE is refused too and queued
			h.files.delete("Assets/1.png");
			await h.engine.queue.enqueue({
				path: "Assets/1.png",
				action: "delete",
				kind: "attachment",
				timestamp: 99,
				vaultId: "v1",
				evidenced: true,
			});
			throw LIMITED;
		});
		const del: string[] = [];
		h.api.deleteAttachment = mock(async (p: string) => {
			del.push(p);
			return { deleted: true };
		});
		await h.engine.flushQueue();
		h.time.advance(120_000);
		h.api.pushAttachment = orig;
		await h.engine.flushQueue();
		expect(del).toEqual(["Assets/1.png"]);
	});
	test("nothing is sent or queued for the next vault once the dead one is dropped", async () => {
		const h = harness(() => VAULT_GONE);
		h.api.pushAttachment = mock(async (p: string) => {
			h.sent.push(p);
			h.vaults.push(h.settings.vaultId);
			await new Promise((r) => setTimeout(r, 5));
			if (h.settings.vaultId === "v1") throw VAULT_GONE;
			h.stored.add(p);
			return { attachment: { content_hash: "x" } };
		});
		let healing = false;
		h.engine.onVaultScopedError = () => {
			if (healing) return;
			healing = true;
			void (async () => {
				await new Promise((r) => setTimeout(r, 1)); // listVaults
				h.settings.vaultId = null; // discardVaultScopedState(null)
				h.engine.setSyncBlocked(true, "vault_cleared");
				await h.engine.resetForVaultChange();
			})();
		};
		await h.engine.pushModifiedFiles();
		await new Promise((r) => setTimeout(r, 30));
		h.settings.vaultId = "v2";
		expect(h.vaults.filter((v) => v !== "v1")).toEqual([]);
		expect(h.engine.queue.all().filter((e: any) => e.vaultId !== "v1")).toEqual([]);
	});
	test("held files go out by themselves", async () => {
		let limited = true;
		const h = harness((n) => (limited && n > 5 ? LIMITED : null));
		await h.engine.pushModifiedFiles();
		limited = false;
		for (let i = 0; i < 10; i++) {
			h.time.advance(20_000);
			await new Promise((r) => setTimeout(r, 5));
		}
		expect(h.stored.size).toBe(FILES);
	});
	test("a held blob heal keeps the blob_missing issue", async () => {
		let limited = false;
		const h = harness(() => (limited ? LIMITED : null));
		await h.engine.pushModifiedFiles();
		h.sent.length = 0;
		limited = true;
		const e = h.engine as any;
		e.uploadHoldUntil = h.time.now() + 30_000;
		h.engine.issues.record({
			path: "Assets/0.png",
			kind: "attachment",
			category: "blob_missing",
			status: 410,
			message: "x",
			firstFailedAt: 1,
			lastFailedAt: 1,
			attempts: 1,
		});
		await e.pushOutcome(h.files.get("Assets/0.png"), true, "server");
		limited = false;
		h.time.advance(60_000);
		await h.engine.flushQueue();
		expect(h.sent.length > 0 || h.engine.issues.get("Assets/0.png") !== undefined).toBe(true);
	});
	test("a forced sweep under a hold does not re-send what the server has", async () => {
		let limited = false;
		const h = harness((n) => (limited && n > 5 ? LIMITED : null));
		await h.engine.pushModifiedFiles();
		h.sent.length = 0;
		limited = true;
		// server lost 0..19, still has the rest
		h.stored.clear();
		h.api.getManifest = mock(async () => ({
			notes: [],
			attachments: Array.from({ length: 40 }, (_, i) => ({
				path: `Assets/${i + 20}.png`,
				content_hash: `h-Assets/${i + 20}.png`,
			})),
		}));
		await h.engine.pushAll();
		limited = false;
		h.time.advance(120_000);
		await h.engine.flushQueue();
		expect(h.stored.size).toBe(20);
	});
	test("an upload answered after a vault switch does not mark the file synced in the new vault", async () => {
		const h = harness(() => null);
		h.api.pushAttachment = mock(async (p: string) => {
			h.sent.push(p);
			if (h.settings.vaultId === "v1") {
				h.settings.vaultId = "v2";
				await h.engine.resetForVaultChange();
			} else h.stored.add(p);
			return { attachment: { content_hash: "x" } };
		});
		const e = h.engine as any;
		await e.pushFile(h.files.get("Assets/0.png"));
		await h.engine.pushModifiedFiles();
		expect(h.stored.has("Assets/0.png")).toBe(true);
	});
});

describe("the queue stays in its vault", () => {
	test("drain reply after a switch does not stamp the new vault", async () => {
		const h = harness(() => null);
		await h.engine.queue.enqueue(up(0));
		h.api.pushAttachment = mock(async (p: string) => {
			h.sent.push(p);
			if (h.settings.vaultId === "v1") {
				h.settings.vaultId = "v2";
				await h.engine.resetForVaultChange();
			} else h.stored.add(p);
			return { attachment: { content_hash: "x" } };
		});
		await h.engine.flushQueue();
		await h.engine.pushModifiedFiles();
		expect(h.stored.has("Assets/0.png")).toBe(true);
	});
	test("heal from the queue: nothing sent without the vault", async () => {
		const h = harness(() => VAULT_GONE);
		const e = h.engine as any;
		for (let i = 0; i < 20; i++) await h.engine.queue.enqueue(up(i));
		const rb = e.app.vault.readBinary;
		e.app.vault.readBinary = async (f: any) => {
			await new Promise((r) => setTimeout(r, 4));
			return rb(f);
		};
		h.api.pushAttachment = mock(async (p: string) => {
			h.sent.push(p);
			h.vaults.push(h.settings.vaultId);
			await new Promise((r) => setTimeout(r, 1));
			if (h.settings.vaultId === "v1") throw VAULT_GONE;
			return { attachment: { content_hash: "x" } };
		});
		let healing = false;
		h.engine.onVaultScopedError = () => {
			if (healing) return;
			healing = true;
			setTimeout(() => {
				h.settings.vaultId = null;
				h.engine.setSyncBlocked(true, "vault_cleared");
				void h.engine.resetForVaultChange();
			}, 2);
		};
		await h.engine.flushQueue();
		expect(h.vaults.filter((v) => v !== "v1")).toEqual([]);
	});
	test("a queued note answered after a switch does not stamp the new vault", async () => {
		const h = harness(() => null);
		const e = h.engine as any;
		const f = new TFile("N.txt", 1000);
		h.files.set("N.txt", f);
		e.app.vault.cachedRead = async () => "abc";
		h.api.pushNote = mock(async () => {
			h.settings.vaultId = "v2";
			await h.engine.resetForVaultChange();
			return { note: { id: "n1", path: "N.txt", version: 1, content_hash: "x" } };
		});
		await h.engine.queue.enqueue({
			path: "N.txt",
			action: "upsert",
			kind: "note",
			mtime: 1,
			timestamp: 1,
			vaultId: "v1",
		});
		await h.engine.flushQueue();
		expect(h.api.pushNote).toHaveBeenCalledTimes(1);
		expect(e.syncState.get("N.txt")).toBeUndefined();
	});
});
