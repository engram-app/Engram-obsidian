import { describe, expect, mock, test } from "bun:test";
import {
	type ApiUrlSwitchTarget,
	ackScopeFor,
	applyApiUrlChange,
	cleartextExposure,
	completeOrigin,
	interpretHealthProbe,
	isBackendChange,
	isCleartextRemote,
	isSaveableUrl,
	migrateCloudApiUrl,
	pluginSwitchTarget,
	withClearedAuth,
} from "../src/auth-state";
import { ENGRAM_CLOUD_URL } from "../src/tabs/urls";
import type { EngramSyncSettings } from "../src/types";

const fullSettings = (override: Partial<EngramSyncSettings> = {}): EngramSyncSettings => ({
	apiUrl: "https://engram.ras.band",
	apiKey: "engram_secret123",
	refreshToken: "refresh_token_abc",
	userEmail: "todd@example.com",
	authMethod: "oauth",
	vaultId: "1",
	clientId: "client-uuid",
	ignorePatterns: "node_modules",
	debounceMs: 2000,
	diagnosticsEnabled: false,
	...override,
});

describe("isBackendChange", () => {
	test("false when both URLs empty", () => {
		expect(isBackendChange("", "")).toBe(false);
	});

	test("false when old URL is empty (first-time setup, nothing to clear)", () => {
		expect(isBackendChange("", "https://engram.ras.band")).toBe(false);
	});

	// This function is no longer the mid-typing guard — nothing calls it on a
	// keystroke. `applyApiUrlChange` calls it AFTER accepting the URL for
	// storage, so a single-label host is a real backend, not a half-typed one,
	// and the credentials of the previous backend must not survive the swap.
	test("true for a single-label host — that is a server, not a half-typed URL", () => {
		expect(isBackendChange("https://engram.ras.band", "http://engram:4000")).toBe(true);
	});

	test("false when the single-label host is unchanged", () => {
		expect(isBackendChange("http://engram:4000", "http://engram:4000/api")).toBe(false);
	});

	test("true for an IPv6 literal swap", () => {
		expect(isBackendChange("http://[::1]:4000", "http://[::2]:4000")).toBe(true);
	});

	test("false when both URLs target the same origin", () => {
		expect(isBackendChange("https://engram.ras.band", "https://engram.ras.band")).toBe(false);
	});

	test("false when only trailing slash differs", () => {
		expect(isBackendChange("https://engram.ras.band/", "https://engram.ras.band")).toBe(false);
	});

	test("false when path differs but origin matches", () => {
		expect(isBackendChange("https://engram.ras.band", "https://engram.ras.band/api")).toBe(
			false,
		);
	});

	test("false when only case of host differs", () => {
		expect(isBackendChange("https://Engram.Ras.Band", "https://engram.ras.band")).toBe(false);
	});

	test("true when host differs", () => {
		expect(isBackendChange("https://engram.ras.band", "https://engram.ax")).toBe(true);
	});

	test("true when scheme differs (http vs https)", () => {
		expect(isBackendChange("https://engram.ras.band", "http://engram.ras.band")).toBe(true);
	});

	test("true when port differs", () => {
		expect(isBackendChange("http://localhost:8000", "http://localhost:8001")).toBe(true);
	});

	test("true when IPv4 hosts differ", () => {
		expect(isBackendChange("http://10.0.20.214:8000", "http://10.0.20.215:8000")).toBe(true);
	});

	test("false when IPv4 host + port match", () => {
		expect(isBackendChange("http://10.0.20.214:8000", "http://10.0.20.214:8000/api")).toBe(
			false,
		);
	});

	test("false when new URL is empty (cleared field)", () => {
		expect(isBackendChange("https://engram.ras.band", "")).toBe(false);
	});

	test("false when new URL is unparseable garbage", () => {
		expect(isBackendChange("https://engram.ras.band", "not a url")).toBe(false);
	});

	test("false when new URL has no scheme (host-only paste)", () => {
		expect(isBackendChange("https://engram.ras.band", "engram.ax")).toBe(false);
	});
});

