/** Persistent set of paths that are not synced, one file at a time. Two kinds:
 *  - the user's own choice, from the Sync Center "Ignore" button, so a single
 *    oversize PDF needs no pattern. It holds for every vault this folder is
 *    connected to.
 *  - files outside the vault that the engine let go of (`SyncEngine.letGoOutside`).
 *    That follows from a delete or rename in one server vault, so it ends with the
 *    connection to that vault (`clearOutside`).
 *
 *  Distinct from `EngramSyncSettings.ignorePatterns` — that's a textarea of
 *  literal path prefix/suffix rules the user edits by hand. Excluded from
 *  `isSyncable` and `computeSyncPlan` so the file disappears from "to push"
 *  counts and never reappears in Issues.
 */
export type SavedIgnore = string | { outside: string };

export class IgnoredFiles {
	private readonly chosen: Set<string> = new Set();
	private readonly outside: Set<string> = new Set();
	/** Bumped on every real change, never reset. A destructive pass compares
	 *  it across its run (SyncEngine.ignoreRevision). */
	revision = 0;

	/** The user's choice. Also for a file the engine had let go of. */
	add(path: string): void {
		if (!this.has(path)) this.revision++;
		this.outside.delete(path);
		this.chosen.add(path);
	}

	/** The engine let go of a file outside the vault. */
	addOutside(path: string): void {
		if (this.has(path)) return;
		this.outside.add(path);
		this.revision++;
	}

	remove(path: string): void {
		const chosen = this.chosen.delete(path);
		if (this.outside.delete(path) || chosen) this.revision++;
	}

	has(path: string): boolean {
		return this.chosen.has(path) || this.outside.has(path);
	}

	isOutside(path: string): boolean {
		return this.outside.has(path);
	}

	size(): number {
		return this.chosen.size + this.outside.size;
	}

	clear(): void {
		this.revision++;
		this.chosen.clear();
		this.outside.clear();
	}

	/** Another server vault: what the engine let go of belongs to the last one. */
	clearOutside(): void {
		if (this.outside.size === 0) return;
		this.revision++;
		this.outside.clear();
	}

	/** Sorted (alphabetical) so the Sync Center renders a stable list. */
	all(): string[] {
		return [...this.chosen, ...this.outside].sort();
	}

	serialize(): SavedIgnore[] {
		return [
			...[...this.chosen].sort(),
			...[...this.outside].sort().map((outside) => ({ outside })),
		];
	}

	hydrate(data: unknown): void {
		this.clear();
		if (!Array.isArray(data)) return;
		for (const entry of data as unknown[]) {
			if (typeof entry === "string") this.chosen.add(entry);
			else if (typeof entry === "object" && entry !== null && "outside" in entry) {
				if (typeof entry.outside === "string") this.outside.add(entry.outside);
			}
		}
	}
}
