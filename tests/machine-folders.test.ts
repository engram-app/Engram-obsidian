/** Which folders count as machine-made, and what a folder's subtree holds. */
import { describe, expect, test } from "bun:test";
import { TFile, TFolder } from "obsidian";
import { folderContents, machineFolderOf } from "../src/machine-folders";

const of = (path: string, files: string[] = [], allowed: string[] = []) =>
	machineFolderOf(path, (p) => files.includes(p), allowed);

describe("machineFolderOf", () => {
	test("names only tools use match at any depth, with everything below them", () => {
		for (const name of [
			"node_modules",
			"bower_components",
			"__pycache__",
			".venv",
			".tox",
			".mypy_cache",
			".pytest_cache",
			".gradle",
			".terraform",
			".next",
			".nuxt",
			".svelte-kit",
			".turbo",
			".parcel-cache",
		]) {
			expect(of(name)).toEqual({ root: name, evidence: null });
			expect(of(`a/b/${name}/x/README.md`)?.root).toBe(`a/b/${name}`);
		}
	});

	test("reports the topmost machine-made folder", () => {
		expect(of("app/node_modules/x/node_modules/y.md")?.root).toBe("app/node_modules");
	});

	test("a name that only contains or resembles one does not match", () => {
		for (const p of ["my node_modules notes/a.md", "node_modules.md", "Node_Modules/a.md"]) {
			expect(of(p)).toBeNull();
		}
	});

	test("an ambiguous name alone never matches", () => {
		for (const name of [
			"build",
			"dist",
			"target",
			"vendor",
			"venv",
			"env",
			"out",
			"bin",
			"obj",
			"Pods",
			"packages",
		]) {
			expect(of(`Work/${name}/plan.md`)).toBeNull();
		}
	});

	test.each([
		["app/target", "app/Cargo.toml"],
		["app/target", "app/target/CACHEDIR.TAG"],
		["app/dist", "app/package.json"],
		["app/build", "app/package.json"],
		["app/build", "app/build.gradle"],
		["app/out", "app/next.config.js"],
		["app/venv", "app/venv/pyvenv.cfg"],
		["app/env", "app/env/pyvenv.cfg"],
		["app/vendor", "app/vendor/autoload.php"],
		["app/Pods", "app/Podfile"],
		["app/obj", "app/obj/project.assets.json"],
		["app/bin", "app/obj/project.assets.json"],
	])("%s is machine-made when %s exists", (root, evidence) => {
		expect(of(`${root}/deep/x.md`, [evidence])).toEqual({ root, evidence });
	});

	test("evidence for one name says nothing about another", () => {
		expect(of("app/dist/x.md", ["app/Cargo.toml"])).toBeNull();
		expect(of("app/packages/x.md", ["app/package.json"])).toBeNull();
		expect(of("app/notes/x.md", ["app/package.json", "app/notes/CACHEDIR.TAG"])).toBeNull();
	});

	test("a project file at the vault root is not evidence; one inside the folder is", () => {
		expect(of("build/x.md", ["package.json"])).toBeNull();
		expect(of("venv/x.md", ["venv/pyvenv.cfg"])?.root).toBe("venv");
	});

	test("a folder the user allowed is not machine-made, nor is anything in it", () => {
		const allowed = ["app/node_modules"];
		expect(of("app/node_modules/x/node_modules/y.md", [], allowed)).toBeNull();
		expect(of("app/node_modules", [], allowed)).toBeNull();
		expect(of("app/node_modules2/node_modules", [], allowed)).not.toBeNull();
	});
});

describe("folderContents", () => {
	const md = (f: TFile) => f.extension === "md";

	test("empty, unsynced and syncable subtrees", () => {
		const empty = new TFolder("e", [new TFolder("e/sub", [])]);
		const unsynced = new TFolder("u", [new TFolder("u/e", []), new TFile("u/a.js")]);
		const syncable = new TFolder("s", [
			new TFile("s/a.js"),
			new TFolder("s/d", [new TFile("s/d/n.md")]),
		]);
		const contents = folderContents(md);
		expect(contents(empty)).toBe("empty");
		expect(contents(unsynced)).toBe("unsynced");
		expect(contents(syncable)).toBe("syncable");
	});

	test("asking about every folder of a deep tree looks at each file once", () => {
		const depth = 300;
		const all: TFolder[] = [];
		let child: TFolder | null = null;
		for (let i = depth; i > 0; i--) {
			const f: TFolder = new TFolder(`f${i}`, [
				new TFile(`f${i}/a.js`),
				...(child ? [child] : []),
			]);
			all.push(f);
			child = f;
		}
		let looked = 0;
		const contents = folderContents(() => {
			looked++;
			return false;
		});
		for (const f of all.reverse()) expect(contents(f)).toBe("unsynced");
		expect(looked).toBe(depth);
	});
});
