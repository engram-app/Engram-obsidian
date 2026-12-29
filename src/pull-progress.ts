import type { SyncProgress } from "./types";

/** One FILE-unit tick of a replay: a live row written to disk, or, with
 *  `checked`, one that was already current here (nothing downloaded). */
export type FileTick = (path: string, checked?: boolean) => void;

/** FILE-unit "pulling" progress for the sync UI, one emitter per pull.
 *  `current` counts files written to disk, the plan's unit and the one the
 *  recap reports. `checked` counts live files found already current here
 *  (nothing downloaded), so a pull over a matching vault visibly moves
 *  without the download count claiming files it never fetched. */
export function pullProgress(emit: (p: SyncProgress) => void): FileTick {
	let pulled = 0;
	let checked = 0;
	return (path, isChecked) => {
		if (isChecked) checked += 1;
		else pulled += 1;
		emit({
			phase: "pulling",
			current: pulled,
			total: 0,
			failed: 0,
			currentPath: path,
			...(checked > 0 ? { checked } : {}),
		});
	};
}
