/**
 * Attachment downloads that failed during catch-up and are tried again (#624).
 * The saved position moves past a failed row, so nothing else asks for the file
 * until it changes on the server. Saved in data.json in the same write as that
 * position. When to try, and what a failure means: `drainPullRetries` in sync.ts.
 */
import type { SyncIssueCategory } from "./types";
import { isVaultPath } from "./vault-path";

export interface PullRetry {
	/** The server's path, normalized. */
	path: string;
	contentHash?: string;
	/** Failed tries that counted. */
	attempts: number;
	/** Absent: given up until the next start, or until the user asks. */
	nextAttemptAt?: number;
	/** The Sync Center issue recorded when it was given up. */
	listedAs?: SyncIssueCategory;
}

export class PullRetries {
	private readonly entries = new Map<string, PullRetry>();

	put(entry: PullRetry): void {
		this.entries.set(entry.path, entry);
	}

	get(path: string): PullRetry | undefined {
		return this.entries.get(path);
	}

	delete(path: string): void {
		this.entries.delete(path);
	}

	clear(): void {
		this.entries.clear();
	}

	due(now: number): PullRetry[] {
		return [...this.entries.values()].filter((e) => (e.nextAttemptAt ?? Infinity) <= now);
	}

	/** When the next one is due, or undefined when none waits. */
	nextDue(): number | undefined {
		const next = Math.min(
			...[...this.entries.values()].map((e) => e.nextAttemptAt ?? Infinity),
		);
		return next === Infinity ? undefined : next;
	}

	/** Every entry is due, a given-up one too. It keeps its count, so that one
	 *  gets a single try. */
	wakeAll(): void {
		for (const e of this.entries.values()) this.put({ ...e, nextAttemptAt: 0 });
	}

	serialize(): PullRetry[] {
		return [...this.entries.values()];
	}

	/** From data.json: tolerant of anything malformed. A new start tries all. */
	hydrate(data: unknown): void {
		this.entries.clear();
		if (!Array.isArray(data)) return;
		for (const e of data as Array<Partial<PullRetry> | null>) {
			if (typeof e?.path !== "string" || !isVaultPath(e.path)) continue;
			this.put({ ...e, path: e.path, attempts: Number(e.attempts) || 0 });
		}
		this.wakeAll();
	}
}
