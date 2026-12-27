import type { TFile } from "obsidian";

/** Per note, its file while that is on its way to another path; and the other way
 *  round, in one lookup: asked on every push and delete, also right after a big
 *  folder was renamed. */
export class FollowingFiles extends Map<string, TFile> {
	private notes = new WeakMap<TFile, string>();

	noteOf(file: TFile): string | null {
		return this.notes.get(file) ?? null;
	}

	override set(noteId: string, file: TFile): this {
		this.delete(noteId);
		this.notes.set(file, noteId);
		return super.set(noteId, file);
	}

	override delete(noteId: string): boolean {
		const file = this.get(noteId);
		if (file && this.notes.get(file) === noteId) this.notes.delete(file);
		return super.delete(noteId);
	}

	override clear(): void {
		this.notes = new WeakMap();
		super.clear();
	}
}
