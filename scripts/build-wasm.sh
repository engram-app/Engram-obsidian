#!/usr/bin/env bash
# Rebuild wasm/engram_core.wasm from wasm/src. The .wasm is COMMITTED: the
# backend e2e suite and the release workflows build this plugin with bun only,
# so `bun run build` must not need Rust. CI (lint.yml wasm-core) reruns this
# and fails if the committed bytes differ from a fresh build.
#
# The crate links engram_core (engram-app/Engram, pinned rev), whose ring and
# zstd dependencies compile C. For wasm32 that needs a clang with the wasm
# backend, so this uses the pinned wasi-sdk release (the same one the backend's
# wasm guard uses), fetched once into ~/.cache and sha256-checked. Set
# WASI_SDK_DIR to use another copy of the same release.
set -euo pipefail

# shellcheck source=scripts/wasi-sdk-env.sh
source "$(dirname "$0")/wasi-sdk-env.sh"

cd "$(dirname "$0")/../wasm"
# Byte-reproducible across machines: no checkout or cargo-home path may land
# in the module (panic locations in std-linked code carry source paths).
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
export RUSTFLAGS="--remap-path-prefix=$cargo_home=/cargo --remap-path-prefix=$PWD=/src"
export CFLAGS_wasm32_unknown_unknown="-ffile-prefix-map=$cargo_home=/cargo"
cargo build --release --target wasm32-unknown-unknown --locked
out=target/wasm32-unknown-unknown/release/engram_core.wasm
cp "$out" engram_core.wasm
echo "wasm/engram_core.wasm: $(wc -c <engram_core.wasm) bytes"
