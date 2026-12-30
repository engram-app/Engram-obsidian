// A note past MAX_CRDT_NOTE_BYTES (4 MiB) is renamed (#960). Its text cannot ride
// the create that moves it, so the move goes first and changed text over REST.
import { afterAll, describe, expect, test } from "bun:test";
import { big, files, read, run, type Setup, settle, short, steps, until } from "./large-note";
import { Replica } from "./replica";

afterAll(() => Replica.restoreGlobals());

/** Every note the server holds, by path. */
const onServer = (s: Setup) =>
	Object.fromEntries(
		[...s.t.server.state().notes].map(([path, n]) => [path, short(n.content)]).sort(),
	);
const onDisk = (r: Replica) => Object.fromEntries(files(r).map((f) => [f, short(read(r, f))]));

/** Both devices and the server hold exactly these notes, and nothing waits. */
async function converged(s: Setup, want: Record<string, string>): Promise<void> {
	const small = Object.fromEntries(Object.entries(want).map(([p, text]) => [p, short(text)]));
	const all = () => [onServer(s), onDisk(s.a), onDisk(s.b)];
	const same = () => all().every((has) => JSON.stringify(has) === JSON.stringify(small));
	await until(s.t, same, JSON.stringify(small)).catch(() => {});
	await settle(s.t);
	expect(all()).toEqual([small, small, small]);
	expect(s.e.queue.size).toBe(0);
	expect([...s.e.syncState.values()].filter((row: any) => row.relocating)).toEqual([]);
}

/** As `run`, with `n.md` at 4 MiB of text everywhere. */
const large = (seed: number, body: (s: Setup) => Promise<void>) => () =>
	run(seed, async (s) => {
		await s.a.editNote("n.md", big("one"));
		await until(s.t, s.everywhere(big("one")), "large everywhere");
		await settle(s.t);
		s.posts.length = 0;
		await body(s);
	});

/** The device loses its connection, and knows. */
async function offline({ a, e }: Setup): Promise<void> {
	await a.goOffline();
	e.goOffline();
	e.stopHealthCheck();
}
async function online({ a, e }: Setup): Promise<void> {
	e.goOnline();
	await a.goOnline();
}

const LIMIT = 60_000;

describe("a large note is renamed", () => {
	test(
		"the note moves, and its unchanged text is not uploaded",
		large(9601, async (s) => {
			const id = s.a.noteIdMap.get("n.md");
			await s.a.renameNote("n.md", "moved.md");
			await converged(s, { "moved.md": big("one") });
			expect(s.posts).toEqual([]);
			expect(s.a.noteIdMap.get("moved.md")).toBe(id as string);
			// The next edit goes to the same note.
			await s.a.editNote("moved.md", big("two"));
			await converged(s, { "moved.md": big("two") });
		}),
		LIMIT,
	);

	test(
		"edited right after the rename: one note, with the edit",
		large(9602, async (s) => {
			await s.a.renameNote("n.md", "moved.md");
			await s.a.editNote("moved.md", big("two"));
			await converged(s, { "moved.md": big("two") });
		}),
		LIMIT,
	);

	test(
		"edited right before the rename: one note, with the edit",
		large(9603, async (s) => {
			await s.a.editNote("n.md", big("two"));
			await s.a.renameNote("n.md", "moved.md");
			await converged(s, { "moved.md": big("two") });
		}),
		LIMIT,
	);

	test(
		"renamed twice at once: it ends at the last name",
		large(9604, async (s) => {
			await s.a.renameNote("n.md", "moved.md");
			await s.a.renameNote("moved.md", "last.md");
			await converged(s, { "last.md": big("one") });
		}),
		LIMIT,
	);

	test(
		"renamed while a save of it is still out: the save makes no second note",
		large(9605, async (s) => {
			const push = s.e.api.pushNote.bind(s.e.api);
			let send: (() => void) | null = null;
			s.e.api.pushNote = async (...args: unknown[]) => {
				s.e.api.pushNote = push;
				await new Promise<void>((go) => {
					send = go;
				});
				return push(...args);
			};
			await s.a.editNote("n.md", big("two"));
			await until(s.t, () => send !== null, "the save is on its way");
			await s.a.renameNote("n.md", "moved.md");
			await steps(s);
			(send as (() => void) | null)?.();
			await converged(s, { "moved.md": big("two") });
		}),
		LIMIT,
	);

	test(
		"renamed offline: it moves after the reconnect",
		large(9606, async (s) => {
			await offline(s);
			await s.a.renameNote("n.md", "moved.md");
			await steps(s);
			await online(s);
			await converged(s, { "moved.md": big("one") });
			expect(s.posts).toEqual([]);
		}),
		LIMIT,
	);

	test(
		"renamed and edited offline: moved, then saved",
		large(9607, async (s) => {
			await offline(s);
			await s.a.renameNote("n.md", "moved.md");
			await steps(s);
			await s.a.editNote("moved.md", big("two"));
			await steps(s);
			await online(s);
			await converged(s, { "moved.md": big("two") });
		}),
		LIMIT,
	);

	test(
		"edited and then renamed offline: moved, then saved",
		large(9608, async (s) => {
			await offline(s);
			await s.a.editNote("n.md", big("two"));
			await steps(s);
			await s.a.renameNote("n.md", "moved.md");
			await steps(s);
			await online(s);
			await converged(s, { "moved.md": big("two") });
		}),
		LIMIT,
	);

	test(
		"its folder is renamed: the note moves with it",
		large(9609, async (s) => {
			await s.a.renameNote("n.md", "Old/n.md");
			await until(s.t, () => s.t.server.state().notes.has("Old/n.md"), "in the folder");
			await settle(s.t);
			await s.a.renameFolder("Old", "New", "parent-first");
			const has = (r: Replica) => short(read(r, "New/n.md"));
			await until(s.t, () => has(s.b) !== null, "B follows").catch(() => {});
			await settle(s.t);
			expect(onServer(s)).toEqual({ "New/n.md": short(big("one")) as string });
			expect([has(s.a), has(s.b)]).toEqual([short(big("one")), short(big("one"))]);
			expect([read(s.a, "Old/n.md"), read(s.b, "Old/n.md")]).toEqual([null, null]);
		}),
		LIMIT,
	);

	test(
		"the server's update of its last save was lost, and it shrank: one note, no old text",
		() =>
			run(9610, async (s) => {
				s.link.lose = true;
				await s.a.editNote("n.md", big("one"));
				await until(s.t, () => s.text() === big("one"), "saved");
				await settle(s.t);
				s.link.lose = false;
				await s.a.renameNote("n.md", "moved.md");
				await s.a.editNote("moved.md", "small\n");
				await converged(s, { "moved.md": "small\n" });
			}),
		LIMIT,
	);
});

