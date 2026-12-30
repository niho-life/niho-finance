import { describe, expect, it } from "vitest";
import {
  monthlyDepreciation,
  planDepreciation,
  type CalendarDate,
  type DepreciableAsset,
} from "../src";

const first = { startDate: "2025-11-02", endDate: "2026-04-15" } as const;
const next = { startDate: "2026-04-16", endDate: "2027-04-15" } as const;
const service: CalendarDate = "2025-12-12";
const dates = ["2025-12-31", "2026-01-31", "2026-02-28", "2026-03-31"] as const;

describe("月次の減価償却", () => {
  it.each([
    ["straight_line", 600017n, 50001n],
    ["declining_balance", 600017n, 100002n],
    ["lump_sum_3y", 180017n, 30002n],
    ["immediate", 98017n, 98017n],
    ["manual_annual", 600017n, 41667n],
  ] as const)("%s の月割・端数・翌期", (method, cost, expected) => {
    const asset: DepreciableAsset = {
      method,
      cost,
      acquisitionDate: service,
      usefulLifeYears: 5,
      annualAmount: 100001n,
    };
    const [period, following] = planDepreciation(asset, [first, next]);
    expect(period!.amount).toBe(expected);
    const input = { method, inServiceDate: service, disposedOn: null };
    expect(monthlyDepreciation(period!, input, "2026-04-30", 0n, null).amount).toBe(0n);
    expect(monthlyDepreciation(period!, input, "2025-11-30", 0n, null).amount).toBe(0n);
    for (const months of [dates, [dates[0], dates[3]]]) {
      let posted = 0n;
      let last: CalendarDate | null = null;
      for (const date of months) {
        const proposal = monthlyDepreciation(period!, input, date, posted, last);
        posted += proposal.amount;
        if (proposal.amount) last = date;
        expect(proposal.cumulative).toBe(posted);
        if (date === dates[0] && method === "immediate") expect(posted).toBe(cost);
        if (date === dates[3] && months.length === 2 && method !== "immediate")
          expect(proposal.months).toBe(3);
      }
      const remaining = expected - posted;
      expect(remaining).toBe(
        method === "immediate"
          ? 0n
          : expected -
              (expected * BigInt(method === "lump_sum_3y" ? 5 : 4)) / BigInt(period!.months),
      );
      const actual = planDepreciation(asset, [{ ...first, posted: posted + remaining }, next]);
      expect(actual[1]?.opening).toBe(cost - expected);
      expect(actual[1]?.amount).toBe(following?.amount);
    }
  });

  it("月末と応当日の違いを含め、除却後は提案しない", () => {
    const asset = {
      method: "straight_line",
      inServiceDate: "2026-01-31",
      disposedOn: "2026-02-28",
    } as const;
    const period = { ...first, amount: 10001n, months: 3 };
    expect(monthlyDepreciation(period, asset, "2026-01-31", 0n, null).amount).toBe(3333n);
    expect(monthlyDepreciation(period, asset, "2026-02-28", 3333n, "2026-01-31").amount).toBe(0n);
    expect(monthlyDepreciation(period, asset, "2026-03-31", 3333n, "2026-01-31").amount).toBe(0n);
  });
});
