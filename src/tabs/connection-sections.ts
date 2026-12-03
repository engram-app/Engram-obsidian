/**
 * connection-sections.ts — the sections `connection-tab.ts` renders.
 *
 * Was `self-hosted-tab.ts`, back when Cloud and Self-hosted were two tabs.
 * They are one tab now, and this module has exactly one consumer, so the old
 * name claimed a self-host code path that does not exist: every section here
 * runs identically in both modes. The only thing that reads `backendMode` is
 * one API-key description string, because Cloud gates keys behind Pro and
 * self-host enforces no limits at all. Copy, not control flow.
 *
 * Vault switching in particular is NOT forked: the dropdown here and the
 * sync-preview picker both funnel into `plugin.switchVault` (#1409).
 */
import { Notice, Setting, setIcon } from "obsidian";
import { EngramApi } from "../api";
import {
	applyApiUrlChange,
	cleartextExposure,
	completeOrigin,
	isCleartextRemote,
	type PreflightResult,
	pluginSwitchTarget,
} from "../auth-state";
import { modeForUrl } from "../backend-mode";
import { devLog } from "../dev-log";
import { errMsg } from "../error-util";
import { t } from "../i18n";
import { userErrorMessage } from "../i18n/user-error";
import type { TabContext } from "./types";
import { ENGRAM_CLOUD_URL, engramWebUrl } from "./urls";

const PREFLIGHT_DEBOUNCE_MS = 600;

/** Module scope on purpose: a commit ends in `redisplay()`, which rebuilds this
 *  whole tab, so the flag has to outlive the render that set it. */
let refocusUrlInput = false;

/** Engram API keys carry this prefix. Kept as a constant so the key field can
 *  VALIDATE the format instead of describing it: the obsidianmd sentence-case
 *  lint rewrites a lowercase "engram_" in prose to "Engram_", which is wrong. */
const API_KEY_PREFIX = "engram_";

/** Render the "Engram URL" field with a debounced background preflight that
 *  confirms the URL points at a real Engram server, and commits on that
 *  confirmation.
 *
 *  There is deliberately no Save button. The preflight already tells the user
 *  whether the address works; a button next to it asked them to confirm a
 *  thing the page had just confirmed for them.
 *
 *  Why keystrokes still only buffer: the original handler called
 *  `applyApiUrlChange` on every keystroke. Once a complete origin was typed it
 *  cleared auth and `redisplay()`'d the whole tab mid-edit — destroying the
 *  input and stealing focus on every character. Commit is therefore reached
 *  from exactly two places, both of which mean "the user is done typing": a
 *  probe that confirms an Engram backend, or blur. */
