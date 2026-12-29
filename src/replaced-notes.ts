/**
 * The visible folder for older local text that the server's text replaced
 * (#804): a file no sync has recorded, not made in this session, whose text
 * really differs. The server's text wins; the old one is written here first.
 * Attachments too (#882): local bytes that differ and were never synced.
 * Which paths are ours, and why they never sync: replaced-notes-path.ts.
 */
import { TFolder, type Vault } from "obsidian";
import { buffersEqual } from "./content-hash";
import { parentOf } from "./folder-path";
import { isReplacedNoteFile, REPLACED_NOTES_FOLDER } from "./replaced-notes-path";
import { freeCopyPath } from "./stamped-copy";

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
	/** Path to where its content was saved: a write that failed is tried again on
	 *  the next sync, and must not save the same content twice. */
	private readonly saved = new Map<string, string>();
	/** Copies being created now: not in the vault's index yet. */
	private readonly making = new Set<string>();
	private count = 0;
	private attachments = false;

	constructor(
		private readonly vault: Vault,
		private readonly makeFolders: (path: string) => Promise<void>,
	) {}

	/** Save `content` (a note's text or an attachment's bytes), the file at `path`
	 *  before it is replaced. Throws when it cannot be written: then the file must
	 *  not be replaced. */
	async save(path: string, content: string | ArrayBuffer): Promise<void> {
		if (await this.isSaved(path, content)) return;
		this.root ??= this.pickRoot();
		const at = `${this.root}/${path}`;
		await this.makeFolders(parentOf(at));
		const copy = freeCopyPath(
			at,
			"replaced",
			(p) => this.making.has(p) || this.vault.getAbstractFileByPath(p) !== null,
		);
		this.making.add(copy);
		try {
			if (typeof content === "string") await this.vault.create(copy, content);
			else await this.vault.createBinary(copy, content);
		} finally {
			this.making.delete(copy);
		}
		this.saved.set(path, copy);
		this.count += 1;
		if (typeof content !== "string") this.attachments = true;
	}

	/** Asked of the file: the user may delete the folder at any time. */
	private async isSaved(path: string, content: string | ArrayBuffer): Promise<boolean> {
		const copy = this.saved.get(path);
		const file = copy === undefined ? null : this.vault.getFileByPath(copy);
		if (!file) return false;
		return typeof content === "string"
			? (await this.vault.read(file)) === content
			: buffersEqual(await this.vault.readBinary(file), content);
	}

	/** The write went through: nothing left to repeat. */
	done(path: string): void {
		this.saved.delete(path);
	}

	/** Copies since the last call, whether any is an attachment, and the folder
	 *  they are in. */
	take(): { count: number; attachments: boolean; folder: string } {
		const { count, attachments } = this;
		this.count = 0;
		this.attachments = false;
		return { count, attachments, folder: this.root ?? REPLACED_NOTES_FOLDER };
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
}
