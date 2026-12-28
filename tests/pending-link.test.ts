/**
 * A link approved in the browser must be collected even when Obsidian lost its
 * link screen meanwhile (#682). On a phone the system can discard Obsidian while
 * the browser is in front, and `obsidian://open` for another vault reloads it.
 * The device code used to live only in the open modal.
 */
import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { requestUrl } from "obsidian";
import { DeviceFlowModal } from "../src/device-flow-modal";
import EngramSyncPlugin from "../src/main";
import * as remoteLog from "../src/remote-log";
import { makeLocalStorage } from "./helpers/local-storage";

const mockRequestUrl = requestUrl as unknown as Mock<(req: any) => Promise<any>>;
const API = "https://example.test/api";
const TOKENS = { refresh_token: "rt", vault_id: "v1", user_email: "me@example.test" };
const STARTED = {
	device_code: "dc-1",
	user_code: "AAAA-BBBB",
	verification_url: "https://example.test/link",
	expires_in: 300,
};

const makeApp = () => ({ vault: { getName: () => "V" }, ...makeLocalStorage() }) as any;

const makeModal = (app: any, resume?: any) => {
	const plugin = { settings: { apiUrl: "https://example.test", clientId: "cid" } } as any;
	const modal = new DeviceFlowModal(app, plugin, resume) as any;
	// Arming needs a socket and a DOM; what these tests follow is the code.
	modal.startPolling = (code: string) => {
		modal.deviceCode = code;
	};
	modal.openVerificationPage = () => {};
	modal.close = () => modal.onClose();
	return modal;
};

/** Start a link and leave its screen the way a reload does: no teardown runs. */
const startAndLoseScreen = async (app: any) => {
	mockRequestUrl.mockResolvedValue({ status: 200, json: STARTED });
	const modal = makeModal(app);
	await modal.beginDeviceFlow(modal.contentEl, { setText: () => {} });
	mockRequestUrl.mockReset();
};

const makePlugin = (app: any, refreshToken = "") => {
	const saved: unknown[][] = [];
	let syncs = 0;
	const plugin = Object.assign(Object.create(EngramSyncPlugin.prototype), {
		app,
		settings: { apiUrl: "https://example.test", apiKey: "", refreshToken },
		linking: false,
		settingTab: null,
		saveOAuthTokens: async (...args: unknown[]) => void saved.push(args),
		doSyncWithFirstSyncCheck: async () => {
			syncs += 1;
		},
	}) as any;
	return { plugin, saved, syncs: () => syncs };
};

const exchangedCodes = () =>
	mockRequestUrl.mock.calls
		.filter(([req]) => req.url === `${API}/auth/device/token`)
		.map(([req]) => JSON.parse(req.body).device_code);

let anomaly: { mockRestore: () => void } | undefined;
beforeEach(() => mockRequestUrl.mockReset());
afterEach(() => anomaly?.mockRestore());

