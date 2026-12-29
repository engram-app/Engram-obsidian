import { spyOn } from "bun:test";
import { rlog } from "../../src/remote-log";
import { SyncEngine } from "../../src/sync";

/** The `heal_room_fallback` lines shipped from here on, minus those another
 *  engine flushed: `rlog()` is one per process. A line sent outside a flush
 *  still counts, so "one line per drain, not per note" stays checked. */
export function fallbackReports(engine: SyncEngine) {
	const anomaly = spyOn(rlog(), "anomaly");
	const real = SyncEngine.prototype.flushHealRoomCounts;
	const foreign = new Set<unknown>();
	const flush = spyOn(SyncEngine.prototype, "flushHealRoomCounts").mockImplementation(function (
		this: SyncEngine,
	) {
		const from = anomaly.mock.calls.length;
		real.call(this);
		if (this !== engine) for (const c of anomaly.mock.calls.slice(from)) foreign.add(c);
	});
	const calls: (typeof anomaly.mock.calls)[number][] = [];
	const total = (key: string) =>
		calls.reduce((n, c) => n + Number((c[2] as Record<string, number>)[key] ?? 0), 0);
	const restore = () => {
		calls.push(
			...anomaly.mock.calls.filter((c) => c[1] === "heal_room_fallback" && !foreign.has(c)),
		);
		flush.mockRestore();
		anomaly.mockRestore();
	};
	return { calls, total, restore };
}
