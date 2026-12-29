import { normalizePath } from "obsidian";
import { errMsg } from "./error-util";
import { rlog } from "./remote-log";

/** The server rows that were extras when the list was read. */
export interface ReplaceExtras {
	ids: string[];
	attachments: string[];
	/** Where the server has each note. */
	notePaths: ReadonlyMap<string, string>;
}

/** What the delete pass needs from the engine. */
export interface ReplacePorts {
	stop(): boolean;
	/** Hash of the file at a path; null = there, but in use or unreadable. */
	fileAt(path: string): Promise<number | null | undefined>;
	/** Where this device has a note. */
	notePath(id: string): string | null | undefined;
	deleteNote(id: string): Promise<void>;
	deleteAttachment(path: string): Promise<void>;
	progress(p: { current: number; total: number; failed: number; currentPath?: string }): void;
	log(key: string, result: "ok" | "error", error?: string, detail?: string): void;
}

/** What one "Push all, delete remote" run knows about whose a server row is.
 *  It lives from the user's choice until the deletes are done, which can be
 *  minutes: the run waits for a running catch-up and then uploads everything.
 *  The user keeps working meanwhile, so "not in the vault at the start" does
 *  not make a row a remote extra. */
export class ReplaceRun {
	/** Notes this device had at the start, or sent a create for since. */
	private readonly notes: Set<string>;
	/** Files that are this device's own although the snapshot lacks them. */
	private readonly files = new Set<string>();
	/** Files another device put into the vault since the start, with the hash
	 *  of what was written. Unchanged, they are still that device's. */
	private readonly delivered = new Map<string, number>();
	/** Paths the user moved a delivered file away from. */
	private readonly left = new Set<string>();

	constructor(
		/** The syncable paths at the start. */
		readonly snapshot: ReadonlySet<string>,
		noteIds: Iterable<string>,
	) {
		this.notes = new Set(noteIds);
	}

	ownNote(id: string | null | undefined): void {
		if (id) this.notes.add(id);
	}

	ownsNote(id: string): boolean {
		return this.notes.has(id);
	}

	ownFile(path: string): void {
		this.files.add(normalizePath(path));
	}

	ownsFile(path: string): boolean {
		const p = normalizePath(path);
		return this.snapshot.has(p) || this.files.has(p);
	}

	/** A file or folder was renamed: what was ours there is ours at `to`. */
	renamed(from: string, to: string, folder: boolean): void {
		const old = normalizePath(from);
		const next = normalizePath(to);
		if (this.ownsFile(old)) this.files.add(next);
		for (const p of this.delivered.keys())
			if (p === old || (folder && p.startsWith(`${old}/`))) this.left.add(p);
		if (!folder) return;
		for (const p of [...this.snapshot, ...this.files])
			if (p.startsWith(`${old}/`)) this.files.add(next + p.slice(old.length));
	}

	/** Sync created the file at `path` from another device's text or bytes. */
	deliver(path: string, hash: number): void {
		this.delivered.set(normalizePath(path), hash);
	}

	/** Sync wrote over a file. Only one nobody touched here stays the other
	 *  device's: a write over an edit can hold that edit. */
	rewrote(path: string, before: number, after: number): void {
		if (this.deliveredAs(path) === before) this.deliver(path, after);
	}

	/** Sync itself moved a file or folder, following another device. */
	moved(from: string, to: string): void {
		const old = normalizePath(from);
		const next = normalizePath(to);
		for (const [p, hash] of [...this.delivered]) {
			if (p !== old && !p.startsWith(`${old}/`)) continue;
			this.delivered.delete(p);
			this.left.delete(p); // the rename event of this very move put it there
			this.delivered.set(next + p.slice(old.length), hash);
		}
	}

	/** The hash of what another device put at `path`, if that made the file. */
	deliveredAs(path: string): number | undefined {
		return this.delivered.get(normalizePath(path));
	}

	/** The user moved a delivered file away from `path`: it is in use here. */
	movedAwayFrom(path: string): boolean {
		return this.left.has(normalizePath(path));
	}

	/** Whose is a server row that the list calls an extra? Asked right before its
	 *  delete, because the list can be minutes old. "extra" only with no file
	 *  here, or with exactly the one another device sent. Anything else may be
	 *  the user's work: "unclear". */
	private async whose(
		isOwn: () => boolean,
		paths: (string | null | undefined)[],
		ports: ReplacePorts,
	): Promise<"own" | "extra" | "unclear"> {
		if (isOwn()) return "own";
		let unclear = false;
		for (const path of new Set(paths)) {
			if (!path) continue;
			const hash = await ports.fileAt(path);
			unclear ||=
				hash === undefined ? this.movedAwayFrom(path) : hash !== this.deliveredAs(path);
		}
		// Again: a create of this row can have been answered during the reads.
		if (isOwn()) return "own";
		return unclear ? "unclear" : "extra";
	}

	/** Delete the extras that still are extras. A failed delete is counted, not
	 *  thrown, so one row never ends the pass. `left`: rows kept as unclear. */
	async deleteExtras(
		extras: ReplaceExtras,
		ports: ReplacePorts,
	): Promise<{ failed: number; left: number }> {
		const total = extras.ids.length + extras.attachments.length;
		let current = 0;
		let failed = 0;
		let left = 0;
		const loggedErrors = new Set<string>();
		ports.progress({ current, total, failed });
		for (const id of extras.ids) {
			if (ports.stop()) break;
			const whose = await this.whose(
				() => this.ownsNote(id),
				[extras.notePaths.get(id), ports.notePath(id)],
				ports,
			);
			if (ports.stop()) break;
			if (whose === "unclear") left++;
			if (whose === "extra") {
				try {
					await ports.deleteNote(id);
					ports.log(id, "ok", undefined, "replace-remote");
				} catch (e) {
					failed++;
					const msg = errMsg(e);
					ports.log(id, "error", msg);
					// At once, so a run that never ends still leaves it; one line per
					// distinct error, or a dead socket sends a line per note.
					if (!loggedErrors.has(msg)) {
						loggedErrors.add(msg);
						rlog().error(
							"push",
							`replace-remote delete failed: note_id=${id} | ${msg}`,
						);
					}
				}
			}
			ports.progress({ current: ++current, total, failed });
		}
		if (failed > 0)
			rlog().error(
				"push",
				`replace-remote: ${failed} of ${extras.ids.length} note deletes failed`,
			);
		for (const path of extras.attachments) {
			if (ports.stop()) break;
			const whose = await this.whose(() => this.ownsFile(path), [path], ports);
			if (ports.stop()) break;
			if (whose === "unclear") left++;
			if (whose === "extra") {
				await ports.deleteAttachment(path);
				ports.log(path, "ok", undefined, "replace-remote:queued");
			}
			ports.progress({ current: ++current, total, failed, currentPath: path });
		}
		if (left > 0)
			rlog().warn("push", `replace-remote: kept ${left} server rows with changed files here`);
		return { failed, left };
	}
}
