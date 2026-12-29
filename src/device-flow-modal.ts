import { type App, Modal, Notice, requestUrl } from "obsidian";
import { EngramApi, withTimeout } from "./api";
import { browserSafeUrl } from "./auth-state";
import { devLog } from "./dev-log";
import { waitForDeviceAuthorization } from "./device-flow-socket";
import { suggestDeviceName } from "./device-name";
import { t } from "./i18n";
import type EngramSyncPlugin from "./main";
import {
	clearPendingLink,
	type DeviceFlowResult,
	type ExchangeOutcome,
	exchangeDeviceCode,
	loadPendingLink,
	type PendingLink,
	savePendingLink,
} from "./pending-link";

/** How long a resume waits before probing when the socket claims to be live.
 *  Long enough that a working socket has already completed the flow (making the
 *  probe a no-op via `aborted`), short enough to beat the 30s fallback tick.
 *  Mirrors channel.ts's RESUME_PROBE_MS, which exists for the same reason. */
const RESUME_PROBE_MS = 5_000;

// RFC 8628 §3.3.1 `verification_uri_complete`: hand the browser the code so
// /link prefills (and auto-verifies) instead of making the user retype what
// the plugin already knows. The backend returns the bare page URL, so the
// plugin — which holds both halves — is where they get joined.
// Safe to put in the URL: authorizing still requires a signed-in user to pick
// a vault and click Sync, and the page scrubs the param out of history on
// arrival. Null when the URL is not one the browser may open (browserSafeUrl):
// it comes from the server and goes straight to the OS opener.
export function verificationUrlWithCode(
	verificationUrl: string,
	userCode: string,
	serverUrl?: string,
): string | null {
	if (!browserSafeUrl(verificationUrl, serverUrl)) return null;
	const url = new URL(verificationUrl);
	url.searchParams.set("code", userCode);
	return url.toString();
}

export class DeviceFlowModal extends Modal {
	private plugin: EngramSyncPlugin;
	private resolve: (result: DeviceFlowResult | null) => void = () => {};
	private pollInterval: number | null = null;
	private disposeSocket: (() => void) | null = null;
	private exchanging = false;
	/** Socket said "authorized" while an exchange was already in flight. */
	private pendingAuthorized = false;
	private waitingEl: HTMLElement | null = null;
	/** Foreground-resume listener, held so resetFlow can remove it, paired with
	 *  the Document it was actually registered on — `activeDocument` follows
	 *  window focus, so re-reading it at removal time can unregister from the
	 *  wrong document and strand the listener forever. */
	private onVisibilityChange: (() => void) | null = null;
	private visibilityDoc: Document | null = null;
	/** Whether the socket has PROVED itself gone — a close, an error, or a
	 *  rejected join. Starts false meaning "unproven", not "alive": before the
	 *  join reply lands the socket is merely unknown, and treating unknown as
	 *  dead let an early alt-tab steal the exchange lock. Only this one state
	 *  is trustworthy; see the visibilitychange handler for why "live" isn't. */
	private socketDead = false;
	/** Pending deferred resume probe, held so resetFlow can cancel it. */
	private resumeProbe: number | null = null;
	private aborted = false;
	/** The code this attempt waits on. */
	private deviceCode: string | null = null;
	/** Normalized API base of this attempt. Read once: the setting can change
	 *  while a request runs, and a code or token must only ever go back to the
	 *  server it came from. The caller checks it before saving the tokens. */
	apiUrl: string;
	/** "Check again" was pressed and has not been answered yet. */
	private checkAsked = false;

	/** `resume`: a link started before a reload. Shows its code again and keeps
	 *  waiting on it, without opening the browser a second time. */
	constructor(
		app: App,
		plugin: EngramSyncPlugin,
		private resume?: PendingLink,
	) {
		super(app);
		this.plugin = plugin;
		this.apiUrl = resume?.api_url ?? this.configuredApiUrl();
	}

	private configuredApiUrl(): string {
		return EngramApi.normalizeBaseUrl(this.plugin.settings.apiUrl);
	}

	onOpen(): void {
		const { contentEl } = this;
		// Shared sizing with the preview + progress modals — this is step one of
		// one task, so the window must not change shape between steps.
		contentEl.addClass("engram-flow-modal");
		contentEl.empty();
		contentEl.createEl("h2", { text: t("Link Obsidian to Engram") });
		// Only the first time: "Generate new code" comes back here for a new one.
		const { resume } = this;
		this.resume = undefined;
		if (resume) {
			this.waitOn(contentEl, resume);
			return;
		}
		const statusEl = contentEl.createEl("p", { text: t("Starting...") });

		void this.beginDeviceFlow(contentEl, statusEl);
	}

