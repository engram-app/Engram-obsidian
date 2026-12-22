import { resetWasmCore, WASM_CORE_WAIT_MS } from "../../src/wasm-core";

/** A wasm core whose compile hangs until `release()`, with its deadline cut to
 *  `deadlineMs`. Always `restore()`: it leaves the core unloaded. */
export function slowWasm(deadlineMs = 10) {
	const instantiate = WebAssembly.instantiate;
	const setTimer = window.setTimeout;
	let release!: () => void;
	const gate = new Promise<void>((r) => {
		release = r;
	});
	let loads = 0;
	resetWasmCore();
	(WebAssembly as any).instantiate = async (bytes: Uint8Array) => {
		loads++;
		await gate;
		return instantiate(bytes as never);
	};
	(window as any).setTimeout = (fn: () => void, ms?: number, ...args: unknown[]) =>
		(setTimer as any)(fn, ms === WASM_CORE_WAIT_MS ? deadlineMs : ms, ...args);
	return {
		release,
		/** Compiles started, once unpacking (which the deadline can beat) is over. */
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
