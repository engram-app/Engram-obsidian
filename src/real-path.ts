import { FileSystemAdapter, Platform, type Vault } from "obsidian";
import { parentFolder } from "./folder-ops";

type NodeFs = Pick<typeof import("node:fs"), "realpathSync">;
type NodePath = Pick<typeof import("node:path"), "join" | "relative" | "isAbsolute" | "sep">;

const isGone = (e: unknown): boolean =>
	["ENOENT", "ENOTDIR"].includes((e as { code?: string }).code ?? "");

/** Where a vault path really is. A folder in the vault can be a link to one
 *  outside it, and a file in there is the user's own, in use by who knows what:
 *  a delete or rename from another device must not touch it (#763). `isVaultPath`
 *  is the same rule for the path's text. Only a desktop has links to follow: on
 *  mobile nothing is outside, and Node is never loaded. */
export class RealPaths {
	private node: { fs: NodeFs; path: NodePath } | null = null;

	constructor(private readonly vault: Vault) {}

	private base(): string | null {
		const adapter = this.vault.adapter;
		return Platform.isDesktop && adapter instanceof FileSystemAdapter
			? adapter.getBasePath()
			: null;
	}

	/** Await before the first question, and only while this is not null: the answers
	 *  are synchronous, so that nothing gets in between one and the disk call. */
	loading(): Promise<void> | null {
		return this.node || this.base() === null ? null : this.load();
	}

	private async load(): Promise<void> {
		if (Platform.isDesktop) {
			const [fs, path] = await Promise.all([import("node:fs"), import("node:path")]);
			this.node = { fs, path };
		}
	}

	/** Would trashing `path` take something from outside the vault? A link counts:
	 *  what the user sees go is the file it leads to. */
	isOutside(path: string): boolean {
		const base = this.base();
		if (base === null) return false;
		if (!this.node) throw new Error("real paths are not loaded");
		const { fs, path: p } = this.node;
		const at = p.join(base, path);
		const leaves = (real: (path: string) => string): boolean => {
			const rel = p.relative(real(base), real(at));
			return rel === ".." || rel.startsWith(`..${p.sep}`) || p.isAbsolute(rel);
		};
		try {
			try {
				return leaves(fs.realpathSync.native);
			} catch (e) {
				if (isGone(e)) return false;
				// The system call fails on some virtual drives. Node's own walk does
				// without it, for both paths: the two can spell a drive differently.
				return leaves(fs.realpathSync);
			}
		} catch (e) {
			// Gone: nothing there to protect. Any other failure stops the caller.
			if (isGone(e)) return false;
			throw e;
		}
	}

	/** Would renaming `path` move something outside the vault? Renaming a link moves
	 *  only the link, so the folder it is in decides. */
	isInOutsideFolder(path: string): boolean {
		return this.isOutside(parentFolder(path));
	}
}
