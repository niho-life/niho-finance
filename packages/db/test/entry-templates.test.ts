import { expect, it } from "vitest";
import { parseEntryTemplateBody, resolveEntryTemplate, ruleActionSchema } from "../src";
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
};
const body = {
  description: "架空の返済",
  lines: [line, { ...line, side: "credit", accountId: "bank", amount: "500" }],
};

it("JSON の金額を文字列の整数か null に限定する", () => {
  expect(parseEntryTemplateBody(body)).toEqual(body);
  for (const amount of [undefined, 123, "1.5", "0", "-9", "broken", ""]) {
    expect(
      parseEntryTemplateBody({ ...body, lines: [{ ...line, amount }, body.lines[1]] }),
    ).toBeNull();
  }
  for (const invalid of [
    null,
    { ...body, date: "2026-05-01" },
    { ...body, lines: [line] },
    { ...body, lines: Array(21).fill(line) },
  ]) {
    expect(parseEntryTemplateBody(invalid)).toBeNull();
  }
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
