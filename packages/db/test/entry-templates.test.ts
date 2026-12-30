import { expect, it } from "vitest";
import { entryTemplateOn, moveTemplateRows, resolveEntryTemplate } from "@niho-finance/ledger";
import { parseEntryTemplateBody, ruleActionSchema } from "../src";
import { parseRuleAction, ruleActionToJson } from "../src/rule-json";

const line = {
  side: "debit",
  accountId: "cost",
  subAccountId: "sub",
  taxCategoryCode: "purchase_10",
  partnerId: "vendor",
  segmentId: "office",
  description: null,
  amount: null,
  taxAmount: null,
};
const body = {
  description: "架空の返済",
  accountingMethod: "tax_inclusive",
  entryDate: "2026-05-01",
  lines: [line, { ...line, side: "credit", accountId: "bank", amount: "500", taxAmount: "0" }],
};

it("JSON の金額を文字列の整数か null に限定する", () => {
  expect(parseEntryTemplateBody(body)).toEqual(body);
  for (const amount of [undefined, 123, "1.5", "0", "-9", "broken", ""]) {
    expect(
      parseEntryTemplateBody({
        ...body,
        lines: [{ ...line, amount, taxAmount: "0" }, body.lines[1]],
      }),
    ).toBeNull();
  }
  for (const invalid of [
    null,
    { ...body, date: "2026-05-01" },
    { ...body, lines: [line] },
    { ...body, lines: [{ ...line, amount: "500" }, body.lines[1]] },
    { ...body, lines: Array(21).fill(line) },
  ]) {
    expect(parseEntryTemplateBody(invalid)).toBeNull();
  }
});

it("税抜経理の金額は、経理方式と税率が同じ日付でだけ使う", () => {
  const saved = parseEntryTemplateBody({
    ...body,
    accountingMethod: "tax_exclusive",
    lines: [
      { ...line, taxCategoryCode: "purchase_10_ni", amount: "3090", taxAmount: "300" },
      { ...line, accountId: "input-tax", taxCategoryCode: "na", amount: "210", taxAmount: "0" },
      {
        ...line,
        side: "credit",
        accountId: "bank",
        taxCategoryCode: "na",
        amount: "3300",
        taxAmount: "0",
      },
    ],
  })!;
  const rate = { taxCategoryCode: "purchase_10_ni", ratePercent: 10, enabled: true };
  const options = (accountingMethod: "tax_inclusive" | "tax_exclusive") => ({
    fiscalYears: [
      { startDate: "2026-04-01" as const, endDate: "2027-03-31" as const, accountingMethod },
    ],
    accounts: [
      { id: "cost", code: "5400" },
      { id: "input-tax", code: "1400" },
      { id: "bank", code: "1100" },
    ],
    taxRules: [
      {
        ...rate,
        effectiveFrom: "2023-10-01" as const,
        effectiveTo: "2026-09-30" as const,
        deductiblePercent: 80,
      },
      {
        ...rate,
        effectiveFrom: "2026-10-01" as const,
        effectiveTo: "2028-09-30" as const,
        deductiblePercent: 70,
      },
    ],
  });
  const amounts = (result: typeof saved) => result.lines.map((item) => item.amount);
  expect(entryTemplateOn(saved, options("tax_exclusive"), "2026-06-01")).toEqual(saved);
  expect(amounts(entryTemplateOn(saved, options("tax_exclusive"), "2026-11-01"))).toEqual([
    null,
    null,
    null,
  ]);
  const inclusive = entryTemplateOn(saved, options("tax_inclusive"), "2026-06-01");
  expect(inclusive.lines.map((item) => item.accountId)).toEqual(["cost", "bank"]);
  expect(amounts(inclusive)).toEqual([null, null]);
  expect(inclusive.lines.every((item) => item.taxAmount === null)).toBe(true);

  const gross = {
    ...saved,
    accountingMethod: "tax_inclusive" as const,
    lines: [{ ...saved.lines[0]!, amount: "3300" }, saved.lines[2]!],
  };
  const later = entryTemplateOn(gross, options("tax_inclusive"), "2026-11-01");
  expect(later.lines.map((item) => [item.amount, item.taxAmount])).toEqual([
    ["3300", null],
    ["3300", null],
  ]);

  const rows = saved.lines.map((item) => ({ ...item, amount: item.amount ?? "" }));
  const move = (date: "2026-06-01" | "2026-11-01") =>
    moveTemplateRows(rows, saved, date, options("tax_exclusive"));
  expect(move("2026-06-01")).toEqual(rows);
  expect(move("2026-11-01").map((item) => item.amount)).toEqual(["", "", ""]);
});

it("停止した参照だけを空にする", () => {
  const parsed = parseEntryTemplateBody(body)!;
  const options = {
    accounts: [{ id: "cost", isActive: true }],
    subAccounts: [{ id: "sub", accountId: "cost", isActive: false }],
    taxCategories: [{ code: "purchase_10", isActive: false }],
    partners: [{ id: "vendor", isActive: false }],
    segments: [{ id: "office", isActive: true }],
  };
  const resolved = resolveEntryTemplate(parsed, options);
  expect(resolved.lines[0]).toEqual({
    ...line,
    subAccountId: null,
    partnerId: null,
    taxCategoryCode: "",
    unavailable: ["subAccountId", "partnerId", "taxCategoryCode"],
  });
  expect(resolved.lines[1]?.accountId).toBe("");
});

it("従来の候補をそのまま読み、分割の候補は単独で保存する", () => {
  const old = {
    mode: "suggest",
    accountId: "cost",
    taxCategoryCode: "purchase_10",
    partnerId: null,
    segmentId: null,
    descriptionTemplate: null,
    transferToWalletId: null,
    ignoredReason: null,
  };
  expect(parseRuleAction(old)).toEqual(old);
  const split = ruleActionSchema.parse({ mode: "suggest", splitTemplateId: "template" });
  expect(parseRuleAction(ruleActionToJson(split))).toEqual(split);
  expect(parseRuleAction({ ...old, splitTemplateId: "template" })).toBeNull();
  expect(ruleActionSchema.safeParse({ ...split, accountId: "cost" }).success).toBe(false);
  expect(ruleActionSchema.safeParse({ ...split, mode: "register" }).success).toBe(false);
});
