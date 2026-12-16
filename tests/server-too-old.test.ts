/**
 * The socket credential rides `sec-websocket-protocol`, which a backend older
 * than MIN_SERVER_VERSION does not read: every handshake is refused while REST
 * still works, so without this check the plugin retries forever in silence.
 */
import { afterAll, beforeEach, describe, expect, type Mock, mock, test } from "bun:test";
import { requestUrl } from "obsidian";
import { EngramApi } from "../src/api";
import { NoteChannel } from "../src/channel";
import {
	checkServerTooOldForSocket,
	MIN_SERVER_VERSION,
	resetServerTooOldNotice,
} from "../src/server-too-old";
import { __noticeCapture } from "./__mocks__/obsidian";

const mockRequestUrl = requestUrl as unknown as Mock<() => Promise<any>>;

let lastWs: any = null;
class FakeWS {
	static OPEN = 1;
	readyState = 0;
	onopen: (() => void) | null = null;
	onclose: ((evt: unknown) => void) | null = null;
	onerror: (() => void) | null = null;
	onmessage: (() => void) | null = null;
	constructor() {
		lastWs = this;
	}
	close() {}
	send() {}
}

const originalWebSocket = (globalThis as any).WebSocket;
const originalNavigator = (globalThis as any).navigator;
afterAll(() => {
	(globalThis as any).WebSocket = originalWebSocket;
	(globalThis as any).navigator = originalNavigator;
});

function healthReply(version: unknown) {
	mockRequestUrl.mockResolvedValueOnce({ status: 200, json: { status: "ok", version } } as any);
}

beforeEach(() => {
	(globalThis as any).WebSocket = FakeWS;
	(globalThis as any).navigator = { onLine: true };
	lastWs = null;
	__noticeCapture.notices.length = 0;
	mockRequestUrl.mockReset();
	resetServerTooOldNotice();
});

describe("NoteChannel.onHandshakeRefused", () => {
	test("fires on a fast pre-open close, once until a socket opens again", async () => {
		const refused = mock(() => {});
		const ch = new NoteChannel("http://x", "tok", "u1", "v1", "d1");
		ch.onHandshakeRefused = refused;

		await ch.connect();
		lastWs.onclose?.({ code: 1006, reason: "", wasClean: false });
		expect(refused).toHaveBeenCalledTimes(1);

		await ch.connect();
		lastWs.onclose?.({ code: 1006, reason: "", wasClean: false });
		expect(refused).toHaveBeenCalledTimes(1);

		await ch.connect();
		lastWs.onopen?.();
		lastWs.onclose?.({ code: 1000, reason: "", wasClean: true }); // after open: not a refusal
		expect(refused).toHaveBeenCalledTimes(1);
		await ch.connect();
		lastWs.onclose?.({ code: 1006, reason: "", wasClean: false });
		expect(refused).toHaveBeenCalledTimes(2);
		ch.disconnect();
	});

	test("does not fire while offline", async () => {
		(globalThis as any).navigator = { onLine: false };
		const refused = mock(() => {});
		const ch = new NoteChannel("http://x", "tok", "u1", "v1", "d1");
		ch.onHandshakeRefused = refused;

		await ch.connect();
		lastWs.onclose?.({ code: 1006, reason: "", wasClean: false });
		expect(refused).not.toHaveBeenCalled();
		ch.disconnect();
	});
});

describe("EngramApi.serverOlderThan", () => {
	test("true only for a known, clean version below the minimum", async () => {
		const api = new EngramApi("http://localhost:8000", "key");
		expect(api.serverOlderThan("0.112.0")).toBe(false);
		for (const [v, want] of [
			["0.111.9", true],
			["0.9.0", true],
			["0.112.0", false],
			["0.113.1", false],
			["1.0.0", false],
			["0.111.0-rc.1", false],
			["garbage", false],
		] as const) {
			healthReply(v);
			await api.learnServerVersion();
			expect([v, api.serverOlderThan("0.112.0")]).toEqual([v, want]);
		}
	});
});

describe("checkServerTooOldForSocket", () => {
	test("tells the user to update an old server, naming both versions, once", async () => {
		const api = new EngramApi("http://localhost:8000", "key");
		healthReply("0.111.2");
		await checkServerTooOldForSocket(api);
		healthReply("0.111.2");
		await checkServerTooOldForSocket(api);

		expect(__noticeCapture.notices).toHaveLength(1);
		const msg = __noticeCapture.notices[0]!.message;
		expect(msg).toContain("0.111.2");
		expect(msg).toContain(MIN_SERVER_VERSION);
	});

	test("0.113.1 is too old: the header path was dead until Engram#2967", async () => {
		const api = new EngramApi("http://localhost:8000", "key");
		healthReply("0.113.1");
		await checkServerTooOldForSocket(api);
		expect(__noticeCapture.notices).toHaveLength(1);
	});

	test("0.114.0 is too old: the header fix finished in 0.114.1", async () => {
		const api = new EngramApi("http://localhost:8000", "key");
		healthReply("0.114.0");
		await checkServerTooOldForSocket(api);
		expect(__noticeCapture.notices).toHaveLength(1);
	});

	test("stays quiet for a current or unknown server", async () => {
		const api = new EngramApi("http://localhost:8000", "key");
		healthReply(MIN_SERVER_VERSION);
		await checkServerTooOldForSocket(api);
		mockRequestUrl.mockRejectedValueOnce(new Error("network"));
		await checkServerTooOldForSocket(api);
		expect(__noticeCapture.notices).toHaveLength(0);
	});
});
