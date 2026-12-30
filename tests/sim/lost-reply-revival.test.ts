// A note's first upload is stored, but its answer never comes. The note is then
// deleted on another device, and this one sends the upload again.
import { afterAll, describe, expect, test } from "bun:test";
import { big, files, read, run, type Setup, settle, short, until } from "./large-note";
import { Replica } from "./replica";

afterAll(() => Replica.restoreGlobals());

const LATER = 120_000; // past the server's 60 s delete-wins window

/** A makes `new.md`, the server stores it, and A hears nothing: offline. */
async function loseReply(s: Setup, text: string): Promise<string> {
	const { t, a, b, e } = s;
	const server = t.server as any;
	const deliver = server.deliver;
	server.deliver = (to: string, frame: any) => {
		if (to !== "A") deliver(to, frame);
	};
	const push = e.api.pushNote.bind(e.api);
	e.api.pushNote = async (...args: any[]) => {
		await push(...args);
		throw new Error("net::ERR_CONNECTION_RESET");
	};
	await a.createNote("new.md", text);
	await until(t, () => read(b, "new.md") === text, "B has it");
	await a.goOffline();
	await settle(t);
	e.api.pushNote = push;
	server.deliver = deliver;
	return server.byPath.get("new.md") as string;
}

const comeBack = async (s: Setup) => {
	await s.a.goOnline();
	await settle(s.t);
	void s.e.flushQueue();
	await settle(s.t);
};

/** Another device deletes the note, longer ago than the server's window. */
const deleted = async ({ t }: Setup, id: string) => {
	(t.server as any).serverDeleteNote(id);
	await settle(t);
	t.clock.advanceTo(t.clock.now() + LATER);
};

/** What a restart loses: which ids are pending, and what was sent for them. */
const restart = ({ a, e }: Setup) => {
	const store = (a.noteIdMap as any).store;
	store.pendingUpload.clear();
	for (const m of ["createPaths", "createTexts", "ownGenesis"]) e[m]?.clear();
};

const live = (s: Setup) =>
	Object.fromEntries([...s.t.server.state().notes].map(([p, n]: any) => [p, short(n.content)]));
const N = { "n.md": "v1 body\n|8" };

for (const [size, seed, text] of [
	["small", 9601, "mine\n"],
	["large", 9701, big("mine")],
] as const) {
	describe(`a ${size} new note, its first upload's answer lost`, () => {
		const edited = `${text}edit\n`;

		/** Exactly one note has it: in place, or for a large one maybe a conflict copy. */
		const expectText = (s: Setup, want: string) => {
			const at = Object.entries(live(s)).filter(([, t]) => t === short(want));
			expect(at).toHaveLength(1);
			if (size === "small") expect(at[0]?.[0]).toBe("new.md");
			expect(short(read(s.a, at[0]?.[0] as string))).toBe(short(want));
		};

		test(
			"deleted elsewhere: it stays deleted",
			() =>
				run(seed, async (s) => {
					await deleted(s, await loseReply(s, text));
					await comeBack(s);
					expect(live(s)).toEqual(N);
					expect(files(s.a)).toEqual(["n.md"]);
					expect(files(s.b)).toEqual(["n.md"]);
				}),
			60_000,
		);

		test(
			"deleted elsewhere, edited here: only a copy holds the edit",
			() =>
				run(seed + 1, async (s) => {
					await deleted(s, await loseReply(s, text));
					await s.a.editNote("new.md", edited);
					await comeBack(s);
					const copy = files(s.a).find((f) => f.startsWith("new (conflict"));
					expect(files(s.a)).toEqual(["n.md", copy as string].sort());
					await until(s.t, () => files(s.b).includes(copy as string), "B has the copy");
					expect(live(s)).toEqual({ ...N, [copy as string]: short(edited) });
					expect(short(read(s.a, copy as string))).toBe(short(edited));
				}),
			60_000,
		);

		test(
			"deleted elsewhere, this device restarted: it does not come back",
			() =>
				run(seed + 2, async (s) => {
					await deleted(s, await loseReply(s, text));
					restart(s);
					await comeBack(s);
					expect(files(s.a)).not.toContain("new.md");
					expect(Object.keys(live(s))).not.toContain("new.md");
				}),
			60_000,
		);

		test(
			"still there: the edit made here arrives",
			() =>
				run(seed + 3, async (s) => {
					const id = await loseReply(s, text);
					await s.a.editNote("new.md", edited);
					await comeBack(s);
					expect((s.t.server as any).byPath.get("new.md")).toBe(id);
					expectText(s, edited);
				}),
			60_000,
		);

		test(
			"it never arrived: the retry makes the note, once",
			() =>
				run(seed + 7, async (s) => {
					const { t, a, b, e } = s;
					const push = e.api.pushNote;
					e.api.pushNote = async () => {
						throw new Error("net::ERR_CONNECTION_RESET");
					};
					if (size === "small") await a.goOffline();
					await a.createNote("new.md", text);
					await settle(t);
					await a.goOffline();
					e.api.pushNote = push;
					const id = a.noteIdMap.get("new.md") as string;
					await a.editNote("new.md", edited);
					await comeBack(s);
					await until(t, () => read(b, "new.md") === edited, "B has it");
					expect(live(s)).toEqual({ ...N, "new.md": short(edited) });
					expect((t.server as any).byPath.get("new.md")).toBe(id);
					expect([files(a), files(b)]).toEqual([
						["n.md", "new.md"],
						["n.md", "new.md"],
					]);
				}),
			60_000,
		);

		test(
			"renamed here: the note moves",
			() =>
				run(seed + 4, async (s) => {
					const id = await loseReply(s, text);
					await s.a.renameNote("new.md", "moved.md");
					await comeBack(s);
					await until(s.t, () => read(s.b, "moved.md") === text, "B has the move");
					expect(live(s)).toEqual({ ...N, "moved.md": short(text) });
					expect((s.t.server as any).byPath.get("moved.md")).toBe(id);
				}),
			60_000,
		);

		test(
			"renamed elsewhere: it is not moved back",
			() =>
				run(seed + 5, async (s) => {
					await loseReply(s, text);
					await s.b.renameNote("new.md", "theirs.md");
					await settle(s.t);
					await comeBack(s);
					expect(live(s)).toEqual({ ...N, "theirs.md": short(text) });
					expect(files(s.a)).toEqual(["n.md", "theirs.md"]);
				}),
			60_000,
		);

		test(
			"deleted here and made again: the new text arrives",
			() =>
				run(seed + 6, async (s) => {
					await loseReply(s, text);
					await s.a.deleteNote("new.md");
					await settle(s.t);
					await s.a.createNote("new.md", edited);
					await comeBack(s);
					expectText(s, edited);
				}),
			60_000,
		);
	});
}
