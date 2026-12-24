// Another device renames a note, or its folder, while the server's text is being
// written over a file that holds an edit no doc has yet.
import { expect, test } from "bun:test";
import { device, PATH, tick } from "./helpers/room-device";

for (const how of ["note", "folder"] as const)
	test(`another device's ${how} rename lands during the write of the server's text: the waiting edit is kept`, async () => {
		const to = "dir/b.md";
		const base = "one\ntwo\nthree\nfour\n";
		const d: any = await device(base);
		const { vault, workspace } = d.app;
		workspace.getLeavesOfType = () => [];
		d.engine.api = {
			getManifest: async () => ({
				notes: [{ id: d.id, path: to }],
				attachments: [],
				folders: [],
			}),
		};
		const move = vault.rename;
		vault.rename = async (f: any, p: string) => {
			await tick(20); // the disk takes a moment
			await move(f, p);
		};
		d.connect(false);
		d.disk.set(PATH, "one MINE\ntwo\nthree\nfour\n"); // another program's edit
		d.server.getText("content").insert(base.length - 1, " THEIRS");
		await d.row("one\ntwo\nthree\nfour THEIRS\n", "s2", 2); // the edit waits

		const rename = async () => {
			if (how === "note")
				return d.engine.handleStreamEvent({
					event_type: "upsert",
					kind: "note",
					id: d.id,
					path: to,
					timestamp: 3,
					updated_at: "2026-01-01T00:00:03Z",
				});
			// followFolderMoveOnDisk: the rows first, then the folder.
			d.engine.rekeyMoved([[PATH, to]], false);
			await tick(20);
			if (!d.disk.has(to)) d.carry(PATH, to);
		};
		let writing = false;
		let renamed: Promise<void> | undefined;
		const write = d.engine.flushFromCrdt.bind(d.engine);
		d.engine.flushFromCrdt = (...a: any[]) => {
			writing = true;
			return write(...a);
		};
		const read = vault.cachedRead;
		vault.cachedRead = async (f: any) => {
			const text = await read(f);
			if (writing && !renamed && f.path === PATH) {
				renamed = rename();
				await tick(5);
			}
			return text;
		};
		d.connect(true);
		d.reg.enroll(d.id, "test");
		await tick(200);
		expect(renamed).toBeDefined();
		await renamed;
		await tick(60);
		expect([...d.disk.values(), d.text()].join()).toContain("MINE");
	});
