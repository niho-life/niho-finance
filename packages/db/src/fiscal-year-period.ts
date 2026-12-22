/**
 * 「期間を編集」 (10-settings-and-setup §4.2): the dates of the last fiscal year while it is open and
 * unlocked. 第 1 期 starts on the founding date, so that date is corrected here as well. The period,
 * the company (founding date and 決算月) and the open deadlines counted from them change in one
 * transaction; journal entries never move.
 */
import {
  checkFiscalYearPeriod,
  dateParts,
  fiscalYearEndMonthFromStartMonth,
  fiscalYearStartMonthFromEndMonth,
  type CalendarDate,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { syncCalendarItems } from "./calendar";
import { fromDbDate, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { syncOfficerDeadlinesOnFounding } from "./officer-pay";
import {
  fiscalYearPeriodUpdateSchema,
  type FiscalYearPeriodUpdate,
  type FiscalYearPeriodUpdateInput,
} from "./schemas";
import { requireCompanyRow, type WriteOptions } from "./settings";
import { lockSettings, runInTransaction } from "./transaction";

export interface FiscalYearPeriodPreview {
  currentStartDate: CalendarDate;
  startDate: CalendarDate;
  currentEndDate: CalendarDate;
  endDate: CalendarDate;
  currentEndMonth: number;
  endMonth: number;
  affectedEntries: number;
  blockedReason: string | null;
}

async function inspectFiscalYearPeriod(
  db: Db,
  { id, foundedOn, endDate }: FiscalYearPeriodUpdate,
): Promise<FiscalYearPeriodPreview> {
  const [year, company] = await Promise.all([
    db.fiscalYear.findUnique({ where: { id } }),
    requireCompanyRow(db),
  ]);
  if (!year) throw new SettingsError("会計期間が見つかりません。画面を読み込み直してください");
  const currentStartDate = fromDbDate(year.startDate);
  const startDate = foundedOn ?? currentStartDate;
  if (startDate !== currentStartDate && year.no !== 1) {
    throw new SettingsError("開始日を変えられるのは第 1 期だけです", { field: "foundedOn" });
  }
  const currentEndDate = fromDbDate(year.endDate);
  const endMonth = dateParts(endDate).month;
  const currentEndMonth = fiscalYearEndMonthFromStartMonth(company.fiscalYearStartMonth);
  const check = checkFiscalYearPeriod({ startDate, endDate });
  const next = await db.fiscalYear.findFirst({
    where: { companyId: year.companyId, no: { gt: year.no } },
    select: { no: true },
    orderBy: { no: "asc" },
  });
  const overlap = await db.fiscalYear.count({
    where: {
      companyId: year.companyId,
      id: { not: id },
      startDate: { lte: toDbDate(endDate) },
      endDate: { gte: toDbDate(startDate) },
    },
  });
  // Entries that would leave the year, and entries of other years that would fall inside it.
  const affectedEntries = await db.journalEntry.count({
    where: {
      OR: [
        { fiscalYearId: id, entryDate: { lt: toDbDate(startDate) } },
        { fiscalYearId: id, entryDate: { gt: toDbDate(endDate) } },
        {
          fiscalYearId: { not: id },
          entryDate: { gte: toDbDate(startDate), lte: toDbDate(endDate) },
        },
      ],
    },
  });
  const blockedReason =
    year.status !== "open" || year.lockedThrough !== null
      ? "締めまたは決算を進めた期の期間は変更できません"
      : next
        ? `第 ${next.no} 期があるため、期間は変更できません`
        : !check.ok
          ? check.message
          : overlap
            ? "ほかの会計期間と重なるため変更できません"
            : affectedEntries > 0
              ? "変更範囲に仕訳があります。仕訳を別の期へ移す変更はできません"
              : null;
  return {
    currentStartDate,
    startDate,
    currentEndDate,
    endDate,
    currentEndMonth,
    endMonth,
    affectedEntries,
    blockedReason,
  };
}

/** Shows the period and ledger impact before the owner confirms a change. */
export async function previewFiscalYearPeriod(
  db: Db,
  input: FiscalYearPeriodUpdateInput,
): Promise<FiscalYearPeriodPreview> {
  return inspectFiscalYearPeriod(db, fiscalYearPeriodUpdateSchema.parse(input));
}

/** Changes the period, the company's founding date and 決算月, and the open deadlines together. */
export async function updateFiscalYearPeriod(
  db: Db,
  input: FiscalYearPeriodUpdateInput,
  options: WriteOptions,
): Promise<void> {
  const data = fiscalYearPeriodUpdateSchema.parse(input);
  await runInTransaction(db, async (tx) => {
    // Payroll writes take their lock first and then reach the fiscal year: the same order here.
    await lockSettings(tx, "payroll");
    await lockSettings(tx, "company");
    await lockSettings(tx, "fiscalYears");
    await tx.$queryRaw`SELECT "id" FROM "fiscal_year" WHERE "id" = ${data.id} FOR UPDATE`;
    const preview = await inspectFiscalYearPeriod(tx, data);
    if (preview.blockedReason) throw new SettingsError(preview.blockedReason);
    const { currentStartDate, startDate, currentEndDate, endDate, currentEndMonth, endMonth } =
      preview;
    const startChanged = startDate !== currentStartDate;
    const endMonthChanged = endMonth !== currentEndMonth;
    if (!startChanged && !endMonthChanged && endDate === currentEndDate) return;

    await tx.fiscalYear.update({
      where: { id: data.id },
      data: { startDate: toDbDate(startDate), endDate: toDbDate(endDate) },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "fiscal_year.period_update",
      entity: "fiscal_year",
      entityId: data.id,
      before: { startDate: currentStartDate, endDate: currentEndDate, endMonth: currentEndMonth },
      after: { startDate, endDate, endMonth },
    });
    const company = await requireCompanyRow(tx);
    if (endMonthChanged) {
      await tx.company.update({
        where: { id: company.id },
        data: { fiscalYearStartMonth: fiscalYearStartMonthFromEndMonth(endMonth) },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "company.fiscal_year_end_month_update",
        entity: "company",
        entityId: company.id,
        before: { endMonth: currentEndMonth },
        after: { endMonth },
      });
    }
    if (startChanged) {
      await tx.company.update({
        where: { id: company.id },
        data: { foundedOn: toDbDate(startDate) },
      });
      await appendAuditLog(tx, {
        actor: options.actor,
        action: "company.founded_on_update",
        entity: "company",
        entityId: company.id,
        before: { foundedOn: fromDbDate(company.foundedOn) },
        after: { foundedOn: startDate },
      });
    }

    await syncCalendarItems(tx, options);
    if (startChanged) {
      await syncOfficerDeadlinesOnFounding(
        tx,
        { from: currentStartDate, to: startDate },
        options.actor,
      );
    }
  });
}
