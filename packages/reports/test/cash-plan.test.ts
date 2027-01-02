import { describe, expect, it } from "vitest";
import {
  remainingAssumptionMovements,
  buildCashPlan,
  cashPlanAssumptionMovements,
  type CashPlanAssumption,
} from "../src";

const line: CashPlanAssumption = {
  id: "sale",
  kind: "sale",
  name: "架空事業の売上",
  direction: "in",
  amount: 1_001n,
  startMonth: "2027-02",
  endMonth: "2027-04",
  growthYen: 0n,
  growthBps: -1_000,
  timing: 1,
  accountId: "example-sales",
  segmentId: null,
  partnerId: null,
  counterparty: null,
  insured: false,
};

describe("cash plan", () => {
  it("rounds each month's changed yen down and keeps the accrual and cash months separate", () => {
    const moves = cashPlanAssumptionMovements([line], { from: "2027-02", to: "2027-06" }, () => 0n);
    expect(
      moves.map(({ cashMonth, profitMonth, amount }) => [cashMonth, profitMonth, amount]),
    ).toEqual([
      ["2027-03", "2027-02", 1_001n],
      ["2027-04", "2027-03", 900n],
      ["2027-05", "2027-04", 810n],
    ]);
  });

  it("keeps a cancelled sale on the sales side and a refund on the cost side", () => {
    const posted = (profit: bigint, side?: "income" | "expense") => ({
      key: "profit:example",
      name: "架空の科目",
      cashMonth: null,
      profitMonth: "2027-02",
      amount: 0n,
      profit,
      accountId: "example",
      segmentId: null,
      assumptionId: null,
      side,
    });
    const moves = [
      posted(1_000n, "income"),
      posted(-400n, "income"),
      posted(-300n, "expense"),
      posted(50n, "expense"),
      posted(-20n),
    ];
    const [month] = buildCashPlan("2027-02-01", "2027-02-10", 0n, moves, new Map()).columns;
    expect([month!.income, month!.expense, month!.profit]).toEqual([600n, 270n, 330n]);
  });

  it("identifies a negative planned month and compares closed months with the saved plan", () => {
    const moves = cashPlanAssumptionMovements(
      [{ ...line, kind: "hire", direction: "out", timing: 0 }],
      { from: "2027-02", to: "2028-01" },
      () => 100n,
      "insurance-account",
    );
    const view = buildCashPlan(
      "2027-01-01",
      "2027-02-15",
      1_000n,
      moves,
      new Map([["2027-01", { opening: 2_000n, actual: 1_000n, previousPlan: 1_500n }]]),
    );
    expect(view.columns).toHaveLength(12);
    expect(view.columns[0]?.difference).toBe(-500n);
    expect(view.firstNegative?.key).toBe("2027-02");
    expect(view.columns[1]?.cashOut).toBe(1_101n);
    expect(moves.filter((move) => move.profitMonth === "2027-02")).toMatchObject([
      { accountId: line.accountId, profit: -1_001n, segmentId: line.segmentId },
      { accountId: "insurance-account", profit: -100n, segmentId: line.segmentId },
    ]);
  });
});

describe("始まった月の手入力", () => {
  const sale = { ...line, amount: 100_000n, partnerId: "buyer", endMonth: "2027-02" };
  const expense: CashPlanAssumption = {
    ...sale,
    kind: "contract",
    direction: "out",
    partnerId: null,
    accountId: "expense",
  };
  function remaining(lines: CashPlanAssumption[], closed = false) {
    const moves = cashPlanAssumptionMovements(
      lines,
      { from: "2027-02", to: "2027-03" },
      () => 10_000n,
    );
    const entries = [
      {
        entryDate: "2027-02-01",
        kind: "normal",
        lines: [
          { accountId: "expense", side: "debit", amount: 40_000n, segmentId: "a", partnerId: null },
          {
            accountId: sale.accountId!,
            side: "credit",
            amount: 40_000n,
            segmentId: null,
            partnerId: "buyer",
          },
          {
            accountId: sale.accountId!,
            side: "credit",
            amount: 50_000n,
            segmentId: null,
            partnerId: "other",
          },
        ],
      },
    ] as const;
    const fiscalYears = closed
      ? [
          {
            startDate: "2027-01-01",
            endDate: "2027-12-31",
            lockedThrough: "2027-02-28",
            status: "open",
          } as const,
        ]
      : [];
    return remainingAssumptionMovements(moves, lines, { entries, fiscalYears }, "2027-03-10");
  }
  it("先月の支出から実績を一度だけ引き、今月の支払にも反映", () => {
    expect(
      remaining([
        { ...expense, segmentId: "a" },
        { ...expense, id: "second" },
      ]),
    ).toMatchObject([
      { profit: -60_000n, amount: -60_000n, cashMonth: "2027-03" },
      { profit: -100_000n, amount: -100_000n },
    ]);
  });
  it("取引先のある売上は一致する実績だけ引き、取引先なしは済みの月だけ0", () => {
    const unassigned = { ...sale, partnerId: null, id: "unassigned" };
    expect(
      remaining([
        sale,
        unassigned,
        { ...unassigned, id: "settled", settledThrough: "2027-02" },
      ]).map((m) => m.amount),
    ).toEqual([60_000n, 100_000n, 0n]);
  });
  it("締めた月は0、採用と保険料はそのまま", () => {
    expect(
      remaining([sale, expense, { ...expense, id: "hire", kind: "hire" }], true).map(
        (m) => m.amount,
      ),
    ).toEqual([0n, 0n, -100_000n, -10_000n]);
  });
});