describe("completeOrigin", () => {
	test("null for empty / partial / garbage / scheme-less", () => {
		expect(completeOrigin("")).toBeNull();
		expect(completeOrigin("https://engr")).toBeNull();
		expect(completeOrigin("not a url")).toBeNull();
		expect(completeOrigin("engram.ax")).toBeNull();
	});

	test("origin for localhost, IPv4, and real TLD", () => {
		expect(completeOrigin("http://localhost:8000")).toBe("http://localhost:8000");
		expect(completeOrigin("http://10.0.20.214:8000/api")).toBe("http://10.0.20.214:8000");
		expect(completeOrigin("https://Engram.AX")).toBe("https://engram.ax");
	});
});

describe("interpretHealthProbe", () => {
	test("engram when 200 + status ok + version string", () => {
		expect(interpretHealthProbe(200, { status: "ok", version: "0.5.42" })).toEqual({
			kind: "engram",
			version: "0.5.42",
		});
	});

	test("reachable when 200 but no version (generic health endpoint)", () => {
		expect(interpretHealthProbe(200, { status: "ok" })).toEqual({ kind: "reachable" });
	});

	test("reachable when version is not a string", () => {
		expect(interpretHealthProbe(200, { status: "ok", version: 123 })).toEqual({
			kind: "reachable",
		});
	});

	test("reachable when 200 body is null / non-JSON / empty object", () => {
		expect(interpretHealthProbe(200, null)).toEqual({ kind: "reachable" });
		expect(interpretHealthProbe(200, "<html>")).toEqual({ kind: "reachable" });
		expect(interpretHealthProbe(200, {})).toEqual({ kind: "reachable" });
	});

	test("reachable when server responds non-200 (there, but not healthy engram)", () => {
		expect(interpretHealthProbe(404, {})).toEqual({ kind: "reachable" });
		expect(interpretHealthProbe(500, null)).toEqual({ kind: "reachable" });
	});

	test("unreachable when status is 0 (no response)", () => {
		expect(interpretHealthProbe(0, null)).toEqual({ kind: "unreachable" });
	});
});

describe("withClearedAuth", () => {
	test("clears all backend-scoped auth fields", () => {
		const cleared = withClearedAuth(fullSettings());
		expect(cleared.apiKey).toBe("");
		expect(cleared.refreshToken).toBeUndefined();
		expect(cleared.userEmail).toBeUndefined();
		expect(cleared.authMethod).toBeNull();
		expect(cleared.vaultId).toBeNull();
	});

	test("clears the cached access token triplet (backend-scoped)", () => {
		// A cached access token is signed by — and only valid against — the
		// backend that minted it. On a backend switch it MUST be dropped, or it
		// gets replayed against the new origin and is rejected with a signature
		// error (stale stage token presented to prod → WS reconnect loop).
		const cleared = withClearedAuth(
			fullSettings({
				accessToken: "stage_signed_jwt",
				accessTokenExpiresAt: 1782252724000,
				accessTokenVaultId: "stage-vault",
			}),
		);
		expect(cleared.accessToken).toBeUndefined();
		expect(cleared.accessTokenExpiresAt).toBeUndefined();
		expect(cleared.accessTokenVaultId).toBeUndefined();
	});

	test("clears the plan verdict — it belongs to the backend that issued it", () => {
		// A tier verdict is scoped to the server that sent it. Carrying a Cloud
		// Free-tier "notes only" plan onto a self-hosted server made
		// preGateAttachment skip every image and PDF client-side, with no
		// network call, on a server that would have accepted them. Null (not
		// false) is required: unknown plan is what makes the pre-gate fall
		// through and let the backend decide.
		const cleared = withClearedAuth(
			fullSettings({
				planState: {
					tier: "free",
					attachmentsTextOnly: true,
					maxFileBytes: 10_485_760,
					attachmentBytesCap: null,
					updatedAt: 1,
				},
			}),
		);
		expect(cleared.planState).toBeNull();
	});

	test("preserves apiUrl, clientId, and unrelated settings", () => {
		const before = fullSettings({
			apiUrl: "http://engram.ax",
			clientId: "stable-client-id",
			ignorePatterns: "tmp/**",
			debounceMs: 1500,
			diagnosticsEnabled: true,
		});
		const cleared = withClearedAuth(before);
		expect(cleared.apiUrl).toBe("http://engram.ax");
		expect(cleared.clientId).toBe("stable-client-id");
		expect(cleared.ignorePatterns).toBe("tmp/**");
		expect(cleared.debounceMs).toBe(1500);
		expect(cleared.diagnosticsEnabled).toBe(true);
	});

	test("does not mutate input settings object", () => {
		const before = fullSettings();
		const cleared = withClearedAuth(before);
		expect(before.apiKey).toBe("engram_secret123");
		expect(before.refreshToken).toBe("refresh_token_abc");
		expect(before.vaultId).toBe("1");
		expect(cleared).not.toBe(before);
	});
});

