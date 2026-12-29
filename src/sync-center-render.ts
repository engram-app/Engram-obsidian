/** Shared renderer for the Sync Center UI.
 *
 *  Mounted inside the Sync Center settings tab. The caller passes a `refresh`
 *  callback so in-pane button clicks can re-render the same surface they were
 *  clicked from.
 */
import { Notice, normalizePath, Setting } from "obsidian";
import { offersUpgrades } from "./backend-mode";
import { devLog } from "./dev-log";
import { errMsg } from "./error-util";
import { currentLocale, t, type UIText } from "./i18n";
import { parseReasonMessage, userErrorMessage } from "./i18n/user-error";
import { type IssueDisposition, issueDisposition, remediation } from "./issue-store";
import type EngramSyncPlugin from "./main";
import type { QueuedReason } from "./offline-queue";
import {
	findOutsideVaultImports,
	type OutsideImport,
	outsideImportsCopy,
} from "./outside-vault-imports";
import { formatBytes, planUsageRows } from "./plan-usage";
import { reportPlanLoadFailure } from "./sync-diagnostics";
import { ACTION_ICONS } from "./sync-log-modal";
import { planLoadErrorMessage, SyncPreviewModal } from "./sync-preview-modal";
import { DEFAULT_UPGRADE_URL, SUPPORT_EMAIL } from "./tabs/urls";
import type { SyncIssue, SyncIssueCategory, SyncLogEntry } from "./types";
import {
	canOpenUpgradeUi,
	canRecheck,
	checkAgainWithFeedback,
	isUpgradeRequired,
	openUpgradeUi,
	refusalKind,
	upgradeRequiredMinVersion,
	versionsCopy,
} from "./upgrade-required";

/** Build an Obsidian Setting heading inside `parent` so the section title
 *  matches the visual style of the Cloud / Self-hosted / Advanced tabs. */
function sectionHeading(parent: HTMLElement, title: UIText): Setting {
	return new Setting(parent).setName(title).setHeading();
}

/** Category render order within each section. */
const CATEGORY_ORDER: SyncIssueCategory[] = [
	"needs_pro",
	"quota",
	"folder_limit",
	"frontmatter",
	"too_large",
	"unsupported",
	"auth",
	"conflict",
	"copy_failed",
	"name_taken",
	"blob_missing",
	"server",
	"network",
	"other",
];

const CATEGORY_ICON: Partial<Record<SyncIssueCategory, string>> = {
	needs_pro: "🔒",
	quota: "🗄",
	frontmatter: "📝",
	too_large: "📦",
	auth: "🔑",
	conflict: "⚡",
};

export function renderSyncCenter(
	parent: HTMLElement,
	plugin: EngramSyncPlugin,
	refresh: () => void,
): void {
	parent.empty();
	parent.addClass("engram-sync-center");
	renderUpdateRequired(parent);
	renderHeader(parent, plugin);
	renderActions(parent, plugin, refresh);
	// Stats sits directly under the Sync / Refresh buttons: it now carries the
	// plan rows, which are the thing a user opens this pane to check. The
	// issue sections below are all empty on a healthy vault, so leaving Stats
	// last buried the only always-present content behind a run of blank ones.
	renderStats(parent, plugin);
	renderPlanSkips(parent, plugin, refresh);
	renderNeedsAttention(parent, plugin, refresh);
	renderRetrying(parent, plugin, refresh);
	renderIgnored(parent, plugin, refresh);
	renderActivity(parent, plugin, refresh);
}

/** All current issues whose disposition is in `dispositions`, grouped by
 *  category in CATEGORY_ORDER. Each section passes the single disposition it
 *  owns (informational / actionable / transient) so the three surfaces stay
 *  cleanly partitioned. */
function groupedByCategory(
	issues: SyncIssue[],
	dispositions: IssueDisposition[],
): Array<[SyncIssueCategory, SyncIssue[]]> {
	const groups = new Map<SyncIssueCategory, SyncIssue[]>();
	for (const issue of issues) {
		if (!dispositions.includes(issueDisposition(issue.category, issue.parseReason))) continue;
		const bucket = groups.get(issue.category) ?? [];
		bucket.push(issue);
		groups.set(issue.category, bucket);
	}
	return CATEGORY_ORDER.filter((c) => groups.has(c)).map((c) => [c, groups.get(c)!]);
}

/** User-facing wording for each queued reason. Kept beside the render so the
 *  copy is reviewable in one place rather than inlined into a template. */
/** Resolved per call. As a module-scope literal these four `t()` calls would
 *  run once at bundle evaluation and freeze to whatever language was active
 *  then, which is the same bug `limit-copy.ts` documents. */
