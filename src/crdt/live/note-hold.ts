import type * as Y from "yjs";

/** One editor of a note, as the others see it. */
export interface Pane {
	/** Live: stop sending and painting. */
	standBack(): void;
	/** It stood by, and nothing is in its way any more. */
	resume(): void;
}

/** The editors open on one doc, and those of them that wait for the copy of their
 *  text. Panes share one file: while one waits, no other may be live. A live one
 *  would save the doc's text over the waiting one's, or take that text from the
 *  file and send it as an edit (#895). */
export class NoteHold {
	private static readonly holds = new WeakMap<Y.Text, NoteHold>();
	private readonly panes = new Set<Pane>();
	private readonly waiting = new Set<Pane>();

	static of(text: Y.Text): NoteHold {
		const known = NoteHold.holds.get(text);
		if (known) return known;
		const hold = new NoteHold();
		NoteHold.holds.set(text, hold);
		return hold;
	}

	get held(): boolean {
		return this.waiting.size > 0;
	}

	join(pane: Pane): void {
		this.panes.add(pane);
	}

	leave(pane: Pane): void {
		this.panes.delete(pane);
		this.done(pane);
	}

	wait(pane: Pane): void {
		this.waiting.add(pane);
		for (const other of this.panes) if (other !== pane) other.standBack();
	}

	/** Its text is in the copy, or it is gone. */
	done(pane: Pane): void {
		if (!this.waiting.delete(pane) || this.held) return;
		for (const other of [...this.panes]) if (other !== pane) other.resume();
	}
}
