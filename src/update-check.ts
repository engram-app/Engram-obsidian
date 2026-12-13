import { requestUrl } from "obsidian";
import { withTimeout } from "./api";
import { isNewerVersion } from "./version-compare";

/** Raw manifest on the default branch — the same file Obsidian's own community
 *  updater reads to detect the latest version. No auth, works on mobile. */
export const MANIFEST_URL =
	"https://raw.githubusercontent.com/engram-app/Engram-obsidian/master/manifest.json";

/** Fetch the published manifest and return the newer version string, or null
 *  if up to date / unreachable. Never throws — an update nudge must not be able
 *  to disrupt plugin load. */
export async function checkForPluginUpdate(currentVersion: string): Promise<string | null> {
	try {
		const resp = await withTimeout(
			requestUrl({ url: MANIFEST_URL, method: "GET", throw: false }),
			10_000,
		);
		if (resp.status !== 200) return null;
		const latest = (resp.json as { version?: unknown } | undefined)?.version;
		return typeof latest === "string" && isNewerVersion(latest, currentVersion) ? latest : null;
	} catch {
		return null;
	}
}