function queuedReasonText(): Record<QueuedReason, string> {
	return {
		"update-required": t("waiting for a plugin update"),
		offline: t("waiting for a connection"),
		"sync-blocked": t("sync is paused"),
		"in-progress": t("syncing now"),
		waiting: t("waiting to retry"),
	};
}

/** The server's version floor refused this plugin: every sync path is dead
 *  until it is updated. Top of the pane, above the Sync button that cannot
 *  work. Leaves on the next render after a clearing event (upgrade-required.ts). */
function renderUpdateRequired(parent: HTMLElement): void {
	if (!isUpgradeRequired()) return;
	const banner = parent.createDiv({ cls: "engram-update-required-banner" });
	const addCheckAgain = () => {
		if (!canRecheck()) return;
		const again = banner.createEl("button", { text: t("Check again") });
		again.addEventListener("click", () => void checkAgainWithFeedback());
	};
	if (refusalKind() === "account_paused") {
		banner.createEl("strong", { text: t("Account paused: Engram is not syncing") });
		banner.createEl("p", {
			text: t(
				"This account is paused, so notes are not being sent or received. Changes made on this device stay here. Contact {email} to get it restored. Syncing resumes by itself once it is.",
				{ email: SUPPORT_EMAIL },
			),
		});
		addCheckAgain();
		return;
	}
	const min = upgradeRequiredMinVersion();
	const both = versionsCopy();
	banner.createEl("strong", { text: t("Update required: Engram is not syncing") });
	banner.createEl("p", {
		text: both
			? t(
					"The Engram server no longer accepts this plugin version. {versions} Changes made on this device stay here until you update.",
					{ versions: both },
				)
			: min
				? t(
						"The Engram server no longer accepts this plugin version (it needs {version} or newer), so notes are not being sent or received. Changes made on this device stay here until you update.",
						{ version: min },
					)
				: t(
						"The Engram server no longer accepts this plugin version, so notes are not being sent or received. Changes made on this device stay here until you update.",
					),
	});
	// No action wired = no button, same as the Notice. "Update", never
	// "Upgrade": that word means paying more money next door.
	addCheckAgain();
	if (!canOpenUpgradeUi()) return;
	const btn = banner.createEl("button", { text: t("Update"), cls: "mod-cta" });
	btn.addEventListener("click", () => {
		openUpgradeUi();
	});
}

function renderHeader(parent: HTMLElement, plugin: EngramSyncPlugin): void {
	const status = plugin.syncEngine.getStatus();
	const all = plugin.syncEngine.issues.all();
	// Three independent buckets, one per disposition. Informational (plan-limit)
	// issues are their own calm "not synced on your plan" tally — never folded
	// into "needs attention" nor "retrying".
	const planSkipCount = all.filter(
		(i) => issueDisposition(i.category, i.parseReason) === "informational",
	).length;
	const attentionCount = all.filter(
		(i) => issueDisposition(i.category, i.parseReason) === "actionable",
	).length;
	const retryingCount = all.filter(
		(i) => issueDisposition(i.category, i.parseReason) === "transient",
	).length;
	const ignoredCount = plugin.syncEngine.ignoredFiles.size();
	// Say WHY the queue is holding rather than leaving a bare count that reads
	// as a hang. "waiting" is the case that previously showed an unexplained
	// spinner: online, unblocked, nothing in flight, work still sitting there.
	const reason = plugin.syncEngine.queuedReason();

	// ponytail: badges only — the settings status strip above already shows
	// state + last sync. Nothing to badge means no empty box.
	if (!planSkipCount && !attentionCount && !retryingCount && !ignoredCount && !reason) return;

	const header = parent.createDiv({ cls: "engram-sync-center-header" });

	if (planSkipCount > 0) {
		const badge = header.createSpan({ cls: "engram-sync-center-plan-badge" });
		badge.setText(t("{count} files not included in your plan", { count: planSkipCount }));
	}
	if (attentionCount > 0) {
		const badge = header.createSpan({ cls: "engram-sync-center-issue-badge" });
		badge.setText(t("{count} need attention", { count: attentionCount }));
	}
	if (retryingCount > 0) {
		const badge = header.createSpan({ cls: "engram-sync-center-retrying-badge" });
		badge.setText(t("{count} retrying", { count: retryingCount }));
	}
	if (ignoredCount > 0) {
		const badge = header.createSpan({ cls: "engram-sync-center-ignored-badge" });
		badge.setText(t("{count} ignored", { count: ignoredCount }));
	}

	if (reason) {
		const badge = header.createSpan({ cls: "engram-sync-center-queued-badge" });
		badge.setText(
			t("{count} queued — {reason}", {
				count: status.queued,
				reason: queuedReasonText()[reason],
			}),
		);
	}
}

