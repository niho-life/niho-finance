import { expect, it } from "vitest";
import { ledgerPart } from "../src/ledger/part";
import { runOperation } from "../src/operation";

const run = (name: string, input: unknown) => runOperation(ledgerPart, name, input);
const entry = (credit: number) => ({
  fiscalYear: {
    startDate: "2026-04-01",
    endDate: "2027-03-31",
    lockedThrough: "2026-04-30",
    consumptionTax: "exempt",
    accountingMethod: "tax_inclusive",
  },
  entry: {
    entryDate: "2026-05-01",
    description: "現金の引き出し",
    lines: [
      { side: "debit", account: "1000", amount: 10_000 },
      { side: "credit", account: "1100", amount: credit },
    ],
  },
});

it("accepts a balanced entry and explains an unbalanced one", () => {
  expect(run("validate-entry", entry(10_000))).toMatchObject({
    result: { valid: true, debit: 10_000, credit: 10_000, errors: [] },
  });
  expect(run("validate-entry", entry(9_000))).toMatchObject({
    result: { valid: false, errors: [{ code: "UNBALANCED" }] },
  });
});

it("refuses a tax date before the rates it has", () => {
  expect(
    run("consumption-tax", {
      date: "2019-09-30",
      amount: 1_080,
      includesTax: true,
      taxCategoryCode: "sales_10",
    }),
  ).toMatchObject({ error: { code: "INVALID_INPUT" } });
});

it("names the line of a quantity it cannot read", () => {
  const line = { quantity: "1", unitPrice: "100", taxCategoryCode: "sales_10" };
  expect(
    run("invoice-totals", {
      issueDate: "2026-10-31",
      pricesIncludeTax: false,
      lines: [line, { ...line, quantity: "1.234" }],
    }),
  ).toMatchObject({ error: { errors: [{ field: "lines.1.quantity" }] } });
});

it("refuses an asset older than the depreciation rates, and a method the cost does not allow", () => {
  const periods = [{ startDate: "2026-04-01", endDate: "2027-03-31" }];
  const asset = { method: "straight_line", cost: 300_000, usefulLifeYears: 4 };
  expect(
    run("depreciation-plan", { asset: { ...asset, acquisitionDate: "2012-03-31" }, periods }),
  ).toMatchObject({ error: { code: "INVALID_INPUT" } });
  expect(
    run("depreciation-plan", {
      asset: { ...asset, method: "lump_sum_3y", acquisitionDate: "2026-04-01" },
      periods,
    }),
  ).toMatchObject({ error: { errors: [{ code: "LUMP_SUM_LIMIT", field: "method" }] } });
});
