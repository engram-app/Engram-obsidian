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
import { AttachmentTransfer } from "../src/attachment-transfer";
import { LimitExceededError } from "../src/limit-error";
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

const DOWN = new Error("net::ERR_INTERNET_DISCONNECTED");
const FULL = () => new LimitExceededError("attachments_quota_exceeded", null, null, 1, 1);

describe("a lost connection", () => {
	test("the sweep stops sending; every file still arrives after the reconnect", async () => {
		let down = true;
		const h = harness((n) => (down && n > 5 ? DOWN : null));

		await h.engine.pushModifiedFiles();

		expect(h.stored.size).toBe(5);
		expect(h.sent.length).toBeLessThanOrEqual(5 + 10);
		expect(h.engine.queue.all().length).toBe(FILES - 5);

		down = false;
		// The health check brings the plugin back, and that drains the queue.
		for (let i = 0; i < 5; i++) {
			h.time.advance(120_000);
			await tick(1000);
		}
		await h.engine.flushQueue();
		expect(h.stored.size).toBe(FILES);
		expect(h.engine.queue.all()).toEqual([]);
	});
});

describe("full attachment storage", () => {
	const issues = (h: ReturnType<typeof harness>) =>
		h.engine.issues.all().filter((i) => i.category === "quota").length;

	test("the sweep stops sending, and every file is still listed as over the limit", async () => {
		const h = harness((n) => (n > 5 ? FULL() : null));
		await h.engine.pushModifiedFiles();
		expect(h.sent.length).toBeLessThanOrEqual(5 + 10);
		expect(issues(h)).toBe(FILES - 5);
	});

	test("a smaller file than the refused one is still tried", async () => {
		const h = harness(() => FULL());
		const small = h.files.get("Assets/59.png");
		if (!small) throw new Error("no file");
		small.stat.size = 1;
		await h.engine.pushModifiedFiles();
		expect(h.sent).toContain("Assets/59.png");
	});

	test("a file the server already has is never listed as over the limit", async () => {
		let full = false;
		const h = harness(() => (full ? FULL() : null));
		await h.engine.pushModifiedFiles();
		expect(h.stored.size).toBe(FILES);

		full = true;
		const added = new TFile("Assets/00-new.png", 1000);
		const synced = [...h.files];
		h.files.clear();
		for (const [p, f] of [[added.path, added] as const, ...synced]) h.files.set(p, f);
		// A touched but unchanged file is a candidate of the same sweep.
		for (const f of h.files.values()) f.stat.mtime = Date.now() + 60_000;
		await h.engine.pushModifiedFiles();
		await h.engine.pushModifiedFiles();
		expect(h.engine.issues.all().map((i) => i.path)).toEqual([added.path]);
	});

	test("an upgrade sends every file that was held", async () => {
		let full = true;
		const h = harness(() => (full ? FULL() : null));
		await h.engine.pushModifiedFiles();
		full = false;
		await h.engine.resyncSkippedAttachments();
		expect(h.stored.size).toBe(FILES);
	});
});

test("a file refused because its vault is gone is not sent a second time", async () => {
	const routes: string[] = [];
	const transfer = new AttachmentTransfer(async (_method: string, path: string) => {
		routes.push(path);
		throw VAULT_GONE;
	});
	const e = await transfer
		.upload("Assets/0.png", new Uint8Array([1, 2, 3]).buffer, "image/png", 1)
		.catch((x: unknown) => x);
	// Not a DirectFallback, which would send the bytes again via the server.
	expect(e).toBe(VAULT_GONE);
	expect(routes).toHaveLength(1);
});

// A hold must never decide more than the server did (review of #864).
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const plan = (tier: any, cap: number) => ({
	tier,
	attachmentsTextOnly: false,
	maxFileBytes: 1e9,
	attachmentBytesCap: cap,
	updatedAt: 1,
});
const _quota = (h: any) => h.engine.issues.all().filter((i: any) => i.category === "quota").length;
const quotaIssues = (h: any) => h.engine.issues.all().filter((i: any) => i.category === "quota");
const park = (h: any, p: string, category: string) =>
	h.engine.issues.record({
		path: p,
		kind: "attachment",
		category,
		message: "x",
		status: 415,
		parkedAt: h.engine.parkStamp(h.files.get(p)),
		firstFailedAt: 1,
		lastFailedAt: 1,
		attempts: 1,
	});

