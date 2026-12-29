import type { Vault } from "obsidian";
import { devLog } from "./dev-log";
import { errMsg } from "./error-util";
import { withAncestors } from "./folder-ops";

/** On macOS and Windows `Notes/Idea.md` and `notes/idea.md` are one file; on the
 *  server they are two notes (#764). True when `path`, or a folder above it, is
 *  on the disk under a name that differs only in case, so nothing can be made
 *  there. Obsidian's index has exact names only, and `exists` ignores case unless
 *  asked not to, and then it compares only the last part: hence each part in turn.
 *  Never true on a disk that tells the names apart. Asked only once a create or
 *  a rename was refused, so a sync pays nothing for it. False when the disk cannot
 *  say: the refusal then stands as it was. */
export async function hasCaseTwin(vault: Vault, path: string): Promise<boolean> {
	const parts = withAncestors(path).reverse();
	const missing = parts.find((part) => !vault.getAbstractFileByPath(part));
	if (missing === undefined) return false;
	try {
		const { adapter } = vault;
		return (await adapter.exists(missing)) && !(await adapter.exists(missing, true));
	} catch (e) {
		devLog().log("pull", `case check failed: ${errMsg(e)}`);
		return false;
	}
}

/** Are these one name on a disk that ignores case? */
export function sameIgnoringCase(a: string, b: string): boolean {
	const fold = (path: string) => path.normalize("NFC").toLowerCase();
	return fold(a) === fold(b);
}

/** A folder cannot be made: it is there under another case (`hasCaseTwin`). */
export class CaseTwinError extends Error {
	constructor() {
		super("the folder is there under a name that differs only in case");
		this.name = "CaseTwinError";
	}
}
