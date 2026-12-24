import { expect, test } from "bun:test";
import * as Y from "yjs";
import { EarlyEdits } from "../../src/crdt/early-edits";

/** This device's doc and the other's, both at "one two three", and the check. */
function pair() {
	const [doc, other] = [new Y.Doc(), new Y.Doc()];
	doc.getText("content").insert(0, "one\ntwo\nthree\n");
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
	const early = new EarlyEdits();
	early.start("n", doc);
	doc.on("update", (u: Uint8Array, origin: unknown) =>
		early.add("n", u, origin === "remote" ? "theirs" : "ours"),
	);
	const body = (d: Y.Doc) => d.getText("content");
	const put = (d: Y.Doc, before: string, text: string) =>
		body(d).insert(body(d).toString().indexOf(before), text);
	const swap = (d: Y.Doc, old: string, text: string) => {
		const at = body(d).toString().indexOf(old);
		body(d).delete(at, old.length);
		body(d).insert(at, text);
	};
	/** Send `from`'s news to `to`. */
	const send = (from: Y.Doc, to: Y.Doc) =>
		Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), "remote");
	return { doc, other, early, swap, put, send, text: () => body(doc).toString() };
}

test("a change the other device made in our edit is no mix", () => {
	const { doc, other, early, swap, put, send, text } = pair();
	swap(other, "two", "THEIRS");
	swap(doc, "one", "MINE");
	send(doc, other);
	put(other, "INE", "X");
	send(other, doc);
	expect(text()).toBe("MXINE\nTHEIRS\nthree\n");
	expect(early.mixed("n", doc)).toBeNull();
});

test("typed in their text after the first part, then a second part: no mix", () => {
	const { doc, other, early, swap, put, send, text } = pair();
	swap(doc, "one", "MINE");
	swap(other, "two", "THEIRS");
	send(other, doc);
	expect(early.mixed("n", doc)).toBeNull();
	put(doc, "EIRS", "x");
	swap(other, "three", "FOUR");
	send(other, doc);
	expect(text()).toBe("MINE\nTHxEIRS\nFOUR\n");
	expect(early.mixed("n", doc)).toBeNull();
});

test("a note with no early edit is not checked", () => {
	const { doc, other, early, put, send } = pair();
	early.drop("n");
	put(other, "two", "THEIRS ");
	send(other, doc);
	expect(early.mixed("n", doc)).toBeNull();
});
