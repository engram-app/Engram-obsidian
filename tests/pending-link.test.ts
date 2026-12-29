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
import { loadPendingLink } from "../src/pending-link";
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
const STARTED_AGAIN = { ...STARTED, device_code: "dc-2", user_code: "CCCC-DDDD" };

const makeApp = () => ({ vault: { getName: () => "V" }, ...makeLocalStorage() }) as any;

const makeSettings = () => ({ apiUrl: "https://example.test", clientId: "cid" });

const makeModal = (app: any, settings = makeSettings()) => {
	const modal = new DeviceFlowModal(app, { settings } as any) as any;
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

/** The next request stays open until the returned function answers it. */
const heldRequest = () => {
	let answer: (r: unknown) => void = () => {};
	mockRequestUrl.mockReturnValue(
		new Promise((r) => {
			answer = r;
		}),
	);
	return (r: unknown) => answer(r);
};

const settle = () => new Promise((r) => setTimeout(r, 0));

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
		const open = makePlugin(app).plugin;
		open.linking = true;
		await open.resumeDeviceLink("foreground");
		const signedInApp = makeApp();
		await startAndLoseScreen(signedInApp);
		await makePlugin(signedInApp, "rt").plugin.resumeDeviceLink("reload");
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
		const answer = heldRequest();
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
		const answer = heldRequest();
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

/** Run the real `linkDevice` with its screen under the test's control. */
const openLinkScreen = (plugin: any) => {
	let screen: any;
	const wait = spyOn(DeviceFlowModal.prototype, "waitForResult").mockImplementation(function (
		this: any,
	) {
		screen = this;
		screen.close = () => screen.onClose();
		return new Promise((r) => {
			screen.resolve = r;
		});
	});
	const done = plugin.linkDevice() as Promise<void>;
	wait.mockRestore();
	return { screen, done };
};

describe("tokens that arrive after the sign-in state changed", () => {
	const CHANGES: Array<[string, (plugin: any) => void]> = [
		["the server was switched", (p) => (p.settings.apiUrl = "https://other.test")],
		["an API key was saved", (p) => (p.settings.apiKey = "engram_key")],
		["another login was saved", (p) => (p.settings.refreshToken = "other")],
		["the plugin was unloaded", (p) => (p.unloaded = true)],
	];

	for (const [what, change] of CHANGES) {
		test(`are dropped by the background check when ${what}`, async () => {
			const app = makeApp();
			await startAndLoseScreen(app);
			const { plugin, saved, syncs } = makePlugin(app);
			const answer = heldRequest();
			const running = plugin.resumeDeviceLink("foreground");
			change(plugin);
			answer({ status: 200, json: TOKENS });
			await running;
			expect(saved).toEqual([]);
			expect(syncs()).toBe(0);
			expect(plugin.linking).toBe(false);
		});

		test(`are dropped from a closed link screen when ${what}`, async () => {
			const { plugin, saved } = makePlugin(makeApp());
			const { screen, done } = openLinkScreen(plugin);
			const answer = heldRequest();
			const asking = screen.exchangeNow(API, "dc-1");
			screen.onClose();
			change(plugin);
			answer({ status: 200, json: TOKENS });
			await asking;
			await done;
			expect(saved).toEqual([]);
		});

		test(`the screen does not come back after a reload when ${what}`, async () => {
			const app = makeApp();
			await startAndLoseScreen(app);
			const { plugin } = makePlugin(app);
			const reopened: unknown[] = [];
			plugin.linkDevice = async (link: unknown) => void reopened.push(link);
			const answer = heldRequest();
			const running = plugin.resumeDeviceLink("reload");
			change(plugin);
			answer({ status: 400, json: {} });
			await running;
			expect(reopened).toEqual([]);
		});
	}

	test("are still saved when only the spelling of the server URL changed", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		anomaly = spyOn(remoteLog, "rlog").mockReturnValue({ anomaly: () => {} } as any);
		const { plugin, saved } = makePlugin(app);
		const answer = heldRequest();
		const running = plugin.resumeDeviceLink("foreground");
		plugin.settings.apiUrl = "https://example.test/";
		answer({ status: 200, json: TOKENS });
		await running;
		expect(saved).toHaveLength(1);
	});
});

describe("pressing Sign in with an earlier link", () => {
	const signInAgain = async (token: () => Promise<unknown>) => {
		const app = makeApp();
		await startAndLoseScreen(app);
		mockRequestUrl.mockImplementation((r) =>
			r.url.endsWith("/token")
				? token()
				: Promise.resolve({ status: 200, json: STARTED_AGAIN }),
		);
		const modal = makeModal(app);
		const pages: unknown[] = [];
		modal.openVerificationPage = (r: unknown) => pages.push(r);
		await modal.beginDeviceFlow(modal.contentEl, { setText: () => {} });
		return { modal, pages, stored: loadPendingLink(app, API)?.device_code };
	};

	test("keeps its code when the check fails or times out", async () => {
		for (const token of [
			async () => ({ status: 503, json: {} }),
			() => Promise.reject(new Error("timed out")),
		]) {
			const { modal, pages, stored } = await signInAgain(token);
			expect(stored).toBe("dc-1");
			expect(modal.deviceCode).toBe("dc-1");
			expect(pages).toEqual([]);
		}
	});

	test("starts a new code when the server says the old one is unapproved or dead", async () => {
		for (const status of [400, 410]) {
			const { modal, stored } = await signInAgain(async () => ({ status, json: {} }));
			expect(stored).toBe("dc-2");
			expect(modal.deviceCode).toBe("dc-2");
		}
	});
});

