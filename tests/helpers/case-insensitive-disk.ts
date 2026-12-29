/** Turns a `movingDevice` vault into one on a macOS or Windows disk, where two
 *  names that differ only in case are one file. As Obsidian 1.12.7 does it:
 *  - the index (`getAbstractFileByPath`) knows only the exact name;
 *  - `adapter.exists` ignores case, unless asked with `sensitive`, and then only
 *    the last part of the path is compared exactly;
 *  - `create` and `createFolder` refuse a name `exists` finds;
 *  - `rename` allows a change of case only, and refuses any other taken name.
 *  What Obsidian does with a file whose folder is there under another case is
 *  not modelled: its index then has a path the disk does not have, and a second
 *  file object for the same file. The engine must never ask for it, so those
 *  calls throw and are listed in `wrongFolder`. */
import type { TAbstractFile } from "obsidian";
import { parentFolder } from "../../src/folder-ops";

const fold = (p: string) => p.normalize("NFC").toLowerCase();
const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

export function onCaseInsensitiveDisk(d: { app: any }) {
	const { vault } = d.app;
	const wrongFolder: string[] = [];
	const paths = (): string[] => vault.getAllLoadedFiles().map((f: TAbstractFile) => f.path);
	const there = (p: string) => paths().find((q) => fold(q) === fold(p));
	const inRealFolder = (p: string) => {
		const folder = parentFolder(p);
		const real = there(folder);
		if (real === undefined || real === folder) return;
		wrongFolder.push(p);
		throw new Error(`${p}: the folder on disk is ${real}`);
	};
	const { create, createFolder, rename } = vault;
	const { list } = vault.adapter;
	vault.adapter.exists = async (p: string, sensitive?: boolean) => {
		const real = there(p);
		return real !== undefined && (!sensitive || nameOf(real) === nameOf(p));
	};
	vault.adapter.list = (p: string) => list(there(p) ?? p);
	vault.create = async (p: string, text: string) => {
		if (there(p)) throw new Error("File already exists.");
		inRealFolder(p);
		return create(p, text);
	};
	vault.createFolder = async (p: string) => {
		if (there(p)) throw new Error("Folder already exists.");
		inRealFolder(p);
		return createFolder(p);
	};
	vault.rename = async (f: TAbstractFile, to: string) => {
		if (there(to) && fold(f.path) !== fold(to))
			throw new Error("Destination file already exists!");
		inRealFolder(to);
		return rename(f, to);
	};
	return { wrongFolder };
}
