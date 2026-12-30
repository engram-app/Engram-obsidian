// A note the server holds, grown past MAX_CRDT_NOTE_BYTES (4 MiB): the socket
// refuses its frames, so its saves go over REST (#955). The note's Y.Doc then
// lags until the server's own update for that save arrives.
import { afterAll, describe, expect, test } from "bun:test";
import { big, files, LINE, read, run, type Setup, settle, short, until } from "./large-note";
import { Replica } from "./replica";

afterAll(() => Replica.restoreGlobals());

describe("a synced note grown past the socket's limit", () => {
	test(
		"its edits reach the server and the other device, one upload each",
		() =>
			run(9551, async ({ t, a, b, posts, everywhere }) => {
				await a.editNote("n.md", big("one"));
				await until(t, everywhere(big("one")), "first big edit everywhere");
				await settle(t);
				posts.length = 0;
				await a.editNote("n.md", big("two"));
				await until(t, everywhere(big("two")), "second big edit everywhere");
				// The server's own update for the save starts no other one.
				await settle(t);
				expect(posts.map((p) => p.status)).toEqual([200]);
				expect(posts[0].base_hash).toBeDefined();
				expect([files(a), files(b)]).toEqual([["n.md"], ["n.md"]]);
			}),
		60_000,
	);

	test(
		"typing on while the save is out loses nothing and makes no copy",
		() =>
			run(9552, async ({ t, a, b, e, everywhere }) => {
				const push = e.api.pushNote.bind(e.api);
				let answer: (() => void) | null = null;
				e.api.pushNote = async (...args: unknown[]) => {
					const res = await push(...args);
					e.api.pushNote = push;
					await new Promise<void>((done) => {
						answer = done;
					});
					return res;
				};
				await a.editNote("n.md", big("one"));
				await until(t, () => answer !== null, "saved, the reply is still out");
				// The server's update beats its own reply, and finds newer text.
				// Stepped, not drained: the debounce waits for the push in a loop.
				await a.editNote("n.md", big("two"));
				for (let i = 0; i < 60; i++) {
					await t.scheduler.step();
					await Bun.sleep(3);
				}
				expect(short(read(a, "n.md"))).toBe(short(big("two")));
				(answer as (() => void) | null)?.();
				await until(t, everywhere(big("two")), "typed-on text everywhere");
				await settle(t);
				expect(short(read(a, "n.md"))).toBe(short(big("two")));
				expect([files(a), files(b)]).toEqual([["n.md"], ["n.md"]]);
			}),
		60_000,
	);

	test(
		"shrunk again: the small text wins, once, and later edits use the socket",
		() =>
			run(9553, async ({ t, a, b, posts, everywhere }) => {
				await a.editNote("n.md", big("one"));
				await until(t, everywhere(big("one")), "big");
				await a.editNote("n.md", "small\n");
				await until(t, everywhere("small\n"), "small everywhere");
				posts.length = 0;
				await a.editNote("n.md", "small\nmore\n");
				await until(t, everywhere("small\nmore\n"), "socket again");
				expect(posts).toEqual([]);
				expect([files(a), files(b)]).toEqual([["n.md"], ["n.md"]]);
			}),
		60_000,
	);

	test(
		"grown while offline: sent after the reconnect",
		() =>
			run(9554, async ({ t, a, b, e, everywhere }) => {
				await a.goOffline();
				e.goOffline();
				e.stopHealthCheck();
				await a.editNote("n.md", "v1 body\nsmall offline line\n");
				await settle(t);
				await a.editNote("n.md", big("offline"));
				await settle(t);
				e.goOnline();
				await a.goOnline();
				await until(t, everywhere(big("offline")), "offline growth everywhere");
				await settle(t);
				expect(e.queue.size).toBe(0);
				expect([files(a), files(b)]).toEqual([["n.md"], ["n.md"]]);
			}),
		60_000,
	);

	test(
		"grown in an open editor while offline: the editor's doc carries it, once",
		() =>
			run(9555, async ({ t, a, b, e, posts, everywhere }) => {
				await a.openNote("n.md");
				await settle(t);
				await a.goOffline();
				e.goOffline();
				e.stopHealthCheck();
				await a.editNote("n.md", big("open"));
				await settle(t);
				e.goOnline();
				await a.goOnline();
				void e.pushModifiedFiles("2000-01-01T00:00:00Z");
				await until(t, everywhere(big("open")), "open growth everywhere");
				await settle(t);
				expect(everywhere(big("open"))()).toBe(true);
				expect(posts).toEqual([]);
				expect([files(a), files(b)]).toEqual([["n.md"], ["n.md"]]);
			}),
		60_000,
	);

	test(
		"grown in an open editor while offline, and closed before the reconnect",
		() =>
			run(9556, async ({ t, a, b, e, everywhere }) => {
				await a.openNote("n.md");
				await settle(t);
				await a.goOffline();
				e.goOffline();
				e.stopHealthCheck();
				await a.editNote("n.md", big("open"));
				await settle(t);
				await a.closeNote("n.md");
				await settle(t);
				e.goOnline();
				await a.goOnline();
				await until(t, everywhere(big("open")), "open growth everywhere");
				await settle(t);
				expect(everywhere(big("open"))()).toBe(true);
				expect(e.queue.size).toBe(0);
				expect([files(a), files(b)]).toEqual([["n.md"], ["n.md"]]);
			}),
		60_000,
	);
});

