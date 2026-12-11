/**
 * Settings tab for Engram Sync plugin.
 */
import { type App, Notice, PluginSettingTab, type Setting } from "obsidian";
import { offersUpgrades } from "./backend-mode";
import { devLog } from "./dev-log";
import { DeviceFlowModal } from "./device-flow-modal";
import { errMsg } from "./error-util";
import { t } from "./i18n";
import { userErrorMessage } from "./i18n/user-error";
import type EngramSyncPlugin from "./main";
import {
	describeChecked,
	type PlannedPhase,
	phaseFallbackLabel,
	settingsBarCounts,
} from "./sync-progress-modal";
import { renderAboutTab } from "./tabs/about-tab";
import { renderAdvancedTab } from "./tabs/advanced-tab";
import { renderConnectionTab } from "./tabs/connection-tab";
import { renderFeedbackTab } from "./tabs/feedback-tab";
import { pickInitialTab } from "./tabs/start-tab";
import { renderSyncCenterTab } from "./tabs/sync-center-tab";
import type { TabContext } from "./tabs/types";
import { DEFAULT_UPGRADE_URL } from "./tabs/urls";
import type { SyncProgress } from "./types";
import { isUpgradeRequired, refusalKind } from "./upgrade-required";

/** Build the settings pane's progress-bar render callback. Extracted
 *  DOM-agnostic (like renderCompletionSummary) so the teardown-without-hide
 *  guard is testable: on 1.13+ Obsidian can tear down and recreate the
 *  render-hatch row WITHOUT calling hide(), so uninstallProgressBar never
 *  runs and this callback survives with a closure over detached DOM. Guard
 *  with isConnected like renderStatus() does — go inert instead of rendering
 *  into (and retaining) detached nodes; the installProgressBar wrapper still
 *  forwards to `prev` regardless. */
export function makeProgressBarRender(
	progressContainer: HTMLElement,
	progressLabel: HTMLElement,
	progressBarInner: HTMLElement,
	getPlannedPhases: () => PlannedPhase[] | null,
): (progress: SyncProgress) => void {
	// Per-phase previous denominator, so a fallback (plan-less) row keeps its
	// total when the engine momentarily reports 0. Cleared on completion.
	const prevTotals = new Map<string, number>();
	return (progress) => {
		if (!progressContainer.isConnected) return;
		if (progress.phase === "complete") {
			progressContainer.removeClass("is-active");
			prevTotals.clear();
			return;
		}
		// A new sync's first event (container was inactive): drop any denominators
		// left over from a prior sync that ended without a "complete" (e.g. it
		// errored), so a stale total can't leak into this run's fallback rows.
		if (!progressContainer.hasClass("is-active")) prevTotals.clear();
		progressContainer.addClass("is-active");
		// Route through the same plan-aware, clamped logic as the modal so
		// this bar can't sit stuck-low, pin at a fake 100%, or overshoot.
		const planned = getPlannedPhases()?.find((p) => p.phase === progress.phase);
		const { current, total, pct } = settingsBarCounts(
			progress,
			planned,
			prevTotals.get(progress.phase) ?? 0,
		);
		prevTotals.set(progress.phase, total);
		const phaseLabel = phaseFallbackLabel()[progress.phase] ?? progress.phase;
		const failedSuffix = progress.failed > 0 ? ` (${progress.failed} failed)` : "";
		const checked = describeChecked(progress.checked);
		const checkedSuffix = checked ? ` · ${checked}` : "";
		// total 0 = indeterminate (unknown-length incremental pull): show the
		// running count as activity, no misleading "N / 0".
		progressLabel.setText(
			total > 0
				? `${phaseLabel}... ${current}/${total}${failedSuffix}${checkedSuffix}`
				: `${phaseLabel}... ${current}${failedSuffix}${checkedSuffix}`,
		);
		progressBarInner.style.width = `${pct}%`;
	};
}

