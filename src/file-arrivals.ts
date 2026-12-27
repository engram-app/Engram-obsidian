import type { TimeProvider } from "./time-provider";

/** Longer than any create or trash takes; a hung one must not stop the path. */
const ARRIVAL_WAIT_MS = 2000;

/** The notes whose file is being put at a path, or taken away from it again.
 *  A note deleted meanwhile leaves the path to another note, whose write would
 *  find the first one's file there. So it waits for that to end (#902). */
export class FileArrivals {
	private readonly at = new Map<string, Set<{ noteId: string; done: Promise<unknown> }>>();

	constructor(private readonly time: Pick<TimeProvider, "setTimeout" | "clearTimeout">) {}

	/** Run `work`, which puts `noteId`'s file at `path` or takes it away. */
	async run<T>(path: string, noteId: string | undefined, work: () => Promise<T>): Promise<T> {
		if (!noteId) return work();
		const done = work();
		const arrival = { noteId, done };
		const here = this.at.get(path) ?? new Set();
		this.at.set(path, here.add(arrival));
		try {
			return await done;
		} finally {
			here.delete(arrival);
			if (here.size === 0 && this.at.get(path) === here) this.at.delete(path);
		}
	}

	/** Wait until no other note's file is on its way at `path`. */
	others(path: string, noteId: string | undefined): Promise<void> {
		return this.settled(path, (id) => noteId !== undefined && id !== noteId);
	}

	/** Wait until `noteId`'s own file is not on its way at `path`. */
	own(path: string, noteId: string | null | undefined): Promise<void> {
		return this.settled(path, (id) => id === noteId);
	}

	private async settled(path: string, whose: (noteId: string) => boolean): Promise<void> {
		const wait = [...(this.at.get(path) ?? [])].filter((a) => whose(a.noteId));
		if (wait.length === 0) return;
		let timer: ReturnType<TimeProvider["setTimeout"]> | undefined;
		const limit = new Promise<void>((resolve) => {
			timer = this.time.setTimeout(resolve, ARRIVAL_WAIT_MS);
		});
		await Promise.race([Promise.allSettled(wait.map((a) => a.done)), limit]);
		if (timer !== undefined) this.time.clearTimeout(timer);
	}
}
