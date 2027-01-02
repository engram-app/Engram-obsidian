const TIERS = ["free", "personal", "starter", "pro"] as const;

export interface PlanState {
	tier: (typeof TIERS)[number];
	attachmentsTextOnly: boolean;
	maxFileBytes: number;
	attachmentBytesCap: number | null;
	updatedAt: number;
}

/** Parse the wire `plan` map (snake_case from the backend) into PlanState.
 *  Returns null if the shape is missing/invalid (older backend). Tolerant:
 *  the backend may serialize the tier atom as a string. */
export function parsePlanState(raw: unknown, now: number): PlanState | null {
	if (typeof raw !== "object" || raw === null) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.tier !== "string") return null;
	return {
		// Validate, don't cast: an unknown backend tier ("team", a typo) must
		// degrade to the most restrictive plan, not launder through the union.
		tier: TIERS.find((tier) => tier === r.tier) ?? "free",
		// MIGRATE step. The backend renamed this to the grant-shaped
		// `attachments_all_types` (true == allowed) because the old
		// restriction-shaped spelling inverted the meaning of "no limits" and
		// silently blocked attachments on self-hosted servers. Prefer the new
		// field; fall back to the legacy one so this build still works against
		// a backend older than the rename. Falls back to permissive when
		// NEITHER field is present, matching preGateAttachment's "unknown plan
		// → let the backend decide" direction.
		attachmentsTextOnly:
			typeof r.attachments_all_types === "boolean"
				? r.attachments_all_types === false
				: r.attachments_text_only === true,
		maxFileBytes: typeof r.max_file_bytes === "number" ? r.max_file_bytes : 0,
		attachmentBytesCap:
			typeof r.attachment_bytes_cap === "number" ? r.attachment_bytes_cap : null,
		updatedAt: now,
	};
}

/** True when the transition lets a refused attachment in: non-text types are
 *  unlocked (text-only true→false), or the storage cap grew. No cap (null) is
 *  unlimited. An unknown previous plan is no growth. */
export function attachmentCapabilityGained(prev: PlanState | null, next: PlanState): boolean {
	const was = prev?.attachmentsTextOnly ?? true;
	const cap = (p: PlanState) => p.attachmentBytesCap ?? Number.POSITIVE_INFINITY;
	return (was && !next.attachmentsTextOnly) || (prev !== null && cap(next) > cap(prev));
}

/** Is `next` the same plan as `prev`, ignoring `updatedAt`?
 *
 *  `parsePlanState` stamps `updatedAt: now`, so every re-read of an UNCHANGED
 *  plan produces a structurally different object. `applyPlanState` persisted on
 *  every one of those, and a persist rewrites `data.json` wholesale — settings,
 *  offline queue, crdt op queue, every content hash, the whole noteIdMap.
 *
 *  That was cheap while reconnects were rare. #455's socket cycle makes them
 *  periodic (each reconnect rejoins `user:`, whose join reply carries plan
 *  state), so without this guard a plugin parked on a retryable join rejection
 *  rewrites data.json once a minute forever — and the `rotation_in_progress`
 *  case is the costly one, because that user has a fully synced vault to
 *  serialize. */
export function samePlanState(prev: PlanState | null, next: PlanState): boolean {
	if (prev === null) return false;
	return (
		prev.tier === next.tier &&
		prev.attachmentsTextOnly === next.attachmentsTextOnly &&
		prev.maxFileBytes === next.maxFileBytes &&
		prev.attachmentBytesCap === next.attachmentBytesCap
	);
}
