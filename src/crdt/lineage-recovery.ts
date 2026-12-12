// Client recovery for the CRDT lineage generation (backend spec
// 2026-12-10-crdt-compaction-epoch, "Client recovery"; plugin summary in
// docs/context/crdt-lineage-generation.md).
//
// The server can rebuild a bloated note's doc from its text as a FRESH lineage
// and bump the note's generation. Yjs merges by op identity, so a device doc of
// the old lineage must never meet a byte of the new one: the same text would
// union into the text twice (#958). This module is the one path that moves a
// device's doc to a newer generation:
//
//   1. capture disk drift into the old doc (the existing drift ingest),
//   2. `crdt_rebase` the whole old doc: the server merges it into its archived
//      copy of the old lineage (exact, every op it had dedupes) and three-way
//      merges only the unsynced difference onto the current text,
//   3. on `lineage_expired` keep the local text as a conflict copy if it
//      differs from the server's,
//   4. drop the old doc (no tombstone), record the new generation, adopt the
//      server's state through the engine's adopt path.
//
// The doc is never dropped before the server answered the rebase with ok,
// `lineage_expired` or `frame_too_large`, and never when it moved past the
// state the server merged.
import { expBackoff } from "../backoff";
import { crdtOpFailureBody } from "../crdt-op-dispatch";
import { errMsg } from "../error-util";
import { rlog } from "../remote-log";
import type { ProviderRegistry } from "./provider-registry";
import { fromB64, toB64 } from "./wire";

export interface LineageRecoveryDeps {
	registry: Pick<
		ProviderRegistry,
		"generation" | "encodeLineage" | "previewUpdate" | "resetLineage" | "setGeneration"
	>;
	/** Put any un-pushed disk edit into the doc first, through the existing
	 *  drift ingest, so the rebase carries it. */
	captureDrift(noteId: string): Promise<void>;
	/** `crdt_rebase`. Rejects with the server's error reply (crdtOpFailureBody). */
	rebase(noteId: string, gen: number, b64: string): Promise<{ gen: number; outcome: string }>;
	/** `crdt_doc_state` with `adopt: true`. */
	readAdoptState(noteId: string, gen: number): Promise<{ b64: string; gen?: number }>;
	/** Keep `text` as a conflict copy beside the note. False: not written. */
	keepConflictCopy(noteId: string, text: string): Promise<boolean>;
	/** Last step before the doc is dropped: the engine records disk as synced
	 *  when it holds `text` (the doc's text, which the server now has), so the
	 *  adopt's write replaces it instead of reading it as held local input. */
	prepareReset(noteId: string, text: string): Promise<void>;
	/** After the reset: drop the note's queued old-generation ops and adopt
	 *  the server's state of generation `gen` (disk gets its projection). */
	afterReset(noteId: string, gen: number): Promise<void>;
	/** The doc kept its bytes and only its generation record changed: resume
	 *  syncing it (`lineage_current`). */
	rehandshake(noteId: string): void;
	sleep?: (ms: number) => Promise<void>;
}

/** Retry budget for `busy` / `rate_limited` / transport failures. Past it the
 *  doc stays as it is; the next refused frame starts recovery again. */
const MAX_ATTEMPTS = 6;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;
/** After a give-up, refused frames do not restart recovery for this long. */
const GIVE_UP_COOLDOWN_MS = 30_000;
/** Rounds of "the doc moved while we recovered, rebase again". */
const MAX_ROUNDS = 5;

type RebaseResult =
	| { kind: "merged"; gen: number }
	| { kind: "expired"; gen: number }
	| { kind: "current"; gen: number }
	/** The server's row is at an OLDER generation than this doc (a restore). */
	| { kind: "behind"; gen: number }
	| { kind: "stop" };

export class LineageRecovery {
	private readonly inFlight = new Map<string, Promise<void>>();
	/** A newer hint arrived while a run was in flight: run once more after. */
	private readonly again = new Set<string>();
	private readonly cooldownUntil = new Map<string, number>();

	constructor(private readonly deps: LineageRecoveryDeps) {}

	/** Start (or join) recovery of `noteId`, whose server generation is at
	 *  least `serverGen`. Single-flight per note. Never throws. */
	recover(noteId: string, serverGen: number): Promise<void> {
		const running = this.inFlight.get(noteId);
		if (running) {
			this.again.add(noteId);
			return running;
		}
		if ((this.cooldownUntil.get(noteId) ?? 0) > Date.now()) return Promise.resolve();
		const run = (async () => {
			try {
				do {
					this.again.delete(noteId);
					await this.runOnce(noteId, serverGen);
				} while (this.again.has(noteId));
			} catch (e) {
				rlog().warn("crdt", `lineage recovery failed for ${noteId}: ${errMsg(e)}`);
				this.cooldownUntil.set(noteId, Date.now() + GIVE_UP_COOLDOWN_MS);
			} finally {
				this.inFlight.delete(noteId);
			}
		})();
		this.inFlight.set(noteId, run);
		return run;
	}

