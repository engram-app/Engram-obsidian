# Context Doc: names that differ in case, and links out of the vault

_Last verified: 2026-12-29, against the adapter code of Obsidian 1.12.7 and mocks. Not tried on a real macOS or Windows disk._

## Case (Engram-obsidian#764)
On a macOS or Windows disk `Plan.md` and `plan.md` are one file; the server holds two notes.

- `getAbstractFileByPath` is exact, so it says "no file" for the twin.
- `adapter.exists(path)` ignores case. `adapter.exists(path, true)` compares the case of the last part only.
- `create` and `createFolder` throw "already exists" for a twin. `rename` allows a change of case of the same file.
- Writing below a folder of another case gives a second file entry for one file on disk.

`hasCaseTwin` (`src/case-twin.ts`) is asked only after the vault refused, so a normal sync pays nothing.
A twin is parked as a `name_taken` issue (`parkCaseTwin`), and `recheckNameTaken` brings the note once the name is free.

A note that already has a file here, and gets a taken name elsewhere, keeps that file at its old path. The record is in
`stuckMoves` with `twin: true`: no retry cap, no conflict copy, saved over restarts. Until it moves, "the file of this note"
is `fileOrWaiting`, not `getFileByPath`: a delete that asks only the new path leaves the old file, which then comes back as a
new note. Before anything is written at the new path, `waitingComesHome` moves the file there, or a second file appears.
A rename of the waiting file by the user is a rename of its note (`waitingRenamed`).

## Links (Engram-obsidian#763)
A linked folder shows its files as vault files, but trashing or moving one acts on the real file.
`RealPaths` (`src/real-path.ts`) finds the real path, on desktop only. A remote delete or move leaves an
outside file where it is and puts its path on the ignored list (`letGoOutside`), so it is not uploaded again.

- Those entries are apart from the user's own ignores and end with the vault connection (`IgnoredFiles.clearOutside`).
- A path on that list can be a live note's path again. `tryCrdtWrite` and `captureDiskDriftBeforeRemote` leave the file alone;
  `syncAgain` (Restore) treats its text as unrecorded, so what the server lacks goes to the folder for replaced notes.
- A change of case only (`a.md` to `A.md`) cannot get a copy: the file waits, and the user is told to rename it (`notRenamedOutside`).
- Notes that trade names: both files are let go. No swap is started, because the first move would not free the path.
- `realpathSync.native` can fail where `realpathSync` works. When both fail the file stays and an issue is recorded (`whereIs`).

## Build
`import("node:fs")` must become a `require` in `main.js` (`supported` in `esbuild.config.mjs`): it loads only
when called, so mobile never reaches it.
