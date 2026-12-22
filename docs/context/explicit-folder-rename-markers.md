# Context Doc: Explicit folder markers on a rename (folder_ops off)

_Last verified: 2026-12-05_

## Status
Fixed in PR #750 (R3 and R1 from the folder-switch case B run on staging).
Applies while folder_ops is OFF, which is prod today. With folder_ops ON the
folder op moves markers server-side and none of this runs.

## Symptom
- R3: a local folder rename leaves an empty ghost of the OLD folder on every
  other device, and it comes back after being deleted.
- R1: after a server rename the device missed, the emptied old parents stay
  on disk and `seedEmptyFolders` uploads them again as explicit folders, so
  the ghost spreads.

## Rules (`src/sync.ts`)
- **Local rename moves markers** (`renameExplicitFolders`, called from
  `handleRenameNow`). Every explicit marker at or under the old path moves:
  create all new markers first, in ONE call (`createFoldersNow` ->
  `POST /folders/batch` for 2 or more: one unit of the 120-a-minute create
  budget per 500), then delete the old ones deepest first.
- **Old marker waits for the new one** (`explicitMoves`, old -> new). If the
  create did not land (offline, 5xx, 429), `deleteFolderNow` drops the old
  path from the LOCAL set only and keeps the server marker. The next good
  poll (`syncExplicitFolders`) retries the create (`failedFolderCreates`),
  then deletes the old marker, and never re-makes the old folder on disk
  while it waits. Deleting first would leave the server with neither name,
  and every peer would trash the folder until the create was retried.
- **Per-descendant events.** Obsidian fires one rename per descendant folder.
  `explicitRenames` claims the old paths the outermost event is moving, so
  inner events skip them. Under a closed gate the events are journaled; the
  duplicates replay as no-ops (`createFoldersNow`/`deleteFolderNow` check the
  explicit set).
- **Case-only rename.** The server keys markers by exact name, so `Foo` ->
  `foo` is a create plus a delete. A peer that sees `Foo` dropped while `foo`
  is listed does not trash `Foo`: on a case-insensitive disk it is the same
  directory.
- **Dropped chains (R1).** A name the server stopped listing is cleaned with
  `removeEmptyFolders`, which walks up through what it empties and stops at a
  folder that is still explicit or still owed a create. The name joins
  `droppedExplicitFolders`, which `seedEmptyFolders` skips.
- **A poll older than our own write (H -> H2 ghost).** The H2 create's
  `folders.batch` broadcast starts a poll on the renaming device too. Its
  list could be read before the H delete landed, and by then
  `deleteFolderNow` had already cleared `explicitMoves`, so the poll
  `ensureFolder`ed an empty H. The delete's `finally` then dropped H from
  the local set, so no later poll saw H as "dropped" and
  `droppedExplicitFolders` never covered it: `seedEmptyFolders` pushed H
  back as explicit minutes later (staging: +4.7 min, original row revived
  on every device). Fix: `ownFolderWrites` records every marker create and
  delete this device sends; `fenceOwnFolderWrites` lets the local answer
  win for those paths in any poll numbered at or before the write's
  landing (deleted: dropped from the list; created and tracked: kept, so a
  stale list cannot trash a just-renamed empty folder). Pruned once no
  running poll predates the write (`pruneFolderWrites`).
- **Batch rename leaves wait for a good poll** (`pendingFolderLeaves`,
  `leaveRenamedFolders`): a failed re-poll must not lose the leave.

- **Live creates share one request** (`queuedFolderCreates`, Engram#2161).
  Obsidian fires one `create` per folder of a copied tree. The first goes at
  once, the rest wait and go together. A delete or rename reaches a waiting
  create; a 429 or a gate that closes hands the queue to
  `failedFolderCreates`, which the next poll sends.
- **A delete or rename during the request** (`sentFolderCreates`): the path is
  in no other set then. The old path becomes an owed delete at once
  (`failedFolderDeletes`), not when the reply lands: the server broadcasts
  before it answers, so a poll can list the folder first and re-make it on
  disk. The new path is queued when the create lands. A good poll forgets an
  owed delete the server does not list, else it would delete a folder made
  there later on the web, and one runs as soon as the request ends, landed or
  failed. With folder ops on, the op moves what was already
  sent.

## Limits (accepted)
- A folder deleted or renamed during its create request while offline stays an
  owed delete until the next good poll. An empty folder made at that path on
  another device before then loses its marker. A create that times out and is
  stored only after that poll can come back.
- `explicitMoves`, `droppedExplicitFolders` and `pendingFolderLeaves` are in
  memory. After a restart the journaled delete runs even if its create has
  not landed yet, and a dropped folder still on disk can be seeded again.
- On a case-SENSITIVE disk a case-only rename leaves the old-case empty
  folder on peers (skipped by the case guard).
- `syncExplicitFolders` is not serialized; two overlapping polls can apply a
  stale list. The next poll converges.

## Tests
`tests/sync-folder-events.test.ts`: "local folder rename moves explicit
markers (folder_ops off)", "dropped explicit folders after a missed rename"
and "explicit-list poll older than this device's own folder write".

## Related
- `folder-move-follow-race-empty-old-folder.md` (the folder_ops-on follow)
- `folder-ops.md`
- `crdt-sync-store-hiding-layers.md` (every hiding set needs a clearing event)
