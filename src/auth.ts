import { arrayBufferToBase64 } from "./base64";
import { fnv1a } from "./content-hash";
import { errMsg, NotAuthenticatedError, statusOf } from "./error-util";
import { rlog } from "./remote-log";
/**
 * Auth providers for Engram plugin — abstracts API key vs OAuth token management.
 * The rest of the plugin calls getToken() and doesn't know which method is active.
 */
import type { EngramSyncSettings } from "./types";

/** Decide whether a persisted access token may be seeded into a fresh OAuth
 *  provider. A cached token is only trustworthy if it was minted for the
 *  vault that's still active — an account swap changes vaultId but may leave
 *  the previous session's token behind, and reusing it sends an old-user JWT
 *  at the new vault (a 404, not a 401, so it's easy to misdiagnose). Returns a
 *  null token when the binding is missing or stale, forcing a refresh. */
export function seededAccessToken(settings: EngramSyncSettings): {
	token: string | null;
	expiresAt: number;
} {
	const bound =
		!!settings.accessToken &&
		settings.accessTokenVaultId != null &&
		settings.accessTokenVaultId === settings.vaultId;

	if (bound) {
		return {
			token: settings.accessToken ?? null,
			expiresAt: settings.accessTokenExpiresAt ?? 0,
		};
	}
	return { token: null, expiresAt: 0 };
}

export interface AuthProvider {
	getToken(): Promise<string>;
	getVaultId(): string | null;
	/** Point the provider at another vault. `EngramApi.setVaultId` calls it, so
	 *  REST follows a vault switch made without rebuilding the provider (prod
	 *  2026-11-29: a settings-dropdown switch kept REST on the old vault while
	 *  the socket moved, and the old vault's claims leaked into the new one). */
	setVaultId?(id: string | null): void;
	isAuthenticated(): boolean;
	signOut(): void;
	/**
	 * Drop any cached access token so the next getToken() forces a refresh.
	 * Optional — providers without a refreshable access token (e.g. static API keys)
	 * leave this undefined; callers should treat its absence as "no recovery possible".
	 */
	invalidateAccessToken?(): void;
	/**
	 * Retire this provider when it is being REPLACED: no further network calls,
	 * token rotations, or persistence callbacks. Optional — providers without a
	 * rotating credential chain (static API keys) have nothing to retire.
	 */
	dispose?(): void;
}

export type RefreshFn = (
	refreshToken: string,
	nextRefreshToken?: string,
) => Promise<{
	access_token: string;
	refresh_token: string;
	expires_in: number;
}>;

/** Keeps the next refresh token, chosen on this device, until the server has
 *  answered. The server replaces the old token before its reply arrives; when
 *  that reply is lost, only the same pair sent again proves this is a repeat
 *  and not a stolen token (engram-app/Engram#3236). */
export interface PendingRefreshStore {
	/** Left by a refresh that never got an answer, maybe before a restart. */
	initial: string | null;
	/** Persist `next` as the replacement for `refreshToken`. */
	save(next: string, refreshToken: string): Promise<void>;
}

/** A refresh token in the server's own format: the prefix and 32 random bytes
 *  in unpadded url-safe base64. The server ignores any other shape. */
export function newRefreshToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	const body = arrayBufferToBase64(bytes.buffer)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
	return `engram_rt_${body}`;
}

/** The saved form of a pending token: the token plus a fingerprint of the
 *  refresh token it replaces. The server refuses a pair from two logins, which
 *  is a sign-out, and saved state can hold one: 1.46.0 leaves the field alone
 *  when it relinks, and a synced or half-written store mixes old and new. */
export function bindPending(next: string, refreshToken: string): string {
	return `${next}.${fnv1a(refreshToken).toString(16)}`;
}

/** The pending token in `saved`, or null when it is not for `refreshToken`. */
export function pendingFor(saved: string | undefined, refreshToken = ""): string | null {
	const next = saved?.split(".")[0];
	return next && saved === bindPending(next, refreshToken) ? next : null;
}

