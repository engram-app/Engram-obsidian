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
const LOGIN_FIELDS = ["apiKey", "refreshToken", "accessToken"] as const;
/** `pendingRefreshToken` comes after `refreshToken`: it is only valid next to
 *  the token it replaces, so both functions below decide it by that one. */
const SECRET_FIELDS = [...LOGIN_FIELDS, "pendingRefreshToken"] as const;
type SecretField = (typeof SECRET_FIELDS)[number];
type Slot = Partial<Pick<EngramSyncSettings, SecretField>>;

const MODES: BackendMode[] = ["cloud", "selfhost"];

/** The vault's view of SecretStorage, or null to keep credentials in data.json.
 *
 *  SecretStorage is app-wide, not per vault, so ids are namespaced by
 *  `app.appId`: Obsidian's per-vault registry id, kept in the device's vault
 *  list rather than in `.obsidian`, so a copied or synced vault, or two
 *  same-named mobile vaults, never share it. (The vault's `clientId` would not
 *  do: it is a name/path hash persisted in data.json.) Without an appId there
 *  is no safe namespace, so credentials stay in data.json. */
export function secretStoreOf(app: App): SecretStore | null {
	const { secretStorage, appId } = app as unknown as {
		secretStorage?: SecretStore;
		appId?: unknown;
	};
	// Ids must be lowercase alphanumeric with dashes.
	const ns = typeof appId === "string" ? appId.toLowerCase().replace(/[^a-z0-9]/g, "") : "";
	if (!secretStorage || !ns) return null;
	return {
		getSecret: (id) => secretStorage.getSecret(`engram-${ns}-${id}`),
		setSecret: (id, secret) => secretStorage.setSecret(`engram-${ns}-${id}`, secret),
	};
}

function secretId(mode: BackendMode, field: SecretField): string {
	return `${mode}-${field.toLowerCase()}`;
}

/** Credential slots for BOTH backend modes, keyed by mode so a mode switch
 *  (which swaps the slots) keeps the same ids. A mode with no slot (no stashed
 *  backend) is `{}`, so saving blanks its entries: a sign-out drops the stash
 *  and must not orphan its credentials in the keychain. */
function slots(s: EngramSyncSettings): [Slot, BackendMode][] {
	if (!s.backendMode) return [];
	return MODES.map((mode) => [mode === s.backendMode ? s : (s.inactiveBackend ?? {}), mode]);
}

function trySet(store: SecretStore, id: string, value: string): boolean {
	try {
		if (store.getSecret(id) !== value) store.setSecret(id, value);
		return true;
	} catch {
		return false;
	}
}

/** An unreadable store reads as empty: signed out, same as before migration. */
function tryGet(store: SecretStore, id: string): string | null {
	try {
		return store.getSecret(id);
	} catch {
		return null;
	}
}

/** Load: fill credentials missing from data.json from the store. A string on
 *  disk wins: it exists only before migration, after a failed store write, after
 *  a downgrade-and-relogin, or as the "" sign-out marker, and is never older than
 *  the stored copy. Returns true when plaintext credentials on disk were copied
 *  into the store, so the caller saves to strip them. False when the store
 *  refuses the write: that save would change nothing, on every launch. */
export function loadSecrets(
	settings: EngramSyncSettings,
	raw: Record<string, unknown> | undefined,
	store: SecretStore | null,
): boolean {
	if (!store) return false;
	let migrate = false;
	for (const [slot, mode] of slots(settings)) {
		// The active slot is merged over defaults, so read presence from raw.
		const onDisk = (slot === settings ? (raw ?? {}) : slot) as Record<string, unknown>;
		// Read before the loop, which fills the slot and the store. A stored next
		// token belongs to the stored refresh token: sending it with another one
		// from disk would be refused. Both hold the same one after a refused write.
		const diskRefresh = onDisk.refreshToken;
		const storedPendingFits =
			typeof diskRefresh !== "string" ||
			diskRefresh === tryGet(store, secretId(mode, "refreshToken"));
		for (const f of SECRET_FIELDS) {
			const v = onDisk[f];
			// An empty pending token on disk is no sign-out marker: a later one may
			// have been saved to the store alone.
			if (typeof v === "string" && (v || f !== "pendingRefreshToken")) {
				if (v && trySet(store, secretId(mode, f), v)) migrate = true;
				continue;
			}
			if (f === "pendingRefreshToken" && !storedPendingFits) continue;
			const stored = tryGet(store, secretId(mode, f));
			if (stored) slot[f] = stored;
		}
	}
	return migrate;
}

/** True when this device was signed out only because another device moved the
 *  login into ITS keychain and synced the stripped data.json here: the
 *  account is still recorded, a credential field is absent from data.json (only
 *  a store-backed save omits one; a sign-out writes ""), and this device's store
 *  had nothing to fill it with. */
export function signedOutBySync(
	settings: EngramSyncSettings,
	raw: Record<string, unknown> | undefined,
	store: SecretStore | null,
): boolean {
	if (!store || !settings.authMethod) return false;
	// Not the pending token: it is absent from nearly every data.json.
	if (!LOGIN_FIELDS.some((f) => raw?.[f] === undefined)) return false;
	return !settings.apiKey && !settings.refreshToken;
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
			const stored = trySet(store, secretId(mode, f), v);
			// A missing stash stays missing on disk; only its keychain entries blank.
			if (slot !== out && !out.inactiveBackend) continue;
			if (f === "pendingRefreshToken") {
				// Leaves disk even when empty: a "" synced from another device would
				// drop this device's pending token. Stays next to a refresh token
				// that had to stay.
				if (stored && !slot.refreshToken) delete slot[f];
				else slot[f] = v;
				continue;
			}
			if (!v) slot[f] = "";
			else if (stored) delete slot[f];
		}
	}
	return out;
}

/** Save the active backend's pending token, and the refresh token it belongs
 *  to, in the store alone. False when that is not possible and data.json has to
 *  be written: no store, or it refused. */
export function storePendingRefresh(
	settings: EngramSyncSettings,
	store: SecretStore | null,
): boolean {
	const mode = settings.backendMode;
	if (!store || !mode) return false;
	return (["refreshToken", "pendingRefreshToken"] as const).every((f) =>
		trySet(store, secretId(mode, f), settings[f] ?? ""),
	);
}

/** True when this device keeps a login in plaintext data.json because the
 *  running Obsidian has no SecretStorage (before 1.11.4). data.json sits inside
 *  the vault folder, so vault backups, git and file-sync tools copy it. */
export function credentialsInPlaintext(
	settings: EngramSyncSettings,
	store: SecretStore | null,
): boolean {
	if (store) return false;
	const stash: Slot = settings.inactiveBackend ?? {};
	return SECRET_FIELDS.some((f) => !!settings[f] || !!stash[f]);
}
