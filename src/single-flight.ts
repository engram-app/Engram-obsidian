/** Returns a guard that runs `fn` only when no prior invocation is still in
 *  flight. Concurrent calls while one is running resolve to `undefined`
 *  without invoking `fn`. The in-flight flag clears in a `finally`, so a
 *  thrown `fn` does not wedge the guard shut. Used to stop the
 *  SyncPreviewModal from opening twice on a vault switch. */
export function createSingleFlight(): <T>(fn: () => Promise<T>) => Promise<T | undefined> {
	let inFlight = false;
	return async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
		if (inFlight) return undefined;
		inFlight = true;
		try {
			return await fn();
		} finally {
			inFlight = false;
		}
	};
}

/** Returns a runner for `fn` that coalesces calls: one run at a time, and
 *  every call made while a run is going shares ONE trailing run that starts
 *  when it ends. A burst of N calls costs at most two runs, and the last run
 *  always starts after the last call, so it sees the newest state. Each
 *  call's promise settles with the run that covers it (rejecting if that run
 *  throws); a thrown run neither wedges the runner nor drops its trailing
 *  run. Used to coalesce explicit-folder re-reads on `folders.batch`. */
export function createCoalescedRunner(fn: () => Promise<void>): () => Promise<void> {
	let current: Promise<void> | null = null;
	let trailing: Promise<void> | null = null;
	const start = (): Promise<void> => {
		const run = fn().finally(() => {
			if (current === run) current = null;
		});
		current = run;
		return run;
	};
	return () => {
		if (trailing) return trailing;
		if (!current) return start();
		const after = current
			.catch(() => undefined)
			.then(() => {
				trailing = null;
				return start();
			});
		trailing = after;
		return after;
	};
}