/** The account an access token was minted for: its `user_id`, which never
 *  changes. The refresh reply names no account outside this token, and the
 *  email in it is no identity, because the user can change it. Null when it
 *  cannot be read. Not verified: only the server can check the signature. */
export function accountOf(accessToken: string | null): string | null {
	try {
		const payload = accessToken?.split(".")[1] ?? "";
		const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as {
			user_id?: unknown;
		} | null;
		return typeof claims?.user_id === "string" && claims.user_id ? claims.user_id : null;
	} catch {
		return null;
	}
}

/** A refresh was answered with the tokens of an account that is not signed in
 *  here. A sign-in problem to the user, so the UI words it as one. */
export class WrongAccountError extends NotAuthenticatedError {
	constructor() {
		super("Refresh refused: the reply belongs to another account");
		this.name = "WrongAccountError";
	}
}

/** The token state persisted after each refresh so a reload can restore it. */
export interface PersistedTokens {
	refreshToken: string;
	accessToken: string;
	expiresAt: number;
}

/** Simple wrapper around a static API key. No refresh logic. */
export class ApiKeyAuth implements AuthProvider {
	private apiKey: string;
	private vaultId: string | null;

	constructor(apiKey: string, vaultId: string | null) {
		this.apiKey = apiKey;
		this.vaultId = vaultId;
	}

	async getToken(): Promise<string> {
		return this.apiKey;
	}

	getVaultId(): string | null {
		return this.vaultId;
	}

	setVaultId(id: string | null): void {
		this.vaultId = id;
	}

	isAuthenticated(): boolean {
		return this.apiKey.length > 0;
	}

	signOut(): void {
		this.apiKey = "";
		this.vaultId = null;
	}
}

/** OAuth token manager with automatic refresh and rotation. */
export class OAuthAuth implements AuthProvider {
	private refreshToken: string;
	private vaultId: string | null;
	private userEmail: string | null;
	private accessToken: string | null = null;
	private expiresAt = 0;
	private refreshFn: RefreshFn;
	// Persistence callback can return a Promise — doRefresh awaits it so the
	// rotated tokens are durable BEFORE the new access token is handed back to
	// the caller. Closes the 1.3.0 race where a plugin reload between the
	// in-memory rotation and a fire-and-forget disk write left the on-disk token
	// stale, forcing a manual re-login. Carries the access token + expiry too so
	// a reload within the access-token lifetime can skip the refresh entirely —
	// which avoids consuming the single-use refresh token on every restart.
	private onTokenRotated?: (tokens: PersistedTokens) => void | Promise<void>;
	private authenticated = true;
	private inflightRefresh: Promise<string> | null = null;
	// Invoked once when the refresh token is DEFINITIVELY rejected by the server
	// (revoked / rotated-away / expired → 400/401/403/404), as opposed to a
	// transient error (network / 5xx / 429). The host clears persisted auth and
	// prompts a re-link so a dead token can't be replayed forever.
	private readonly onAuthInvalidated?: () => void | Promise<void>;
	private authInvalidatedFired = false;
	// Set when the host replaces this provider (relink, backend-mode switch,
	// unlink). A disposed provider must never touch the network or the rotating
	// token chain again: two live instances refreshing the same chain fork it,
	// and the server's reuse detection revokes the whole token family
	// (prod incident 2026-08-12). A refresh already in flight at dispose time
	// has its result discarded — persisting it would clobber the NEW provider's
	// tokens on disk with the forked chain.
	private disposed = false;
	private readonly pendingStore?: PendingRefreshStore;
	private pendingNext: string | null;
	private pendingSaved: boolean;
	// Who is signed in, from the last access token of this login. Null until one
	// was seen: then the first reply is trusted, because nothing contradicts it.
	private account: string | null;
	// Set once a reply named another account. The same request would get the
	// same answer, so nothing is sent again until a restart or a new sign-in.
	private wrongAccount: WrongAccountError | null = null;
	private readonly onWrongAccount?: () => void;

