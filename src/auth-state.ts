import { ENGRAM_CLOUD_URL, LEGACY_CLOUD_HOSTS } from "./tabs/urls";
import type { BackendScopedField, EngramSyncSettings } from "./types";

/** If `apiUrl` points at a legacy Cloud host (one that used to serve the REST
 *  API but no longer does — e.g. `app.engram.page`, now the SPA-only Cloudflare
 *  Pages host that 405s API POSTs), return the canonical `cloudUrl` it should be
 *  rewritten to. Returns null when no migration is needed (already canonical,
 *  self-hosted, or empty/unparseable). Pure so loadSettings can apply it without
 *  the Obsidian stack. Credentials are NOT a backend change here — same backend,
 *  only the edge hostname moved — so the caller preserves stored auth. */
export function migrateCloudApiUrl(apiUrl: string, cloudUrl: string): string | null {
	const origin = completeOrigin(apiUrl);
	if (!origin) return null;
	const host = new URL(origin).hostname;
	return LEGACY_CLOUD_HOSTS.includes(host) ? cloudUrl : null;
}

/** The scope a note's persisted acked mark is filed under (Engram#2242): the
 *  server origin plus the vault. Normalised (case, trailing slash, the legacy
 *  Cloud host rewrite) so an equivalent edit of the address does not drop
 *  every mark. Single-label self-host names that `completeOrigin` refuses are
 *  normalised by hand. */
export function ackScopeFor(
	apiUrl: string,
	vaultId: string | null | undefined,
	cloudUrl: string = ENGRAM_CLOUD_URL,
): string {
	const url = migrateCloudApiUrl(apiUrl, cloudUrl) ?? apiUrl;
	let origin = completeOrigin(url);
	if (!origin) {
		try {
			origin = new URL(url).origin.toLowerCase();
		} catch {
			origin = url.trim().toLowerCase().replace(/\/+$/, "");
		}
	}
	return `${origin}|${vaultId ?? ""}`;
}

/** Returns scheme+host+port for a URL that looks like a *finished* origin
 *  (localhost, IPv4, or a domain with a real-looking TLD). Returns null for
 *  empty / unparseable / mid-typing URLs (e.g. `https://engr`). Returning null
 *  here is what stops `isBackendChange` from clearing auth on every keystroke. */
export function completeOrigin(url: string): string | null {
	if (!url) return null;
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	const host = parsed.hostname;
	const isLocalhost = host === "localhost";
	const isIPv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
	const hasTld = /\.[a-z]{2,}$/i.test(host);
	if (!isLocalhost && !isIPv4 && !hasTld) return null;
	return `${parsed.protocol}//${parsed.host}`.toLowerCase();
}

/** Is this a URL the user could sensibly be SAVING as their server address?
 *
 *  Deliberately more permissive than `completeOrigin`. That one answers a
 *  different question ("has the user finished typing?") and must stay strict, or
 *  `isBackendChange` clears auth mid-keystroke. This one gates an explicit Save
 *  click, where the only real question is whether the address is usable at all.
 *
 *  So it accepts what completeOrigin rejects but a self-hoster legitimately runs:
 *  single-label hosts (`http://engram:4000`: docker-compose service names,
 *  Windows host names) and IPv6 literals (`http://[::1]:4000`).
 *  It still rejects an empty string, an unparseable value, non-HTTP schemes, and
 *  cleartext http to a public host (see cleartextExposure). */
export function isSaveableUrl(url: string): boolean {
	return isHttpUrl(url) && !isCleartextRemote(url);
}

/** Where a URL would send the bearer token in cleartext (Engram#2759). The one
 *  place this policy is decided:
 *  - "none": https, or http to loopback (never leaves the machine).
 *  - "private": http to a LAN / self-host address: RFC1918, link-local, CGNAT
 *    (Tailscale 100.64/10), IPv6 ULA/link-local, `.local`/`.lan`/`.home.arpa`/
 *    `.ts.net`, or a single-label name (docker-compose). Allowed, with a warning
 *    that the token is unencrypted unless the network is trusted.
 *  - "public": http to anything else. Refused on save, warned about if stored. */
