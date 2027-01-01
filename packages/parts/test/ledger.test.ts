import { describe, expect, it } from "vitest";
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
    result: { valid: false, errors: [{ code: "UNBALANCED", field: "entry.lines" }] },
  });
});

it("points to the account in the entry", () => {
  const input = entry(10000);
  input.entry.lines[1]!.account = "9999";
  expect(run("validate-entry", input)).toMatchObject({
    result: { errors: [{ field: "entry.lines.1.account" }] },
  });
});

it("checks a reversal together with the entry it reverses", () => {
  const input = entry(10_000);
  const reversal = (change: object) =>
    run("validate-entry", { ...input, entry: { ...input.entry, kind: "reversal", ...change } });
  expect(reversal({ reversalOf: "2026-0012" })).toMatchObject({ result: { valid: true } });
  expect(reversal({})).toMatchObject({
    result: { errors: [{ code: "INVALID_REVERSAL_LINK", field: "entry.reversalOf" }] },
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
  ).toMatchObject({ error: { code: "UNSUPPORTED_PERIOD" } });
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
  ).toMatchObject({ error: { code: "UNSUPPORTED_PERIOD" } });
  expect(
    run("depreciation-plan", {
      asset: { ...asset, method: "lump_sum_3y", acquisitionDate: "2026-04-01" },
      periods,
    }),
  ).toMatchObject({ error: { errors: [{ code: "LUMP_SUM_LIMIT", field: "asset.method" }] } });
});

describe("償却予定", () => {
  const asset = {
    method: "straight_line",
    cost: 300000,
    acquisitionDate: "2026-04-01",
    usefulLifeYears: 4,
  };
  const first = { startDate: "2026-04-01", endDate: "2027-03-31" };
  const next = { startDate: "2027-04-01", endDate: "2028-03-31" };
  const plan = (change: object, periods: object[] = [first]) =>
    run("depreciation-plan", { asset: { ...asset, ...change }, periods, project: false });
  it.each(["1480", "1000", "9999"])("rejects account %s", (account) => {
    expect(plan({ account })).toMatchObject({ error: { errors: [{ field: "asset.account" }] } });
  });
  it.each(["1490", "1495", "1500"])("refuses declining balance on %s", (account) => {
    expect(plan({ account, method: "declining_balance" })).toMatchObject({
      error: { errors: [{ field: "asset.method", code: "STRAIGHT_LINE_ONLY" }] },
    });
  });
  it("rejects disposal before acquisition", () => {
    expect(plan({ disposedOn: "2026-03-31" })).toMatchObject({
      error: { errors: [{ field: "asset.disposedOn" }] },
    });
  });
  it.each([-1, 100000])("rejects posted %i outside the second opening balance", (posted) => {
    expect(
      plan({}, [
        { ...first, posted: 200000 },
        { ...next, posted },
      ]),
    ).toMatchObject({ error: { errors: [{ field: "periods.1.posted" }] } });
  });
  it.each([
    ["straight_line", 299999],
    ["immediate", 90000],
    ["lump_sum_3y", 90000],
  ])("accepts the floor for %s", (method, posted) => {
    expect(
      plan({ method, cost: method === "straight_line" ? 300000 : 90000 }, [{ ...first, posted }]),
    ).toMatchObject({ result: { rows: [{ closing: method === "straight_line" ? 1 : 0 }] } });
  });
  it.each(["2027-03-31", "2027-04-02", "2026-04-01"])(
    "rejects a discontinuity at %s",
    (startDate) => {
      expect(plan({}, [first, { ...next, startDate }])).toMatchObject({
        error: { errors: [{ field: "periods.1.startDate" }] },
      });
    },
  );
  it("matches the posted amounts by period when one ends before the acquisition", () => {
    const before = { startDate: "2025-04-01", endDate: "2026-03-31" };
    expect(
      plan({}, [
        { ...before, posted: 0 },
        { ...first, posted: 10_000 },
      ]),
    ).toMatchObject({ result: { rows: [{ startDate: "2026-04-01", closing: 290_000 }] } });
    expect(plan({}, [{ ...before, posted: 1 }, first])).toMatchObject({
      error: { errors: [{ field: "periods.0.posted" }] },
    });
  });
  it("points to the reversed end date", () => {
    expect(plan({}, [{ ...first, endDate: "2026-03-31" }])).toMatchObject({
      error: { errors: [{ field: "periods.0.endDate" }] },
    });
  });
});

describe("消費税と請求書", () => {
  it("rejects book-only purchases with a reason", () => {
    const result = run("consumption-tax", {
      date: "2026-10-01",
      amount: 1100,
      includesTax: true,
      taxCategoryCode: "purchase_10_books_small",
    });
    expect(JSON.stringify(result)).toContain("帳簿のみ特例");
    expect(result).toMatchObject({ error: { errors: [{ field: "taxCategoryCode" }] } });
  });
  const line = { quantity: "1,200.25", unitPrice: "-1,000.50", taxCategoryCode: "sales_10" };
  const invoice = (change: object) =>
    run("invoice-totals", {
      issueDate: "2026-10-01",
      pricesIncludeTax: false,
      lines: [{ ...line, ...change }],
    });
  it.each(["quantity", "unitPrice"])("rejects malformed %s", (field) => {
    for (const value of ["1,20", "１", "1，000", "1．2", "1,0000", "1,2,345"])
      expect(invoice({ [field]: value })).toMatchObject({
        error: { errors: [{ field: "lines.0." + field }] },
      });
  });
  it("accepts grouped ASCII amounts", () => expect(invoice({})).toHaveProperty("result"));
  it("reports a missing invoice rate", () =>
    expect(
      run("invoice-totals", { issueDate: "2019-09-30", pricesIncludeTax: false, lines: [line] }),
    ).toMatchObject({ error: { code: "UNSUPPORTED_PERIOD" } }));
});
