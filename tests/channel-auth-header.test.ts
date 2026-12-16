import { beforeAll, beforeEach, expect, test } from "bun:test";
import { NoteChannel } from "../src/channel";

// Capture what the channel opens the WebSocket with, without a real socket.
class FakeWS {
	static lastUrl = "";
	static lastProtocols: string | string[] | undefined;
	static OPEN = 1;
	onopen: (() => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onmessage: (() => void) | null = null;
	readyState = 0;
	constructor(url: string, protocols?: string | string[]) {
		FakeWS.lastUrl = url;
		FakeWS.lastProtocols = protocols;
	}
	close() {}
	send() {}
}

beforeAll(() => {
	// @ts-expect-error test shim
	global.WebSocket = FakeWS;
});

beforeEach(() => {
	FakeWS.lastUrl = "";
	FakeWS.lastProtocols = undefined;
});

// Phoenix's `auth_token: true` reads `base64url.bearer.phx.<base64, no
// padding>` from `sec-websocket-protocol` and replies with `phoenix`.
const PREFIX = "base64url.bearer.phx.";

function headerToken(protocols: string | string[] | undefined): string | undefined {
	const list = typeof protocols === "string" ? [protocols] : (protocols ?? []);
	const entry = list.find((p) => p.startsWith(PREFIX));
	return entry === undefined ? undefined : atob(entry.slice(PREFIX.length));
}

test("keeps the auth token out of the socket URL", async () => {
	const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-_value";
	const ch = new NoteChannel("http://x", token, "user-1", "vault-9", "dev-1");

	await ch.connect();

	const url = new URL(FakeWS.lastUrl);
	expect(url.searchParams.has("token")).toBe(false);
	expect(FakeWS.lastUrl).not.toContain(token);
	// The non-secret params still ride the URL.
	expect(url.searchParams.get("vsn")).toBe("2.0.0");
	expect(url.searchParams.get("vault_id")).toBe("vault-9");
});

test("sends the auth token in the sec-websocket-protocol header", async () => {
	const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-_value";
	const ch = new NoteChannel("http://x", token, "user-1", "vault-9", "dev-1");

	await ch.connect();

	const protocols = FakeWS.lastProtocols as string[];
	expect(protocols).toContain("phoenix");
	expect(headerToken(protocols)).toBe(token);
	// Every entry must be a valid HTTP token, or the WebView throws SyntaxError.
	for (const p of protocols) expect(p).toMatch(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/);
});
