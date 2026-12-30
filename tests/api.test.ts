/**
 * Tests for api.ts — utility functions and EngramApi method behavior.
 */
import { afterAll, beforeEach, describe, expect, type Mock, mock, spyOn, test } from "bun:test";
import { requestUrl } from "obsidian";
import {
	arrayBufferToBase64,
	base64ToArrayBuffer,
	EngramApi,
	RequestTimeoutError,
} from "../src/api";
import { ApiKeyAuth, type AuthProvider, OAuthAuth } from "../src/auth";
import { LimitExceededError } from "../src/limit-error";
import { rlog } from "../src/remote-log";

// requestUrl is mocked via tests/preload.ts — it is already a mock() instance
const mockRequestUrl = requestUrl as unknown as Mock<() => Promise<any>>;

beforeEach(() => {
	mockRequestUrl.mockReset();
});

// ---------------------------------------------------------------------------
// arrayBufferToBase64 / base64ToArrayBuffer
// ---------------------------------------------------------------------------

describe("arrayBufferToBase64", () => {
	test("encodes empty buffer", () => {
		const buf = new ArrayBuffer(0);
		expect(arrayBufferToBase64(buf)).toBe("");
	});

	test("encodes simple ASCII", () => {
		const encoder = new TextEncoder();
		const buf = encoder.encode("hello").buffer;
		expect(arrayBufferToBase64(buf)).toBe(btoa("hello"));
	});

	test("encodes binary data", () => {
		const bytes = new Uint8Array([0, 128, 255]);
		const result = arrayBufferToBase64(bytes.buffer);
		// Decode and verify round-trip
		const decoded = base64ToArrayBuffer(result);
		expect(new Uint8Array(decoded)).toEqual(bytes);
	});
});

describe("base64ToArrayBuffer", () => {
	test("decodes empty string", () => {
		const buf = base64ToArrayBuffer("");
		expect(buf.byteLength).toBe(0);
	});

	test("decodes simple ASCII", () => {
		const buf = base64ToArrayBuffer(btoa("hello"));
		const text = new TextDecoder().decode(buf);
		expect(text).toBe("hello");
	});

	test("round-trips with arrayBufferToBase64", () => {
		const original = new Uint8Array([1, 2, 3, 100, 200, 255]);
		const encoded = arrayBufferToBase64(original.buffer);
		const decoded = new Uint8Array(base64ToArrayBuffer(encoded));
		expect(decoded).toEqual(original);
	});
});

// ---------------------------------------------------------------------------
// EngramApi
// ---------------------------------------------------------------------------

const TEST_SERVER = "http://localhost:8000";
const TEST_API_BASE = `${TEST_SERVER}/api`;
const TEST_KEY = "engram_testkey";

