/**
 * Cold-start reconcile walks getMarkdownFiles() and resolve-or-mints an id
 * for each. getOrMint throws on a non-vault path, so one such path in that
 * list would abort the loop and skip every later note's reconcile. The list
 * the loop walks must already exclude them.
 */
import { describe, expect, mock, test } from "bun:test";
import { TFile } from "obsidian";
import EngramSyncPlugin from "../src/main";

function coldReconcileFiles(fakeThis: unknown): TFile[] {
	return (
		EngramSyncPlugin.prototype as unknown as { coldReconcileFiles: () => TFile[] }
	).coldReconcileFiles.call(fakeThis as never);
}

describe("coldReconcileFiles", () => {
	test("skips files whose path is not in the vault", () => {
		const files = [new TFile("a.md"), new TFile("file:/Users/a/n.md"), new TFile("b/c.md")];
		const fakeThis = { app: { vault: { getMarkdownFiles: mock().mockReturnValue(files) } } };
		expect(coldReconcileFiles(fakeThis).map((f) => f.path)).toEqual(["a.md", "b/c.md"]);
	});
});
