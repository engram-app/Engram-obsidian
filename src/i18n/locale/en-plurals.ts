import type { Dict } from "..";

/**
 * English singular forms.
 *
 * Every key here is its own plural ("files"), which is what the call site
 * passes, so `other` never needs an entry: a miss falls through to the key.
 * Only `one` differs from the key, so only `one` is listed.
 */
const enPlurals: Dict = {
	"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.":
		{
			one: "Engram found {count} file that was imported from outside your vault into the {folders} folder by a sync bug, now fixed.",
		},
	"{count} files already up to date": {
		one: "{count} file already up to date",
	},
	"Engram Sync: pulled {pulled}, but {count} local extras could not be deleted. Open the sync log for details.":
		{
			one: "Engram Sync: pulled {pulled}, but {count} local extra could not be deleted. Open the sync log for details.",
		},
	"Engram Sync: {count} notes on the server could not be deleted. Run it again.": {
		one: "Engram Sync: {count} note on the server could not be deleted. Run it again.",
	},
	"Engram Sync: {count} items on the server were kept because they may have changed on this device during the sync. Delete the ones you do not want.":
		{
			one: "Engram Sync: {count} item on the server was kept because it may have changed on this device during the sync. Delete it if you do not want it.",
		},
	"Engram Sync: pulled {pulled}, but {count} files could not be pulled. Open the sync log for details.":
		{
			one: "Engram Sync: pulled {pulled}, but {count} file could not be pulled. Open the sync log for details.",
		},
	"Engram Sync: pushed {count} files": {
		one: "Engram Sync: pushed {count} file",
	},
	"Engram Sync: pulled {count} files from server": {
		one: "Engram Sync: pulled {count} file from server",
	},
	"Engram Sync: pulled {count} changes": {
		one: "Engram Sync: pulled {count} change",
	},
	"Engram: {count} files failed to sync{detail} — open Sync Center": {
		one: "Engram: {count} file failed to sync{detail} — open Sync Center",
	},
	"Engram: {count} attachments skipped. See Sync Center for why.": {
		one: "Engram: {count} attachment skipped. See Sync Center for why.",
	},
	"Engram: plan upgraded — syncing {count} attachments…": {
		one: "Engram: plan upgraded — syncing {count} attachment…",
	},
	"{count} attachments will be skipped: this server only accepts text files.": {
		one: "{count} attachment will be skipped: this server only accepts text files.",
	},
	"{count} conflicts need resolution": {
		one: "{count} conflict needs resolution",
	},
	"{count} attachments skipped. See Sync Center.": {
		one: "{count} attachment skipped. See Sync Center.",
	},
	"{count} files queued": {
		one: "{count} file queued",
	},
	"{count} attempts": {
		one: "{count} attempt",
	},
	// UI strings (third pass)
	"{count} files": {
		one: "{count} file",
	},
	"{count} need attention": {
		one: "{count} needs attention",
	},
	"{count} conflicts to resolve.": {
		one: "{count} conflict to resolve.",
	},
	"Delete all {count} files currently on the server": {
		one: "Delete all {count} file currently on the server",
	},
	"Upload {count} files from this vault": {
		one: "Upload {count} file from this vault",
	},
	"Delete all {count} files in this vault": {
		one: "Delete all {count} file in this vault",
	},
	"Download {count} files from the server": {
		one: "Download {count} file from the server",
	},
	"{count} notes": {
		one: "{count} note",
	},
	"{count} attachments": {
		one: "{count} attachment",
	},
	"Deleting {count} local files.": {
		one: "Deleting {count} local file.",
	},
	// UI strings (fourth pass)
	"Engram: ⚠ {count} sync errors": {
		one: "Engram: ⚠ {count} sync error",
	},
	"Showing {count} entries": {
		one: "Showing {count} entry",
	},
	"({count} errors)": {
		one: "({count} error)",
	},
	"Engram: {count} notes have frontmatter problems. Open Sync Center to fix.": {
		one: "Engram: {count} note has frontmatter problems. Open Sync Center to fix.",
	},
	'Engram: the server had a different version of {count} notes. Your versions are in "{folder}".':
		{
			one: 'Engram: the server had a different version of {count} note. Your version is in "{folder}".',
		},
	'Engram: the server had a different version of {count} files. Your versions are in "{folder}".':
		{
			one: 'Engram: the server had a different version of {count} file. Your version is in "{folder}".',
		},
	// English does not inflect these, but most locales do (ru: "1 повторяется",
	// "5 повторяются"), so they are plurals: the translator gets every form.
	"{count} missing on server": { one: "{count} missing on server" },
	"{count} diverged": { one: "{count} diverged" },
	"{count} only on server": { one: "{count} only on server" },
	"{label} ({count} queued)": { one: "{label} ({count} queued)" },
	"Engram: offline ({count} queued)": { one: "Engram: offline ({count} queued)" },
	"{count} files not included in your plan": { one: "{count} file not included in your plan" },
	"{count} retrying": { one: "{count} retrying" },
	"{count} ignored": { one: "{count} ignored" },
	"{count} queued — {reason}": { one: "{count} queued — {reason}" },
	"Will upload {count} files.": { one: "Will upload {count} file." },
	"Will download {count} files.": { one: "Will download {count} file." },
	"Uploading {count}.": { one: "Uploading {count}." },
	"Downloading {count}.": { one: "Downloading {count}." },
	"Deleting {count} on the cloud.": { one: "Deleting {count} on the cloud." },
	"✓ {count} synced": { one: "✓ {count} synced" },
	"⤳ {count} skipped": { one: "⤳ {count} skipped" },
	"✕ {count} failed": { one: "✕ {count} failed" },
	'{count} failed. Run "{command}" for details.': {
		one: '{count} failed. Run "{command}" for details.',
	},
	"{count} files could not be placed here: this device already has files with the same names, apart from upper and lower case letters. See the Sync Center.":
		{
			one: "{count} file could not be placed here: this device already has a file with the same name, apart from upper and lower case letters. See the Sync Center.",
		},
	"{count} files are outside your vault, so they stay on this device and no longer sync. You can restore them in the Sync Center.":
		{
			one: "{count} file is outside your vault, so it stays on this device and no longer syncs. You can restore it in the Sync Center.",
		},
	"{count} files are outside your vault, so Engram did not rename them. See the Sync Center.": {
		one: "{count} file is outside your vault, so Engram did not rename it. See the Sync Center.",
	},
};

export default enPlurals;
