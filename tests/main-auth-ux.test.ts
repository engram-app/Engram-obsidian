/**
 * Tests: auth-failure surfacing (#420 P2).
 *
 * Prod 2026-08-12: the token family was revoked mid-first-sync. The status bar
 * kept saying "Engram: ready" with a click that silently did nothing, the open
 * preview modal spun for 8s then blamed the connection, and nothing anywhere
 * said "sign in again". These pin the honest states.
 */
import { describe, expect, test } from "bun:test";
import EngramSyncPlugin, { shouldFailPreviewOnJoinRejection } from "../src/main";
import { PreviewUnavailableError } from "../src/preview-error";
import { destroyRemoteLog, initRemoteLog } from "../src/remote-log";
import { computeSyncFingerprint } from "../src/sync-fingerprint";
import { planLoadErrorMessage } from "../src/sync-preview-modal";
import type { SyncStatus } from "../src/types";

describe("planLoadErrorMessage", () => {
	test("auth configured → connection copy; signed out → sign-in copy", () => {
		expect(planLoadErrorMessage(true)).toMatch(/connection/i);
		expect(planLoadErrorMessage(false)).toMatch(/sign in/i);
		// The signed-out copy must never blame the network — that's the lie the
		// incident shipped.
		expect(planLoadErrorMessage(false)).not.toMatch(/connection/i);
	});
});

describe("planLoadErrorMessage by failure reason", () => {
	test("each typed reason gets its own copy; only untyped errors blame the connection", () => {
		const msg = (r: any) => planLoadErrorMessage(true, new PreviewUnavailableError(r));
		const all = [
			"join_rejected",
			"no_vault",
			"identity_mismatch",
			"no_local_store",
			"timeout",
		].map(msg);
		expect(new Set(all).size).toBe(all.length);
		for (const m of all) expect(m).not.toMatch(/connection/i);
		expect(planLoadErrorMessage(true, new Error("fetch failed"))).toMatch(/connection/i);
		// signed out still wins over the reason
		expect(planLoadErrorMessage(false, new PreviewUnavailableError("timeout"))).toMatch(
			/sign in/i,
		);
	});
});

describe("shouldFailPreviewOnJoinRejection", () => {
	test("only terminal rejections fail the preview fast; retryable ones keep waiting", () => {
		for (const r of [
			"account_suspended",
			"account_deleted",
			"api_access_not_available",
			"crdt_proto_too_old",
		])
			expect(shouldFailPreviewOnJoinRejection(r)).toBe(true);
		for (const r of ["onboarding_required", "rotation_in_progress", "rate_limited", undefined])
			expect(shouldFailPreviewOnJoinRejection(r)).toBe(false);
	});
});

describe("status bar when signed out", () => {
	function fakeFor(settings: Record<string, unknown>) {
		const texts: string[] = [];
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			settings,
			statusBarEl: {
				setText(t: string) {
					texts.push(t);
				},
				setAttribute(_k: string, _v: string) {},
			},
			syncEngine: {
				isSyncBlocked() {
					return false;
				},
			},
			syncLog: null,
			liveConnected: false,
		});
		return { fake, texts };
	}
	const idle: SyncStatus = { state: "idle", pending: 0, queued: 0 } as SyncStatus;
	// The 2026-08-12 incident is a user who WAS working and then got forcibly
	// signed out — so they have a lastSync. That is what makes "signed out" the
	// right words for them, and what distinguishes them from someone who never
	// linked at all (covered separately below).
	const idleAfterWorking: SyncStatus = {
		...idle,
		lastSync: "2026-08-12T00:00:00Z",
	} as SyncStatus;

	test("no auth configured → says signed out, not ready", () => {
		const { fake, texts } = fakeFor({});
		(
			EngramSyncPlugin.prototype as unknown as {
				updateStatusBar(this: unknown, s: SyncStatus): void;
			}
		).updateStatusBar.call(fake, idleAfterWorking);
		expect(texts[0]).toMatch(/signed out/i);
		expect(texts[0]).not.toMatch(/ready/i);
	});

	// A user who never linked was never signed IN, so "signed out" reads like
	// something broke rather than something is unfinished. Same protection —
	// still never "ready" — different words.
	test("never synced → says not connected, still not ready", () => {
		const { fake, texts } = fakeFor({});
		(
			EngramSyncPlugin.prototype as unknown as {
				updateStatusBar(this: unknown, s: SyncStatus): void;
			}
		).updateStatusBar.call(fake, idle);
		expect(texts[0]).toMatch(/not connected/i);
		expect(texts[0]).not.toMatch(/ready/i);
	});

	test("auth configured → unchanged ready state", () => {
		const { fake, texts } = fakeFor({ apiUrl: "https://api", refreshToken: "rt" });
		(
			EngramSyncPlugin.prototype as unknown as {
				updateStatusBar(this: unknown, s: SyncStatus): void;
			}
		).updateStatusBar.call(fake, idle);
		expect(texts[0]).toBe("Engram: ready");
	});
});

