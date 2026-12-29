import { t } from "./i18n";

// What the user hears when "Pull all" or "Push all, delete remote" did not do
// all of it. The engine keeps one per run (`pullProblem`, `replaceProblem`).

export const gateClosed = () =>
	t("Engram: sync is not set up yet, so nothing in this vault will sync.");

export const vaultSwitched = () =>
	t("The sync stopped because you switched to another vault. Run it again if you still want it.");

export const pullBusy = (wipe: boolean) =>
	wipe
		? t("Nothing was deleted: another sync is still running. Try again when it finishes.")
		: t("Pull all aborted: another sync is running. Try again when it finishes.");

export const pullListUnread = () =>
	t("Nothing was deleted: the full list of notes could not be read from the server. Try again.");

export const pullPartial = () =>
	t(
		"Only part of the vault was pulled: the full list could not be read from the server. Try again.",
	);

export const pullFilesFailed = (pulled: number, count: number) =>
	t(
		"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.",
		{ pulled, count },
	);

export const pullExtrasLeft = (pulled: number, count: number) =>
	t(
		"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.",
		{ pulled, count },
	);

export const replaceListUnread = () =>
	t(
		"Your files were uploaded, but nothing was deleted on the server because its full list could not be read. Run it again.",
	);

export const replaceDeletesFailed = (count: number) =>
	t("Engram Sync: {count} notes on the server could not be deleted. Run it again.", {
		count,
	});

export const replaceKept = (count: number) =>
	t(
		"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.",
		{ count },
	);