	/** Show a code that already exists and wait for its approval. */
	private waitOn(contentEl: HTMLElement, link: PendingLink): void {
		this.renderCodeScreen(contentEl, link);
		this.startPolling(link.device_code);
	}

	private async beginDeviceFlow(contentEl: HTMLElement, statusEl: HTMLElement): Promise<void> {
		try {
			const earlier = loadPendingLink(this.app, this.apiUrl);
			if (earlier) {
				const outcome = await this.collectEarlierLink(earlier);
				if (outcome === "linked") return;
				if (this.aborted) {
					this.resolve(null);
					return;
				}
				// No answer: the user may well have approved this code, so a new
				// one must not replace it.
				if (outcome === "error") {
					this.waitOn(contentEl, earlier);
					return;
				}
			}
			const resp = await this.startDeviceFlow();
			// onClose may have run during that request (up to 15s). Without this,
			// a cancelled flow still pops a browser window at the user and arms a
			// socket, an interval and a document listener that the teardown has
			// already come and gone for — nothing but a plugin unload clears them.
			if (this.aborted) return;
			savePendingLink(this.app, {
				device_code: resp.device_code,
				user_code: resp.user_code,
				api_url: this.apiUrl,
				started_at: Date.now(),
			});
			this.renderCodeScreen(contentEl, resp);
			this.startPolling(resp.device_code);
			// Last, deliberately — see openVerificationPage.
			this.openVerificationPage(resp);
		} catch {
			statusEl.setText(
				t("Failed to start device flow. Check your Engram URL and try again."),
			);
		}
	}

	/** Pressing "Sign in" again after an approval that was never collected must
	 *  finish that link, not start another one. */
	private async collectEarlierLink(earlier: PendingLink): Promise<ExchangeOutcome["status"]> {
		this.exchanging = true;
		const outcome = await exchangeDeviceCode(this.apiUrl, earlier.device_code);
		this.exchanging = false;
		if (outcome.status === "linked") this.finish(outcome.result);
		return outcome.status;
	}

	/** Hand the tokens to the caller. Also after the modal was closed: the server
	 *  has used the code up and registered the device, so dropping them here
	 *  would leave a device that can never sync. */
	private finish(result: DeviceFlowResult): void {
		clearPendingLink(this.app);
		this.resolve(result);
		this.resolve = () => {};
		this.resetFlow();
		// Close and get out of the way. The caller persists the tokens and
		// goes straight into the first-sync preview — a step that confirms
		// "yes it connected" and then makes you click again is a speed bump,
		// and the sync preview already names what happens next.
		if (!this.aborted) this.close();
	}

	/** Tear down everything belonging to ONE attempt at the flow.
	 *
	 *  Both exits need this. Close is the obvious one; "Generate new code" is the one
	 *  that bit: it re-ran onOpen(), and startPolling() then OVERWROTE
	 *  disposeSocket and pollInterval, leaking the previous socket and its
	 *  heartbeat for the rest of the Obsidian session. Worse, the orphan's
	 *  onAuthorized closure still held the OLD device_code and could take
	 *  `exchanging`, blocking the retry the user is standing there watching. */
	private resetFlow(): void {
		if (this.pollInterval) {
			window.clearInterval(this.pollInterval);
			this.pollInterval = null;
		}
		this.disposeSocket?.();
		this.disposeSocket = null;
		if (this.onVisibilityChange) {
			this.visibilityDoc?.removeEventListener("visibilitychange", this.onVisibilityChange);
			this.onVisibilityChange = null;
			this.visibilityDoc = null;
		}
		this.socketDead = false;
		if (this.resumeProbe !== null) {
			window.clearTimeout(this.resumeProbe);
			this.resumeProbe = null;
		}
		this.exchanging = false;
		this.pendingAuthorized = false;
		this.checkAsked = false;
		// "Check again" stays on screen until something redraws it.
		this.deviceCode = null;
	}

	onClose(): void {
		this.aborted = true;
		// A request in flight may come back with the tokens: it resolves instead.
		const collecting = this.exchanging;
		this.resetFlow();
		this.contentEl.empty();
		if (!collecting) this.resolve(null);
	}

	waitForResult(): Promise<DeviceFlowResult | null> {
		return new Promise((resolve) => {
			this.resolve = resolve;
			this.open();
		});
	}

