/**
 * Plugin <=1.41.4 on Obsidian 1.14+ imported files opened from OUTSIDE the
 * vault into a vault folder named after their absolute path
 * (`file:/Users/a/x.md` came back as `file/Users/a/x.md`), sometimes moving
 * the user's original there. These tests pin the detection that tells the
 * user, and that telling them never touches a file.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import EngramSyncPlugin from "../src/main";
import {
	announceOutsideVaultImports,
	findOutsideVaultImports,
	type VaultNode,
} from "../src/outside-vault-imports";
import { __noticeCapture } from "./__mocks__/obsidian";

/** A vault tree from flat file paths, shaped like Obsidian's TFolder/TFile
 *  (folders carry `children`, files do not). */
function tree(paths: string[]): VaultNode {
	const root: VaultNode = { path: "/", children: [] };
	const folders = new Map<string, VaultNode>([["", root]]);
	for (const path of paths) {
		const parts = path.split("/");
		let parent = root;
		for (let i = 0; i < parts.length - 1; i++) {
			const at = parts.slice(0, i + 1).join("/");
			let folder = folders.get(at);
			if (!folder) {
				folder = { path: at, children: [] };
				folders.set(at, folder);
				parent.children!.push(folder);
			}
			parent = folder;
		}
		parent.children!.push({ path });
	}
	return root;
}

describe("findOutsideVaultImports", () => {
	test("finds a macOS import under file/Users and rebuilds its original path", () => {
		const found = findOutsideVaultImports(tree(["file/Users/alice/Documents/x.md", "a.md"]));
		expect(found).toEqual([
			{
				vaultPath: "file/Users/alice/Documents/x.md",
				originalPath: "/Users/alice/Documents/x.md",
			},
		]);
	});

	test("finds a Linux import under file/home", () => {
		const found = findOutsideVaultImports(tree(["file/home/bob/n.md"]));
		expect(found.map((f) => f.originalPath)).toEqual(["/home/bob/n.md"]);
	});

	test("finds a Windows import under a drive letter folder", () => {
		const found = findOutsideVaultImports(tree(["file/C/Users/carol/n.md"]));
		expect(found.map((f) => f.originalPath)).toEqual(["C:/Users/carol/n.md"]);
	});

	test("covers every absolute root shape and nested files", () => {
		const found = findOutsideVaultImports(
			tree([
				"file/tmp/a.md",
				"file/private/var/b.md",
				"file/Volumes/USB/c.md",
				"file/Users/d/deep/er/e.md",
			]),
		);
		expect(found).toHaveLength(4);
	});

	// Only `file:///` has no host, so only it puts an absolute root right after
	// the scheme. `app://host/`, `capacitor://localhost/`, `content://authority/`
	// never do, while `content/home/` (Hugo Academic), `app/storage/` and
	// `content/A/` are ordinary vault folders a notice must not accuse.
	test("real folders named after other schemes are not flagged", () => {
		const found = findOutsideVaultImports(
			tree([
				"content/home/about.md",
				"content/media/clip.md",
				"Content/A/apple.md",
				"app/storage/x.md",
				"obsidian/Users/a/n.md",
				"capacitor/tmp/y.md",
			]),
		);
		expect(found).toEqual([]);
	});

	test("a user's own folder named file is not flagged", () => {
		expect(findOutsideVaultImports(tree(["file/notes/x.md", "file/x.md"]))).toEqual([]);
	});

	test("Users under a non-scheme folder is not flagged", () => {
		expect(findOutsideVaultImports(tree(["Work/Users/x.md", "home/a.md"]))).toEqual([]);
	});

	test("an empty vault finds nothing", () => {
		expect(findOutsideVaultImports({ path: "/", children: [] })).toEqual([]);
	});
});