function makeTarget(overrides: Partial<EngramSyncSettings> = {}): ApiUrlSwitchTarget & {
	api: { setAuthProvider: ReturnType<typeof mock> };
	noteStream: { disconnect: ReturnType<typeof mock> } | null;
	resetAuthProvider: ReturnType<typeof mock>;
	discardVaultScopedState: ReturnType<typeof mock>;
} {
	return {
		settings: fullSettings(overrides),
		api: { setAuthProvider: mock(() => {}) },
		noteStream: { disconnect: mock(() => {}) },
		resetAuthProvider: mock(() => {}),
		discardVaultScopedState: mock(async () => {}),
	};
}

describe("applyApiUrlChange", () => {
	test("same origin: updates apiUrl, preserves auth, returns false", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { cleared } = await applyApiUrlChange(target, "https://engram.ras.band/api", save);
		expect(cleared).toBe(false);
		expect(target.settings.apiUrl).toBe("https://engram.ras.band/api");
		expect(target.settings.apiKey).toBe("engram_secret123");
		expect(target.settings.refreshToken).toBe("refresh_token_abc");
		expect(target.settings.vaultId).toBe("1");
		expect(target.api.setAuthProvider).not.toHaveBeenCalled();
		expect(target.noteStream?.disconnect).not.toHaveBeenCalled();
		expect(target.resetAuthProvider).not.toHaveBeenCalled();
		expect(save).toHaveBeenCalledTimes(1);
	});

	test("identical URL: skips save and stream disconnect (no-op)", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { cleared } = await applyApiUrlChange(target, "https://engram.ras.band", save);
		expect(cleared).toBe(false);
		expect(target.settings.apiKey).toBe("engram_secret123");
		expect(target.api.setAuthProvider).not.toHaveBeenCalled();
		expect(target.noteStream?.disconnect).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});

	test("different origin: clears auth, disconnects stream, nulls api provider", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { cleared } = await applyApiUrlChange(target, "https://engram.ax", save);
		expect(cleared).toBe(true);
		expect(target.settings.apiUrl).toBe("https://engram.ax");
		expect(target.settings.apiKey).toBe("");
		expect(target.settings.refreshToken).toBeUndefined();
		expect(target.settings.userEmail).toBeUndefined();
		expect(target.settings.authMethod).toBeNull();
		expect(target.settings.vaultId).toBeNull();
		expect(target.api.setAuthProvider).toHaveBeenCalledWith(null);
		expect(target.noteStream?.disconnect).toHaveBeenCalledTimes(1);
		expect(target.resetAuthProvider).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(1);
	});

	test("different origin: wipes the vault-scoped state too", async () => {
		// `withClearedAuth` nulls `vaultId`, which makes a backend change a VAULT
		// change — and note_ids are unique only within the vault that issued
		// them. Clearing the credentials while keeping the note-id map handed the
		// new backend the old one's ids (#1409 review). Called with the
		// already-nulled value, not a literal, so it tracks the cleared set.
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		await applyApiUrlChange(
			target,
			"https://engram.ax",
			mock(async () => {}),
		);
		expect(target.discardVaultScopedState).toHaveBeenCalledWith(null);
	});

	test("different origin: the old URL is gone before anything is awaited", async () => {
		// Device-link tokens are accepted when the URL is still the one they came
		// from and nobody is signed in. Cleared auth next to the old URL would let
		// them in here, and the new server would be sent the old one's token.
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		let urlDuringReset = "";
		target.discardVaultScopedState = mock(async () => {
			urlDuringReset = target.settings.apiUrl;
		});
		await applyApiUrlChange(
			target,
			"https://engram.ax",
			mock(async () => {}),
		);
		expect(urlDuringReset).toBe("https://engram.ax");
	});

	test("same origin: leaves the vault-scoped state alone", async () => {
		// Not a vault change — wiping the map here would cost a full re-reconcile
		// on every trailing-slash edit.
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		await applyApiUrlChange(
			target,
			"https://engram.ras.band/api",
			mock(async () => {}),
		);
		expect(target.discardVaultScopedState).not.toHaveBeenCalled();
	});

	test("different origin: resets the live in-memory auth provider", async () => {
		// The stale provider holds an old-backend-signed access token in memory;
		// without this it replays against the new origin → signature_error loop.
		const target = makeTarget({ apiUrl: "https://staging.engram.page" });
		const save = mock(async () => {});
		await applyApiUrlChange(target, "https://api.engram.page", save);
		expect(target.resetAuthProvider).toHaveBeenCalledTimes(1);
	});

	// Behaviour CHANGED deliberately. This previously stored the partial value,
	// leaving apiUrl set to something no downstream consumer could resolve, with
	// no error surfaced. Save now refuses it and keeps the configured URL.
	// A single-label host is ACCEPTED on an explicit Save. This is the deliberate
	// cost of unblocking `http://engram:4000` (docker-compose service names,
	// Tailscale MagicDNS, Windows host names) and `http://[::1]:4000`: nothing
	// distinguishes a real single-label host from a half-typed one, and Save is an
	// explicit click, not a keystroke. The preflight status still reports whether
	// anything answers. Mid-typing auth-clearing is guarded by completeOrigin,
	// which stays strict — see "false when new URL is partial (still typing)".
	test("single-label URL: accepted on explicit Save", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { rejected } = await applyApiUrlChange(target, "https://engr", save);
		expect(rejected).toBe(false);
		expect(target.settings.apiUrl).toBe("https://engr");
		expect(save).toHaveBeenCalledTimes(1);
	});

	test("URL with no scheme: rejected, stored URL untouched", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { rejected } = await applyApiUrlChange(target, "localhost:4000", save);
		expect(rejected).toBe(true);
		expect(target.settings.apiUrl).toBe("https://engram.ras.band");
		expect(save).not.toHaveBeenCalled();
	});

	test("empty URL: rejected, stored URL untouched", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { rejected } = await applyApiUrlChange(target, "", save);
		expect(rejected).toBe(true);
		expect(target.settings.apiUrl).toBe("https://engram.ras.band");
		expect(save).not.toHaveBeenCalled();
	});

	test("complete loopback URL: accepted and clears auth", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { cleared, rejected } = await applyApiUrlChange(
			target,
			"http://127.0.0.1:4000",
			save,
		);
		expect(rejected).toBe(false);
		expect(cleared).toBe(true);
		expect(target.settings.apiUrl).toBe("http://127.0.0.1:4000");
		expect(save).toHaveBeenCalledTimes(1);
	});

	test("noteStream null: does not throw", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		target.noteStream = null;
		const save = mock(async () => {});
		const { cleared } = await applyApiUrlChange(target, "https://engram.ax", save);
		expect(cleared).toBe(true);
		expect(target.api.setAuthProvider).toHaveBeenCalledWith(null);
	});

	test("preserves settings reference identity (in-place mutation)", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const settingsRef = target.settings;
		const save = mock(async () => {});
		await applyApiUrlChange(target, "https://engram.ax", save);
		expect(target.settings).toBe(settingsRef);
	});
});