	/** Buffer in ms — refresh if token expires within this window. */
	private static EXPIRY_BUFFER_MS = 60_000;

	constructor(
		refreshToken: string,
		vaultId: string | null,
		userEmail: string | null,
		refreshFn: RefreshFn,
		onTokenRotated?: (tokens: PersistedTokens) => void | Promise<void>,
		initialAccessToken: string | null = null,
		initialExpiresAt = 0,
		onAuthInvalidated?: () => void | Promise<void>,
		pendingStore?: PendingRefreshStore,
		onWrongAccount?: () => void,
	) {
		this.refreshToken = refreshToken;
		this.vaultId = vaultId;
		this.userEmail = userEmail;
		this.refreshFn = refreshFn;
		this.onTokenRotated = onTokenRotated;
		this.accessToken = initialAccessToken;
		this.expiresAt = initialExpiresAt;
		this.onAuthInvalidated = onAuthInvalidated;
		this.pendingStore = pendingStore;
		this.pendingNext = pendingStore?.initial ?? null;
		this.pendingSaved = this.pendingNext !== null;
		this.account = accountOf(initialAccessToken);
		this.onWrongAccount = onWrongAccount;
	}

	/** Retire this provider: no further network calls, rotations, or callbacks. */
	dispose(): void {
		this.disposed = true;
	}

	isDisposed(): boolean {
		return this.disposed;
	}

	/** Wait for any in-flight refresh to finish (success or failure) WITHOUT
	 *  starting one. A swap site that intends to KEEP this chain (backend-mode
	 *  switch stashes it for switch-back) must settle before capturing
	 *  settings: the server may have already consumed the old token, and
	 *  stashing it would replay a dead token later — tripping the server's
	 *  reuse detection, which revokes the whole family. */
	async settle(): Promise<void> {
		try {
			await this.inflightRefresh;
		} catch {
			// The failure already rejected the getToken() callers; settle only
			// guarantees the rotation (if any) has persisted.
		}
	}

	async getToken(): Promise<string> {
		if (this.disposed) {
			throw new Error("OAuthAuth disposed: provider was replaced");
		}
		if (this.accessToken && this.expiresAt > Date.now() + OAuthAuth.EXPIRY_BUFFER_MS) {
			return this.accessToken;
		}
		if (this.wrongAccount) throw this.wrongAccount;

		// Deduplicate concurrent refresh calls — all callers share one in-flight request
		if (this.inflightRefresh) {
			return this.inflightRefresh;
		}

		rlog().info(
			"auth",
			`OAuth.getToken — triggering refresh (refreshTokenLen=${this.refreshToken.length} hadAccessToken=${this.accessToken !== null} expiresInMs=${this.expiresAt - Date.now()})`,
		);

		this.inflightRefresh = this.doRefresh();
		try {
			return await this.inflightRefresh;
		} finally {
			this.inflightRefresh = null;
		}
	}

	/** The next token to ask for: the unanswered one, or a new one, saved
	 *  before it is sent. A failed save is retried on the next attempt and never
	 *  blocks this one: it costs the recovery, not the refresh. */
	private async nextRefreshToken(store: PendingRefreshStore): Promise<string> {
		if (!this.pendingNext) {
			this.pendingNext = newRefreshToken();
			this.pendingSaved = false;
		}
		const next = this.pendingNext;
		if (!this.pendingSaved) {
			try {
				await store.save(next, this.refreshToken);
				this.pendingSaved = true;
			} catch (e) {
				rlog().warn("auth", `Saving the next refresh token failed: ${errMsg(e)}`);
			}
		}
		return next;
	}

