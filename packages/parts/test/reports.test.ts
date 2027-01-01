import { describe, expect, it } from "vitest";
import { runOperation } from "../src/operation";
import { reportsPart } from "../src/reports/part";

const sale = (segment?: string) => ({
  no: 1,
  date: "2026-04-20",
  description: "売上",
  lines: [
    { side: "debit", account: "1100", amount: 1_000 },
    { side: "credit", account: "4000", amount: 1_000, ...(segment ? { segment } : {}) },
  ],
});
const book = {
  fiscalYears: [{ no: 1, startDate: "2026-04-01", endDate: "2027-03-31" }],
  entries: [sale()],
};
const run = (input: object) =>
  runOperation(reportsPart, "trial-balance", { fiscalYear: 1, ...input });

it("balances, with or without segments", () => {
  expect(run({ book })).toMatchObject({ result: { netIncome: 1_000, check: { ok: true } } });
  const segments = [
    { code: "a", name: "店舗" },
    { code: "b", name: "通販" },
  ];
  const divided = { ...book, segments, entries: [sale("a")] };
  expect(run({ book: divided, segment: "a" })).toMatchObject({ result: { netIncome: 1_000 } });
  expect(run({ book: divided, segment: "b" })).toMatchObject({ result: { netIncome: 0 } });
});

it("makes no report from a book with an entry the ledger would refuse", () => {
  const [entry] = book.entries;
  const unbalanced = { ...entry!, lines: [entry!.lines[0]!, { ...entry!.lines[1]!, amount: 900 }] };
  expect(run({ book: { ...book, entries: [unbalanced] } })).toMatchObject({
    error: { errors: [{ code: "UNBALANCED", field: "book.entries.0" }] },
  });
  expect(run({ book: { ...book, entries: [{ ...entry!, date: "2027-04-01" }] } })).toMatchObject({
    error: { errors: [{ code: "OUT_OF_FISCAL_YEAR", field: "book.entries.0.date" }] },
  });
  expect(run({ book: { ...book, entries: [sale("x")] } })).toMatchObject({
    error: { errors: [{ code: "SEGMENT_REQUIRED", field: "book.entries.0.lines.1.segment" }] },
  });
});

it("refuses a period outside the fiscal year", () => {
  expect(run({ book, from: "2026-03-01" })).toMatchObject({ error: { code: "INVALID_INPUT" } });
  expect(run({ book, fiscalYear: 2 })).toMatchObject({ error: { code: "INVALID_INPUT" } });
});

describe("帳簿の検証", () => {
  const account = { code: "1100", name: "預金", kind: "asset", group: "current_assets" };
  const segment = { code: "a", name: "店舗" };
  const year = book.fiscalYears[0]!;
  const reversalOf = { fiscalYear: 1, no: 1 };
  const reversal = {
    ...sale(),
    no: 2,
    kind: "reversal",
    reversalOf,
    lines: sale().lines.map((line) => ({
      ...line,
      side: line.side === "debit" ? "credit" : "debit",
    })),
  };
  it.each([
    ["accounts.0.group", { accounts: [{ ...account, group: "sales" }] }],
    ["accounts.1.code", { accounts: [account, account] }],
    ["segments.1.code", { segments: [segment, segment] }],
    [
      "fiscalYears.1.no",
      { fiscalYears: [year, { ...year, startDate: "2027-04-01", endDate: "2028-03-31" }] },
    ],
    [
      "fiscalYears.1.startDate",
      { fiscalYears: [year, { no: 2, startDate: year.endDate, endDate: "2028-03-31" }] },
    ],
    ["fiscalYears.0.endDate", { fiscalYears: [{ ...year, endDate: "2026-03-31" }] }],
    ["entries.1.no", { entries: [sale(), sale()] }],
    ["entries.1.reversalOf", { entries: [sale(), { ...reversal, reversalOf: undefined }] }],
    [
      "entries.1.reversalOf",
      { entries: [sale(), { ...reversal, reversalOf: { ...reversalOf, no: 3 } }] },
    ],
    ["entries.1.reversalOf", { entries: [sale(), { ...reversal, kind: "normal" }] }],
    [
      "entries.0.lines.1.account",
      {
        entries: [{ ...sale(), lines: [sale().lines[0], { ...sale().lines[1], account: "9999" }] }],
      },
    ],
  ] as const)("rejects invalid %s", (field, change) => {
    const output = run({ book: { ...book, ...change } });
    expect("error" in output && output.error.errors.map((row) => row.field)).toContain(
      "book." + field,
    );
  });
  it("links a reversal even when the original follows it", () => {
    expect(run({ book: { ...book, entries: [reversal, sale()] } })).toMatchObject({
      result: { netIncome: 0 },
    });
  });
  it("allows the same number in another year", () => {
    expect(
      run({
        book: {
          fiscalYears: [year, { no: 2, startDate: "2027-04-01", endDate: "2028-03-31" }],
          entries: [sale(), { ...sale(), date: "2027-04-20" }],
        },
      }),
    ).toMatchObject({ result: { netIncome: 1000 } });
  });
});