describe("EngramApi", () => {
	let api: EngramApi;

	beforeEach(() => {
		api = new EngramApi(TEST_SERVER, TEST_KEY);
	});

	describe("sendFeedback", () => {
		test("POSTs general feedback tagged as the plugin", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { status: "ok" } } as any);
			await api.sendFeedback(
				{ message: "sync stalls", category: "bug", mood: 2, contactOk: true },
				"1.33.4",
			);
			const call = (mockRequestUrl.mock.calls[0] as any[])[0];
			expect(call.method).toBe("POST");
			expect(call.url).toEndWith("/api/feedback");
			expect(JSON.parse(call.body)).toEqual({
				kind: "general",
				message: "sync stalls",
				category: "bug",
				mood: 2,
				contact_ok: true,
				source: "plugin",
				app_version: "1.33.4",
			});
		});

		test("omits an unpicked category and mood", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { status: "ok" } } as any);
			await api.sendFeedback(
				{ message: "hi", category: null, mood: null, contactOk: false },
				"1.0.0",
			);
			const body = JSON.parse((mockRequestUrl.mock.calls[0] as any[])[0].body);
			expect(body).not.toHaveProperty("category");
			expect(body).not.toHaveProperty("mood");
			expect(body.contact_ok).toBe(false);
		});
	});

	describe("updateConfig", () => {
		test("strips trailing slashes and appends /api", () => {
			api.updateConfig("http://example.com///", "key2");
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { status: "ok" } } as any);
			api.health();
			expect(mockRequestUrl).toHaveBeenCalledWith(
				expect.objectContaining({ url: "http://example.com/api/health" }),
			);
		});

		test("does not double-append /api if already present", () => {
			api.updateConfig("http://example.com/api", "key2");
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { status: "ok" } } as any);
			api.health();
			expect(mockRequestUrl).toHaveBeenCalledWith(
				expect.objectContaining({ url: "http://example.com/api/health" }),
			);
		});
	});

	describe("health", () => {
		test("returns true on 200", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
			expect(await api.health()).toBe(true);
		});

		test("returns false on error", async () => {
			mockRequestUrl.mockRejectedValueOnce(new Error("network"));
			expect(await api.health()).toBe(false);
		});

		test("does not send auth header", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
			await api.health();
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.headers?.Authorization).toBeUndefined();
		});
	});

	describe("learnServerVersion / refusesUnappliableDocUpdate", () => {
		const reply = (version: unknown) =>
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { status: "ok", version },
			} as any);

		test("unknown until learned: no diff before the server has said its version", () => {
			expect(api.refusesUnappliableDocUpdate()).toBe(false);
		});

		test("0.59.0 and later refuse a diff they cannot apply; earlier ones do not", async () => {
			for (const [v, want] of [
				["0.59.0", true],
				["0.60.2", true],
				["1.0.0", true],
				["0.58.9", false],
				["0.9.0", false],
			] as const) {
				reply(v);
				await api.learnServerVersion();
				expect([v, api.refusesUnappliableDocUpdate()]).toEqual([v, want]);
			}
			expect(mockRequestUrl).toHaveBeenCalledWith(
				expect.objectContaining({ url: "http://localhost:8000/api/health" }),
			);
		});

		test("unparseable, missing or pre-release versions mean full state", async () => {
			for (const v of ["0.59.0-rc.1", "garbage", "", 59, null, undefined]) {
				reply("0.59.0");
				await api.learnServerVersion();
				reply(v);
				await api.learnServerVersion();
				expect([v, api.refusesUnappliableDocUpdate()]).toEqual([v, false]);
			}
		});

		test("a failed probe forgets the old answer", async () => {
			reply("0.59.0");
			await api.learnServerVersion();
			mockRequestUrl.mockRejectedValueOnce(new Error("network"));
			await api.learnServerVersion();
			expect(api.refusesUnappliableDocUpdate()).toBe(false);
		});

		test("a backend switch forgets it, and a late reply from the old one is ignored", async () => {
			reply("0.59.0");
			await api.learnServerVersion();
			api.updateConfig("http://other.example", "key");
			expect(api.refusesUnappliableDocUpdate()).toBe(false);

			let resolve!: (r: unknown) => void;
			mockRequestUrl.mockReturnValueOnce(new Promise((r) => (resolve = r)) as any);
			const inFlight = api.learnServerVersion();
			api.updateConfig("http://third.example", "key");
			resolve({ status: 200, json: { version: "0.59.0" } });
			await inFlight;
			expect(api.refusesUnappliableDocUpdate()).toBe(false);
		});
	});

	describe("ping", () => {
		test("returns ok on success", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: [] } as any);
			const result = await api.ping();
			expect(result).toEqual({ ok: true });
		});

		test("returns invalid API key on 401", async () => {
			mockRequestUrl.mockRejectedValueOnce({ status: 401 });
			const result = await api.ping();
			expect(result).toEqual({ ok: false, error: "Invalid API key" });
		});

		test("returns connection failed on errors with no HTTP status", async () => {
			mockRequestUrl.mockRejectedValueOnce(new Error("timeout"));
			const result = await api.ping();
			expect(result).toEqual({ ok: false, error: "Connection failed" });
		});

		test("a 429 is rate limited, not an auth failure, and carries Retry-After", async () => {
			mockRequestUrl.mockRejectedValueOnce({ status: 429, headers: { "retry-after": "30" } });
			const result = await api.ping();
			expect(result).toEqual({
				ok: false,
				error: "Too many requests. Wait a moment and try again.",
				rateLimited: true,
				retryAfterMs: 30_000,
			});
		});

		test("surfaces the HTTP status on other failures (e.g. 404 wrong vault)", async () => {
			// A stale token hitting a vault it doesn't own returns 404, not 401.
			// Collapsing it to "Connection failed" hid the real cause for hours —
			// the status must reach the caller's error.
			mockRequestUrl.mockRejectedValueOnce({ status: 404 });
			const result = await api.ping();
			expect(result.ok).toBe(false);
			expect(result.error).toContain("404");
		});
	});

	describe("setNoteCtimes", () => {
		test("POSTs entries to /notes/ctime", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { updated: 2 } } as any);
			const r = await api.setNoteCtimes([{ path: "a.md", ctime: 1 }]);
			const req = mockRequestUrl.mock.calls[0][0] as any;
			expect(req.url).toBe(`${TEST_API_BASE}/notes/ctime`);
			expect(JSON.parse(req.body)).toEqual({ entries: [{ path: "a.md", ctime: 1 }] });
			expect(r).toEqual({ updated: 2 });
		});
	});

	describe("pushNote", () => {
		test("sends POST with path, content, mtime", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "Notes/Test.md", status: "created" },
			} as any);
			const result = await api.pushNote("Notes/Test.md", "# Hello", 1234567890);
			expect(mockRequestUrl).toHaveBeenCalledWith(
				expect.objectContaining({
					method: "POST",
					url: `${TEST_API_BASE}/notes`,
					body: JSON.stringify({
						path: "Notes/Test.md",
						content: "# Hello",
						mtime: 1234567890,
					}),
				}),
			);
			expect(result).toEqual({ path: "Notes/Test.md", status: "created" });
		});

		test("sends ctime only when given", async () => {
			mockRequestUrl.mockResolvedValue({ status: 200, json: {} } as any);
			await api.pushNote("a.md", "x", 10, undefined, undefined, undefined, 5.5);
			expect(JSON.parse((mockRequestUrl.mock.calls[0][0] as any).body).ctime).toBe(5.5);
			mockRequestUrl.mockClear();
			await api.pushNote("a.md", "x", 10);
			expect("ctime" in JSON.parse((mockRequestUrl.mock.calls[0][0] as any).body)).toBe(
				false,
			);
		});

		test("returns conflict response on 409 with json body", async () => {
			const conflictBody = {
				conflict: true,
				server_note: { path: "test.md", content: "server", version: 5, mtime: 100 },
			};
			mockRequestUrl.mockRejectedValueOnce({ status: 409, json: conflictBody });
			const result = await api.pushNote("test.md", "local", 100, 3);
			expect("conflict" in result).toBe(true);
		});

		test("returns conflict response on 409 without json (text body only)", async () => {
			// Obsidian requestUrl may throw without .json on non-2xx
			mockRequestUrl.mockRejectedValueOnce({
				status: 409,
				text: '{"conflict":true,"server_note":{"path":"test.md","content":"server","version":5,"mtime":100}}',
			});
			const result = await api.pushNote("test.md", "local", 100, 3);
			expect("conflict" in result).toBe(true);
		});

		test("throws on non-409 errors", async () => {
			mockRequestUrl.mockRejectedValueOnce({ status: 500 });
			await expect(api.pushNote("test.md", "content", 100)).rejects.toEqual({ status: 500 });
		});

		test("sends a client-minted note id under the body key `id`, not `client_id`", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "new.md", status: "created" },
			} as any);
			await api.pushNote("new.md", "body", 100, undefined, "0199f0-uuid7");
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			const body = JSON.parse(opts.body);
			expect(body.id).toBe("0199f0-uuid7");
			expect(body.client_id).toBeUndefined();
		});
	});

	// -------------------------------------------------------------------------
	// Distributed tracing: performance contract (see plan Global Constraints).
	// Disabled must be a single boolean check: no id generation, no header, no
	// timing capture, no network. Enabled must inject the header and enqueue
	// exactly one obsidian.push span on the beacon buffer, off the critical path.
	// -------------------------------------------------------------------------
	describe("tracing", () => {
		test("disabled (default): sendRequest adds no traceparent header and enqueues nothing", async () => {
			const enqueueSpy = mock(() => {});
			(api as unknown as { beacon: { enqueue: typeof enqueueSpy } }).beacon.enqueue =
				enqueueSpy;
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "Notes/Test.md", status: "created" },
			} as any);

			await api.pushNote("Notes/Test.md", "# Hello", 1234567890);

			const opts = mockRequestUrl.mock.calls[0]?.[0] as any;
			expect(opts.headers?.traceparent).toBeUndefined();
			expect(enqueueSpy).not.toHaveBeenCalled();
		});

		test("enabled: sendRequest adds a traceparent header and enqueues exactly one obsidian.push span", async () => {
			api.setTracingEnabled(true);
			const enqueueSpy = mock(() => {});
			(api as unknown as { beacon: { enqueue: typeof enqueueSpy } }).beacon.enqueue =
				enqueueSpy;
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "Notes/Test.md", status: "created" },
			} as any);

			await api.pushNote("Notes/Test.md", "# Hello", 1234567890);

			const opts = mockRequestUrl.mock.calls[0]?.[0] as any;
			expect(opts.headers?.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
			expect(enqueueSpy).toHaveBeenCalledTimes(1);
			const span = enqueueSpy.mock.calls[0]?.[0] as {
				name: string;
				trace_id: string;
				parent_span_id: string;
			};
			expect(span.name).toBe("obsidian.push");
			expect(span.trace_id).toHaveLength(32);
			expect(span.parent_span_id).toHaveLength(16);
		});

		test("enabled but request fails: beacon still fires (never blocks/fails the push)", async () => {
			api.setTracingEnabled(true);
			const enqueueSpy = mock(() => {});
			(api as unknown as { beacon: { enqueue: typeof enqueueSpy } }).beacon.enqueue =
				enqueueSpy;
			mockRequestUrl.mockRejectedValueOnce({ status: 500 });

			await expect(api.pushNote("test.md", "content", 100)).rejects.toEqual({ status: 500 });

			expect(enqueueSpy).toHaveBeenCalledTimes(1);
		});

		test("enabled with GET: sendRequest adds NO traceparent header and enqueues NOTHING", async () => {
			api.setTracingEnabled(true);
			const enqueueSpy = mock(() => {});
			(api as unknown as { beacon: { enqueue: typeof enqueueSpy } }).beacon.enqueue =
				enqueueSpy;
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { notes: [], attachments: [] },
			} as any);

			await api.getManifest();

			const opts = mockRequestUrl.mock.calls[0]?.[0] as any;
			expect(opts.headers?.traceparent).toBeUndefined();
			expect(enqueueSpy).not.toHaveBeenCalled();
		});

		test("enabled with mutation (POST): beacon includes engram.event_type attribute set to lowercased method", async () => {
			api.setTracingEnabled(true);
			const enqueueSpy = mock(() => {});
			(api as unknown as { beacon: { enqueue: typeof enqueueSpy } }).beacon.enqueue =
				enqueueSpy;
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "Notes/Test.md", status: "created" },
			} as any);

			await api.pushNote("Notes/Test.md", "# Hello", 1234567890);

			const opts = mockRequestUrl.mock.calls[0]?.[0] as any;
			expect(opts.headers?.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
			expect(enqueueSpy).toHaveBeenCalledTimes(1);
			const span = enqueueSpy.mock.calls[0]?.[0] as {
				name: string;
				trace_id: string;
				parent_span_id: string;
				attributes: Record<string, string>;
			};
			expect(span.attributes["engram.event_type"]).toBe("post");
		});

		test("enabled with DELETE mutation: beacon includes engram.event_type attribute set to 'delete'", async () => {
			api.setTracingEnabled(true);
			const enqueueSpy = mock(() => {});
			(api as unknown as { beacon: { enqueue: typeof enqueueSpy } }).beacon.enqueue =
				enqueueSpy;
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { status: "deleted" },
			} as any);

			await api.deleteNote("Notes/Test.md");

			const opts = mockRequestUrl.mock.calls[0]?.[0] as any;
			expect(opts.headers?.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
			expect(enqueueSpy).toHaveBeenCalledTimes(1);
			const span = enqueueSpy.mock.calls[0]?.[0] as {
				attributes: Record<string, string>;
			};
			expect(span.attributes["engram.event_type"]).toBe("delete");
		});

		test("enabled with GET case-insensitive: still no tracing", async () => {
			// Verify that method case-sensitivity is handled (e.g. "get", "Get", "GET")
			api.setTracingEnabled(true);
			const enqueueSpy = mock(() => {});
			(api as unknown as { beacon: { enqueue: typeof enqueueSpy } }).beacon.enqueue =
				enqueueSpy;
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { user: { id: "user-1", email: "test@example.com" } },
			} as any);

			await api.getMe();

			const opts = mockRequestUrl.mock.calls[0]?.[0] as any;
			expect(opts.headers?.traceparent).toBeUndefined();
			expect(enqueueSpy).not.toHaveBeenCalled();
		});
	});

	test("getNote reads one note, with its path encoded", async () => {
		const note = { content: "text", content_hash: "h", version: 3 };
		mockRequestUrl.mockResolvedValueOnce({ status: 200, json: note } as any);
		expect(await api.getNote("Boards/My Board.canvas")).toEqual(note);
		const opts = mockRequestUrl.mock.calls[0][0] as any;
		expect(opts.method).toBe("GET");
		expect(opts.url).toEndWith("/notes/Boards/My%20Board.canvas");
	});

	describe("deleteNote", () => {
		test("sends DELETE with encoded path", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { status: "deleted" },
			} as any);
			await api.deleteNote("Notes/My File.md");
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("DELETE");
			expect(opts.url).toContain("Notes/My%20File.md");
			expect(opts.url).not.toContain("%2F");
		});
	});

	describe("getManifest", () => {
		test("returns manifest on success", async () => {
			const manifest = { notes: {}, attachments: {} };
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: manifest } as any);
			expect(await api.getManifest()).toEqual(manifest);
		});

		test("returns null on 404", async () => {
			mockRequestUrl.mockRejectedValueOnce({ status: 404 });
			expect(await api.getManifest()).toBeNull();
		});

		test("rethrows non-404 errors", async () => {
			mockRequestUrl.mockRejectedValueOnce({ status: 500 });
			await expect(api.getManifest()).rejects.toEqual({ status: 500 });
		});

		test("passes since_seq and surfaces the unchanged short-circuit (Phase E1)", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { unchanged: true, change_seq: 42 },
			} as any);
			const res = await api.getManifest(42);
			const req = mockRequestUrl.mock.calls.at(-1)?.[0] as { url: string };
			expect(req.url).toContain("/sync/manifest?since_seq=42");
			expect(res?.unchanged).toBe(true);
			expect(res?.change_seq).toBe(42);
		});

		test("omits since_seq when not a non-negative finite number", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { notes: [] } } as any);
			await api.getManifest(Number.NaN);
			const req = mockRequestUrl.mock.calls.at(-1)?.[0] as { url: string };
			expect(req.url).not.toContain("since_seq");
		});
	});

	describe("search", () => {
		test("sends query only when no optional params", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { results: [] } } as any);
			await api.search("test query");
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(JSON.parse(opts.body)).toEqual({ query: "test query" });
		});

		test("includes limit and tags when provided", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { results: [] } } as any);
			await api.search("q", 5, ["health", "fitness"]);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			const body = JSON.parse(opts.body);
			expect(body.limit).toBe(5);
			expect(body.tags).toEqual(["health", "fitness"]);
		});

		test("omits tags when empty array", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { results: [] } } as any);
			await api.search("q", undefined, []);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			const body = JSON.parse(opts.body);
			expect(body.tags).toBeUndefined();
		});
	});

	describe("authorization header", () => {
		test("all authenticated requests include Bearer token", async () => {
			mockRequestUrl.mockResolvedValue({ status: 200, json: {} } as any);
			await api.pushNote("test.md", "content", 123);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.headers.Authorization).toBe("Bearer engram_testkey");
		});
	});

	describe("X-Vault-ID header", () => {
		test("includes X-Vault-ID when vaultId is set", async () => {
			api.setVaultId("42");
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { notes: [], attachments: [] },
			} as any);
			await api.getManifest();
			expect(mockRequestUrl).toHaveBeenCalledWith(
				expect.objectContaining({
					headers: expect.objectContaining({
						"X-Vault-ID": "42",
					}),
				}),
			);
		});

		test("omits X-Vault-ID when vaultId is null", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { notes: [], attachments: [] },
			} as any);
			await api.getManifest();
			const headers = mockRequestUrl.mock.calls[0][0].headers;
			expect(headers["X-Vault-ID"]).toBeUndefined();
		});

		test("uses the auth provider's vault (OAuth) even when the vaultId field is null", async () => {
			// Regression: OAuth installs left this.vaultId empty while the provider
			// held the bound vault, so vault-scoped REST (e.g. /search) fell back to
			// the user's default vault server-side. The header must use the active vault.
			const provider: AuthProvider = {
				getToken: async () => "oauth-token",
				getVaultId: () => "engram-vault-id",
				isAuthenticated: () => true,
				signOut: () => {},
			};
			api.setAuthProvider(provider);
			api.setVaultId(null);
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { notes: [], attachments: [] },
			} as any);
			await api.getManifest();
			expect(mockRequestUrl.mock.calls[0][0].headers["X-Vault-ID"]).toBe("engram-vault-id");
		});

		test("setVaultId updates the header for subsequent requests", async () => {
			api.setVaultId("10");
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { notes: [], attachments: [] },
			} as any);
			await api.getManifest();
			expect(mockRequestUrl.mock.calls[0][0].headers["X-Vault-ID"]).toBe("10");

			api.setVaultId("20");
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { notes: [], attachments: [] },
			} as any);
			await api.getManifest();
			expect(mockRequestUrl.mock.calls[1][0].headers["X-Vault-ID"]).toBe("20");
		});
	});

	// Prod 2026-11-29: a device switched from vault A to vault B from the
	// settings dropdown. Its auth provider still held A (copied once, at
	// construction), so REST kept asking for A while the socket joined B: the
	// join-time manifest reconcile fetched A's 1,338 notes and claimed them in
	// B's index room, once per reconnect, for 15 hours.
	describe("a vault switch reaches the auth provider", () => {
		for (const [label, make] of [
			["API key", () => new ApiKeyAuth("k", "vault-A")],
			[
				"OAuth",
				() =>
					new OAuthAuth(
						"refresh",
						"vault-A",
						null,
						async () =>
							({ access_token: "a", refresh_token: "r", expires_in: 3600 }) as any,
						async () => {},
					),
			],
		] as const) {
			test(`${label}: requests after setVaultId carry the NEW vault`, async () => {
				api.setAuthProvider(make());
				expect(api.getActiveVaultId()).toBe("vault-A");

				api.setVaultId("vault-B");

				expect(api.getActiveVaultId()).toBe("vault-B");
				mockRequestUrl.mockResolvedValueOnce({
					status: 200,
					json: { notes: [], attachments: [] },
				} as any);
				await api.getManifest();
				const headers = mockRequestUrl.mock.calls.at(-1)?.[0].headers;
				expect(headers["X-Vault-ID"]).toBe("vault-B");
			});
		}

		// A vault deleted server-side nulls the id. Requests must keep naming
		// the gone vault (and 404) rather than go out with no header, which the
		// server answers from the user's DEFAULT vault.
		test("clearing the vault never routes requests to the default vault", async () => {
			api.setAuthProvider(new ApiKeyAuth("k", "vault-A"));
			api.setVaultId(null);
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { notes: [], attachments: [] },
			} as any);
			await api.getManifest();
			const headers = mockRequestUrl.mock.calls.at(-1)?.[0].headers;
			expect(headers["X-Vault-ID"]).toBe("vault-A");
		});

		test("getManifest can pin the vault it reads", async () => {
			api.setVaultId("vault-A");
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { notes: [], attachments: [] },
			} as any);
			await api.getManifest(undefined, "vault-B");
			const headers = mockRequestUrl.mock.calls.at(-1)?.[0].headers;
			expect(headers["X-Vault-ID"]).toBe("vault-B");
		});
	});

	describe("registerVault", () => {
		test("sends POST to /vaults/register with name and client_id", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 201,
				json: { id: "vault-7", name: "My Vault", slug: "my-vault", is_default: true },
			} as any);
			const result = await api.registerVault("My Vault", "abc123hash");
			expect(mockRequestUrl).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `${TEST_API_BASE}/vaults/register`,
					method: "POST",
					body: JSON.stringify({ name: "My Vault", client_id: "abc123hash" }),
				}),
			);
			expect(result).toEqual({
				id: "vault-7",
				name: "My Vault",
				slug: "my-vault",
				is_default: true,
			});
		});

		test("returns existing vault on 200", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { id: "vault-5", name: "Existing", slug: "existing", is_default: false },
			} as any);
			const result = await api.registerVault("Existing", "def456hash");
			expect(result).toEqual({
				id: "vault-5",
				name: "Existing",
				slug: "existing",
				is_default: false,
			});
		});

		test("throws LimitExceededError on 402", async () => {
			const error = {
				status: 402,
				json: {
					error: "limit_exceeded",
					reason: "vaults_cap_exceeded",
					limit_key: "vaults_cap",
					limit: 1,
					current: 1,
					upgrade_url: "https://app.engram.page/settings/billing",
				},
			};
			mockRequestUrl.mockRejectedValueOnce(error);
			await expect(api.registerVault("Third Vault", "ghi789hash")).rejects.toBeInstanceOf(
				LimitExceededError,
			);
		});
	});

	// -------------------------------------------------------------------------
	// 402 standardization — see spec §4.6
	// All write paths returning 402 must surface a LimitExceededError carrying
	// the structured body (reason / limit_key / limit / current / upgrade_url)
	// so callers (toast handler, Sync Center) can route on `reason` without
	// re-parsing JSON.
	// -------------------------------------------------------------------------
	describe("402 LimitExceededError parsing", () => {
		const STANDARD_BODY = {
			error: "limit_exceeded",
			reason: "notes_cap_exceeded",
			limit_key: "notes_cap",
			limit: 10000,
			current: 10000,
			upgrade_url: "https://app.engram.page/settings/billing",
		};

		test("pushNote throws LimitExceededError carrying all fields", async () => {
			mockRequestUrl.mockRejectedValueOnce({ status: 402, json: STANDARD_BODY });
			try {
				await api.pushNote("Notes/Test.md", "# Hello", 1234567890);
				expect.unreachable("should have thrown");
			} catch (err) {
				expect(err).toBeInstanceOf(LimitExceededError);
				const limitErr = err as LimitExceededError;
				expect(limitErr.reason).toBe("notes_cap_exceeded");
				expect(limitErr.upgradeUrl).toBe("https://app.engram.page/settings/billing");
				expect(limitErr.limitKey).toBe("notes_cap");
				expect(limitErr.limit).toBe(10000);
				expect(limitErr.current).toBe(10000);
			}
		});

		test("falls back to `error` when the body carries no `reason`", async () => {
			// RequireApiWriteEnabled and EnforcePatCreation emit {"error": "..."}
			// with no reason key. Keying on `reason` alone sent both to the
			// generic "Limit reached" toast and left their copy unreachable.
			mockRequestUrl.mockRejectedValueOnce({
				status: 402,
				json: {
					error: "api_write_not_available",
					upgrade_url: "https://app.engram.page/settings/billing",
				},
			});
			try {
				await api.pushNote("Notes/Test.md", "# Hello", 1234567890);
				expect.unreachable("should have thrown");
			} catch (err) {
				expect((err as LimitExceededError).reason).toBe("api_write_not_available");
			}
		});

		test("`error: limit_exceeded` with no reason stays unknown, not the literal", async () => {
			// The standard envelope always pairs limit_exceeded with a reason.
			// If the reason is missing, "limit_exceeded" is the envelope name and
			// not a cause, so it must not become the toast key.
			mockRequestUrl.mockRejectedValueOnce({
				status: 402,
				json: { error: "limit_exceeded" },
			});
			try {
				await api.pushNote("Notes/Test.md", "# Hello", 1234567890);
				expect.unreachable("should have thrown");
			} catch (err) {
				expect((err as LimitExceededError).reason).toBe("unknown");
			}
		});

		test("pushAttachment throws LimitExceededError (file_too_large now 402)", async () => {
			// Backend standardization moved file_too_large from 413 → 402; the
			// plugin's 402 path is the new home for that case too.
			mockRequestUrl.mockRejectedValueOnce({
				status: 402,
				json: {
					error: "limit_exceeded",
					reason: "file_too_large",
					limit_key: "attachment_max_size_bytes",
					limit: 26214400,
					current: 52428800,
					upgrade_url: "https://app.engram.page/settings/billing",
				},
			});
			try {
				await api.pushAttachment("images/big.png", "aGVsbG8=", "image/png", 100);
				expect.unreachable("should have thrown");
			} catch (err) {
				expect(err).toBeInstanceOf(LimitExceededError);
				expect((err as LimitExceededError).reason).toBe("file_too_large");
			}
		});

		test("falls back to 'unknown' reason when body has no reason field", async () => {
			mockRequestUrl.mockRejectedValueOnce({ status: 402, json: {} });
			try {
				await api.pushNote("test.md", "x", 100);
				expect.unreachable("should have thrown");
			} catch (err) {
				expect(err).toBeInstanceOf(LimitExceededError);
				expect((err as LimitExceededError).reason).toBe("unknown");
				expect((err as LimitExceededError).upgradeUrl).toBeNull();
				expect((err as LimitExceededError).limitKey).toBeNull();
				expect((err as LimitExceededError).limit).toBeNull();
				expect((err as LimitExceededError).current).toBeNull();
			}
		});

		test("parses 402 body from text when json is unavailable", async () => {
			// Obsidian requestUrl may throw with `text` only on some platforms.
			mockRequestUrl.mockRejectedValueOnce({
				status: 402,
				text: JSON.stringify(STANDARD_BODY),
			});
			try {
				await api.pushNote("test.md", "x", 100);
				expect.unreachable("should have thrown");
			} catch (err) {
				expect(err).toBeInstanceOf(LimitExceededError);
				expect((err as LimitExceededError).reason).toBe("notes_cap_exceeded");
			}
		});

		test("non-402 errors flow through unchanged", async () => {
			mockRequestUrl.mockRejectedValueOnce({ status: 500 });
			await expect(api.pushNote("test.md", "x", 100)).rejects.not.toBeInstanceOf(
				LimitExceededError,
			);
		});
	});

	describe("getMe", () => {
		test("sends GET /me and returns user object", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { user: { id: "user-1", email: "test@example.com" } },
			} as any);
			const result = await api.getMe();
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("GET");
			expect(opts.url).toBe(`${TEST_API_BASE}/me`);
			expect(result).toEqual({ id: "user-1", email: "test@example.com" });
		});
	});

	describe("getBillingUsage", () => {
		test("a reply without usage carries its status: the server did answer", async () => {
			mockRequestUrl.mockResolvedValue({ status: 200, json: {} });
			const api = new EngramApi("https://engram.example.com", "k");
			await expect(api.getBillingUsage()).rejects.toMatchObject({ status: 200 });
		});

		// engram#3448: the full-account check needs the note count alone.
		test("asks for the notes alone when told to, and for everything by default", async () => {
			const notes = { used: 2, limit: 2 };
			mockRequestUrl.mockResolvedValue({
				status: 200,
				json: { tier: "free", usage: { notes } },
			} as any);
			const api = new EngramApi("https://engram.example.com", "k");

			await expect(api.getBillingUsage("notes")).resolves.toEqual({
				tier: "free",
				usage: { notes },
			});
			await api.getBillingUsage();

			const urls = mockRequestUrl.mock.calls.map((c) => (c[0] as any).url as string);
			expect(urls[0]).toEndWith("/billing/usage?fields=notes");
			expect(urls[1]).toEndWith("/billing/usage");
		});
	});

	describe("setLocale", () => {
		test("sends PATCH /me with the locale", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { user: { id: "u", email: "e" } },
			} as any);
			await api.setLocale("zh-TW");
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("PATCH");
			expect(opts.url).toBe(`${TEST_API_BASE}/me`);
			expect(JSON.parse(opts.body)).toEqual({ locale: "zh-TW" });
		});
	});

	describe("getMe locale", () => {
		test("passes the account locale through, null included", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { user: { id: "u", email: "e", locale: null } },
			} as any);
			expect((await api.getMe()).locale).toBeNull();
		});
	});

	describe("getLegalNotices", () => {
		test("reads legal_notices off GET /onboarding/status", async () => {
			const notice = { document: "privacy_policy", version: "2026-10-12" };
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { next_step: "done", legal_notices: [notice] },
			} as any);
			const result = await api.getLegalNotices();
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("GET");
			expect(opts.url).toBe(`${TEST_API_BASE}/onboarding/status`);
			expect(result).toEqual([notice] as any);
		});

		test("an older backend without the field means no notices", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { next_step: "done" },
			} as any);
			expect(await api.getLegalNotices()).toEqual([]);
		});
	});

	describe("pushAttachment", () => {
		test("sends POST /attachments with path, content_base64, mime_type, mtime", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "images/photo.png", status: "created" },
			} as any);
			const result = await api.pushAttachment(
				"images/photo.png",
				"aGVsbG8=",
				"image/png",
				1234567890,
			);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("POST");
			expect(opts.url).toBe(`${TEST_API_BASE}/attachments`);
			const body = JSON.parse(opts.body);
			expect(body.path).toBe("images/photo.png");
			expect(body.content_base64).toBe("aGVsbG8=");
			expect(body.mime_type).toBe("image/png");
			expect(body.mtime).toBe(1234567890);
			expect(result).toEqual({ path: "images/photo.png", status: "created" });
		});

		test("server without raw_attachment_upload gets base64 JSON even when bytes are given", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
			const bytes = new Uint8Array([104, 105]).buffer;
			await api.pushAttachment("a.png", "aGk=", "image/png", 5, bytes);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.url).toBe(`${TEST_API_BASE}/attachments`);
			expect(opts.headers["Content-Type"]).toBe("application/json");
			expect(JSON.parse(opts.body).content_base64).toBe("aGk=");
		});

		test("server with raw_attachment_upload gets the raw bytes and query metadata", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { attachment: {} } } as any);
			api.setRawAttachmentUpload(true);
			const bytes = new Uint8Array([0, 128, 255]).buffer;
			await api.pushAttachment("写真/café 😀 #1.png", "AIDA/w==", "image/png", 12.5, bytes);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("POST");
			expect(opts.headers["Content-Type"]).toBe("application/octet-stream");
			expect(opts.body).toBe(bytes);
			const url = new URL(opts.url);
			expect(`${url.origin}${url.pathname}`).toBe(`${TEST_API_BASE}/attachments`);
			expect(url.searchParams.get("path")).toBe("写真/café 😀 #1.png");
			expect(url.searchParams.get("mime_type")).toBe("image/png");
			expect(url.searchParams.get("mtime")).toBe("12.5");
		});

		test("raw-capable server still gets JSON when only base64 is at hand", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
			api.setRawAttachmentUpload(true);
			await api.pushAttachment("a.png", "aGk=", "image/png", 5);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.url).toBe(`${TEST_API_BASE}/attachments`);
			expect(JSON.parse(opts.body).content_base64).toBe("aGk=");
		});

		test("switching backends forgets raw support until the new one advertises it", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
			api.setRawAttachmentUpload(true);
			api.updateConfig("http://other:4000", TEST_KEY);
			await api.pushAttachment("a.png", "aGk=", "image/png", 5, new ArrayBuffer(2));
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.headers["Content-Type"]).toBe("application/json");
		});

		// Startup pushes before the join reply says what the server takes. A file
		// too big for base64 JSON would 413 and park for good, though raw may
		// arrive a second later. Hold it back with a retryable (status-less) error.
		test("too big for JSON before the server says what it takes: not sent, retryable", async () => {
			const big = new ArrayBuffer(9_000_000);
			const err = await api
				.pushAttachment("big.png", () => "x", "image/png", 5, big)
				.catch((e: unknown) => e);
			expect(err).toBeInstanceOf(Error);
			expect((err as { status?: number }).status).toBeUndefined();
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		test("server said no raw: a file too big for JSON is still sent (its 413 is real)", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
			api.setRawAttachmentUpload(false);
			await api.pushAttachment(
				"big.png",
				() => "x",
				"image/png",
				5,
				new ArrayBuffer(9_000_000),
			);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.headers["Content-Type"]).toBe("application/json");
		});

		test("switching backends forgets what the old one said: big files wait again", async () => {
			api.setRawAttachmentUpload(false);
			api.updateConfig("http://other:4000", TEST_KEY);
			const err = await api
				.pushAttachment("big.png", () => "x", "image/png", 5, new ArrayBuffer(9_000_000))
				.catch((e: unknown) => e);
			expect(err).toBeInstanceOf(Error);
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		// Rolling deploy / rollback: the socket advertised raw support but the
		// POST hit an older task, whose Plug.Parsers passes octet-stream unread.
		test("raw upload refused as missing content_base64 retries once as JSON and turns raw off", async () => {
			mockRequestUrl
				.mockRejectedValueOnce({
					status: 422,
					json: { error: "content_base64 is required" },
				})
				.mockResolvedValueOnce({
					status: 200,
					json: { attachment: { path: "a.png" } },
				} as any)
				.mockResolvedValueOnce({ status: 200, json: {} } as any);
			api.setRawAttachmentUpload(true);
			const bytes = new Uint8Array([104, 105]).buffer;
			const result = await api.pushAttachment("a.png", "aGk=", "image/png", 5, bytes);
			expect(result).toEqual({ attachment: { path: "a.png" } } as any);
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const retry = mockRequestUrl.mock.calls[1][0] as any;
			expect(retry.url).toBe(`${TEST_API_BASE}/attachments`);
			expect(retry.headers["Content-Type"]).toBe("application/json");
			expect(JSON.parse(retry.body).content_base64).toBe("aGk=");
			// The flag is cleared: the next upload goes straight to JSON.
			await api.pushAttachment("b.png", "aGk=", "image/png", 5, bytes);
			const next = mockRequestUrl.mock.calls[2][0] as any;
			expect(next.headers["Content-Type"]).toBe("application/json");
		});

		// 2026-10-19: one desktop fell back for the whole session and nothing
		// said why. The warn must carry the status and the body's `error`.
		describe("refusal warn names the cause", () => {
			const warnLine = async (err: unknown): Promise<string> => {
				const warn = spyOn(rlog(), "warn");
				try {
					mockRequestUrl
						.mockRejectedValueOnce(err)
						.mockResolvedValueOnce({ status: 200, json: {} } as any);
					api.setRawAttachmentUpload(true);
					await api.pushAttachment("a.png", "aGk=", "image/png", 5, new ArrayBuffer(2));
					const call = warn.mock.calls.find((c) =>
						String(c[1]).includes("Raw attachment upload"),
					);
					return String(call?.[1]);
				} finally {
					warn.mockRestore();
				}
			};

			test("status and error field", async () => {
				const line = await warnLine({
					status: 422,
					json: { error: "content_base64 is required" },
				});
				expect(line).toContain("status=422");
				expect(line).toContain("error=content_base64 is required");
			});

			test("an empty body says so", async () => {
				const line = await warnLine({ status: 415 });
				expect(line).toContain("status=415");
				expect(line).toContain("error=<no parseable body>");
			});

			test("an unparseable text body says so", async () => {
				const line = await warnLine({ status: 415, text: "<html>proxy</html>" });
				expect(line).toContain("error=<no parseable body>");
			});
		});

		test("raw upload answered by a generic 415 retries as JSON", async () => {
			mockRequestUrl
				.mockRejectedValueOnce({ status: 415, text: "Unsupported Media Type" })
				.mockResolvedValueOnce({ status: 200, json: {} } as any);
			api.setRawAttachmentUpload(true);
			await api.pushAttachment("a.png", "aGk=", "image/png", 5, new ArrayBuffer(2));
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			expect((mockRequestUrl.mock.calls[1][0] as any).headers["Content-Type"]).toBe(
				"application/json",
			);
		});

		// Plug.Parsers' own refusal of the content type, rendered by ErrorJSON:
		// the server provably cannot take raw, so stop sending it.
		test("the parser's Unsupported Media Type 415 retries as JSON and turns raw off", async () => {
			mockRequestUrl
				.mockRejectedValueOnce({
					status: 415,
					json: { errors: { detail: "Unsupported Media Type" } },
				})
				.mockResolvedValue({ status: 200, json: {} } as any);
			api.setRawAttachmentUpload(true);
			await api.pushAttachment("a.png", "aGk=", "image/png", 5, new ArrayBuffer(2));
			await api.pushAttachment("b.png", "aGk=", "image/png", 5, new ArrayBuffer(2));
			expect(mockRequestUrl).toHaveBeenCalledTimes(3);
			expect((mockRequestUrl.mock.calls[2][0] as any).headers["Content-Type"]).toBe(
				"application/json",
			);
		});

		// 2026-10-19: a 415 nobody could read turned raw off for the session, and
		// every file over ~8 MB then 413'd as JSON. An unexplained 415 says nothing
		// about the server, so only this upload is retried as JSON.
		for (const [label, err] of [
			["no body", { status: 415 }],
			["an unparseable body", { status: 415, text: "<html>proxy</html>" }],
			["an unknown error code", { status: 415, json: { error: "something_else" } }],
		] as const) {
			test(`a 415 with ${label} retries this upload as JSON but keeps raw on`, async () => {
				mockRequestUrl
					.mockRejectedValueOnce(err)
					.mockResolvedValue({ status: 200, json: {} } as any);
				api.setRawAttachmentUpload(true);
				await api.pushAttachment("a.png", "aGk=", "image/png", 5, new ArrayBuffer(2));
				expect((mockRequestUrl.mock.calls[1][0] as any).headers["Content-Type"]).toBe(
					"application/json",
				);
				await api.pushAttachment("b.png", "aGk=", "image/png", 5, new ArrayBuffer(2));
				expect((mockRequestUrl.mock.calls[2][0] as any).headers["Content-Type"]).toBe(
					"application/octet-stream",
				);
			});
		}

		// base64 inflates 4/3: a file over ~8.2 MB cannot fit the backend's 11 MB
		// JSON body cap, so a JSON retry is a guaranteed 413 after a long upload.
		describe("file too large for the JSON body", () => {
			const big = new ArrayBuffer(8_300_000);

			test("an unexplained 415 is rethrown without a JSON retry", async () => {
				const err = { status: 415 };
				mockRequestUrl.mockRejectedValueOnce(err);
				api.setRawAttachmentUpload(true);
				const b64 = mock(() => "x");
				await expect(api.pushAttachment("a.png", b64, "image/png", 5, big)).rejects.toBe(
					err,
				);
				expect(mockRequestUrl).toHaveBeenCalledTimes(1);
				expect(b64).not.toHaveBeenCalled();
			});

			test("an old backend's 422 still turns raw off but is not retried as JSON", async () => {
				const err = { status: 422, json: { error: "content_base64 is required" } };
				mockRequestUrl
					.mockRejectedValueOnce(err)
					.mockResolvedValue({ status: 200, json: {} } as any);
				api.setRawAttachmentUpload(true);
				await expect(api.pushAttachment("a.png", "x", "image/png", 5, big)).rejects.toBe(
					err,
				);
				expect(mockRequestUrl).toHaveBeenCalledTimes(1);
				await api.pushAttachment("b.png", "aGk=", "image/png", 5, new ArrayBuffer(2));
				expect((mockRequestUrl.mock.calls[1][0] as any).headers["Content-Type"]).toBe(
					"application/json",
				);
			});

			test("a file that fits is still retried as JSON", async () => {
				mockRequestUrl
					.mockRejectedValueOnce({ status: 415 })
					.mockResolvedValueOnce({ status: 200, json: {} } as any);
				api.setRawAttachmentUpload(true);
				await api.pushAttachment("a.png", "x", "image/png", 5, new ArrayBuffer(8_000_000));
				expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			});
		});

		test("a 415 refusing the MIME type is not retried", async () => {
			const err = { status: 415, json: { error: "mime_not_allowed", mime_type: "x/y" } };
			mockRequestUrl.mockRejectedValueOnce(err);
			api.setRawAttachmentUpload(true);
			await expect(
				api.pushAttachment("a.png", "aGk=", "image/png", 5, new ArrayBuffer(2)),
			).rejects.toBe(err);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});

		test("any other 422 on a raw upload is not retried", async () => {
			const err = { status: 422, json: { error: "invalid path" } };
			mockRequestUrl.mockRejectedValueOnce(err);
			api.setRawAttachmentUpload(true);
			await expect(
				api.pushAttachment("../a.png", "aGk=", "image/png", 5, new ArrayBuffer(2)),
			).rejects.toBe(err);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});

		test("a JSON upload's missing-content 422 is not retried", async () => {
			const err = { status: 422, json: { error: "content_base64 is required" } };
			mockRequestUrl.mockRejectedValueOnce(err);
			await expect(
				api.pushAttachment("a.png", "", "image/png", 5, new ArrayBuffer(0)),
			).rejects.toBe(err);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});

		// #555: the base64 is only built when the JSON body needs it.
		describe("lazy base64 thunk", () => {
			const bytes = new Uint8Array([104, 105]).buffer;

			test("raw upload never calls it", async () => {
				mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
				api.setRawAttachmentUpload(true);
				const b64 = mock(() => "aGk=");
				await api.pushAttachment("a.png", b64, "image/png", 5, bytes);
				expect(b64).not.toHaveBeenCalled();
				expect((mockRequestUrl.mock.calls[0][0] as any).body).toBe(bytes);
			});

			test("JSON upload calls it once and sends its result", async () => {
				mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
				const b64 = mock(() => "aGk=");
				await api.pushAttachment("a.png", b64, "image/png", 5, bytes);
				expect(b64).toHaveBeenCalledTimes(1);
				expect(
					JSON.parse((mockRequestUrl.mock.calls[0][0] as any).body).content_base64,
				).toBe("aGk=");
			});

			test("raw->JSON fallback calls it once, only after the refusal", async () => {
				const b64 = mock(() => "aGk=");
				mockRequestUrl
					.mockImplementationOnce(async () => {
						expect(b64).not.toHaveBeenCalled();
						throw { status: 422, json: { error: "content_base64 is required" } };
					})
					.mockResolvedValueOnce({ status: 200, json: {} } as any);
				api.setRawAttachmentUpload(true);
				await api.pushAttachment("a.png", b64, "image/png", 5, bytes);
				expect(b64).toHaveBeenCalledTimes(1);
				expect(
					JSON.parse((mockRequestUrl.mock.calls[1][0] as any).body).content_base64,
				).toBe("aGk=");
			});
		});

		test("an empty file goes raw as a zero-length body", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
			api.setRawAttachmentUpload(true);
			const empty = new ArrayBuffer(0);
			await api.pushAttachment("e.png", "", "image/png", 1, empty);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.headers["Content-Type"]).toBe("application/octet-stream");
			expect(opts.body).toBe(empty);
		});
	});

	describe("getAttachment", () => {
		test("sends GET /attachments/{encoded_path}", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "images/my photo.png", content_base64: "aGVsbG8=" },
			} as any);
			const result = await api.getAttachment("images/my photo.png");
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("GET");
			expect(opts.url).toContain("images/my%20photo.png");
			expect(opts.url).not.toContain("%2F");
			expect(result).toEqual({ path: "images/my photo.png", content_base64: "aGVsbG8=" });
		});
	});

	describe("getAttachment raw download", () => {
		const BYTES = new Uint8Array([0, 1, 127, 128, 254, 255, 34, 92]).buffer;
		const B64 = arrayBufferToBase64(BYTES);
		function rawResp(headers: Record<string, string>, body = BYTES) {
			return {
				status: 200,
				headers,
				arrayBuffer: body,
				get json(): never {
					throw new Error("raw body is not JSON");
				},
			} as any;
		}

		test("server without raw_attachment_download gets the JSON request", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "a.png", content_base64: B64 },
			} as any);
			const r = await api.getAttachment("a.png");
			expect((mockRequestUrl.mock.calls[0][0] as any).url).toBe(
				`${TEST_API_BASE}/attachments/a.png`,
			);
			expect(r.content_base64).toBe(B64);
			expect(r.bytes).toBeUndefined();
		});

		test("raw download returns the bytes, the identical base64, and header metadata", async () => {
			// Header-name case differs by platform (desktop lower-cases, mobile
			// may not); the lookup must not care.
			mockRequestUrl.mockResolvedValueOnce(
				rawResp({
					"X-Engram-Content-Hash": "h1",
					"x-engram-mime-type": "image/png",
					"X-Engram-Mtime": "1709234567.125",
					"x-engram-updated-at": "2026-10-06T00:00:00Z",
				}),
			);
			api.setRawAttachmentDownload(true);
			const r = await api.getAttachment("写真/café #1.png");
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("GET");
			expect(opts.url).toBe(
				`${TEST_API_BASE}/attachments/${encodeURIComponent("写真")}/${encodeURIComponent("café #1.png")}?raw=1`,
			);
			expect(r.bytes).toBe(BYTES);
			// No base64 is materialised on the raw path; the caller hashes the
			// bytes with fnv1aBase64 (pinned equal to fnv1a(base64) elsewhere).
			expect(r.content_base64).toBeUndefined();
			expect(arrayBufferToBase64(r.bytes as ArrayBuffer)).toBe(B64);
			expect(r.content_hash).toBe("h1");
			expect(r.mime_type).toBe("image/png");
			expect(r.mtime).toBe(1709234567.125);
			expect(r.updated_at).toBe("2026-10-06T00:00:00Z");
			expect(r.path).toBe("写真/café #1.png");
			expect(r.size_bytes).toBe(8);
		});

		test("an empty attachment downloads raw as zero bytes", async () => {
			mockRequestUrl.mockResolvedValueOnce(
				rawResp({ "x-engram-updated-at": "2026-10-06T00:00:00Z" }, new ArrayBuffer(0)),
			);
			api.setRawAttachmentDownload(true);
			const r = await api.getAttachment("e.png");
			expect(r.bytes?.byteLength).toBe(0);
			expect(r.size_bytes).toBe(0);
			expect(r.content_hash).toBeUndefined();
		});

		// Rolling deploy / rollback: the socket advertised raw download but the
		// GET hit an older task, which serves ?raw=1 bytes without the metadata.
		test("raw bytes without metadata headers fall back to JSON once and turn raw off", async () => {
			mockRequestUrl
				.mockResolvedValueOnce(rawResp({ "content-type": "image/png" }))
				.mockResolvedValueOnce({
					status: 200,
					json: { path: "a.png", content_base64: B64, content_hash: "h2" },
				} as any)
				.mockResolvedValueOnce({
					status: 200,
					json: { path: "b.png", content_base64: B64 },
				} as any);
			api.setRawAttachmentDownload(true);
			const r = await api.getAttachment("a.png");
			expect(r).toEqual({ path: "a.png", content_base64: B64, content_hash: "h2" } as any);
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			expect((mockRequestUrl.mock.calls[1][0] as any).url).toBe(
				`${TEST_API_BASE}/attachments/a.png`,
			);
			await api.getAttachment("b.png");
			expect((mockRequestUrl.mock.calls[2][0] as any).url).toBe(
				`${TEST_API_BASE}/attachments/b.png`,
			);
		});

		// A backend from before raw download ignores ?raw=1 and answers with the
		// JSON body, which already holds everything: no second GET.
		test("a JSON answer to ?raw=1 is used as-is and turns raw off", async () => {
			const body = {
				path: "a.png",
				content_base64: B64,
				content_hash: "h3",
				mime_type: "image/png",
			};
			mockRequestUrl
				.mockResolvedValueOnce({
					status: 200,
					headers: { "Content-Type": "application/json; charset=utf-8" },
					json: body,
				} as any)
				.mockResolvedValueOnce({ status: 200, json: { path: "b.png" } } as any);
			api.setRawAttachmentDownload(true);
			expect(await api.getAttachment("a.png")).toEqual(body as any);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
			await api.getAttachment("b.png");
			expect((mockRequestUrl.mock.calls[1][0] as any).url).not.toContain("raw=1");
		});

		test("a raw-download error is not retried as JSON", async () => {
			const err = { status: 404, json: { error: "attachment not found" } };
			mockRequestUrl.mockRejectedValueOnce(err);
			api.setRawAttachmentDownload(true);
			await expect(api.getAttachment("gone.png")).rejects.toBe(err);
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});

		test("switching backends forgets raw download until the new one advertises it", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { path: "a.png", content_base64: B64 },
			} as any);
			api.setRawAttachmentDownload(true);
			api.updateConfig("http://other:4000", TEST_KEY);
			await api.getAttachment("a.png");
			expect((mockRequestUrl.mock.calls[0][0] as any).url).not.toContain("raw=1");
		});

		// saveSettings calls updateConfig on every write (e.g. an OAuth refresh-token
		// rotation) but reuses the live socket, so no join reply re-enables raw.
		test("a settings save on the same backend keeps raw transfers on", async () => {
			mockRequestUrl
				.mockResolvedValueOnce(rawResp({ "x-engram-updated-at": "2026-10-06T00:00:00Z" }))
				.mockResolvedValueOnce({ status: 200, json: { path: "a.png" } } as any);
			api.setRawAttachmentDownload(true);
			api.setRawAttachmentUpload(true);
			api.updateConfig(`${TEST_SERVER}/`, "rotated-key");
			await api.getAttachment("a.png");
			expect((mockRequestUrl.mock.calls[0][0] as any).url).toContain("raw=1");
			await api.pushAttachment("a.png", B64, "image/png", 1, BYTES);
			expect((mockRequestUrl.mock.calls[1][0] as any).url).toContain("/attachments?");
		});
	});

	describe("matchAttachmentDigests", () => {
		const item = (path: string) => ({ path, plaintext_digest: "ab".repeat(32) });

		test("sends nothing until the backend advertises the endpoint", async () => {
			expect((await api.matchAttachmentDigests([item("a.png")])).size).toBe(0);
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		test("POSTs the pairs and maps the matches to their server hashes", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { matches: [{ path: "a.png", content_hash: "h1" }] },
			} as any);
			api.setAttachmentHashMatch(true);

			const out = await api.matchAttachmentDigests([item("a.png"), item("b.png")]);

			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("POST");
			expect(opts.url).toContain("/attachments/hash-match");
			expect(JSON.parse(opts.body)).toEqual({ items: [item("a.png"), item("b.png")] });
			expect([...out]).toEqual([["a.png", "h1"]]);
		});

		test("splits a batch over the server cap into capped requests", async () => {
			mockRequestUrl.mockResolvedValue({ status: 200, json: { matches: [] } } as any);
			api.setAttachmentHashMatch(true);

			await api.matchAttachmentDigests(
				Array.from({ length: 1001 }, (_, i) => item(`${i}.png`)),
			);

			const sizes = mockRequestUrl.mock.calls.map(
				(c) => JSON.parse((c[0] as any).body).items.length,
			);
			expect(sizes).toEqual([500, 500, 1]);
		});
	});

	describe("deleteAttachment", () => {
		test("sends POST /attachments/batch-delete with the path and an idempotency key", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { deleted: 1 } } as any);
			api.setAttachmentBatchDelete(true);
			await api.deleteAttachment("images/photo.png");
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("POST");
			expect(opts.url).toContain("/attachments/batch-delete");
			expect(JSON.parse(opts.body)).toEqual({ paths: ["images/photo.png"] });
			expect(opts.headers["X-Idempotency-Key"]).toMatch(/^[0-9a-f-]{36}$/);
		});

		// Incident 2026-10-31: 407 single DELETEs in ~1 min starved the server.
		// Fails without the fix (407 requests); passes with it (<= 3 sequential).
		test("a burst of 407 deletes becomes <= 3 requests, one in flight at a time", async () => {
			let inFlight = 0;
			let maxInFlight = 0;
			mockRequestUrl.mockImplementation((async () => {
				maxInFlight = Math.max(maxInFlight, ++inFlight);
				await new Promise((r) => setTimeout(r, 1));
				inFlight--;
				return { status: 200, json: { deleted: 1 } };
			}) as any);
			api.setAttachmentBatchDelete(true);
			const paths = Array.from({ length: 407 }, (_, i) => `img/${i}.jpg`);
			await Promise.all(paths.map((p) => api.deleteAttachment(p)));
			expect(mockRequestUrl.mock.calls.length).toBeLessThanOrEqual(3);
			expect(maxInFlight).toBe(1);
			const sent = mockRequestUrl.mock.calls.flatMap(
				(c) => JSON.parse((c[0] as any).body).paths,
			);
			expect(sent.sort()).toEqual([...paths].sort());
		});

		// Delta review M1: until the server advertises that its batch broadcast
		// carries the device id, a batch would lose own-echo suppression. The
		// fallback is single DELETEs (they always carried it), still serial.
		test("without the server capability, deletes go out as single DELETEs, one at a time", async () => {
			let inFlight = 0;
			let maxInFlight = 0;
			mockRequestUrl.mockImplementation((async () => {
				maxInFlight = Math.max(maxInFlight, ++inFlight);
				await new Promise((r) => setTimeout(r, 1));
				inFlight--;
				return { status: 200, json: {} };
			}) as any);
			await Promise.all(
				Array.from({ length: 20 }, (_, i) => api.deleteAttachment(`img/${i}.jpg`)),
			);
			const methods = mockRequestUrl.mock.calls.map((c) => (c[0] as any).method);
			expect(methods).toEqual(Array(20).fill("DELETE"));
			expect(maxInFlight).toBe(1);
		});

		test("the capability turns off when the backend changes", async () => {
			mockRequestUrl.mockResolvedValue({ status: 200, json: {} } as any);
			api.setAttachmentBatchDelete(true);
			api.updateConfig("https://other.example", "k");
			await api.deleteAttachment("a.png");
			expect((mockRequestUrl.mock.calls[0][0] as any).method).toBe("DELETE");
		});

		// Review H1: the vault was read at send time, so a switch inside the
		// window sent vault A's delete into vault B. Fails on 8fbaca0.
		test("a vault switch inside the window never sends the delete into the new vault", async () => {
			mockRequestUrl.mockResolvedValue({ status: 200, json: { deleted: 1 } } as any);
			api.setVaultId("vault-A");
			const p = api.deleteAttachment("img/a.png");
			api.setVaultId("vault-B");
			await api.flushAttachmentDeletes();
			await expect(p).rejects.toThrow(/Vault switched/);
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		test("the batch request names the vault the delete was made in", async () => {
			mockRequestUrl.mockResolvedValue({ status: 200, json: { deleted: 1 } } as any);
			api.setAttachmentBatchDelete(true);
			api.setVaultId("vault-A");
			await api.deleteAttachment("img/a.png");
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.headers["X-Vault-ID"]).toBe("vault-A");
		});

		// Review H3: only deletes still in the window were awaited; one already
		// in flight raced the re-upload of the same path. Fails on 8fbaca0.
		test("pushAttachment waits for an IN-FLIGHT delete of the same path", async () => {
			let release!: () => void;
			mockRequestUrl.mockImplementationOnce(
				() =>
					new Promise((r) => {
						release = () => r({ status: 200, json: { deleted: 1 } } as any);
					}) as any,
			);
			mockRequestUrl.mockResolvedValue({ status: 200, json: { attachment: {} } } as any);
			const del = api.deleteAttachment("img/x.png");
			void api.flushAttachmentDeletes();
			await new Promise((r) => setTimeout(r, 0));
			expect(mockRequestUrl.mock.calls).toHaveLength(1); // delete in flight
			const up = api.pushAttachment("img/x.png", "AAAA", "image/png", 1);
			await new Promise((r) => setTimeout(r, 5));
			expect(mockRequestUrl.mock.calls).toHaveLength(1); // upload held
			release();
			await del;
			await up;
			expect((mockRequestUrl.mock.calls[1][0] as any).url).not.toContain("batch-delete");
		});

		test("a failed chunk rejects its callers", async () => {
			mockRequestUrl.mockRejectedValue({ status: 500 });
			await expect(api.deleteAttachment("a.png")).rejects.toBeDefined();
		});
	});

	describe("pushLogs", () => {
		test("sends POST /logs with entries array", async () => {
			mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
			const entries = [
				{
					ts: "2026-04-12T10:00:00Z",
					level: "info",
					category: "push",
					message: "pushed test.md",
					plugin_version: "0.3.6",
					platform: "desktop",
				},
			];
			await api.pushLogs(entries);
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.method).toBe("POST");
			expect(opts.url).toBe(`${TEST_API_BASE}/logs`);
			const body = JSON.parse(opts.body);
			expect(body.logs).toEqual(entries);
		});

		test("(d) a failed log push never logs into the remote log (no self-feeding)", async () => {
			const warn = spyOn(rlog(), "warn");
			try {
				mockRequestUrl.mockResolvedValueOnce({ status: 500, text: "boom" } as any);
				await expect(api.pushLogs([])).rejects.toMatchObject({ status: 500 });
				mockRequestUrl.mockRejectedValueOnce(new Error("net::ERR_INTERNET_DISCONNECTED"));
				await expect(api.pushLogs([])).rejects.toThrow();
				expect(warn).not.toHaveBeenCalled();
			} finally {
				warn.mockRestore();
			}
		});

		test("returns the server's reply so the logger can honor throttled / remote_log", async () => {
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { throttled: true, retry_after_ms: 5000, remote_log: "off" },
			} as any);
			expect(await api.pushLogs([])).toEqual({
				throttled: true,
				retry_after_ms: 5000,
				remote_log: "off",
			});
		});
	});

	describe("auth provider integration", () => {
		test("setAuthProvider stores the provider", () => {
			const provider: AuthProvider = {
				getToken: mock(() => Promise.resolve("oauth-token")),
				getVaultId: mock(() => "99"),
				isAuthenticated: mock(() => true),
				signOut: mock(() => {}),
			};
			api.setAuthProvider(provider);
			expect(api.getActiveVaultId()).toBe("99");
		});

		test("getActiveVaultId returns provider.getVaultId when provider set", () => {
			const provider: AuthProvider = {
				getToken: mock(() => Promise.resolve("t")),
				getVaultId: mock(() => "77"),
				isAuthenticated: mock(() => true),
				signOut: mock(() => {}),
			};
			api.setAuthProvider(provider);
			expect(api.getActiveVaultId()).toBe("77");
		});

		test("getActiveVaultId returns this.vaultId when no provider", () => {
			api.setVaultId("42");
			expect(api.getActiveVaultId()).toBe("42");
		});

		test("request uses provider.getToken in Authorization header", async () => {
			const provider: AuthProvider = {
				getToken: mock(() => Promise.resolve("oauth-token-123")),
				getVaultId: mock(() => null),
				isAuthenticated: mock(() => true),
				signOut: mock(() => {}),
			};
			api.setAuthProvider(provider);
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { user: { id: "user-1", email: "test@example.com" } },
			} as any);
			await api.getMe();
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.headers.Authorization).toBe("Bearer oauth-token-123");
		});

		test("request falls back to apiKey when no authProvider", async () => {
			// No provider set — should use the constructor apiKey
			mockRequestUrl.mockResolvedValueOnce({
				status: 200,
				json: { user: { id: "user-1", email: "test@example.com" } },
			} as any);
			await api.getMe();
			const opts = mockRequestUrl.mock.calls[0][0] as any;
			expect(opts.headers.Authorization).toBe(`Bearer ${TEST_KEY}`);
		});

		// An empty credential produces `Authorization: Bearer ` — the HTTP layer
		// strips the trailing space, so the server sees a bare `Bearer` and logs
		// reason=no_auth. An unlinked install used to loop those forever (prod
		// 2026-07-26: 890 no_auth 401s/24h from 3 installs, tripping the
		// auth-failure-burst alert). Never spend a request we know is a 401.
		test("request refuses to send when the api key is empty", async () => {
			const unauthed = new EngramApi(TEST_SERVER, "");
			await expect(unauthed.getMe()).rejects.toThrow(/not authenticated/i);
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		test("request refuses to send when the provider yields an empty token", async () => {
			const provider: AuthProvider = {
				getToken: mock(() => Promise.resolve("")),
				getVaultId: mock(() => null),
				isAuthenticated: mock(() => false),
				signOut: mock(() => {}),
			};
			api.setAuthProvider(provider);
			await expect(api.getMe()).rejects.toThrow(/not authenticated/i);
			expect(mockRequestUrl).not.toHaveBeenCalled();
		});

		test("beacon drops spans instead of posting them unauthenticated", () => {
			const calls: any[] = [];
			(global as any).fetch = (url: string, opts: unknown) => {
				calls.push({ url, opts });
				return Promise.resolve();
			};
			const unauthed = new EngramApi(TEST_SERVER, "");
			unauthed.setTracingEnabled(true);
			unauthed.beacon.enqueue({
				trace_id: "1".repeat(32),
				parent_span_id: "2".repeat(16),
				name: "obsidian.push",
				start_us: 1,
				end_us: 2,
				attributes: {},
			});
			unauthed.beacon.flush();
			expect(calls).toHaveLength(0);
		});

		test("on 401, invalidates access token and retries once with refreshed token", async () => {
			let callCount = 0;
			const invalidate = mock(() => {});
			const provider: AuthProvider = {
				getToken: mock(() => Promise.resolve(`token-${++callCount}`)),
				getVaultId: mock(() => null),
				isAuthenticated: mock(() => true),
				signOut: mock(() => {}),
				invalidateAccessToken: invalidate,
			};
			api.setAuthProvider(provider);

			mockRequestUrl.mockRejectedValueOnce({ status: 401 }).mockResolvedValueOnce({
				status: 200,
				json: { user: { id: "user-1", email: "test@example.com" } },
			} as any);

			const result = await api.getMe();
			expect(result.id).toBe("user-1");
			expect(invalidate).toHaveBeenCalledTimes(1);
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			const firstAuth = (mockRequestUrl.mock.calls[0][0] as any).headers.Authorization;
			const secondAuth = (mockRequestUrl.mock.calls[1][0] as any).headers.Authorization;
			expect(firstAuth).toBe("Bearer token-1");
			expect(secondAuth).toBe("Bearer token-2");
		});

		test("does not retry on 401 if provider has no invalidateAccessToken (e.g. API key)", async () => {
			const provider: AuthProvider = {
				getToken: mock(() => Promise.resolve("static-key")),
				getVaultId: mock(() => null),
				isAuthenticated: mock(() => true),
				signOut: mock(() => {}),
			};
			api.setAuthProvider(provider);

			mockRequestUrl.mockRejectedValueOnce({ status: 401 });

			await expect(api.getMe()).rejects.toMatchObject({ status: 401 });
			expect(mockRequestUrl).toHaveBeenCalledTimes(1);
		});

		test("does not infinite-loop if 401 persists after refresh", async () => {
			const invalidate = mock(() => {});
			const provider: AuthProvider = {
				getToken: mock(() => Promise.resolve("t")),
				getVaultId: mock(() => null),
				isAuthenticated: mock(() => true),
				signOut: mock(() => {}),
				invalidateAccessToken: invalidate,
			};
			api.setAuthProvider(provider);

			mockRequestUrl
				.mockRejectedValueOnce({ status: 401 })
				.mockRejectedValueOnce({ status: 401 });

			await expect(api.getMe()).rejects.toMatchObject({ status: 401 });
			expect(mockRequestUrl).toHaveBeenCalledTimes(2);
			expect(invalidate).toHaveBeenCalledTimes(1);
		});
	});
});