describe("a link whose screen is gone", () => {
	test("is collected after a reload, saved, and followed by the first sync", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		mockRequestUrl.mockResolvedValue({ status: 200, json: TOKENS });
		const logged: unknown[][] = [];
		anomaly = spyOn(remoteLog, "rlog").mockReturnValue({
			anomaly: (...args: unknown[]) => logged.push(args),
		} as any);

		const { plugin, saved, syncs } = makePlugin(app);
		await plugin.resumeDeviceLink("reload");

		expect(exchangedCodes()).toEqual(["dc-1"]);
		expect(saved).toEqual([["rt", "v1", "me@example.test"]]);
		expect(syncs()).toBe(1);
		expect(logged[0]?.slice(0, 2)).toEqual(["auth", "device_link_resumed"]);
		// Used up: the next foreground asks nothing.
		await plugin.resumeDeviceLink("foreground");
		expect(exchangedCodes()).toEqual(["dc-1"]);
	});

	test("is picked up by startup itself, which stops early for a signed-out vault", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		app.vault.on = () => ({});
		mockRequestUrl.mockResolvedValue({ status: 200, json: TOKENS });
		const { plugin, saved } = makePlugin(app);
		plugin.registerEvent = () => {};
		plugin.syncEngine = { setReady: () => {} };

		await plugin.onLayoutReady();

		expect(saved).toEqual([["rt", "v1", "me@example.test"]]);
	});

	test("gets its screen back after a reload while still unapproved", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		mockRequestUrl.mockResolvedValue({ status: 400, json: {} });
		const { plugin } = makePlugin(app);
		const reopened: any[] = [];
		plugin.linkDevice = async (link: unknown) => void reopened.push(link);

		await plugin.resumeDeviceLink("foreground");
		expect(reopened).toEqual([]);
		await plugin.resumeDeviceLink("reload");
		expect(reopened).toMatchObject([{ device_code: "dc-1", user_code: "AAAA-BBBB" }]);
	});

	test("is forgotten once the server says the code is dead", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		mockRequestUrl.mockResolvedValue({ status: 410, json: {} });
		const { plugin } = makePlugin(app);
		await plugin.resumeDeviceLink("reload");
		await plugin.resumeDeviceLink("reload");
		expect(exchangedCodes()).toEqual(["dc-1"]);
	});

	test("is not asked about when signed in, on another server, or while a link screen is open", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		await makePlugin(app, "rt").plugin.resumeDeviceLink("reload");
		const open = makePlugin(app).plugin;
		open.linking = true;
		await open.resumeDeviceLink("foreground");
		const other = makePlugin(app).plugin;
		other.settings.apiUrl = "https://other.test";
		await other.resumeDeviceLink("reload");
		expect(mockRequestUrl).not.toHaveBeenCalled();
	});

	test("is finished by pressing Sign in again, without a new code", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		mockRequestUrl.mockResolvedValue({ status: 200, json: TOKENS });
		const modal = makeModal(app);
		let result: unknown;
		modal.resolve = (r: unknown) => {
			result ??= r;
		};
		await modal.beginDeviceFlow(modal.contentEl, { setText: () => {} });
		expect(result).toEqual(TOKENS);
		expect(mockRequestUrl).toHaveBeenCalledTimes(1);
	});
});

describe("the link screen", () => {
	test("closing it while the tokens are on their way still delivers them", async () => {
		let answer: (r: unknown) => void = () => {};
		mockRequestUrl.mockReturnValue(
			new Promise((r) => {
				answer = r;
			}),
		);
		const modal = makeModal(makeApp());
		const results: unknown[] = [];
		modal.resolve = (r: unknown) => results.push(r);
		const running = modal.exchangeNow(API, "dc-1");
		modal.onClose();
		answer({ status: 200, json: TOKENS });
		await running;
		expect(results[0]).toEqual(TOKENS);
	});

	test("closing it during a request that finds nothing still ends the wait", async () => {
		let answer: (r: unknown) => void = () => {};
		mockRequestUrl.mockReturnValue(
			new Promise((r) => {
				answer = r;
			}),
		);
		const modal = makeModal(makeApp());
		const results: unknown[] = [];
		modal.resolve = (r: unknown) => results.push(r);
		const running = modal.exchangeNow(API, "dc-1");
		modal.onClose();
		answer({ status: 400, json: {} });
		await running;
		expect(results).toEqual([null]);
	});

	test("Check again asks about the same code and says what came back", async () => {
		const modal = makeModal(makeApp());
		const shown: string[] = [];
		modal.waitingEl = { setText: (text: string) => shown.push(text) };
		modal.startPolling("dc-1");
		const settle = () => new Promise((r) => setTimeout(r, 0));

		mockRequestUrl.mockResolvedValue({ status: 400, json: {} });
		modal.checkNow();
		await settle();
		mockRequestUrl.mockRejectedValue(new Error("offline"));
		modal.checkNow();
		await settle();

		expect(exchangedCodes()).toEqual(["dc-1", "dc-1"]);
		expect(shown).toEqual([
			"Checking...",
			"Not approved yet. Approve the link in your browser, then check again.",
			"Checking...",
			"Could not reach Engram. Check your connection, then check again.",
		]);
	});
});
