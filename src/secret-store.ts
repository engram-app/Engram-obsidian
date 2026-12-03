import type { App } from "obsidian";
import type { BackendMode, EngramSyncSettings } from "./types";

/** Obsidian's SecretStorage (`app.secretStorage`, Obsidian 1.11.4+). Typed here
 *  because the pinned `obsidian` typings (1.8.7) predate it. */
export interface SecretStore {
	getSecret(id: string): string | null;
	setSecret(id: string, secret: string): void;
}

/** Bearer credentials kept out of the vault's data.json when SecretStorage
 *  exists. Older Obsidian keeps them in data.json, as before. */
const SECRET_FIELDS = ["apiKey", "refreshToken", "accessToken"] as const;
type SecretField = (typeof SECRET_FIELDS)[number];
type Slot = Partial<Pick<EngramSyncSettings, SecretField>>;

export function secretStoreOf(app: App): SecretStore | null {
	return (app as unknown as { secretStorage?: SecretStore }).secretStorage ?? null;
}

/** SecretStorage is app-wide, not per vault, so ids carry the vault's clientId.
 *  Ids must be lowercase alphanumeric with dashes. */
function secretId(clientId: string, mode: BackendMode, field: SecretField): string {
	return `engram-${clientId.slice(0, 16).toLowerCase()}-${mode}-${field.toLowerCase()}`;
}

/** Credential slots: the active backend and the stashed one, keyed by mode so
 *  a mode switch (which swaps the slots) keeps the same ids. */
function slots(s: EngramSyncSettings): [Slot, BackendMode][] {
	if (!s.backendMode || !s.clientId) return [];
	const out: [Slot, BackendMode][] = [[s, s.backendMode]];
	if (s.inactiveBackend) {
		out.push([s.inactiveBackend, s.backendMode === "cloud" ? "selfhost" : "cloud"]);
	}
	return out;
}

function trySet(store: SecretStore, id: string, value: string): boolean {
	try {
		if (store.getSecret(id) !== value) store.setSecret(id, value);
		return true;
	} catch {
		return false;
	}
}

/** Load: fill credentials missing from data.json from the store. A string on
 *  disk wins: it exists only before migration, after a failed store write, after
 *  a downgrade-and-relogin, or as the "" sign-out marker, and is never older than
 *  the stored copy. Returns true when plaintext credentials are on disk, so the
 *  caller saves once to migrate them. */
export function loadSecrets(
	settings: EngramSyncSettings,
	raw: Record<string, unknown> | undefined,
	store: SecretStore | null,
): boolean {
	if (!store) return false;
	let plaintext = false;
	for (const [slot, mode] of slots(settings)) {
		// The active slot is merged over defaults, so read presence from raw.
		const onDisk = (slot === settings ? (raw ?? {}) : slot) as Record<string, unknown>;
		for (const f of SECRET_FIELDS) {
			const v = onDisk[f];
			if (typeof v === "string") {
				if (v) plaintext = true;
				continue;
			}
			let stored: string | null = null;
			try {
				stored = store.getSecret(secretId(settings.clientId, mode, f));
			} catch {
				// Unreadable store: leave the field as loaded (signed out), same as before migration.
			}
			if (stored) slot[f] = stored;
		}
	}
	return plaintext;
}

/** Save: a copy of `settings` safe for data.json. Each credential goes to the
 *  store and is dropped from the copy; if the store write fails it stays in
 *  plaintext so a login is never lost. An empty credential is written as "" so
 *  a sign-out cannot be undone by a stale stored copy on the next load. */
export function settingsForDisk(
	settings: EngramSyncSettings,
	store: SecretStore | null,
): EngramSyncSettings {
	if (!store) return settings;
	const out: EngramSyncSettings = {
		...settings,
		inactiveBackend: settings.inactiveBackend && { ...settings.inactiveBackend },
	};
	for (const [slot, mode] of slots(out)) {
		for (const f of SECRET_FIELDS) {
			const v = slot[f] ?? "";
			const stored = trySet(store, secretId(out.clientId, mode, f), v);
			if (!v) slot[f] = "";
			else if (stored) delete slot[f];
		}
	}
	return out;
}