	private async startDeviceFlow(): Promise<{
		device_code: string;
		user_code: string;
		verification_url: string;
		expires_in: number;
	}> {
		// Trim before sending so we don't ship trailing whitespace from a
		// corrupted Obsidian config; omit the field entirely when empty so the
		// backend doesn't store a useless empty hint. (Backend also clamps the
		// value, but normalizing client-side keeps logs and DB rows clean.)
		const vaultName = this.app.vault.getName().trim();
		const body: { client_id: string; vault_name?: string; device_name?: string } = {
			client_id: this.plugin.settings.clientId,
		};
		if (vaultName) body.vault_name = vaultName;
		// Seeds the connection label on /link; the user can change it there.
		const deviceName = await suggestDeviceName();
		if (deviceName) body.device_name = deviceName;
		const resp = await withTimeout(
			requestUrl({
				url: `${this.apiUrl}/auth/device`,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				throw: false,
			}),
			15_000,
		);
		if (resp.status < 200 || resp.status >= 300) {
			throw new Error(`HTTP ${resp.status}`);
		}
		return resp.json as {
			device_code: string;
			user_code: string;
			verification_url: string;
			expires_in: number;
		};
	}

	private renderCodeScreen(contentEl: HTMLElement, resp: { user_code: string }): void {
		contentEl.empty();
		contentEl.createEl("h2", { text: t("Link Obsidian to Engram") });
		contentEl.createEl("p", { text: t("Your code:") });

		const codeEl = contentEl.createEl("code", {
			text: resp.user_code,
			cls: "engram-device-code",
		});
		codeEl.title = t("Click to copy");
		codeEl.addEventListener("click", () => {
			void navigator.clipboard.writeText(resp.user_code);
			new Notice(t("Code copied!"));
		});

		contentEl.createEl("p", {
			text: t("A browser window has opened. Sign in and enter this code to link your vault."),
		});

		// Text is set by setWaitingStatus once the socket reports in. Starts
		// pessimistic: until the join is acked we are genuinely on the poll.
		this.waitingEl = contentEl.createEl("p", { cls: "engram-device-waiting" });
		this.setWaitingStatus(false);

		const btnContainer = contentEl.createDiv({ cls: "modal-button-container" });
		const cancelBtn = btnContainer.createEl("button", { text: t("Cancel") });
		cancelBtn.addEventListener("click", () => {
			clearPendingLink(this.app);
			this.close();
		});
		const checkBtn = btnContainer.createEl("button", {
			text: t("Check again"),
			cls: "mod-cta",
		});
		checkBtn.addEventListener("click", () => this.checkNow());
	}

	/** "Check again": ask the server now, and say what it answered. A request
	 *  already running (often one the phone froze) is followed by a fresh one. */
	private checkNow(): void {
		if (!this.deviceCode) return;
		this.checkAsked = true;
		this.waitingEl?.setText(t("Checking..."));
		void this.exchangeNow(this.apiUrl, this.deviceCode);
	}

	/** Answer a "Check again" press, once its own request has come back. */
	private showCheckAnswer(status: "pending" | "error"): void {
		if (!this.checkAsked || this.pendingAuthorized) return;
		this.checkAsked = false;
		this.waitingEl?.setText(
			status === "pending"
				? t("Not approved yet. Approve the link in your browser, then check again.")
				: t("Could not reach Engram. Check your connection, then check again."),
		);
	}

	/** Send the user to the verification page. Called AFTER startPolling, never
	 *  from renderCodeScreen: /link auto-verifies a prefilled code on arrival,
	 *  so a signed-in user on a fast connection can authorize before the device
	 *  topic is joined — and Phoenix does not replay a broadcast to a late
	 *  subscriber, so that push is simply gone. Joining first closes the gap. */
	private openVerificationPage(resp: { user_code: string; verification_url: string }): void {
		const url = verificationUrlWithCode(resp.verification_url, resp.user_code, this.apiUrl);
		if (!url) {
			devLog().log("device-flow", "refused to open an unsafe verification URL");
			new Notice(
				t(
					"Engram: the server sent a sign-in link that is not https, so it was not opened.",
				),
			);
			return;
		}
		window.open(url);
	}

	/** Say which path we are actually on. Without this, "the socket isn't
	 *  working" and "the socket is working" look identical from the outside
	 *  until you time the flow with a stopwatch. */
	private setWaitingStatus(live: boolean): void {
		if (!this.waitingEl) return;
		this.waitingEl.setText(
			live
				? t("Waiting for authorization — connected, this will complete instantly.")
				: t("Waiting for authorization — no live connection, checking every 30s."),
		);
	}