	private async doRefresh(): Promise<string> {
		// A cleared token (after a definitive rejection) can never succeed — fail
		// fast instead of replaying an empty/dead token against the server.
		if (!this.refreshToken) {
			this.authenticated = false;
			throw new NotAuthenticatedError("Not authenticated: refresh token cleared");
		}
		try {
			let request: ReturnType<RefreshFn>;
			if (this.pendingStore) {
				const next = await this.nextRefreshToken(this.pendingStore);
				// Replaced during the save: this chain is no longer ours to rotate.
				if (this.disposed) throw new Error("OAuthAuth disposed: provider was replaced");
				request = this.refreshFn(this.refreshToken, next);
			} else {
				request = this.refreshFn(this.refreshToken);
			}
			const result = await request;
			// Before the dispose check: parked callers must not get it either.
			const account = accountOf(result.access_token);
			if (this.account && account && account !== this.account) throw new WrongAccountError();
			if (this.disposed) {
				// Disposed mid-flight: serve the (still-valid) access token to the
				// callers already parked on this refresh so an in-progress sync
				// finishes cleanly — but adopt NOTHING. Mutating state or firing
				// onTokenRotated here would persist a forked chain over the NEW
				// provider's freshly-written tokens.
				rlog().info(
					"auth",
					"OAuth refresh resolved after dispose — serving parked callers, discarding rotation",
				);
				return result.access_token;
			}
			this.accessToken = result.access_token;
			this.account = account ?? this.account;
			// Always the reply's: an older server ignores the token we chose.
			this.refreshToken = result.refresh_token;
			this.pendingNext = null;
			this.expiresAt = Date.now() + result.expires_in * 1000;
			this.authenticated = true;
			// Await persistence so callers can't act on the new access token
			// before the rotated refresh token reaches disk.
			await this.onTokenRotated?.({
				refreshToken: result.refresh_token,
				accessToken: result.access_token,
				expiresAt: this.expiresAt,
			});
			rlog().info(
				"auth",
				`OAuth refresh ok — accessTokenLen=${result.access_token.length} expiresInS=${result.expires_in}`,
			);
			return this.accessToken;
		} catch (err) {
			if (this.disposed) {
				// The disposed provider's fate says nothing about the live chain —
				// no state mutation, no logging, and never onAuthInvalidated (which
				// would clear the NEW provider's persisted auth).
				throw err;
			}
			this.authenticated = false;
			this.accessToken = null;
			this.expiresAt = 0;
			if (err instanceof WrongAccountError) {
				// The login stays as it is, pending token included, so a restart
				// asks the same question again.
				this.wrongAccount = err;
				rlog().error("auth", err.message);
				this.onWrongAccount?.();
				throw err;
			}
			const status = statusOf(err);
			const definitive = status === 400 || status === 401 || status === 403 || status === 404;
			rlog().error(
				"auth",
				`OAuth refresh failed (status=${status ?? "n/a"} definitive=${definitive}): ${errMsg(err)}`,
				err instanceof Error ? err.stack : undefined,
			);
			if (definitive && !this.authInvalidatedFired) {
				// The refresh token itself is rejected (revoked / rotated-away /
				// expired) — it will never succeed again. Drop it so we stop
				// replaying a dead token, and signal the host to clear persisted
				// auth + prompt a re-link. Transient errors (network / 5xx / 429)
				// deliberately keep the token so a blip doesn't force a re-login.
				this.authInvalidatedFired = true;
				this.refreshToken = "";
				this.pendingNext = null;
				try {
					await this.onAuthInvalidated?.();
				} catch (cbErr) {
					rlog().error("auth", `onAuthInvalidated callback threw: ${errMsg(cbErr)}`);
				}
			}
			throw err;
		}
	}

	getVaultId(): string | null {
		return this.vaultId;
	}

	setVaultId(id: string | null): void {
		this.vaultId = id;
	}

	getUserEmail(): string | null {
		return this.userEmail;
	}

	getRefreshToken(): string {
		return this.refreshToken;
	}

	invalidateAccessToken(): void {
		this.accessToken = null;
		this.expiresAt = 0;
	}

	isAuthenticated(): boolean {
		return this.authenticated;
	}

	signOut(): void {
		this.accessToken = null;
		this.refreshToken = "";
		this.pendingNext = null;
		this.expiresAt = 0;
		this.authenticated = false;
		this.vaultId = null;
		this.userEmail = null;
		this.account = null;
	}
}
