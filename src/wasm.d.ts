// esbuild (esbuild.config.mjs) turns a .wasm import into the module's
// gzip-compressed bytes (wasm/inline-wasm.mjs); src/wasm-core.ts unpacks them.
declare module "*.wasm" {
	const bytes: Uint8Array;
	export default bytes;
}
