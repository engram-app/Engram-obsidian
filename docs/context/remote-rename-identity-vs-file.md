# A remote rename: three bugs, one shape

_Last verified: 2026-10-03_

Renaming a note in the web app produced three distinct failures in Obsidian.
They were fixed in this order, and only the third is really about renames — the
first two were general defects a rename happened to expose.

1. **Live sync died.** The rename landed, then typing stopped syncing until a
   reload. `fan-out skip (recent local delete)`, `op-replay skip`.
2. **The editor's doc was destroyed.** `NoteDestroyedError` on every read.
3. **The file was recreated rather than moved.** Right bytes, new file — so
   Obsidian closed the tab, backlinks re-resolved, creation date reset.

## The shape they share

A rename is broadcast as **two frames** — an upsert for the new path, a delete
for the old — and the note's identity moves *before* its file does. Every bug
here is some code treating one of those halves as the whole truth.

### 1. Ordering (`fix: apply stream events in order`)

`main.ts` fired `void handleStreamEvent(event)` per frame, so the two legs ran
as concurrent tasks. When the delete won, `pathForId` still answered the old
path, the rename read as a genuine death, and the id was tombstoned for the 60s
delete-wins window. Serialized in the engine, where the invariant lives.

### 2. Tombstone and teardown on a server-decided delete

`handleDelete`'s remote-applied branch tombstoned the id and tore down its
Y.Doc. That guard exists for delete-wins (#970) — *our* delete racing a peer's
in-flight frame. Applied to a delete the server already made, it is backwards:
a later server frame for that id is newer truth, and it was the only frame being
silenced. The branch had **no test coverage at all**.

The old-leg branch also trashes the stale file, and that trash re-enters
`handleDelete` as an ordinary delete — so it destroyed the room its own comment
says to never tear down. A `renamedAway` marker carries the intent across the
trash boundary.

### 3. Identity moves, the file does not

The real rename bug, and the one that took five attempts.

**A claim erases the old key.** `SyncStore.set` evicts any entry naming the same
id at another path — correct, and it is exactly what makes a rename
unrecoverable afterwards. Once the map answers the new path, nothing remembers
the old one, so a rename is indistinguishable from a note appearing from
nowhere. `applyChange` then finds an empty target and creates.

Several paths race to materialize the new location — the id-keyed mover, the
discovery create, the CRDT flush. Whichever loses finds the target occupied and
degrades to create-here + trash-there. **Which path won only changed the log
line; the outcome was the same**, which is why fixing any single one of them
did nothing.

Fixes, in the order they were needed:

- All materialization funnels through `createFileWithFolders`, so the
  create-vs-move decision belongs there, once.
- The origin is recorded when identity moves (`relocatedFrom`, TTL'd).
- **That record is usually empty**, because the map is also reached by the
  doc-ready announce, catch-up and discovery, which leave no record. The
  fallback is `data.json`'s cached mapping, which a claim does *not* erase —
  `SyncStore.priorPathsForId`. Treated as a hint: the candidate counts only if a
  file is really there, and the target must be empty.

Verified live: `vault rename ... from=...` with no create/delete pair.

## Why this took so long

Five wrong fixes, and the pattern is worth naming: **every one was reasoned from
code and every one was refuted by the logs.** Each time, the map had already
moved past the layer being patched — in a different way each time.

- The plugin's own `client_logs` is the ground truth (`plugin_version` column
  included, so "is my build even running?" is answerable — twice it was not).
- Second-precision, batch-flushed timestamps **cannot** establish emit order.
  Do not argue orderings from them.
- The decision that mattered — `moveIfIdRelocated`'s early return — was silent,
  so a vault where it fired every single time looked identical to one where
  renames worked. The `rename-trace 1/3..3/3` lines exist to keep that visible.

## The design that avoids this

The alternative has no delete/upsert pair to reconcile: diff a shared index and
emit one `rename` op when an id exists on both sides, then move the file and the
bookkeeping together. The load-bearing piece is an **engine-owned id→file
binding, separate from the shared identity map** — so "where is this note's
file" is always answerable and none of the above can arise.

We use `vault.rename`, not `fileManager.renameFile`: our server rewrites links
for renames it originates, and renameFile would rewrite them again. renameFile
is only right against a server that does not rewrite at all.

**The durable id→file registry is the real cure** and we still do not have one.
Everything above reconstructs it after the fact. See #1401 (index CRDT as the
single identity source); the index wire currently ships off.

