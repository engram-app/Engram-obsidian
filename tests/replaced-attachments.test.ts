/**
 * A local attachment no sync has recorded in this state, whose bytes differ
 * from the server's: the server's version wins, and the local one is saved
 * first in the visible folder for replaced notes (Engram-obsidian#882).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { REPLACED_NOTES_FOLDER } from "../src/replaced-notes-path";
import { __noticeCapture } from "./__mocks__/obsidian";
import { attachmentDevice, bytesOf, row, SERVER } from "./helpers/attachment-device";

const PATH = "Media/Cover.png";
const MINE = bytesOf("my own picture");
const saved = (d: Device) => [...d.disk].filter(([p]) => p.startsWith(REPLACED_NOTES_FOLDER));

type Device = ReturnType<typeof attachmentDevice>;
const devices: Device[] = [];
const device = (...args: Parameters<typeof attachmentDevice>): Device => {
	const d = attachmentDevice(...args);
	devices.push(d);
	return d;
};
afterEach(() => {
	for (const d of devices.splice(0)) d.engine.destroy();
});
beforeEach(() => {
	__noticeCapture.notices.length = 0;
});

describe("the server's version replaces a different local attachment", () => {
	test("first sync: the local file is saved in the folder, and a notice counts it", async () => {
		const d = device([row(PATH)], { [PATH]: MINE });
		await d.engine.catchUp();

		expect(d.disk.get(PATH)).toEqual(SERVER);
		const [copy, ...more] = saved(d);
		expect(more).toEqual([]);
		expect(copy?.[0]).toMatch(
			/^Engram replaced notes\/Media\/Cover \(replaced \d{4}-.*Z\)\.png$/,
		);
		expect(copy?.[1]).toEqual(MINE);

		d.time.advance(3_000);
		expect(__noticeCapture.notices.map((n: { message: string }) => n.message)).toEqual([
			`Engram: the server had a different version of 1 file. Your version is in "${REPLACED_NOTES_FOLDER}".`,
		]);
	});

	test("an unsent edit of a synced file is saved too", async () => {
		const d = device([row(PATH)], { [PATH]: MINE });
		d.synced(PATH, bytesOf("what was synced"));
		await d.engine.catchUp();
		expect(d.disk.get(PATH)).toEqual(SERVER);
		expect(saved(d).map(([, b]) => b)).toEqual([MINE]);
	});

	test("a synced file without a local edit makes no copy", async () => {
		const d = device([row(PATH)], { [PATH]: MINE });
		d.synced(PATH, MINE);
		await d.engine.catchUp();
		expect(d.disk.get(PATH)).toEqual(SERVER);
		expect(saved(d)).toEqual([]);
	});

	test("the same bytes, or an empty local file, make no copy", async () => {
		const d = device([row("a.png"), row("b.png")], {
			"a.png": SERVER.slice(0),
			"b.png": bytesOf(""),
		});
		await d.engine.catchUp();
		expect(d.disk.get("b.png")).toEqual(SERVER);
		expect(saved(d)).toEqual([]);
	});

	test("the copy cannot be written: the local file stays", async () => {
		const d = device([row(PATH)], { [PATH]: MINE });
		d.fail.create = (p) => p.startsWith(REPLACED_NOTES_FOLDER);
		await d.engine.catchUp();
		expect(d.disk.get(PATH)).toEqual(MINE);

		d.fail.create = () => false;
		await d.retryDue();
		expect(d.disk.get(PATH)).toEqual(SERVER);
		expect(saved(d).map(([, b]) => b)).toEqual([MINE]);
	});

	test("the replacing write fails and is tried again: one copy", async () => {
		const d = device([row(PATH)], { [PATH]: MINE });
		d.fail.modify = () => true;
		await d.engine.catchUp();
		expect(d.disk.get(PATH)).toEqual(MINE);
		d.fail.modify = () => false;
		await d.retryDue();
		expect(d.disk.get(PATH)).toEqual(SERVER);
		expect(saved(d).length).toBe(1);
	});

	test("the file changes while the copy is made: the newer bytes are saved as well", async () => {
		const d = device([row(PATH)], { [PATH]: MINE });
		const newer = bytesOf("edited just now");
		d.onCreate = (p) => {
			if (p.startsWith(REPLACED_NOTES_FOLDER) && d.disk.get(PATH) === MINE)
				d.disk.set(PATH, newer);
		};
		await d.engine.catchUp();
		expect(d.disk.get(PATH)).toEqual(SERVER);
		expect(saved(d).map(([, b]) => b)).toEqual([MINE, newer]);
	});
});