describe("migrateCloudApiUrl", () => {
	test("rewrites legacy app.engram.page host to the canonical cloud REST host", () => {
		expect(migrateCloudApiUrl("https://app.engram.page", ENGRAM_CLOUD_URL)).toBe(
			ENGRAM_CLOUD_URL,
		);
	});

	test("ignores trailing slash / path on the legacy host and still migrates", () => {
		expect(migrateCloudApiUrl("https://app.engram.page/", ENGRAM_CLOUD_URL)).toBe(
			ENGRAM_CLOUD_URL,
		);
	});

	test("is case-insensitive on the legacy host", () => {
		expect(migrateCloudApiUrl("https://APP.Engram.Page", ENGRAM_CLOUD_URL)).toBe(
			ENGRAM_CLOUD_URL,
		);
	});

	test("returns null when already on the canonical cloud host (no-op)", () => {
		expect(migrateCloudApiUrl(ENGRAM_CLOUD_URL, ENGRAM_CLOUD_URL)).toBeNull();
	});

	test("returns null for a self-hosted URL (never touch it)", () => {
		expect(migrateCloudApiUrl("https://engram.ras.band", ENGRAM_CLOUD_URL)).toBeNull();
	});

	test("returns null for empty / unset apiUrl", () => {
		expect(migrateCloudApiUrl("", ENGRAM_CLOUD_URL)).toBeNull();
	});

	test("returns null for an unparseable mid-typing URL", () => {
		expect(migrateCloudApiUrl("https://app", ENGRAM_CLOUD_URL)).toBeNull();
	});
});

