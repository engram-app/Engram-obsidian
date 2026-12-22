/** A request exceeded its deadline. requestUrl() cannot be aborted, so the
 *  underlying request is ABANDONED, not cancelled — a late server-side apply
 *  is possible and handled by the normal echo/conflict machinery. Carries no
 *  `status`, so existing callers classify it like connection loss (issue #244:
 *  a wedged half-open request hung forever, pinning `pulling` and stalling
 *  sync in both directions until plugin reload). */
export class RequestTimeoutError extends Error {
	constructor(ms: number) {
		super(`Request timed out after ${ms}ms`);
		this.name = "RequestTimeoutError";
	}
}

/** Deadline-bound a promise. Used by EngramApi, the direct `requestUrl` call
 *  sites outside it (token refresh, device flow, update check, probeHealth) and
 *  the wasm core load: anything unbounded there can wedge its caller forever;
 *  the token-refresh case stalls EVERY request behind getToken(). */
export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
	let timer: number | undefined;
	const deadline = new Promise<never>((_, reject) => {
		timer = window.setTimeout(() => reject(new RequestTimeoutError(ms)), ms);
	});
	try {
		// race (not re-wrap) so a requestUrl rejection propagates UNCHANGED —
		// callers classify on its `.status` (402 limit parse, 401 token retry).
		// A loser's late rejection can never surface as unhandled: race itself
		// attaches a reaction to every contender.
		return await Promise.race([p, deadline]);
	} finally {
		window.clearTimeout(timer);
	}
}
