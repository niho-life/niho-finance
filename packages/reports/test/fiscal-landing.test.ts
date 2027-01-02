import { describe, expect, it } from "vitest";
import {
  buildFiscalLanding,
  buildTrialBalance,
  buildBudgetComparison,
  freezeBudgetAmounts,
  remainingAssumptionMovements,
  cashPlanAssumptionMovements,
  type CashPlanMovement,
  type FiscalLandingInput,
  type ReportEntry,
  type CashPlanAssumption,
} from "../src";
import { BOOK, FY1, FY1_YEAR, FY1_TOTALS, FY2 } from "./fixtures/book";
import { cfEntry } from "./fixtures/cashflow";

function movement(
  accountId: string | null,
  profit: bigint,
  layer?: CashPlanMovement["layer"],
): CashPlanMovement {
  return {
    key: "plan",
    name: "予定",
    profitMonth: "2027-01",
    cashMonth: null,
    accountId,
    profit,
    amount: 0n,
    segmentId: null,
    assumptionId: null,
    layer,
  };
}
function landing(changes: Partial<FiscalLandingInput> = {}) {
  const scenario = { movements: [], closing: 100n };
  return buildFiscalLanding({
    source: BOOK,
    fiscalYear: FY1,
    today: "2027-01-15",
    certain: scenario,
    withProspects: scenario,
    budget: [],
    ...changes,
  });
}
function entry(
  no: number,
  date: ReportEntry["entryDate"],
  code: string,
  value: bigint,
  credit = false,
  extra: Partial<ReportEntry> = {},
) {
  return {
    ...cfEntry(String(no), no, date, "架空の取引", [
      [credit ? "credit" : "debit", code, value],
      [credit ? "debit" : "credit", "1100", value, "bank"],
    ]),
    ...extra,
  };
}
describe("今期の着地", () => {
  it("先の日付、取消、返金、決算振替を損益計算書と同じ額で扱う", () => {
    const source = {
      ...BOOK,
      entries: [
        entry(1, "2027-01-04", "4040", 300n, true, { status: "voided" }),
        entry(2, "2027-01-05", "4040", 300n, false, { kind: "reversal", reversalOfId: "1" }),
        entry(3, "2027-02-01", "4040", 1200n, true),
        entry(4, "2027-02-02", "4040", 200n),
        entry(5, "2027-01-03", "5320", 500n),
        entry(6, "2027-01-06", "5320", 100n, true),
        entry(7, "2027-03-31", "8000", 100n),
        entry(8, "2027-03-31", "4040", 1000n, false, { kind: "closing" }),
      ],
    };
    const { incomeStatement } = buildTrialBalance(source, FY1_YEAR);
    const scenario = {
      movements: [
        { ...movement("acc:4040", 1200n), side: "income" as const, profitMonth: "2027-02" },
        movement("acc:8000", -50n),
        { ...movement("acc:4040", 900n), profitMonth: "2027-04" },
      ],
      closing: 200n,
    };
    const report = landing({ source, certain: scenario, withProspects: scenario });
    expect(report.booked).toEqual({
      sales: incomeStatement.groupTotals.sales.period,
      profit: incomeStatement.subtotals.pretaxIncome.period,
    });
    expect(report.booked).toEqual({ sales: 1000n, profit: 600n });
    expect(report.sales.certain).toBe(1000n);
    expect(report.profit.certain).toBe(600n);
  });

  it("月途中の手入力の残り、受注、定期請求、商談を一度ずつ数える", () => {
    const source = {
      ...BOOK,
      entries: [entry(1, "2027-01-03", "5320", 300n), entry(2, "2027-01-12", "4040", 1000n, true)],
    };
    const line: CashPlanAssumption = {
      id: "contract",
      kind: "contract",
      name: "契約",
      direction: "out",
      amount: 500n,
      startMonth: "2027-01",
      endMonth: null,
      growthYen: 0n,
      growthBps: 0,
      timing: 0,
      accountId: "acc:5320",
      segmentId: null,
      partnerId: null,
      counterparty: null,
      insured: false,
    };
    const planned = cashPlanAssumptionMovements(
      [line],
      { from: "2027-01", to: "2027-01" },
      () => 0n,
    );
    const manual = remainingAssumptionMovements(planned, [line], source, "2027-01-15");
    const movements = [
      ...manual,
      { ...movement("acc:5320", -300n), side: "expense" as const },
      movement(null, 600n, "order"),
      movement("acc:4040", 400n, "recurring"),
      movement("acc:5320", -50n, "orderCost"),
    ];
    const report = landing({
      source,
      certain: { movements, closing: 100n },
      withProspects: {
        movements: [...movements, movement("acc:4040", 200n, "prospect")],
        closing: 300n,
      },
    });
    expect(report.sales).toEqual({ certain: 2000n, withProspects: 2200n, comparison: null });
    expect(report.profit).toEqual({ certain: 1450n, withProspects: 1650n, comparison: null });
    expect(report.cash).toEqual({ certain: 100n, withProspects: 300n, comparison: null });
  });

  it("前期の現預金を保ち、売上と利益は層をまたぐ予算を優先する", () => {
    const prior = landing({ fiscalYear: FY2, previous: FY1, today: "2027-04-01" });
    expect(prior.fiscalYear).toEqual({ no: FY2.no, endDate: FY2.endDate });
    expect(prior.state).toBe("ready");
    expect(prior.sales.comparison).toEqual({
      kind: "previous",
      from: null,
      amount: buildTrialBalance(BOOK, FY1_YEAR).incomeStatement.groupTotals.sales.period,
    });
    expect(prior.profit.comparison).toEqual({
      kind: "previous",
      from: null,
      amount: FY1_TOTALS.netIncome,
    });
    expect(prior.cash.comparison).toEqual({
      kind: "previous",
      from: null,
      amount: FY1_TOTALS.cashTotal,
    });
    const budget = freezeBudgetAmounts(BOOK, FY1_YEAR, [
      movement("acc:4040", 10n),
      movement("acc:4040", 20n, "order"),
      movement("acc:4040", 30n, "prospect"),
      movement("acc:4040", 40n, "recurring"),
      movement("acc:5320", -50n, "orderCost"),
      movement("acc:8000", -5n),
    ]);
    expect(budget.map((row) => row.layer)).toEqual([
      undefined,
      "order",
      "prospect",
      "recurring",
      "orderCost",
      undefined,
    ]);
    expect(buildBudgetComparison(BOOK, FY1_YEAR, budget).sales.total.budget).toBe(100n);
    const report = landing({
      fiscalYear: FY2,
      previous: FY1,
      today: "2027-04-01",
      budget: budget.map((row) => ({ ...row, month: "2027-04" })),
    });
    expect(report.sales.comparison).toEqual({ kind: "budget", from: null, amount: 100n });
    expect(report.profit.comparison).toEqual({ kind: "budget", from: null, amount: 50n });
    expect(report.cash.comparison).toEqual(prior.cash.comparison);
  });

  it("期の途中からの予算には、それより前の月の実績を足して同じ範囲で比べる", () => {
    const budget = [
      { month: "2027-02", accountId: "acc:4040", segmentId: null, amount: 100n },
      { month: "2027-03", accountId: "acc:5320", segmentId: null, amount: 30n },
    ];
    const report = landing({ budget });
    const { incomeStatement } = buildTrialBalance(BOOK, {
      ...FY1_YEAR,
      to: "2027-01-31",
      preset: "custom",
    });
    const before = incomeStatement.groupTotals.sales.period;
    expect(before).toBeGreaterThan(0n);
    expect(report.sales.comparison).toEqual({
      kind: "budget",
      from: "2027-02",
      amount: before + 100n,
    });
    expect(report.profit.comparison).toEqual({
      kind: "budget",
      from: "2027-02",
      amount: incomeStatement.subtotals.pretaxIncome.period + 70n,
    });
  });

  it("開始残高と将来の仕訳を除き、最初の取引から1か月で ready になる", () => {
    const source = {
      ...BOOK,
      entries: [
        BOOK.entries[0]!,
        entry(1, "2026-12-20", "5320", 100n),
        entry(2, "2027-02-01", "4040", 100n, true),
      ],
    };
    expect(landing({ source, today: "2026-12-19" }).state).toBe("starting");
    expect(landing({ source, today: "2027-01-19" }).state).toBe("starting");
    expect(landing({ source, today: "2027-01-20" }).state).toBe("ready");
    expect(
      landing({ fiscalYear: { ...FY1, consumptionTax: "general" } }).beforeConsumptionTax,
    ).toBe(true);
    expect(landing().beforeConsumptionTax).toBe(false);
  });

  it("帳簿の2か月を分母に返金を引き、1万円以上の未予定費用を並べる", () => {
    const source = {
      ...BOOK,
      entries: [
        entry(1, "2026-11-29", "5300", 30001n),
        entry(2, "2026-12-15", "5300", 10000n, true),
        entry(3, "2026-12-05", "5310", 19999n),
        entry(4, "2026-12-06", "5320", 50000n),
        entry(5, "2026-12-07", "5210", 80000n),
        entry(6, "2026-12-08", "5460", 40000n),
        entry(7, "2026-12-09", "8000", 40000n),
        entry(8, "2026-12-10", "5330", 60000n),
      ],
    };
    const scenario = { movements: [movement("acc:5320", -1n)], closing: 100n };
    const input = { source, certain: scenario, withProspects: scenario };
    expect(landing(input).uncovered).toEqual([
      { accountId: "acc:5330", name: "消耗品費", average: 30000n },
      { accountId: "acc:5300", name: "地代家賃", average: 10000n },
    ]);
    expect(landing({ ...input, payrollDetail: true }).uncovered[0]).toMatchObject({
      accountId: "acc:5210",
      average: 40000n,
    });
  });
});
