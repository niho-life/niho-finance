import { describe, expect, it } from "vitest";
import {
  buildConsumptionFiling,
  buildConsumptionTaxSummary,
  buildCorporateFiling,
  buildFilingChecks,
  buildFinancialStatements,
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

  const foodSale = (no: number, net: bigint) =>
    entry({
      ...inYear,
      id: `food-${no}`,
      no,
      description: "架空の飲食料品の売上",
      lines: [
        { side: "debit", account: "1100", amount: net + net / 100n, sub: "bank" },
        { side: "credit", account: "4010", amount: net, tax: "sales_1r", taxAmount: net / 100n },
        { side: "credit", account: "2310", amount: net / 100n },
      ],
    });
  const valueIn = (
    report: NonNullable<ReturnType<typeof buildConsumptionFiling>>,
    section: string,
    field: string,
  ) =>
    report.sections.find((row) => row.id === section)?.rows.find((r) => r.field === field)?.value;
  const simplifiedWithFood = (food: bigint, goods: bigint, meals: bigint) =>
    buildConsumptionFiling(
      withSource({
        fiscalYears: [FY1, { ...FY2, consumptionTax: "simplified" }],
        // 「卸売」 stands for 雑貨の小売（第 2 種）, 「役務」 for 外食（第 4 種）; the food has no class.
        entries: [sale(1, goods), sale(2, meals), foodSale(5, food)],
      }),
      FY2.id,
      {
        ...filingInputs,
        byItem: [
          { match: "卸売", taxClass: 2 },
          { match: "役務", taxClass: 4 },
        ],
      },
      null,
      0n,
    )!;

  it("credits all the tax of 1% sales in 簡易課税 (国税庁 Q&A 問 3-6)", () => {
    const report = simplifiedWithFood(20_000_000n, 3_000_000n, 1_000_000n);
    expect(report.unclassified).toEqual([]);
    expect(valueIn(report, "consumption-rates", "②Y")).toBe(156_000n);
    expect(valueIn(report, "consumption-rates", "④Y")).toBe(156_000n);
    // The example's 原則計算: 30 万円 × 80% + 10 万円 × 60%, in 国税.
    const principle = 234_000n;
    expect(valueIn(report, "consumption-credit", "20 原則計算")).toBe(principle);
    const national = report.figures.output! - 156_000n - principle;
    expect(national + (national * 22n) / 78n).toBe(100_000n);
    // 300 of 400 without the food is 75%: 80% of it all is the better choice.
    expect(valueIn(report, "consumption-credit", "計算式区分")).toBe("21 75%特例 第2種");
    expect(report.figures).toMatchObject({ national: 62_400n, local: 17_600n, total: 80_000n });
  });

  it("leaves 1% out of the 75% test (国税庁 Q&A 問 3-7)", () => {
    const report = simplifiedWithFood(25_000_000n, 8_000_000n, 2_000_000n);
    expect(valueIn(report, "consumption-credit", "37C")).toBe(624_000n);
    expect(valueIn(report, "consumption-rates", "④Y")).toBe(195_000n);
    expect(report.figures.total).toBe(200_000n);
  });

  it("cancels the returns of 1% that exceed its sales in 簡易課税 (17 §13.2)", () => {
    const returned = entry({
      ...inYear,
      id: "food-return",
      no: 6,
      description: "架空の飲食料品の返品",
      lines: [
        { side: "debit", account: "4010", amount: 10_000n, tax: "sales_1r", taxAmount: 100n },
        { side: "debit", account: "2310", amount: 100n },
        { side: "credit", account: "1100", amount: 10_100n, sub: "bank" },
      ],
    });
    const source = withSource({
      fiscalYears: [FY1, { ...FY2, consumptionTax: "simplified" }],
      entries: [returned],
    });
    const report = buildConsumptionFiling(source, FY2.id, filingInputs, null, 0n)!;
    expect(valueIn(report, "consumption-rates", "⑤Y")).toBe(78n);
    expect(valueIn(report, "consumption-rates", "④Y")).toBe(-78n);
    expect(report.figures).toMatchObject({ national: 0n, local: 0n, total: 0n });
    const estimate = buildConsumptionTaxSummary(source, FY2.id, undefined, filingInputs).simplified;
    expect(estimate.rows.find((row) => row.key === "payable")?.total).toBe(0n);
  });

  it("fills the 0.78% column and agrees with the books in a year of 1%, 8% and 10%", () => {
    const food = entry({
      ...inYear,
      id: "food-purchase",
      no: 6,
      description: "架空の食材",
      lines: [
        { side: "debit", account: "5330", amount: 100_000n, tax: "purchase_1r", taxAmount: 1_000n },
        { side: "debit", account: "1400", amount: 1_000n },
        { side: "credit", account: "1100", amount: 101_000n, sub: "bank" },
      ],
    });
    const source = withSource({ entries: [...entries, foodSale(5, 200_000n), food] });
    const report = buildConsumptionFiling(source, FY2.id, filingInputs, null, 0n)!;
    expect(report.validBasis).toBe(true);
    const second = report.sections.find((row) => row.id === "consumption-second")!;
    expect(second.edition).toBe("令和9年4月1日以後終了分");
    expect(second.rows.map((row) => [row.field, row.value])).toEqual([
      ["①", 400_000n],
      ["⑤", 200_000n],
      ["⑥", 100_000n],
      ["⑦", 100_000n],
      ["⑧", 400_000n],
      ["⑫", 15_600n],
      ["⑯", 1_560n],
      ["⑰", 6_240n],
      ["⑱", 7_800n],
      ["⑲・⑳", 0n],
      ["㉒・㉕", 14_000n],
    ]);
    expect(valueIn(report, "consumption-credit", "⑨Y")).toBe(101_000n);
    expect(valueIn(report, "consumption-credit", "⑩Y")).toBe(780n);
    expect(valueIn(report, "consumption-rates", "④Y")).toBe(780n);
    const statements = buildFinancialStatements(source, FY2.id);
    const inputs = { confirmedAdjustments: true, confirmedMeals: true, taxPayments: [] };
    const checks = buildFilingChecks({
      source,
      statements,
      corporate: buildCorporateFiling(source, statements, [], inputs, null, [])!,
      inputs,
      previousInput: null,
      previousCorporate: null,
      consumption: report,
    }).checks.filter((check) => /^consumption-(base|tax)$/.test(check.key));
    expect(checks.map((check) => [check.key, check.status])).toEqual([
      ["consumption-base", "match"],
      ["consumption-tax", "match"],
    ]);
  });

  it("numbers 第二表 by the edition of the period's end", () => {
    const fields = (year: typeof FY1, date: "2027-03-15" | "2027-06-15") =>
      buildConsumptionFiling(
        withSource({
          fiscalYears: [{ ...year, consumptionTax: "general", accountingMethod: "tax_exclusive" }],
          entries: [{ ...sale(1, 100_000n), fiscalYearId: year.id, entryDate: date }],
        }),
        year.id,
        filingInputs,
        null,
        0n,
      )!
        .sections.find((row) => row.id === "consumption-second")!
        .rows.map((row) => row.field);
    expect(fields(FY1, "2027-03-15")).toEqual(["①", "⑤", "⑥", "⑦", "⑪", "⑮", "⑯", "⑰・⑱", "⑳・㉓"]);
    expect(fields(FY2, "2027-06-15")).toEqual([
      "①",
      "⑥",
      "⑦",
      "⑧",
      "⑫",
      "⑰",
      "⑱",
      "⑲・⑳",
      "㉒・㉕",
    ]);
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
