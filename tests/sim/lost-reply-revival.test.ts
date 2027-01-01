// A note's first upload is stored, but its answer never comes. The note is then
// deleted on another device, and this one sends the upload again.
import { afterAll, describe, expect, test } from "bun:test";
import { crdtOpFailureReason } from "../../src/crdt-op-dispatch";
import { big, files, LINE, read, run, type Setup, settle, short, steps, until } from "./large-note";
import { Replica } from "./replica";

afterAll(() => Replica.restoreGlobals());

const LATER = 120_000; // past the server's 60 s delete-wins window

/** A makes `new.md`, the server stores it, and A hears nothing: offline, unless it `stays`. */
async function loseReply(s: Setup, text: string, stays = false): Promise<string> {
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
	if (!stays) await a.goOffline();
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

/** The server, or a proxy before it, answers `status` to uploads that `match`. */
function refuse({ e }: Setup, status: number, match: (text: string) => boolean): () => void {
	const push = e.api.pushNote.bind(e.api);
	e.api.pushNote = async (...args: any[]) => {
		if (match(args[1])) throw Object.assign(new Error("refused"), { status });
		return push(...args);
	};
	return () => {
		e.api.pushNote = push;
	};
}

const MB = 1024 * 1024;
const PROXY = 4 * MB + 32 * 1024;
for (const [who, seed, limit, over, fits] of [
	["the server's 10 MB limit", 9801, 10 * MB, big("huge") + LINE.repeat(7 * 1024), "small now\n"],
	["a lower limit of a proxy", 9811, PROXY, big("huge") + LINE.repeat(1024), big("fits")],
] as const) {
	describe(`a new note over ${who}`, () => {
		for (const again of [false, true]) {
			const when = again ? " after a restart" : "";
			const refused = async (s: Setup) => {
				refuse(s, 413, (text) => text.length > limit);
				await s.a.createNote("huge.md", over);
				await steps(s);
				if (again) restart(s);
			};
			const nowhere = (s: Setup) => {
				expect(Object.keys(live(s))).toEqual(["n.md"]);
				expect(files(s.b)).toEqual(["n.md"]);
			};

			test(
				`refused, then edited${when}: no empty note, and it uploads once it fits`,
				() =>
					run(seed + Number(again), async (s) => {
						await refused(s);
						await s.a.editNote("huge.md", `${over}more\n`);
						await steps(s);
						nowhere(s);
						void s.a.editNote("huge.md", fits);
						await steps(s);
						void s.a.fullSync();
						await steps(s);
						expect(live(s)).toEqual({ ...N, "huge.md": short(fits) });
						expect(short(read(s.b, "huge.md"))).toBe(short(fits));
					}),
				60_000,
			);

			test(
				`refused, then renamed${when}: no empty note`,
				() =>
					run(seed + 2 + Number(again), async (s) => {
						await refused(s);
						await s.a.renameNote("huge.md", "moved.md");
						await steps(s);
						await s.a.editNote("moved.md", `${over}more\n`);
						await steps(s);
						nowhere(s);
						expect(short(read(s.a, "moved.md"))).toBe(short(`${over}more\n`));
					}),
				60_000,
			);
		}
	});
}

describe("a large new note the server answers with a refusal", () => {
	for (const status of [402, 403, 422, 429])
		test(
			`${status}: no empty note from the retries, and it uploads once allowed`,
			() =>
				run(9820 + status, async (s) => {
					const allow = refuse(s, status, () => true);
					const text = big("mine");
					await s.a.createNote("new.md", text);
					await steps(s);
					await s.a.editNote("new.md", `${text}edit\n`);
					await steps(s);
					void s.e.flushQueue();
					await steps(s);
					expect(live(s)).toEqual(N);
					allow();
					void s.a.editNote("new.md", `${text}edit 2\n`);
					await steps(s);
					void s.a.fullSync();
					await steps(s);
					expect(live(s)).toEqual({ ...N, "new.md": short(`${text}edit 2\n`) });
				}),
			60_000,
		);
});

test("a create that may only make a note is refused for a deleted id, whoever has the path", () =>
	run(9850, async (s) => {
		const id = await loseReply(s, "mine\n");
		await deleted(s, id);
		await s.b.createNote("new.md", "theirs\n");
		await settle(s.t);
		const other = (s.t.server as any).byPath.get("new.md");
		expect(other).not.toBe(id);
		await s.a.goOnline();
		await settle(s.t);
		const reply = s.e.crdtCreate(id, "new.md", undefined, true).then(
			() => "made",
			(e: unknown) => crdtOpFailureReason(e),
		);
		await settle(s.t);
		expect(await reply).toBe("recently_deleted");
		expect((s.t.server as any).byPath.get("new.md")).toBe(other);
	}));

test(
	"a large note whose first answer was lost is renamed while the server is asked: it keeps the new name",
	() =>
		run(9871, async (s) => {
			const { t, a, e } = s;
			const server = t.server as any;
			const id = await loseReply(s, big("mine"), true);
			const create = e.crdtCreate;
			const sent: string[] = [];
			let answer = () => {};
			const held = new Promise<void>((go) => {
				answer = go;
			});
			e.crdtCreate = async (...args: any[]) => {
				const reply = await create(...args);
				if (sent.push(args[1]) === 1) await held;
				return reply;
			};
			const file = a.app.vault.getFileByPath("new.md") as { path: string };
			void e.pushFile(file);
			await until(t, () => sent.length > 0, "the server is asked");
			expect(sent).toEqual(["new.md"]);
			void a.renameNote("new.md", "c.md");
			file.path = "c.md"; // Obsidian keeps the file object, the sim makes a new one
			await until(t, () => server.byPath.get("c.md") === id, "the new name is there");
			answer();
			await settle(t);
			void e.flushQueue();
			await settle(t);
			expect(server.byPath.get("c.md")).toBe(id);
			expect(files(a)).toEqual(["c.md", "n.md"]);
			expect(live(s)["c.md"]).toBe(short(big("mine")) as string);
		}),
	60_000,
);

describe("the record of what a create sent goes with its id", () => {
	const none = ({ e }: Setup) => expect([e.createPaths.size, e.createTexts.size]).toEqual([0, 0]);

	for (const [how, seed, text] of [
		["the live create", 9851, "mine\n"],
		["a queued create", 9852, "mine\n"],
		["the upload", 9853, big("mine")],
	] as const)
		test(
			`${how} is answered with another note's id`,
			() =>
				run(seed, async (s) => {
					const { t, a, b, e } = s;
					const server = t.server as any;
					const deliver = server.deliver;
					// Until its own create is answered, A does not hear that B has made it.
					let told = false;
					server.deliver = (to: string, frame: any) => {
						told ||= to === "A" && frame[4]?.response?.doc_id !== undefined;
						if (told || to !== "A" || frame[3] === "phx_reply") deliver(to, frame);
					};
					await b.createNote("new.md", "theirs\n");
					await steps(s);
					if (how === "a queued create") {
						const create = e.crdtCreate;
						e.crdtCreate = async () => {
							e.crdtCreate = create;
							throw new Error("timeout");
						};
					}
					const sent: string[] = [];
					const record = e.recordCreateText.bind(e);
					e.recordCreateText = (id: string, had: string | null) => {
						sent.push(id);
						record(id, had);
					};
					await a.createNote("new.md", text);
					await settle(t);
					void a.fullSync();
					await settle(t);
					const id = server.byPath.get("new.md");
					expect(sent.length).toBeGreaterThan(0);
					expect(sent).not.toContain(id);
					expect(a.noteIdMap.get("new.md")).toBe(id);
					none(s);
				}),
			60_000,
		);

	test(
		"the create before a second upload is answered with another note's id",
		() =>
			run(9855, async (s) => {
				const id = await loseReply(s, big("mine"));
				expect(s.e.createTexts.size).toBe(1);
				void s.e.adoptMoveAck(id, crypto.randomUUID(), "new.md", "occupied");
				await settle(s.t);
				none(s);
			}),
		60_000,
	);

	test(
		"a queued upload is answered with another note's id",
		() =>
			run(9856, async (s) => {
				const { a, e, t } = s;
				const id = crypto.randomUUID();
				const sent: string[] = [];
				let queued = false;
				e.api.pushNote = async (...args: any[]) => {
					if (!queued) throw Object.assign(new Error("refused"), { status: 422 });
					expect(e.createTexts.has(args[4])).toBe(true);
					sent.push(args[4]);
					return { note: { id, path: "new.md", version: 1, content_hash: "h" } };
				};
				await a.createNote("new.md", big("mine"));
				await until(t, () => e.queue.size === 1, "it is queued");
				queued = true;
				const push = e.pushFile;
				e.pushFile = async () => false;
				t.clock.advanceTo(t.clock.now() + LATER);
				void e.flushQueue();
				await settle(t);
				e.pushFile = push;
				expect(sent).toHaveLength(1);
				expect(sent).not.toContain(id);
				none(s);
			}),
		60_000,
	);

	for (const [size, seed, text] of [
		["small", 9861, "mine\n"],
		["large", 9862, big("mine")],
	] as const)
		test(
			`a ${size} note is deleted here`,
			() =>
				run(seed, async (s) => {
					await loseReply(s, text);
					expect(s.e.createTexts.size).toBe(1);
					await s.a.deleteNote("new.md");
					await settle(s.t);
					none(s);
				}),
			60_000,
		);
});
