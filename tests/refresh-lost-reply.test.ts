/**
 * Tests: a token refresh whose reply is lost (engram-app/Engram#3236).
 *
 * The server replaces the refresh token before its reply arrives. When the
 * reply never came, the plugin used to send the replaced token alone, which the
 * server must read as theft: the user was signed out. Now the plugin chooses
 * and saves the next token first, and sends the same pair until it is answered.
 *
 * These drive the real createAuthProvider, data.json writer and secret store;
 * only the network and the disk are fakes.
 */
import { beforeEach, describe, expect, type Mock, mock, spyOn, test } from "bun:test";
import { requestUrl } from "obsidian";
import {
	type AuthProvider,
	bindPending,
	newRefreshToken,
	OAuthAuth,
	pendingFor,
} from "../src/auth";
import { applyApiUrlChange, pluginSwitchTarget } from "../src/auth-state";
import { NotAuthenticatedError } from "../src/error-util";
import EngramSyncPlugin from "../src/main";
import { rlog } from "../src/remote-log";
import { loadSecrets, type SecretStore, settingsForDisk } from "../src/secret-store";
import { DEFAULT_SETTINGS, type EngramSyncSettings } from "../src/types";

const TOKEN_SHAPE = /^engram_rt_[A-Za-z0-9_-]{43}$/;
const DATA = "plugins/engram/data.json";
const request = requestUrl as unknown as Mock<(opts: { body: string }) => Promise<unknown>>;

type Pair = { refresh_token: string; next_refresh_token?: string };
const sent = (): Pair[] => request.mock.calls.map((c) => JSON.parse(c[0].body) as Pair);

const lost = async () => {
	throw new Error("net::ERR_NETWORK_CHANGED");
};
const status = (code: number) => async () => ({ status: code, json: {} });
const answer = (refresh_token: string) => ({
	status: 200,
	json: { access_token: "jwt", refresh_token, expires_in: 900 },
});
/** This server: stores the token the client chose. */
const accepts = async (opts: { body: string }) =>
	answer((JSON.parse(opts.body) as Pair).next_refresh_token ?? "engram_rt_server");

class MemStore implements SecretStore {
	map = new Map<string, string>();
	getSecret(id: string): string | null {
		return this.map.get(id) ?? null;
	}
	setSecret(id: string, secret: string): void {
		this.map.set(id, secret);
	}
}

class Disk {
	files = new Map<string, string>();
	failWrites = false;
	writes = 0;
	async exists(p: string) {
		return this.files.has(p);
	}
	async read(p: string) {
		return this.files.get(p) ?? "";
	}
	async write(p: string, data: string) {
		if (this.failWrites) throw new Error("ENOSPC");
		this.writes++;
		this.files.set(p, data);
	}
	async remove(p: string) {
		this.files.delete(p);
	}
	async rename(from: string, to: string) {
		this.files.set(to, this.files.get(from) ?? "");
		this.files.delete(from);
	}
	settings(): Record<string, unknown> {
		return (JSON.parse(this.files.get(DATA) ?? "{}") as { settings: Record<string, unknown> })
			.settings;
	}
}

interface Harness {
	settings: EngramSyncSettings;
	authProvider: AuthProvider | null;
	saveSettings: Mock<() => Promise<void>>;
	createAuthProvider(): AuthProvider | null;
	discardVaultScopedState(vaultId: string | null): Promise<void>;
	clearAuthAndPromptRelink(reason: string, notify: boolean): Promise<void>;
	handleWrongAccount(): void;
	savePluginData(): Promise<void>;
	saveOAuthTokens(rt: string, vaultId: string, email: string): Promise<void>;
	clearOAuthTokens(): Promise<void>;
	switchBackendMode(mode: "cloud" | "selfhost"): Promise<boolean>;
}