describe("the name went to another note on another device", () => {
	const X = "# X\na\nb\nc\nd\n";
	const Y = "# Y\na\nb\nc\nd\n";
	const grown = X + LINE.repeat(4 * 1024 + 8);

	test(
		"grown before that arrives: the text follows its note, the other keeps its own",
		() =>
			run(9571, async ({ t, a, b, e, posts }) => {
				const everywhere = (want: Record<string, string>) => () =>
					Object.entries(want).every(
						([rel, body]) =>
							read(a, rel) === body &&
							read(b, rel) === body &&
							t.server.state().notes.get(rel)?.content === body,
					);
				await a.editNote("n.md", X);
				await a.createNote("m.md", Y);
				await settle(t);
				for (const r of [a, b]) {
					await r.goOffline();
					await r.goOnline();
				}
				await until(t, everywhere({ "n.md": X, "m.md": Y }), "both notes");
				await settle(t);
				const server = t.server as any;
				const deliver = server.deliver;
				const held: any[] = [];
				server.deliver = (id: string, frame: any) => {
					// Only what others did: A's own requests are still answered.
					if (id === "A" && frame[3] !== "phx_reply") held.push(frame);
					else deliver(id, frame);
				};
				await b.renameNote("n.md", "moved.md");
				await settle(t);
				await b.renameNote("m.md", "n.md");
				await settle(t);
				await a.editNote("n.md", grown);
				await until(t, () => posts.length > 0, "A's save");
				await settle(t);
				expect(posts.map((p) => p.status).every((s) => s === 409)).toBe(true);
				server.deliver = deliver;
				for (const frame of held) deliver("A", frame);
				await settle(t);
				// The queued save, as the periodic poll replays it.
				void e.flushQueue();
				await until(t, everywhere({ "moved.md": grown, "n.md": Y }), "each its own text");
				await settle(t);
				expect(everywhere({ "moved.md": grown, "n.md": Y })()).toBe(true);
				expect(e.queue.size).toBe(0);
				expect([files(a), files(b)]).toEqual([
					["moved.md", "n.md"],
					["moved.md", "n.md"],
				]);
			}),
		60_000,
	);
});

// Guards: large and small alike, a delete wins and the edit survives as a copy.
// The save names no note id for this reason: the server would revive the note.
describe("the note was deleted on another device, and this one edits it", () => {
	for (const [what, seed, edit] of [
		["a small edit", 9581, "v1 body\nmine\n"],
		["a large edit", 9582, big("mine")],
	] as const)
		test(
			`${what}: the note stays deleted, the edit is kept as a new note`,
			() =>
				run(seed, async ({ t, a, b, e }) => {
					const id = a.noteIdMap.get("n.md") as string;
					const server = t.server as any;
					const deliver = server.deliver;
					const held: any[] = [];
					server.deliver = (to: string, frame: any) => {
						if (to === "A" && frame[3] !== "phx_reply") held.push(frame);
						else deliver(to, frame);
					};
					server.serverDeleteNote(id);
					await settle(t);
					await a.editNote("n.md", edit);
					await settle(t);
					expect(server.byId.get(id).deleted).toBe(true);
					server.deliver = deliver;
					for (const frame of held) deliver("A", frame);
					await until(t, () => read(a, "n.md") === null, "A took the delete");
					await until(t, () => files(b).length === 1, "B has the copy");
					void e.flushQueue();
					await settle(t);
					expect(server.byId.get(id).deleted).toBe(true);
					const [copy] = files(a) as [string];
					expect(copy).not.toBe("n.md");
					expect([files(a), files(b)]).toEqual([[copy], [copy]]);
					expect([...t.server.state().notes.keys()]).toEqual([copy]);
					expect([short(read(a, copy)), short(read(b, copy))]).toEqual([
						short(edit),
						short(edit),
					]);
					expect(e.queue.size).toBe(0);
				}),
			60_000,
		);
});

describe("the note's doc has not seen the save (the server's update was lost)", () => {
	const lagging = (seed: number, body: (s: Setup) => Promise<void>) =>
		run(seed, async (s) => {
			s.link.lose = true;
			await s.a.editNote("n.md", big("one"));
			await until(s.t, () => s.text() === big("one"), "saved");
			await settle(s.t);
			s.link.lose = false;
			await body(s);
		});

	test(
		"shrunk: no old text comes back, nothing doubles",
		() =>
			lagging(9561, async ({ t, a, b, everywhere }) => {
				await a.editNote("n.md", "small\n");
				await until(t, everywhere("small\n"), "small everywhere");
				await settle(t);
				expect(everywhere("small\n")()).toBe(true);
				await a.editNote("n.md", "small\nmore\n");
				await until(t, everywhere("small\nmore\n"), "and the next edit");
				expect([files(a), files(b)]).toEqual([["n.md"], ["n.md"]]);
			}),
		60_000,
	);

	test(
		"another device's edit arrives on top: merged, the big text stays",
		() =>
			lagging(9562, async ({ t, a, b, everywhere }) => {
				const want = big("one").replace("end\n", "end\nfrom B\n");
				await b.editNote("n.md", want);
				await until(t, everywhere(want), "B's line everywhere");
				await settle(t);
				expect([files(a), files(b)]).toEqual([["n.md"], ["n.md"]]);
			}),
		60_000,
	);

	test(
		"opened in an editor: refused until the doc has the text",
		() =>
			lagging(9563, async ({ t, a, e, everywhere }) => {
				const id = a.noteIdMap.get("n.md");
				// Awaited, not drained: virtual time would run out its deadline.
				expect(await e.keepFileEdit(id)).toBe(false);
				await settle(t);
				expect(await e.keepFileEdit(id)).toBeNull();
				let doc = "";
				void a.crdtManager.projectedText(id!).then((x: string) => {
					doc = x;
				});
				await until(t, () => doc !== "", "doc read");
				expect(short(doc)).toBe(short(big("one")));
				expect(everywhere(big("one"))()).toBe(true);
			}),
		60_000,
	);
});
