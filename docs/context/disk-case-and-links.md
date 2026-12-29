# Context Doc: names that differ in case, and links out of the vault

_Last verified: 2026-12-28, against the adapter code of Obsidian 1.12.7 and mocks. Not tried on a real macOS or Windows disk._

## Case (Engram-obsidian#764)
On a macOS or Windows disk `Plan.md` and `plan.md` are one file; the server holds two notes.

- `getAbstractFileByPath` is exact, so it says "no file" for the twin.
- `adapter.exists(path)` ignores case. `adapter.exists(path, true)` compares the case of the last part only.
- `create` and `createFolder` throw "already exists" for a twin. `rename` allows a change of case of the same file.
- Writing below a folder of another case gives a second file entry for one file on disk.

`hasCaseTwin` (`src/case-twin.ts`) is asked only after the vault refused, so a normal sync pays nothing.
A twin is parked as a `name_taken` issue (`parkCaseTwin`), and `recheckNameTaken` brings the note once the name is free.

## Links (Engram-obsidian#763)
A linked folder shows its files as vault files, but trashing or moving one acts on the real file.
`RealPaths` (`src/real-path.ts`) finds the real path, on desktop only. A remote delete or move leaves an
outside file where it is and puts its path on the ignored list (`letGoOutside`), so it is not uploaded again.

## Build
`import("node:fs")` must become a `require` in `main.js` (`supported` in `esbuild.config.mjs`): it loads only
when called, so mobile never reaches it.
