import { expect, it } from "vitest";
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
