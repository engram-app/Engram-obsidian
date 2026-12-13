# engram-core (wasm)

Pure-Rust core compiled to `wasm32-unknown-unknown` and inlined into `main.js`.
Today: the attachment sync hash (`fnv1a_base64`), base64 encode, and
attachment content format v2 (segment AAD, layout and part-size rule, the
plaintext digest), which comes from the backend's own `engram_core` crate.

## Layout

- `src/lib.rs`: the core. Plain functions over byte slices; no I/O, no
  allocation, no wasm or rustler types.
- `src/segment.rs`: re-exports `engram_core::segment` (engram-app/Engram
  `native/engram_core`, a cargo git dependency pinned to one commit in
  `Cargo.toml`) and only converts sizes to the `f64` numbers JS passes. No
  format rule is copied here: the NIF, this plugin and the web app run the
  same source. AES-GCM itself runs in WebCrypto (hardware AES on every
  target), see `src/attachment-segments.ts`.
- `src/wasm_abi.rs`: the only wasm-specific code. A plain `extern "C"` ABI (no
  wasm-bindgen, so no JS glue): JS copies input into a fixed 48 KiB window
  (`buf_ptr`) and gets a number back; base64, an AAD or a digest lands in a
  64 KiB output window (`out_ptr`); chunk hashes for the digest go in a
  320 KB window (`hashes_ptr`, 10,000 x 32 bytes, the largest file the
  part-size rule takes). Sizes cross as `f64` (exact to 2^53), so JS never
  needs BigInt. No export allocates, so linear memory stays at its initial
  23 pages; `wasm-core.ts` still rebuilds its views if it ever grew.
- `engram_core.wasm`: the built artifact, **committed** (see Build).
- `bench.ts`: before/after bench, `bun wasm/bench.ts` or `node wasm/bench.ts`.

## Build

```bash
bun run build:wasm   # scripts/build-wasm.sh, toolchain pinned by rust-toolchain.toml
```

`engram_core` pulls in `ring` and `zstd`, which compile C. For wasm32 that
needs a clang with the wasm backend, so the build uses the pinned wasi-sdk
release (`scripts/wasi-sdk-env.sh`, the same version and sha256 as the
backend's wasm guard), fetched once into `~/.cache`. Only `ring`'s SHA-256 is
reached, and the linked module imports nothing from its host. To take a new
`engram_core`: bump `rev` in `Cargo.toml`, rebuild, and copy
`native/engram_core/fixtures/segment_v2.json` from that same commit into
`tests/fixtures/`; the `wasm core` lint job fails on a fixture that does not
match the pinned rev and warns when main has moved past it.

The artifact is committed because several builders run `bun run build` with no
Rust: the backend e2e suite (builds the plugin from source), `pr-build.yml` and
`release-please.yml`. The `wasm core` job in `lint.yml` runs fmt, clippy (host
and wasm32), `cargo test`, then rebuilds and fails if the committed bytes
differ. The build is byte-reproducible across machines: no debug info, and
`--remap-path-prefix` rewrites the checkout and cargo-home paths that panic
locations in std-linked code would otherwise carry. The module is ~64 KB
(about 1 KB before `engram_core`: std's allocator and the format code).
`wasm-opt` is not used: binaryen is not installed here and would also need
pinning to stay reproducible.

## Runtime

`src/wasm-core.ts` instantiates asynchronously at plugin load (Chromium refuses
sync compiles over 4 KB on the main thread), runs a known-answer self-check,
and only then switches callers over. If WebAssembly is missing, a CSP blocks
it, or the self-check fails, it logs once and every caller stays on JS; the
format v2 callers have no JS copy by design, so they take the server routes
(upload, `?raw=1` download) and the hash-match check is skipped.

## Plan

The shared core lives in the backend repo as `native/engram_core`; format v2
is the first part consumed from there (git dependency). `fnv1a_base64` and
base64 still live in `lib.rs` and can move the same way. Candidates to
share next, so all three clients agree byte for byte: frontmatter split, note
title/tags, link extraction and the single-span text diff, all already pure
modules in `engram_native`.
