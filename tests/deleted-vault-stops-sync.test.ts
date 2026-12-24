/**
 * A vault deleted on the server must end sync for it (prod, 2026-12-23).
 *
 * The server refused the device's channel join with `vault_not_found`, and the
 * plugin read that as "no live sync here" and kept its vault. Attachments go
 * over HTTP and never look at the channel, so it kept uploading to a vault that
 * was gone: about 6,500 refused uploads a day.
 */
import { describe, expect, mock, test } from "bun:test";
import { isRetryableJoinReason, NoteChannel } from "../src/channel";
import EngramSyncPlugin from "../src/main";
import { channelConnectionKey } from "../src/sync-fingerprint";

function refusedChannel(current = "v1") {
	const channel = new NoteChannel("http://localhost:4000", "key", "u1", "v1");
	channel.currentVaultId = () => current;
	const onVaultRefused = mock(() => {});
	channel.onVaultRefused = onVaultRefused;
	const refuse = (topic: string, reason: string) =>
		(channel as any).handleMessage(
			JSON.stringify([
				"3",
				"3",
				topic,
				"phx_reply",
				{ status: "error", response: { reason } },
			]),
		);
	return { refuse, onVaultRefused };
}

describe("a join refused with vault_not_found", () => {
	test.each(["sync:u1:v1", "crdt:u1:v1"])("on %s reports the vault", (topic) => {
		const ch = refusedChannel();
		ch.refuse(topic, "vault_not_found");
		expect(ch.onVaultRefused).toHaveBeenCalledTimes(1);
	});

	test("any other refusal says nothing about the vault", () => {
		const ch = refusedChannel();
		ch.refuse("crdt:u1:v1", "rate_limited");
		expect(ch.onVaultRefused).not.toHaveBeenCalled();
	});

	test("a late refusal for the previous vault is ignored", () => {
		const ch = refusedChannel("v2");
		ch.refuse("sync:u1:v1", "vault_not_found");
		expect(ch.onVaultRefused).not.toHaveBeenCalled();
	});

	// Or one failed vault check would leave the device on the dead vault.
	test("is retried, so a failed check gets another chance", () => {
		expect(isRetryableJoinReason("vault_not_found")).toBe(true);
	});
});

function plugin(listVaults: () => Promise<Array<{ id: string }>>) {
	const calls: string[] = [];
	const step = (name: string) => mock(() => void calls.push(name));
	const p = Object.assign(Object.create(EngramSyncPlugin.prototype), {
		healingVault: false,
		unloaded: false,
		settings: { vaultId: "v1", remoteVaultName: "Gone" },
		api: { listVaults: mock(listVaults), setVaultId: mock() },
		noteStream: { disconnect: step("disconnect") },
		openPreviewModal: null,
		syncEngine: {
			setSyncBlocked: step("block"),
			dropHeldDeletes: step("drop"),
			getLastSync: () => "",
			resetForVaultChange: mock(async () => {}),
		},
		savePluginData: mock(async () => {}),
		doSyncWithFirstSyncCheck: mock(async () => void calls.push("picker")),
	});
	return { p, calls };
}

describe("unlinking a vault that is gone", () => {
	test("stops the channel and all sync, then asks for another vault", async () => {
		const { p, calls } = plugin(async () => [{ id: "other" }]);
		await p.unlinkVaultIfGone();
		expect(p.settings.vaultId).toBeNull();
		expect(calls).toEqual(["disconnect", "block", "picker"]);
		// An unlisted vault may be one this login lost access to: its queued
		// deletes stay held, for when it is picked again.
		expect(p.syncEngine.dropHeldDeletes).not.toHaveBeenCalled();
	});

	test("both topics refused at once: one check, one picker", async () => {
		const { p, calls } = plugin(async () => []);
		await Promise.all([p.unlinkVaultIfGone(), p.unlinkVaultIfGone()]);
		expect(p.api.listVaults).toHaveBeenCalledTimes(1);
		expect(calls.filter((c) => c === "picker")).toHaveLength(1);
	});

	test("the vault is still listed: nothing changes", async () => {
		const { p, calls } = plugin(async () => [{ id: "v1" }]);
		await p.unlinkVaultIfGone();
		expect(p.settings.vaultId).toBe("v1");
		expect(calls).toEqual([]);
	});

	test("the check failed: keep the vault, and the next refusal checks again", async () => {
		let up = false;
		const { p } = plugin(async () => {
			if (!up) throw new Error("offline");
			return [];
		});
		await p.unlinkVaultIfGone();
		expect(p.settings.vaultId).toBe("v1");
		up = true;
		await p.unlinkVaultIfGone();
		expect(p.settings.vaultId).toBeNull();
	});

	test("the user picked another vault during the check: that one is kept", async () => {
		const { p, calls } = plugin(async () => {
			p.settings.vaultId = "v2";
			return [{ id: "v2" }];
		});
		await p.unlinkVaultIfGone();
		expect(p.settings.vaultId).toBe("v2");
		expect(calls).toEqual([]);
	});

	test("a delete announced during the check unlinks once", async () => {
		const { p, calls } = plugin(async () => {
			await p.unlinkDeletedVault("v1");
			return [];
		});
		await p.unlinkVaultIfGone();
		expect(calls.filter((c) => c === "picker")).toHaveLength(1);
	});
});

// The unlink used to leave the closed channel in place, and picking the same
// vault again (restored from trash) reused it: live sync stayed off.
test.each(["v1", "v2"])("picking %s after v1 was unlinked connects again", async (pick) => {
	const p = Object.assign(Object.create(EngramSyncPlugin.prototype), {
		settings: { apiUrl: "http://x", apiKey: "k", vaultId: "v1", remoteVaultName: "V" },
		healingVault: false,
		unloaded: false,
		deviceId: "d",
		channelEpoch: 1,
		api: { setVaultId: mock() },
		noteStream: { disconnect: mock() },
		everConnected: true,
		liveConnected: false,
		openPreviewModal: null,
		syncEngine: {
			setSyncBlocked: mock(),
			getLastSync: () => "",
			resetForVaultChange: mock(async () => {}),
			updateSettings: mock(),
			setCrdtJoinRejected: mock(),
			setCrdtPorts: mock(),
			getStatus: () => ({}),
			folderOps: { onSyncStatus: mock() },
		},
		savePluginData: mock(async () => {}),
		doSyncWithFirstSyncCheck: mock(async () => {}),
		connectChannel: mock(),
		updateStatusBar: mock(),
	});
	p.liveChannelKey = p.crdtStackKey = channelConnectionKey(p.settings);
	await p.unlinkDeletedVault("v1");
	expect(p.channelEpoch).toBe(2); // a connect in flight for v1 gives up
	await p.switchVault(pick);
	p.setupNoteStream();
	expect(p.connectChannel).toHaveBeenCalledTimes(1);
});