export function renderEngramUrlSetting(ctx: TabContext): void {
	const { containerEl, plugin, redisplay } = ctx;

	const setting = new Setting(containerEl).setName(t("Engram URL"));
	setting.settingEl.addClass("engram-url-setting");

	const status = setting.descEl.createDiv({ cls: "engram-url-preflight" });
	const STATUS_CLASSES = ["is-checking", "is-engram", "is-reachable", "is-unreachable"];
	if (cleartextExposure(plugin.settings.apiUrl) === "private") {
		setting.descEl.createEl("p", {
			cls: "mod-warning",
			text: t(
				"This address uses http://, so your sign-in token travels unencrypted. Only use it on a network you trust, or switch to https://.",
			),
		});
	}

	// Buffer the typed value; only commit() writes it to settings.
	let pendingUrl = plugin.settings.apiUrl;
	let debounce: number | null = null;
	// Monotonic token: a slow probe that resolves after the user kept typing
	// must not overwrite the status belonging to a newer value.
	let probeSeq = 0;
	let inputEl: HTMLInputElement | null = null;

	const renderStatus = (result: PreflightResult): void => {
		status.removeClasses(STATUS_CLASSES);
		switch (result.kind) {
			case "engram":
				status.addClass("is-engram");
				status.setText(
					t("✓ Engram server reachable (v{version})", { version: result.version }),
				);
				break;
			case "reachable":
				status.addClass("is-reachable");
				status.setText(t("✗ server responded but isn't an Engram server"));
				break;
			case "unreachable":
				status.addClass("is-unreachable");
				status.setText(t("✗ couldn't reach a server at this URL"));
				break;
		}
	};

	const runPreflight = (value: string, mayCommit = false): void => {
		if (!completeOrigin(value)) {
			status.removeClasses(STATUS_CLASSES);
			status.setText("");
			return;
		}
		const seq = ++probeSeq;
		status.removeClasses(STATUS_CLASSES);
		status.addClass("is-checking");
		status.setText(t("Checking server…"));
		void EngramApi.probeHealth(value).then((result) => {
			if (seq !== probeSeq) return; // superseded by a newer probe
			status.removeClass("is-checking");
			renderStatus(result);
			// The probe IS the confirmation — a Save button next to it was a
			// second, worse one. Commit only on a verified Engram backend:
			// "reachable" means something answered but is not Engram, and
			// committing that would clear auth for a typo.
			if (mayCommit && result.kind === "engram") {
				// commit() ends in redisplay(), which tears this input out of the
				// DOM. If the user is still in the field, that eats their caret
				// mid-word. Remember it so the rebuilt field takes focus back.
				refocusUrlInput = activeDocument.activeElement === inputEl;
				void commit();
			}
		});
	};

	/** The one place that may clear auth and redisplay. applyApiUrlChange is a
	 *  backend IDENTITY swap, so it must never fire mid-keystroke: only on a
	 *  confirmed Engram server, or on blur once the user has stopped typing. */
	const commit = async (): Promise<void> => {
		const next = pendingUrl.trim();
		if (next === plugin.settings.apiUrl) return;
		const { cleared, rejected } = await applyApiUrlChange(
			pluginSwitchTarget(plugin),
			next,
			() => plugin.saveSettings(),
		);
		if (rejected) {
			// Deliberately no redisplay: the typed value stays in the box so the
			// user can correct it instead of retyping from scratch.
			new Notice(
				isCleartextRemote(next)
					? t(
							"Use https:// for this server. Plain http:// would send your sign-in token unencrypted over the internet, so it is only allowed for localhost and private network addresses.",
						)
					: t(
							"That does not look like a complete server address. Include the scheme, for example http://127.0.0.1:4000",
						),
			);
			return;
		}
		// Keep the explicit mode in step with the URL. Pasting the Cloud address
		// into this box IS a switch to Cloud; leaving backendMode on "selfhost"
		// would make the next dropdown switch stash the Cloud config into the
		// self-host slot.
		plugin.settings.backendMode = modeForUrl(plugin.settings.apiUrl, ENGRAM_CLOUD_URL);
		await plugin.saveSettings();
		if (cleared) {
			new Notice(t("Engram server changed — sign in again to continue."));
		}
		redisplay();
	};

	setting.addText((text) => {
		inputEl = text.inputEl;
		// Pre-fill the saved URL so the configured backend is always visible
		// (unlike the API-key field, the URL isn't a secret and the user needs
		// to confirm it's correct).
		text.setPlaceholder("https://engram.example.com");
		text.setValue(plugin.settings.apiUrl);
		text.onChange((value) => {
			pendingUrl = value;
			if (debounce !== null) window.clearTimeout(debounce);
			debounce = window.setTimeout(() => runPreflight(value, true), PREFLIGHT_DEBOUNCE_MS);
		});
		// Blur fallback: someone pointing at a server they have not started yet
		// would otherwise be unable to save at all, because the probe never
		// confirms. Leaving the field is an unambiguous "I meant that".
		text.inputEl.addEventListener("blur", () => {
			// Alt-tabbing out of Obsidian fires blur too, and that is NOT "I meant
			// that" — it is a half-typed address the user is coming back to.
			// Committing it swaps the stored backend behind their back.
			if (!activeDocument.hasFocus()) return;
			if (debounce !== null) window.clearTimeout(debounce);
			void commit();
		});

		if (refocusUrlInput) {
			refocusUrlInput = false;
			text.inputEl.focus();
			// Caret to the end: the user was appending (port, path), and
			// select-all-on-focus would make the next keystroke wipe the URL.
			const end = text.inputEl.value.length;
			text.inputEl.setSelectionRange(end, end);
		}
	});

	// Surface the current backend's status immediately on open (no typing needed).
	if (completeOrigin(plugin.settings.apiUrl)) runPreflight(plugin.settings.apiUrl);
}

/** Render Authentication section — OAuth status / API key / sign-in CTAs.
 *
 *  States:
 *    - Unauth: a Sign-in row, then an "API key" heading and its Token row.
 *    - OAuth locked: only the signed-in row + Sign out.
 *    - API key locked: only the "Using API key" row + Clear / Switch to sign in.
 *
 *  No marketing link on the heading any more. It hung there rather than on the
 *  sign-in row precisely because the two locked states return early, so the
 *  heading was the only place a SIGNED-IN user could still see it — and the
 *  Welcome tab's sign-up link is inside "1. Make an account" setup copy,
 *  which is not a route to billing. The signed-in row carries its own
 *  "Manage account" button instead, which is both more specific and visible to
 *  the people who actually need it. */
