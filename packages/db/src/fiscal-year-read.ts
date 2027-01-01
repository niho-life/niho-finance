import { type CalendarDate, type FiscalYearContext } from "@niho-finance/ledger";
import type { FiscalYear } from "./prisma";
import type { Db } from "./audit";
import { fromDbDate, toDbDate } from "./dates";

export function toFiscalYearContext(row: FiscalYear): FiscalYearContext {
  return {
    startDate: fromDbDate(row.startDate),
    endDate: fromDbDate(row.endDate),
    lockedThrough: row.lockedThrough ? fromDbDate(row.lockedThrough) : null,
    status: row.status,
    consumptionTax: row.consumptionTax,
    accountingMethod: row.accountingMethod,
  };
}

export interface CurrentFiscalYear extends FiscalYearContext {
  id: string;
  /** 第 n 期 */
  no: number;
}

/**
 * The fiscal year shown as 「第 n 期」 on `today`: the one containing it, the first one before the
 * company's first year starts, or the latest one after the last year ends. `null` without years.
 */
export async function loadCurrentFiscalYear(
  db: Db,
  today: CalendarDate,
): Promise<CurrentFiscalYear | null> {
  const years = await db.fiscalYear.findMany({ orderBy: { no: "asc" } });
  const first = years[0];
  if (!first) return null;
  const day = toDbDate(today);
  const current =
    years.find((year) => year.startDate <= day && year.endDate >= day) ??
    (day < first.startDate ? first : years[years.length - 1]) ??
    first;
  return { id: current.id, no: current.no, ...toFiscalYearContext(current) };
}