export class EngramSyncSettingTab extends PluginSettingTab {
	plugin: EngramSyncPlugin;
	private activeTab: string;
	private statusContainerEl: HTMLElement | null = null;
	/** The wrapper this tab currently has installed in the engine's single
	 *  onSyncProgress slot, and whatever was in the slot before it. See
	 *  installProgressBar. */
	private installedProgressCb: ((progress: SyncProgress) => void) | null = null;
	private prevProgressCb: ((progress: SyncProgress) => void) | null = null;
	/** Container the UI was last drawn into. Differs by path: this.containerEl
	 *  on <1.13 (display()), the render-hatch host on 1.13+. rerender() targets
	 *  it so redisplay/device-flow re-renders land in the right place. */
	private activeContainerEl: HTMLElement | null = null;
	/** Last sync-gate value this pane rendered against. See
	 *  handleStatusBarChange — the gate is an EDGE, the status strip is a tick. */
	private lastSyncBlocked = false;
	/** Same edge rule, for the version-floor refusal: the Sync Center banner
	 *  appears/disappears on a full re-render, the strip label on a tick. */
	private lastUpdateRequired = false;

	constructor(app: App, plugin: EngramSyncPlugin) {
		super(app, plugin);
		this.plugin = plugin;
		this.activeTab = pickInitialTab(plugin.settings);
	}

	/** Pre-select a tab before the next display() call. */
	setInitialTab(tabId: string): void {
		this.activeTab = tabId;
	}

	/**
	 * Registers this tab with Obsidian's 1.13+ declarative settings API so it
	 * shows up in the global settings search. We do NOT decompose our settings
	 * into declarative `control` objects: this tab is a rich custom UI (tab bar,
	 * live status dot, progress bar, device-flow) with no 1:1 declarative form.
	 * Instead we expose a single `render` item that draws the existing UI, which
	 * is enough to satisfy the API and index the tab by name.
	 *
	 * On 1.13+ a non-empty return here renders INSTEAD of display(); on <1.13
	 * (minAppVersion is 1.7.2) this method doesn't exist on the base class and
	 * display() is the fallback. Both paths call renderContent(), so there's
	 * one source of truth.
	 *
	 * ponytail: one search entry (indexed by name), not per-setting search.
	 * Upgrade path = decompose each setting into a `control` definition — large,
	 * and would drop the custom tab UX on 1.13+. Not worth it to satisfy a
	 * search-indexing nudge.
	 *
	 * Return type is a local shim for Obsidian 1.13's `SettingDefinitionItem`:
	 * we hold the obsidian typings at 1.8.7 (minAppVersion is 1.7.2), so the
	 * real type isn't available. This covers exactly the `render` item we emit;
	 * swap for `SettingDefinitionItem[]` if the obsidian typings floor is ever
	 * raised to >=1.13.
	 */
	getSettingDefinitions(): Array<{
		name: string;
		desc: string;
		render: (setting: Setting) => void;
	}> {
		return [
			{
				name: "Engram Sync",
				// No description. Obsidian renders the plugin name directly above
				// our own tab bar, which names all five destinations; a sentence
				// listing them again in between was pure restatement.
				desc: "",
				render: (setting: Setting) => {
					// Host the full UI in the row element Obsidian hands us
					// (setting.settingEl — a plain HTMLElement, no version gate).
					// engram-settings-host strips the default .setting-item flex row
					// so our tabbed UI lays out edge-to-edge.
					setting.settingEl.addClass("engram-settings-host");
					this.renderContent(setting.settingEl.createDiv());
				},
			},
		];
	}

	display(): void {
		this.renderContent(this.containerEl);
	}

