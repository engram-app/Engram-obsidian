/**
 * The visible folder for older local text that the server's text replaced
 * (#804): a file no sync has recorded, not made in this session, whose text
 * really differs. The server's text wins; the old one is written here first.
 * Which paths are ours, and why they never sync: replaced-notes-path.ts.
 */
import { TFolder, type Vault } from "obsidian";
import { isReplacedNoteFile, REPLACED_NOTES_FOLDER } from "./replaced-notes-path";
import { stampedCopyPath } from "./stamped-copy";

/** Only our copies in it, at any depth. An empty folder may be the user's. */
function isOurs(folder: TFolder): boolean {
	const files = (f: TFolder): boolean[] =>
		f.children.flatMap((c) => (c instanceof TFolder ? files(c) : [isReplacedNoteFile(c.path)]));
	const all = files(folder);
	return all.length > 0 && all.every(Boolean);
}

export class ReplacedNotes {
	/** Chosen on the first save, so a sync that replaces nothing makes nothing. */
	private root: string | null = null;
	/** Path to the text saved for it: a write that failed is tried again on the
	 *  next sync, and must not save the same text twice. */
	private readonly saved = new Map<string, string>();
	private count = 0;

	constructor(private readonly vault: Vault) {}

	/** Save `text`, the file at `path` before it is replaced. Throws when it
	 *  cannot be written: then the file must not be replaced. */
	async save(path: string, text: string): Promise<void> {
		if (this.saved.get(path) === text) return;
		this.root ??= this.pickRoot();
		const copy = stampedCopyPath(`${this.root}/${path}`, "replaced");
		const parts = copy.split("/");
		for (let i = 1; i < parts.length; i++) await this.folder(parts.slice(0, i).join("/"));
		await this.vault.create(copy, text);
		this.saved.set(path, text);
		this.count += 1;
	}

	/** The write went through: nothing left to repeat. */
	done(path: string): void {
		this.saved.delete(path);
	}

	/** Copies since the last call, and the folder they are in. */
	take(): { count: number; folder: string } {
		const count = this.count;
		this.count = 0;
		return { count, folder: this.root ?? REPLACED_NOTES_FOLDER };
	}

	private pickRoot(): string {
		// Without case: `engram replaced notes` is the same folder on macOS.
		const top = this.vault.getRoot().children;
		for (let n = 1; ; n++) {
			const name = n === 1 ? REPLACED_NOTES_FOLDER : `${REPLACED_NOTES_FOLDER} ${n}`;
			const there = top.find((c) => c.path.toLowerCase() === name.toLowerCase());
			if (!there) return name;
			if (there instanceof TFolder && there.path === name && isOurs(there)) return name;
		}
	}

	private async folder(path: string): Promise<void> {
		if (this.vault.getAbstractFileByPath(path)) return;
		try {
			await this.vault.createFolder(path);
		} catch (e) {
			// Two saves at once: the other one made it.
			if (!/already exists/i.test(String(e)) && !this.vault.getAbstractFileByPath(path))
				throw e;
		}
	}
}
