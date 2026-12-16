import { Notice } from "obsidian";
import type { EngramApi } from "./api";
import { t } from "./i18n";
import { rlog } from "./remote-log";

/** First backend release whose `/socket` reads the credential from the
 *  `sec-websocket-protocol` header: the one that ships engram-app/Engram#2967.
 *  0.112.0 through 0.113.1 set `auth_token` where Phoenix ignores it (#2915),
 *  so they refuse every handshake from this plugin while REST keeps working.
 *  0.114.0 shipped #2967 but answered a malformed header with a 500; 0.114.1
 *  (#2969) is the first prod release with the header path finished. */
export const MIN_SERVER_VERSION = "0.114.1";

let notified = false;

/** After a refused socket handshake: learn the backend's release and, if it
 *  is known to predate MIN_SERVER_VERSION, tell the user once per session.
 *  Unknown versions stay quiet: a deploy blip must not read as "too old". */
export async function checkServerTooOldForSocket(
	api: Pick<EngramApi, "learnServerVersion" | "serverOlderThan" | "knownServerVersion">,
): Promise<void> {
	await api.learnServerVersion();
	if (notified || !api.serverOlderThan(MIN_SERVER_VERSION)) return;
	notified = true;
	const version = api.knownServerVersion() ?? "unknown";
	rlog().warn(
		"lifecycle",
		`server ${version} is older than ${MIN_SERVER_VERSION}: socket handshake refused, sync cannot connect`,
	);
	new Notice(
		t(
			"Engram: your server runs version {version}, which is too old for this plugin, so sync cannot connect. Update the server to {min} or newer.",
			{ version, min: MIN_SERVER_VERSION },
		),
		0,
	);
}

/** Test hook: re-arm the once-per-session notice. */
export function resetServerTooOldNotice(): void {
	notified = false;
}
