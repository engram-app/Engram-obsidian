// What an open editor may still show of properties that writes to its file
// changed. Such a value in a save is not what the user typed: sent as an edit, it
// would undo another device's change (#888, #924). Pure.
import { type PropertyValues, readValues } from "./readable-properties";

/** One property: its names, and the values the editor may show (undefined: none). */
interface Old {
	names: Set<string>;
	values: Set<string | undefined>;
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
			const known = this.old.get(key) ?? { names: new Set(), values: new Set() };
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

	/** The user starts to type over `block`, and the file has `file`: a property with
	 *  one value in both was shown. `shows` cannot be asked: half-typed text says
	 *  nothing about what was seen. */
	typedOver(block: () => string, file: string): void {
		if (this.old.size === 0) return;
		const [a, b] = [readValues(block()), readValues(file)];
		if (!a || !b) return;
		for (const key of this.old.keys())
			if (canTell(a, key) && canTell(b, key) && a.values.get(key) === b.values.get(key))
				this.old.delete(key);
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

/** Can the value of `key`, or that there is none, be told from the block? */
function canTell(block: PropertyValues, key: string): boolean {
	return block.values.has(key) || !(block.unread.has(key) || block.unnamed);
}
