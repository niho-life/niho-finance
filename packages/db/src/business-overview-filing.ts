import {
  buildBusinessOverviewFiling,
  buildFinancialStatements,
  type FinancialStatementsReport,
  type FinancialStatementsSource,
} from "@niho-finance/reports";
import { paymentCategoryOfRuleKey } from "@niho-finance/payroll";
import type { Db } from "./audit";
import { toDbDate } from "./dates";
import { loadFinancialStatementsSource } from "./financial-statements-query";

export async function loadBusinessOverviewFiling(
  db: Db,
  fiscalYearId: string,
  provided?: { source: FinancialStatementsSource; report: FinancialStatementsReport },
) {
  const source = provided?.source ?? (await loadFinancialStatementsSource(db));
  const report = provided?.report ?? buildFinancialStatements(source, fiscalYearId);
  const cutoff = toDbDate(report.fiscalYear.endDate);
  const [registered, employed, calendarItems] = await Promise.all([
    db.employee.count(),
    db.employee.count({
      where: { hiredOn: { lte: cutoff }, OR: [{ leftOn: null }, { leftOn: { gte: cutoff } }] },
    }),
    db.calendarItem.findMany({
      where: { fiscalYearId: null, ruleKey: { startsWith: "payroll." } },
      select: { id: true, ruleKey: true },
    }),
  ]);
  const paymentIds = calendarItems
    .filter((item) => paymentCategoryOfRuleKey(item.ruleKey ?? "") !== null)
    .map((item) => item.id);
  const payments = await db.journalEntry.findMany({
    where: { sourceKind: "payroll", sourceId: { in: paymentIds } },
    select: { id: true },
  });
  return buildBusinessOverviewFiling(
    source,
    report,
    registered > 0 ? employed : null,
    new Set(payments.map((entry) => entry.id)),
  );
}