export function renderAuthSection(ctx: TabContext): void {
	const { containerEl, plugin, redisplay, startDeviceFlow } = ctx;

	const isOAuth = !!plugin.settings.refreshToken;
	const hasApiKey = !!plugin.settings.apiKey;

	new Setting(containerEl).setName(t("Authentication")).setHeading();

	if (isOAuth) {
		new Setting(containerEl)
			.setName(
				t("Signed in as {email}", { email: plugin.settings.userEmail ?? t("unknown") }),
			)
			.setDesc(t("Authenticated via Engram account (OAuth)."))
			// engramWebUrl, not a hardcoded cloud host: a self-hosted backend
			// serves its own SPA from the same origin, and sending that user to
			// app.engram.page would be a billing page for an account they do not
			// have on a server that is not theirs.
			//
			// Hash form, not the "/settings/account" path: that path is a LEGACY
			// route the SPA keeps alive only through LegacySettingsRedirect, for
			// old bookmarks. A plugin build outlives an SPA deploy by weeks, so
			// pointing new code at a deliberately-deprecated redirect means the
			// day it is deleted this button breaks in every installed copy.
			.addButton((btn) =>
				btn.setButtonText(t("Manage account")).onClick(() => {
					window.open(`${engramWebUrl(plugin.settings.apiUrl)}/#settings/account`);
				}),
			)
			.addButton((btn) =>
				btn.setButtonText(t("Sign out")).onClick(async () => {
					await plugin.clearOAuthTokens();
					redisplay();
				}),
			);
		return;
	}

	if (hasApiKey) {
		new Setting(containerEl)
			.setName(t("Using API key"))
			.setDesc(t("Authenticated via manual API key."))
			.addButton((btn) =>
				btn
					.setButtonText(t("Clear key"))
					// ponytail: stays on setWarning(). setDestructive() needs Obsidian
					// >= 1.13.0 and minAppVersion is 1.8.7, so it would throw for most
					// users. Swap when the floor reaches 1.13 (#353).
					.setWarning()
					.onClick(async () => {
						plugin.settings.apiKey = "";
						await plugin.saveSettings();
						redisplay();
					}),
			)
			.addButton((btn) =>
				btn
					.setButtonText(t("Switch to sign in"))
					.setCta()
					.onClick(async () => {
						plugin.settings.apiKey = "";
						await plugin.saveSettings();
						startDeviceFlow().catch((e) => {
							devLog().log("error", `sign-in failed: ${errMsg(e)}`);
							new Notice(
								t("Engram: sign-in failed ({error})", {
									error: userErrorMessage(e),
								}),
							);
						});
					}),
			);
		return;
	}

	// One row covers both new and returning users. The device-flow page sits
	// behind the web app's AuthGuard, so a signed-out browser lands on the
	// sign-in screen, which offers account creation. There is no separate
	// "make an account first" step, and advertising one implied a prerequisite
	// that does not exist.
	new Setting(containerEl)
		.setName(t("Sign in or create an account"))
		.setDesc(
			t(
				"Opens your browser to sign in, or create an account if you don't have one yet, then links this vault.",
			),
		)
		.addButton((btn) =>
			btn
				.setButtonText(t("Sign in"))
				.setCta()
				// A rejected device flow (saveOAuthTokens throwing) otherwise
				// vanishes into the button handler with nothing on screen.
				.onClick(() =>
					startDeviceFlow().catch((e) => {
						devLog().log("error", `sign-in failed: ${errMsg(e)}`);
						new Notice(
							t("Engram: sign-in failed ({error})", { error: userErrorMessage(e) }),
						);
					}),
				),
		);

	// setHeading(), matching every other section break in the settings UI (Sync
	// behavior, Diagnostics). A heading draws its own divider, so
	// this replaced a hand-rolled one that stacked a second line against the
	// following row's border-top.
	// API keys work on every plan, cloud and self-host (backend #1974), so one
	// description serves both.
	const keyDesc = t("Or authenticate with a token instead of signing in.");

	new Setting(containerEl).setName(t("API key")).setDesc(keyDesc).setHeading();

	let pendingKey = "";
	const apiKeySetting = new Setting(containerEl)
		.setName(t("Access token"))
		// The key prefix is deliberately NOT named here. The obsidianmd
		// sentence-case rule treats "engram" as a proper noun and rewrites it to
		// "Engram_", which is wrong: real keys are lowercase. The input's
		// placeholder shows the true format instead.
		.setDesc(t("Bearer token from your Engram account."))
		.addText((text) => {
			text.setPlaceholder("engram_abc123...").onChange((value) => {
				pendingKey = value;
			});
			text.inputEl.type = "password";
			text.inputEl.addClass("engram-api-key-input");
		})
		.addButton((btn) =>
			btn
				.setButtonText(t("Save"))
				.setCta()
				.onClick(async () => {
					const trimmed = pendingKey.trim();
					if (!trimmed) {
						new Notice(t("Enter an API key first"));
						return;
					}
					// Check the prefix rather than describing it in prose. The
					// placeholder that showed the format vanishes the moment the
					// field has content, and this field is type=password, so a
					// pasted JWT or truncated key otherwise saved cleanly and only
					// surfaced later as opaque 401s.
					if (!trimmed.startsWith(API_KEY_PREFIX)) {
						new Notice(
							t("That does not look like an Engram API key (expected {prefix}…).", {
								prefix: API_KEY_PREFIX,
							}),
						);
						return;
					}
					plugin.settings.apiKey = trimmed;
					await plugin.saveSettings();
					redisplay();
				}),
		);
	apiKeySetting.settingEl.addClass("engram-setting-api-key");
}