test("offline mid-sweep: parked files are not re-sent on reconnect", async () => {
	let down = true;
	const h = harness((n) => (down && n > 2 ? DOWN : FULL()));
	// 0..19 new; 20..59 already refused for good (quota)
	for (let i = 20; i < 40; i++) park(h, `Assets/${i}.png`, "quota");
	for (let i = 40; i < 60; i++) park(h, `Assets/${i}.png`, "unsupported");
	(h.engine as any).noteStorageFull = () => {};
	await h.engine.pushModifiedFiles();
	const _parkedQueued = h.engine.queue
		.all()
		.filter((e) => Number(e.path.match(/\d+/)![0]) >= 20).length;
	down = false;
	h.sent.length = 0;
	for (let i = 0; i < 5; i++) {
		h.time.advance(120_000);
		await settle();
	}
	await h.engine.flushQueue();
	const again = h.sent.filter((p) => Number(p.match(/\d+/)![0]) >= 20).length;
	expect(again).toBe(0);
});

test("a real plan upgrade (applyPlanState free->starter) sends what was held", async () => {
	let full = true;
	const h = harness(() => (full ? FULL() : null));
	h.engine.hydratePlanState(plan("free", 1 << 30) as any);
	await h.engine.pushModifiedFiles();
	full = false;
	h.engine.applyPlanState(plan("starter", 10 * (1 << 30)) as any);
	await settle();
	for (let i = 0; i < 5; i++) {
		h.time.advance(700_000);
		await settle();
		await h.engine.selfHealSweep();
	}
	expect(h.stored.size).toBe(FILES);
});

test("new files added right after the upgrade are sent", async () => {
	let full = true;
	const h = harness(() => (full ? FULL() : null));
	h.engine.hydratePlanState(plan("free", 1 << 30) as any);
	await h.engine.pushModifiedFiles();
	full = false;
	h.engine.applyPlanState(plan("starter", 10 * (1 << 30)) as any);
	await settle();
	for (let i = 0; i < 20; i++) h.files.set(`New/${i}.png`, new TFile(`New/${i}.png`, 1000));
	for (let i = 0; i < 5; i++) {
		await h.engine.pushModifiedFiles();
		h.time.advance(700_000);
		await settle();
	}
	const n = [...h.stored].filter((p) => p.startsWith("New/")).length;
	expect(n).toBe(20);
});

test("room freed: a success clears the hold; new files are sent", async () => {
	let full = true;
	const h = harness(() => (full ? FULL() : null));
	await h.engine.pushModifiedFiles();
	full = false; // user deleted attachments on another device
	const probe = new TFile("probe.png", 5000);
	h.files.set("probe.png", probe);
	expect(await (h.engine as any).pushFile(probe)).toBe(true); // a user event goes out and lands
	for (let i = 0; i < 20; i++) h.files.set(`New/${i}.png`, new TFile(`New/${i}.png`, 1000));
	for (let i = 0; i < 5; i++) {
		await h.engine.pushModifiedFiles();
		h.time.advance(700_000);
		await settle();
	}
	const n = [...h.stored].filter((p) => p.startsWith("New/")).length;
	expect(n).toBe(20);
});

test("push-all from a second device: files the server has are not listed", async () => {
	const h = harness(() => null);
	const has = new Set(Array.from({ length: 50 }, (_, i) => `Assets/${i + 10}.png`));
	const orig = h.api.pushAttachment;
	h.api.pushAttachment = mock(async (p: string, ...a: any[]) => {
		if (has.has(p)) return orig(p, ...a); // same path, same bytes: 200 even over quota
		h.sent.push(p);
		await Promise.resolve();
		throw FULL();
	});
	h.api.checkAuth = mock(async () => ({ ok: true }));
	h.api.getManifest = mock(async () => ({
		notes: [],
		attachments: [...has].map((p) => ({ path: p, content_hash: `h-${p}` })),
	}));
	await h.engine.pushAll();
	const wrong = h.engine.issues
		.all()
		.filter((i) => i.category === "quota" && has.has(i.path)).length;
	expect(wrong).toBe(0);
});

test("a queue drain into full storage stops too", async () => {
	let mode: any = LIMITED;
	const h = harness((n) => (n > 5 ? mode : null));
	await h.engine.pushModifiedFiles(); // 429: the rest is queued
	mode = FULL();
	h.sent.length = 0;
	h.time.advance(60_000);
	await settle();
	await h.engine.flushQueue();
	expect(h.sent.length).toBeLessThanOrEqual(10);
});

test("a standing park or pre-gate keeps its own reason", async () => {
	const h = harness(() => FULL());
	h.engine.hydratePlanState({ ...plan("free", 1), maxFileBytes: 2000 } as any);
	h.files.get("Assets/50.png")!.stat.size = 5000; // too large for the plan
	park(h, "Assets/51.png", "unsupported");
	await h.engine.pushModifiedFiles();
	expect(h.engine.issues.get("Assets/50.png")?.category).toBe("too_large");
	expect(h.engine.issues.get("Assets/51.png")?.category).toBe("unsupported");
});

