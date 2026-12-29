/**
 * Engram#2480 repro, mechanism A (Obsidian undo). RED on main by design.
 *
 * An MCP `edit_note` lands on the server, reaches this device as a CRDT update,
 * and live-binding paints it into the open editor. The paint carries only
 * ySyncAnnotation (no `Transaction.addToHistory.of(false)`), so CM6 history
 * records it. The user then presses Ctrl+Z: CM6 dispatches the inverse with no
 * ySyncAnnotation, `update()` forwards it to the Y.Text as a local edit, and the
 * outbound update reverts the MCP section on the server.
 *
 * The editor is a minimal EditorView stand-in over a REAL CM6 EditorState with
 * the stock `history()` extension (what Obsidian's editor runs), so undo is the
 * real `@codemirror/commands` undo. live-binding.ts is the real code under test.
 */
import { afterEach, expect, test } from "bun:test";
import * as Y from "yjs";
import { setLiveBindingCoordinator } from "../src/crdt/live/live-binding";
import { stateEditor, useCoordinator } from "./helpers/state-editor";

const PATH = "Notes/Plan.md";
const ID = "id-plan";
const OLD = "# Note\n\n## Plan\nold section\n\n## Other\nkeep me\n";
const NEW = "# Note\n\n## Plan\nnew section from MCP\n\n## Other\nkeep me\n";

afterEach(() => setLiveBindingCoordinator(null));

test("repro 2480 A: Ctrl+Z after a remote MCP edit must not revert it on the server", async () => {
	// Server and device share one lineage holding OLD.
	const server = new Y.Doc();
	server.getText("content").insert(0, OLD);
	const local = new Y.Doc();
	Y.applyUpdate(local, Y.encodeStateAsUpdate(server));
	const text = local.getText("content");

	useCoordinator(text, { resolveId: () => ID });
	const ed = stateEditor({ path: PATH, doc: OLD, history: true });
	const binding = ed.start();
	await new Promise((r) => setTimeout(r, 5)); // ready -> reconcile noop -> live

	// Outbound wire: what the provider would send for binding-origin edits.
	const outbound: Uint8Array[] = [];
	local.on("update", (u: Uint8Array, origin: unknown) => {
		if (origin === binding) outbound.push(u);
	});

	// MCP edit_note replace_section commits on the server; the room/fanout
	// delivers the delta to this device (remote origin, not the binding).
	const st = server.getText("content");
	const at = OLD.indexOf("old section");
	server.transact(() => {
		st.delete(at, "old section".length);
		st.insert(at, "new section from MCP");
	});
	Y.applyUpdate(local, Y.encodeStateAsUpdate(server, Y.encodeStateVector(local)), "provider");
	expect(ed.shown()).toBe(NEW); // painted into the editor

	// User presses Ctrl+Z (Obsidian's undo is CM6 history undo).
	ed.undo();

	// Ship whatever the binding forwarded to the server.
	for (const u of outbound) Y.applyUpdate(server, u, "client");
	const serverText = server.getText("content").toJSON();
	expect(
		serverText,
		`undo reverted the MCP section on the server (outbound updates: ${outbound.length}); server now holds "${serverText.includes("old section") ? "old section" : "?"}"`,
	).toBe(NEW);
	binding.destroy();
});

test("2480 A edge: the user's own edit stays undoable, and its undo keeps the remote edit", async () => {
	const server = new Y.Doc();
	server.getText("content").insert(0, OLD);
	const local = new Y.Doc();
	Y.applyUpdate(local, Y.encodeStateAsUpdate(server));
	const text = local.getText("content");
	useCoordinator(text, { resolveId: () => ID });
	const ed = stateEditor({ path: PATH, doc: OLD, history: true });
	const binding = ed.start();
	await new Promise((r) => setTimeout(r, 5));

	// The user types at the top, then the MCP edit lands below it.
	ed.dispatch({ changes: { from: 0, insert: "typed\n" } });
	const st = server.getText("content");
	Y.applyUpdate(server, Y.encodeStateAsUpdate(local, Y.encodeStateVector(server)));
	const at = st.toJSON().indexOf("old section");
	server.transact(() => {
		st.delete(at, "old section".length);
		st.insert(at, "new section from MCP");
	});
	Y.applyUpdate(local, Y.encodeStateAsUpdate(server, Y.encodeStateVector(local)), "provider");
	expect(ed.shown()).toBe(`typed\n${NEW}`);

	// Undo removes only the user's line; the remote section survives in both.
	ed.undo();
	expect(ed.shown()).toBe(NEW);
	expect(text.toJSON()).toBe(NEW);
	binding.destroy();
});