export function cleartextExposure(url: string): "none" | "private" | "public" {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return "none";
	}
	if (parsed.protocol !== "http:") return "none";
	// URL lowercases the host and normalises IPv4/IPv6 literals.
	const host = parsed.hostname;
	const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)?.slice(1).map(Number);
	if (host === "localhost" || host === "[::1]" || v4?.[0] === 127) return "none";
	if (v4) {
		const [a, b] = v4 as [number, number];
		const priv =
			a === 10 ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 169 && b === 254) ||
			(a === 100 && b >= 64 && b <= 127);
		return priv ? "private" : "public";
	}
	if (host.startsWith("[")) {
		// fc00::/7 (ULA) and fe80::/10 (link-local); hextets are serialised
		// without leading zeros, so a 4-digit first hextet is required.
		return /^\[(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(host) ? "private" : "public";
	}
	const privateName = !host.includes(".") || /\.(local|lan|home\.arpa|ts\.net)\.?$/.test(host);
	return privateName ? "private" : "public";
}

/** True when saving this URL must be refused: http to a public host. */
export function isCleartextRemote(url: string): boolean {
	return cleartextExposure(url) === "public";
}

/** `url` if it is safe to hand to `window.open` (the OS external opener on
 *  desktop), else null. The one policy for server-supplied browser links:
 *  https, or http only to loopback (local dev) or to the host of `serverUrl`,
 *  the server the user chose. Any other scheme (file:, smb:, a protocol
 *  handler) could launch something on the machine. */
export function browserSafeUrl(url: unknown, serverUrl?: string): string | null {
	if (typeof url !== "string" || !isHttpUrl(url)) return null;
	const parsed = new URL(url);
	if (parsed.protocol === "https:") return url;
	if (cleartextExposure(url) === "none") return url;
	if (!serverUrl || !isHttpUrl(serverUrl)) return null;
	return new URL(serverUrl).hostname === parsed.hostname ? url : null;
}

/** Parseable absolute http(s) URL with a host. Shape only, no security policy:
 *  `isBackendChange` must still recognise an already-stored legacy http URL as a
 *  backend, or switching away from it would keep its credentials. */
function isHttpUrl(url: string): boolean {
	if (!url) return false;
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
	return parsed.hostname.length > 0;
}

/** scheme://host:port for any http(s) URL, lowercased.
 *  Null when the URL is not something we would store at all. */
function saveableOrigin(url: string): string | null {
	if (!isHttpUrl(url)) return null;
	// Already proven parseable by isHttpUrl.
	const parsed = new URL(url);
	return `${parsed.protocol}//${parsed.host}`.toLowerCase();
}

/** Returns true when both URLs are storable server addresses AND their origins
 *  differ. Path, query, trailing slash, and host case do NOT count. An empty or
 *  unusable URL on either side returns false.
 *
 *  Judged with `isSaveableUrl`, not `completeOrigin`: this is only ever reached
 *  from `applyApiUrlChange`, which has already accepted the URL for storage.
 *  Using the stricter mid-typing heuristic here meant the two disagreed about
 *  single-label and IPv6 hosts — `http://engram:4000`, i.e. the docker-compose
 *  and Tailscale names self-hosters actually use. The URL got saved and the OLD
 *  backend's credentials were kept, so the plugin pointed at a new server
 *  holding tokens it would never accept: every call failed while the settings
 *  page looked green. The two questions must be answered by one predicate. */
export function isBackendChange(oldUrl: string, newUrl: string): boolean {
	const oldO = saveableOrigin(oldUrl);
	const newO = saveableOrigin(newUrl);
	if (!oldO || !newO) return false;
	return oldO !== newO;
}

/** Outcome of probing a candidate self-hosted URL's `/api/health`.
 *  - ``engram``: a healthy Engram backend answered (carries its version).
 *  - ``reachable``: something answered, but it isn't a healthy Engram server.
 *  - ``unreachable``: no response at all (DNS / refused / timeout). */
export type PreflightResult =
	| { kind: "engram"; version: string }
	| { kind: "reachable" }
	| { kind: "unreachable" };

/** Classify a `/api/health` probe response. Pure (no network) so it can be
 *  unit-tested exhaustively. The Engram fingerprint is `status === "ok"` AND a
 *  string `version` — a bare `{status:"ok"}` is a common generic health shape,
 *  so we require the version field to avoid false positives on random servers.
 *  A `status` of 0 means the request never got a response. */
export function interpretHealthProbe(status: number, body: unknown): PreflightResult {
	if (status === 0) return { kind: "unreachable" };
	if (status === 200) {
		const b = body as { status?: unknown; version?: unknown } | null;
		if (b && b.status === "ok" && typeof b.version === "string") {
			return { kind: "engram", version: b.version };
		}
	}
	return { kind: "reachable" };
}

/** Credential fields cleared on a backend change. A strict subset of
 *  BACKEND_SCOPED_FIELDS: apiUrl and remoteVaultName are backend-scoped but are
 *  not credentials, so a mode switch stashes them rather than wiping them.
 *
 *  The `satisfies` clause is the compile-time half of the drift guard. A typo,
 *  or a field that is not backend-scoped, fails tsc. The runtime half lives in
 *  tests/backend-mode.test.ts and catches the opposite direction: a field this
 *  function clears that BACKEND_SCOPED_FIELDS forgot to stash. */
const CLEARED_AUTH_VALUES = {
	apiKey: "",
	refreshToken: undefined,
	pendingRefreshToken: undefined,
	userEmail: undefined,
	authMethod: null,
	vaultId: null,
	// The cached access token (plus its expiry + vault binding) is signed by
	// the minting backend and only valid there. Leaving it set lets a backend
	// switch replay a stale token against the new origin → signature_error.
	accessToken: undefined,
	accessTokenExpiresAt: undefined,
	accessTokenVaultId: undefined,
	// Not a credential, but a VERDICT the old backend issued about this user —
	// and pointing the same mode at a different server is exactly when it stops
	// applying. A mode switch stashes it (switching back to Cloud restores the
	// Cloud plan); a URL change to a different backend must WIPE it, because the
	// new server has said nothing yet. Leaving it set carried a Cloud Free-tier
	// "notes only" verdict onto a self-hosted server, where `preGateAttachment`
	// then skipped every image and PDF client-side without ever asking — the
	// server would have accepted them. Null is the safe value: an unknown plan
	// makes preGateAttachment fall through and let the backend decide.
	planState: null,
} as const satisfies Partial<Record<BackendScopedField, unknown>>;

/** Returns a copy of settings with all backend-scoped auth state cleared.
 *  Preserves clientId (stable per-install), apiUrl (caller sets it separately),
 *  and unrelated user prefs (ignorePatterns, debounceMs, etc.). */
export function withClearedAuth(settings: EngramSyncSettings): EngramSyncSettings {
	return { ...settings, ...CLEARED_AUTH_VALUES };
}

/** Minimal plugin surface needed to apply an apiUrl change. Defined here so
 *  the orchestration helper can be unit-tested without dragging in the full
 *  plugin / Obsidian DOM stack. */
export interface ApiUrlSwitchTarget {
	settings: EngramSyncSettings;
	api: { setAuthProvider: (provider: null) => void };
	noteStream: { disconnect: () => void } | null;
	/** Drop the plugin's in-memory auth provider. The cleared settings only stop
	 *  a *future* (post-reload) provider from being rebuilt with stale auth; the
	 *  live provider object holds an old-backend-signed access token in memory and
	 *  would replay it against the new origin until reload. Resetting it makes a
	 *  backend switch behave like a fresh load. */
	resetAuthProvider: () => void;
	/** Wipe the state scoped to the outgoing VAULT (note-id map + its provenance,
	 *  cursors, sync gate, index room). `withClearedAuth` nulls `vaultId`, so a
	 *  backend change is also a vault change — and clearing the credentials while
	 *  keeping the map left the next backend inheriting note_ids that are unique
	 *  only within the vault that issued them (#1409 review). */
	discardVaultScopedState: (vaultId: string | null) => Promise<void>;
}

/** The ApiUrlSwitchTarget for the live plugin instance. One construction site
 *  — this literal was copy-pasted at three settings-tab call sites. */
export function pluginSwitchTarget(plugin: {
	settings: ApiUrlSwitchTarget["settings"];
	api: ApiUrlSwitchTarget["api"];
	noteStream: ApiUrlSwitchTarget["noteStream"];
	authProvider: { dispose?: () => void } | null;
	discardVaultScopedState: ApiUrlSwitchTarget["discardVaultScopedState"];
}): ApiUrlSwitchTarget {
	return {
		settings: plugin.settings,
		api: plugin.api,
		noteStream: plugin.noteStream,
		discardVaultScopedState: (id) => plugin.discardVaultScopedState(id),
		resetAuthProvider: () => {
			// Dispose before dropping the reference: an undisposed OAuthAuth with
			// a refresh in flight would later persist rotated tokens back into
			// the settings this switch just wiped — resurrecting credentials and
			// leaving a rogue refresher forking the rotating token chain.
			plugin.authProvider?.dispose?.();
			plugin.authProvider = null;
		},
	};
}

/** Outcome of a URL change. `rejected` means nothing was written: the value did
 *  not parse as a complete origin. Such a value was previously stored silently,
 *  leaving apiUrl set to something no downstream consumer could resolve, with no
 *  error surfaced to the user. */
export interface ApiUrlChangeResult {
	cleared: boolean;
	rejected: boolean;
}

/** Update `target.settings.apiUrl` and, if the new URL points at a different
 *  backend origin, wipe backend-scoped auth state, null out the API auth
 *  provider, reset the live in-memory auth provider (so a stale old-backend
 *  access token can't be replayed against the new origin), and disconnect the
 *  live note stream — then persist via `save`.
 *  Mutates `target.settings` in place so external references (SyncEngine, etc.)
 *  keep observing the same object. */
export async function applyApiUrlChange(
	target: ApiUrlSwitchTarget,
	newUrl: string,
	save: () => Promise<void>,
): Promise<ApiUrlChangeResult> {
	if (target.settings.apiUrl === newUrl) return { cleared: false, rejected: false };
	// Refuse anything unusable as a server address. Storing it would leave the
	// plugin pointed at an address it can never reach, with nothing shown to the
	// user. Gated on isSaveableUrl, NOT completeOrigin: the latter is the
	// mid-typing heuristic and rejects legitimate single-label and IPv6 hosts.
	if (!isSaveableUrl(newUrl)) return { cleared: false, rejected: true };
	const cleared = isBackendChange(target.settings.apiUrl, newUrl);
	if (cleared) {
		// Retired first: a refresh answered during the await below would write the
		// old server's token back, and the new server would then be sent it.
		target.api.setAuthProvider(null);
		target.resetAuthProvider();
		// Mutate in place — withClearedAuth is the single source of truth for
		// which fields are backend-scoped, so any future addition stays one-place.
		// The URL in the same step: signed out next to the OLD address, late
		// device-link tokens would pass as still wanted during the await below.
		Object.assign(target.settings, withClearedAuth(target.settings), { apiUrl: newUrl });
		// `withClearedAuth` just nulled `vaultId`. Awaited before the save below
		// so the persisted data.json reflects the wiped map rather than the old
		// backend's.
		await target.discardVaultScopedState(target.settings.vaultId ?? null);
		target.noteStream?.disconnect();
	}
	target.settings.apiUrl = newUrl;
	await save();
	return { cleared, rejected: false };
}
