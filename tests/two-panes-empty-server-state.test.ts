import { expect, setDefaultTimeout, test } from "bun:test";
import * as Y from "yjs";
import { openEditors } from "./helpers/open-editor";
import { device, PATH, tick } from "./helpers/room-device";
import { waitFor } from "./helpers/wait-for";

setDefaultTimeout(30_000);

/** The server has the note's row but no CRDT state: the first pane's seed ends the
 *  second one's wait, in the middle of the gate calling both. */
async function twoPanes(type: (a: any, b: any) => void) {
	const server = new Y.Doc();
	const peer = { id: `two-panes-${Math.random()}`, server };
	const d: any = await device("one\ntwo\n", { discovered: true, peer });
	const editors = openEditors(d);
	const [a, b] = [editors.open(PATH), editors.open(PATH)];
	type(a, b);
	d.connect(true);
	d.reg.enroll(d.id, "test");
	await waitFor(() => a.isLive() && b.isLive(), "live", 5000);
	await tick(100);
	return { d, a, b, server, editors };
}

test("a remote edit is painted once in each pane", async () => {
	const { d, a, b, server, editors } = await twoPanes(() => {});
	server.getText("content").insert(0, "R");
	await d.reg.applyRemoteUpdate(d.id, Y.encodeStateAsUpdate(server));
	expect([a.text(), b.text()]).toEqual(["Rone\ntwo\n", "Rone\ntwo\n"]);
	editors.end();
});

test("text typed in both panes before they are live is kept", async () => {
	const { d, editors } = await twoPanes((a, b) => {
		a.type(a.text().length, "AAA\n");
		b.type(0, "BBB\n");
	});
	expect(d.text()).toBe("BBB\none\ntwo\nAAA\n");
	editors.end();
});