// ---------------------------------------------------------------------------
// Path-in-URL encoding — must preserve slashes. Phoenix's Plug.Static rejects
// %2F-encoded slashes with a 400 (Plug.Static.InvalidPathError) before auth,
// so attachments/notes in subfolders could never be fetched or deleted.
// ---------------------------------------------------------------------------

describe("path encoding for by-path URL methods", () => {
	function api(): EngramApi {
		return new EngramApi("http://host", "key");
	}
	function lastUrl(): string {
		const calls = mockRequestUrl.mock.calls;
		return (calls[calls.length - 1]![0] as { url: string }).url;
	}

	test("getAttachment keeps real slashes and encodes segment chars", async () => {
		mockRequestUrl.mockResolvedValue({ status: 200, json: {} });
		await api().getAttachment("Legal/Formation/a b.pdf");
		const url = lastUrl();
		expect(url).toContain("/attachments/Legal/Formation/a%20b.pdf");
		expect(url).not.toContain("%2F");
	});

	test("deleteAttachment keeps real slashes", async () => {
		mockRequestUrl.mockResolvedValue({ status: 200, json: {} });
		await api().deleteAttachment("Legal/Formation/x.pdf");
		expect(lastUrl()).toContain("/attachments/Legal/Formation/x.pdf");
		expect(lastUrl()).not.toContain("%2F");
	});

	test("deleteNote keeps real slashes", async () => {
		mockRequestUrl.mockResolvedValue({ status: 200, json: {} });
		await api().deleteNote("Notes/Sub/Deep.md");
		expect(lastUrl()).toContain("/notes/Notes/Sub/Deep.md");
		expect(lastUrl()).not.toContain("%2F");
	});
});