describe("a link left behind by another sign-in", () => {
	test("is forgotten when a login or API key is saved", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		const noop = () => {};
		const { plugin } = makePlugin(app);
		Object.assign(plugin, {
			api: { updateConfig: noop, setVaultId: noop, setTracingEnabled: noop },
			syncEngine: { updateSettings: noop, getLastSync: () => "", setSyncBlocked: noop },
			refreshDebugApi: noop,
			startSyncInterval: noop,
			setupNoteStream: noop,
			savePluginData: async () => {},
			registerVault: () => new Promise(() => {}),
		});

		// Signed out, any settings write keeps it.
		await plugin.saveSettings();
		expect(loadPendingLink(app, API)?.device_code).toBe("dc-1");

		plugin.settings.apiKey = "engram_key";
		await plugin.saveSettings();
		expect(loadPendingLink(app, API)).toBeNull();
	});

	test("is forgotten by the next look when the vault is already signed in", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		const { plugin, saved } = makePlugin(app);
		plugin.settings.apiKey = "engram_key";
		await plugin.resumeDeviceLink("foreground");
		plugin.settings.apiKey = "";
		mockRequestUrl.mockResolvedValue({ status: 200, json: TOKENS });
		await plugin.resumeDeviceLink("foreground");
		expect(saved).toEqual([]);
	});
});

describe("one attempt talks to one server", () => {
	test("even when the URL setting changes while it runs", async () => {
		const app = makeApp();
		const settings = makeSettings();
		const modal = makeModal(app, settings);
		const answer = heldRequest();
		const running = modal.beginDeviceFlow(modal.contentEl, { setText: () => {} });
		await settle();
		settings.apiUrl = "https://other.test";
		answer({ status: 200, json: STARTED });
		await running;
		expect(loadPendingLink(app, API)?.device_code).toBe("dc-1");

		mockRequestUrl.mockResolvedValue({ status: 400, json: {} });
		modal.checkNow();
		await settle();
		expect(mockRequestUrl.mock.calls.map(([r]) => r.url)).toEqual([
			`${API}/auth/device`,
			`${API}/auth/device/token`,
		]);
	});

	test("a new code comes from the server that is set by then", () => {
		const settings = makeSettings();
		const modal = makeModal(makeApp(), settings);
		modal.onOpen = () => {};
		settings.apiUrl = "https://other.test";
		modal.renderExpired();
		modal.contentEl.__find("Generate new code").click();
		expect(modal.apiUrl).toBe("https://other.test/api");
	});
});

describe("local storage that is full or failing", () => {
	const fail = () => {
		throw new Error("QuotaExceededError");
	};

	test("does not block sign-in", async () => {
		const app = { ...makeApp(), saveLocalStorage: fail, loadLocalStorage: fail };
		mockRequestUrl.mockResolvedValue({ status: 200, json: STARTED });
		const modal = makeModal(app);
		const shown: string[] = [];
		await modal.beginDeviceFlow(modal.contentEl, { setText: (s: string) => shown.push(s) });
		expect(shown).toEqual([]);
		expect(modal.deviceCode).toBe("dc-1");

		mockRequestUrl.mockResolvedValue({ status: 200, json: TOKENS });
		const results: unknown[] = [];
		modal.resolve = (r: unknown) => results.push(r);
		await modal.exchangeNow(API, "dc-1");
		expect(results[0]).toEqual(TOKENS);
	});

	test("does not leave an older code behind when the new one cannot be stored", async () => {
		const app = makeApp();
		await startAndLoseScreen(app);
		const { saveLocalStorage } = app;
		app.saveLocalStorage = (key: string, value: unknown) =>
			value === null ? saveLocalStorage(key, null) : fail();
		mockRequestUrl.mockImplementation(async (r) =>
			r.url.endsWith("/token")
				? { status: 400, json: {} }
				: { status: 200, json: STARTED_AGAIN },
		);
		const modal = makeModal(app);
		await modal.beginDeviceFlow(modal.contentEl, { setText: () => {} });
		expect(loadPendingLink(app, API)).toBeNull();
	});
});

describe("the link screen of an unloaded plugin", () => {
	test("no longer asks about its code", async () => {
		const modal = makeModal(makeApp());
		modal.startPolling("dc-1");
		mockRequestUrl.mockResolvedValue({ status: 400, json: {} });
		modal.resetFlow();
		modal.checkNow();
		await settle();
		expect(mockRequestUrl).not.toHaveBeenCalled();
	});
});
