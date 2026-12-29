// What an open editor may still show of properties that writes to its file
// changed. Such a value in a save is not what the user typed: sent as an edit, it
// would undo another device's change (#888, #924). Pure.
import { type ShownProperty, sameShown } from "./frontmatter-codec";
import { type PropertyValues, readValues } from "./readable-properties";

/** One property: its names, and the values the editor may show (undefined: none).
 *  No values: it shows what the user typed, who has not seen the note's value. */
interface Old {
	names: Set<string>;
	values: Set<string | undefined>;
	/** The user typed since the last write of it, or the last text the editor took. */
	typed: boolean;
}

const NONE: ReadonlySet<string> = new Set();

export class OverwrittenProperties {
	private readonly old = new Map<string, Old>();

	/** A write is putting block `to` over `from` in the file. */
	wrote(from: string, to: string): void {
		const [a, b] = [readValues(from), readValues(to)];
		if (!a || !b) return;
		for (const key of new Set([...a.values.keys(), ...b.values.keys(), ...b.unread])) {
			const value = a.values.get(key);
			if (!canTell(a, key) || (canTell(b, key) && value === b.values.get(key))) continue;
			const known = this.old.get(key) ?? {
				names: new Set(),
				values: new Set(),
				typed: false,
			};
			known.typed = false;
			for (const name of [key, a.spellings[key], b.spellings[key]])
				if (name !== undefined) known.names.add(name);
			known.values.add(value);
			this.old.set(key, known);
		}
	}

	/** The editor has `block` now, so of each property only that value counts. */
	shows(block: string): void {
		const now = this.old.size === 0 ? null : readValues(block);
		if (!now) return;
		for (const [key, { values }] of this.old) {
			if (canTell(now, key)) {
				const value = now.values.get(key);
				const isOld = values.has(value);
				values.clear();
				if (isOld) values.add(value);
			} else if (now.unread.has(key)) values.delete(undefined); // it has the line
			if (values.size === 0) this.old.delete(key);
		}
	}

	/** The editor went from `before` to `block`, and not by typing: Obsidian loaded
	 *  the file, or merged it into unsaved typing. `note`: what the note has. A value
	 *  that is neither old nor the note's was typed, so the note's is still not seen.
	 *  True when this took away a typed value that the note does not have. */
	took(before: string | null, block: string, note: ReadonlyMap<string, ShownProperty>): boolean {
		if (this.old.size === 0) return false;
		const [a, b] = [before === null ? null : readValues(before), readValues(block)];
		if (!b) return false;
		let lost = false;
		const unseen = new Map<string, Old>();
		for (const [key, old] of this.old) {
			const value = b.values.get(key);
			const inNote = note.get(key);
			if (a?.values.has(key) && !old.values.has(a.values.get(key))) {
				const typed = shown(a.values.get(key));
				lost ||= !sameShown(typed, shown(value)) && !sameShown(typed, inNote);
			} else if (a?.unread.has(key)) lost ||= !b.unread.has(key);
			const seen = canTell(b, key) ? sameShown(shown(value), inNote) : inNote?.raw;
			if (!seen) unseen.set(key, old);
			old.typed = false;
		}
		this.shows(block);
		for (const [key, old] of unseen) this.old.set(key, old);
		return lost;
	}

	/** The user types over `block`, and the file has `file`: at the first key after a
	 *  write, a property with one value in both was shown. After it the text says
	 *  nothing about what was seen: half of a new value can be the file's (`1` of
	 *  `10`). */
	typedOver(block: () => string, file: string): void {
		const fresh = [...this.old].filter(([, { typed }]) => !typed);
		if (fresh.length === 0) return;
		const [a, b] = [readValues(block()), readValues(file)];
		for (const [key, old] of fresh) {
			old.typed = true;
			if (!a || !b || !canTell(a, key) || !canTell(b, key)) continue;
			if (a.values.get(key) === b.values.get(key)) this.old.delete(key);
		}
	}

	/** The names of the properties the editor may show an old value of. */
	names(): string[] {
		return [...this.old.values()].flatMap(({ names }) => [...names]);
	}

	/** The names of the properties that `block` has as they were before a write. */
	staleIn(block: string): ReadonlySet<string> {
		const now = this.old.size === 0 ? null : readValues(block);
		if (!now) return NONE;
		const stale = new Set<string>();
		for (const [key, { names, values }] of this.old)
			if (canTell(now, key) && values.has(now.values.get(key)))
				for (const name of names) stale.add(name);
		return stale;
	}

	/** Nothing is open on the file: the next editor starts from what it has. */
	clear(): void {
		this.old.clear();
	}
}

const shown = (text: string | undefined): ShownProperty | undefined =>
	text === undefined ? undefined : { raw: false, text };

/** Can the value of `key`, or that there is none, be told from the block? */
function canTell(block: PropertyValues, key: string): boolean {
	return block.values.has(key) || !(block.unread.has(key) || block.unnamed);
}