// ---------------------------------------------------------------------------
// Request timeout (issue #244 — a wedged requestUrl on a half-open connection
// hung forever, holding `pulling`/push slots and stalling sync both ways)
// ---------------------------------------------------------------------------

describe("request timeout", () => {
	const never = () => new Promise<never>(() => {});

	function timedApi(): EngramApi {
		const api = new EngramApi("http://host", "key");
		api.requestTimeoutMs = 20;
		api.attachmentTimeoutMs = 300;
		return api;
	}

	test("a request that never settles rejects with RequestTimeoutError", async () => {
		mockRequestUrl.mockImplementation(never);
		const start = Date.now();
		await expect(timedApi().getMe()).rejects.toThrow(RequestTimeoutError);
		// Bound the wait: the reject must come from the 20ms timer, not a fluke.
		await Bun.sleep(30);
		expect(Date.now() - start).toBeLessThan(500);
	});

	test("attachment paths use the longer attachment timeout", async () => {
		mockRequestUrl.mockImplementation(never);
		const api = timedApi();
		let settledAt: number | null = null;
		const p = api.pushAttachment("a.png", "AAAA", "image/png", 1).catch(() => {
			settledAt = Date.now();
		});
		const start = Date.now();
		// Probe well past the 20ms note timeout but far short of the 300ms
		// attachment timer — wide margins so CI-runner jitter can't invert
		// the ordering (review finding on the original 30ms/40ms pair).
		await Bun.sleep(80);
		expect(settledAt).toBeNull(); // still pending past the note timeout
		await p;
		expect(settledAt).not.toBeNull();
		expect((settledAt ?? 0) - start).toBeGreaterThanOrEqual(150);
	});

	test("a fast response is unaffected", async () => {
		mockRequestUrl.mockResolvedValue({ status: 200, json: { user: { id: "u", email: "e" } } });
		const user = await timedApi().getMe();
		expect(user.id).toBe("u");
	});

	test("health() is also bounded", async () => {
		mockRequestUrl.mockImplementation(never);
		const api = timedApi();
		const healthy = await api.health();
		expect(healthy).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Wedge detector (issue #244 follow-up): on channel disconnect, a fresh
// /health probe that answers while older in-flight requests still hang proves
// the CONNECTION is wedged (half-open after a drain), not the server — fail
// those requests now instead of waiting out the full deadline.
// ---------------------------------------------------------------------------

describe("failWedgedRequests", () => {
	const never = () => new Promise<never>(() => {});

	function api(): EngramApi {
		const a = new EngramApi("http://host", "key");
		a.requestTimeoutMs = 5_000; // far away — early rejection must come from the probe
		return a;
	}

	test("rejects stale in-flight requests when the health probe answers", async () => {
		mockRequestUrl.mockImplementation((opts: { url: string }) =>
			opts.url.includes("/health") ? Promise.resolve({ status: 200 }) : never(),
		);
		const a = api();
		const pending = a.getMe();
		const settled = pending.catch((e) => e);
		await Bun.sleep(1); // let sendRequest pass its async preamble and register
		const failed = await a.failWedgedRequests(0);
		expect(failed).toBe(1);
		expect(await settled).toBeInstanceOf(RequestTimeoutError);
	});

	test("leaves requests alone when the server is unreachable (real outage)", async () => {
		mockRequestUrl.mockImplementation((opts: { url: string }) =>
			opts.url.includes("/health") ? Promise.reject(new Error("down")) : never(),
		);
		const a = api();
		let settled = false;
		a.getMe().catch(() => {
			settled = true;
		});
		const failed = await a.failWedgedRequests(0);
		expect(failed).toBe(0);
		await Bun.sleep(10);
		expect(settled).toBe(false);
	});

	test("leaves young requests alone", async () => {
		mockRequestUrl.mockImplementation((opts: { url: string }) =>
			opts.url.includes("/health") ? Promise.resolve({ status: 200 }) : never(),
		);
		const a = api();
		let settled = false;
		a.getMe().catch(() => {
			settled = true;
		});
		const failed = await a.failWedgedRequests(60_000);
		expect(failed).toBe(0);
		await Bun.sleep(10);
		expect(settled).toBe(false);
	});
});

describe("attachment deadline scope", () => {
	test("attachment metadata (DELETE) uses the note deadline, not the transfer one", async () => {
		mockRequestUrl.mockImplementation(() => new Promise<never>(() => {}));
		const a = new EngramApi("http://host", "key");
		a.requestTimeoutMs = 20;
		a.attachmentTimeoutMs = 100_000;
		const start = Date.now();
		await expect(a.deleteAttachment("x.png")).rejects.toThrow(RequestTimeoutError);
		expect(Date.now() - start).toBeLessThan(5_000);
	});
});

// ---------------------------------------------------------------------------
// Review-wave fixes (2026-07-15): wedge-probe shielding, single-flight,
// exact /attachments/changes endpoint match, bulk deadline tier.
// ---------------------------------------------------------------------------

describe("wedge probe shielding + single-flight", () => {
	const never = () => new Promise<never>(() => {});

	test("a slow attachment transfer is never wedge-aborted", async () => {
		mockRequestUrl.mockImplementation((opts: { url: string }) =>
			opts.url.includes("/health") ? Promise.resolve({ status: 200 }) : never(),
		);
		const a = new EngramApi("http://host", "key");
		let settled = false;
		a.pushAttachment("big.png", "AAAA", "image/png", 1).catch(() => {
			settled = true;
		});
		await Bun.sleep(1);
		const failed = await a.failWedgedRequests(0);
		expect(failed).toBe(0);
		await Bun.sleep(10);
		expect(settled).toBe(false);
	});

	test("concurrent probes are single-flight (no double abandon/count)", async () => {
		let healthResolve: (v: unknown) => void = () => {};
		mockRequestUrl.mockImplementation((opts: { url: string }) =>
			opts.url.includes("/health")
				? new Promise((r) => {
						healthResolve = r;
					})
				: never(),
		);
		const a = new EngramApi("http://host", "key");
		const settled = a.getMe().catch((e) => e);
		await Bun.sleep(1);
		const p1 = a.failWedgedRequests(0);
		const p2 = a.failWedgedRequests(0); // in-flight → immediate 0
		healthResolve({ status: 200 });
		expect(await p2).toBe(0);
		expect(await p1).toBe(1);
		expect(await settled).toBeInstanceOf(RequestTimeoutError);
	});
});

// "Pull all" tells a large file on its way from a hang by this counter (#934).
describe("transferSteps", () => {
	const storage = (a: EngramApi) =>
		(a as any).storageFetch({ url: "https://s3.example/x", method: "GET", headers: {} });

	test("counts each finished storage request and attachment transfer, failed ones too", async () => {
		const a = new EngramApi("http://host", "key");
		a.attachmentTimeoutMs = 20;
		mockRequestUrl.mockResolvedValue({ status: 200, arrayBuffer: new ArrayBuffer(1) } as any);
		await storage(a);
		expect(a.transferSteps).toBe(1);
		mockRequestUrl.mockImplementation(() => new Promise<never>(() => {}));
		await expect(storage(a)).rejects.toThrow("Storage GET failed");
		expect(a.transferSteps).toBe(2);
		await expect(a.getAttachment("x.png")).rejects.toThrow();
		expect(a.transferSteps).toBeGreaterThan(2);
	});

	test("does not move while a transfer hangs, nor for note traffic", async () => {
		const a = new EngramApi("http://host", "key");
		mockRequestUrl.mockImplementation(() => new Promise<never>(() => {}));
		void storage(a).catch(() => {});
		await Bun.sleep(10);
		expect(a.transferSteps).toBe(0);
		mockRequestUrl.mockResolvedValue({ status: 200, json: { user: { id: "u" } } } as any);
		await a.getMe();
		expect(a.transferSteps).toBe(0);
	});
});

describe("deadline classification", () => {
	test("an attachment literally named changes.pdf gets the transfer deadline", async () => {
		mockRequestUrl.mockImplementation(() => new Promise<never>(() => {}));
		const a = new EngramApi("http://host", "key");
		a.requestTimeoutMs = 20;
		a.attachmentTimeoutMs = 300;
		let settledAt: number | null = null;
		const p = a.getAttachment("changes.pdf").catch(() => {
			settledAt = Date.now();
		});
		await Bun.sleep(80); // past the note deadline, well short of transfer
		expect(settledAt).toBeNull();
		await p;
		expect(settledAt).not.toBeNull();
	});

	const LARGE = "x".repeat(5 * 1024 * 1024);
	/** Answers after `ms`, past the note deadline. */
	const slow = (ms: number, json: unknown) =>
		mockRequestUrl.mockImplementation(async () => {
			await Bun.sleep(ms);
			return { status: 200, json } as any;
		});
	const twoClasses = () => {
		const a = new EngramApi("http://host", "key");
		a.requestTimeoutMs = 20;
		a.attachmentTimeoutMs = 2000;
		return a;
	};

	test("a large note's upload gets the transfer deadline", async () => {
		slow(60, { note: { id: "n" } });
		const resp = await twoClasses().pushNote("a.md", LARGE, 1);
		expect("note" in resp && resp.note.id).toBe("n");
	});

	test("so does a note's download, whatever its name", async () => {
		slow(60, { id: "n", content: LARGE });
		expect((await twoClasses().getNote("changes/x.md")).id).toBe("n");
	});

	test("a small note's upload keeps the short one, so a dead line shows soon", async () => {
		slow(60, { note: { id: "n" } });
		await expect(twoClasses().pushNote("a.md", "small", 1)).rejects.toThrow(
			RequestTimeoutError,
		);
	});

	test("the wedge probe leaves a large note's upload alone", async () => {
		const a = twoClasses();
		mockRequestUrl.mockImplementation(async (req: any) => {
			if (!String(req.url).endsWith("/health")) await Bun.sleep(60);
			return { status: 200, json: { status: "ok", note: { id: "n" } } } as any;
		});
		const large = a.pushNote("a.md", LARGE, 1);
		await Bun.sleep(5);
		expect(await a.failWedgedRequests(1)).toBe(0);
		await large;
	});

	test("metadata GETs keep the short deadline", async () => {
		mockRequestUrl.mockImplementation(() => new Promise<never>(() => {}));
		const a = new EngramApi("http://host", "key");
		a.requestTimeoutMs = 20;
		a.attachmentTimeoutMs = 100_000;
		await expect(a.getManifest()).rejects.toThrow(RequestTimeoutError);
	});
});

// ---------------------------------------------------------------------------
// Repo-review safety batch (2026-08): stale beacon token, 401→402 mapping,
// upgrade_url scheme validation.
// ---------------------------------------------------------------------------

describe("stale cached beacon token", () => {
	// window.fetch is monkey-patched to capture beacon posts; restore it so the
	// patch can't leak into downstream test files (bun shares one process).
	const originalFetch = (global as any).fetch;
	afterAll(() => {
		(global as any).fetch = originalFetch;
	});

	function tracedApi(): EngramApi {
		const a = new EngramApi(TEST_SERVER, TEST_KEY);
		a.setTracingEnabled(true);
		return a;
	}

	async function primeTokenWithSpan(a: EngramApi): Promise<void> {
		// A traced mutation caches the token AND enqueues a span on the beacon.
		mockRequestUrl.mockResolvedValueOnce({ status: 200, json: {} } as any);
		await a.pushNote("a.md", "x", 1);
	}

	test("updateConfig clears the cached token so a pending beacon batch never posts to the new origin", async () => {
		const calls: any[] = [];
		(global as any).fetch = (url: string, opts: unknown) => {
			calls.push({ url, opts });
			return Promise.resolve();
		};
		const a = tracedApi();
		await primeTokenWithSpan(a);
		a.updateConfig("http://other-backend.example", TEST_KEY);
		a.beacon.flush();
		expect(calls).toHaveLength(0);
	});

	test("setAuthProvider clears the cached token", async () => {
		const calls: any[] = [];
		(global as any).fetch = (url: string, opts: unknown) => {
			calls.push({ url, opts });
			return Promise.resolve();
		};
		const a = tracedApi();
		await primeTokenWithSpan(a);
		a.setAuthProvider(null);
		a.beacon.flush();
		expect(calls).toHaveLength(0);
	});
});

describe("402 on the post-401 retry", () => {
	test("still surfaces LimitExceededError (not the raw rejection)", async () => {
		const api = new EngramApi(TEST_SERVER, TEST_KEY);
		const provider: AuthProvider = {
			getToken: mock(() => Promise.resolve("t")),
			getVaultId: mock(() => null),
			isAuthenticated: mock(() => true),
			signOut: mock(() => {}),
			invalidateAccessToken: mock(() => {}),
		};
		api.setAuthProvider(provider);
		mockRequestUrl
			.mockRejectedValueOnce({ status: 401 })
			.mockRejectedValueOnce({ status: 402, json: { reason: "notes_cap_exceeded" } });
		try {
			await api.pushNote("test.md", "x", 100);
			expect.unreachable("should have thrown");
		} catch (err) {
			expect(err).toBeInstanceOf(LimitExceededError);
			expect((err as LimitExceededError).reason).toBe("notes_cap_exceeded");
		}
	});
});

describe("upgrade_url scheme validation", () => {
	async function upgradeUrlFrom402(upgrade_url: string): Promise<string | null> {
		const api = new EngramApi(TEST_SERVER, TEST_KEY);
		mockRequestUrl.mockRejectedValueOnce({
			status: 402,
			json: { reason: "notes_cap_exceeded", upgrade_url },
		});
		try {
			await api.pushNote("test.md", "x", 100);
			expect.unreachable("should have thrown");
		} catch (err) {
			expect(err).toBeInstanceOf(LimitExceededError);
			return (err as LimitExceededError).upgradeUrl;
		}
	}

	test("non-http(s) upgrade_url from the 402 body is discarded", async () => {
		// The URL is handed to window.open (Electron external-open); a malicious
		// self-host backend must not be able to launch arbitrary protocol handlers.
		expect(await upgradeUrlFrom402("javascript:alert(1)")).toBeNull();
		expect(await upgradeUrlFrom402("file:///etc/passwd")).toBeNull();
		expect(await upgradeUrlFrom402("not a url")).toBeNull();
		expect(await upgradeUrlFrom402("http://evil.example/upgrade")).toBeNull();
	});

	test("http(s) upgrade_url is preserved", async () => {
		expect(await upgradeUrlFrom402("https://app.engram.page/settings/billing")).toBe(
			"https://app.engram.page/settings/billing",
		);
	});
});