describe("a note grew past the limit and was renamed before that was uploaded", () => {
	test(
		"online",
		() =>
			run(9621, async (s) => {
				await s.a.editNote("n.md", big("grown"));
				await s.a.renameNote("n.md", "moved.md");
				await converged(s, { "moved.md": big("grown") });
			}),
		LIMIT,
	);

	test(
		"offline",
		() =>
			run(9622, async (s) => {
				await offline(s);
				await s.a.editNote("n.md", "v1 body\nsmall offline line\n");
				await steps(s);
				await s.a.editNote("n.md", big("grown"));
				await steps(s);
				await s.a.renameNote("n.md", "moved.md");
				await steps(s);
				await online(s);
				await converged(s, { "moved.md": big("grown") });
			}),
		LIMIT,
	);
});

describe("the server does not take the rename of a large note at once", () => {
	test(
		"another note has the name: both keep their text, and the next name works",
		large(9631, async (s) => {
			await s.b.createNote("taken.md", "theirs\n");
			// A does not know of it yet.
			await until(s.t, () => read(s.a, "taken.md") !== null, "A has it");
			await settle(s.t);
			const server = s.t.server as any;
			await s.a.renameNote("taken.md", "gone.md");
			await settle(s.t);
			await converged(s, { "gone.md": "theirs\n", "n.md": big("one") });
			// The name is given away again before A hears of it.
			const deliver = server.deliver;
			const held: any[] = [];
			server.deliver = (id: string, frame: any) => {
				if (id === "A" && frame[3] !== "phx_reply") held.push(frame);
				else deliver(id, frame);
			};
			await s.b.createNote("taken.md", "theirs too\n");
			await settle(s.t);
			await s.a.renameNote("n.md", "taken.md");
			await settle(s.t);
			await s.a.editNote("taken.md", big("two"));
			await settle(s.t);
			expect(onServer(s)).toEqual({
				"gone.md": short("theirs\n") as string,
				"n.md": short(big("one")) as string,
				"taken.md": short("theirs too\n") as string,
			});
			expect(short(read(s.a, "taken.md"))).toBe(short(big("two")));
			expect(s.e.issues.get("taken.md")?.category).toBe("name_taken");
			await s.a.renameNote("taken.md", "free.md");
			await settle(s.t);
			server.deliver = deliver;
			for (const frame of held) deliver("A", frame);
			await converged(s, {
				"free.md": big("two"),
				"gone.md": "theirs\n",
				"taken.md": "theirs too\n",
			});
		}),
		LIMIT,
	);

	for (const [what, seed, reaches] of [
		["refused with a server error", 9632, false],
		["taken, and its reply is lost", 9633, true],
	] as const)
		test(
			`${what}: tried again, one note, with the edit`,
			large(seed, async (s) => {
				const server = s.t.server as any;
				const create = server.handleCrdtCreate.bind(server);
				let failed = 0;
				server.handleCrdtCreate = (...args: any[]) => {
					if (failed++ > 0) return create(...args);
					const reply = server.reply;
					if (reaches) {
						server.reply = () => {};
						create(...args);
						server.reply = reply;
					} else {
						const [client, join, ref, topic] = args;
						server.reply(client, join, ref, topic, "error", {
							reason: "create_failed",
						});
					}
				};
				await s.a.renameNote("n.md", "moved.md");
				await s.a.editNote("moved.md", big("two"));
				await converged(s, { "moved.md": big("two") });
				expect(failed).toBeGreaterThan(1);
			}),
			LIMIT,
		);
});

test(
	"a new note takes the old name while the save is still out: both keep their name",
	large(9611, async (s) => {
		const push = s.e.api.pushNote.bind(s.e.api);
		let send: (() => void) | null = null;
		s.e.api.pushNote = async (...args: unknown[]) => {
			s.e.api.pushNote = push;
			await new Promise<void>((go) => {
				send = go;
			});
			return push(...args);
		};
		await s.a.editNote("n.md", big("two"));
		await until(s.t, () => send !== null, "the save is on its way");
		await s.a.renameNote("n.md", "moved.md");
		await steps(s);
		await s.a.createNote("n.md", "brand new\n");
		await steps(s);
		(send as (() => void) | null)?.();
		await converged(s, { "moved.md": big("two"), "n.md": "brand new\n" });
	}),
	LIMIT,
);
