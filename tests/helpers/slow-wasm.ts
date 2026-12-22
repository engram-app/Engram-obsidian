import { resetWasmCore, WASM_CORE_WAIT_MS } from "../../src/wasm-core";

/** A wasm core whose compile hangs until `release()` and whose deadline passes
 *  only on `expire()`, so no test races a clock. Always `restore()`: it leaves
 *  the core unloaded. */
export function slowWasm() {
	const instantiate = WebAssembly.instantiate;
	const setTimer = window.setTimeout;
	let release!: () => void;
	const gate = new Promise<void>((r) => {
		release = r;
	});
	let loads = 0;
	let deadline: (() => void) | undefined;
	resetWasmCore();
	(WebAssembly as any).instantiate = async (bytes: Uint8Array) => {
		loads++;
		await gate;
		return instantiate(bytes as never);
	};
	(window as any).setTimeout = (fn: () => void, ms?: number, ...args: unknown[]) => {
		if (ms !== WASM_CORE_WAIT_MS) return (setTimer as any)(fn, ms, ...args);
		deadline = fn;
		return 0;
	};
	return {
		release,
		/** The deadline passes, once a caller has started the load. */
		expire: async () => {
			for (let i = 0; i < 500 && !deadline; i++) await new Promise((r) => setTimer(r, 10));
			if (!deadline) throw new Error("nothing waits for the wasm core");
			deadline();
		},
		/** Compiles started, once unpacking is over. */
		loads: async () => {
			for (let i = 0; i < 500 && loads === 0; i++) await new Promise((r) => setTimer(r, 10));
			await new Promise((r) => setTimer(r, 50));
			return loads;
		},
		restore: () => {
			WebAssembly.instantiate = instantiate;
			window.setTimeout = setTimer;
			resetWasmCore();
		},
	};
}
