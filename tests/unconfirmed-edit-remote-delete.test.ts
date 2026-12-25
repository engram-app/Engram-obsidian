/**
 * Engram-obsidian#818: a remote delete must keep a copy of local text the
 * server never confirmed, by every route that removes the file, and must not
 * leave a copy of text it did confirm.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { fnv1a } from "../src/sync";
import { PATH, START, settle, setup } from "./helpers/one-note-two-devices";

// These wait in real time, which a busy machine stretches past the usual 5 s.
setDefaultTimeout(20_000);

const want = `${START} T1. T2.`;
async function folded(by: "capture" | "startup", mode: "up" | "refused" | "lost") {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	n.net.mode = mode;
	n.append(" T2.");
	if (by === "capture") await n.capture();
	else await n.coldEdit();
	return n;
}
const kept = (n: any) => n.copies().map((p: string) => n.disk.get(p));

for (const route of ["row", "live"] as const) {
	for (const by of ["capture", "startup"] as const) {
		test(`A ${by} fold, frame LOST, no push, ${route} delete`, async () => {
			const n = await folded(by, "lost");
			await n.remoteDelete(route);
			expect(kept(n)).toEqual([want]);
		});
		test(`B ${by} fold, frame LOST, push skipped, ${route} delete`, async () => {
			const n = await folded(by, "lost");
			await n.push();
			await n.remoteDelete(route);
			expect(kept(n)).toEqual([want]);
		});
		test(`C ${by} fold, frame LOST, restart, ${route} delete`, async () => {
			let n = await folded(by, "lost");
			n = await n.restart();
			await n.remoteDelete(route);
			expect(kept(n)).toEqual([want]);
		});
		test(`D ${by} fold, frame LOST, restart, cold pass, ${route} delete`, async () => {
			let n = await folded(by, "lost");
			n = await n.restart();
			if ((n.engine as any).needsColdReconcile(PATH, n.disk.get(PATH))) await n.coldEdit();
			await n.remoteDelete(route);
			expect(kept(n)).toEqual([want]);
		});
	}
	test(`E ordinary push, frame LOST, ${route} delete`, async () => {
		const n = await folded("startup", "up");
		await n.push();
		n.net.mode = "lost";
		n.append(" T3.");
		await n.push();
		await n.remoteDelete(route);
		expect(kept(n)).toEqual([`${want} T3.`]);
	});
	test(`F refused, push skipped, local rename, ${route} delete at new path`, async () => {
		const n = await folded("startup", "refused");
		await n.push();
		const f = n.files.get(PATH)!;
		n.disk.set("moved.md", n.disk.get(PATH)!);
		n.disk.delete(PATH);
		(f as any).path = "moved.md";
		n.files.delete(PATH);
		n.files.set("moved.md", f);
		await (n.engine as any).handleRename(f, PATH);
		await settle();
		const base = { path: "moved.md", seq: 9 };
		if (route === "row")
			await n.engine.applyChange({
				...base,
				note_id: "x",
				title: "",
				folder: "",
				tags: [],
				mtime: 0,
				updated_at: "",
				deleted: true,
			} as any);
		else
			await n.engine.handleStreamEvent({
				...base,
				event_type: "delete",
				kind: "note",
				id: n.map.get("moved.md"),
			} as any);
		expect(kept(n)).toEqual([want]);
	});
	test(`G control unedited note after restart, ${route} delete: no copy`, async () => {
		let n = await setup();
		n = await n.restart();
		await n.remoteDelete(route);
		expect(n.disk.has(PATH)).toBe(false);
		expect(kept(n)).toEqual([]);
	});
	test(`H control delivered after rejoin, ${route} delete: no copy`, async () => {
		const n = await folded("startup", "refused");
		await n.push();
		await n.rejoin();
		await n.remoteDelete(route);
		expect(kept(n)).toEqual([]);
	});
}

for (const step of ["none", "undelivered-unfolded", "refused", "lost"] as const) {
	test(`M manifest pass (poll/startup), edit ${step}`, async () => {
		const n = await setup();
		n.append(" T1.");
		await n.push();
		if (step !== "none") {
			n.net.mode = step === "lost" ? "lost" : "refused";
			n.append(" T2.");
			if (step !== "undelivered-unfolded") await n.coldEdit();
		}
		(n.engine as any).seedEmptyFolders = async () => {};
		await (n.engine as any).reconcileFromManifest({ notes: [], attachments: [], folders: [] });
		expect(n.disk.has(PATH)).toBe(false);
		expect(kept(n)).toEqual(step === "none" ? [] : [want]);
	});
}

for (const mode of ["refused", "lost"] as const) {
	test(`R remote rename of an undelivered fold, ${mode}`, async () => {
		const n = await folded("startup", mode);
		await n.push();
		n.map.set("moved.md", n.map.get(PATH) as string);
		await n.engine.handleStreamEvent({
			event_type: "upsert",
			kind: "note",
			path: "moved.md",
			id: n.map.get("moved.md"),
			content: `${START} T1.`,
			content_hash: "h5",
			seq: 10,
			version: 3,
		} as any);
		await settle();
		expect([...n.disk.values()].some((t) => t.includes("T2."))).toBe(true);
	});
	test(`S remote overwrite row on an undelivered fold, ${mode}`, async () => {
		const n = await folded("startup", mode);
		await n.push();
		await n.row(`REMOTE ${START} T1.`, "h5", 5);
		await settle();
		expect([...n.disk.values()].some((t) => t.includes("T2."))).toBe(true);
	});
}

for (const route of ["row", "live"] as const) {
	test(`D2 startup fold LOST, restart, cold pass, rejoin whose re-send is refused, ${route} delete`, async () => {
		let n = await folded("startup", "lost");
		n = await n.restart();
		n.net.mode = "lost";
		if ((n.engine as any).needsColdReconcile(PATH, n.disk.get(PATH))) await n.coldEdit();
		n.registry.setConnected(false);
		n.engine.reopenRoomsOnRejoin([]);
		n.registry.setConnected(true);
		await settle();
		await n.remoteDelete(route);
		expect(kept(n)).toEqual([want]);
	});
	test(`P push held by staged convergence then delete, ${route}`, async () => {
		const n = await folded("startup", "refused");
		await n.push();
		n.net.mode = "up";
		await n.engine.flushQueue();
		await settle();
		const delivered = n.serverText() === want;
		await n.remoteDelete(route);
		expect(kept(n)).toEqual(delivered ? [] : [want]);
	});
}

for (const route of ["row", "live"] as const) {
	test(`N1 startup fold, server answers note_not_found, push, ${route} delete`, async () => {
		const n = await folded("startup", "lost");
		n.engine.clearPushedBaselineForId(n.map.get(PATH) as string);
		await n.remoteDelete(route);
		expect(kept(n)).toEqual([want]);
	});
	test(`N2 startup fold, note_not_found, restart, cold pass, ${route} delete`, async () => {
		let n = await folded("startup", "lost");
		n.engine.clearPushedBaselineForId(n.map.get(PATH) as string);
		n = await n.restart();
		if ((n.engine as any).needsColdReconcile(PATH, n.disk.get(PATH))) await n.coldEdit();
		await n.remoteDelete(route);
		expect(kept(n)).toEqual([want]);
	});
}

for (const mode of ["refused", "lost"] as const) {
	const newRow = {
		path: PATH,
		content: "NEW NOTE",
		content_hash: "h7",
		version: 1,
		seq: 12,
		title: "",
		folder: "",
		tags: [],
		kind: "note",
		op: "upsert",
	};
	const NEW = "0190aaaa-0000-7000-8000-000000000001";
	test(`T1 delete then recreate at the same path, ${mode}`, async () => {
		const n = await folded("startup", mode);
		await n.remoteDelete("live");
		await n.engine.handleStreamEvent({ ...newRow, event_type: "upsert", id: NEW } as any);
		await settle();
		expect(kept(n)).toEqual([want]); // the harness has no op feed, so the new note itself is not asserted
	});
	test(`T2 recreate arrives without the delete, ${mode}`, async () => {
		const n = await folded("startup", mode);
		await n.engine.handleStreamEvent({ ...newRow, event_type: "upsert", id: NEW } as any);
		await settle();
		expect([...n.disk.values()].some((t) => t.includes("T2."))).toBe(true);
	});
}

const row = (n: any, path = PATH) => n.engine.exportSyncState()[path];
const manifestDelete = async (n: any) => {
	n.engine.seedEmptyFolders = async () => {};
	await n.engine.reconcileFromManifest({ notes: [], attachments: [], folders: [] });
};

for (const by of ["capture", "startup"] as const) {
	test(`${by} fold, frame lost, restart, manifest delete: the edit is kept`, async () => {
		const n = await (await folded(by, "lost")).restart();
		await manifestDelete(n);
		expect(n.disk.has(PATH)).toBe(false);
		expect(kept(n)).toEqual([want]);
	});
}

test("the row alone protects the edit when the resend list is lost", async () => {
	const first = await folded("startup", "lost");
	const saved = row(first);
	expect(saved.unconfirmed).toBe(true);
	const n = await first.restart({ forgetMarks: true });
	await manifestDelete(n);
	expect(kept(n)).toEqual([want]);
});

test("a marked row whose resend entry was lost is sent again on rejoin", async () => {
	const n = await (await folded("startup", "lost")).restart({ forgetMarks: true });
	await n.rejoin();
	expect(n.serverText()).toBe(want);
	expect(row(n).unconfirmed).toBeUndefined();
});

for (const route of ["row", "live", "manifest"] as const) {
	test(`confirmed edit, then ${route} delete: no copy, also after a restart`, async () => {
		for (const restart of [false, true]) {
			let n = await folded("startup", "up");
			await settle();
			expect(row(n).unconfirmed).toBeUndefined();
			if (restart) n = await n.restart();
			if (route === "manifest") await manifestDelete(n);
			else await n.remoteDelete(route);
			expect(n.disk.has(PATH)).toBe(false);
			expect(n.copies()).toEqual([]);
		}
	});
}

test("the server storing a later edit does not confirm an earlier lost one", async () => {
	const n = await folded("startup", "lost");
	n.net.mode = "up";
	n.append(" T3.");
	await n.push();
	await settle();
	expect(row(n).unconfirmed).toBe(true);
	await n.remoteDelete("live");
	expect(kept(n)).toEqual([`${want} T3.`]);
});

test("a frame held back past a full-state ack does not answer for a later lost edit", async () => {
	const n = await setup();
	const edit = async (text: string, mode: "up" | "refused" | "lost") => {
		n.net.mode = mode;
		n.append(text);
		await n.push();
		await settle();
	};
	await edit(" T1.", "refused");
	n.net.mode = "up";
	await n.fullStateAck();
	await n.flushHeld();
	await edit(" T2.", "lost");
	await edit(" T3.", "up");
	expect(row(n).unconfirmed).toBe(true);
	await n.rejoin();
	await n.sweep();
	await settle();
	expect(n.serverText()).toBe(`${START} T1. T2. T3.`);
});

test("the server's answer to a handshake frame confirms no edit", async () => {
	const n = await folded("startup", "lost");
	n.net.mode = "up";
	(n.registry as any).entries.get(n.map.get(PATH)).provider.requestMissing();
	await settle();
	expect(row(n).unconfirmed).toBe(true);
	await n.remoteDelete("live");
	expect(kept(n)).toEqual([want]);
});

test("a skipped push, a server row and a new note id leave the mark on", async () => {
	const n = await folded("startup", "lost");
	expect(await n.push()).toBe(false);
	expect(row(n).unconfirmed).toBe(true);
	(n.engine as any).stampSyncedRow(PATH, { hash: 1, version: 7 });
	expect(row(n)).toEqual({ hash: 1, version: 7, unconfirmed: true });
	n.map.set(PATH, "another-id");
	(n.engine as any).patchSyncedRow(PATH, { seq: 3 });
	expect(row(n).unconfirmed).toBe(true);
});

test("the mark moves with a rename, onto a row already there too", async () => {
	const n = await folded("startup", "lost");
	const e = n.engine as any;
	e.renamePath(PATH, "a.md", "local");
	expect(row(n, "a.md").unconfirmed).toBe(true);
	e.stampSyncedRow("b.md", { hash: 5 });
	e.renamePath("a.md", "b.md", "remote");
	expect(row(n, "b.md").unconfirmed).toBe(true);
});

test("upgrade: 10,000 rows without the field, all deleted by the server: no copies", async () => {
	const n = await setup();
	const rows: Record<string, any> = {};
	n.map.batch(() => {
		for (let i = 0; i < 10_000; i++) {
			const path = `old/${i}.md`;
			n.disk.set(path, `body ${i}`);
			n.map.set(path, `old-id-${i}`);
			rows[path] = { hash: fnv1a(`body ${i}`), crdtHead: "h", version: 1, seq: i + 1 };
		}
	});
	n.engine.importSyncState(rows);
	const marked = Object.values(n.engine.exportSyncState()).filter((r) => r.unconfirmed);
	expect(marked).toEqual([]);
	await manifestDelete(n);
	expect([...n.disk.keys()]).toEqual([]);
}, 60_000);

test("upgrade: a note the old version knew was unacked keeps its copy", async () => {
	const n = await (await folded("startup", "lost")).restart({ dropField: true });
	expect(row(n).unconfirmed).toBe(true); // taken from the resend list at load
	await n.remoteDelete("row");
	expect(kept(n)).toEqual([want]);
});

test("a crash before the save loses mark and baseline together: the edit is kept", async () => {
	const n = await setup();
	n.append(" T1.");
	await n.push();
	await settle();
	const savedState = structuredClone(n.engine.exportSyncState());
	n.net.mode = "lost";
	n.append(" T2.");
	await n.coldEdit();
	const after = await n.restart({ forgetMarks: true, savedState });
	await manifestDelete(after);
	expect(kept(after)).toEqual([want]);
});

const texts = (n: any): string[] => [...n.disk.values()];

test("orphan sweep: a renamed-away duplicate with an unconfirmed edit leaves a copy", async () => {
	for (const [mode, expected] of [
		["lost", [want]],
		["up", []],
	] as const) {
		const n: any = await folded("startup", mode);
		await settle();
		n.map.delete(PATH);
		n.engine.pendingOrphanSweep.add(PATH);
		n.engine.manifestOwners = { owners: new Map(), fetchedAt: Date.now() };
		await n.engine.sweepPendingOrphans();
		expect(texts(n)).toEqual([...expected]);
	}
});

test("refused create: text the server never had is kept, a synced old copy is not", async () => {
	const n: any = await setup();
	n.engine.setCrdtPorts({
		create: async () => {
			throw new Error('request failed: {"reason":"recently_deleted"}');
		},
	});
	n.disk.set("new.md", "NEW TEXT");
	await n.engine.pushFile(n.app.vault.getFileByPath("new.md"));
	await settle();
	expect(n.disk.has("new.md")).toBe(false);
	expect(texts(n)).toEqual([START, "NEW TEXT"]);
	expect(n.serverText()).toBe(START);
});

test("a rename's old copy: an edit the doc never took is kept beside the new path", async () => {
	for (const edited of [true, false]) {
		const n: any = await setup();
		const id = n.map.get(PATH);
		// The note already sits at its new path; the old file is still here.
		n.disk.set("moved.md", START);
		n.map.set("moved.md", id);
		if (edited) n.append(" OLD-LEG");
		await n.engine.handleStreamEvent({
			event_type: "delete",
			kind: "note",
			path: PATH,
			id,
			seq: 9,
		});
		await settle();
		expect(n.disk.has(PATH)).toBe(false);
		expect(n.disk.get("moved.md")).toBe(START);
		const copies = n.copies();
		expect(copies.map((p: string) => n.disk.get(p))).toEqual(
			edited ? [`${START} OLD-LEG`] : [],
		);
		if (edited) expect(copies[0].startsWith("moved (conflict")).toBe(true);
	}
});

test("a note only the resend list knows (its row's mark is gone) keeps its copy", async () => {
	const n = await folded("startup", "lost");
	delete (n.engine as any).syncState.get(PATH).unconfirmed;
	await n.remoteDelete("live");
	expect(kept(n)).toEqual([want]);
});

test("a refused full send undoes nothing: later stored edits do not confirm the note", async () => {
	const n = await folded("startup", "up");
	await settle();
	n.registry.clearDelivered(n.map.get(PATH) as string);
	n.engine.setCrdtPorts({
		docUpdate: async () => {
			throw new Error("refused");
		},
	} as any); // no way to send it whole
	n.append(" T3.");
	await n.push();
	await settle();
	expect(row(n).unconfirmed).toBe(true);
});

test("a vault switch while the manifest pass reads a note leaves the file", async () => {
	const n: any = await folded("startup", "lost");
	const real = n.registry.projectedText.bind(n.registry);
	n.registry.projectedText = async (id: string) => {
		const text = await real(id);
		n.engine.vaultGeneration++;
		return text;
	};
	await manifestDelete(n);
	expect(n.disk.get(PATH)).toBe(want);
});

test("an edit written while the delete is being decided is in the copy", async () => {
	for (const mode of ["lost", "up"] as const) {
		const n: any = await folded("startup", mode);
		await settle();
		const read = n.app.vault.cachedRead;
		let reads = 0;
		n.app.vault.cachedRead = async (f: any) => {
			const text = await read(f);
			if (++reads === 1) n.disk.set(PATH, `${want} T3.`);
			return text;
		};
		await manifestDelete(n);
		expect(kept(n)).toEqual([`${want} T3.`]);
	}
});

for (const [by, start] of [
	["startup", "online"],
	["push", "online"],
	["startup", "offline"],
	["push", "offline"],
] as const)
	test(`remote text the doc lost is not merged back in as a local edit (${by}, ${start})`, async () => {
		let n = await setup();
		await n.stopSaving("doc");
		await n.remoteEdit("REMOTE ");
		n.net.mode = "lost";
		n.append(" T1.");
		if (by === "startup") await n.coldEdit();
		else await n.push();
		await settle();
		n = await n.restart();
		if (start === "offline") {
			n.net.mode = "refused";
			n.registry.setConnected(false);
			await n.registry.projectedText(n.map.get(PATH) as string); // the doc is loaded
			await settle();
		}
		if ((n.engine as any).needsColdReconcile(PATH, n.disk.get(PATH))) await n.coldEdit();
		await settle();
		await n.rejoin();
		await n.serverSync();
		await n.sweep();
		await settle();
		const texts = { disk: n.disk.get(PATH), server: n.serverText(), copies: n.copies() };
		const all = `REMOTE ${START} T1.`;
		expect({ by, start, ...texts }).toEqual({
			by,
			start,
			disk: all,
			server: all,
			copies: [],
		});
	});

test("an edit over a doc that lost its last write goes out with no rejoin", async () => {
	let n = await setup();
	await n.stopSaving("doc");
	await n.remoteEdit("REMOTE ");
	n = await n.restart();
	n.append(" T1.");
	await n.coldEdit();
	await settle();
	const all = `REMOTE ${START} T1.`;
	expect({ disk: n.disk.get(PATH), server: n.serverText(), copies: n.copies() }).toEqual({
		disk: all,
		server: all,
		copies: [],
	});
});

test("upgrade, doc store gone: text the server has in other bytes leaves no copy", async () => {
	for (const [disk, server] of [
		["one\r\ntwo\r\n", "one\ntwo\n"],
		["---\ntags: [a, b]\n---\nbody\n", "---\ntags:\n  - a\n  - b\n---\nbody\n"],
	] as const) {
		let n = await setup();
		n.disk.set(PATH, disk);
		await n.push();
		await settle();
		const state = n.engine.exportSyncState();
		n.net.mode = "lost";
		(n.registry as any).clearDelivered(n.map.get(PATH)); // on the resend list
		n = await n.restart({ savedState: state, dropField: true, loseStore: true });
		await n.serverSync();
		await n.rejoin();
		await n.serverSync();
		expect({ server, copies: n.copies(), disk: n.disk.get(PATH) }).toEqual({
			server,
			copies: [],
			disk: disk.replaceAll("\r\n", "\n"), // a write uses one ending
		});
	}
});
