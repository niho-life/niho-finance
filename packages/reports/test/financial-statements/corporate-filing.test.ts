import { DEFAULT_LOCAL_TAX } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  buildCorporateFiling,
  buildFinancialStatements,
  filingCsv,
  type CorporateFilingInputs,
  type FilingAsset,
} from "../../src";
import { BOOK, entry, FY1, FY2, withSource } from "./fixture";

const assets: FilingAsset[] = [
  {
    name: "架空備品",
    accountName: "工具器具備品",
    method: "small_asset_special",
    acquisitionDate: "2026-12-01",
    cost: 200_000n,
    depreciation: 200_000n,
    plannedDepreciation: 200_000n,
    isSpecialSmallAsset: true,
  },
];
const changes: CorporateFilingInputs = {
  confirmedAdjustments: true,
  confirmedMeals: true,
  interestTax: "0",
};

function fromLedger(sales: bigint, expense: bigint, { next = false } = {}) {
  const year = next ? FY2 : FY1;
  const date = next ? "2027-06-02" : "2026-12-02";
  const source = withSource({
    company: { ...BOOK.company, address: "架空町", localTax: DEFAULT_LOCAL_TAX },
    entries: [
      entry({
        id: "sale",
        fy: year,
        no: 1,
        date,
        description: "架空の売上",
        lines: [
          { side: "debit", account: "1100", amount: sales, sub: "bank" },
          { side: "credit", account: "4010", amount: sales, tax: "sales_10" },
        ],
      }),
      entry({
        id: "expense",
        fy: year,
        no: 2,
        date,
        description: "架空の交際費",
        lines: [
          { side: "debit", account: "5380", amount: expense, tax: "purchase_10" },
          { side: "credit", account: "1100", amount: expense, sub: "bank" },
        ],
      }),
    ],
  });
  return { source, statements: buildFinancialStatements(source, year.id) };
}

describe("法人税・地方税の転記", () => {
  it("uses the accounting method for the per-person meal threshold", () => {
    for (const [year, amount, excluded] of [
      [FY1, 21_780n, 0n],
      [FY2, 19_800n, 19_800n],
    ] as const) {
      const date = year === FY1 ? "2026-12-02" : "2027-06-02";
      const source = withSource({
        entries: [
          entry({
            id: "meal",
            fy: year,
            no: 2,
            date,
            description: "架空の飲食費",
            lines: [
              { side: "debit", account: "5380", amount, tax: "purchase_10", taxAmount: 1_980n },
              { side: "credit", account: "1100", amount, sub: "bank" },
            ],
          }),
        ],
      });
      const statements = buildFinancialStatements(source, year.id);
      const filing = buildCorporateFiling(
        source,
        statements,
        [],
        { ...changes, meals: [{ entryNo: 2, people: 2, internal: false }] },
        null,
        [],
      )!;
      expect(
        filing.sections
          .find((section) => section.id === "schedule-15")
          ?.rows.find((row) => row.field === "7")?.value,
      ).toBe(excluded);
    }
  });
  it("outputs the short first-year bracket and corresponding schedule fields", () => {
    const { source, statements } = fromLedger(1_050_000n, 50_000n);
    const filing = buildCorporateFiling(
      source,
      statements,
      assets,
      {
        ...changes,
        taxPayments: [
          {
            code: "4",
            opening: "0",
            assessed: "150000",
            reserve: "0",
            advance: "0",
            expensed: "0",
          },
        ],
      },
      null,
      [],
    )!;
    const sheet = (id: string) => filing.sections.find((s) => s.id === id)!.rows;
    expect(sheet("schedule-4").find((row) => row.field === "52①")?.value).toBe(1_000_000n);
    expect(sheet("schedule-1").find((row) => row.field === "1")?.value).toBe(1_000_000n);
    expect(sheet("schedule-1").find((row) => row.field === "13")?.value).toBe(150_000n);
    expect(sheet("schedule-15").find((row) => row.field === "5")?.value).toBe(0n);
    expect(sheet("schedule-16-7").find((row) => row.field === "8")?.value).toBe(200_000n);
    expect(filing.figures.depreciation).toBe(200_000n);
    expect(filing.figures.unpaidFromPayments).toBe(150_000n);
    expect(new TextDecoder().decode(filingCsv(filing.sections))).toContain(
      "別表一 法人税・地方法人税",
    );
  });

  it("carries a loss forward without applying a tax bracket to it", () => {
    const { source, statements } = fromLedger(50_000n, 300_000n);
    const filing = buildCorporateFiling(source, statements, [], changes, null, [])!;
    expect(filing.figures.incomeAfterLoss).toBe(-250_000n);
    expect(filing.figures.lossesNext).toBe(250_000n);
    expect(filing.figures.corporateTax).toBe(0n);
  });

  it("uses the oldest loss and prorates the previous assessed tax by the short year's months", () => {
    const { source, statements } = fromLedger(1_200_000n, 100_000n, { next: true });
    const filing = buildCorporateFiling(
      source,
      statements,
      [],
      {
        ...changes,
        interimAssessed: { corporate: "110000" },
      },
      {
        carriedLosses: [{ startDate: "2026-11-02", endDate: "2027-03-31", remaining: "100000" }],
        finalTaxes: { corporate: "120000", localCorporate: "12000" },
      },
      [],
    )!;
    expect(filing.figures.incomeAfterLoss).toBe(1_000_000n);
    expect(
      filing.sections
        .find((section) => section.id === "schedule-4")
        ?.rows.find((row) => row.field === "44")?.value,
    ).toBe(100_000n);
    expect(filing.figures.lossesNext).toBe(0n);
    expect(filing.sections[0]?.rows.find((row) => row.field === "15")?.value).toBe(
      filing.figures.corporateTax! - 110_000n,
    );
    expect(
      filing.intermediate[0]?.rows.find((row) => row.field === "納付すべき法人税額")?.value,
    ).toBe(144_000n);
  });

  it("keeps unconfirmed income distinct from an explicit zero", () => {
    const { source, statements } = fromLedger(0n, 0n);
    expect(
      buildCorporateFiling(source, statements, [], {}, null, [])?.figures.corporateTax,
    ).toBeNull();
    expect(
      buildCorporateFiling(source, statements, [], changes, null, [])?.figures.corporateTax,
    ).toBe(0n);
  });
});