/** Render Vault selection section. No-op when no auth is configured.
 *
 *  Two modes:
 *    - First-time (no vaultId): dropdown directly so the user can pick.
 *    - Locked-in (vaultId set): read-only "Vault Selection: <name>" + Change button
 *      that opens the SyncPreviewModal in vault-picker view. Switching is
 *      destructive (retargets sync at a different server vault) so the preview
 *      surfaces the new comparison numbers before the user picks a direction. */
export function renderVaultSection(ctx: TabContext): void {
	const { containerEl, plugin, redisplay } = ctx;

	if (!plugin.settings.apiKey && !plugin.settings.refreshToken) return;

	new Setting(containerEl).setName(t("Vault")).setHeading();

	const setting = new Setting(containerEl)
		.setName(t("Vault selection"))
		.setDesc(t("Select which vault this plugin syncs with."));

	const currentId = plugin.settings.vaultId;
	const storedName = plugin.settings.remoteVaultName;

	// Render locked-in UI immediately from saved state — avoids a "Loading
	// vaults..." flicker every time the user opens settings.
	//
	// Then verify it in the background. This used to `return` here, so a stored
	// name was trusted forever: the self-heal further down lives in the fetch
	// path, which this branch skipped entirely. Any vault change that did not
	// carry a name (the auth paths pass an id only, by design) left the previous
	// vault's name on screen permanently — "set once and never again", and the
	// stale label then propagated to the Sync Center and the sync preview.
	//
	// Verify, do not gate: the saved name still paints first, so this costs a
	// flicker-free correction rather than a loading state, and an offline render
	// simply keeps showing the last known name.
	if (currentId && storedName) {
		renderLockedVaultRow(setting, plugin, currentId, storedName);
		void plugin.resolveRemoteVaultName().then((name) => {
			if (name && name !== storedName) redisplay();
		});
		return;
	}

	const placeholderEl = setting.controlEl.createSpan({ text: t("Loading vaults…") });

	plugin.api
		.listVaults()
		.then((vaults) => {
			placeholderEl.remove();

			if (vaults.length === 0) {
				setting.controlEl.createSpan({
					text: t("No vaults found — first sync will create one"),
				});
				return;
			}

			const current = currentId ? vaults.find((v) => v.id === currentId) : undefined;

			// First-time picker: render the dropdown directly so the user can
			// choose without going through the warning modal.
			if (!current) {
				setting.addDropdown((dropdown) => {
					if (currentId) {
						// Vault id set but no longer exists on server — surface it.
						dropdown.addOption(
							"",
							storedName
								? t("Pick a vault (previous: '{name}' not found)", {
										name: storedName,
									})
								: t("Pick a vault (previous: id {id} not found)", {
										id: currentId,
									}),
						);
					} else {
						dropdown.addOption("", t("Pick a vault"));
					}
					for (const v of vaults) {
						const label = v.is_default ? `${v.name} (default)` : v.name;
						dropdown.addOption(v.id, label);
					}
					dropdown.onChange(async (value) => {
						const picked = vaults.find((v) => v.id === value);
						if (await applyVaultSwitch(plugin, value, picked?.name)) redisplay();
					});
				});
				return;
			}

			// Locked-in display path for legacy users who have a vaultId but
			// never stored a remoteVaultName. Capture the name now so future
			// renders use the fast path above. Guarded so a re-render doesn't
			// re-write settings when the value is already current.
			if (plugin.settings.remoteVaultName !== current.name) {
				plugin.settings.remoteVaultName = current.name;
				void plugin.saveSettings();
			}

			renderLockedVaultRow(
				setting,
				plugin,
				current.id,
				current.is_default ? `${current.name} (default)` : current.name,
			);
		})
		.catch((e: unknown) => {
			placeholderEl.remove();
			setting.controlEl.createSpan({ text: describeListVaultsError(e) });
		});
}

