# engram-core (wasm)

Pure-Rust core compiled to `wasm32-unknown-unknown` and inlined into `main.js`.
Today: the attachment sync hash (`fnv1a_base64`), base64 encode, and
attachment content formats v2 and v3 (segment AAD, layout and part-size rule,
the plaintext digest, v3's per-segment zstd codec, ratio cap, segment index
and reader rules), and the canonical frontmatter block
(`engram_core::frontmatter_emit`), which come from the backend's own crates.

## Layout

- `src/lib.rs`: the core. Plain functions over byte slices; no I/O, no
  allocation, no wasm or rustler types.
- `engram_wasm` (engram-app/Engram `native/engram_wasm`, over
  `native/engram_core`; a cargo git dependency pinned to one commit in
  `Cargo.toml`): the web app's wasm32 build of the attachment formats, linked
  in whole. Its `abi.rs` exports the segment ABI (`in_ptr`, `out_ptr`,
  `hashes_ptr`, `data_ptr`, `body_ptr`, `seg_*`, `v3_*`, `rd_*`), so this
  module and the web app's export the same one. No format rule and no size
  glue is copied here: the NIF, this plugin and the web app run the same
  source. AES-GCM itself runs in WebCrypto (hardware AES on every target),
  see `src/direct-transfer-core/segments.ts`.
- `shared_core` (the same pinned `engram_core`, renamed because this crate's
  lib is also called engram_core): `src/frontmatter.rs` unpacks one framed
  buffer (key order with repeats, values as JSON, degraded raw spans) for
  `frontmatter_emit::emit`, the serializer the backend NIF and
  `CrdtText.derive` use. Exports `fm_in_ptr`, `fm_emit`, `fm_out_ptr`;
  `emitFrontmatter` (src/crdt/frontmatter-codec.ts) routes through it.
- `src/wasm_abi.rs`: this crate's own exports. A plain `extern "C"` ABI (no
  wasm-bindgen, so no JS glue): JS copies input into a fixed 48 KiB window
  (`buf_ptr`) and gets a number back; base64 lands in a 64 KiB output window
  (`b64_out_ptr`, since `out_ptr` is engram_wasm's). Sizes cross as `f64`
  (exact to 2^53), so JS never needs BigInt. Format v3's exports allocate (a
  segment's plaintext and its zstd frame, up to 8 MiB each), so linear memory
  can grow; `wasm-core.ts` rebuilds its views whenever the buffer changed.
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
`native/engram_core/fixtures/segment_v2.json`, `segment_v3.json` and
`frontmatter_canonical.json` from that same commit into `tests/fixtures/`; the `wasm core` lint job fails on a
fixture that does not match the pinned rev and warns when main has moved past
it.

The artifact is committed because several builders run `bun run build` with no
Rust: the backend e2e suite (builds the plugin from source), `pr-build.yml` and
`release-please.yml`. The `wasm core` job in `lint.yml` runs fmt, clippy (host
and wasm32), `cargo test`, then rebuilds and fails if the committed bytes
differ. The build is byte-reproducible across machines: no debug info, and
`--remap-path-prefix` rewrites the checkout and cargo-home paths that panic
locations in std-linked code would otherwise carry. The module is ~558 KB
(~64 KB before format v3 linked zstd's encoder and decoder) and imports
nothing from its host; `tests/wasm-core.test.ts` checks both the empty import
list and the exports.
`wasm-opt` is not used: binaryen is not installed here and would also need
pinning to stay reproducible.

## Runtime

main.js carries the module gzip-compressed (`wasm/inline-wasm.mjs`, shared by
esbuild, bun's tests and plain Node). `src/wasm-core.ts` loads it lazily: the
CRDT stack awaits it before it starts (main.ts), and attachment work asks too. The
built-in DecompressionStream unpacks it, it instantiates asynchronously
(Chromium refuses sync compiles over 4 KB on the main thread), runs a
known-answer self-check, and only then switches callers over. If WebAssembly
or DecompressionStream is missing (iOS before 16.4), a CSP blocks it, or the
self-check fails, it logs once and every caller stays on JS; the
attachment format callers have no JS copy by design, so they take the server
routes (upload, `?raw=1` download) and the hash-match check is skipped. The
frontmatter block falls back to the `yaml` package's render, which can quote
differently from the server. A load that has not settled after 5 s
(`WASM_CORE_WAIT_MS`) is logged once and treated the same, so sync always
starts. If the core lands later, attachments use it, but frontmatter keeps the
JS render until the plugin next starts: a session never changes formats.

## Plan

The shared core lives in the backend repo as `native/engram_core`; the
attachment formats are consumed from there (git dependency on
`engram_wasm`). `fnv1a_base64` and
base64 still live in `lib.rs` and can move the same way. Candidates to
share next, so all three clients agree byte for byte: frontmatter split, note
title/tags, link extraction and the single-span text diff, all already pure
modules in `engram_native`.
