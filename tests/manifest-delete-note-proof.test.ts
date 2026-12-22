/**
 * The manifest delete pass trashes a note only when its sync row proves the
 * server had it as a note (`hasServerNoteProof`). Plugins up to 1.45.1 let an
 * attachment stored at a note's path record a row there, so once that bad
 * server row went away the pass trashed a note the server never had.
 *
 * Every case crosses a real restart (state and ids exported, a new engine
 * built from them) and drives the poll's own order: catch-up, then the sweep.
 */
import { describe, expect, mock, test } from "bun:test";
import "fake-indexeddb/auto";
import { TFile } from "obsidian";
import type { EngramApi } from "../src/api";
import { fnv1a, fnv1aBase64 } from "../src/content-hash";
import { NoteIdMap } from "../src/crdt/note-id-map";
import type { ProviderRegistry } from "../src/crdt/provider-registry";

import { SyncEngine } from "../src/sync";
import { DEFAULT_SETTINGS } from "../src/types";

const LONG_AGO = 1000;

/** One device's vault plus the server, both outliving an engine restart. */
function world() {
	const disk = new Map<string, { file: TFile; body: string }>();
	const notes = new Map<string, { id: string; body: string; seq: number }>();
	const attachments = new Set<string>();
	const tombstones = new Set<string>();
	const trashed: string[] = [];
	const uploads: string[] = [];
	let seq = 10;

	const write = (path: string, body: string, mtime = LONG_AGO) => {
		const file = new TFile(path, mtime, body.length);
		file.extension = file.extension.toLowerCase(); // as Obsidian does
		disk.set(path, { file, body });
	};
	const store = (path: string, id: string, body: string) => {
		uploads.push(path);
		notes.set(path, { id, body, seq: ++seq });
	};
	const removeOnServer = (path: string) => {
		const note = notes.get(path);
		if (note) tombstones.add(note.id);
		notes.delete(path);
		attachments.delete(path);
		seq++;
	};

	const app = {
		vault: {
			configDir: ".obsidian",
			getName: () => "Test Vault",
			getFiles: () => [...disk.values()].map((e) => e.file),
			getAbstractFileByPath: (p: string) => disk.get(p)?.file ?? null,
			getFileByPath: (p: string) => disk.get(p)?.file ?? null,
			cachedRead: async (f: TFile) => disk.get(f.path)?.body ?? "",
			readBinary: async (f: TFile) => new TextEncoder().encode(disk.get(f.path)?.body).buffer,
			getAllLoadedFiles: () => [],
		},
		fileManager: {
			trashFile: async (f: TFile) => {
				trashed.push(f.path);
				disk.delete(f.path);
			},
		},
		workspace: { getActiveViewOfType: () => null },
	} as any;

	const api = {
		ping: async () => ({ ok: true }),
		health: async () => true,
		getRateLimit: async () => 0,
		getManifest: async () => ({
			notes: [...notes].map(([path, n]) => ({
				path,
				id: n.id,
				seq: n.seq,
				content_hash: `h${n.seq}`,
			})),
			attachments: [...attachments].map((path) => ({ path, content_hash: "h" })),
			total_notes: notes.size,
			total_attachments: attachments.size,
			change_seq: seq,
		}),
		pushAttachment: async (path: string) => {
			uploads.push(path);
			attachments.add(path);
			return { attachment: { content_hash: "h" } };
		},
		pushNote: async (path: string, body: string) => {
			store(path, `rest-${path}`, body);
			return { note: { id: `rest-${path}`, path, version: 1, content_hash: `h${seq}` } };
		},
	} as unknown as EngramApi;

	const start = (rows: Record<string, unknown>, idJson: Record<string, string>) => {
		const engine = new SyncEngine(
			app,
			api,
			{ ...DEFAULT_SETTINGS, vaultId: "v1" },
			mock().mockResolvedValue(undefined),
		);
		const ids = NoteIdMap.fromJSON(idJson);
		const pending = new Map<string, string>();
		engine.setCrdtManager({
			hasHistory: async () => false,
			hasAnyHistoryTransient: async () => false,
			encodeGenesisUpdate: (body: string) => {
				pending.set("body", body);
				return new Uint8Array([1, 2]);
			},
			applyLocalEdit: async (id: string, body: string) => {
				for (const n of notes.values()) if (n.id === id) n.body = body;
				return body;
			},
			applyRemoteUpdate: async () => {},
			encodeStateVector: async () => new Uint8Array([0]),
			projectedText: async () => "",
			closeDoc: () => {},
			removeDoc: async () => {},
		} as unknown as ProviderRegistry);
		engine.setNoteIdMap(ids);
		engine.setCrdtEnrollment({ enroll: () => {}, reset: () => {} });
		engine.setCrdtPorts({
			live: () => true,
			create: async (docId, path, b64) => {
				// The server refuses a create under an id it just deleted, and the
				// plugin answers that by trashing the file.
				if (tombstones.has(docId)) {
					throw new Error(
						`request failed: ${JSON.stringify({ reason: "recently_deleted" })}`,
					);
				}
				store(path, docId, b64 ? (pending.get("body") ?? "") : "");
				return { docId, seeded: false, genesisOutcome: null };
			},
		});
		engine.setSyncStateVaultId("v1");
		engine.importSyncState(rows as any);
		engine.setReady();
		(engine as any).seedEmptyFolders = async () => {};
		(engine as any).syncExplicitFolders = async () => {};
		return {
			engine,
			ids,
			/** What the fallback poll runs. */
			poll: async () => {
				expect((await engine.catchUp()).failed).toBe(0);
				await engine.selfHealSweep();
			},
			/** Save, quit, load. */
			restart: () =>
				start(
					JSON.parse(JSON.stringify(engine.exportSyncState())),
					JSON.parse(JSON.stringify(ids.toJSON())),
				),
		};
	};
	return { disk, notes, attachments, trashed, uploads, write, removeOnServer, start };
}