function renderActions(parent: HTMLElement, plugin: EngramSyncPlugin, refresh: () => void): void {
	const strip = parent.createDiv({ cls: "engram-sync-center-actions" });

	makeActionButton(strip, t("Sync..."), async () => {
		try {
			// Open instantly in a loading state, then stream the plan in (mirrors
			// the first-sync path) so the modal never waits on the server to appear.
			const modal = new SyncPreviewModal(plugin.app, null, {
				remoteVaultName: plugin.settings.remoteVaultName,
				showChangeVault: false,
				context: "review",
				gateClosed: plugin.syncEngine.isSyncBlocked(),
			});
			void plugin.syncEngine
				.computeSyncPlan("full")
				.then((p) => modal.setPlan(p))
				.catch((e) => {
					modal.setPlanError(planLoadErrorMessage(plugin.hasAuthConfigured(), e));
					reportPlanLoadFailure(e);
				});
			// Registered so auth invalidation can flip this modal to the sign-in
			// error too, not just the first-sync command's modal.
			plugin.trackPreviewModal(modal);
			let choice: Awaited<ReturnType<typeof modal.awaitChoice>>;
			try {
				choice = await modal.awaitChoice();
			} finally {
				plugin.untrackPreviewModal(modal);
			}
			// change-vault is unreachable here (showChangeVault: false), but assert in
			// case a future caller flips that flag without updating this dispatch site.
			if (choice === "change-vault") {
				throw new Error("Sync Center received change-vault choice, caller missing");
			}
			await plugin.runSyncWithProgress(choice, { plan: modal.getPlan() });
		} catch (e) {
			devLog().log("error", `sync center sync failed: ${errMsg(e)}`);
			new Notice(t("Engram Sync: {details}", { details: userErrorMessage(e) }));
		}
		refresh();
	});

	// No Upgrade button in this strip. It sits in the settings status bar
	// instead, which persists across all four tabs — reaching it should not
	// require already being on the panel that reports your limits.
	makeActionButton(strip, t("Refresh"), () => refresh());
}

function makeActionButton(
	parent: HTMLElement,
	text: UIText,
	handler: () => void | Promise<void>,
): void {
	const btn = parent.createEl("button", { text, cls: "engram-sync-center-action-btn" });
	btn.addEventListener("click", () => {
		void handler();
	});
}

/** "Not synced on your plan" — terminal plan-limit facts (needs_pro, quota).
 *  Calm, info-styled section rendered ABOVE "Needs attention": nothing is
 *  broken, these files just exceed the current tier. One card per reason with
 *  an Upgrade CTA; no retry/dismiss churn. */
function renderPlanSkips(parent: HTMLElement, plugin: EngramSyncPlugin, refresh: () => void): void {
	const groups = groupedByCategory(plugin.syncEngine.issues.all(), ["informational"]);
	const total = groups.reduce((n, [, list]) => n + list.length, 0);
	if (total === 0) return; // No section when nothing is plan-skipped.

	const section = parent.createDiv({
		cls: "engram-sync-center-section engram-sync-center-plan-section",
	});
	sectionHeading(section, t("Not synced on your plan ({count})", { count: total }));

	const body = section.createDiv({ cls: "engram-sync-center-section-body" });
	body.createEl("p", {
		cls: "engram-sync-center-card-hint",
		// Names no plan: a quota card here reaches Starter and Pro users too, and
		// a text-only server refusal is not a tier at all.
		text: t("These files are fine. Each card below says why they did not sync."),
	});

	for (const [category, list] of groups) {
		renderPlanCard(body, plugin, refresh, category, list);
	}
}

/** Shared card chrome for the plan-skip and needs-attention sections: head
 *  (icon + title-with-count), hint line, an actions strip filled by the
 *  caller, and the collapsed "Show files (N)" list. The two card renderers
 *  were line-for-line copies differing only in buttons and CSS modifier. */
interface CardOpts {
	cardCls: string;
	icon: string;
	title: string;
	hint: string;
	buttons: (actions: HTMLElement) => void;
}