test("an offline-held upload under a pending folder op does not spin", async () => {
	const h = harness((n) => (n > 5 ? DOWN : null));
	await h.engine.pushModifiedFiles();
	const e = h.engine as any;
	e.underPendingFolderOp = () => true;
	let runs = 0;
	const orig = e.runFlushQueue.bind(e);
	e.runFlushQueue = () => {
		runs++;
		return orig();
	};
	// keep network-failed entries out: only the held ones
	for (const q of h.engine.queue.all())
		if (q.attempts || q.nextAttemptAt === undefined) h.engine.queue.cancel(q.path, "v1");
	e.goOnline();
	for (let i = 0; i < 200; i++) {
		await settle(0);
		h.time.advance(0);
	}
	expect(runs).toBeLessThan(10);
});

test("an offline hold keeps a queued forced flag", async () => {
	const h = harness(() => null);
	await h.engine.pushModifiedFiles();
	const f = h.files.get("Assets/0.png")!;
	const e = h.engine as any;
	await h.engine.queue.enqueue({ ...e.uploadEntry(f, true) });
	e.offline = true;
	await e.pushFileBulk(f);
	expect(h.engine.queue.get("Assets/0.png", "v1")?.forced).toBe(true);
});

test("room freed from another device: files never sent go out after the hold", async () => {
	let full = true;
	const h = harness(() => (full ? FULL() : null));
	await h.engine.pushModifiedFiles();
	for (let i = 0; i < 20; i++) h.files.set(`New/${i}.png`, new TFile(`New/${i}.png`, 1000));
	full = false; // attachments deleted on the web
	for (let i = 0; i < 5; i++) {
		await h.engine.pushModifiedFiles();
		h.time.advance(700_000);
		await settle();
	}
	const n = [...h.stored].filter((p) => p.startsWith("New/")).length;
	expect(n).toBe(20);
});

test("held files that fit go out while bigger ones are still refused", async () => {
	let room = 0;
	const h = harness(() => null);
	const orig = h.api.pushAttachment;
	h.api.pushAttachment = mock(async (p: string, ...a: any[]) => {
		if (h.files.get(p)!.stat.size <= room) return orig(p, ...a);
		h.sent.push(p);
		await Promise.resolve();
		throw FULL();
	});
	for (const f of h.files.values()) f.stat.size = 1000;
	await h.engine.pushModifiedFiles();
	const unsent = quotaIssues(h).filter((i: any) => i.unsent).length;
	expect(unsent).toBeGreaterThan(0);
	room = 1_000_000;
	const small = [...h.files];
	h.files.clear();
	for (let b = 0; b < 200; b++) {
		const f = new TFile(`Big/${b}.mov`, 1);
		f.stat.size = 5_000_000;
		h.files.set(f.path, f);
	}
	for (const [p, f] of small) h.files.set(p, f);
	h.time.advance(601_000);
	await settle();
	await h.engine.pushModifiedFiles();
	expect(h.stored.size).toBe(unsent);
});

test("a held file the pull finds on the server loses its over-limit label", async () => {
	const h = harness(() => FULL());
	await h.engine.pushModifiedFiles();
	const path = quotaIssues(h).find((i: any) => i.unsent)!.path;
	const file = h.files.get(path)!;
	const bytes = await (h.engine as any).app.vault.readBinary(file);
	file.stat.size = bytes.byteLength;
	const change = {
		path,
		content_hash: "h1",
		mime_type: "image/png",
		size_bytes: bytes.byteLength,
		mtime: 1,
		updated_at: "2026-01-01T00:00:00Z",
		deleted: false,
	};
	await h.engine.applyAttachmentChange(change as any, undefined, bytes);
	expect(h.engine.issues.get(path)).toBeUndefined();
});

test("re-sending files the server has does not end the storage hold", async () => {
	const h = harness(() => null);
	const has = new Set(Array.from({ length: 30 }, (_, i) => `Assets/${i * 2}.png`));
	const orig = h.api.pushAttachment;
	let refused = 0;
	h.api.pushAttachment = mock(async (p: string, ...a: any[]) => {
		if (has.has(p)) return orig(p, ...a);
		refused++;
		await Promise.resolve();
		throw FULL();
	});
	h.api.checkAuth = mock(async () => ({ ok: true }));
	h.api.getManifest = mock(async () => ({
		notes: [],
		attachments: [...has].map((p) => ({ path: p, content_hash: `h-${p}` })),
	}));
	await h.engine.pushAll();
	expect(refused).toBeLessThanOrEqual(10);
});

test("a storage refusal answered after an account switch holds nothing there", async () => {
	const h = harness(() => FULL());
	await h.engine.queue.enqueue({
		path: "Assets/0.png",
		action: "upsert",
		kind: "attachment",
		mtime: 1,
		timestamp: 1,
		vaultId: "v1",
	} as any);
	h.api.pushAttachment = mock(async () => {
		h.settings.vaultId = "v2";
		h.engine.bumpAuthGeneration();
		await h.engine.resetForVaultChange();
		throw FULL();
	});
	await h.engine.flushQueue();
	expect((h.engine as any).storageFull).toBeNull();
});
