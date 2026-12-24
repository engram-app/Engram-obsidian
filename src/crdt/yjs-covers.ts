/** Does one Yjs state hold what another does? Split as Yjs splits it: a state
 *  vector for what was added, a delete set for what was removed. */

/** Every client the mark claims, at a clock the server state has reached. A
 *  state vector cannot see deletes; `dsCovers` checks those. */
export function svCovers(server: Map<number, number>, mark: Map<number, number>): boolean {
	for (const [client, clock] of mark) if ((server.get(client) ?? 0) < clock) return false;
	return true;
}

export type DeleteRanges = Map<number, { clock: number; len: number }[]>;

/** Every range the mark records as deleted is deleted on the server too.
 *  Range-wise: a server range may cover a mark range in several pieces. */
export function dsCovers(server: DeleteRanges, mark: DeleteRanges): boolean {
	for (const [client, ranges] of mark) {
		const have = [...(server.get(client) ?? [])].sort((a, b) => a.clock - b.clock);
		for (const { clock, len } of ranges) {
			let reached = clock;
			for (const r of have) {
				if (r.clock > reached) break;
				reached = Math.max(reached, r.clock + r.len);
				if (reached >= clock + len) break;
			}
			if (reached < clock + len) return false;
		}
	}
	return true;
}