/** The card chrome alone; returns the collapsed file list to fill. */
function renderCardShell(parent: HTMLElement, count: number, opts: CardOpts): HTMLElement {
	const card = parent.createDiv({ cls: opts.cardCls });

	const head = card.createDiv({ cls: "engram-sync-center-card-head" });
	head.createSpan({ cls: "engram-sync-center-card-icon", text: opts.icon });
	head.createSpan({
		cls: "engram-sync-center-card-title",
		text: `${opts.title} (${count})`,
	});

	card.createEl("p", { cls: "engram-sync-center-card-hint", text: opts.hint });

	const actions = card.createDiv({ cls: "engram-sync-center-card-actions" });
	opts.buttons(actions);

	const toggle = actions.createEl("button", {
		text: t("Show files ({count}) ▾", { count }),
		cls: "engram-sync-center-card-toggle",
	});
	const fileList = card.createDiv({ cls: "engram-sync-center-issue-list is-collapsed" });
	toggle.addEventListener("click", () => fileList.classList.toggle("is-collapsed"));
	return fileList;
}

function renderIssueCard(
	parent: HTMLElement,
	plugin: EngramSyncPlugin,
	refresh: () => void,
	issues: SyncIssue[],
	opts: CardOpts,
): void {
	const fileList = renderCardShell(parent, issues.length, opts);
	for (const issue of issues) {
		renderFileRow(fileList, plugin, refresh, issue);
	}
}

/** Files a past sync bug imported from outside the vault (see
 *  outside-vault-imports.ts). Read only: no buttons, the card clears itself
 *  once the user moves the files out of `file/`. */
function renderOutsideImportsCard(parent: HTMLElement, found: OutsideImport[]): void {
	const copy = outsideImportsCopy(found);
	const fileList = renderCardShell(parent, found.length, {
		cardCls: "engram-sync-center-card",
		icon: "📂",
		title: copy.title,
		hint: `${copy.headline} ${copy.guidance}`,
		buttons: () => {},
	});
	for (const f of found) {
		const row = fileList.createDiv({ cls: "engram-sync-center-issue-row" });
		const main = row.createDiv({ cls: "engram-sync-center-issue-main" });
		main.createDiv({ cls: "engram-sync-center-issue-path", text: f.vaultPath });
		main.createDiv({
			cls: "engram-sync-center-issue-meta",
			text: t("From {path}", { path: f.originalPath }),
		});
	}
}

/** A calm (info-styled) plan-skip card: remediation copy, file list, and a
 *  single Upgrade button. No Dismiss/Retry — the fact stands until the plan
 *  changes. */
function renderPlanCard(
	parent: HTMLElement,
	plugin: EngramSyncPlugin,
	refresh: () => void,
	category: SyncIssueCategory,
	issues: SyncIssue[],
): void {
	const { title, hint } = remediation(category);
	renderIssueCard(parent, plugin, refresh, issues, {
		cardCls: "engram-sync-center-card engram-sync-center-card-info",
		icon: CATEGORY_ICON[category] ?? "🔒",
		title,
		hint,
		buttons: (actions) => {
			// Hosted service only: a self-hosted server has no billing page.
			if (offersUpgrades(plugin.settings)) {
				const url = issues.find((i) => i.upgradeUrl)?.upgradeUrl ?? DEFAULT_UPGRADE_URL;
				const upgrade = actions.createEl("button", { text: t("Upgrade"), cls: "mod-cta" });
				upgrade.addEventListener("click", () => window.open(url, "_blank"));
			}

			// Manual re-attempt for users who upgraded out-of-band (e.g. the plan
			// event hasn't landed yet, or they want to retry without waiting for it).
			const resync = actions.createEl("button", { text: t("Sync these now") });
			resync.addEventListener("click", () => {
				void plugin.syncEngine.resyncSkippedAttachments().then(refresh);
			});
		},
	});
}

/** "Needs attention" — permanent failures the user must act on, one card per
 *  reason. Aggregates the files sharing each reason. */
function renderNeedsAttention(
	parent: HTMLElement,
	plugin: EngramSyncPlugin,
	refresh: () => void,
): void {
	// Only actionable issues here (too_large, auth, conflict). Informational
	// plan-limit issues now render in their own calm "Not synced on your plan"
	// section above; transient ones go under "Retrying automatically".
	const groups = groupedByCategory(plugin.syncEngine.issues.all(), ["actionable"]);
	const issueTotal = groups.reduce((n, [, list]) => n + list.length, 0);
	const imported = findOutsideVaultImports(plugin.app.vault.getRoot());
	const total = issueTotal + imported.length;

	const section = parent.createDiv({
		cls: "engram-sync-center-section engram-sync-center-attention-section",
	});
	const heading = sectionHeading(section, t("Needs attention ({count})", { count: total }));
	// Clears sync issues only: imported files are files, not issues.
	if (issueTotal > 0) {
		heading.addButton((btn) =>
			btn.setButtonText(t("Clear all")).onClick(() => {
				for (const [, list] of groups) {
					for (const issue of list) plugin.syncEngine.issues.clear(issue.path);
				}
				void plugin.persistEngineState().then(refresh);
			}),
		);
	}

	const body = section.createDiv({ cls: "engram-sync-center-section-body" });
	if (total === 0) {
		body.createEl("p", {
			cls: "engram-sync-center-empty",
			text: t("Nothing needs your attention. 🎉"),
		});
		return;
	}

	if (imported.length > 0) renderOutsideImportsCard(body, imported);
	for (const [category, list] of groups) {
		renderAttentionCard(body, plugin, refresh, category, list);
	}
}

