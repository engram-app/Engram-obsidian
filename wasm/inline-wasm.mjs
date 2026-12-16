// The one rule for how a .wasm import is inlined into the bundle: the module's
// bytes, gzip-compressed (src/wasm-core.ts unpacks them with the built-in
// DecompressionStream on first use). Obsidian installs only main.js, so the
// core has to ride inside it; compressed, it costs a fraction of the raw
// module in main.js's size and parse time. Shared by esbuild
// (esbuild.config.mjs), bun's tests (bun-plugin.ts) and plain Node
// (node-hooks.mjs), so every runtime loads the same bytes. The committed
// engram_core.wasm stays uncompressed: CI rebuilds it byte for byte.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

/** The bytes a `.wasm` import at `path` resolves to. */
export function inlineWasm(path) {
	return new Uint8Array(gzipSync(readFileSync(path), { level: 9 }));
}
