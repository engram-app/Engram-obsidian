/** Deletes the browser's note stores whose name starts with `prefix`, as the
 *  browser does when it evicts them. A store still held open does not hang it. */
export async function deleteDocStores(prefix = ""): Promise<void> {
	for (const { name } of await indexedDB.databases()) {
		if (!name?.startsWith(prefix)) continue;
		await new Promise<void>((resolve) => {
			const req = indexedDB.deleteDatabase(name);
			req.onsuccess = req.onerror = req.onblocked = () => resolve();
		});
	}
}
