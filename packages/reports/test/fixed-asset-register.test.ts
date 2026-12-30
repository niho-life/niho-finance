import { expect, it } from "vitest";
import { fixedAssetScheduleCsvRows, summarizeAssetSchedules, type AssetSchedule } from "../src";

it("preserves asset details by fiscal year and includes projected years in the totals", () => {
  const first = { startDate: "2026-04-01", endDate: "2027-03-31", fiscalYearNo: 1 } as const;
  const second = { startDate: "2027-04-01", endDate: "2028-03-31", fiscalYearNo: null } as const;
  const assets: AssetSchedule[] = [
    {
      id: "one",
      name: "架空の机",
      periods: [
        { ...first, amount: 100n },
        { ...second, amount: 200n },
      ],
    },
    { id: "two", name: "架空の椅子", periods: [{ ...second, amount: 50n }] },
  ];
  const { rows, years } = summarizeAssetSchedules(assets);
  expect(rows.map(({ amounts }) => amounts)).toEqual([
    [100n, 200n],
    [null, 50n],
  ]);
  expect(years.map(({ amount }) => amount)).toEqual([100n, 250n]);
  expect(fixedAssetScheduleCsvRows(assets).at(-1)).toEqual([
    "合計",
    "予定",
    "2027/04/01",
    "2028/03/31",
    250n,
  ]);
});

it("引き継いだ資産は、期ごとの期首の償却累計額を書き出す", () => {
  const first = { startDate: "2026-04-01", endDate: "2027-03-31", fiscalYearNo: 8 } as const;
  const second = { startDate: "2027-04-01", endDate: "2028-03-31", fiscalYearNo: null } as const;
  const periods = [
    { ...first, amount: 120000n, accumulatedBefore: 240000n },
    { ...second, amount: 120000n, accumulatedBefore: 360000n },
  ];
  const assets: AssetSchedule[] = [{ id: "tool", name: "架空の工具", periods }];
  expect(fixedAssetScheduleCsvRows(assets).map((row) => row.at(-1))).toEqual([
    "期首の償却累計額",
    240000n,
    360000n,
    "",
    "",
  ]);
});