describe("clearAuthAndPromptRelink surfaces into an open preview modal", () => {
	test("sets the sign-in plan error on the open modal", async () => {
		const planErrors: string[] = [];
		let vaultWipes = 0;
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			settings: { refreshToken: "rt" } as Record<string, unknown>,
			api: { setAuthProvider(_p: unknown) {}, setVaultId(_v: unknown) {} },
			authProvider: null,
			noteStream: null,
			liveConnected: false,
			everConnected: false,
			openPreviewModal: {
				setPlanError(msg: string) {
					planErrors.push(msg);
				},
			},
			async savePluginData(_ls: unknown) {},
			syncEngine: {
				async resetForVaultChange() {
					vaultWipes++;
				},
				getLastSync() {
					return 0;
				},
				getStatus() {
					return { state: "idle", pending: 0, queued: 0 };
				},
			},
			updateStatusBar(_s: unknown) {},
		});

		await (
			EngramSyncPlugin.prototype as unknown as {
				clearAuthAndPromptRelink(reason: string, notify: boolean): Promise<void>;
			}
		).clearAuthAndPromptRelink.call(fake, "test", false);

		// The open modal must flip to the sign-in error instead of spinning
		// until the enumerate budget expires and blaming the connection.
		expect(planErrors).toEqual([planLoadErrorMessage(false)]);
		// #1409 review: `withClearedAuth` nulls `vaultId`, so this IS a vault
		// change. Re-linking to a different account or a second vault used to
		// inherit the previous vault's note-id map.
		expect(vaultWipes).toBe(1);
		expect(fake.settings.vaultId).toBeNull();
	});
});

describe("round-1 review fixes (#422)", () => {
	test("signed-out status wins over the sync-error override", () => {
		const texts: string[] = [];
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			settings: {},
			statusBarEl: {
				setText(t: string) {
					texts.push(t);
				},
				setAttribute(_k: string, _v: string) {},
			},
			syncEngine: {
				isSyncBlocked() {
					return false;
				},
			},
			// Dead auth PRODUCES logged sync errors — the exact state the
			// signed-out branch exists for must not be masked by the error badge.
			syncLog: {
				errorCount() {
					return 3;
				},
			},
			liveConnected: false,
		});
		(
			EngramSyncPlugin.prototype as unknown as {
				updateStatusBar(this: unknown, s: SyncStatus): void;
			}
		).updateStatusBar.call(fake, {
			state: "idle",
			pending: 0,
			queued: 0,
			// Had been syncing before the forced sign-out — that is the incident.
			lastSync: "2026-08-12T00:00:00Z",
		} as SyncStatus);
		expect(texts[0]).toMatch(/signed out/i);
		// The point of the guard: the error badge must not overwrite it.
		expect(texts[0]).not.toMatch(/sync errors/i);
	});

	test("trackPreviewModal registers a modal for the auth poke; untrack clears it", async () => {
		const planErrors: string[] = [];
		const modal = {
			close() {},
			setPlanError(msg: string) {
				planErrors.push(msg);
			},
		};
		const proto = EngramSyncPlugin.prototype as unknown as {
			trackPreviewModal(this: unknown, m: unknown): void;
			untrackPreviewModal(this: unknown, m: unknown): void;
			clearAuthAndPromptRelink(this: unknown, reason: string, notify: boolean): Promise<void>;
		};
		const base = {
			settings: { refreshToken: "rt" } as Record<string, unknown>,
			api: { setAuthProvider(_p: unknown) {}, setVaultId(_v: unknown) {} },
			authProvider: null,
			noteStream: null,
			liveConnected: false,
			everConnected: false,
			openPreviewModal: null as unknown,
			async savePluginData(_ls: unknown) {},
			syncEngine: {
				async resetForVaultChange() {},
				getLastSync() {
					return 0;
				},
				getStatus() {
					return { state: "idle", pending: 0, queued: 0 };
				},
			},
			updateStatusBar(_s: unknown) {},
		};
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), base);

		proto.trackPreviewModal.call(fake, modal);
		await proto.clearAuthAndPromptRelink.call(fake, "test", false);
		expect(planErrors).toEqual([planLoadErrorMessage(false)]);

		const fake2 = Object.assign(Object.create(EngramSyncPlugin.prototype), base, {
			settings: { refreshToken: "rt" },
		});
		proto.trackPreviewModal.call(fake2, modal);
		proto.untrackPreviewModal.call(fake2, modal);
		planErrors.length = 0;
		await proto.clearAuthAndPromptRelink.call(fake2, "test", false);
		expect(planErrors).toEqual([]);
	});

	test("no em dashes in the new user-facing copy", () => {
		expect(planLoadErrorMessage(true)).not.toContain("\u2014");
		expect(planLoadErrorMessage(false)).not.toContain("\u2014");
	});
});