/** A plugin on `disk`, loaded the way loadSettings does it. */
function start(disk: Disk, store: SecretStore | null, over?: Partial<EngramSyncSettings>) {
	const raw = over
		? { ...DEFAULT_SETTINGS, ...signedIn, ...over }
		: (disk.settings() as Partial<EngramSyncSettings>);
	const settings = JSON.parse(
		JSON.stringify({ ...DEFAULT_SETTINGS, ...raw }),
	) as EngramSyncSettings;
	loadSecrets(settings, raw as Record<string, unknown>, store);
	if (over) disk.files.set(DATA, JSON.stringify({ settings: settingsForDisk(settings, store) }));
	const plugin = Object.assign(Object.create(EngramSyncPlugin.prototype), {
		settings,
		secretStore: store,
		manifest: { dir: "plugins/engram" },
		app: { vault: { adapter: disk } },
		api: { setAuthProvider() {}, setVaultId() {}, getMe: async () => ({ id: "u" }) },
		noteStream: null,
		authProvider: null,
		updateStatusBar() {},
		async discardVaultScopedState(vaultId: string | null) {
			settings.vaultId = vaultId;
		},
		async savePluginData() {
			await (
				this as unknown as { writePluginData(d: unknown): Promise<void> }
			).writePluginData({ settings });
		},
		syncEngine: {
			getLastSync: () => "",
			getStatus: () => "idle",
			dropHeldDeletes() {},
			bumpAuthGeneration() {},
		},
	}) as Harness;
	plugin.saveSettings = mock(() => plugin.savePluginData());
	plugin.authProvider = plugin.createAuthProvider();
	return plugin;
}

const signedIn: Partial<EngramSyncSettings> = {
	backendMode: "cloud",
	apiUrl: "https://api.engram.page",
	authMethod: "oauth",
	refreshToken: "engram_rt_old",
	vaultId: "v1",
	userEmail: "u@example.com",
};

/** The next token `s` would resend with its refresh token. */
const pending = (s?: EngramSyncSettings) => pendingFor(s?.pendingRefreshToken, s?.refreshToken);

const refresh = (p: Harness) => (p.authProvider as OAuthAuth).getToken();
const refreshFails = (p: Harness) => expect(refresh(p)).rejects.toThrow();

beforeEach(() => {
	request.mockReset();
});

test("newRefreshToken has the server's shape and never repeats", () => {
	const tokens = Array.from({ length: 200 }, newRefreshToken);
	for (const t of tokens) expect(t).toMatch(TOKEN_SHAPE);
	expect(new Set(tokens).size).toBe(200);
});

const STORES: [string, () => MemStore | null][] = [
	["keychain", () => new MemStore()],
	["no keychain (data.json)", () => null],
];

