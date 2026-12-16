// Mirror esbuild's wasm loader (esbuild.config.mjs) in bun: a .wasm import is
// the module's gzip-compressed bytes (inline-wasm.mjs), where bun's default
// hands back a file path.
// Preloaded by tests/preload.ts; `bun --preload ./wasm/bun-plugin.ts` elsewhere.
import { inlineWasm } from "./inline-wasm.mjs";

Bun.plugin({
	name: "wasm-as-bytes",
	setup(build) {
		build.onLoad({ filter: /\.wasm$/ }, ({ path }) => ({
			exports: { default: inlineWasm(path) },
			loader: "object",
		}));
	},
});
