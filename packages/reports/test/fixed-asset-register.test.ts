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
