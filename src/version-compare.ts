/** True when `latest` is a strictly higher version than `current`.
 *  ponytail: numeric dot-triple only (our tags are clean, e.g. 1.12.17).
 *  If we ever ship pre-release suffixes (1.13.0-beta.1), swap in a semver lib. */
export function isNewerVersion(latest: string, current: string): boolean {
	const a = latest.split(".").map((n) => Number.parseInt(n, 10) || 0);
	const b = current.split(".").map((n) => Number.parseInt(n, 10) || 0);
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? 0) - (b[i] ?? 0);
		if (diff !== 0) return diff > 0;
	}
	return false;
}
