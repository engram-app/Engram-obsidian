/**
 * Every vault-changing path in main.ts moves `settings.vaultId` and wipes the
 * engine's per-vault state BEFORE it disconnects the old socket. Frames the old
 * vault's topics deliver in that window used to reach the engine as the new
 * vault's: a note_changed upsert bound the old vault's note id there, a delete
 * trashed the same-named file, a vault_deleted healed the wrong vault.
 */
import { describe, expect, mock, test } from "bun:test";
import { NoteChannel } from "../src/channel";

function channelOn(vault: string, current: () => string | null) {
	const channel = new NoteChannel("http://localhost:4000", "key", "u1", vault);
	channel.currentVaultId = current;
	const onEvent = mock(() => {});
	const onDocReady = mock(() => {});
	const onVaultDeleted = mock(() => {});
	channel.onEvent = onEvent;
	channel.onCrdtDocReady = onDocReady;
	channel.onVaultDeleted = onVaultDeleted;
	const deliver = (topic: string, event: string, payload: Record<string, unknown>) =>
		(channel as any).handleMessage(JSON.stringify([null, null, topic, event, payload]));
	return { deliver, onEvent, onDocReady, onVaultDeleted };
}

const upsert = { event_type: "upsert", path: "a.md", id: "v1-note" };

describe("frames from a vault that is no longer active are dropped", () => {
	test("old-vault broadcasts after the switch never reach the engine", () => {
		let current = "v1";
		const ch = channelOn("v1", () => current);
		current = "v2";
		ch.deliver("sync:u1:v1", "note_changed", upsert);
		ch.deliver("crdt:u1:v1", "crdt_doc_ready", { doc_id: "v1-note", path: "a.md" });
		ch.deliver("sync:u1:v1", "vault_deleted", {});

		expect(ch.onEvent).not.toHaveBeenCalled();
		expect(ch.onDocReady).not.toHaveBeenCalled();
		expect(ch.onVaultDeleted).not.toHaveBeenCalled();
	});

	test("the active vault's broadcasts still arrive", () => {
		const ch = channelOn("v1", () => "v1");
		ch.deliver("sync:u1:v1", "note_changed", upsert);
		ch.deliver("crdt:u1:v1", "crdt_doc_ready", { doc_id: "v1-note", path: "a.md" });

		expect(ch.onEvent).toHaveBeenCalledTimes(1);
		expect(ch.onDocReady).toHaveBeenCalledTimes(1);
	});
});
