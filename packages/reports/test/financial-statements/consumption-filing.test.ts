import { describe, expect, it } from "vitest";
import {
  buildConsumptionFiling,
  buildConsumptionTaxSummary,
  consumptionInterim,
  filingCsv,
} from "../../src";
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

  it("uses the same multiple-business 75 percent calculation for closing and filing", () => {
    const year = { ...FY2, consumptionTax: "simplified" as const };
    const source = withSource({
      fiscalYears: [FY1, year],
      entries: [sale(1, 800_000n), sale(2, 200_000n, true)],
    });
    const inputs = {
      ...filingInputs,
      classDefault: 5 as const,
      byItem: [{ match: "卸売", taxClass: 1 as const }],
    };
    const filing = buildConsumptionFiling(source, year.id, inputs, null, 0n)!;
    const estimate = buildConsumptionTaxSummary(source, year.id, undefined, inputs).simplified;
    expect(estimate.note).toContain("75%特例");
    expect(estimate.rows.find((row) => row.key === "deductibleTax")?.total).toBe(
      filing.sections[0]?.rows.find((row) => row.field === "④")?.value,
    );
    expect(estimate.rows.find((row) => row.key === "netTax")?.total).toBe(filing.figures.national);
  });

  it.each(["general", "simplified"] as const)("fills no amount with 1% lines (%s)", (method) => {
    const food = entry({
      ...inYear,
      id: "food",
      no: 5,
      description: "架空の飲食料品の売上",
      lines: [
        { side: "debit", account: "1100", amount: 10_100n, sub: "bank" },
        { side: "credit", account: "4010", amount: 10_000n, tax: "sales_1r", taxAmount: 100n },
        { side: "credit", account: "2310", amount: 100n },
      ],
    });
    const report = buildConsumptionFiling(
      withSource({
        fiscalYears: [FY1, { ...FY2, consumptionTax: method }],
        entries: [...entries, food],
      }),
      FY2.id,
      { ...filingInputs, classDefault: 5 },
      null,
      0n,
    )!;
    expect(report.validBasis).toBe(false);
    expect(report.figures).toMatchObject({ taxableBase: null, output: null, national: null });
    const shown = (id: string) =>
      report.sections
        .find((section) => section.id === id)!
        .rows.filter((row) => typeof row.value === "bigint")
        .map((row) => row.label);
    expect(shown("consumption-second")).toEqual([]);
    expect(shown("consumption-rates")).toEqual([]);
    if (method === "simplified") expect(shown("consumption-credit")).toEqual([]);
    expect(report.issues).toContain(
      "1%（飲食料品）の取引があるため、納付税額の概算と申告書の税額は計算できません",
    );
  });

  it("shows no return for an exempt year and leaves unconfirmed tax values blank", () => {
    expect(buildConsumptionFiling(BOOK, FY1.id, filingInputs, null, null)).toBeNull();
    expect(
      buildConsumptionFiling(withSource({ entries }), FY2.id, {}, null, null)?.figures.national,
    ).toBeNull();
  });

  it("uses confirmed prior national tax for the number, amount, and dates of intermediate filings", () => {
    const prior = { startDate: "2026-04-01" as const, endDate: "2027-03-31" as const };
    expect(consumptionInterim(FY2, prior, "480000").required).toBe(0);
    expect(consumptionInterim(FY2, prior, "480001").periods[0]).toMatchObject({
      from: "2027-04-01",
      to: "2027-09-30",
      due: "2027-11-30",
      national: 240_000n,
    });
    expect(consumptionInterim(FY2, prior, "4000001").required).toBe(3);
    expect(consumptionInterim(FY2, prior, "48000001").periods[0]?.due).toBe("2027-07-31");
    expect(consumptionInterim(FY2, prior, "48000001").required).toBe(11);
    expect(consumptionInterim(FY2, prior).required).toBeNull();
  });

  it("annualizes a short prior period before deciding the filing frequency", () => {
    const prior = { startDate: "2026-10-01" as const, endDate: "2027-03-31" as const };
    expect(consumptionInterim(FY2, prior, "240000").required).toBe(0);
    expect(consumptionInterim(FY2, prior, "300000")).toMatchObject({
      required: 1,
      periods: [{ national: 300_000n }],
    });
    expect(consumptionInterim(FY2, prior, "2000001").required).toBe(3);
    expect(consumptionInterim(FY2, prior, "24000001").required).toBe(11);
  });

  it("separates transitional purchases and reports proportional credit in the correct field", () => {
    const transitional = entry({
      ...inYear,
      id: "transitional",
      no: 5,
      description: "架空の経過措置対象仕入",
      lines: [
        {
          side: "debit",
          account: "5330",
          amount: 10_300n,
          tax: "purchase_10_ni",
          taxAmount: 1_000n,
        },
        { side: "debit", account: "1400", amount: 700n },
        { side: "credit", account: "1100", amount: 11_000n, sub: "bank" },
      ],
    });
    const report = buildConsumptionFiling(
      withSource({ entries: [sale(1, 600_000_000n), purchase, transitional] }),
      FY2.id,
      { ...filingInputs, proportional: true },
      null,
      0n,
    )!;
    const rows = report.sections.find((section) => section.id === "consumption-credit")!.rows;
    const value = (field: string) => rows.find((row) => row.field === field)?.value;
    expect(value("⑨B")).toBe(11_000n);
    expect(value("⑩B")).toBe(780n);
    expect(value("⑪B")).toBe(11_000n);
    expect(value("⑫B")).toBe(546n);
    expect(value("⑰B")).toBe(1_326n);
    expect(value("㉒B")).toBe(1_326n);
  });
});