	/** Re-render into whatever container we last drew into. Public so external
	 *  callers (e.g. a vault switch in main.ts) refresh the tab without calling
	 *  the deprecated display() — which on 1.13+ would draw into the tab root
	 *  instead of the render-hatch host. No-op if the tab isn't currently shown
	 *  (activeContainerEl is cleared on hide()) or if the container was detached
	 *  without hide() firing — on 1.13+ Obsidian can tear down the render-hatch
	 *  row on a settings re-render, so guard with isConnected like renderStatus()
	 *  does; it re-renders on next open. */
	rerender(): void {
		if (this.activeContainerEl?.isConnected) this.renderContent(this.activeContainerEl);
	}

	private renderContent(containerEl: HTMLElement): void {
		this.activeContainerEl = containerEl;
		containerEl.empty();

		// ── Status indicator (persists across tabs, live-updates via plugin hook) ──
		this.statusContainerEl = containerEl.createDiv({ cls: "engram-status-bar" });
		this.statusContainerEl.addClasses(["engram-status-container"]);
		this.renderStatus();

		this.lastSyncBlocked = this.plugin.syncEngine?.isSyncBlocked() ?? false;
		this.lastUpdateRequired = isUpgradeRequired();
		this.plugin.onStatusBarChange = () => this.handleStatusBarChange();

		// ── Progress bar (hidden until sync is active, persists across tabs) ──
		const progressContainer = containerEl.createDiv({ cls: "engram-sync-progress" });

		const progressLabel = progressContainer.createEl("p", {
			text: t("Syncing..."),
			cls: "engram-progress-label",
		});

		const progressBarOuter = progressContainer.createDiv({ cls: "engram-progress-bar-outer" });
		const progressBarInner = progressBarOuter.createDiv({ cls: "engram-progress-bar-inner" });

		this.installProgressBar(
			makeProgressBarRender(
				progressContainer,
				progressLabel,
				progressBarInner,
				() => this.plugin.activeSyncPhases,
			),
		);

		// ── Tab bar ──
		const tabs = [
			{ id: "about" as const, label: t("👋 Welcome"), render: renderAboutTab },
			{ id: "connection" as const, label: t("🔌 Connection"), render: renderConnectionTab },
			{ id: "sync-center" as const, label: t("🔄 Sync Center"), render: renderSyncCenterTab },
			{ id: "advanced" as const, label: t("⚙️ Advanced"), render: renderAdvancedTab },
			{ id: "feedback" as const, label: t("💬 Feedback"), render: renderFeedbackTab },
		];

		const tabBar = containerEl.createEl("nav", { cls: "engram-tab-bar" });
		const contentEl = containerEl.createEl("section", { cls: "engram-tab-content" });

		const activateTab = (tabId: string) => {
			this.activeTab = tabId;
			for (const btn of Array.from(tabBar.querySelectorAll<HTMLElement>(".engram-tab"))) {
				btn.removeClass("is-active");
			}
			contentEl.empty();
			const tab = tabs.find((t) => t.id === tabId) ?? tabs[0];
			if (!tab) return;
			const btn = tabBar.querySelector<HTMLElement>(`[data-tab="${tab.id}"]`);
			btn?.addClass("is-active");
			// Tab renders are async (the connection tab awaits saveSettings);
			// a rejection must surface, not vanish into `void`.
			void Promise.resolve(tab.render({ ...ctx, containerEl: contentEl })).catch(
				(e: unknown) => {
					devLog().log("error", `settings tab render failed: ${errMsg(e)}`);
					new Notice(
						t("Engram: settings tab failed to render ({error})", {
							error: userErrorMessage(e),
						}),
					);
				},
			);
		};

		const ctx: TabContext = {
			containerEl: contentEl,
			app: this.app,
			plugin: this.plugin,
			redisplay: () => this.rerender(),
			startDeviceFlow: () => this.startDeviceFlow(),
			switchToTab: (id) => activateTab(id),
		};

		for (const tab of tabs) {
			const btn = tabBar.createEl("button", {
				text: tab.label,
				cls: "engram-tab",
			});
			btn.dataset.tab = tab.id;
			btn.addEventListener("click", () => activateTab(tab.id));
		}

		// Activate the remembered tab (or default to "connection")
		const startTab = tabs.find((t) => t.id === this.activeTab) ? this.activeTab : "connection";
		activateTab(startTab);
	}

