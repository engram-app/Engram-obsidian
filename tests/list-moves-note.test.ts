/** Another device's rename can come in through the shared path list first. The
 *  list only records the move; the note's row, which comes later, finds the id at
 *  its new path already. The file still has to go there (#913). */
import { expect, test } from "bun:test";
import * as Y from "yjs";
import { FILEMETA_MAP } from "../src/crdt/index-room";
import { makeServer, movingDevice } from "./helpers/moving-device";
import { tick } from "./helpers/room-device";

const TEXT = "one\ntwo\n";

/** The list says `note` is at `to`, as another device wrote it there. */
function listMoves(d: any, id: string, from: string, to: string) {
	const mine = d.map.store.doc as Y.Doc;
	const peer = new Y.Doc();
	const list = peer.getMap(FILEMETA_MAP);
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(mine));
	if (!list.has(from)) list.set(from, { note_id: id });
	Y.applyUpdate(mine, Y.encodeStateAsUpdate(peer));
	peer.transact(() => {
		list.set(to, { note_id: id });
		list.delete(from);
	});
	Y.applyUpdate(mine, Y.encodeStateAsUpdate(peer));
	expect(d.map.pathForId(id)).toBe(to);
}

for (const to of ["b.md", "moved/b.md"])
	test(`the path list moves a note to ${to}, then its row comes: the file goes there`, async () => {
		const server = makeServer(`list-moves-${to}`, { "a.md": TEXT });
		const d: any = await movingDevice(server, () => 1);
		const note = [...server.notes.values()][0] as any;
		const file = d.engine.app.vault.getFileByPath("a.md");
		listMoves(d, note.id, "a.md", to);
		server.renameNote(note, to, false);
		await d.catchUp();
		await tick(60);
		expect([...d.disk]).toEqual([[to, TEXT]]);
		expect(d.engine.app.vault.getFileByPath(to)).toBe(file);
		await d.end();
	});
