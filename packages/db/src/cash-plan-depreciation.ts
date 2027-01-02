import { DEPRECIATION_EXPENSE_CODE, type CalendarDate } from "@niho-finance/ledger";
import {
  allocateYen,
  monthsBetween,
  type CashPlanMovement,
  type ReportSource,
} from "@niho-finance/reports";
import type { Db } from "./audit";
import { toDbDate } from "./dates";
import { loadDepreciationSchedule } from "./year-end";

export async function cashPlanDepreciation(
  db: Db,
  source: ReportSource,
  start: CalendarDate,
  end: CalendarDate,
  today: CalendarDate,
  monthly: boolean,
): Promise<CashPlanMovement[]> {
  const expense = source.accounts.find((account) => account.code === DEPRECIATION_EXPENSE_CODE);
  if (!expense || source.hasFixedAssets === false) return [];
  const years = source.fiscalYears.filter(
    (year) => year.status !== "closed" && year.startDate <= end && year.endDate >= start,
  );
  if (!years.length) return [];
  const read = await loadDepreciationSchedule(db, toDbDate(years.at(-1)!.endDate));
  const totals = new Map<string, bigint>();
  for (const year of years) {
    const last = year.endDate.slice(0, 7);
    const months = monthsBetween(year.startDate, year.endDate)
      .filter((month) => month.key >= today.slice(0, 7) && month.to > (year.lockedThrough ?? ""))
      .map((month) => month.key);
    for (const row of read(year.id)) {
      if (row.remaining <= 0n) continue;
      const posted = new Set(row.period.entries.map((entry) => entry.entryDate.slice(0, 7)));
      const latest = [...posted].sort().at(-1) ?? "";
      const available = monthly
        ? months.filter((month) => month > latest && !posted.has(month))
        : [];
      const targets = available.length ? available : [last];
      // Equal weights give the first slots the extra yen. Reverse them to favor later months.
      const amounts = allocateYen(
        row.remaining,
        targets.map(() => 1n),
      ).reverse();
      targets.forEach((month, i) => totals.set(month, (totals.get(month) ?? 0n) + amounts[i]!));
    }
  }
  return [...totals]
    .filter(
      ([month, amount]) => amount > 0n && month >= start.slice(0, 7) && month <= end.slice(0, 7),
    )
    .map(([profitMonth, amount]) => ({
      key: "depreciation",
      name: "減価償却費",
      amount: 0n,
      cashMonth: null,
      profit: -amount,
      profitMonth,
      accountId: expense.id,
      segmentId: null,
      assumptionId: null,
      sourceHref: "/closing/assets",
    }));
}
