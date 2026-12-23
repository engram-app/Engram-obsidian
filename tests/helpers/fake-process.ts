/** `vault.process` as Obsidian does it, over a fake vault's own `cachedRead` and
 *  `modify`: the callback sees the file's text, and only a change is written. */
export const fakeProcess =
	(vault: () => { cachedRead: any; modify: any }) =>
	async (file: any, fn: (now: string) => string): Promise<string> => {
		const now = (await vault().cachedRead(file)) ?? "";
		const next = fn(now);
		if (next !== now) await vault().modify(file, next);
		return next;
	};
