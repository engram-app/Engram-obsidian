/** Obsidian's vault-scoped `app.loadLocalStorage` / `saveLocalStorage`. Values
 *  go through JSON like the real one, and null removes the key. */
export function makeLocalStorage() {
	const store = new Map<string, string>();
	return {
		loadLocalStorage: (key: string): unknown => JSON.parse(store.get(key) ?? "null"),
		saveLocalStorage: (key: string, value: unknown): void => {
			if (value === null) store.delete(key);
			else store.set(key, JSON.stringify(value));
		},
	};
}