	private startPolling(deviceCode: string): void {
		this.deviceCode = deviceCode;
		const { apiUrl } = this;

		// Primary path: the server tells us the instant the browser authorizes,
		// so completion is immediate instead of landing somewhere in a 5s
		// window. The interval below is now only a fallback for networks that
		// block WebSockets — see waitForDeviceAuthorization.
		this.disposeSocket = waitForDeviceAuthorization(
			apiUrl,
			deviceCode,
			() => {
				void this.exchangeNow(apiUrl, deviceCode);
			},
			{
				onStatus: (live) => {
					this.socketDead = !live;
					this.setWaitingStatus(live);
				},
			},
		);

		// One request at a time: the interval fires regardless of whether the
		// previous poll (up to 15s) is still in flight, which stacked up to three
		// concurrent token requests.
		//
		// Deliberately `this.exchanging` and not a local flag — the socket path
		// redeems the same single-use code, so the two must share one guard or
		// the loser of that race renders "expired" over a successful link.
		const poll = async (): Promise<void> => {
			if (this.aborted || this.exchanging) return;
			this.exchanging = true;
			try {
				await this.pollOnce(apiUrl, deviceCode);
			} finally {
				this.exchanging = false;
			}
			await this.drainPendingAuthorized(apiUrl, deviceCode);
		};

		// Mobile suspends the WebView the moment the user leaves for the browser
		// — which is exactly when authorization happens. Timers stop and the
		// device socket is dropped (waitForDeviceAuthorization has no reconnect),
		// so the `authorized` push arrives with nobody home. Coming back is the
		// strongest available hint that something happened while we were away,
		// so re-check right then instead of waiting out a 30s tick on a screen
		// that says "linking" for a link that already succeeded.
		//
		// Same reasoning as the note channel's onResume in main.ts, which is why
		// this reads activeDocument rather than document (popout windows).
		//
		// Captured once, NOT re-read in resetFlow: `activeDocument` follows the
		// focused window, so a popout taking focus between arming and teardown
		// would make removeEventListener a silent no-op. The orphan holds the old
		// device_code, and "Generate new code" clears `aborted` — so the next foreground
		// return exchanges the dead code, takes the 410, and wipes the freshly
		// rendered code screen with the expired screen. Same orphan-closure class the
		// socket already hit (see resetFlow).
		//
		// A live socket DEFERS this check; it never cancels it.
		//
		// Firing immediately regardless is what broke desktop: the socket
		// survives there (window.open only puts Obsidian behind the browser), so
		// the rescue was pure interference — it took `exchanging`, the lock the
		// socket path shares, and a POST holds that for up to 15s, so the
		// `authorized` push found the lock held and drained only afterwards.
		// Instant became "sit on the code screen, then suddenly jump".
		//
		// But SKIPPING on a live socket is worse, and silently: "live" is not a
		// trustworthy state. channel.ts:642 says it outright — "Mobile OSes
		// suspend the socket while backgrounded; readyState can still report
		// OPEN on a connection that is actually dead." This socket has no
		// liveness probe at all (its heartbeat is fire-and-forget and never
		// tracks a reply), so a half-open mobile socket reports live forever,
		// and skipping would restore the exact 30s stall the resume check exists
		// to remove — on the only platform that needs it. The clean-close case
		// races too: nothing orders the close event before this one.
		//
		// Deferring satisfies both. On desktop the push has completed the flow
		// and closed the modal well inside the delay, so `aborted` makes the
		// probe a no-op and the lock is never contended. On mobile it rescues
		// whatever the socket claims.
		//
		// The immediate path is reserved for a socket that has PROVED itself
		// gone, which is the one state worth trusting: nothing is coming, so
		// there is nothing to collide with. Unproven defers like live does —
		// before the join reply the socket is unknown, not dead, and firing on
		// unknown let an alt-tab in the first few hundred ms steal the lock
		// before the gate ever engaged.
		const doc = activeDocument;
		this.visibilityDoc = doc;
		this.onVisibilityChange = () => {
			if (doc.visibilityState !== "visible") return;
			if (this.socketDead) {
				void this.exchangeNow(apiUrl, deviceCode);
				return;
			}
			this.resumeProbe = window.setTimeout(() => {
				this.resumeProbe = null;
				void this.exchangeNow(apiUrl, deviceCode);
			}, RESUME_PROBE_MS);
		};
		doc.addEventListener("visibilitychange", this.onVisibilityChange);

		// 30s, not 5s. This is no longer how the flow completes — the socket is —
		// so it exists purely to rescue a user whose network blocks WebSockets.
		// Tightening it would just add request volume to the common path where
		// it never wins the race.
		// registerInterval + register so a plugin unload (update, disable) takes
		// the fallback timer AND the socket with it. A Modal is not a child of
		// the plugin's component tree, so nothing else would.
		this.pollInterval = this.plugin.registerInterval(
			window.setInterval(() => {
				void poll();
			}, 30_000),
		);
		this.plugin.register(() => this.resetFlow());
	}

