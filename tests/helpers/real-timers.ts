/** Test files share one process, and few of them stop the engines they made.
 *  Those keep real timers. One that fires while the simulator (tests/sim) owns
 *  `setTimeout` arms its next on the virtual clock, which then never runs dry.
 *  So the real ones are counted from the start (tests/preload.ts), and the
 *  simulator cancels what is left before it takes over. */
type Handle = ReturnType<typeof setTimeout>;
const pending = new Set<Handle>();

export function trackRealTimers(): void {
	const real = globalThis.setTimeout;
	const clear = globalThis.clearTimeout;
	const tracked = (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
		const id: Handle = real(() => {
			pending.delete(id);
			fn(...args);
		}, ms);
		pending.add(id);
		return id;
	};
	// What hangs on the real one (`promisify`) stays.
	globalThis.setTimeout = Object.assign(tracked, real) as unknown as typeof setTimeout;
	globalThis.clearTimeout = ((id?: Handle) => {
		if (id !== undefined) pending.delete(id);
		clear(id);
	}) as typeof clearTimeout;
}

export function cancelRealTimers(): void {
	for (const id of pending) clearTimeout(id);
}
