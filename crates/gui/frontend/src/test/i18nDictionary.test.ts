import { describe, it, expect } from "vitest";
import { dictionaries, translate } from "../I18nContext";

type Language = "zh" | "en";

const LANGS: Language[] = ["zh", "en"];

/** 提取文案中的 `{placeholder}` 占位符集合。 */
const placeholdersOf = (value: string): string[] =>
	[...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** 中日韩统一表意文字与全角标点区间。 */
const CJK_PATTERN = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

describe("i18n 词典对齐", () => {
	it("zh / en 词典的 key 集合完全一致", () => {
		const zhKeys = Object.keys(dictionaries.zh).sort();
		const enKeys = Object.keys(dictionaries.en).sort();

		expect(enKeys.filter((k) => !dictionaries.zh[k])).toEqual([]);
		expect(zhKeys.filter((k) => !dictionaries.en[k])).toEqual([]);
		expect(zhKeys.length).toBe(enKeys.length);
	});

	it("所有文案都非空", () => {
		for (const lang of LANGS) {
			for (const [key, value] of Object.entries(dictionaries[lang])) {
				expect(value, `${lang}.${key} 不应为空`).not.toBe("");
				expect(value.trim(), `${lang}.${key} 不应只有空白`).not.toBe("");
			}
		}
	});

	it("同一 key 的 zh / en 占位符集合一致", () => {
		for (const key of Object.keys(dictionaries.zh)) {
			const zh = placeholdersOf(dictionaries.zh[key]);
			const en = placeholdersOf(dictionaries.en[key]);
			expect(en, `${key} 占位符不一致`).toEqual(zh);
		}
	});

	it("英文文案不残留中日韩字符", () => {
		for (const [key, value] of Object.entries(dictionaries.en)) {
			expect(CJK_PATTERN.test(value), `en.${key} 残留中文: ${value}`).toBe(false);
		}
	});

	it("translate 命中对应语言并完成占位符替换", () => {
		expect(translate("zh", "nav.cliTools")).toBe(dictionaries.zh["nav.cliTools"]);
		expect(translate("en", "nav.cliTools")).toBe(dictionaries.en["nav.cliTools"]);
	});

	it("translate 遇到缺失 key 时回退到 key 本身", () => {
		expect(translate("en", "definitely.missing.key")).toBe("definitely.missing.key");
	});
});
