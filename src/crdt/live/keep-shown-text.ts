/** Tries before a text that keeps changing is left for later. */
export const HELD_TEXT_ROUNDS = 5;
const RETRY_MS = 3000;
const RETRY_MAX_MS = 60_000;

/** The conflict copy written for one waiting editor, and the text it was given.
 *  It is that editor's draft: what the user takes out again goes from it too.
 *  Any other copy only ever takes more text. */
export interface OwnCopy {
	path: string | null;
	text: string;
}

export interface WaitingEditor {
	/** Its full text; null once it shows something else or is closed. */
	read(): string | null;
	/** Does the note hold that text already? */
	same(shown: string): boolean;
	/** Write it to a copy; false when that failed. */
	keep(shown: string): Promise<boolean>;
	/** Take the note's text and go live. */
	show(shown: string): void;
}

/** THE way an editor's text makes room for the note's: into a copy first, again
 *  when it changed meanwhile, then `show` with no await in between. Returns the
 *  text it had. Else it still waits (`failed`, `typing`) or is gone. */
export async function keepShownText(
	editor: WaitingEditor,
): Promise<{ shown: string } | "gone" | "failed" | "typing"> {
	for (let round = 0; round < HELD_TEXT_ROUNDS; round++) {
		const shown = editor.read();
		if (shown === null) return "gone";
		if (!editor.same(shown)) {
			if (!(await editor.keep(shown))) return "failed";
			if (editor.read() !== shown) continue;
		}
		editor.show(shown);
		return { shown };
	}
	return "typing";
}

/** Run `attempt` until it says true: after 3 s, then ever later up to a minute.
 *  "soon": not a failure, so the wait starts at 3 s again. Returns the stop. */
export function retryUntilKept(attempt: () => Promise<boolean | "soon">): () => void {
	let stopped = false;
	let timer: number | null = null;
	const run = async (wait: number) => {
		const done = await attempt().catch(() => false);
		if (stopped || done === true) return;
		const now = done === "soon" ? RETRY_MS : wait;
		timer = window.setTimeout(() => void run(Math.min(now * 2, RETRY_MAX_MS)), now);
	};
	void run(RETRY_MS);
	return () => {
		stopped = true;
		if (timer !== null) window.clearTimeout(timer);
	};
}
