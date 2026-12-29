/** How many times `part` is in `text`, not counting overlaps. */
export const times = (text: string, part: string) => text.split(part).length - 1;
