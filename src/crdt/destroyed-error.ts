/**
 * Liveness errors for torn-down CRDT docs.
 *
 * The contract: touching a destroyed doc is an ERROR, not a get-or-create. Our registry previously answered "give me the doc for this
 * note" by silently constructing a fresh one, so a late frame for a DELETED
 * note rebuilt its room, completed an empty handshake, and materialized an
 * empty file at the deleted path. This makes that state unrepresentable: the
 * doc is dead, the access throws, and the caller decides explicitly.
 *
 * Callers that legitimately race a delete catch it (see `isDestroyedError`),
 * swallowing exactly this error and nothing else.
 *
 * Derived from No-Instructions/Relay (MIT); see THIRD-PARTY-NOTICES.md.
 */

export class DestroyedError extends Error {
	constructor(
		public readonly owner: string,
		public readonly detail?: string,
	) {
		super(detail ? `${owner} was destroyed: ${detail}` : `${owner} was destroyed`);
		this.name = "DestroyedError";
	}
}

export class NoteDestroyedError extends DestroyedError {
	constructor(
		public readonly noteId: string,
		public readonly path?: string,
	) {
		super("Note", path ? `${path} (${noteId})` : noteId);
		this.name = "NoteDestroyedError";
	}
}

/** The doc was closed only to be opened again in the note's new type. Not a
 *  `DestroyedError`: the note lives, so its text must still be kept. */
export class DocReopenedError extends Error {
	constructor(public readonly noteId: string) {
		super("the doc is opened again in another type");
		this.name = "DocReopenedError";
	}
}

export function isDestroyedError(error: unknown): error is DestroyedError {
	return error instanceof DestroyedError;
}

export function isNoteDestroyedError(error: unknown): error is NoteDestroyedError {
	return error instanceof NoteDestroyedError;
}