/** The plan's file limit, when it is what refused every one of `issues`. A
 *  413 is the server's request ceiling, which the plan limit doesn't describe. */
function planFileLimit(plugin: EngramSyncPlugin, issues: SyncIssue[]): number | undefined {
	const max = plugin.syncEngine.getPlanState()?.maxFileBytes ?? 0;
	return max > 0 && issues.every((i) => i.status !== 413) ? max : undefined;
}

function renderAttentionCard(
	parent: HTMLElement,
	plugin: EngramSyncPlugin,
	refresh: () => void,
	category: SyncIssueCategory,
	issues: SyncIssue[],
): void {
	// Issues grouped here share a disposition (actionable), so for the "other"
	// category they're all note_processing_failed. Pass the reason through so
	// the card gets the accurate non-retrying copy instead of the generic
	// "Sync failed... retrying automatically" default.
	const { title, hint } = remediation(
		category,
		issues[0]?.parseReason,
		category === "too_large" ? planFileLimit(plugin, issues) : undefined,
	);
	renderIssueCard(parent, plugin, refresh, issues, {
		cardCls: "engram-sync-center-card",
		icon: CATEGORY_ICON[category] ?? "⚠",
		title,
		hint,
		buttons: (actions) => {
			// Per-card dismiss — clears these errors without permanently ignoring
			// the files (unlike "Ignore"). They reappear if they fail again.
			const dismiss = actions.createEl("button", { text: t("Dismiss") });
			dismiss.addEventListener("click", () => {
				for (const issue of issues) plugin.syncEngine.issues.clear(issue.path);
				void plugin.persistEngineState().then(refresh);
			});
		},
	});
}

/** "Retrying automatically" — transient failures retried with backoff; clears
 *  itself on success. Offers a manual "Retry all now". */
function renderRetrying(parent: HTMLElement, plugin: EngramSyncPlugin, refresh: () => void): void {
	const groups = groupedByCategory(plugin.syncEngine.issues.all(), ["transient"]);
	const total = groups.reduce((n, [, list]) => n + list.length, 0);
	if (total === 0) return; // No section when nothing is retrying.

	const section = parent.createDiv({ cls: "engram-sync-center-section" });
	const heading = sectionHeading(
		section,
		t("Retrying automatically ({count})", { count: total }),
	);
	heading.addButton((btn) =>
		btn
			.setButtonText(t("Retry all now"))
			.setCta()
			.onClick(async () => {
				await plugin.syncEngine.retryFailedNow();
				refresh();
			}),
	);

	const body = section.createDiv({ cls: "engram-sync-center-section-body" });
	const hint = (text: string) =>
		body.createEl("p", { cls: "engram-sync-center-card-hint", text });
	if (groups.some(([category]) => category === "folder_limit")) {
		hint(remediation("folder_limit").hint);
	}
	if (groups.some(([category]) => category !== "folder_limit")) {
		hint(t("Temporary errors. These clear themselves once the server recovers."));
	}
	const list = body.createDiv({ cls: "engram-sync-center-issue-list" });
	for (const [, issues] of groups) {
		for (const issue of issues) renderFileRow(list, plugin, refresh, issue);
	}
}

