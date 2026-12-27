import type { TFile } from "obsidian";

/** Per note, its file while that is on its way to another path; and the other way
 *  round, in one lookup: asked on every push and delete, also right after a big
 *  folder was renamed. */
export class FollowingFiles extends Map<string, TFile> {
	private notes = new WeakMap<TFile, string>();
	private owners = new WeakMap<TFile, string>();

	/** The note whose text `file` has, as last seen: written for it, or taken in as
	 *  its edit. Stays when the file has arrived, or its note has another path. */
	ownerOf(file: TFile): string | null {
		return this.owners.get(file) ?? null;
	}

	own(noteId: string, file: TFile): void {
		this.owners.set(file, noteId);
	}

	noteOf(file: TFile): string | null {
		return this.notes.get(file) ?? null;
	}

	override set(noteId: string, file: TFile): this {
		this.delete(noteId);
		this.notes.set(file, noteId);
		this.owners.set(file, noteId);
		return super.set(noteId, file);
	}

	override delete(noteId: string): boolean {
		const file = this.get(noteId);
		if (file && this.notes.get(file) === noteId) this.notes.delete(file);
		return super.delete(noteId);
	}

	override clear(): void {
		this.notes = new WeakMap();
		this.owners = new WeakMap();
		super.clear();
	}
}
