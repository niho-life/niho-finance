import { describe, expect, it } from "vitest";
import { buildConsumptionFiling, consumptionInterim, filingCsv } from "../../src";
import { BOOK, entry, FY1, FY2, withSource } from "./fixture";

const inYear = { fy: FY2, date: "2027-06-15" as const };
const sale = (no: number, net: bigint, reduced = false) => {
  const tax = (net * (reduced ? 8n : 10n)) / 100n;
  return entry({
    ...inYear,
    id: `sale-${no}`,
    no,
    description: no === 1 ? "卸売" : "役務",
    lines: [
      { side: "debit", account: "1100", amount: net + tax, sub: "bank" },
      {
        side: "credit",
        account: "4010",
        amount: net,
        tax: reduced ? "sales_8r" : "sales_10",
        taxAmount: tax,
      },
      { side: "credit", account: "2310", amount: tax },
    ],
  });
};
const purchase = entry({
  ...inYear,
  id: "purchase",
  no: 4,
  description: "架空の課税仕入",
  lines: [
    { side: "debit", account: "5330", amount: 10_000n, tax: "purchase_10", taxAmount: 1_000n },
    { side: "debit", account: "1400", amount: 1_000n },
    { side: "credit", account: "1100", amount: 11_000n, sub: "bank" },
  ],
});

describe("消費税の申告書への転記", () => {
  const entries = [sale(1, 100_000n), sale(2, 100_000n, true), purchase];
  const filingInputs = { ordinaryTransactions: true };
  it("calculates normal and reduced rates, full purchase credit, and final national and local amounts", () => {
    const report = buildConsumptionFiling(withSource({ entries }), FY2.id, filingInputs, null, 0n)!;
    expect(report.figures).toMatchObject({
      taxableBase: 200_000n,
      output: 14_040n,
      national: 13_200n,
      local: 3_700n,
      total: 16_900n,
    });
    expect(report.sections[0]?.rows.find((row) => row.field === "④")?.value).toBe(780n);
    expect(new TextDecoder().decode(filingCsv(report.sections))).toContain("消費税 第二表");
  });

  it("uses both business classes and keeps their columns separate", () => {
    const year = { ...FY2, consumptionTax: "simplified" as const };
    const report = buildConsumptionFiling(
      withSource({ fiscalYears: [FY1, year], entries }),
      FY2.id,
      {
        ...filingInputs,
        classDefault: 5,
        byItem: [{ match: "卸売", taxClass: 1 }],
      },
      null,
      0n,
    )!;
    expect(report.sections[0]?.rows.find((row) => row.field === "④")?.value).toBe(10_140n);
    expect(report.figures.national).toBe(3_900n);
    expect(report.sections[3]?.title).toContain("付表5-3");
  });

  it("shows no return for an exempt year and leaves unconfirmed tax values blank", () => {
    expect(buildConsumptionFiling(BOOK, FY1.id, filingInputs, null, null)).toBeNull();
    expect(
      buildConsumptionFiling(withSource({ entries }), FY2.id, {}, null, null)?.figures.national,
    ).toBeNull();
  });

  it("uses confirmed prior national tax for the number, amount, and dates of intermediate filings", () => {
    expect(consumptionInterim(FY2, FY1, "480000").required).toBe(0);
    expect(consumptionInterim(FY2, FY1, "480001").periods[0]).toMatchObject({
      from: "2027-04-01",
      to: "2027-09-30",
      due: "2027-11-30",
      national: 576_000n,
    });
    expect(consumptionInterim(FY2, FY1, "4000001").required).toBe(3);
    expect(consumptionInterim(FY2, FY1, "48000001").periods[0]?.due).toBe("2027-07-31");
    expect(consumptionInterim(FY2, FY1, "48000001").required).toBe(11);
    expect(consumptionInterim(FY2, FY1).required).toBeNull();
  });
});
