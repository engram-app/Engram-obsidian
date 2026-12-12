/**
 * A Chinese counter (个 / 個) counts a number. When it follows a Latin word, the
 * model put a name where the number belongs: zh and zh-TW once rendered the
 * outside-vault notice as "发现 Engram 个文件 ... 共 {count} 个文件" ("found Engram
 * files ... {count} files in total"), so the headline read as nonsense.
 */
import { describe, expect, test } from "bun:test";
import type { Dict } from "../src/i18n";
import zh from "../src/i18n/locale/zh";
import zhTW from "../src/i18n/locale/zh-TW";

const COUNTER_AFTER_LATIN = /[A-Za-z]\s*[个個]/u;

function forms(value: Dict[string]): string[] {
	return typeof value === "string"
		? [value]
		: Object.values(value).filter((v) => v !== undefined);
}

describe("CJK counters follow a number", () => {
	test.each([
		["zh", zh],
		["zh-TW", zhTW],
	] as const)("%s has no counter after a Latin word", (_code, catalog) => {
		const bad = Object.entries(catalog).filter(([, v]) =>
			forms(v).some((s) => COUNTER_AFTER_LATIN.test(s)),
		);
		expect(bad).toEqual([]);
	});
});