/** The read-only "Vault selection: <name>" row + Change button, shared by the
 *  saved-state fast path and the legacy fetch path. */
function renderLockedVaultRow(
	setting: Setting,
	plugin: TabContext["plugin"],
	vaultId: string,
	displayName: string,
): void {
	setting.settingEl.addClass("engram-setting-vault-name");
	const nameEl = setting.controlEl.createSpan({
		cls: "engram-vault-current-name",
		text: displayName,
	});
	nameEl.setAttribute("title", t("Vault ID: {id}", { id: vaultId }));

	setting.addButton((btn) =>
		btn.setButtonText(t("Change")).onClick(() => {
			void plugin.doSyncWithFirstSyncCheck({ startInVaultPicker: true });
		}),
	);
}

/** Render the GitHub Sponsors + Ko-fi support section. */
export function renderSupportSection(ctx: TabContext): void {
	const { containerEl } = ctx;

	new Setting(containerEl).setName(t("Support development")).setHeading();

	const supportSetting = new Setting(containerEl).setDesc(
		t("If this plugin saves you time, consider supporting development."),
	);
	supportSetting.settingEl.addClass("engram-setting-support");

	const buttonRow = supportSetting.controlEl.createDiv({ cls: "engram-support-buttons" });

	const sponsorLink = buttonRow.createEl("a", {
		cls: "engram-sponsor-button",
		href: "https://github.com/sponsors/engram-app",
		attr: { target: "_blank", rel: "noopener" },
	});
	const sponsorIcon = sponsorLink.createSpan({ cls: "engram-sponsor-icon" });
	setIcon(sponsorIcon, "heart");
	sponsorLink.createSpan({ text: t("GitHub Sponsors") });

	const kofiLink = buttonRow.createEl("a", {
		cls: "engram-kofi-button",
		href: "https://ko-fi.com/engrams_sync",
		attr: { target: "_blank", rel: "noopener" },
	});
	const kofiIcon = kofiLink.createSpan({ cls: "engram-kofi-icon" });
	setIcon(kofiIcon, "coffee");
	kofiLink.createSpan({ text: "Ko-fi" });
}

/** Map a `listVaults()` rejection to a short human label suitable for a
 *  dropdown placeholder. Distinguishes 401/403, timeouts, and 5xx from the
 *  legacy "swallow → empty list" behavior. Pure for testing. */
export function describeListVaultsError(e: unknown): string {
	const err = e as { status?: number; message?: string };
	const status = err?.status;
	if (status === 401 || status === 403) return t("Sign-in required to load vaults");
	if (status && status >= 500)
		return t("Server error ({status}) — check Engram logs", { status });
	if (status && status >= 400) return t("Request failed ({status})", { status });
	return t("Could not reach Engram — check connection");
}

/** Subset of EngramSyncPlugin used by `applyVaultSwitch`. Defined here so the
 *  helper is unit-testable without dragging in the Obsidian DOM stack. */
export interface VaultSwitchTarget {
	settings: { vaultId: string | null; remoteVaultName?: string };
	/** THE shared vault-change transition (main.ts). This used to be
	 *  re-implemented here and agreed with the picker on 1 of 8 steps (#1409);
	 *  the divergence is what let a previous vault's note-id map survive a
	 *  switch. One path now, so it cannot drift again. */
	switchVault: (id: string, name?: string) => Promise<void>;
	saveSettings: () => Promise<void>;
}

/** Apply a user-driven vault switch. Returns `true` if the active vault
 *  actually changed (caller should redisplay). When `name` is provided it is
 *  persisted alongside the id so the sync preview modal can label the cloud
 *  side without an extra round-trip. */
export async function applyVaultSwitch(
	plugin: VaultSwitchTarget,
	value: string,
	name?: string,
): Promise<boolean> {
	// No-op guard stays HERE, before the shared transition: switching to the
	// vault you are already on must not wipe per-vault state.
	if (!value || value === plugin.settings.vaultId) return false;
	await plugin.switchVault(value, name);
	// saveSettings, not savePluginData — unlike the picker, this path WANTS the
	// sync-gate chain to re-fire so the user is prompted for the new vault.
	await plugin.saveSettings();
	return true;
}
