import { describe, expect, test } from "bun:test";
import {
	attachmentCapabilityGained,
	type PlanState,
	parsePlanState,
	samePlanState,
} from "../src/plan-state";

const free: PlanState = {
	tier: "free",
	attachmentsTextOnly: true,
	maxFileBytes: 10_000_000,
	attachmentBytesCap: 1_000_000_000,
	updatedAt: 1,
};
const pro: PlanState = {
	tier: "pro",
	attachmentsTextOnly: false,
	maxFileBytes: 500_000_000,
	attachmentBytesCap: null,
	updatedAt: 2,
};

describe("attachmentCapabilityGained", () => {
	test("more storage is a gain; the same, less, or an unknown previous plan is not", () => {
		const cap = (attachmentBytesCap: number | null) => ({ ...pro, attachmentBytesCap });
		expect(attachmentCapabilityGained(cap(1), cap(10))).toBe(true);
		expect(attachmentCapabilityGained(cap(10), cap(null))).toBe(true);
		expect(attachmentCapabilityGained(cap(10), cap(10))).toBe(false);
		expect(attachmentCapabilityGained(cap(null), cap(10))).toBe(false);
	});
	test("free → pro gains capability", () => {
		expect(attachmentCapabilityGained(free, pro)).toBe(true);
	});
	test("pro → free does not gain", () => {
		expect(attachmentCapabilityGained(pro, free)).toBe(false);
	});
	test("no prior state → gained iff now allows non-text", () => {
		expect(attachmentCapabilityGained(null, pro)).toBe(true);
		expect(attachmentCapabilityGained(null, free)).toBe(false);
	});
	test("same state → not gained", () => {
		expect(attachmentCapabilityGained(free, free)).toBe(false);
	});
});

describe("parsePlanState", () => {
	test("parses snake_case wire shape", () => {
		const p = parsePlanState(
			{
				tier: "pro",
				attachments_text_only: false,
				max_file_bytes: 500,
				attachment_bytes_cap: null,
			},
			99,
		);
		expect(p).not.toBeNull();
		expect(p?.tier).toBe("pro");
		expect(p?.attachmentsTextOnly).toBe(false);
		expect(p?.maxFileBytes).toBe(500);
		expect(p?.attachmentBytesCap).toBeNull();
		expect(p?.updatedAt).toBe(99);
	});
	test("returns null for missing/invalid shape", () => {
		expect(parsePlanState(null, 1)).toBeNull();
		expect(parsePlanState({}, 1)).toBeNull();
		expect(parsePlanState({ attachments_text_only: true }, 1)).toBeNull();
	});
	test("attachments_text_only is strict boolean (anything not true → false)", () => {
		expect(
			parsePlanState({ tier: "free", attachments_text_only: "yes" }, 1)?.attachmentsTextOnly,
		).toBe(false);
	});
});

describe("tier validation (repo-review 2026-08)", () => {
	test("an unknown tier string degrades to 'free' instead of laundering through the union", () => {
		const ps = parsePlanState({ tier: "team" }, 1000);
		expect(ps?.tier).toBe("free");
	});

	test("known tiers pass through", () => {
		expect(parsePlanState({ tier: "personal" }, 1)?.tier).toBe("personal");
		expect(parsePlanState({ tier: "starter" }, 1)?.tier).toBe("starter");
		expect(parsePlanState({ tier: "pro" }, 1)?.tier).toBe("pro");
		expect(parsePlanState({ tier: "free" }, 1)?.tier).toBe("free");
	});
});

describe("parsePlanState — attachments_all_types migration", () => {
	const base = { tier: "free", max_file_bytes: 10, attachment_bytes_cap: null };

	test("reads the grant-shaped field: true means non-text allowed", () => {
		const p = parsePlanState({ ...base, attachments_all_types: true }, 1);
		expect(p?.attachmentsTextOnly).toBe(false);
	});

	test("reads the grant-shaped field: false means text-only", () => {
		const p = parsePlanState({ ...base, attachments_all_types: false }, 1);
		expect(p?.attachmentsTextOnly).toBe(true);
	});

	test("the new field WINS over the legacy one while both ship", () => {
		// The backend dual-emits during expand. If they ever disagreed, the
		// grant-shaped field is the one derived from the single source of truth.
		const p = parsePlanState(
			{ ...base, attachments_all_types: true, attachments_text_only: true },
			1,
		);
		expect(p?.attachmentsTextOnly).toBe(false);
	});

	test("falls back to the legacy field against an older backend", () => {
		const p = parsePlanState({ ...base, attachments_text_only: true }, 1);
		expect(p?.attachmentsTextOnly).toBe(true);
	});

	test("neither field present → permissive, so the backend decides", () => {
		// Fail-open matches preGateAttachment's "unknown plan → do not pre-gate".
		// Failing closed here would silently skip every attachment, which is the
		// bug this whole change exists to remove.
		const p = parsePlanState(base, 1);
		expect(p?.attachmentsTextOnly).toBe(false);
	});
});

// The backend removed the search-coverage cap; `indexed_notes_cap` is a
// compat shim that is always nil in prod, so the plugin no longer reads it.
test("parsePlanState ignores the removed indexed_notes_cap", () => {
	const p = parsePlanState({ tier: "free", indexed_notes_cap: 2000 }, 1);
	expect(p && "indexedNotesCap" in p).toBe(false);
});

/**
 * #535 review: applyPlanState persisted unconditionally, and parsePlanState
 * stamps `updatedAt: now`, so every `user:` join reply looked like a change.
 * That was harmless while reconnects were rare. Cycling the socket on a
 * retryable join rejection makes them once-a-minute, and each persist rewrites
 * data.json WHOLESALE — settings, offline queue, crdt op queue, every content
 * hash and the whole noteIdMap. A user parked on `rotation_in_progress` has a
 * fully synced vault, so those are the expensive ones.
 */
describe("samePlanState", () => {
	const base: PlanState = {
		tier: "starter",
		attachmentsTextOnly: false,
		maxFileBytes: 100,
		attachmentBytesCap: null,
		updatedAt: 1000,
	};

	test("a re-read of an unchanged plan is not a change", () => {
		expect(samePlanState(base, { ...base, updatedAt: 999_999 })).toBe(true);
	});

	test("a real plan change is still a change", () => {
		expect(samePlanState(base, { ...base, tier: "pro" })).toBe(false);
		expect(samePlanState(base, { ...base, attachmentsTextOnly: true })).toBe(false);
		expect(samePlanState(base, { ...base, maxFileBytes: 101 })).toBe(false);
		expect(samePlanState(base, { ...base, attachmentBytesCap: 5 })).toBe(false);
	});

	test("the first plan state is always a change", () => {
		expect(samePlanState(null, base)).toBe(false);
	});
});