for (const [name, makeStore] of STORES) {
	describe(`lost reply, ${name}`, () => {
		test("the next token is on disk before the request leaves", async () => {
			const disk = new Disk();
			const store = makeStore();
			let reloaded: EngramSyncSettings | undefined;
			request.mockImplementation(async (opts) => {
				reloaded = start(disk, store).settings;
				return accepts(opts);
			});
			await refresh(start(disk, store, {}));
			expect(sent()[0].next_refresh_token).toMatch(TOKEN_SHAPE);
			expect(pending(reloaded)).toBe(sent()[0].next_refresh_token as string);
			expect(reloaded?.refreshToken).toBe("engram_rt_old");
		});

		test("every retry sends the same pair, then the answer clears it", async () => {
			const disk = new Disk();
			const store = makeStore();
			const p = start(disk, store, {});
			for (const reply of [lost, status(503), status(429)]) {
				request.mockImplementationOnce(reply);
				await refreshFails(p);
			}
			request.mockImplementation(accepts);
			expect(await refresh(p)).toBe("jwt");

			expect(sent()).toHaveLength(4);
			expect(new Set(sent().map((s) => JSON.stringify(s))).size).toBe(1);
			const next = sent()[0].next_refresh_token as string;
			const after = start(disk, store).settings;
			expect(after.refreshToken).toBe(next);
			expect(after.pendingRefreshToken || "").toBe("");
			expect(p.saveSettings).not.toHaveBeenCalled();

			// The next rotation chooses a new one.
			(p.authProvider as OAuthAuth).invalidateAccessToken();
			await refresh(p);
			expect(sent()[4].refresh_token).toBe(next);
			expect(sent()[4].next_refresh_token).toMatch(TOKEN_SHAPE);
			expect(sent()[4].next_refresh_token).not.toBe(next);
		});

		test("an app kill between the two sends keeps the pair", async () => {
			const disk = new Disk();
			const store = makeStore();
			request.mockImplementation(lost);
			await refreshFails(start(disk, store, {}));
			await refreshFails(start(disk, store));
			expect(sent()).toHaveLength(2);
			expect(sent()[1]).toEqual(sent()[0]);
		});

		test("an older server's own token is adopted and pending is cleared", async () => {
			const disk = new Disk();
			const store = makeStore();
			request.mockImplementation(async () => answer("engram_rt_server"));
			const p = start(disk, store, {});
			await refresh(p);
			expect((p.authProvider as OAuthAuth).getRefreshToken()).toBe("engram_rt_server");
			const after = start(disk, store).settings;
			expect(after.refreshToken).toBe("engram_rt_server");
			expect(after.pendingRefreshToken || "").toBe("");
		});

		test("a final rejection clears pending", async () => {
			const disk = new Disk();
			const store = makeStore();
			const p = start(disk, store, {});
			request.mockImplementationOnce(lost);
			await refreshFails(p);
			request.mockImplementationOnce(status(401));
			await refreshFails(p);
			await Bun.sleep(0);
			expect(p.settings.pendingRefreshToken).toBeUndefined();
			const after = start(disk, store).settings;
			expect(after.refreshToken || "").toBe("");
			expect(after.pendingRefreshToken || "").toBe("");
			expect([...(store?.map.values() ?? [])].filter(Boolean)).toEqual([]);
		});

		test("sign-out and relink clear pending", async () => {
			for (const act of [
				(p: Harness) => p.clearOAuthTokens(),
				(p: Harness) => p.saveOAuthTokens("engram_rt_relinked", "v2", "u@example.com"),
			]) {
				const disk = new Disk();
				const store = makeStore();
				request.mockImplementation(lost);
				const p = start(disk, store, {});
				await refreshFails(p);
				expect(pending(p.settings)).toMatch(TOKEN_SHAPE);
				await act(p);
				expect(p.settings.pendingRefreshToken).toBeUndefined();
				expect(start(disk, store).settings.pendingRefreshToken || "").toBe("");
			}
		});

		test("a backend switch stashes pending with its own refresh token and restores it", async () => {
			const disk = new Disk();
			const store = makeStore();
			request.mockImplementation(lost);
			const p = start(disk, store, {
				inactiveBackend: {
					apiUrl: "https://self.example",
					apiKey: "",
					refreshToken: "engram_rt_self",
					vaultId: "sv",
				} as EngramSyncSettings["inactiveBackend"],
			});
			await refreshFails(p);
			await p.switchBackendMode("selfhost");
			await refreshFails(p);

			// Also across a restart while the other backend is active.
			const q = start(disk, store);
			expect(q.settings.backendMode).toBe("selfhost");
			await refreshFails(q);
			await q.switchBackendMode("cloud");
			await refreshFails(q);

			const [cloud, self, selfAgain, cloudAgain] = sent();
			expect(self.refresh_token).toBe("engram_rt_self");
			expect(self.next_refresh_token).toMatch(TOKEN_SHAPE);
			expect(self.next_refresh_token).not.toBe(cloud.next_refresh_token);
			expect(selfAgain).toEqual(self);
			expect(cloudAgain).toEqual(cloud);
		});
	});
}

/** Server 0.123.0 (`DeviceFlow.classify_refresh`): ignores `next_refresh_token`
 *  and mints its own token. A replaced token still works for 30 s while its
 *  family is live; after that it is read as theft and ends the family. */
class OldServer {
	now = 0;
	loseReplies = false;
	private minted = 0;
	private rows = new Map<string, { family: string; replacedAt: number | null }>();

	link(token: string, family: string) {
		this.rows.set(token, { family, replacedAt: null });
	}
	private live(family: string) {
		return [...this.rows.values()].some((r) => r.family === family && r.replacedAt === null);
	}
	reply = async (opts: { body: string }) => {
		const row = this.rows.get((JSON.parse(opts.body) as Pair).refresh_token);
		const inLeeway = row?.replacedAt == null || this.now - row.replacedAt <= 30;
		if (!row || !this.live(row.family) || !inLeeway) {
			for (const r of this.rows.values())
				if (r.family === row?.family) r.replacedAt ??= this.now;
			return { status: 401, json: { error: "invalid or expired refresh token" } };
		}
		row.replacedAt ??= this.now;
		const token = `engram_rt_server_${++this.minted}`;
		this.link(token, row.family);
		if (this.loseReplies) throw new Error("net::ERR_NETWORK_CHANGED");
		return answer(token);
	};
}

