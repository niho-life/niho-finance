import { describe, expect, it } from "vitest";
import {
  CHART_TEMPLATE,
  INITIAL_CHART_TEMPLATE,
  LEGACY_SEGMENTS,
  LEGACY_CHART_TEMPLATE,
  standardAccountChoices,
  findTemplateAccount,
  isTaxCategoryCode,
  SEGMENT_CODES,
  STANDARD_SEGMENTS,
} from "../src";

const KIND_BY_PREFIX = {
  "1": "asset",
  "2": "liability",
  "3": "equity",
  "4": "revenue",
  "5": "expense",
  "8": "expense",
  "9": "internal",
} as const;

describe("standard chart of accounts", () => {
  it("初期化は Stripe 残高を除く標準科目を作る", () => {
    expect(INITIAL_CHART_TEMPLATE).toHaveLength(CHART_TEMPLATE.length - 1);
    expect(INITIAL_CHART_TEMPLATE.some(({ code }) => code === "1150")).toBe(false);
  });

  it("has unique 4-digit codes in ascending order", () => {
    const codes = CHART_TEMPLATE.map((account) => account.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^\d{4}$/);
    expect([...codes].sort()).toEqual(codes);
  });

  it("reports both types of conflict and omits identical accounts", () => {
    const choices = standardAccountChoices([
      { code: "1270", name: "在庫" },
      { code: "1290", name: "貯蔵品" },
      { code: "1490", name: "建物" },
    ]);
    expect(choices.find((row) => row.code === "1270")?.conflict).toBe(
      "コード 1270 は「在庫」で使っています",
    );
    expect(choices.find((row) => row.code === "1280")?.conflict).toBe(
      "「貯蔵品」はコード 1290 にあります",
    );
    expect(choices.some((row) => row.code === "1490")).toBe(false);
  });

  it("derives the kind from the code prefix", () => {
    for (const account of CHART_TEMPLATE) {
      const prefix = account.code[0] as keyof typeof KIND_BY_PREFIX;
      expect(account.kind, account.code).toBe(KIND_BY_PREFIX[prefix]);
    }
  });

  it("uses known tax categories and segments", () => {
    for (const account of CHART_TEMPLATE) {
      expect(isTaxCategoryCode(account.defaultTaxCategoryCode), account.code).toBe(true);
      if (account.defaultSegmentCode) expect(SEGMENT_CODES).toContain(account.defaultSegmentCode);
    }
    expect(LEGACY_SEGMENTS.map((segment) => segment.code)).toEqual([...SEGMENT_CODES]);
    expect(STANDARD_SEGMENTS.map((segment) => segment.name)).toEqual(["共通"]);
    expect(CHART_TEMPLATE.filter((a) => a.group === "sales").map((a) => a.code)).toEqual([
      "4000",
      "4090",
    ]);
    expect(LEGACY_CHART_TEMPLATE.filter((a) => a.group === "sales").map((a) => a.code)).toEqual([
      "4010",
      "4020",
      "4030",
      "4040",
      "4090",
    ]);
  });

  it("keeps internal tax and account codes out of every account note", () => {
    const accountCodes = new Set(CHART_TEMPLATE.map((account) => account.code));
    for (const account of CHART_TEMPLATE) {
      const note = account.note ?? "";
      expect(note, account.name).not.toMatch(/(?:purchase|sales)_[a-z0-9_]+/i);
      expect(
        note.match(/\d{4}/g)?.filter((code) => accountCodes.has(code)) ?? [],
        account.name,
      ).toEqual([]);
    }
  });

  it("matches the key rows of 02-accounting-rules §2", () => {
    expect(findTemplateAccount("1100")).toMatchObject({
      name: "普通預金",
      group: "current_assets",
      isCashLike: true,
    });
    expect(findTemplateAccount("1150")).toMatchObject({ name: "Stripe 残高", isCashLike: true });
    expect(findTemplateAccount("1700")).toMatchObject({ name: "創立費", group: "deferred_assets" });
    expect(findTemplateAccount("2600")).toMatchObject({
      name: "長期借入金",
      group: "fixed_liabilities",
    });
    expect(findTemplateAccount("3000")).toMatchObject({ name: "資本金", kind: "equity" });
    expect(findTemplateAccount("4030")).toMatchObject({
      defaultTaxCategoryCode: "sales_10",
      defaultSegmentCode: "platform",
    });
    expect(findTemplateAccount("4500")).toMatchObject({
      defaultTaxCategoryCode: "sales_exempt",
      group: "non_operating_income",
    });
    expect(findTemplateAccount("5450")).toMatchObject({
      defaultTaxCategoryCode: "purchase_exempt",
    });
    expect(findTemplateAccount("8000")).toMatchObject({ kind: "expense", group: "income_taxes" });
    expect(findTemplateAccount("9000")).toMatchObject({
      name: "内部取引",
      kind: "internal",
      group: "internal",
    });
    expect(
      CHART_TEMPLATE.filter((account) => account.isCashLike).map((account) => account.code),
    ).toEqual(["1000", "1100", "1150"]);
  });
});
