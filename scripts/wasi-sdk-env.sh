#!/usr/bin/env bash
# Source me: puts the pinned wasi-sdk clang in charge of wasm32 C builds
# (ring and zstd inside engram_core), fetching it once into ~/.cache with a
# sha256 check. The same release the backend's wasm guard pins (Engram
# verify.yml). Set WASI_SDK_DIR to use another copy of the same release.
WASI_SDK_VERSION="34.0"
WASI_SDK_SHA256="b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4"
sdk="${WASI_SDK_DIR:-$HOME/.cache/engram-wasi-sdk-$WASI_SDK_VERSION}"

if [ ! -x "$sdk/bin/clang" ]; then
	mkdir -p "$(dirname "$sdk")"
	tmp="$(mktemp -d)"
	trap 'rm -rf "$tmp"' EXIT
	curl --proto "=https" --tlsv1.2 -sSfL --retry 5 --retry-all-errors -o "$tmp/sdk.tar.gz" \
		"https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VERSION%%.*}/wasi-sdk-$WASI_SDK_VERSION-x86_64-linux.tar.gz"
	echo "$WASI_SDK_SHA256  $tmp/sdk.tar.gz" | sha256sum -c - >/dev/null
	# Unpack beside it, then one rename: a concurrent job sees no SDK or a
	# whole one, and the loser of a race drops its copy.
	part="$sdk.partial.$$"
	mkdir -p "$part"
	tar -xzf "$tmp/sdk.tar.gz" -C "$part" --strip-components=1
	mv -T "$part" "$sdk" 2>/dev/null || rm -rf "$part"
	[ -x "$sdk/bin/clang" ]
fi

export CC_wasm32_unknown_unknown="$sdk/bin/clang" AR_wasm32_unknown_unknown="$sdk/bin/llvm-ar"
