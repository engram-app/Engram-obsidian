import { describe, expect, test } from "bun:test";
import type { App } from "obsidian";
import {
	credentialsInPlaintext,
	loadSecrets,
	type SecretStore,
	secretStoreOf,
	settingsForDisk,
	signedOutBySync,
} from "../src/secret-store";
import { DEFAULT_SETTINGS, type EngramSyncSettings } from "../src/types";

class MemStore implements SecretStore {
	map = new Map<string, string>();
	failWrites = false;
	getSecret(id: string): string | null {
		return this.map.get(id) ?? null;
	}
	setSecret(id: string, secret: string): void {
		if (this.failWrites) throw new Error("keychain unavailable");
		if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`invalid id ${id}`);
		this.map.set(id, secret);
	}
}

function settings(over: Partial<EngramSyncSettings> = {}): EngramSyncSettings {
	return {
		...DEFAULT_SETTINGS,
		clientId: "ab".repeat(32),
		backendMode: "cloud",
		...over,
	};
}

/** Round-trip through JSON like data.json does, then load into fresh settings. */
function reload(disk: EngramSyncSettings, store: SecretStore | null) {
	const raw = JSON.parse(JSON.stringify(disk)) as Record<string, unknown>;
	const loaded = Object.assign({}, DEFAULT_SETTINGS, raw) as EngramSyncSettings;
	const migrated = loadSecrets(loaded, raw, store);
	return { loaded, migrated };
}

describe("settingsForDisk", () => {
	test("moves credentials out of data.json into the secret store", () => {
		const store = new MemStore();
		const s = settings({ apiKey: "engram_key", refreshToken: "rt", accessToken: "at" });
		const disk = settingsForDisk(s, store);
		const json = JSON.stringify(disk);
		expect(json).not.toContain("engram_key");
		expect(json).not.toContain('"rt"');
		expect(json).not.toContain('"at"');
		// The live settings object is untouched.
		expect(s.apiKey).toBe("engram_key");
		expect(reload(disk, store).loaded.apiKey).toBe("engram_key");
		expect(reload(disk, store).loaded.refreshToken).toBe("rt");
		expect(reload(disk, store).loaded.accessToken).toBe("at");
	});

	test("also moves the stashed other-backend credentials", () => {
		const store = new MemStore();
		const s = settings({
			apiKey: "",
			refreshToken: "cloud-rt",
			inactiveBackend: { ...settings(), apiUrl: "https://self.example", apiKey: "self-key" },
		});
		const disk = settingsForDisk(s, store);
		expect(JSON.stringify(disk)).not.toContain("self-key");
		expect(s.inactiveBackend?.apiKey).toBe("self-key");
		const { loaded } = reload(disk, store);
		expect(loaded.inactiveBackend?.apiKey).toBe("self-key");
		expect(loaded.refreshToken).toBe("cloud-rt");
	});

	test("keeps plaintext when the secret store write fails (never lose a login)", () => {
		const store = new MemStore();
		store.failWrites = true;
		const disk = settingsForDisk(settings({ refreshToken: "rt" }), store);
		expect(disk.refreshToken).toBe("rt");
	});

	test("without SecretStorage (Obsidian < 1.11.4) data.json is unchanged", () => {
		const s = settings({ apiKey: "k" });
		expect(settingsForDisk(s, null)).toBe(s);
	});

	test("sign-out is durable: a cleared token does not come back from the store", () => {
		const store = new MemStore();
		const s = settings({ refreshToken: "rt" });
		settingsForDisk(s, store);
		s.refreshToken = undefined;
		const { loaded } = reload(settingsForDisk(s, store), store);
		expect(loaded.refreshToken ?? "").toBe("");
	});
});

describe("loadSecrets", () => {
	test("plaintext on disk is reported for migration and kept in memory", () => {
		const store = new MemStore();
		const { loaded, migrated } = reload(settings({ apiKey: "old-key" }), store);
		expect(migrated).toBe(true);
		expect(loaded.apiKey).toBe("old-key");
		// The migrating save strips it.
		expect(JSON.stringify(settingsForDisk(loaded, store))).not.toContain("old-key");
	});

	test("plaintext on disk beats a stale stored copy (downgrade then re-login)", () => {
		const store = new MemStore();
		settingsForDisk(settings({ refreshToken: "stale" }), store);
		const { loaded } = reload(settings({ refreshToken: "fresh" }), store);
		expect(loaded.refreshToken).toBe("fresh");
	});

	test("nothing to migrate when no store is available", () => {
		expect(reload(settings({ apiKey: "k" }), null).migrated).toBe(false);
	});

	test("keychain write failing: no migration save is requested (no writes per launch)", () => {
		const store = new MemStore();
		store.failWrites = true;
		expect(reload(settings({ apiKey: "k" }), store).migrated).toBe(false);
	});
});

describe("secretStoreOf", () => {
	const appWith = (keychain: MemStore, appId?: string) =>
		({ secretStorage: keychain, appId }) as unknown as App;

	test("two vaults sharing a clientId keep separate logins (per-vault appId)", () => {
		// One OS keychain, two vaults whose data.json carries the same clientId
		// (same-named mobile vaults, or a copied vault folder).
		const keychain = new MemStore();
		const x = secretStoreOf(appWith(keychain, "1a2b3c4d5e6f7a8b"));
		const y = secretStoreOf(appWith(keychain, "99887766aabbccdd"));
		const diskX = settingsForDisk(settings({ refreshToken: "rt-A" }), x);
		settingsForDisk(settings({ refreshToken: "rt-B" }), y);
		expect(reload(diskX, x).loaded.refreshToken).toBe("rt-A");
	});

	test("no appId: no secret store, credentials stay in data.json as before", () => {
		expect(secretStoreOf(appWith(new MemStore()))).toBeNull();
		expect(secretStoreOf({} as App)).toBeNull();
	});
});

