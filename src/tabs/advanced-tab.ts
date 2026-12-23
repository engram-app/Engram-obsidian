import { Notice, Setting } from "obsidian";
import { t, tInto } from "../i18n";
import { countFiles, findMachineFolders } from "../machine-folders";
import type { EngramSyncSettings } from "../types";
import type { TabContext } from "./types";

/** Directories that should never be synced — detect and warn if found in vault. */
/** Resolved per call, never as a module-scope literal: a literal is
 *  evaluated once at bundle load and freezes to whichever language was active
 *  then. */
function problematicDirs() {
	return [
		{ pattern: "node_modules/", label: "node_modules", desc: t("Node.js dependencies") },
		{ pattern: ".venv/", label: ".venv", desc: t("Python virtual environment") },
		{ pattern: "venv/", label: "venv", desc: t("Python virtual environment") },
		{ pattern: "__pycache__/", label: "__pycache__", desc: t("Python bytecode cache") },
		{ pattern: "vendor/", label: "vendor", desc: t("Vendored dependencies") },
		{ pattern: ".gradle/", label: ".gradle", desc: t("Gradle build cache") },
		{ pattern: "target/", label: "target", desc: t("Rust/Java build output") },
		{ pattern: "build/", label: "build", desc: t("Build output") },
		{ pattern: ".next/", label: ".next", desc: t("Next.js build output") },
		{ pattern: "dist/", label: "dist", desc: t("Distribution build output") },
		{ pattern: ".cargo/", label: ".cargo", desc: t("Cargo cache") },
		{ pattern: "Pods/", label: "Pods", desc: t("CocoaPods dependencies") },
		{ pattern: ".dart_tool/", label: ".dart_tool", desc: t("Dart tool cache") },
		{ pattern: ".cache/", label: ".cache", desc: t("Generic cache directory") },
	];
}

export function renderAdvancedTab(ctx: TabContext): void {
	const { containerEl, app, plugin, redisplay } = ctx;

	// ── Ignore patterns ──
	new Setting(containerEl).setName(t("Ignore patterns")).setHeading();

	renderIgnoreWarnings(containerEl, app, plugin, redisplay);

	const ignoreSetting = new Setting(containerEl)
		.setName(t("Custom patterns"))
		.setDesc(
			t(
				"Paths to skip (one per line). Folder patterns end with /. Built-in: {configDir}/, .trash/, .git/",
				{ configDir: app.vault.configDir },
			),
		)
		.addTextArea((text) => {
			text.setPlaceholder("drafts/\nsecret.md")
				.setValue(plugin.settings.ignorePatterns)
				.onChange(async (value) => {
					plugin.settings.ignorePatterns = value;
					await plugin.saveSettings();
				});
			text.inputEl.rows = 6;
			text.inputEl.addClass("engram-ignore-textarea");
		});
	ignoreSetting.settingEl.addClass("engram-ignore-setting");

	// ── Diagnostics ──
	new Setting(containerEl).setName(t("Diagnostics")).setHeading();

	new Setting(containerEl)
		.setName(t("Diagnostics"))
		.setDesc(
			t(
				"Send detailed sync, vault, and connection activity to the server for troubleshooting, with distributed tracing on requests. Metadata only, never note content. Turns itself off after 24 hours.",
			),
		)
		.addToggle((toggle) =>
			toggle.setValue(plugin.settings.diagnosticsEnabled).onChange(async (value) => {
				plugin.settings.diagnosticsEnabled = value;
				await plugin.saveSettings();
			}),
		);

	new Setting(containerEl)
		.setName(t("Diagnostics detail"))
		.setDesc(
			t(
				"Minimum severity that ships while diagnostics are on. Higher levels send fewer lines. Default: Warnings and errors.",
			),
		)
		.addDropdown((dropdown) =>
			dropdown
				.addOptions({
					error: t("Errors only"),
					warn: t("Warnings and errors (default)"),
					info: t("Info"),
					debug: t("Debug (verbose)"),
				})
				.setValue(plugin.settings.remoteLogLevel)
				.onChange(async (value) => {
					plugin.settings.remoteLogLevel = value as EngramSyncSettings["remoteLogLevel"];
					await plugin.saveSettings();
				}),
		);

	// ── About ──
	new Setting(containerEl).setName(t("About")).setHeading();

	const aboutList = containerEl.createEl("ul", { cls: "engram-about-list" });

	const versionItem = aboutList.createEl("li");
	tInto(versionItem, "Version: {version}", "version", (item) => {
		item.createSpan({ text: plugin.manifest.version });
	});

	const repoItem = aboutList.createEl("li");
	tInto(repoItem, "Source: {link}", "link", (item) => {
		item.createEl("a", {
			text: "github.com/engram-app/Engram-obsidian",
			href: "https://github.com/engram-app/Engram-obsidian",
		});
	});

	const licenseItem = aboutList.createEl("li");
	licenseItem.createSpan({ text: t("License: {name}", { name: "MIT" }) });
}

