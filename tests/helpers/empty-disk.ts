/** A vault adapter that lists nothing Obsidian does not already index: the
 *  engine asks it before it trashes a folder that looks empty. */
export const emptyDisk = {
	list: async (_path: string) => ({ files: [] as string[], folders: [] as string[] }),
};
