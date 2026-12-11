/**
 * Tell the user about files a past sync bug imported from OUTSIDE the vault.
 *
 * Plugin <=1.41.4 on Obsidian 1.14+ synced a file opened from outside the
 * vault (path `file:/Users/a/x.md`); the server turned `:` into `/`, so it
 * came back as the vault file `file/Users/a/x.md`, and sometimes the rename
 * follower MOVED the user's original there. vault-path.ts stops new imports;
 * this finds the ones already on disk so the user learns where they went.
 *
 * Read only by design: nothing here moves, deletes, renames or uploads. The
 * files may be the user's only copy, and only they know where each belongs.
 *
 * Narrow on purpose: a top `file/` folder is not enough
 * (a user may own a `file/` folder), its next segment must also look like an
 * absolute filesystem root (`Users`, `home`, a drive letter, ...).
 */
import { t, type UIText } from "./i18n";
import type { FILE_URL_SCHEMES } from "./vault-path";

/** The slice of Obsidian's TFolder/TFile this needs: folders have children. */
export interface VaultNode {
	path: string;
	children?: VaultNode[];
}

export interface OutsideImport {
	/** Where the file sits in the vault now, e.g. `file/Users/a/x.md`. */
	vaultPath: string;
	/** Where it most likely came from, e.g. `/Users/a/x.md` or `C:/x.md`. */
	originalPath: string;
}

/** Only `file:///` has no host, so only it puts an absolute root right after
 *  the scheme. The other FILE_URL_SCHEMES always carry one (`app://host/`,
 *  `capacitor://localhost/`, `content://authority/`), while `content/home/`
 *  (Hugo), `app/storage/` and `content/A/` are ordinary vault folders. */
const IMPORT_SCHEME: (typeof FILE_URL_SCHEMES)[number] = "file";
/** First segments of an absolute path on macOS, Linux and Android. */
const ABSOLUTE_ROOTS: ReadonlySet<string> = new Set([
	"Users",
	"home",
	"tmp",
	"private",
	"Volumes",
	"var",
	"mnt",
	"media",
	"opt",
	"root",
	"storage",
	"sdcard",
]);
const DRIVE = /^[A-Za-z]$/;

function lastSegment(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/** Every file under a scheme folder whose next segment is an absolute root.
 *  Walks only those subtrees, so cost scales with the affected files, not
 *  the vault. Sorted by vault path. */
export function findOutsideVaultImports(root: VaultNode): OutsideImport[] {
	const found: OutsideImport[] = [];
	for (const top of root.children ?? []) {
		if (!top.children || top.path.toLowerCase() !== IMPORT_SCHEME) continue;
		for (const second of top.children) {
			const seg = lastSegment(second.path);
			if (!second.children) continue;
			const drive = DRIVE.test(seg);
			if (!drive && !ABSOLUTE_ROOTS.has(seg)) continue;
			const stack = [second];
			while (stack.length > 0) {
				const node = stack.pop()!;
				if (node.children) {
					stack.push(...node.children);
					continue;
				}
				const rest = node.path.slice(top.path.length + 1);
				const originalPath = drive ? `${seg}:${rest.slice(seg.length)}` : `/${rest}`;
				found.push({ vaultPath: node.path, originalPath });
			}
		}
	}
	return found.sort((a, b) => a.vaultPath.localeCompare(b.vaultPath));
}

/**
 * Show the notice when there are more matches than last shown, so it fires
 * once per vault and once more if another device syncs more in. A lower count
 * (the user moved some back) is saved silently, so later arrivals still count.
 */
export async function announceOutsideVaultImports(deps: {
	root: VaultNode;
	shownCount: number | undefined;
	show: (found: OutsideImport[]) => void;
	save: (count: number) => Promise<void>;
}): Promise<void> {
	const found = findOutsideVaultImports(deps.root);
	const shown = deps.shownCount ?? 0;
	if (found.length === shown) return;
	if (found.length > shown) deps.show(found);
	await deps.save(found.length);
}

/** How many original paths the notice lists before relying on the count. */
export const NOTICE_EXAMPLES = 3;

/** All copy for this notice and its Sync Center card, in one place. */
export function outsideImportsCopy(found: OutsideImport[]): {
	headline: UIText;
	guidance: UIText;
	cameFrom: UIText;
	title: UIText;
} {
	const folders = [...new Set(found.map((f) => `"${f.vaultPath.split("/")[0]}/"`))].join(", ");
	return {
		headline: t(
			"Engram found {count} files that were imported from outside your vault into the {folders} folder by a sync bug, now fixed.",
			{ count: found.length, folders },
		),
		guidance: t(
			"Some may be originals that were moved there. Open the folder to check them and move any back where they belong. Engram will not change them.",
		),
		cameFrom: t("They came from:"),
		title: t("Imported from outside your vault"),
	};
}

/** The sticky notice body: headline, guidance, then a few original paths. */
export function outsideImportsNoticeFragment(found: OutsideImport[]): DocumentFragment {
	const copy = outsideImportsCopy(found);
	const frag = createFragment();
	frag.appendText(`${copy.headline} ${copy.guidance}`);
	frag.createEl("br");
	frag.appendText(copy.cameFrom);
	for (const f of found.slice(0, NOTICE_EXAMPLES)) {
		frag.createEl("br");
		frag.createEl("code", { text: f.originalPath });
	}
	if (found.length > NOTICE_EXAMPLES) {
		frag.createEl("br");
		frag.appendText("…");
	}
	return frag;
}
