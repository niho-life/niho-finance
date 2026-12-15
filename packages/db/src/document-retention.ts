import {
  addDays,
  corporateTaxDueDate,
  isCalendarDate,
  monthPeriodEnd,
  type CalendarDate,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { runInTransaction } from "./transaction";

export async function listDocumentRetentionYears(db: Db) {
  const years = await db.fiscalYear.findMany({
    orderBy: { startDate: "desc" },
    select: {
      id: true,
      no: true,
      startDate: true,
      endDate: true,
      documentRetention: { select: { filingDueDate: true, taxLoss: true } },
    },
  });
  return years.map((year) => ({
    id: year.id,
    no: year.no,
    startDate: fromDbDate(year.startDate),
    endDate: fromDbDate(year.endDate),
    filingDueDate: fromDbDateOrNull(year.documentRetention?.filingDueDate ?? null),
    taxLoss: year.documentRetention?.taxLoss ?? null,
  }));
}

type RetentionYear = Awaited<ReturnType<typeof listDocumentRetentionYears>>[number];

export function evidenceRetention(
  date: CalendarDate | null,
  years: readonly RetentionYear[],
): { date: CalendarDate; estimated: boolean } | null {
  const year = date && years.find((year) => year.startDate <= date && date <= year.endDate);
  if (!year) return null;
  const dueDate = year.filingDueDate ?? corporateTaxDueDate(year.endDate);
  return {
    date: monthPeriodEnd(addDays(dueDate, 1), year.taxLoss === false ? 7 * 12 : 10 * 12),
    estimated: year.filingDueDate === null || year.taxLoss === null,
  };
}

export async function saveDocumentRetentionYear(
  db: Db,
  id: string,
  input: { filingDueDate: unknown; taxLoss: unknown },
  actor: string,
): Promise<void> {
  const filingDueDate = input.filingDueDate === "" ? null : input.filingDueDate;
  const taxLoss = input.taxLoss === "" ? null : input.taxLoss;
  if (filingDueDate !== null && !isCalendarDate(filingDueDate)) {
    throw new SettingsError("申告期限を正しい日付で入力してください");
  }
  if (taxLoss !== null && taxLoss !== "yes" && taxLoss !== "no") {
    throw new SettingsError("欠損金の有無を選んでください");
  }
  await runInTransaction(db, async (tx) => {
    const [year] = await tx.$queryRaw<{ end: Date }[]>`
      SELECT end_date AS "end"
      FROM fiscal_year WHERE id = ${id} FOR UPDATE
    `;
    if (!year) throw new SettingsError("事業年度が見つかりません");
    if (filingDueDate !== null && filingDueDate < fromDbDate(year.end)) {
      throw new SettingsError("申告期限は期末日以降の日付を入力してください");
    }
    const saved = await tx.documentRetention.findUnique({ where: { fiscalYearId: id } });
    const before = {
      filingDueDate: fromDbDateOrNull(saved?.filingDueDate ?? null),
      taxLoss: saved?.taxLoss ?? null,
    };
    const after = { filingDueDate, taxLoss: taxLoss === null ? null : taxLoss === "yes" };
    if (before.filingDueDate === after.filingDueDate && before.taxLoss === after.taxLoss) return;
    const data = {
      filingDueDate: filingDueDate === null ? null : toDbDate(filingDueDate),
      taxLoss: after.taxLoss,
    };
    await tx.documentRetention.upsert({
      where: { fiscalYearId: id },
      create: { fiscalYearId: id, ...data },
      update: data,
    });
    await appendAuditLog(tx, {
      actor,
      action: "document.retention.update",
      entity: "fiscal_year",
      entityId: id,
      before,
      after,
    });
  });
}
