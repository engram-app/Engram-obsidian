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
	nextAttemptAt: number;
	/** The Sync Center issue recorded after the quick tries. */
	listedAs?: SyncIssueCategory;
	/** The server refused this device's upload for this version. */
	newer?: boolean;
	/** With `newer`: the version that refused upload named as its base. */
	refusedBase?: string;
}

export class PullRetries {
	private readonly entries = new Map<string, PullRetry>();
	/** No download before this: the server refused the device, not one file. */
	private pausedUntil = 0;
	/** Pauses in a row, for the next one's length. */
	private streak = 0;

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
		this.answered();
	}

	paths(): IterableIterator<string> {
		return this.entries.keys();
	}

	/** Hold every download back. More refusals during one pause are the same
	 *  answer: they can only make it longer. */
	pause(now: number, waitMs: (streak: number) => number): void {
		if (!this.paused(now)) this.streak += 1;
		this.pausedUntil = Math.max(this.pausedUntil, now + waitMs(this.streak));
	}

	paused(now: number): boolean {
		return now < this.pausedUntil;
	}

	/** The server serves this device again. */
	answered(): void {
		this.pausedUntil = 0;
		this.streak = 0;
	}

	due(now: number): PullRetry[] {
		if (this.paused(now)) return [];
		return [...this.entries.values()].filter((e) => e.nextAttemptAt <= now);
	}

	/** When the next one is due, or undefined when none waits. */
	nextDue(): number | undefined {
		if (this.entries.size === 0) return undefined;
		const next = Math.min(...[...this.entries.values()].map((e) => e.nextAttemptAt));
		return Math.max(next, this.pausedUntil);
	}

	/** Every entry is due now, whatever it waited for. It keeps its count, so a
	 *  listed one gets a single try. */
	wakeAll(): void {
		this.answered();
		for (const e of this.entries.values()) this.put({ ...e, nextAttemptAt: 0 });
	}

	serialize(): PullRetry[] {
		return [...this.entries.values()];
	}

	/** From data.json: tolerant of anything malformed. A new start tries all. */
	hydrate(data: unknown): void {
		this.clear();
		if (!Array.isArray(data)) return;
		for (const e of data as Array<Partial<PullRetry> | null>) {
			if (typeof e?.path !== "string" || !isVaultPath(e.path)) continue;
			this.put({ ...e, path: e.path, attempts: Number(e.attempts) || 0, nextAttemptAt: 0 });
		}
	}
}
