# Catch-up convergence (missed-delivery healing)

_Last verified: 2026-12-27_

Why a missed CRDT delivery used to be missed forever, and the rules the healing path must keep. The transport has been rewritten twice since the original fix (2026-07: CRDT-authoritative rewire, which removed the per-open `verifyConvergenceOnOpen`; then the REST-converge purge, which deleted `api.getUpdates`/`postUpdate`). The reasoning below survived; for current mechanism read the docstrings around `catchupViaSocket`, `socketConverge` and `commitCrdtConvergence` in `src/sync.ts`.

## Current shape

File-open is a pure local bind. Missed deliveries are healed by socket vault-catchup (`SyncEngine.catchupViaSocket()`, run on connect/reconnect and at `onLayoutReady`) over `crdt_catchup_heads` / `crdt_catchup_delta`. A diverged note is converged by a staged socket re-handshake (`pendingConvergence` + `socketConverge`, committed content-verified by `commitCrdtConvergence`), for live-bound and cold notes alike. `CrdtEnrollment.reset(id)` + `enroll(id)` is the forced STEP1 re-handshake primitive that lifts the once-per-session guard.

## The three failure classes

1. **Create-race:** another writer (MCP/web) creates the path first and the server keeps its id; a client that does not adopt the response id keys its CRDT receive path to a dead local id. Loki tell: `crdt_channel: dropped crdt_msg -> not_found`.
2. **Missed announce black hole:** `crdt_doc_ready` is edge-triggered and enrollment is once per session, so a missed announce never healed until reload unless something re-handshakes.
3. **Ignorant-push deletion:** a client that missed a delivery pushes full content, and the server's three-way merge against its stored snapshot "convergently" deletes content the client never saw. The `base_hash` CAS gate (`pushNote` sends `base_hash = syncState.serverHash`, the server's last-seen `content_hash`, NEVER computed locally) turns that into a 409 that rides the conflict flow (keep-both copy, no silent deletion). Conflict-flow re-pushes deliberately send no base.

## Rules the healing writes must keep

A healing write is itself a write and needs the same staleness and dirtiness discipline as a push. Each rule shipped after a real failure:

1. **Seed-only CAS base.** A note received only over CRDT has no `base_hash`, so a later fallback push bypasses the CAS gate and erases server edits. Seed `serverHash`/`version` from the event gated on `prior?.serverHash === undefined` (no base yet, NOT "file exists", because the room delivery races the file onto disk). Never advance a real base: stamping the announced hash over it marks the note converged before the body lands and defeats every recovery path.
2. **Dirty guard before backfill.** "Server moved" is not enough. If the LOCAL file also diverged from the last-synced hash a backfill silently erases the unpushed local edit. Both diverged (#835), there are two cases:
   - **The edit is only in the file.** When the row's text shows a sure merge (`mergesWithRow`), the edit WAITS in the file (`editAwaitsServer`) until the server's state is in the doc; the write behind that takes it in with `mergeSure` on the server's text. Whoever would replace the file's text meanwhile asks one question first, `isKeptElsewhere` (does the doc or a copy have it?): a write (`takeInUnseen`), an editor about to show the doc's text (`keepFileEdit`, asked when it attaches) and a delete (`shouldKeepDriftCopy`). An editor that has asked but is not live yet (`openingEditors`) does not send what is typed, so its autosave is not recorded as synced text until `editorSettled`, and not while its question still runs: the editor can be gone by then (a rename), and a save recorded meanwhile clears the base that the question merges from. New code that replaces the file's text must ask it too. No server text within `CONVERGENCE_HOLD_MS` of the FIRST row: a copy, then the push.
   - **The edit is in the doc already** (the startup check, a push before the socket joined, an opened editor, a save while offline). The server's change then meets it as concurrent character changes, and where paragraphs moved those mix into text neither device had. So a file edit taken in before the device has caught up is remembered, also across a restart (`src/crdt/early-edits.ts`), and each write after a server change first asks `keptBothSides`, which judges the text the doc really has: two texts that are alike do not mean that their characters are (a line taken out and typed again is a new one). A mix gets a copy of the local text. A property both sides set keeps one value, by Yjs client id, so from either side: the copy then has the other one (`addLostValues`, #909), judged by what the text shows (a raw line hides a value, a key not in the order shows nothing). An open editor's save is checked the same way, for its properties only: the body is merged as it is typed. A value that came in under unsaved typing and is replaced by that save gets a copy too (`keepUnseen`). Every server update goes to `EarlyEdits.receive` as it came, right before `Y.applyUpdate` (two places: `applyRemoteUpdate`, `receiveNow`; a new one must do it too). Yjs's own `update` event leaves out deletions the doc already had, and does not fire when that is all. When the server may have had our edit already (`mayHoldOurs`), its deletions include ours and nobody can tell which the other device made too: then text changed right where we deleted, or a line that both may have moved, counts as a mix. After a restart the row leg still copies instead of merging (`mergeBaseOf`), unless a push already moved the baseline.

   `mergeSure` is THE three-way merge: it refuses overlaps, and clean merges that may still be wrong (a paragraph stands twice, or one side's words went to another line). No merge base, or a base that is not the recorded baseline (`baseIsStale`: the vault folder was restored to an older state, the doc and its base in IndexedDB were not): a copy.
   An app that closes before it saves its rows looks the same: base newer than the row (#959). The opposite looks the same too: server text written to the file while the topic is refused makes the ROW newer, the doc lacks that text, and merging it as the user's edit doubles it. So every base has a mark (`<line>:<n>`, saved with it, `n` grows), and a row recorded with a base keeps that mark (`FileSyncState.baseMark`). Only a row whose mark is older, of the same line, proves the base newer; then a file that only adds to the base merges, since nothing can read as deleted. No mark (rows and bases of older versions, a hash recorded without a base), another line, or an edit that removes or replaces text of the base: a copy. A row whose hash moves without a base also marks the stored base invalid at once, while the topic is refused too (`markBaseOlder`): a crash before the rows are saved would bring the older row and its mark back. Do not compare hashes of earlier bases instead: text can go back to what it was.

   A row with recorded hash 0 is a row, not "no row": the file may hold an edit (`needsColdReconcile`), but nothing shows what it was made from (`baselineUnknown`), so that edit gets a copy at the row and when the note is opened. The startup check still merges it from the stored merge base, as before #835.
3. **Re-check identity after every await before writing.** `materializeRelocated` is unawaited and races the pull's id-keyed move; a stale old-path upsert re-created a tombstoned file, whose modify event re-pushed it under a FRESH mint (server-side path resurrection). Re-check id to path after the `projectedText` await, immediately before the write. `flushFromCrdt` has no identity guard and fails open.
   A write is tied to its note and its file, not to its path (`WriteTry.id`, `WriteTry.file`): a remote rename moves the id and the row first and the file later, a local one the file first. `rowPathOf` finds the row of a file, and `fileOnItsWay` the file of a note whose rename still runs; a write there must not make a second file. A file whose note has one at its new path (`isOldCopy`) is neither written nor pushed.
4. **A bound editor is the sole writer.** Never write disk under a live-bound note; divergence there forces a reset+enroll re-handshake.
5. **Never record a hash or seq for bytes you did not apply.** See `crdt-empty-placeholder-cold-rooms.md`.

A push reads the file with its baseline (`readWithBaseline`): text read before a write of the server's text, merged from the base after it, reads as the user taking the server's words out. An edit the doc took in without a row (the startup check) is the base of the next one (`diskBaseFor`), or its lines come in twice.

## Who may replace, move or remove a note's file, or drop its row

The question is `isKeptElsewhere`: does the doc or a copy have the file's text?

| Step | Does it ask? |
|---|---|
| `tryCrdtWrite`, `replaceKeepingEdits` (every write of server text) | Yes, through `takeInUnseen`. The write itself (`replaceIfStill`) replaces only the text that was asked about |
| `keepUnpushedEditOnMove`, `growCopy` | No need: `replaceIfStill` on a text they merged, or a copy nobody touched |
| Delete in the feed or live, note missing from the manifest | Yes, `keepUnconfirmedText`. An edit already merged into the doc also counts until the server has confirmed it (`unconfirmed` on the row, cleared only by `settleRow`): the row is at its baseline then. A file with no row, because renames crossed, is compared with the merge base (`offBase`). A save after that question gets its own copy for the two deletes (`readBeforeDelete`); for the manifest it does not, as before #835 |
| `putAwayOldCopy`, `sweepPendingOrphans` (old copy of a moved note) | They ask `keepText`: is this text synced, or in the note? If not, a copy. `trashKeeping` rereads the file, again after each copy, until it stays the same. Only a save during the trash call itself is missed; it is in the trash |
| `resolveStuckMove` | No need: it always makes a copy when the texts differ |
| `moveIfIdRelocated`, fallback after a failed rename | Yes, `putAwayOldCopy`: the text is safe first, then the trash. No copy possible: the file stays as a stuck move. First the move is tried again when the note was renamed again meanwhile (its first target folder can be gone), #868 |
| `pushFile` of a file whose rename still runs | It pushes to the note the file belongs to (`noteOnItsWay`), never to a new id. A new id made a second note, then a second file, and this one was trashed as an old copy (#868) |
| `pushFile`, server says `recently_deleted` | Yes, `keepUnconfirmedText` (#818) |
| Wipe before a full pull | No: the user chose it |
| `renamePath`, `rekeyMoved` | No need: the row moves with its baseline and `unconfirmed`. The caller lets a running write end first (`moveIfIdRelocated`), or the write follows its file |
| `dropPath` | Only after the file is gone or put away, or for a note that is uploaded anew (`resendUnprovenNotes`) |

**A write and a delete can cross.** Both wait on disk, so each asks again after its waits (`tests/delete-during-write.test.ts`):
- A write stops once its note is gone (`WriteTry.gone`). The delete took the row, so the write made the file anew, or saved the file's old text as a replaced copy (#902).
- `keepUnconfirmedText` judges the text the file holds now, whatever it said about the text it read first. Judged against the row a write had just stored, the older text read as an unsent edit, and the server's own text went into a conflict copy (#885).
- A frame can reach the server after the delete, before this device has applied it: a handshake that waited for the heal pool (`poolIdleHeal`). The server answers `note_not_found`, which clears the row's hash so that a dropped edit is sent again. Not when the server had confirmed the text (`serverTookText`): then the delete took the server's own text for an unsent edit (#885).

**The path of a deleted note can be another note's already** (`tests/late-news-other-note.test.ts`, `src/file-arrivals.ts`):
- A create that ends after its note's delete takes its file away again (`takeAwayLate`). It checks who has the path right before the trash. The trash is marked `renamedAway`: its delete event looks up the note by path, and would tear down the new one.
- Another note's row or write for that path waits for that, 2 s at most (`arrivals.others`). A row waits in `moveIfIdRelocated`, which every inbound row passes, before anything reads the file.
- A delete waits for its own note's move to that path (`moveEnded`). Before the move is recorded, it reads as the old leg of a rename and is dropped.
- An old leg at a path that another note holds does nothing.

**A folder move has a gap between file and id** (`tests/folder-move-one-note.test.ts`, #865):
- Into a folder that is there already, each file moves first and all ids follow in one batch. `followingFiles` holds each file from before its move until then, so a save in between belongs to its note. Without that it got a new id, and two notes undid each other in one file.
- A conflict copy whose folder went away is written beside the note where it is now (`writeNewCopyBeside`). A failed copy puts the text into the note itself, under a marker.

**A name can pass to another note before the first one's file has moved** (`tests/old-name-taken.test.ts`, #908):
- Ask `noteOfFile(file)`, not the id map by path: the file's own note comes first. By path, an edit of the first note replaced the text of the second one, on the server too.
- `followingFiles` holds a file from the moment its note's id moves. The next note waits for it to leave (`clearTheWay`).
- Text at a name that changed hands, which neither note has on record, goes to a copy.
- A note deleted while its file moves: the move takes the file away when it ends (`moveFollowingIdentity`).

**Two notes can trade names, and then neither file can move first** (`tests/traded-names.test.ts`, #908):
- `ownerOf(file)` is the note whose text the file has, whatever its path says. It is learned when text is written or taken in, never in bulk from the id map: that can be cross-wired.
- A note owns one file, the newest. A write that ends after the user renamed its file claimed that file again, and the note later put it over its newer one.
- `makeWay` moves the file in the way to its own note's path, or beside it (`x (moving <id>).md`) when the notes trade. `settleFiles` tries again when that path is free, and waits for folder moves. `finishSwaps` cleans up what is left, on every reconcile.
- The name between two never leaves the device (`holdsBeside`, `tests/traded-names-stay-local.test.ts`): the server takes a create for a known id at another path as a rename, and the note got that name everywhere. Any code that sends `file.path` checks it right before the send. The held push runs when the file has arrived, and a conflict copy is named after the note's path (`copyNameFor`).
- While a file is on its way, its row is under the path the file has now, and the row or the id at the note's own path can be another note's. Go from note to row with `rowPathOfId` and from row to note with `noteOfRow`, never the id map alone: an edit went to a conflict copy, or replaced the other note's text (#961). Each save writes the note id (`owner`) into the row of every file on its way, read from `followingFiles`, and `adoptOwners` gives it back at the next start, before anything folds a file. Before a file is moved to a path where a saved row names an owner, the records are saved (`saveOwnersBefore`): else a crash leaves an owner that names the wrong file.
- A file that has arrived leaves `followingFiles`. Left in it, `settleFiles` moved it back after the user had moved it. `ownerOf` stays.
- One move per file and per note at a time (`renaming`, `carried`). Two at once lost an edit.
- A push that finds another note's file stops and starts over (`OTHERS_FILE`).
- A file waits for a running rename of any folder above it (`foldersAtRest`). Moved in between, it went along to a path nobody asked for and the note got a second file.
- Our own folder move fires a rename event per file, with no mark that it was ours. `wentWithOurFolder` drops it when the note already has another path: taken for a user's rename, it undid the other device's newer name on the server (part of #911). If the note is still at the event's old path, the user renamed it meanwhile, and the event must run.
- Judge a file's text only when it was read with `readWithBaseline`. A write that ends during a plain read moves the baseline, and the older text then reads as the user deleting the server's words. `captureDiskDriftBeforeRemote` does the same inline: one async step more there, and typing saved at that moment is left only in the conflict copy, not in the open note.
- A move that comes through the shared path list only records that the file must follow. The note's row then finds the id at its new path already, so `moveToNewPath` must start the move there too (`tests/list-moves-note.test.ts`, #913): writers leave a file on its way alone.
- A retry that holds a file across an `await` checks its path again before it trashes it (`resolveStuckMove`): another move can have taken that same file to its new path.

`tests/waiting-edit-moves-random.test.ts` runs these against each other in random order. A new step belongs in its list.

## Gotchas

- `pushNote` call shapes are pinned by tests with `toHaveBeenCalledWith`; never pass trailing `undefined` (it changes `arguments.length`). `base_hash` is the 6th positional.
- Two defaults in two resolvers: the push-409 path under "auto" writes a conflict copy and force re-pushes; the no-handler fallback keeps remote.
- `flushFromCrdt` resolves via `getAbstractFileByPath`, writes with `vault.modify`, and skips when disk already equals content.
- Breadcrumbs: plugin rlog warns `CRDT catch-up:` and `bind-time divergence:` mark the healing paths firing.

## References

- Pinning e2e (engram repo): `e2e/tests/test_84_create_race.py`, `test_85_missed_delivery_no_deletion.py`
- `crdt-editor-bind-race-pollution.md`, `crdt-pull-gated-by-create-ack.md`
- Architecture it serves: `../engram-workspace/docs/context/identity-as-crdt-decision.md`; seq-fence data-loss class: `../engram-workspace/docs/context/crdt-catchup-backfill-revert-and-seq-fence.md`
- Open: plugin #203 (CRDT-frame leg: serverHash lags checkpoint, errs toward false conflict), #206 (flush-loop dequeue clobber)