function renderFileRow(
	parent: HTMLElement,
	plugin: EngramSyncPlugin,
	refresh: () => void,
	issue: SyncIssue,
): void {
	const row = parent.createDiv({ cls: "engram-sync-center-issue-row" });

	const main = row.createDiv({ cls: "engram-sync-center-issue-main" });
	main.createDiv({ cls: "engram-sync-center-issue-path", text: issue.path });

	const meta = main.createDiv({ cls: "engram-sync-center-issue-meta" });
	const parts: string[] = [];
	if (issue.sizeBytes !== undefined) parts.push(formatBytes(issue.sizeBytes));
	if (issue.status !== undefined) parts.push(`HTTP ${issue.status}`);
	parts.push(t("{count} attempts", { count: issue.attempts }));
	parts.push(formatRelative(issue.lastFailedAt));
	meta.setText(parts.join(" · "));

	if (plugin.syncEngine.pullOwed(issue.path)) {
		main.createDiv({
			cls: "engram-sync-center-issue-reason",
			text: t("The download failed. Edits to this file stay on this device until it works."),
		});
	}

	if (issue.parseReason) {
		const reason = main.createDiv({ cls: "engram-sync-center-issue-reason" });
		reason.createSpan({ text: parseReasonMessage(issue.parseReason) });
		const snippet = issue.parseReason.detail?.snippet;
		if (snippet) reason.createEl("code", { text: snippet });
		// note_processing_failed now has its own accurate, non-retrying card in
		// the "Needs attention" section (issueDisposition treats it as
		// actionable), so no per-row hint duplication is needed here.
	}

	const actions = row.createDiv({ cls: "engram-sync-center-issue-actions" });

	const openBtn = actions.createEl("button", { text: t("Open"), cls: "mod-cta" });
	openBtn.addEventListener("click", () => openFile(plugin, issue.path));

	const ignoreBtn = actions.createEl("button", { text: t("Ignore") });
	ignoreBtn.addEventListener("click", () => {
		void ignoreFilePermanently(plugin, issue.path, refresh);
	});
}

function renderIgnored(parent: HTMLElement, plugin: EngramSyncPlugin, refresh: () => void): void {
	const ignored = plugin.syncEngine.ignoredFiles.all();
	const section = parent.createDiv({ cls: "engram-sync-center-section" });
	sectionHeading(section, t("Ignored ({count})", { count: ignored.length }));

	const body = section.createDiv({ cls: "engram-sync-center-section-body" });
	if (ignored.length === 0) {
		body.createEl("p", {
			cls: "engram-sync-center-empty",
			text: t("No files ignored. Use the ignore button on a failure row to stop syncing it."),
		});
		return;
	}

	const list = body.createDiv({ cls: "engram-sync-center-issue-list" });
	for (const path of ignored) {
		renderIgnoredRow(list, plugin, refresh, path);
	}
}

function renderIgnoredRow(
	parent: HTMLElement,
	plugin: EngramSyncPlugin,
	refresh: () => void,
	path: string,
): void {
	const row = parent.createDiv({ cls: "engram-sync-center-issue-row" });

	const main = row.createDiv({ cls: "engram-sync-center-issue-main" });
	main.createDiv({ cls: "engram-sync-center-issue-path", text: path });

	const actions = row.createDiv({ cls: "engram-sync-center-issue-actions" });

	const openBtn = actions.createEl("button", { text: t("Open") });
	openBtn.addEventListener("click", () => openFile(plugin, path));

	const restoreBtn = actions.createEl("button", { text: t("Restore"), cls: "mod-cta" });
	restoreBtn.addEventListener("click", () => {
		void restoreFile(plugin, path, refresh);
	});
}

function openFile(plugin: EngramSyncPlugin, path: string): void {
	const file = plugin.app.vault.getFileByPath(normalizePath(path));
	if (!file) {
		new Notice(t("File not found locally: {path}", { path }));
		return;
	}
	void plugin.app.workspace.openLinkText(path, "");
}

async function ignoreFilePermanently(
	plugin: EngramSyncPlugin,
	path: string,
	refresh: () => void,
): Promise<void> {
	plugin.syncEngine.ignoredFiles.add(path);
	plugin.syncEngine.issues.clear(path);
	await plugin.persistEngineState();
	new Notice(t("Ignored {path} — won't sync until restored from Sync Center.", { path }));
	refresh();
}

async function restoreFile(
	plugin: EngramSyncPlugin,
	path: string,
	refresh: () => void,
): Promise<void> {
	plugin.syncEngine.ignoredFiles.remove(path);
	await plugin.persistEngineState();
	new Notice(t("Restored {path} — will sync on next push.", { path }));
	refresh();
}

const ACTIVITY_LIMIT = 50;

const RESULT_CLASS: Record<SyncLogEntry["result"], string> = {
	ok: "is-ok",
	error: "is-error",
	skipped: "is-skipped",
};