	/** Install `render` into the engine's single onSyncProgress slot by
	 *  CHAINING, mirroring runSyncWithProgress: capture the previous callback
	 *  and forward to it. A bare assignment here silently disconnected an open
	 *  SyncProgressModal whenever settings (re)rendered mid-sync, and the
	 *  modal's own restore then wiped the settings bar. Re-install replaces the
	 *  prior wrapper (re-render must not stack), and a wrapper that is no
	 *  longer current renders nothing but keeps forwarding — it may be held
	 *  mid-chain by a modal that captured it.
	 *
	 *  `prev` is captured PER WRAPPER in the closure, never read off the shared
	 *  field at call time: a modal can restore a superseded wrapper into the
	 *  slot, and a later install then points the field at that same dead
	 *  wrapper — a call-time read makes it forward to itself (unbounded
	 *  recursion, crashing the in-flight sync's emit). The field exists only
	 *  for uninstall's head-restore. */
	private installProgressBar(render: (progress: SyncProgress) => void): void {
		this.uninstallProgressBar();
		const prev = this.plugin.syncEngine.onSyncProgress;
		this.prevProgressCb = prev;
		const wrapper = (progress: SyncProgress): void => {
			if (this.installedProgressCb === wrapper) render(progress);
			prev?.(progress);
		};
		this.installedProgressCb = wrapper;
		this.plugin.syncEngine.onSyncProgress = wrapper;
	}

	/** Detach the settings progress bar (hide/re-render). Restores the slot
	 *  when this wrapper is still at the head; if a modal chained on top, the
	 *  wrapper stays in its chain but goes inert (see installProgressBar). */
	private uninstallProgressBar(): void {
		const wrapper = this.installedProgressCb;
		if (!wrapper) return;
		this.installedProgressCb = null;
		if (this.plugin.syncEngine.onSyncProgress === wrapper) {
			this.plugin.syncEngine.onSyncProgress = this.prevProgressCb;
		}
	}

	async startDeviceFlow(): Promise<void> {
		const modal = new DeviceFlowModal(this.app, this.plugin);
		const result = await modal.waitForResult();
		if (result) {
			await this.plugin.saveOAuthTokens(
				result.refresh_token,
				result.vault_id,
				result.user_email,
			);
			this.rerender();
			// Go straight into the first-sync preview. Linking connects the
			// account but syncs nothing, and the preview is where that gets said
			// AND acted on — so it replaces the old "you're linked, now click
			// here" screen rather than sitting behind it. Tokens are persisted
			// above, so the sync can authenticate.
			void this.plugin.doSyncWithFirstSyncCheck();
		}
	}

