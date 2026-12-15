import { describe, expect, it } from "vitest";
import { buildCashPlan, cashPlanAssumptionMovements, type CashPlanAssumption } from "../src";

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