describe("opening the sync gate re-runs the catch-up (#425)", () => {
	// While the gate is shut, catchupViaSeqReplay now bails before walking, so
	// no feed rows are consumed and the cursor is preserved. That is correct —
	// but it means the rows are still WAITING when the gate opens, and nothing
	// was asking for them: markSyncGateAccepted re-fired STEP1 enrollment and
	// then stopped. The pull only happened if the user separately triggered a
	// FullSync, which is precisely the path that failed in prod on 2026-08-13.
	const fakePlugin = () => {
		const calls: string[] = [];
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			settings: {
				refreshToken: "rt",
				userEmail: "a@b.test",
				vaultId: "v1",
				apiKey: "",
			},
			syncGateAcceptedFor: null,
			syncEngine: {
				setSyncBlocked(v: boolean) {
					calls.push(`setSyncBlocked(${v})`);
				},
				blockedForMs: () => 0 as number | null,
				getLastSync: () => 0,
				getStatus: () => ({ state: "idle", pending: 0, queued: 0 }),
				catchupViaSeqReplay: async () => {
					calls.push("catchupViaSeqReplay");
					return {};
				},
				isSyncBlocked: () => true,
				discardGateJournal() {
					calls.push("discardGateJournal");
				},
				replayGateJournal: async () => {
					calls.push("replayGateJournal");
				},
				resendUnackedOnGateOpen() {
					calls.push("resendUnackedOnGateOpen");
				},
			},
			crdtEnrollment: {
				resetAll() {
					calls.push("resetAll");
				},
			},
			async savePluginData() {},
			updateStatusBar() {},
		});
		return { fake, calls };
	};

	test("markSyncGateAccepted unblocks AND pulls what the gate held back", async () => {
		const { fake, calls } = fakePlugin();

		await fake.markSyncGateAccepted();

		expect(calls).toContain("setSyncBlocked(false)");
		expect(calls).toContain("catchupViaSeqReplay");
		// #658: edits past the server-acked mark the gate held back go now.
		expect(calls).toContain("resendUnackedOnGateOpen");
		// Order matters: pulling before the unblock would bail on the closed gate.
		expect(calls.indexOf("setSyncBlocked(false)")).toBeLessThan(
			calls.indexOf("catchupViaSeqReplay"),
		);
	});

	// Without this line a stall at the first-sync modal is invisible: PostHog
	// has no client events and the plugin only logged the gate being CLOSED
	// (prod 2026-10-08: ~2 min between link and first replay, unattributable).
	const captureInfo = () => {
		const logger = initRemoteLog();
		const lines: string[] = [];
		(logger as unknown as { info: unknown }).info = (_c: string, m: string) => {
			lines.push(m);
		};
		return lines;
	};

	test("opening the gate logs how long it was closed and why", async () => {
		const lines = captureInfo();
		const { fake } = fakePlugin();
		fake.syncEngine.blockedForMs = () => 125_400;
		try {
			await fake.markSyncGateAccepted();
		} finally {
			await destroyRemoteLog();
		}
		expect(lines).toContain("sync_gate_opened waited_s=125 context=first-time");
	});

	test("a vault switch is labelled as such", async () => {
		const lines = captureInfo();
		const { fake } = fakePlugin();
		fake.syncGateAcceptedFor = "old-fingerprint";
		fake.syncEngine.blockedForMs = () => 3_000;
		try {
			await fake.markSyncGateAccepted();
		} finally {
			await destroyRemoteLog();
		}
		expect(lines).toContain("sync_gate_opened waited_s=3 context=vault-switch");
	});

	// markSyncGateAccepted also runs when the user re-picks a direction on an
	// already-open gate; that is not an opening and must not look like one.
	test("an already-open gate logs nothing", async () => {
		const lines = captureInfo();
		const { fake } = fakePlugin();
		fake.syncEngine.blockedForMs = () => null;
		try {
			await fake.markSyncGateAccepted();
		} finally {
			await destroyRemoteLog();
		}
		expect(lines.filter((l) => l.startsWith("sync_gate_opened"))).toEqual([]);
	});

	// #247: the modal's sync direction reconciles the vault itself. Replaying
	// gate-window deletes on top would override the user's pick.
	test("markSyncGateAccepted discards the gate journal before unblocking", async () => {
		const { fake, calls } = fakePlugin();

		await fake.markSyncGateAccepted();

		expect(calls).not.toContain("replayGateJournal");
		expect(calls.indexOf("discardGateJournal")).toBeGreaterThanOrEqual(0);
		expect(calls.indexOf("discardGateJournal")).toBeLessThan(
			calls.indexOf("setSyncBlocked(false)"),
		);
	});

	test("smart-merge keeps the journal and replays it before the catch-up", async () => {
		const { fake, calls } = fakePlugin();

		await fake.markSyncGateAccepted({ replayGateJournal: true });

		expect(calls).not.toContain("discardGateJournal");
		expect(calls.indexOf("setSyncBlocked(false)")).toBeLessThan(
			calls.indexOf("replayGateJournal"),
		);
		expect(calls.indexOf("replayGateJournal")).toBeLessThan(
			calls.indexOf("catchupViaSeqReplay"),
		);
	});

	test("runSyncFromChoice: only smart-merge asks to replay the journal", async () => {
		const seen: Record<string, unknown> = {};
		for (const choice of [
			"smart-merge",
			"pull-all-delete-local",
			"pull-all-keep-local",
			"push-all-delete-remote",
			"push-all-keep-remote",
		] as const) {
			const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
				async markSyncGateAccepted(opts?: { replayGateJournal?: boolean }) {
					seen[choice] = opts?.replayGateJournal ?? false;
				},
				syncEngine: {
					fullSync: async () => ({ pulled: 0, pushed: 0 }),
					pullAll: async () => 0,
					pushAll: async () => 0,
					beginReplaceRemote: () => new Set<string>(),
					ignoreRevision: () => 0,
				},
			});
			await fake.runSyncFromChoice(choice);
		}
		expect(seen).toEqual({
			"smart-merge": true,
			"pull-all-delete-local": false,
			"pull-all-keep-local": false,
			"push-all-delete-remote": false,
			"push-all-keep-remote": false,
		});
	});

	test("replace-remote that stopped on an ignore change says so, not 'replaced'", async () => {
		const { __noticeCapture } = await import("obsidian");
		for (const stopped of [true, false]) {
			__noticeCapture.notices.length = 0;
			const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
				async markSyncGateAccepted() {},
				syncEngine: {
					pushAll: async () => 3,
					beginReplaceRemote: () => new Set<string>(),
					ignoreRevision: () => 0,
					replaceStopped: stopped,
				},
			});
			await fake.runSyncFromChoice("push-all-delete-remote");
			const messages = __noticeCapture.notices.map((n: { message: string }) => n.message);
			const said = messages.join("\n");
			expect(said.includes("Replacing the remote stopped early")).toBe(stopped);
			expect(said.includes("replaced remote with local")).toBe(!stopped);
		}
	});

	test("a pull or replace that did not do its job says why, never that it deleted (#929)", async () => {
		const { __noticeCapture } = await import("obsidian");
		for (const [choice, success] of [
			["pull-all-delete-local", "local extras deleted"],
			["pull-all-keep-local", "pulled 0"],
			["push-all-delete-remote", "replaced remote with local"],
		] as const) {
			for (const problem of ["The reason.", null]) {
				__noticeCapture.notices.length = 0;
				const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
					async markSyncGateAccepted() {},
					syncEngine: {
						pullAll: async () => 0,
						pushAll: async () => 0,
						beginReplaceRemote: () => new Set<string>(),
						ignoreRevision: () => 0,
						replaceStopped: false,
						pullProblem: problem,
						replaceProblem: problem,
					},
				});
				await fake.runSyncFromChoice(choice);
				const said = __noticeCapture.notices
					.map((n: { message: string }) => n.message)
					.join("\n");
				expect(said.includes("The reason.")).toBe(problem !== null);
				expect(said.includes(success)).toBe(problem === null);
			}
		}
	});

	test("re-picking a direction on an already-open gate keeps the journal", async () => {
		const { fake, calls } = fakePlugin();
		fake.syncEngine.isSyncBlocked = () => false;

		await fake.markSyncGateAccepted();

		expect(calls).not.toContain("discardGateJournal");
	});

	test("applySyncGate replays the gate journal when it reopens for the accepted fingerprint", async () => {
		const { fake, calls } = fakePlugin();
		fake.syncGateAcceptedFor = await computeSyncFingerprint(fake.settings);

		expect(await fake.applySyncGate()).toBe(true);

		expect(calls).toEqual(["setSyncBlocked(false)", "replayGateJournal"]);
	});

	test("applySyncGate does not replay while the gate stays closed", async () => {
		const { fake, calls } = fakePlugin();
		fake.syncGateAcceptedFor = "some-other-fingerprint";

		expect(await fake.applySyncGate()).toBe(false);

		expect(calls).toEqual(["setSyncBlocked(true)"]);
	});

	test("startup replays the gate journal after the id-map reconcile, even if it fails", async () => {
		for (const reconcileFails of [false, true]) {
			const order: string[] = [];
			const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
				syncEngine: {
					reconcileNoteIdMapFromManifest: async () => {
						order.push("reconcile");
						if (reconcileFails) throw new Error("offline");
						return 0;
					},
					replayGateJournal: async () => {
						order.push("replay");
					},
				},
			});

			await fake.reconcileThenReplayGateJournal();

			expect(order).toEqual(["reconcile", "replay"]);
		}
	});

	test("savePluginData persists the gate journal with its vault, and the owed downloads", async () => {
		let written: Record<string, unknown> = {};
		const journal = [{ op: "delete", path: "a.md" }];
		const owed = [{ path: "a.png", attempts: 1, nextAttemptAt: 0 }];
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			settings: { vaultId: "v1" },
			deviceId: "d",
			noteIdMap: { toJSON: () => ({}) },
			noteIdsOwner: "v1",
			crdtOpQueue: { all: () => [] },
			syncGateAcceptedFor: null,
			syncEngine: {
				getCatchupSeq: () => 0,
				getCatchupId: () => null,
				getManifestSeq: () => 0,
				getCtimeSweepVaultId: () => "",
				queue: { persistable: () => [] },
				exportSyncState: () => ({}),
				getSyncStateVaultId: () => "v1",
				issues: { serialize: () => [] },
				pullRetries: { serialize: () => owed },
				ignoredFiles: { serialize: () => [] },
				exportGateJournal: () => journal,
				exportFolderOps: () => [],
				exportFolderIndex: () => ({ vaultId: null, rows: [] }),
			},
			async writePluginData(d: Record<string, unknown>) {
				written = d;
			},
		});

		await fake.savePluginData("");

		expect(written.gateJournal).toEqual(journal);
		expect(written.gateJournalVaultId).toBe("v1");
		expect(written.pullRetries).toEqual(owed);
	});

	test("savePluginData no longer writes the legacy syncedHashes format", async () => {
		let written: Record<string, unknown> = {};
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			settings: { vaultId: "v1" },
			noteIdMap: { toJSON: () => ({}) },
			crdtOpQueue: { all: () => [] },
			syncEngine: {
				getCatchupSeq: () => 0,
				getCatchupId: () => null,
				getManifestSeq: () => 0,
				getCtimeSweepVaultId: () => "",
				queue: { persistable: () => [] },
				exportSyncState: () => ({ "a.md": { hash: 1 } }),
				exportHashes: () => ({ "a.md": 1 }),
				getSyncStateVaultId: () => "v1",
				issues: { serialize: () => [] },
				pullRetries: { serialize: () => [] },
				ignoredFiles: { serialize: () => [] },
				exportGateJournal: () => [],
				exportFolderOps: () => [],
				exportFolderIndex: () => ({ vaultId: null, rows: [] }),
			},
			async writePluginData(d: Record<string, unknown>) {
				written = d;
			},
		});
		await fake.savePluginData("");
		expect(written).not.toHaveProperty("syncedHashes");
		expect(written.syncState).toEqual({ "a.md": { hash: 1 } });
	});

	test("a persisted gate journal is restored only into the vault it was recorded for", () => {
		const imported: unknown[] = [];
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			settings: { vaultId: "v1" },
			syncEngine: { importGateJournal: (e: unknown) => imported.push(e) },
		});
		const journal = [{ op: "delete", path: "a.md" }];

		fake.hydrateGateJournal({ gateJournal: journal, gateJournalVaultId: "v2" });
		fake.hydrateGateJournal({ gateJournal: journal, gateJournalVaultId: null });
		fake.hydrateGateJournal(null);
		expect(imported).toEqual([]);

		fake.hydrateGateJournal({ gateJournal: journal, gateJournalVaultId: "v1" });
		expect(imported).toEqual([journal]);
	});

	test("an empty fingerprint neither unblocks nor pulls", async () => {
		const { fake, calls } = fakePlugin();
		fake.settings = { refreshToken: "", userEmail: "", vaultId: "", apiKey: "" };

		await fake.markSyncGateAccepted();

		expect(calls).toEqual([]);
	});
});