	private async runOnce(noteId: string, hint: number): Promise<void> {
		const { registry } = this.deps;
		const local = await registry.generation(noteId);
		// Equal: a late reply about a generation this doc already holds.
		if (hint === local) return;
		// A LOWER generation is either a late frame from before a compaction
		// this device already adopted (harmless), or a server restored from a
		// backup taken before that compaction: its doc is not this doc's
		// lineage and never will be, and every frame of this doc is refused.
		// Only the server's row can tell them apart.
		let behind: number | null = null;
		if (hint < local) {
			const actual = await this.currentGen(noteId);
			if (actual === null || actual === local) return;
			if (actual < local) behind = actual;
		}
		await this.deps.captureDrift(noteId);
		for (let round = 0; round < MAX_ROUNDS; round++) {
			const state = await registry.encodeLineage(noteId);
			// Behind: nothing to rebase onto (the server never had this lineage's
			// archive, or lost it); keep the text, then adopt the server's lineage.
			const result: RebaseResult =
				behind === null
					? await this.rebase(noteId, state.gen, state.update)
					: { kind: "behind", gen: behind };
			if (result.kind === "stop") return;
			if (result.kind === "current") {
				// lineage_current: the server says this doc already IS its
				// generation (an adopted doc whose record was lost). Keep it.
				if (result.gen >= state.gen) {
					rlog().info("crdt", `lineage: ${noteId} is current at gen ${result.gen}`);
					await registry.setGeneration(noteId, result.gen);
					this.deps.rehandshake(noteId);
					return;
				}
				// The server is BEHIND this doc (a database restore): this doc
				// cannot be its lineage. Keep the text, then adopt.
				behind = result.gen;
			}
			if (behind !== null) {
				rlog().warn(
					"crdt",
					`lineage: server is at gen ${behind}, behind ${noteId}'s gen ${state.gen} (restore?); adopting`,
				);
			}
			if (result.kind !== "merged") {
				const server = await this.deps.readAdoptState(noteId, result.gen);
				const serverText = await registry.previewUpdate(noteId, fromB64(server.b64));
				if (
					serverText !== state.text &&
					!(await this.deps.keepConflictCopy(noteId, state.text))
				) {
					// Never drop local text without its copy.
					throw new Error("conflict copy failed; doc kept");
				}
			}
			await this.deps.prepareReset(noteId, state.text);
			if (!(await registry.resetLineage(noteId, result.gen, state.snapshot))) {
				// Edited since the state the server took: send it again (the
				// server dedupes what it already merged).
				continue;
			}
			rlog().info("crdt", `lineage: ${noteId} reset to gen ${result.gen} (${result.kind})`);
			await this.deps.afterReset(noteId, result.gen);
			return;
		}
		throw new Error("doc kept changing during recovery");
	}

	private async rebase(noteId: string, gen: number, update: Uint8Array): Promise<RebaseResult> {
		const sleep = this.deps.sleep ?? ((ms) => new Promise((r) => window.setTimeout(r, ms)));
		for (let attempt = 0; ; attempt++) {
			try {
				const reply = await this.deps.rebase(noteId, gen, toB64(update));
				return { kind: "merged", gen: reply.gen };
			} catch (e) {
				const body = crdtOpFailureBody(e);
				const reason = typeof body?.reason === "string" ? body.reason : null;
				const replyGen = Number.isInteger(body?.gen) ? (body?.gen as number) : null;
				if (reason === "lineage_expired" || reason === "frame_too_large") {
					// frame_too_large carries no gen: ask the adopt read for it.
					const target = replyGen ?? (await this.currentGen(noteId));
					return target === null ? { kind: "stop" } : { kind: "expired", gen: target };
				}
				if (reason === "lineage_current" && replyGen !== null) {
					return { kind: "current", gen: replyGen };
				}
				const retryable = reason === null || reason === "busy" || reason === "rate_limited";
				if (!retryable || attempt + 1 >= MAX_ATTEMPTS) {
					rlog().warn(
						"crdt",
						`lineage: rebase of ${noteId} stopped (${reason ?? errMsg(e)}); doc kept`,
					);
					if (retryable) this.cooldownUntil.set(noteId, Date.now() + GIVE_UP_COOLDOWN_MS);
					return { kind: "stop" };
				}
				await sleep(expBackoff(BACKOFF_BASE_MS, attempt, BACKOFF_CAP_MS));
			}
		}
	}

	/** The server's generation for a note, from the adopt read. */
	private async currentGen(noteId: string): Promise<number | null> {
		try {
			const state = await this.deps.readAdoptState(noteId, 0);
			return Number.isInteger(state.gen) ? (state.gen as number) : null;
		} catch {
			return null;
		}
	}
}
