import {
  buildBusinessOverviewFiling,
  buildFinancialStatements,
  type FinancialStatementsReport,
  type FinancialStatementsSource,
} from "@niho-finance/reports";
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
  const [registered, employed] = await Promise.all([
    db.employee.count(),
    db.employee.count({
      where: { hiredOn: { lte: cutoff }, OR: [{ leftOn: null }, { leftOn: { gte: cutoff } }] },
    }),
  ]);
  return buildBusinessOverviewFiling(source, report, registered > 0 ? employed : null);
}
