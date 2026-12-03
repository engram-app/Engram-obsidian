import { describe, expect, test } from "bun:test";
import { loadSecrets, type SecretStore, settingsForDisk } from "../src/secret-store";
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

	test("secrets are scoped per vault (clientId)", () => {
		const store = new MemStore();
		const diskA = settingsForDisk(settings({ apiKey: "vault-a" }), store);
		const diskB = { ...diskA, clientId: "cd".repeat(32) };
		expect(reload(diskB, store).loaded.apiKey).toBe("");
	});
});
