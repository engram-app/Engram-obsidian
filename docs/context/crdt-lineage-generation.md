# CRDT lineage generation (client side)

The backend can compact a bloated note: it rebuilds the doc from its text as a
fresh Yjs lineage and bumps `notes.crdt_generation` (wire field `gen`). Yjs
merges by op identity, so an old-lineage doc meeting the new one doubles the
text (#958). The plugin keeps the two apart and moves its doc forward through
one recovery path. Backend spec: `engram` repo,
`docs/superpowers/specs/2026-12-10-crdt-compaction-epoch.md`.

## Where the generation lives

- `ProviderRegistry` stores it per note under the `lineage-gen` key in the
  doc's own y-indexeddb database, so it is cleared together with the doc and
  can never outlive it. Missing record = 0. It is loaded before the provider
  activates, so the first frame carries it.
- `Entry.gen` is the in-memory copy. `generation(id)` hydrates and reads it;
  `generationSync(id)` is for the live binding only.

## Wire

- `crdt_msg`, `crdt_doc_update`, `crdt_doc_state` always send `gen` (0 too).
  The provider's send closure passes its own entry's gen; `crdt_doc_update`
  reads the gen BEFORE encoding (a reset in between sends new bytes under the
  old gen, which the server refuses, never the reverse).
- Pushed `crdt_msg` and `note_yjs_update_gen` carry `gen`; `note_yjs_update`
  is always 0. `NoteChannel.frameGeneration` parses it (absent 0, malformed
  dropped).
- A `lineage_stale` error reply on any frame fires `onLineageStale`.
- `crdt_rebase {doc_id, gen, b64}` (full doc as a raw v1 update) and
  `crdt_doc_state {..., adopt: true}` are only used by recovery.

## Fences (never apply bytes of one gen to a doc of another)

`ProviderRegistry.receive` and `applyRemoteUpdate` take the bytes' gen and drop
them on mismatch; a newer gen fires `onLineageAhead`. `readServerDocState`
checks the reply's gen against the doc's. `applyPushedNoteUpdateNow` checks
before any side effect (drift capture, head).

## Recovery (`src/crdt/lineage-recovery.ts`, wired in `wiring.ts`)

Single-flight per note. Not started while the sync gate is shut.

1. `captureLineageDrift`: the existing `captureDiskDriftBeforeRemote` ingest.
2. `crdt_rebase` with the whole doc. `busy` / `rate_limited` / transport
   errors retry with backoff (6 tries, then a 30 s cooldown); the doc is
   untouched until an ok / `lineage_expired` / `frame_too_large` /
   `lineage_current` reply.
3. `lineage_current {gen}` (gen >= local): the doc already is that lineage
   (its record was lost). Record the gen, re-handshake, keep the doc, no copy.
   A gen BELOW local (database restore) is handled like expired.
   Any mismatch is a hint: a LOWER gen on a frame, or a `room_unavailable`
   naming a gen, makes recovery read the row (adopt read) first. Equal: a late
   frame, nothing touched. Lower: a restore; skip the rebase, keep the text as
   a copy if it differs, adopt the server's lineage into an empty doc.
   Open editor: a reset destroys the bound doc before the new one exists.
   The live binding treats a destroyed doc like a generation change and keeps
   keystrokes typed in that window (dirty flag and base carried across the
   re-attach), so the reconcile forwards them into the new doc.
4. `lineage_expired` / `frame_too_large`: read the server state with
   `adopt: true`; if its projection differs from the local text, keep a
   conflict copy (`keepConflictCopy`). A failed copy aborts: never a silent
   drop.
5. `prepareLineageReset`: if disk still holds the doc's text, record it as the
   synced baseline so the adopt's first-load write replaces it.
6. `resetLineage(id, gen, snapshot)`: refuses if the doc moved past the
   snapshot the rebase sent (then rebase again). Otherwise destroys the doc
   with `clearData` and NO tombstone, and only then writes the new gen into
   the new database. A crash in between leaves no doc, never the old doc with
   the new gen.
7. `adoptResetLineage`: drops the note's queued crdt nudge, then
   `adoptServerLineage(..., {adopt: true})`. The editor re-binds
   (`rebindPath`; `needsReattach` compares the gen).

Tests: `tests/crdt/lineage-generation.test.ts` (a server model of
`CrdtCompaction.rebase`; "an offline edit made before compaction lands exactly
once" also shows the naive merge doubling).
