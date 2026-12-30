import type { CalendarDate, Money } from "@niho-finance/ledger";
import type { CsvCell } from "./csv";
import { slashDate } from "./format";

export interface AssetSchedulePeriod {
  fiscalYearNo: number | null;
  startDate: CalendarDate;
  endDate: CalendarDate;
  amount: Money;
  /** Carried assets only: the depreciation up to the start of the period (期首の償却累計額). */
  accumulatedBefore?: Money;
}

export interface AssetSchedule {
  id: string;
  name: string;
  periods: readonly AssetSchedulePeriod[];
}

function periodKey(period: AssetSchedulePeriod): string {
  return `${period.startDate}/${period.endDate}`;
}

export function summarizeAssetSchedules(assets: readonly AssetSchedule[]) {
  const periods = new Map<string, AssetSchedulePeriod>();
  for (const asset of assets) {
    for (const period of asset.periods) {
      const key = periodKey(period);
      const balance = periods.get(key);
      periods.set(key, { ...period, amount: (balance?.amount ?? 0n) + period.amount });
    }
  }
  const years = [...periods.values()].sort(
    (a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate),
  );
  const rows = assets.map(({ id, name, periods }) => {
    const own = new Map(periods.map((period) => [periodKey(period), period]));
    return {
      id,
      name,
      amounts: years.map((year) => own.get(periodKey(year))?.amount ?? null),
      accumulatedBefore: years.map((year) => own.get(periodKey(year))?.accumulatedBefore ?? null),
      total: periods.reduce((sum, period) => sum + period.amount, 0n),
    };
  });
  return { years, rows };
}

export function fixedAssetScheduleCsvRows(assets: readonly AssetSchedule[]): CsvCell[][] {
  const { years, rows } = summarizeAssetSchedules(assets);
  const cells = (year: AssetSchedulePeriod): CsvCell[] => [
    year.fiscalYearNo === null ? "予定" : `第 ${year.fiscalYearNo} 期`,
    slashDate(year.startDate),
    slashDate(year.endDate),
  ];
  const includeCarry = rows.some((row) => row.accumulatedBefore.some((value) => value !== null));
  return [
    [
      "資産",
      "会計期間",
      "期首日",
      "期末日",
      "償却額",
      ...(includeCarry ? ["期首の償却累計額"] : []),
    ],
    ...rows.flatMap((row) =>
      years.flatMap((year, index) => {
        const amount = row.amounts[index];
        return amount === null
          ? []
          : [
              [
                row.name,
                ...cells(year),
                amount,
                ...(includeCarry ? [row.accumulatedBefore[index] ?? ""] : []),
              ],
            ];
      }),
    ),
    ...years.map((year) => ["合計", ...cells(year), year.amount, ...(includeCarry ? [""] : [])]),
  ];
}