## If you touch this again

- Do not reintroduce `void handleStreamEvent(...)` at any call site.
- `markRecentlyDeleted` takes a path for a reason. A remote-applied delete must
  not tombstone.
- No e2e test asserts move-not-recreate. Every inbound-rename test checks the
  bytes land at the new path, which passes when the file is destroyed and
  rebuilt. That gap is why this was invisible.

## A name that stays different for good (#911)

_Last verified: 2026-12-29_

The feed sends a row once. When renames cross, the row that tells of another
device's rename can be applied under the old name, and nothing brought the name
again: the check of all names at connect read "the server does not list our
path" as a rename of ours on its way, every time. Three rules now:

- `missedRename` (`reconcileNoteIdMapFromManifest`): the server's name wins when
  its row is at or below the feed cursor and no rename made here is unsent
  (`relocating`, a queued op, the fence, or an event in the gate journal, which
  the check runs before) and our row is no newer than the list request. Not for a name a file here has: the id
  would go to that file and its text into the note. Not for a name
  `inboundFileProblem` refuses: later edits of the note were never sent.
- A folder move by another device keeps `relocating` on the rows in it
  (`renamePath` with the folder's move). It was stripped, so the user's own
  rename was never sent, and the rule above would have undone it.
- A folder rename event of our own move is marked when it fires (`movedByUs`).
  The folder index alone cannot tell once the old path is a new folder's.

`movingDevice` answers the device's own folder moves only with
`server.answersFolderOps = true`; without it such a move stays queued.

Two more ways to the same end, both from taking a rename for something else
(_verified 2026-12-30_):

- **The user renames a file while we move it.** Obsidian queues renames, each with
  the path of the moment it was asked for (1.12.7, `adapter.rename`), and fires the
  event before the call ends. So the user's rename lands, ours fails with ENOENT,
  and the user's event names the old path we had marked: it passed for our echo and
  was never sent. `renameInVault` now owns the marks and knows where each running
  move ends; `isOwnMove` compares that with where the file is.
- **A rename's old leg removed the note's only file.** The `delete` for the old
  path can be handled when the note is back at that path (its folder moved back, a
  late create reply). The path does not tell then, the seq does: the old leg has the
  seq of the upsert for the new path, sent just before it, and a real delete gets a
  new one. `outlived` drops a delete at or below the newest seq the note was alive
  at. The row stayed, so no later check brought the file back. The same leg
  asks again after each wait whether the note came back, and leaves a file that is
  another note's on its way (`isOthersFile`).

## Renames that follow each other quickly (#865)

_Last verified: 2026-12-31_

A wrong name has to be gone after the next check against the server's list. Six ways it
was not:

- **The fence of our own rename outlived its reason.** `pendingLocalMoves` holds back
  older paths for 2 minutes after a rename made here. Another device's rename in that
  time passed for an older one, and the list was read the same way. A list asked for
  when the rename had nothing left to send (`isRenameUnsent`) is newer than the rename:
  it ends the fence.
  So does a feed row with a higher seq than the echo of our rename. Held back, its text
  was merged into the file under the old name: a board's, as if it was plain text.
- **A move ended at a path the note had left.** `moveFollowingIdentity` had a rename on
  its way to the disk, and the note was renamed back. Whoever did that found the file
  still at the old path, in place, and dropped it from `followingFiles`. The move now
  asks where the note is when it ends.
- **The answer to our rename put the note back** at the name it was sent with, while the
  file was on its way to a newer one (`createAckPath`).
- **A folder's fence was set after its rename on the disk** (`recordFolderMove`). A feed
  row handled in between took a note out of the folder again, or left its file without
  an id. Now it is set first.
- **A live event was not asked about folder moves**, nor was the echo of a rename made
  here (`wentWithFolder`). It took the file out of the moved folder; with the folder's
  own move at the same time the note ended without a file.
- **A nested folder went along with one we moved**, and the index had that name for
  another folder by then. It was sent as the user's folder move, and undid the other
  device's. `handleFolderRename` never sends for a move of ours.

The random tests (`waiting-edit-moves-random`, `type-change-rename`) fail on a wrong name,
a missing file or a text that differs. A run with `ALL=1` can still end with an old text
after a crash during a write (seed 737), or lose an edit saved between the last read of a
file and its removal after a delete elsewhere (`trashKeeping`, seed 549). Neither needs a
rename.

## A text that stays different for good (#971)

_Last verified: 2026-12-31_

The doc had the server's text and the file did not. A write of the doc's text was
dropped, and the file then read as synced, so nothing wrote it again. Rules:

- `settleUndecided` true means settled, not written: another caller's write may have
  settled it with older text. Who has text to write goes on and writes it.
- A write does not give up right after it took an edit in (`tookIn`): the edit's own
  modify event then finds nothing to send.
- A conflict copy moves with its folder: `keepHeldText` records where it found it.
- The retry of a first load asks the doc again, unless its text was merged there.
- An old file is not put away once the note is back at its path (`isBackAt`).
- `commitCrdtConvergence` asks where the note is after each wait. At the path from
  before a rename it found no row and recorded an unsent edit as synced; the next
  server update then overwrote that edit.

## While the file is on its way (#975)

_Last verified: 2026-12-31_

A remote rename moves the id and the row first and the file some disk calls later.
In between, a lookup by path misses the file, and "no file" was read as "nothing to
do". Three ways that went wrong:

- An editor opened on the file asked for the file's own edit to be taken in. The
  lookup at the new path found no file, so the edit counted as kept, and the editor
  showed and saved the doc's text over it. Ask with the file (`fileWithNote`).
- An editor asked its id by the old path, which had none any more: it got a new id
  and an empty doc. `noteShownAt` answers with the note the file belongs to.
- `writeIfDiskBehind` looked at the path from before its wait, found nothing, and
  the old text was recorded as synced.

Taking the file's text in is not free either: with no merge base it is a two-way
diff, and a line another device writes meanwhile reads as deleted here.
`keepFileEditNow` only records a text the doc has already.

## The app closes while the file is on its way (#978)

_Last verified: 2026-12-31_

`followingFiles` is in memory only. After a restart in that window the note had no
file, and the old file had no note and was sent as a new one. The saved records now
tell:

- `exportSyncState` writes the note's row at the path its *file* has, with `owner`
  naming the note, also when the row in memory went ahead to the new path. It is
  worked out from `followingFiles` at each save: no write of its own per move, and
  nothing to clear once the file is home. `noteIds` in the same save has the new path.
- `adoptOwners` (at `setReady`) reads that back: file, row and merge base at the old
  path, the id ahead. The first check of all names moves the file (`finishSwaps`),
  before the startup pass and the push look at it. Offline the file keeps its old name
  until then, and an edit in it still goes to its note.
- With a file at both paths, the old one is put away only when it has the recorded
  text (`sortTakenHomes`). A stranger's text at the new path then goes to the replaced
  notes. With any other text at the old path both files stay: no match is no proof.
  The row and the "not saved yet" mark change together, after the reads.
- When another file takes the new path while the note's own one still waits, the row
  leaves the old path with it (`letGoOfFile`). A row left there made the next full sync
  trash that file as deleted on the server.
- The first check of all names can fail or stop early. Until one succeeds the row waits
  at the old path, so the delete pass of a full sync asks whose file it is (`homesTaken`,
  `noteWithFile`), not only which id has that path.
- `saveOwnersBefore` saves once for all files that are home by now. One save per file
  made a folder rename into a name another folder just left write the records once per
  note.
- A version before `owner` finds the row at the old path and the id at the new one, a
  state it had after other restarts as well.

Records an older version saved in that window name no owner: that one restart still
has the old outcome.

Still open: a file at the new path that the engine already marked as another
program's (`waitForSave`) when the app closes. The old file is then not known as the
note's, and is sent as a new one.
