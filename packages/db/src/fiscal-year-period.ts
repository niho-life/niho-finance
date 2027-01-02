/**
 * 「期間を編集」 (10-settings-and-setup §4.2): the dates of the last fiscal year while it is open and
 * unlocked. 第 1 期 starts on the founding date, so that date is corrected here as well. The period,
 * the company (founding date and 決算月) and the open deadlines counted from them change in one
 * transaction; journal entries never move.
 */
import {
  checkFiscalYearPeriod,
  isFoundingYear,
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
} from "./schemas/settings";
import { readPreBookTax, requireCompanyRow } from "./settings-read";
import { type WriteOptions } from "./settings";
import { lockSettings, runInTransaction } from "./transaction";

export interface FiscalYearPeriodPreview {
  currentNo?: number;
  no?: number;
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
  { id, foundedOn, endDate, startDate: requestedStart, no: requestedNo }: FiscalYearPeriodUpdate,
): Promise<FiscalYearPeriodPreview> {
  const [year, company] = await Promise.all([
    db.fiscalYear.findUnique({ where: { id } }),
    requireCompanyRow(db),
  ]);
  if (!year) throw new SettingsError("会計期間が見つかりません。画面を読み込み直してください");
  const currentStartDate = fromDbDate(year.startDate);
  const founded = fromDbDate(company.foundedOn);
  const founding = isFoundingYear({ ...year, startDate: currentStartDate }, founded);
  const first = await db.fiscalYear.findFirst({ orderBy: { no: "asc" } });
  const no = requestedNo ?? year.no;
  const startDate = foundedOn ?? requestedStart ?? currentStartDate;
  if (!founding && foundedOn)
    throw new SettingsError("設立日を期の開始日と一緒に変えられるのは第 1 期だけです", {
      field: "foundedOn",
    });
  if (founding && (requestedStart || requestedNo !== undefined))
    throw new SettingsError("開始日の変更方法を確認してください");
  if (!founding && (startDate !== currentStartDate || no !== year.no)) {
    if (first?.id !== id)
      throw new SettingsError("開始日と期の番号を変えられるのは最初の期だけです");
    if (startDate <= founded) throw new SettingsError("開始日は設立日より後にしてください");
    const { years, losses } = readPreBookTax(company.preBookTax);
    if (years.length || losses.length)
      throw new SettingsError("導入前の期の入力を消してから、期間を変更してください");
    if (await db.journalEntry.count({ where: { fiscalYearId: id } }))
      throw new SettingsError("仕訳があるため開始日と期の番号は変更できません");
  }
  if (
    first?.id === id &&
    (startDate !== currentStartDate || no !== year.no) &&
    (await db.fixedAsset.count({ where: { voidedAt: null } }))
  ) {
    throw new SettingsError("固定資産があるため開始日と期の番号は変更できません");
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
    ...(no !== year.no ? { currentNo: year.no, no } : {}),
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
    const foundingChanged = startChanged && data.foundedOn !== undefined;
    const endMonthChanged = endMonth !== currentEndMonth;
    if (
      preview.no === preview.currentNo &&
      !startChanged &&
      !endMonthChanged &&
      endDate === currentEndDate
    )
      return;

    await tx.fiscalYear.update({
      where: { id: data.id },
      data: { no: preview.no, startDate: toDbDate(startDate), endDate: toDbDate(endDate) },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "fiscal_year.period_update",
      entity: "fiscal_year",
      entityId: data.id,
      before: {
        ...(preview.currentNo ? { no: preview.currentNo } : {}),
        startDate: currentStartDate,
        endDate: currentEndDate,
        endMonth: currentEndMonth,
      },
      after: { ...(preview.no ? { no: preview.no } : {}), startDate, endDate, endMonth },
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
    if (foundingChanged) {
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
    if (foundingChanged) {
      await syncOfficerDeadlinesOnFounding(
        tx,
        { from: currentStartDate, to: startDate },
        options.actor,
      );
    }
  });
}