const bytesHash = (body: string) => fnv1aBase64(new TextEncoder().encode(body).buffer);

describe("a note only an attachment row vouches for", () => {
	for (const path of ["Projects/Plan.md", "Projects/Plan.MD", "Boards/Map.canvas"]) {
		const body = path.endsWith("canvas") ? '{"nodes":[],"edges":[]}' : "my only copy";
		const attachmentRow = { hash: bytesHash(body), serverHash: "h" };

		for (const [name, row, minted] of [
			["{hash, serverHash} and a minted id", attachmentRow, true],
			["{hash, serverHash} and no id", attachmentRow, false],
			["an old {hash} row and a minted id", { hash: attachmentRow.hash }, true],
			["an old {hash} row and no id", { hash: attachmentRow.hash }, false],
		] as const) {
			test(`${path}, ${name}: kept, then pushed as a note, once`, async () => {
				const w = world();
				w.write(path, body);
				const first = w.start({ [path]: row }, {});
				if (minted) first.ids.getOrMint(path); // what every cold start does
				const s = first.restart();

				await s.poll();
				expect(w.trashed).toEqual([]);
				expect(w.uploads).toEqual([path]);
				expect(w.notes.get(path)?.body).toBe(body);

				await s.poll();
				const again = s.restart();
				await again.poll();
				expect(w.trashed).toEqual([]);
				expect(w.uploads).toEqual([path]);
				expect(w.disk.get(path)?.body).toBe(body);

				// It is an ordinary synced note now: a delete elsewhere applies.
				w.removeOnServer(path);
				await again.poll();
				expect(w.trashed).toEqual([path]);
				expect(w.uploads).toEqual([path]);
			});
		}

		test(`${path}, edited since the row was recorded: pushed with its current content`, async () => {
			const w = world();
			w.write(path, body);
			const first = w.start({ [path]: attachmentRow }, {});
			first.ids.getOrMint(path);
			const edited = path.endsWith("canvas") ? '{"nodes":[{"id":"n"}],"edges":[]}' : "edited";
			w.write(path, edited, LONG_AGO + 500);

			await first.restart().poll();
			expect(w.trashed).toEqual([]);
			expect(w.notes.get(path)?.body).toBe(edited);
		});
	}

	test("an id the server has tombstoned is never reused for the upload", async () => {
		const w = world();
		const path = "Projects/Plan.md";
		w.write(path, "body");
		w.notes.set(path, { id: "dead-id", body: "", seq: 1 });
		w.removeOnServer(path);

		await w.start({ [path]: { hash: 7 } }, { [path]: "dead-id" }).poll();
		expect(w.trashed).toEqual([]);
		expect(w.notes.get(path)?.id).toBeDefined();
		expect(w.notes.get(path)?.id).not.toBe("dead-id");
	});

	test("an unacked mint of this session keeps its id", async () => {
		const w = world();
		const path = "Projects/Plan.md";
		w.write(path, "body");
		const s = w.start({ [path]: { hash: 7 } }, {});
		const id = s.ids.mint(path);

		await s.poll();
		expect(w.notes.get(path)?.id).toBe(id);
	});
});

describe("a genuine delete on another device", () => {
	test("a large one is trashed here after a restart, with nothing re-uploaded", async () => {
		const w = world();
		const paths = Array.from({ length: 40 }, (_, i) =>
			i % 4 === 0 ? `Boards/b${i}.canvas` : `Notes/n${i}.md`,
		);
		for (const p of paths) w.write(p, `body of ${p}`);
		const first = w.start({}, {});
		await first.poll(); // the real push and its acks write the rows
		expect(w.uploads.length).toBe(paths.length);

		const s = first.restart();
		for (const p of paths) w.removeOnServer(p);
		await s.poll();
		await s.poll();

		expect(new Set(w.trashed)).toEqual(new Set(paths));
		expect(w.uploads.length).toBe(paths.length);
		expect(w.notes.size).toBe(0);
	});

	for (const proof of [{ version: 2 }, { seq: 5 }, { crdtHead: "head" }]) {
		test(`${Object.keys(proof)[0]} alone is proof, after a restart`, async () => {
			const w = world();
			w.write("a.md", "x");
			const s = w.start({ "a.md": { hash: fnv1a("x"), ...proof } }, { "a.md": "id" });
			await s.restart().poll();
			expect(w.trashed).toEqual(["a.md"]);
			expect(w.uploads).toEqual([]);
		});
	}

	test("a live-bound heal from the manifest does not erase the row's proof", async () => {
		const w = world();
		w.write("a.md", "x");
		w.notes.set("a.md", { id: "id", body: "x", seq: 9 });
		const s = w.start(
			{ "a.md": { hash: fnv1a("x"), serverHash: "old", version: 1, seq: 9 } },
			{ "a.md": "id" },
		);
		s.engine.setCrdtPorts({ liveBound: () => true });
		const manifest = await (s.engine as any).api.getManifest();
		await (s.engine as any).healDivergedLiveBoundNotes(manifest);
		await s.engine.commitCrdtConvergence("id");

		expect(s.engine.exportSyncState()["a.md"]).toMatchObject({ serverHash: "h9", seq: 9 });
	});

	test("an ordinary attachment is still trashed", async () => {
		const w = world();
		w.write("pics/a.png", "bytes");
		const s = w.start({ "pics/a.png": { hash: bytesHash("bytes"), serverHash: "h" } }, {});
		await s.restart().poll();
		expect(w.trashed).toEqual(["pics/a.png"]);
		expect(w.uploads).toEqual([]);
	});
});