/** What the upload rules skip (machine-folders.ts) with the reason and a way to
 *  sync it anyway, what the user already allowed, and folders whose name alone
 *  is only a hint, so they sync until the user ignores them. */
function renderIgnoreWarnings(
	containerEl: HTMLElement,
	app: TabContext["app"],
	plugin: TabContext["plugin"],
	redisplay: () => void,
): void {
	const engine = plugin.syncEngine;
	const allowed = plugin.settings.syncAnywayFolders;

	const row = (path: string, files: number, desc: string): Setting => {
		const setting = new Setting(containerEl)
			.setName(
				t("⚠ Detected: {label}/ ({formatted} files)", {
					label: path,
					// `count` selects the plural category and must stay numeric;
					// `formatted` is what the sentence prints.
					count: files,
					formatted: files.toLocaleString(),
				}),
			)
			.setDesc(desc);
		setting.settingEl.addClass("engram-status-warning");
		return setting;
	};
	const addIgnoreButton = (setting: Setting, pattern: string) =>
		setting.addButton((btn) =>
			btn
				.setButtonText(t("Add to ignores"))
				.setCta()
				.onClick(async () => {
					const current = plugin.settings.ignorePatterns.trim();
					plugin.settings.ignorePatterns = current ? `${current}\n${pattern}` : pattern;
					await plugin.saveSettings();
					new Notice(t("Added {pattern} to ignore patterns", { pattern }));
					redisplay();
				}),
		);
	const setAllowed = async (folders: string[]) => {
		plugin.settings.syncAnywayFolders = folders;
		await plugin.saveSettings();
		redisplay();
	};

	const skipped = findMachineFolders(app.vault.getRoot(), (p) => engine.machineFolder(p));
	for (const { root, evidence, files } of skipped) {
		if (engine.shouldIgnore(`${root}/`)) continue;
		const why = evidence
			? t(
					"New files here are not uploaded: {file} shows that a tool made this folder. Files already synced keep syncing.",
					{ file: evidence },
				)
			: t(
					"New files here are not uploaded: only tools use this folder name. Files already synced keep syncing.",
				);
		const setting = row(root, files, why).addButton((btn) =>
			btn
				.setButtonText(t("Sync anyway"))
				.onClick(() => setAllowed([...plugin.settings.syncAnywayFolders, root])),
		);
		addIgnoreButton(setting, `${root}/`);
	}

	for (const path of allowed) {
		new Setting(containerEl)
			.setName(`${path}/`)
			.setDesc(t("A tool made this folder. It syncs because you chose to sync it."))
			.addButton((btn) =>
				btn
					.setButtonText(t("Skip new files"))
					.onClick(() =>
						setAllowed(plugin.settings.syncAnywayFolders.filter((p) => p !== path)),
					),
			);
	}

	for (const dir of problematicDirs()) {
		if (plugin.settings.ignorePatterns.includes(dir.pattern)) continue;
		if (allowed.includes(dir.label) || engine.machineFolder(dir.label)) continue;
		const folder = app.vault.getFolderByPath(dir.label);
		if (!folder) continue;
		addIgnoreButton(
			row(
				dir.label,
				countFiles(folder),
				t("{desc} — should not be synced", { desc: dir.desc }),
			),
			dir.pattern,
		);
	}
}