	/** Something says the code may be authorized by now — the socket's push, or
	 *  the app returning to the foreground after the push was missed. Exchange
	 *  once, right now.
	 *
	 *  Guarded because the fallback interval is still armed — without this a
	 *  poll already in flight and the socket-triggered exchange could both
	 *  redeem, and the loser would see the 410 from a single-use code and
	 *  render "expired" over a flow that actually succeeded. */
	private async exchangeNow(apiUrl: string, deviceCode: string): Promise<void> {
		if (this.aborted) return;
		if (this.exchanging) {
			// Don't drop the notification. The in-flight request is very likely a
			// fallback poll that STARTED before the user authorized, so it will
			// come back 400 "still waiting" — and without this the live path's
			// whole benefit is lost to the next 30s tick.
			this.pendingAuthorized = true;
			return;
		}
		this.exchanging = true;
		try {
			await this.pollOnce(apiUrl, deviceCode);
		} finally {
			this.exchanging = false;
		}
		await this.drainPendingAuthorized(apiUrl, deviceCode);
	}

	/** Re-run an exchange that arrived while the lock was held. Bounded: the
	 *  flag is only ever set while `exchanging` is true, and cleared before the
	 *  retry, so this cannot loop. */
	private async drainPendingAuthorized(apiUrl: string, deviceCode: string): Promise<void> {
		if (!this.pendingAuthorized || this.aborted) return;
		this.pendingAuthorized = false;
		await this.exchangeNow(apiUrl, deviceCode);
	}

	private async pollOnce(apiUrl: string, deviceCode: string): Promise<void> {
		const outcome = await exchangeDeviceCode(apiUrl, deviceCode);
		if (outcome.status === "linked") {
			this.finish(outcome.result);
			return;
		}
		// Closed while the request ran: nothing left to draw, but the caller is
		// still waiting (see onClose).
		if (this.aborted) {
			this.resolve(null);
			return;
		}
		if (outcome.status === "error") {
			// Keep polling, but leave a trace so a systematically failing endpoint
			// is visible instead of silent.
			devLog().log("device-flow", `poll failed: ${outcome.error}`);
		}
		// Only the server ends the wait. Timers stop while the phone shows the
		// browser, so by our own clock a code approved in time looks expired on
		// the first tick back.
		if (outcome.status === "expired") this.renderExpired();
		else this.showCheckAnswer(outcome.status);
	}

	private renderExpired(): void {
		// Terminal screen: retire the attempt. Both callers only cleared the
		// interval, so the socket stayed open and the resume listener stayed
		// armed with `aborted` still false — every return to the foreground
		// exchanged a dead device_code and re-rendered this same screen.
		// Idempotent, and "Generate new code" calls it again before re-opening.
		this.resetFlow();
		clearPendingLink(this.app);
		const contentEl = this.contentEl;
		contentEl.empty();
		contentEl.createEl("h2", { text: t("Link Obsidian to Engram") });
		contentEl.createEl("p", {
			text: t(
				"This code expired before the link finished. Generate a new code to try again.",
			),
		});

		// Obsidian's own footer: right-aligned, primary action last.
		const btnContainer = contentEl.createDiv({ cls: "modal-button-container" });

		const closeBtn = btnContainer.createEl("button", { text: t("Close") });
		closeBtn.addEventListener("click", () => this.close());

		const retryBtn = btnContainer.createEl("button", {
			text: t("Generate new code"),
			cls: "mod-cta",
		});
		retryBtn.addEventListener("click", () => {
			// Kill the expired attempt's socket and interval BEFORE onOpen()
			// starts a fresh set — see resetFlow.
			this.resetFlow();
			this.aborted = false;
			this.apiUrl = this.configuredApiUrl();
			this.onOpen();
		});
	}
}