for (const [name, makeStore] of STORES) {
	describe(`server 0.123.0, ${name}`, () => {
		function linked() {
			const disk = new Disk();
			const store = makeStore();
			const server = new OldServer();
			server.link("engram_rt_old", "first");
			request.mockImplementation(server.reply);
			return { disk, store, server, p: start(disk, store, {}) };
		}
		const expire = (p: Harness) => (p.authProvider as OAuthAuth).invalidateAccessToken();
		const stored = (store: MemStore | null) =>
			[...(store?.map ?? [])].filter(([id, v]) => id.includes("pending") && v);

		test("several refreshes in a row each adopt the server's token and leave nothing pending", async () => {
			const { disk, store, server, p: first } = linked();
			let p = first;
			for (let i = 1; i <= 5; i++) {
				server.now += 900;
				// Restarted halfway: the saved state must carry on the same way.
				if (i === 4) p = start(disk, store);
				expire(p);
				expect(await refresh(p)).toBe("jwt");
				const saved = start(disk, store).settings;
				expect(saved.refreshToken).toBe(`engram_rt_server_${i}`);
				expect(saved.pendingRefreshToken || "").toBe("");
				expect(stored(store)).toEqual([]);
			}
			expect(sent().map((s) => s.refresh_token)).toEqual([
				"engram_rt_old",
				...[1, 2, 3, 4].map((i) => `engram_rt_server_${i}`),
			]);
			// Never a token chosen for an earlier refresh.
			expect(new Set(sent().map((s) => s.next_refresh_token)).size).toBe(5);
		});

		test("a lost reply retried within 30 s keeps the login", async () => {
			const { server, p } = linked();
			server.loseReplies = true;
			await refreshFails(p);
			server.loseReplies = false;
			server.now += 30;
			expect(await refresh(p)).toBe("jwt");
			expect(p.settings.refreshToken).toBe("engram_rt_server_2");
			expect(p.settings.pendingRefreshToken).toBeUndefined();
		});

		test("a lost reply retried after 30 s: one 401, one sign-out, a clean next login", async () => {
			const { disk, store, server, p } = linked();
			const signOut = spyOn(p, "clearAuthAndPromptRelink");
			const old = p.authProvider as OAuthAuth;
			server.loseReplies = true;
			await refreshFails(p);
			server.loseReplies = false;
			server.now += 31;
			// Several callers wait on the one refresh, as after a wake-up.
			const parked = await Promise.allSettled([
				old.getToken(),
				old.getToken(),
				old.getToken(),
			]);
			expect(parked.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
			await Bun.sleep(0);
			expect(sent()).toHaveLength(2);
			expect(signOut).toHaveBeenCalledTimes(1);

			// Nothing sends again: not the old provider, not a restart.
			for (let i = 0; i < 3; i++) await expect(old.getToken()).rejects.toThrow();
			expect(p.authProvider).toBeNull();
			const restarted = start(disk, store);
			expect(restarted.authProvider).toBeNull();
			expect(sent()).toHaveLength(2);
			expect(signOut).toHaveBeenCalledTimes(1);
			expect(restarted.settings.pendingRefreshToken || "").toBe("");
			expect(stored(store)).toEqual([]);

			// The next login starts a chain of its own.
			const lostNext = sent()[1].next_refresh_token;
			server.link("engram_rt_relinked", "second");
			await restarted.saveOAuthTokens("engram_rt_relinked", "v1", "u@example.com");
			expect(await refresh(restarted)).toBe("jwt");
			expect(sent()).toHaveLength(3);
			expect(sent()[2].refresh_token).toBe("engram_rt_relinked");
			expect(sent()[2].next_refresh_token).not.toBe(lostNext);
			expect(start(disk, store).settings.refreshToken).toBe("engram_rt_server_2");
		});
	});
}

describe("saving the next token", () => {
	test("a failed save does not block the refresh, and is tried again", async () => {
		const disk = new Disk();
		disk.failWrites = true;
		request.mockImplementation(lost);
		const p = start(disk, null, {});
		await refreshFails(p);
		expect(sent()).toHaveLength(1);
		disk.failWrites = false;
		await refreshFails(p);
		expect(sent()[1]).toEqual(sent()[0]);
		expect(pending(start(disk, null).settings)).toBe(sent()[0].next_refresh_token as string);
	});

	test("an already saved pending token is not written again", async () => {
		const disk = new Disk();
		request.mockImplementation(lost);
		const p = start(disk, null, {});
		await refreshFails(p);
		const writes = disk.writes;
		await refreshFails(p);
		expect(disk.writes).toBe(writes);
	});

	test("with a keychain the whole data.json is not written for it", async () => {
		const disk = new Disk();
		const store = new MemStore();
		request.mockImplementation(lost);
		await refreshFails(start(disk, store, {}));
		expect(disk.writes).toBe(0);
		expect(pending(start(disk, store).settings)).toBe(sent()[0].next_refresh_token as string);
	});

	test("a keychain that refuses the write falls back to data.json", async () => {
		const disk = new Disk();
		const store = new MemStore();
		store.setSecret = () => {
			throw new Error("locked");
		};
		request.mockImplementation(lost);
		await refreshFails(start(disk, store, {}));
		await refreshFails(start(disk, store));
		expect(sent()[1]).toEqual(sent()[0]);
	});

	test("a login left in data.json by a refused keychain write keeps its pending token", async () => {
		const disk = new Disk();
		const store = new MemStore();
		const p = start(disk, store, {});
		const setSecret = store.setSecret.bind(store);
		store.setSecret = () => {
			throw new Error("locked");
		};
		request.mockImplementationOnce(accepts);
		await refresh(p);
		expect(disk.settings().refreshToken).toBe(p.settings.refreshToken);

		// The keychain works again, so the next pending token goes there alone.
		store.setSecret = setSecret;
		request.mockImplementation(lost);
		(p.authProvider as OAuthAuth).invalidateAccessToken();
		await refreshFails(p);
		const q = start(disk, store);
		(q.authProvider as OAuthAuth).invalidateAccessToken();
		await refreshFails(q);
		expect(sent()[2]).toEqual(sent()[1]);
	});

	test("a pending token left by another login is not sent", async () => {
		// 1.46.0 does not know the field: a relink there leaves it behind. The
		// server refuses a pair from two logins, which would be a sign-out.
		const stale = newRefreshToken();
		for (const store of [null, new MemStore()]) {
			request.mockReset();
			request.mockImplementation(accepts);
			const pendingRefreshToken = bindPending(stale, "engram_rt_before_downgrade");
			await refresh(start(new Disk(), store, { pendingRefreshToken }));
			expect(sent()[0].next_refresh_token).toMatch(TOKEN_SHAPE);
			expect(sent()[0].next_refresh_token).not.toBe(stale);
		}
	});

	test("a pending token equal to the refresh token is replaced", async () => {
		// A crash between the two keychain writes of the last rotation. The server
		// refuses such a pair, which would be a sign-out.
		request.mockImplementation(accepts);
		await refresh(start(new Disk(), null, { pendingRefreshToken: "engram_rt_old" }));
		expect(sent()[0].next_refresh_token).toMatch(TOKEN_SHAPE);
	});
});

describe("a provider being replaced", () => {
	test("disposed during the save: sends nothing, persists nothing more", async () => {
		const save = Promise.withResolvers<void>();
		const send = mock();
		const rotated = mock();
		const auth = new OAuthAuth("rt", "v", null, send, rotated, null, 0, undefined, {
			initial: null,
			save: () => save.promise,
		});
		const parked = auth.getToken();
		auth.dispose();
		save.resolve();
		await expect(parked).rejects.toThrow("disposed");
		expect(send).not.toHaveBeenCalled();
		expect(rotated).not.toHaveBeenCalled();
	});

	test("disposed during the request: adopts nothing", async () => {
		const reply = Promise.withResolvers<never>();
		const rotated = mock();
		const auth = new OAuthAuth(
			"rt",
			"v",
			null,
			() => reply.promise,
			rotated,
			null,
			0,
			undefined,
			{
				initial: "engram_rt_pending",
				save: async () => {},
			},
		);
		const parked = auth.getToken();
		await Bun.sleep(0);
		auth.dispose();
		reply.resolve({ access_token: "jwt", refresh_token: "x", expires_in: 1 } as never);
		expect(await parked).toBe("jwt");
		expect(rotated).not.toHaveBeenCalled();
		expect(auth.getRefreshToken()).toBe("rt");
	});

	for (const [name, act, kept] of [
		[
			"relink",
			(p) => p.saveOAuthTokens("engram_rt_relinked", "v2", "u@example.com"),
			"engram_rt_relinked",
		],
		["disconnect", (p) => p.clearAuthAndPromptRelink("test", false), ""],
		["backend switch", (p) => p.switchBackendMode("selfhost"), ""],
		[
			"server change",
			(p) =>
				applyApiUrlChange(
					pluginSwitchTarget(p as unknown as Parameters<typeof pluginSwitchTarget>[0]),
					"https://self.example",
					() => p.savePluginData(),
				),
			"",
		],
	] as [string, (p: Harness) => Promise<unknown>, string][]) {
		test(`${name}: the old provider is retired before the vault reset is awaited`, async () => {
			// An answer that lands during that await used to write the old login's
			// tokens over the new one, and a new refresh went to the new server.
			request.mockImplementation(accepts);
			const p = start(new Disk(), null, {});
			const old = p.authProvider as OAuthAuth;
			const reset = p.discardVaultScopedState;
			let refused = false;
			p.discardVaultScopedState = async (id) => {
				await old.getToken().catch(() => {
					refused = true;
				});
				await reset.call(p, id);
			};
			await act(p);
			expect(refused).toBe(true);
			expect(sent()).toHaveLength(0);
			expect(p.settings.refreshToken || "").toBe(kept);
		});
	}

	test("the old provider cannot put its pending token next to a new login", async () => {
		// saveOAuthTokens writes the new login, then awaits before it swaps the
		// provider: the old one can still start a refresh in between.
		request.mockImplementation(lost);
		const p = start(new Disk(), null, {});
		p.settings.refreshToken = "engram_rt_relinked";
		await refreshFails(p);
		expect(p.settings.pendingRefreshToken).toBeUndefined();
	});
});

/** An access token as the server mints it; only the payload is read here. */
const jwtOf = (claims: Record<string, unknown>) => {
	const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
	return `${part({ alg: "HS256", typ: "JWT" })}.${part(claims)}.signature`;
};
const ALICE = { user_id: "0199a000-0000-7000-8000-00000000000a", email: "u@example.com" };
const MALLORY = { user_id: "0199a000-0000-7000-8000-00000000000b", email: "m@example.com" };

describe("a refresh reply for another account", () => {
	const replies = (access_token: string) => async () => ({
		status: 200,
		json: { access_token, refresh_token: "engram_rt_theirs", expires_in: 900 },
	});
	/** Signed in, with the last access token expired but still on disk. */
	const cached = (access: string): Partial<EngramSyncSettings> => ({
		accessToken: access,
		accessTokenExpiresAt: 1,
		accessTokenVaultId: "v1",
	});

	for (const [name, makeStore] of STORES) {
		test(`is not adopted or saved, and is asked for once per start, ${name}`, async () => {
			const disk = new Disk();
			const store = makeStore();
			const p = start(disk, store, cached(jwtOf(ALICE)));
			const wrongAccount = spyOn(p, "handleWrongAccount");
			const signOut = spyOn(p, "clearAuthAndPromptRelink");
			request.mockImplementation(replies(jwtOf(MALLORY)));

			const parked = await Promise.allSettled([refresh(p), refresh(p)]);
			expect(parked.map((r) => r.status)).toEqual(["rejected", "rejected"]);
			for (let i = 0; i < 3; i++) await refreshFails(p);
			await expect(refresh(p)).rejects.toBeInstanceOf(NotAuthenticatedError);
			expect(sent()).toHaveLength(1);
			expect(wrongAccount).toHaveBeenCalledTimes(1);
			expect(signOut).not.toHaveBeenCalled();

			// The login is what it was, in memory and on disk.
			for (const s of [p.settings, start(disk, store).settings]) {
				expect(s.refreshToken).toBe("engram_rt_old");
				expect(s.accessToken).toBe(jwtOf(ALICE));
				expect(s.userEmail).toBe("u@example.com");
				expect(s.vaultId).toBe("v1");
			}

			// A restart sends the same pair again, and takes the right answer.
			const again = start(disk, store);
			request.mockImplementation(replies(jwtOf(ALICE)));
			expect(await refresh(again)).toBe(jwtOf(ALICE));
			expect(sent()).toHaveLength(2);
			expect(sent()[1]).toEqual(sent()[0]);
		});
	}

	test("is refused after an earlier refresh named the account", async () => {
		const p = start(new Disk(), null, {});
		request.mockImplementation(replies(jwtOf(ALICE)));
		await refresh(p);
		(p.authProvider as OAuthAuth).invalidateAccessToken();
		request.mockImplementation(replies(jwtOf(MALLORY)));
		await refreshFails(p);
		expect(p.settings.accessToken).toBe(jwtOf(ALICE));
	});

	test("is not handed to callers of a provider being replaced", async () => {
		const p = start(new Disk(), null, cached(jwtOf(ALICE)));
		const wrongAccount = spyOn(p, "handleWrongAccount");
		const reply = Promise.withResolvers<unknown>();
		request.mockImplementation(() => reply.promise);
		const parked = refresh(p);
		await Bun.sleep(0);
		(p.authProvider as OAuthAuth).dispose();
		reply.resolve(await replies(jwtOf(MALLORY))());
		await expect(parked).rejects.toThrow();
		expect(wrongAccount).not.toHaveBeenCalled();
	});

	// Nothing here may cost a healthy user their sync.
	for (const [name, settings, reply] of [
		["the email changed", cached(jwtOf(ALICE)), { ...ALICE, email: "new@example.com" }],
		["the email's case changed", cached(jwtOf(ALICE)), { ...ALICE, email: "U@Example.COM" }],
		["no stored email", { ...cached(jwtOf(ALICE)), userEmail: undefined }, ALICE],
		["the reply names no account", cached(jwtOf(ALICE)), { email: "u@example.com" }],
		["the reply's id is not a string", cached(jwtOf(ALICE)), { user_id: 7 }],
		["the reply is no JWT", cached(jwtOf(ALICE)), "opaque"],
		["the stored token is no JWT", cached("opaque"), ALICE],
		["no stored access token", {}, ALICE],
		// Left by another login: it says nothing about this one.
		[
			"a stored token bound to another vault",
			{ ...cached(jwtOf(MALLORY)), accessTokenVaultId: "v0" },
			ALICE,
		],
	] as [string, Partial<EngramSyncSettings>, Record<string, unknown> | string][]) {
		test(`accepted: ${name}`, async () => {
			const access = typeof reply === "string" ? reply : jwtOf(reply);
			const p = start(new Disk(), null, settings);
			request.mockImplementation(replies(access));
			expect(await refresh(p)).toBe(access);
			expect(p.settings.refreshToken).toBe("engram_rt_theirs");
			expect(p.settings.accessToken).toBe(access);
		});
	}

	test("a new sign-in to another account is accepted", async () => {
		const p = start(new Disk(), null, cached(jwtOf(ALICE)));
		await p.saveOAuthTokens("engram_rt_relinked", "v2", "m@example.com");
		request.mockImplementation(replies(jwtOf(MALLORY)));
		expect(await refresh(p)).toBe(jwtOf(MALLORY));
	});
});

test("the pending token never reaches the remote log", async () => {
	const lines: string[] = [];
	const spies = (["info", "warn", "error"] as const).map((level) =>
		spyOn(rlog(), level).mockImplementation((...args: unknown[]) => {
			lines.push(args.join(" "));
		}),
	);
	try {
		const disk = new Disk();
		disk.failWrites = true;
		const p = start(disk, null, {});
		request.mockImplementationOnce(lost);
		await refreshFails(p);
		disk.failWrites = false;
		request.mockImplementation(accepts);
		await refresh(p);
	} finally {
		for (const spy of spies) spy.mockRestore();
	}
	expect(lines.length).toBeGreaterThan(2);
	expect(lines.join("\n")).not.toContain("engram_rt_");
	expect(lines.join("\n")).not.toContain((sent()[0].next_refresh_token ?? "missing").slice(10));
});