describe("sign-out", () => {
	test("blanks the stashed backend's keychain entries too", () => {
		const store = new MemStore();
		const s = settings({
			refreshToken: "cloud-rt",
			inactiveBackend: { ...settings(), apiUrl: "https://self.example", apiKey: "self-key" },
		});
		settingsForDisk(s, store);
		// clearOAuthTokens drops the stash and the active tokens.
		s.inactiveBackend = undefined;
		s.refreshToken = undefined;
		settingsForDisk(s, store);
		expect([...store.map.values()].filter(Boolean)).toEqual([]);
	});
});

describe("signedOutBySync", () => {
	test("true on a device whose keychain lacks the login another device migrated", () => {
		const disk = settingsForDisk(
			settings({ authMethod: "oauth", refreshToken: "rt" }),
			new MemStore(),
		);
		const raw = JSON.parse(JSON.stringify(disk)) as Record<string, unknown>;
		const other = new MemStore();
		const loaded = Object.assign({}, DEFAULT_SETTINGS, raw) as EngramSyncSettings;
		loadSecrets(loaded, raw, other);
		expect(signedOutBySync(loaded, raw, other)).toBe(true);
	});

	test("false on the device that holds the login, after sign-out, and without a store", () => {
		const store = new MemStore();
		const s = settings({ authMethod: "oauth", refreshToken: "rt" });
		const disk = settingsForDisk(s, store);
		const here = reload(disk, store);
		const raw = JSON.parse(JSON.stringify(disk)) as Record<string, unknown>;
		expect(signedOutBySync(here.loaded, raw, store)).toBe(false);
		expect(signedOutBySync(here.loaded, raw, null)).toBe(false);

		const out = settings({ authMethod: null });
		const outDisk = settingsForDisk(out, store);
		const outRaw = JSON.parse(JSON.stringify(outDisk)) as Record<string, unknown>;
		expect(
			signedOutBySync(reload(outDisk, new MemStore()).loaded, outRaw, new MemStore()),
		).toBe(false);
	});
});

describe("credentialsInPlaintext", () => {
	test("true on an Obsidian without SecretStorage while signed in", () => {
		expect(credentialsInPlaintext(settings({ refreshToken: "rt" }), null)).toBe(true);
		expect(credentialsInPlaintext(settings({ apiKey: "k" }), null)).toBe(true);
	});

	test("counts the stashed backend's credentials too", () => {
		const s = settings({ inactiveBackend: { refreshToken: "rt" } as any });
		expect(credentialsInPlaintext(s, null)).toBe(true);
	});

	test("false when signed out", () => {
		expect(credentialsInPlaintext(settings(), null)).toBe(false);
	});

	test("false when SecretStorage holds them", () => {
		expect(credentialsInPlaintext(settings({ refreshToken: "rt" }), new MemStore())).toBe(
			false,
		);
	});
});

describe("pendingRefreshToken", () => {
	const raw = (disk: EngramSyncSettings) =>
		JSON.parse(JSON.stringify(disk)) as Record<string, unknown>;

	test("lives in the keychain, never in data.json, and comes back on load", () => {
		const store = new MemStore();
		const disk = settingsForDisk(
			settings({ refreshToken: "rt", pendingRefreshToken: "next" }),
			store,
		);
		expect("pendingRefreshToken" in raw(disk)).toBe(false);
		const { loaded, migrated } = reload(disk, store);
		expect(loaded.pendingRefreshToken).toBe("next");
		expect(migrated).toBe(false);
	});

	test("cleared: blank in the keychain and absent from data.json", () => {
		const store = new MemStore();
		const s = settings({ refreshToken: "rt", pendingRefreshToken: "next" });
		settingsForDisk(s, store);
		s.pendingRefreshToken = undefined;
		const disk = settingsForDisk(s, store);
		expect("pendingRefreshToken" in raw(disk)).toBe(false);
		expect(reload(disk, store).loaded.pendingRefreshToken || "").toBe("");
	});

	test("data.json synced from another device does not drop this device's pending token", () => {
		const here = new MemStore();
		settingsForDisk(settings({ refreshToken: "rt", pendingRefreshToken: "next" }), here);
		const synced = settingsForDisk(settings({ refreshToken: "other" }), new MemStore());
		expect(reload(synced, here).loaded.pendingRefreshToken).toBe("next");
	});

	test("a refresh token from disk never pairs with a stored pending token", () => {
		const store = new MemStore();
		settingsForDisk(settings({ refreshToken: "rt", pendingRefreshToken: "next" }), store);
		for (const refreshToken of ["fresh", ""]) {
			const { loaded } = reload(settings({ refreshToken }), store);
			expect(loaded.pendingRefreshToken || "").toBe("");
		}
	});

	test("keychain write failing: the pair stays together in data.json", () => {
		const store = new MemStore();
		store.failWrites = true;
		const { loaded } = reload(
			settingsForDisk(settings({ refreshToken: "rt", pendingRefreshToken: "next" }), store),
			store,
		);
		expect([loaded.refreshToken, loaded.pendingRefreshToken]).toEqual(["rt", "next"]);
	});

	test("upgrade: a data.json without the field is no sync sign-out and no extra save", () => {
		// Every login field recorded as "", so only the new field is absent.
		const before = raw(
			settings({ authMethod: "oauth", apiKey: "", refreshToken: "", accessToken: "" }),
		);
		const store = new MemStore();
		const loaded = Object.assign({}, DEFAULT_SETTINGS, before) as EngramSyncSettings;
		expect(loadSecrets(loaded, before, store)).toBe(false);
		expect(signedOutBySync(loaded, before, store)).toBe(false);
	});
});
