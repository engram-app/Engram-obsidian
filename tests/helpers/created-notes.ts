/** The server's side of the notes a `device` (./room-device.ts) makes itself,
 *  such as a conflict copy, beside the one note it starts with. Answers as the
 *  backend's `crdt_create` does: a taken path gives the note that is there and
 *  `occupied`, a free one a new note under the asked id. */
import * as Y from "yjs";
import { projectNoteDoc } from "../../src/crdt/frontmatter-codec";
import { fromB64, toB64 } from "../../src/crdt/wire";
import { fnv1a } from "../../src/sync";
import { updateOf } from "./moving-device";
import { PATH, upsertChange } from "./room-device";

/** Does the server hold exactly this frame, its text and its history? */
function holdsFrame(server: Y.Doc, update: Uint8Array): boolean {
	const [frame, both] = [new Y.Doc(), new Y.Doc()];
	Y.applyUpdate(frame, update);
	Y.applyUpdate(both, Y.encodeStateAsUpdate(server));
	Y.applyUpdate(both, update);
	const text = projectNoteDoc(server);
	return projectNoteDoc(frame) === text && projectNoteDoc(both) === text;
}

type Online = <T>(answer: () => T) => Promise<T>;

export function createdNotes(d: { id: string; rooms: Map<string, Y.Doc> }, nextSeq: () => number) {
	const made = new Map<string, { path: string; seq: number }>();
	const docOf = (id: string): Y.Doc => {
		const doc = d.rooms.get(id);
		if (!doc) throw new Error("note_not_found");
		return doc;
	};
	const hash = (id: string) => `s${fnv1a(projectNoteDoc(docOf(id)))}`;
	const notes = {
		create: (id: string, path: string, b64?: string) => {
			const update = b64 === undefined ? null : updateOf(b64);
			const there = path === PATH ? d.id : [...made].find(([, n]) => n.path === path)?.[0];
			if (there !== undefined) {
				const held = there === id && !!update && holdsFrame(docOf(id), update);
				const genesisOutcome = held ? ("stored" as const) : ("occupied" as const);
				return { docId: there, seeded: held, genesisOutcome };
			}
			// The backend moves the note then. No test here renames one.
			if (d.rooms.has(id)) throw new Error(`a create would move ${id} to ${path}`);
			const doc = new Y.Doc();
			if (update) Y.applyUpdate(doc, update);
			d.rooms.set(id, doc);
			const row = { path, seq: nextSeq() };
			made.set(id, row);
			doc.on("update", () => {
				row.seq = nextSeq();
			});
			const genesisOutcome = update ? ("stored" as const) : ("absent" as const);
			return { docId: id, seeded: !!update, genesisOutcome };
		},
		state: (id: string) => ({
			b64: toB64(Y.encodeStateAsUpdate(docOf(id))),
			head: hash(id),
			gen: 0,
		}),
		update: (id: string, b64: string) => {
			Y.applyUpdate(docOf(id), fromB64(b64));
			return { head: hash(id) };
		},
		/** The feed's rows for them. */
		rows: () =>
			[...made].map(([id, { path, seq }]) =>
				upsertChange(id, path, projectNoteDoc(docOf(id)), hash(id), seq),
			),
	};
	return {
		...notes,
		/** The engine's way to this server. `online` runs each answer, or refuses it.
		 *  `changes` are the feed's rows. */
		ports: (
			online: Online = async (answer) => answer(),
			changes: () => any[] = notes.rows,
		) => ({
			create: (id: string, path: string, b64?: string) =>
				online(() => notes.create(id, path, b64)),
			enqueue: () => {},
			catchupSince: (cursor: any) =>
				online(() => ({
					changes: changes().filter(
						(row) => row.seq > Number(cursor?.seq ?? cursor ?? 0),
					),
					has_more: false,
					next_seq: null,
				})),
			docState: (id: string) => online(() => notes.state(id)),
			docUpdate: (id: string, b64: string) => online(() => notes.update(id, b64)),
		}),
	};
}
