/** One synced note with properties on one device (./room-device.ts), and the same
 *  note open in an editor (./open-editor.ts), for the tests of property edits. */
import { expect } from "bun:test";
import * as Y from "yjs";
import { openEditors } from "./open-editor";
import { device, PATH, tick } from "./room-device";

export type Change = (fm: Y.Map<string>, order: Y.Array<string>) => void;

export async function online(d: any) {
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await tick(200);
}

/** The other device sets a property, or takes it out. */
export const set =
	(key: string, value: string): Change =>
	(fm, order) => {
		if (!fm.has(key)) order.push([key]);
		fm.set(key, value);
	};
export const drop =
	(key: string): Change =>
	(fm, order) => {
		fm.delete(key);
		order.delete(order.toArray().indexOf(key), 1);
	};

/** A note at `first`, saved as `then`, and a restart: its merge base is known.
 *  `serverId`: the client id of the other device, which decides whose value stays. */
export async function syncedNote(first: string, then: string, serverId?: number) {
	const d: any = await device(first);
	if (serverId !== undefined) d.server.clientID = serverId;
	await online(d);
	await d.save(PATH, then);
	await tick(150);
	await d.restart();
	await online(d);
	const remote = (change: Change) =>
		d.server.transact(() =>
			change(d.server.getMap("frontmatter"), d.server.getArray("frontmatter_order")),
		);
	/** What the server has comes in, after `change` if there is one. */
	const arrives = async (change?: Change) => {
		if (change) remote(change);
		await d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(d.server)).catch(() => {});
		await tick(200);
	};
	return { d, remote, arrives };
}

/** The note of `d` in an editor. `opts`: see `openEditors`. */
export async function openNote(d: any, opts: Parameters<typeof openEditors>[1] = {}) {
	const { open, end } = openEditors(d, opts);
	const pane = open(PATH);
	await tick(60);
	const swap = (old: string, text: string) => {
		const at = pane.text().indexOf(old);
		expect(at).toBeGreaterThanOrEqual(0);
		pane.type(at, text, at + old.length);
	};
	const save = async () => {
		pane.save();
		await tick(150);
	};
	const close = async () => {
		pane.close();
		await tick(150);
		end();
	};
	return { pane, swap, save, close };
}