	/** Render (or re-render) the connection status row in place. Idempotent —
	 *  empties the container first so it can be wired to live status events. */
	private renderStatus(): void {
		const statusEl = this.statusContainerEl;
		if (!statusEl?.isConnected) return;
		statusEl.empty();

		const status = this.plugin.syncEngine.getStatus();
		const live = this.plugin.isLiveConnected();
		const blocked = this.plugin.syncEngine.isSyncBlocked();

		let dotState: "is-error" | "is-connected" | "is-polling" | "is-idle" | "is-waiting";
		let label: string;

		if (refusalKind() === "account_paused") {
			// Same copy as the Sync Center banner title: updating cannot fix a pause.
			dotState = "is-error";
			label = t("Account paused: Engram is not syncing");
		} else if (isUpgradeRequired()) {
			dotState = "is-error";
			label = t("Update required, not syncing");
		} else if (status.state === "offline") {
			dotState = "is-error";
			label = t("Disconnected");
		} else if (status.state === "error") {
			dotState = "is-error";
			label = t("Error: {error}", { error: status.error || t("unknown") });
		} else if (
			blocked &&
			this.plugin.settings.apiUrl &&
			(this.plugin.settings.apiKey || this.plugin.settings.refreshToken)
		) {
			dotState = "is-waiting";
			label = t("Connected — waiting for first sync decision");
		} else if (live) {
			dotState = "is-connected";
			label = t("Connected — live sync active");
		} else if (
			this.plugin.settings.apiUrl &&
			(this.plugin.settings.apiKey || this.plugin.settings.refreshToken)
		) {
			dotState = "is-polling";
			label = t("Connected — polling");
		} else {
			dotState = "is-idle";
			label = t("Not configured");
		}

		statusEl.createSpan({ cls: `engram-status-dot ${dotState}` });
		statusEl.createSpan({ text: label });

		if (dotState === "is-waiting") {
			const openBtn = statusEl.createEl("button", {
				cls: "engram-status-open-sync-btn mod-cta",
				text: t("Open sync setup"),
			});
			openBtn.addEventListener("click", () => {
				void this.plugin.doSyncWithFirstSyncCheck();
			});
		}

		// Upgrade lives HERE, in the status strip, because this strip is the one
		// piece of chrome that persists across all four tabs. It was previously
		// inside the Sync Center's usage card, which meant the only route to it
		// was to already be looking at the panel that reports your limits — the
		// people who most need it are the ones who never opened that tab.
		//
		// Free only, off the channel-supplied plan state, which is also why it
		// is absent for a beat after load and while signed out: no tier, no CTA.
		//
		// Rendered LAST so `margin-left: auto` parks it at the far edge and any
		// urgent action above (Open sync setup) keeps its place beside the status
		// text. Emitted first, it pushed that button out to the edge instead.
		// Hosted service only: a self-hosted server also reports "free" but has no
		// billing to upgrade to.
		if (
			offersUpgrades(this.plugin.settings) &&
			this.plugin.syncEngine?.getPlanState()?.tier === "free"
		) {
			const upgrade = statusEl.createEl("button", {
				cls: "engram-status-upgrade-btn mod-cta",
				text: t("Upgrade"),
			});
			upgrade.addEventListener("click", () => window.open(DEFAULT_UPGRADE_URL, "_blank"));
		}

		if (status.lastSync) {
			const date = new Date(status.lastSync);
			const timeEl = statusEl.createDiv({ cls: "engram-status-time" });
			timeEl.setText(t("Last sync: {when}", { when: date.toLocaleString() }));
		}
	}

	/** What the plugin's status-bar broadcast does to this pane.
	 *
	 *  Two jobs on one signal. The status strip re-draws every time — a handful
	 *  of nodes whose text genuinely changes per tick.
	 *
	 *  The sync GATE is different. The Connection tab's "Finish sync setup" row
	 *  is derived from it and drawn once, so nothing removed the row when the
	 *  gate opened: a user who accepted the preview and watched the sync start
	 *  was still being told nothing in this vault would sync. It has to be
	 *  EDGE-triggered, though — this fires on every sync tick, and a full
	 *  rerender per tick would empty and rebuild the pane under the cursor,
	 *  losing scroll position and focus. */
	private handleStatusBarChange(): void {
		this.renderStatus();
		const blocked = this.plugin.syncEngine?.isSyncBlocked() ?? false;
		const updateRequired = isUpgradeRequired();
		if (blocked === this.lastSyncBlocked && updateRequired === this.lastUpdateRequired) return;
		this.lastSyncBlocked = blocked;
		this.lastUpdateRequired = updateRequired;
		this.rerender();
	}

	hide(): void {
		this.plugin.onStatusBarChange = null;
		this.uninstallProgressBar();
		this.statusContainerEl = null;
		this.activeContainerEl = null;
	}
}