it("別表十六の資料に期首の累計額を含め、当期の償却額だけを損金とする", () => {
  const { source, statements } = fromLedger(1_200_000n, 100_000n);
  const filing = buildCorporateFiling(
    source,
    statements,
    [
      {
        ...assets[0]!,
        method: "declining_balance",
        isSpecialSmallAsset: false,
        acquisitionDate: "2023-04-01",
        cost: 600000n,
        carriedAccumulated: 300000n,
        accumulatedBefore: 450000n,
        depreciation: 75000n,
        plannedDepreciation: 75000n,
      },
    ],
    changes,
    null,
    [],
  )!;
  const rows = filing.sections.find((section) => section.id === "schedule-16-2")!.rows;
  expect(rows.map((row) => row.value)).toContain(450000n);
  expect(rows.map((row) => row.value)).toContain(150000n);
  expect(filing.figures.depreciation).toBe(75000n);
});

it("uses the configured authorities independently of the address and combines Tokyo wards", () => {
  const { source, statements } = fromLedger(1_050_000n, 50_000n);
  const filing = (localTax?: typeof DEFAULT_LOCAL_TAX) =>
    buildCorporateFiling(
      { ...source, company: { ...source.company, localTax } },
      statements,
      [],
      changes,
      null,
      [],
    )!;
  expect(filing().local.map((section) => section.url)).toEqual([null, null]);
  const unknown = filing({
    prefecture: { ...DEFAULT_LOCAL_TAX.prefecture, name: "架空県" },
    municipality: { ...DEFAULT_LOCAL_TAX.municipality, name: "架空市" },
  });
  expect(unknown.local.map((section) => section.url)).toEqual([null, null]);
  expect(
    unknown.intermediate
      .filter((section) => section.id !== "interim-corporate")
      .map((section) => section.url),
  ).toEqual([null, null]);
  expect(filing(DEFAULT_LOCAL_TAX).local.map((section) => section.url)).toEqual([
    expect.stringContaining("kanagawa"),
    expect.stringContaining("kamakura"),
  ]);
  const flat = (localTax?: typeof DEFAULT_LOCAL_TAX) =>
    filing(localTax).local[0]!.rows.find((row) => row.field === "⑱")?.value;
  expect(flat()).toBeNull();
  expect(
    flat({
      ...DEFAULT_LOCAL_TAX,
      prefecture: { ...DEFAULT_LOCAL_TAX.prefecture, name: "架空県", perCapitaAnnual: 30_000n },
    }),
  ).toBe(10_000n);
  const tokyo = filing({
    prefecture: { name: "東京都", perCapitaAnnual: 70_000n, corporateTaxRateBp: 700 },
    municipality: { ...DEFAULT_LOCAL_TAX.municipality, name: "中央区" },
  });
  expect(tokyo.local[0]?.url).toContain("tax.metro.tokyo.lg.jp");
  expect(tokyo.local.map((section) => section.id)).toEqual(["prefecture"]);
  expect(tokyo.intermediate.map((section) => section.id)).toEqual([
    "interim-corporate",
    "interim-prefecture",
  ]);
});
