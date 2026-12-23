/**
 * A closed note's file is edited while offline and another device edits the
 * same note. Back online, the server's state arrives through the note's ROOM
 * (a syncStep2), not as a fan-out.
 *
 * The edit is only on disk then: a catch-up row had staged a convergence just
 * before the socket dropped, and a push waits for a staged convergence (#666).
 * The server's text was written over it, recorded as synced, and the held push
 * then skipped itself as an echo: gone everywhere, with no conflict copy.
 *
 * Real ProviderRegistry wired to the engine the way wiring.ts wires it, and a
 * server doc that answers the sync protocol.
 */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { toB64 } from "../src/crdt/wire";
import { BASE, device, OFF, PATH, REMOTE, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

test("an offline edit held back by a staged convergence survives the room's state", async () => {
	const d = await device();
	d.connect(false);
	// A row with the synced text and a newer hash (a lagged echo) stages a
	// convergence; its handshake can only be answered after the reconnect.
	await d.row(BASE, "s2", 2);
	await d.save(PATH, BASE + OFF);
	await tick(40);
	d.remote();

	d.connect(true);
	await waitFor(() => (d.disk.get(PATH) ?? "").includes(REMOTE), "the remote edit lands");
	await tick(60);

	expect(d.disk.get(PATH)).toBe(REMOTE + BASE + OFF);
	expect(d.text()).toBe(REMOTE + BASE + OFF);
	expect([...d.disk.keys()]).toEqual([PATH]); // merged, so no copy
});

test("an edit saved while the room's answer is on its way survives it", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.reg.enroll(d.id, "test");
	d.disk.set(PATH, BASE + OFF); // on disk, its modify event not handled yet
	await waitFor(() => (d.disk.get(PATH) ?? "").includes(REMOTE), "the remote edit lands");
	await tick(60);

	expect(d.disk.get(PATH)).toBe(REMOTE + BASE + OFF);
	expect(d.text()).toBe(REMOTE + BASE + OFF);
});

test("an edit saved during the room-free state read survives it", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.engine.setCrdtPorts({
		docState: async () => {
			await d.save(PATH, BASE + OFF);
			await tick(20); // past the debounce: the push is held by the stage
			return { b64: toB64(Y.encodeStateAsUpdate(d.server)), gen: 0 };
		},
	});
	d.reg.markSynced(d.id);
	await d.row(REMOTE + BASE, "s2", 2);
	await tick(60);

	expect(d.disk.get(PATH)).toBe(REMOTE + BASE + OFF);
	expect(d.text()).toBe(REMOTE + BASE + OFF);
	expect([...d.disk.keys()]).toEqual([PATH]);
});

test("a local edit already kept as a conflict copy is not merged in as well", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.disk.set(PATH, BASE + OFF);
	await d.row(REMOTE + BASE, "s2", 2);
	await waitFor(() => d.disk.get(PATH) !== BASE + OFF, "the server's text lands");
	await tick(60);

	expect(d.disk.get(PATH)).toBe(REMOTE + BASE);
	expect([...d.disk.values()].sort()).toEqual([REMOTE + BASE, BASE + OFF].sort());
	expect(d.text()).toBe(REMOTE + BASE);
});

test("a local edit the doc refuses is kept as a conflict copy", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.disk.set(PATH, BASE + OFF);
	d.reg.applyLocalEdit = async () => {
		throw new Error("ingest failed");
	};
	d.reg.enroll(d.id, "test");
	await waitFor(() => (d.disk.get(PATH) ?? "").includes(REMOTE), "the remote edit lands");

	expect([...d.disk.values()].sort()).toEqual([REMOTE + BASE, BASE + OFF].sort());
});

test("nothing is written over an edit that can be neither merged nor copied", async () => {
	const d = await device();
	d.connect(true);
	d.remote();
	d.disk.set(PATH, BASE + OFF);
	d.reg.applyLocalEdit = async () => {
		throw new Error("ingest failed");
	};
	d.engine.writeDriftConflictCopy = async () => {
		throw new Error("disk full");
	};
	d.reg.enroll(d.id, "test");
	await tick(60);

	expect(d.disk.get(PATH)).toBe(BASE + OFF);
});
