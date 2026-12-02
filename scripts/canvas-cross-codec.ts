// Cross-codec check between this plugin's canvas codec (src/crdt/canvas-codec.ts)
// and the backend's port (engram: lib/engram/notes/canvas_codec.ex).
//
//   bun scripts/canvas-cross-codec.ts gen <out.json>    write TS-seeded fixtures
//   bun scripts/canvas-cross-codec.ts check <in.json>   verify backend-seeded fixtures
//
// `gen` output is committed in the backend repo
// (test/fixtures/canvas/ts_seeded.json); the backend test decodes each update
// with Yex and must project the same canvas. `check` reads the file the
// backend test writes (test/fixtures/canvas/elixir_seeded.json) and exits 1
// when the TS projection of any backend update differs from what the backend
// projected. Run on demand; not part of `bun test`.
import { readFileSync, writeFileSync } from "node:fs";
import * as Y from "yjs";
import { projectCanvas, seedCanvasInto } from "../src/crdt/canvas-codec";

const CASES: Record<string, string[]> = {
	basic: [
		JSON.stringify({
			nodes: [
				{ id: "n1", type: "text", text: "hello", x: 0, y: 0, width: 250, height: 60 },
				{
					id: "n2",
					type: "file",
					file: "Notes/ü.md",
					x: -120.5,
					y: 40,
					width: 400,
					height: 400,
				},
			],
			edges: [{ id: "e1", fromNode: "n1", fromSide: "right", toNode: "n2", toSide: "left" }],
		}),
	],
	empty_object: ["{}"],
	empty_arrays: [JSON.stringify({ nodes: [], edges: [] })],
	meta_keys: [
		JSON.stringify({
			nodes: [{ id: "a", type: "text", text: "x" }],
			edges: [],
			zFuture: { k: [1, 2.5, null, true] },
		}),
	],
	crlf: [
		'{\r\n\t"nodes": [\r\n\t\t{"id": "c1", "type": "text", "text": "line1\\r\\nline2"}\r\n\t],\r\n\t"edges": []\r\n}',
	],
	values: [
		JSON.stringify({
			nodes: [
				{
					id: "v1",
					x: 0.1,
					y: -2.5e-7,
					w: 1e21,
					big: 2 ** 60,
					none: null,
					nested: { a: { b: [1, { c: "d" }] }, e: [] },
				},
			],
			edges: [],
		}),
	],
	duplicate_ids: [
		JSON.stringify({
			nodes: [
				{ id: "d", v: 1 },
				{ id: "e", v: 2 },
				{ id: "d", v: 3 },
			],
			edges: [],
		}),
	],
	unicode: [
		JSON.stringify({
			nodes: [{ id: "ü-1", text: '日本語 😀 \u2028 tab\t quote" slash\\' }],
			edges: [],
			clé: "valeur",
		}),
	],
	// An integer literal past the double range: JSON.parse gives Infinity, which
	// projects as null.
	huge_int: [`{"nodes":[{"id":"h","big":1${"0".repeat(400)}}],"edges":[]}`],
	huge_meta: [`{"nodes":[],"edges":[],"m":1${"0".repeat(400)},"keep":"yes"}`],
	// Two saves: the second moves n1, deletes n2, adds n3 (delta on a shared lineage).
	edit_sequence: [
		JSON.stringify({
			nodes: [
				{ id: "n1", x: 0 },
				{ id: "n2", x: 1 },
			],
			edges: [],
		}),
		JSON.stringify({
			nodes: [
				{ id: "n3", x: 3 },
				{ id: "n1", x: 9 },
			],
			edges: [],
		}),
	],
};

function gen(out: string): void {
	const cases = Object.entries(CASES).map(([name, saves]) => {
		const doc = new Y.Doc();
		for (const json of saves) {
			if (!seedCanvasInto(doc, json)) throw new Error(`case ${name}: not a canvas`);
		}
		return {
			name,
			inputs: saves,
			update_b64: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64"),
			projected: projectCanvas(doc),
		};
	});
	writeFileSync(out, `${JSON.stringify({ generator: "yjs", cases }, null, 2)}\n`);
	process.stdout.write(`wrote ${cases.length} cases to ${out}\n`);
}

function check(input: string): void {
	const { cases } = JSON.parse(readFileSync(input, "utf8")) as {
		cases: { name: string; update_b64: string; projected: string }[];
	};
	let failed = 0;
	for (const c of cases) {
		const doc = new Y.Doc();
		Y.applyUpdate(doc, Buffer.from(c.update_b64, "base64"));
		const ts = JSON.parse(projectCanvas(doc));
		const ex = JSON.parse(c.projected);
		const ok = JSON.stringify(sortDeep(ts)) === JSON.stringify(sortDeep(ex));
		if (!ok) failed++;
		process.stdout.write(`${ok ? "ok  " : "FAIL"} ${c.name}\n`);
	}
	if (cases.length === 0 || failed > 0) process.exit(1);
}

function sortDeep(v: unknown): unknown {
	if (Array.isArray(v)) return v.map(sortDeep);
	if (v !== null && typeof v === "object") {
		const rec = v as Record<string, unknown>;
		return Object.fromEntries(
			Object.keys(rec)
				.sort()
				.map((k) => [k, sortDeep(rec[k])]),
		);
	}
	return v;
}

const [mode, file] = process.argv.slice(2);
if (mode === "gen" && file) gen(file);
else if (mode === "check" && file) check(file);
else {
	process.stderr.write("usage: bun scripts/canvas-cross-codec.ts gen|check <file>\n");
	process.exit(2);
}