describe("isSaveableUrl", () => {
	test("accepts single-label hosts over https (docker-compose, Tailscale MagicDNS)", () => {
		expect(isSaveableUrl("https://engram:4000")).toBe(true);
	});

	test("accepts IPv6 literals", () => {
		expect(isSaveableUrl("http://[::1]:4000")).toBe(true);
		expect(isSaveableUrl("https://[2001:db8::1]:4000")).toBe(true);
	});

	test("cleartext http: loopback silent, private allowed with warning, public refused", () => {
		for (const u of [
			"http://localhost:4000",
			"http://LOCALHOST:4000",
			"http://127.0.0.1",
			"http://[::1]:4000",
			"https://engram.example.com",
			"https://8.8.8.8",
		]) {
			expect(cleartextExposure(u)).toBe("none");
			expect(isSaveableUrl(u)).toBe(true);
		}
		for (const u of [
			"http://engram:4000", // docker-compose service name
			"http://10.0.20.214:4000",
			"http://172.16.0.1",
			"http://172.31.255.255",
			"http://192.168.1.10:4000",
			"http://169.254.10.1",
			"http://100.64.0.1", // CGNAT / Tailscale
			"http://100.127.255.254",
			"http://[fd12:3456::1]:4000", // IPv6 ULA
			"http://[fc00::1]",
			"http://[fe80::1]",
			"http://nas.local:4000",
			"http://box.lan",
			"http://engram.home.arpa",
			"http://engram.tail1234.ts.net",
		]) {
			expect(cleartextExposure(u)).toBe("private");
			expect(isCleartextRemote(u)).toBe(false);
			expect(isSaveableUrl(u)).toBe(true);
		}
		for (const u of [
			"http://engram.example.com",
			"http://8.8.8.8",
			"http://172.32.0.1",
			"http://100.128.0.1",
			"http://11.0.0.1",
			"http://[2001:db8::1]:4000",
			"http://[fc::1]", // 00fc::, not fc00::/7
			// Lookalikes of loopback and private suffixes are still public.
			"http://localhost.evil.com",
			"http://127.0.0.1.evil.com",
			"http://192.168.1.1.evil.com",
			"http://nas.local.evil.com",
		]) {
			expect(cleartextExposure(u)).toBe("public");
			expect(isCleartextRemote(u)).toBe(true);
			expect(isSaveableUrl(u)).toBe(false);
		}
	});

	test("accepts the ordinary cases", () => {
		expect(isSaveableUrl("http://127.0.0.1:4000")).toBe(true);
		expect(isSaveableUrl("https://engram.example.com")).toBe(true);
		expect(isSaveableUrl("http://localhost:8000")).toBe(true);
	});

	test("rejects empty, scheme-less, and non-HTTP", () => {
		expect(isSaveableUrl("")).toBe(false);
		expect(isSaveableUrl("localhost:4000")).toBe(false);
		expect(isSaveableUrl("not a url")).toBe(false);
		expect(isSaveableUrl("ftp://engram.example.com")).toBe(false);
	});
});