describe("announceOutsideVaultImports", () => {
	const two = tree(["file/Users/a/1.md", "file/Users/a/2.md"]);

	function run(root: VaultNode, shownCount: number | undefined) {
		const shown: number[] = [];
		const saved: number[] = [];
		const p = announceOutsideVaultImports({
			root,
			shownCount,
			show: (found) => shown.push(found.length),
			save: async (n) => {
				saved.push(n);
			},
		});
		return p.then(() => ({ shown, saved }));
	}

	test("shows once and records the count", async () => {
		expect(await run(two, undefined)).toEqual({ shown: [2], saved: [2] });
	});

	test("does not show again for the same files", async () => {
		expect(await run(two, 2)).toEqual({ shown: [], saved: [] });
	});

	test("shows again when another device syncs in more", async () => {
		expect(await run(two, 1)).toEqual({ shown: [2], saved: [2] });
	});

	test("lowers the count silently when the user moved some back", async () => {
		expect(await run(tree(["file/Users/a/1.md"]), 2)).toEqual({ shown: [], saved: [1] });
	});

	test("nothing found, nothing shown or saved", async () => {
		expect(await run(tree(["a.md"]), undefined)).toEqual({ shown: [], saved: [] });
	});
});

describe("plugin notice for outside-vault imports", () => {
	(globalThis as Record<string, unknown>).createFragment = () => {
		const frag = {
			text: "",
			appendText: (s: string) => {
				frag.text += s;
			},
			createEl: (_tag: string, o?: { text?: string }) => {
				frag.text += o?.text ?? "";
				return {};
			},
		};
		return frag;
	};

	beforeEach(() => {
		__noticeCapture.notices.length = 0;
	});

	function fakePlugin(root: VaultNode, shown?: Record<string, number>) {
		const mutations: string[] = [];
		const record = (name: string) => () => {
			mutations.push(name);
			throw new Error(`vault.${name} must not be called`);
		};
		let saves = 0;
		const fake = Object.assign(Object.create(EngramSyncPlugin.prototype), {
			settings: { clientId: "vault-a", outsideImportsShown: shown },
			unloaded: false,
			app: {
				vault: {
					getRoot: () => root,
					rename: record("rename"),
					delete: record("delete"),
					trash: record("trash"),
					modify: record("modify"),
					create: record("create"),
					createFolder: record("createFolder"),
				},
				fileManager: { renameFile: record("renameFile"), trashFile: record("trashFile") },
			},
			syncEngine: { getLastSync: () => 0 },
			savePluginData: async () => {
				saves++;
			},
		}) as unknown as {
			announceOutsideVaultImports(): Promise<void>;
			settings: { outsideImportsShown?: Record<string, number> };
		};
		return { fake, mutations, saves: () => saves };
	}

	test("shows one sticky notice naming the files, and never touches the vault", async () => {
		const { fake, mutations, saves } = fakePlugin(tree(["file/Users/alice/Documents/x.md"]));
		await fake.announceOutsideVaultImports();
		expect(mutations).toEqual([]);
		expect(__noticeCapture.notices).toHaveLength(1);
		const notice = __noticeCapture.notices[0]!;
		expect(notice.duration).toBe(0);
		expect(String(notice.message)).toBeDefined();
		expect(fake.settings.outsideImportsShown).toEqual({ "vault-a": 1 });
		expect(saves()).toBe(1);
	});

	test("a second load with the same files shows nothing", async () => {
		const { fake } = fakePlugin(tree(["file/Users/alice/x.md"]), { "vault-a": 1 });
		await fake.announceOutsideVaultImports();
		expect(__noticeCapture.notices).toHaveLength(0);
	});

	test("shown state is per vault", async () => {
		const { fake } = fakePlugin(tree(["file/Users/alice/x.md"]), { "vault-b": 1 });
		await fake.announceOutsideVaultImports();
		expect(__noticeCapture.notices).toHaveLength(1);
		expect(fake.settings.outsideImportsShown).toEqual({ "vault-b": 1, "vault-a": 1 });
	});
});
