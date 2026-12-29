import { Notice } from "obsidian";
import type { TimeProvider } from "./time-provider";

const QUIET_MS = 1_500;
const DURATION_MS = 10_000;

/** One notice for all the paths of one sync run that have the same news, once it
 *  is quiet: a folder of 500 files must not show 500 notices. A path counts once,
 *  however often it comes up. */
export class BatchedNotice {
	private readonly paths = new Set<string>();
	private timer: number | null = null;

	constructor(
		private readonly time: Pick<TimeProvider, "setTimeout" | "clearTimeout">,
		/** A sync run is still going: wait for its end. */
		private readonly busy: () => boolean,
		private readonly text: { one: (path: string) => string; many: (count: number) => string },
	) {}

	add(path: string): void {
		this.paths.add(path);
		this.arm();
	}

	/** Nothing is shown any more (vault switch, plugin unload). */
	clear(): void {
		this.paths.clear();
		this.disarm();
	}

	private disarm(): void {
		if (this.timer !== null) this.time.clearTimeout(this.timer);
		this.timer = null;
	}

	private arm(): void {
		this.disarm();
		this.timer = this.time.setTimeout(() => {
			this.timer = null;
			if (this.busy()) return this.arm();
			const [first, ...rest] = this.paths;
			this.paths.clear();
			if (first === undefined) return;
			const { one, many } = this.text;
			new Notice(rest.length === 0 ? one(first) : many(rest.length + 1), DURATION_MS);
		}, QUIET_MS);
	}
}
