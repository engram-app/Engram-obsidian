/**
 * Engram-obsidian#817: edits written to a closed note about once a second
 * ended in "(conflict <stamp>)" copies although no one else wrote the note.
 *
 * The server sends a device its own update back. When that echo lands after
 * the NEXT disk edit, the drift capture folds that edit into the doc, and the
 * echo itself changes nothing, so no flush runs and the baseline and merge
 * base stay one edit behind the doc. The edit's own push normally repairs
 * that. When a catch-up row stops the push (held behind a staged convergence,
 * or skipped as an echo), the next edit meets the stale base. Three writers
 * then make a copy; there is one test for each.
 */
import { describe, expect, test } from "bun:test";
import { PATH, START, setup } from "./helpers/one-note-two-devices";

const all = `${START} T1. T2. T3.`;

test("the edit's push is held behind a convergence: the next edit merges, no copy", async () => {
	const n = await setup("h0");
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();
	await n.row(`${START} T1.`, "h1", 1); // our own edit, back from the server

	n.append(" T2.");
	expect(await n.push()).toBe(false); // held
	await n.selfEcho(echoOfT1); // the capture takes T2 into the doc
	expect(await n.docText()).toBe(`${START} T1. T2.`);
	n.append(" T3.");
	await n.converged();
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH), doc: await n.docText() }).toEqual({
		copies: [],
		disk: all,
		doc: all,
	});
});

test("a row equal to disk is recorded after the capture: the next edit merges, no copy", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	await n.row(`${START} T1. T2.`, "h2", 2);
	await n.push(); // skipped as an echo
	n.append(" T3.");
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH), doc: await n.docText() }).toEqual({
		copies: [],
		disk: all,
		doc: all,
	});
});

test("a row holding the captured edit is not a remote change: no drift copy", async () => {
	const n = await setup("h0");
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	n.append(" T3.");
	await n.row(`${START} T1. T2.`, "h2", 2);

	expect(n.copies()).toEqual([]);
});

test("control: the same edits with T2's push in between stay clean", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	const echoOfT1 = await n.docState();

	n.append(" T2.");
	await n.selfEcho(echoOfT1);
	await n.push();
	n.append(" T3.");
	await n.push();

	expect({ copies: n.copies(), disk: n.disk.get(PATH) }).toEqual({ copies: [], disk: all });
});

test("an edit made while the app was closed is a merge base too", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.coldEdit();
	n.append(" T2.");
	await n.push();
	expect({ copies: n.copies(), disk: n.disk.get(PATH), server: n.serverText() }).toEqual({
		copies: [],
		disk: `${START} T1. T2.`,
		server: `${START} T1. T2.`,
	});
});

// The capture records the baseline, so the edit's own push skips as an echo.
// Nothing but the capture's delivery carries it from there.
describe("a captured edit reaches the server although its push skips", () => {
	const want = `${START} T1. T2.`;

	/** T1 synced, then T2 captured by T1's echo with the socket in `mode`. */
	async function captured(mode: "up" | "refused" | "lost") {
		const n = await setup();
		n.append(" T1.");
		await n.push();
		const echoOfT1 = await n.docState();
		expect(n.serverText()).toBe(`${START} T1.`);
		n.net.mode = mode;
		n.append(" T2.");
		await n.selfEcho(echoOfT1);
		expect(await n.push()).toBe(false); // the echo skip
		return n;
	}

	test("channel up", async () => {
		const n = await captured("up");
		expect(n.serverText()).toBe(want);
	});

	test("channel down: delivered after the reconnect", async () => {
		const n = await captured("refused");
		expect(n.serverText()).toBe(`${START} T1.`);
		await n.rejoin();
		expect(n.serverText()).toBe(want);
	});

	test("the server drops the frame, the socket stays up: the periodic sweep re-sends", async () => {
		const n = await captured("lost");
		expect(n.serverText()).toBe(`${START} T1.`);
		n.net.mode = "up";
		await n.sweep();
		expect(n.serverText()).toBe(want);
	});

	test("the server drops the frame, then the socket rejoins", async () => {
		const n = await captured("lost");
		await n.rejoin();
		expect(n.serverText()).toBe(want);
	});

	for (const mode of ["refused", "lost"] as const) {
		test(`the app restarts before the ack (frame ${mode})`, async () => {
			const n = await (await captured(mode)).restart();
			expect(n.serverText()).toBe(`${START} T1.`);
			await n.rejoin();
			expect({ server: n.serverText(), disk: n.disk.get(PATH), copies: n.copies() }).toEqual({
				server: want,
				disk: want,
				copies: [],
			});
		});
	}
});

// A recorded baseline says "disk is synced", so a remote delete would trash an
// edit that never reached the server without the copy that protects it.
describe("a remote delete keeps a copy of a folded edit the server may lack", () => {
	const want = `${START} T1. T2.`;

	/** T1 synced, T2 folded outside a push with the socket in `mode`. */
	async function folded(by: "capture" | "startup", mode: "up" | "refused") {
		const n = await setup();
		n.append(" T1.");
		await n.push();
		const echoOfT1 = await n.docState();
		n.net.mode = mode;
		n.append(" T2.");
		if (by === "capture") await n.selfEcho(echoOfT1);
		else await n.coldEdit();
		return n;
	}

	for (const route of ["row", "live"] as const) {
		for (const by of ["capture", "startup"] as const) {
			for (const mode of ["up", "refused"] as const) {
				test(`${by} fold, socket ${mode}, ${route} delete before the push`, async () => {
					const n = await folded(by, mode);
					await n.remoteDelete(route);
					expect(n.disk.has(PATH)).toBe(false);
					// Up: the server stored the edit and said so, so nothing is lost.
					const kept = mode === "up" ? [] : [want];
					expect(n.copies().map((p) => n.disk.get(p))).toEqual(kept);
				});
			}
		}

		test(`socket down, ${route} delete after the push skipped`, async () => {
			const n = await folded("startup", "refused");
			expect(await n.push()).toBe(false);
			await n.remoteDelete(route);
			expect(n.copies().map((p) => n.disk.get(p))).toEqual([want]);
		});

		test(`socket down, ${route} delete after a restart`, async () => {
			const n = await (await folded("startup", "refused")).restart();
			await n.remoteDelete(route);
			expect(n.copies().map((p) => n.disk.get(p))).toEqual([want]);
		});

		test(`control: socket up and the push ran, ${route} delete leaves no copy`, async () => {
			const n = await folded("startup", "up");
			await n.push();
			await n.remoteDelete(route);
			expect(n.disk.has(PATH)).toBe(false);
			expect(n.copies()).toEqual([]);
		});
	}
});

test("a remote edit racing the fold merges with it, and the next disk edit keeps both", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	n.append(" T2.");
	await n.remoteEdit("REMOTE ");
	expect(n.disk.get(PATH)).toBe(`REMOTE ${START} T1. T2.`);
	n.append(" T3.");
	await n.push();
	expect({ copies: n.copies(), disk: n.disk.get(PATH), server: n.serverText() }).toEqual({
		copies: [],
		disk: `REMOTE ${all}`,
		server: `REMOTE ${all}`,
	});
});