function renderActivity(parent: HTMLElement, plugin: EngramSyncPlugin, refresh: () => void): void {
	const section = parent.createDiv({ cls: "engram-sync-center-section" });
	const all = plugin.syncLog.entries();
	const heading = sectionHeading(section, t("Activity ({count})", { count: all.length }));
	if (all.length > 0) {
		heading.addButton((btn) =>
			btn.setButtonText(t("Clear")).onClick(() => {
				plugin.syncLog.clear();
				refresh();
			}),
		);
	}

	const body = section.createDiv({ cls: "engram-sync-center-section-body" });
	if (all.length === 0) {
		body.createEl("p", {
			cls: "engram-sync-center-empty",
			text: t("No activity yet. Push or pull to see entries here."),
		});
		return;
	}

	const list = body.createDiv({ cls: "engram-sync-center-activity-list" });
	const recent = all.slice(-ACTIVITY_LIMIT).reverse();
	for (const entry of recent) {
		renderActivityRow(list, entry);
	}
}

function renderActivityRow(parent: HTMLElement, entry: SyncLogEntry): void {
	// data-action: the label below is translated, so tests read the raw action here.
	const row = parent.createDiv({
		cls: `engram-sync-center-activity-row ${RESULT_CLASS[entry.result]}`,
		attr: { "data-action": entry.action },
	});
	row.createSpan({
		cls: "engram-sync-center-activity-icon",
		text: ACTION_ICONS[entry.action] ?? "?",
	});
	row.createSpan({ cls: "engram-sync-center-activity-action", text: actionLabel(entry.action) });
	row.createSpan({ cls: "engram-sync-center-activity-path", text: entry.path });
	row.createSpan({
		cls: "engram-sync-center-activity-time",
		text: formatRelative(entry.timestamp.getTime()),
	});
	if (entry.error) {
		// Free-form diagnostic text from the sync log, kept verbatim and marked English.
		const err = parent.createDiv({
			cls: "engram-sync-center-activity-error",
			attr: { lang: "en" },
		});
		err.setText(entry.error);
	}
}

function actionLabel(action: SyncLogEntry["action"]): string {
	switch (action) {
		case "push":
			return t("Pushed");
		case "pull":
			return t("Pulled");
		case "delete":
			return t("Deleted");
		case "conflict":
			return t("Conflict");
		case "skip":
			return t("Skipped");
		case "error":
			return t("Error");
	}
}

function renderStats(parent: HTMLElement, plugin: EngramSyncPlugin): void {
	const section = parent.createDiv({ cls: "engram-sync-center-section" });
	sectionHeading(section, t("Stats"));

	const body = section.createDiv({ cls: "engram-sync-center-section-body" });

	// ONE grid, every stat row a direct child of it, so every row-to-row gap is
	// the same. Two sibling grids looked right until you counted: rows inside a
	// grid were separated by the grid gap PLUS the stat padding, but the seam
	// between the two grids had only the padding, so one gap in the middle was
	// half-height. Wrapper divs flattened with `display: contents` fixed that,
	// but the Obsidian plugin scanner flags the property, so the async plan rows
	// are instead inserted BEFORE the first local row, which holds their spot
	// without any wrapper or placeholder node of its own.
	const grid = body.createDiv({ cls: "engram-sync-center-stats-grid" });

	const allFiles = plugin.app.vault.getFiles();
	let noteCount = 0;
	let attCount = 0;
	for (const f of allFiles) {
		if (!plugin.syncEngine.isSyncable(f)) continue;
		if (plugin.syncEngine.skipsUpload(f.path)) continue;
		if (plugin.syncEngine.isBinaryFile(f)) attCount++;
		else noteCount++;
	}

	// "Notes on this device" is rendered now and REMOVED again by renderPlanStats
	// if the server agrees with it. On a synced vault it repeated "Notes
	// stored", which is restatement; the count only carries information when it
	// DISAGREES, and a disagreement is exactly what a user needs to see. It is
	// created up front rather than after the fetch so a signed-out vault, where
	// no plan rows ever arrive, still gets its local count.
	//
	// Attachments stays in both places: the local row counts files, the plan row
	// measures bytes against a quota. Same subject, different questions.
	//
	// The remote vault NAME, not the local one. `app.vault.getName()` is the
	// Obsidian folder on disk, which is the one fact here that has nothing to
	// do with the account the rest of the panel describes. The two are often
	// different and the remote name is what everything above is counted
	// against.
	//
	// Vault ID is gone. It is an API header and log identifier, never anything
	// a user acts on, and it is still available where you would actually want
	// to copy it: as the tooltip on the vault name in the Connection tab
	// (`connection-sections.ts` renderVaultName).
	const localNotes = addStat(grid, t("Notes on this device"), String(noteCount));
	const localAtts = addStat(grid, t("Attachments on this device"), String(attCount));
	// Paint the cached name, then let the server correct it. The cache has no
	// invalidation of its own and the auth paths change vaults without ever
	// setting it, so reading it alone showed the PREVIOUS vault's name after a
	// re-point, indefinitely.
	const vaultEl = addStat(
		grid,
		t("Remote vault"),
		plugin.settings.remoteVaultName || t("not linked"),
	);
	void plugin.resolveRemoteVaultName().then((name) => {
		vaultEl.value.setText(name || t("not linked"));
	});

	renderPlanStats(grid, plugin, {
		localNoteCount: noteCount,
		localNotesRow: localNotes.row,
		localAttachmentCount: attCount,
		localAttachmentsRow: localAtts.row,
	});
}

