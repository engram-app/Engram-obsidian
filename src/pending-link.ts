import { type App, requestUrl } from "obsidian";
import { withTimeout } from "./api";
import { devLog } from "./dev-log";
import { errMsg } from "./error-util";

const STORE_KEY = "engram-pending-device-link";

/** How long a started link is worth asking the server about. The server alone
 *  decides whether a code still works (410 = no); this only stops a forgotten
 *  one from being asked about forever. Longer than the 5 minutes a code can be
 *  approved in, because an approved code stays collectable after that. */
const KEEP_MS = 20 * 60_000;

export interface DeviceFlowResult {
	access_token: string;
	refresh_token: string;
	vault_id: string;
	user_email: string;
	expires_in: number;
}

/** A link the user started and that may already be approved in the browser. */
export interface PendingLink {
	device_code: string;
	user_code: string;
	/** Normalized API base the code belongs to. */
	api_url: string;
	/** Epoch ms. */
	started_at: number;
}

export type ExchangeOutcome =
	| { status: "linked"; result: DeviceFlowResult }
	| { status: "pending" }
	| { status: "expired" }
	| { status: "error"; error: string };

/**
 * Keep the started link outside the modal. Mobile systems discard Obsidian's
 * WebView while the user is in the browser, and Obsidian itself reloads when an
 * `obsidian://open` link names another vault. Either one used to take the only
 * copy of the device code with it, so an approved link was never collected.
 *
 * Device-local and per vault (never synced). The code works once and for
 * minutes; it is removed as soon as it is used, refused or cancelled, or the
 * vault is signed in some other way.
 *
 * Best effort: storage can be full or blocked, and the open link screen does not
 * need it. A failure only means the link cannot be picked up after a reload.
 */
export function savePendingLink(app: App, link: PendingLink): void {
	const saved = tryStorage("save", () => {
		app.saveLocalStorage(STORE_KEY, link);
		return true;
	});
	// The code this one replaces must not be the one found later.
	if (!saved) clearPendingLink(app);
}

export function clearPendingLink(app: App): void {
	tryStorage("clear", () => app.saveLocalStorage(STORE_KEY, null));
}

function tryStorage<T>(what: string, use: () => T): T | null {
	try {
		return use();
	} catch (e) {
		devLog().log("device-flow", `pending link ${what} failed: ${errMsg(e)}`);
		return null;
	}
}

/** The started link for this server, or null (and forgotten) when there is none
 *  worth asking about. */
export function loadPendingLink(app: App, apiUrl: string, now = Date.now()): PendingLink | null {
	const raw = tryStorage(
		"load",
		() => app.loadLocalStorage(STORE_KEY) as Partial<PendingLink> | null,
	);
	if (!raw) return null;
	const { device_code, user_code, api_url, started_at } = raw;
	if (
		typeof device_code === "string" &&
		typeof user_code === "string" &&
		typeof started_at === "number" &&
		api_url === apiUrl &&
		now - started_at < KEEP_MS
	) {
		return { device_code, user_code, api_url, started_at };
	}
	clearPendingLink(app);
	return null;
}

/** Ask the server once whether the code is approved, and collect the tokens if
 *  it is. Single-use: a "linked" answer must reach the caller that saves it. */
export async function exchangeDeviceCode(
	apiUrl: string,
	deviceCode: string,
): Promise<ExchangeOutcome> {
	try {
		const resp = await withTimeout(
			requestUrl({
				url: `${apiUrl}/auth/device/token`,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ device_code: deviceCode }),
				throw: false,
			}),
			15_000,
		);
		if (resp.status >= 200 && resp.status < 300) {
			return { status: "linked", result: resp.json as DeviceFlowResult };
		}
		// 400 is the RFC 8628 §3.5 status; 428 is what a backend older than
		// 2026-08 answers.
		if (resp.status === 400 || resp.status === 428) return { status: "pending" };
		if (resp.status === 410) return { status: "expired" };
		return { status: "error", error: `HTTP ${resp.status}` };
	} catch (e) {
		return { status: "error", error: errMsg(e) };
	}
}