describe("applyApiUrlChange accepts hosts completeOrigin rejects", () => {
	test("a single-label self-host URL saves (regression: Save used to reject it)", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { rejected } = await applyApiUrlChange(target, "https://engram:4000", save);
		expect(rejected).toBe(false);
		expect(target.settings.apiUrl).toBe("https://engram:4000");
	});

	test("a single-label http self-host URL saves (private network)", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const { rejected } = await applyApiUrlChange(
			target,
			"http://engram:4000",
			mock(async () => {}),
		);
		expect(rejected).toBe(false);
		expect(target.settings.apiUrl).toBe("http://engram:4000");
	});

	test("a cleartext public URL is refused and not stored", async () => {
		const target = makeTarget({ apiUrl: "https://engram.ras.band" });
		const save = mock(async () => {});
		const { rejected } = await applyApiUrlChange(target, "http://engram.example.com", save);
		expect(rejected).toBe(true);
		expect(save).not.toHaveBeenCalled();
		expect(target.settings.apiUrl).toBe("https://engram.ras.band");
	});
});

describe("pluginSwitchTarget.resetAuthProvider (#420)", () => {
	test("disposes the outgoing provider before nulling it", () => {
		let disposed = 0;
		const plugin = {
			settings: {} as never,
			api: { setAuthProvider(_p: null) {} },
			noteStream: null,
			authProvider: {
				dispose() {
					disposed++;
				},
			},
			discardVaultScopedState: async () => {},
		};
		pluginSwitchTarget(plugin).resetAuthProvider();
		// An undisposed instance's in-flight refresh would later persist rotated
		// tokens back into the settings the user just wiped.
		expect(disposed).toBe(1);
		expect(plugin.authProvider).toBeNull();
	});
});

describe("ackScopeFor (Engram#2242: the acked-mark key)", () => {
	test("a trailing slash, letter case or the legacy-host rewrite do not change the scope", () => {
		const canonical = ackScopeFor(ENGRAM_CLOUD_URL, "v1");
		expect(ackScopeFor(`${ENGRAM_CLOUD_URL}/`, "v1")).toBe(canonical);
		expect(ackScopeFor(ENGRAM_CLOUD_URL.toUpperCase(), "v1")).toBe(canonical);
		expect(ackScopeFor("https://app.engram.page", "v1")).toBe(canonical);
	});

	test("a different server or vault is a different scope", () => {
		expect(ackScopeFor("https://engram.example.com", "v1")).not.toBe(
			ackScopeFor(ENGRAM_CLOUD_URL, "v1"),
		);
		expect(ackScopeFor(ENGRAM_CLOUD_URL, "v2")).not.toBe(ackScopeFor(ENGRAM_CLOUD_URL, "v1"));
	});

	test("a single-label self-host address still scopes, normalised", () => {
		expect(ackScopeFor("http://Engram:4000/", "v1")).toBe(
			ackScopeFor("http://engram:4000", "v1"),
		);
	});
});