/** Plan caps + current usage, folded into Stats.
 *
 *  Shown whenever the tier is known, NOT only when a cap is exceeded. A Free
 *  user at 300 of 2,000 otherwise sees nothing, and first learns the limit
 *  exists when a note create is refused.
 *
 *  Caps already reach the plugin on the channel join; usage does not, and it
 *  moves with every note written, so it is fetched here. Advisory only, per
 *  the endpoint's contract: nothing on the client gates on it. */
function renderPlanStats(
	grid: HTMLElement,
	plugin: EngramSyncPlugin,
	local: {
		localNoteCount: number;
		localNotesRow: HTMLElement;
		localAttachmentCount: number;
		localAttachmentsRow: HTMLElement;
	},
): void {
	// Plan state arrives over the channel, so it IS absent briefly after load
	// and permanently when signed out. No tier, no rows, no fetch.
	const tier = plugin.syncEngine?.getPlanState()?.tier;
	if (!tier) return;

	const api = plugin.api;
	if (!api?.getBillingUsage) return;

	void api
		.getBillingUsage()
		.then((data) => {
			// The attachment file count is folded INTO the quota row rather than
			// dropped: a count and a byte total are not comparable, so neither is
			// redundant, but they answer one question and belong on one line.
			const rows = planUsageRows(data, { localAttachmentCount: local.localAttachmentCount });
			if (rows.length === 0) return;
			for (const row of rows) addStat(grid, row.label, row.value, local.localNotesRow);

			// Drop the local note count once the server confirms it. Three rows
			// reading 311 taught the user nothing the first one had not; the local
			// number is only worth a row when it DISAGREES with the server, which
			// is the case that means something is not yet pushed.
			if (data.usage?.notes?.used === local.localNoteCount) local.localNotesRow.remove();
			// Unconditional: its number now lives in the merged Attachments row.
			// Only reached when that row exists, since a failed fetch skips this
			// whole block and leaves the local rows standing.
			if (rows.some((r) => r.label === t("Attachments"))) local.localAttachmentsRow.remove();
		})
		.catch(() => {
			// An advisory read failing must never look like a sync fault.
			addStat(grid, t("Plan usage"), "unavailable", local.localNotesRow);
		});
}

/** Returns both elements so a caller can correct the value, or drop the whole
 *  row, once a slower source answers — rather than re-rendering the panel. */
function addStat(
	parent: HTMLElement,
	label: string,
	value: string,
	before?: Node,
): { row: HTMLElement; value: HTMLElement } {
	const row = parent.createDiv({ cls: "engram-sync-center-stat" });
	// `insertBefore` THROWS when the reference node is no longer a child, and the
	// anchor the plan rows use is a row the same fill later removes. The `.catch`
	// arm runs after the `.then` arm, so a throw anywhere in that tail would
	// reach it with a detached anchor and the advisory row would be lost to an
	// unhandled rejection. Falling back to the end of the grid keeps it visible.
	if (before?.parentNode === parent) parent.insertBefore(row, before);
	row.createDiv({ cls: "engram-sync-center-stat-label", text: label });
	return { row, value: row.createDiv({ cls: "engram-sync-center-stat-value", text: value }) };
}

/** "3 min. ago" in the app's language. Intl owns the wording and the plural
 *  forms, so no catalog key is needed. */
export function formatRelative(timestamp: number): string {
	const seconds = Math.floor((Date.now() - timestamp) / 1000);
	let rtf: Intl.RelativeTimeFormat;
	try {
		rtf = new Intl.RelativeTimeFormat(currentLocale(), { style: "short" });
	} catch {
		// A code Intl does not know (it validates the tag) falls back to English.
		rtf = new Intl.RelativeTimeFormat("en", { style: "short" });
	}
	if (seconds < 60) return rtf.format(-seconds, "second");
	if (seconds < 3600) return rtf.format(-Math.floor(seconds / 60), "minute");
	if (seconds < 86400) return rtf.format(-Math.floor(seconds / 3600), "hour");
	return rtf.format(-Math.floor(seconds / 86400), "day");
}
