import { describe, expect, it } from "bun:test";
import { createCoalescedRunner, createSingleFlight } from "../src/single-flight";

describe("createSingleFlight", () => {
	it("drops a concurrent call while one is in flight", async () => {
		const guard = createSingleFlight();
		let runs = 0;
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});

		const first = guard(async () => {
			runs++;
			await gate;
			return "done";
		});
		const second = await guard(async () => {
			runs++;
			return "second";
		});

		expect(second).toBeUndefined();
		expect(runs).toBe(1);
		release();
		expect(await first).toBe("done");
	});

	it("runs again after the prior call resolves", async () => {
		const guard = createSingleFlight();
		expect(await guard(async () => "a")).toBe("a");
		expect(await guard(async () => "b")).toBe("b");
	});

	it("clears the flag when fn throws", async () => {
		const guard = createSingleFlight();
		await expect(
			guard(async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");
		expect(await guard(async () => "ok")).toBe("ok");
	});
});

describe("createCoalescedRunner", () => {
	function deferred() {
		let release!: () => void;
		const gate = new Promise<void>((r) => {
			release = r;
		});
		return { gate, release };
	}

	it("a burst during a run costs one trailing run, not one per call", async () => {
		const first = deferred();
		let runs = 0;
		const run = createCoalescedRunner(async () => {
			runs++;
			if (runs === 1) await first.gate;
		});
		const calls = [run()];
		for (let i = 0; i < 50; i++) calls.push(run());
		expect(runs).toBe(1);
		first.release();
		await Promise.all(calls);
		expect(runs).toBe(2);
	});

	it("the trailing run starts after the last call", async () => {
		const first = deferred();
		const log: string[] = [];
		let runs = 0;
		const run = createCoalescedRunner(async () => {
			runs++;
			log.push(`start${runs}`);
			if (runs === 1) await first.gate;
		});
		const a = run();
		log.push("call");
		const b = run();
		first.release();
		await Promise.all([a, b]);
		expect(log).toEqual(["start1", "call", "start2"]);
	});

	it("a call after everything settled runs again", async () => {
		let runs = 0;
		const run = createCoalescedRunner(async () => {
			runs++;
		});
		await run();
		await run();
		expect(runs).toBe(2);
	});

	it("a failed run does not lose the trailing run, and does not wedge", async () => {
		const first = deferred();
		let runs = 0;
		const run = createCoalescedRunner(async () => {
			runs++;
			if (runs === 1) {
				await first.gate;
				throw new Error("boom");
			}
		});
		const a = run();
		const b = run();
		first.release();
		await expect(a).rejects.toThrow("boom");
		await b;
		expect(runs).toBe(2);
		await run();
		expect(runs).toBe(3);
	});
});
