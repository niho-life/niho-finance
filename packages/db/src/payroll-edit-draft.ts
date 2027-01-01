import {
  addDays,
  addMonthsClamped,
  dateParts,
  isCalendarDate,
  lastDayOfMonth,
  type CalendarDate,
} from "@niho-finance/ledger";
import { isYearMonth, yearMonthLabel, yearMonthOf } from "@niho-finance/payroll";
import { z } from "zod";
import type { ActionItem } from "./action-center";
import type { Db } from "./audit";
import { fromDbDate, fromDbDateOrNull } from "./dates";
import { SettingsError } from "./errors";
import { lockSettings, runInTransaction } from "./transaction";

const field = z.string().max(120);
const payrollEditDraft = z.object({
  paymentDate: field,
  wageCutoffDate: field,
  daysOff: field,
  extraWorkdays: field,
  premiumTiming: z.enum(["same_month", "next_month"]),
  payFromWalletId: field,
  withholdingSpecialDue: z.boolean(),
  residentTaxSpecialDue: z.boolean(),
  items: z
    .array(
      z.object({
        employeeId: field,
        allowances: z.array(z.object({ id: field, amount: field })).max(100),
        taxablePay: field,
        afterLeave: z.boolean().optional(),
        commuteDaily: z.boolean().optional(),
        payType: z.enum(["monthly", "hourly", "daily"]).optional(),
        salaryCorrection: field.optional(),
        commuteAllowance: field,
        residentTax: field,
        incomeTaxAdjustment: field,
        socialInsuranceAdjustment: field,
        adjustmentNote: z.string().max(500),
      }),
    )
    .max(1000),
});

export async function getPayrollEditDraft(db: Db, payMonth: string) {
  const row = await db.payrollEditDraft.findUnique({ where: { payMonth } });
  if (!row) return null;
  const parsed = payrollEditDraft.safeParse(row.input);
  return parsed.success ? { draft: parsed.data, revision: row.revision } : null;
}

export function savePayrollEditDraft(db: Db, payMonth: string, input: unknown, revision: number) {
  if (!isYearMonth(payMonth)) throw new SettingsError("支給月を確認してください");
  const draft = payrollEditDraft.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    if (await tx.payrollRun.findFirst({ where: { payMonth }, select: { id: true } })) {
      throw new SettingsError("この月の支給は確定済みです");
    }
    const where = { payMonth };
    const before = await tx.payrollEditDraft.findUnique({ where, select: { revision: true } });
    if ((before?.revision ?? 0) !== revision) {
      throw new SettingsError("別の画面で下書きが更新されました。読み込み直してください");
    }
    const row = await tx.payrollEditDraft.upsert({
      where,
      create: { payMonth, input: draft, revision: 1 },
      update: { input: draft, revision: { increment: 1 } },
    });
    return row.revision;
  });
}

export async function pendingPayrollMonths(db: Db, today: CalendarDate) {
  const current = yearMonthOf(today);
  const [runs, draftRows, employees, company] = await Promise.all([
    db.payrollRun.findMany({
      orderBy: { payMonth: "asc" },
      select: { payMonth: true, paymentDate: true },
    }),
    db.payrollEditDraft.findMany({ select: { payMonth: true, input: true } }),
    db.employee.findMany({
      where: { payrollReady: true, isActive: true },
      select: { hiredOn: true, leftOn: true },
    }),
    db.fiscalYear.findFirst({ orderBy: { no: "asc" }, select: { startDate: true } }),
  ]);
  if (!employees.length) return [];
  const firstRun = runs[0]?.payMonth;
  const began = firstRun ?? (company ? yearMonthOf(fromDbDate(company.startDate)) : current);
  const confirmed = new Set(runs.map(({ payMonth }) => payMonth));
  const drafts = new Map(
    draftRows.map(({ payMonth, input }) => [payMonth, payrollEditDraft.safeParse(input)]),
  );
  const candidates = Array.from({ length: 12 }, (_, index) =>
    yearMonthOf(addMonthsClamped(`${current}-01`, -index)),
  );
  return candidates.flatMap((month) => {
    if (
      month < began ||
      confirmed.has(month) ||
      !employees.some(({ hiredOn, leftOn }) => {
        const hired = fromDbDateOrNull(hiredOn);
        const left = fromDbDateOrNull(leftOn);
        return (!hired || hired.slice(0, 7) <= month) && (!left || left.slice(0, 7) >= month);
      })
    )
      return [];
    const last = [...runs].reverse().find((run) => run.payMonth < month);
    const { year, month: monthNo } = dateParts(`${month}-01`);
    const paidDay = last ? dateParts(fromDbDate(last.paymentDate)).day : 25;
    const day = Math.min(paidDay, dateParts(lastDayOfMonth(year, monthNo)).day);
    const fallback = addDays(
      lastDayOfMonth(year, monthNo),
      day - dateParts(lastDayOfMonth(year, monthNo)).day,
    );
    const saved = drafts.get(month);
    const paymentDate =
      saved?.success &&
      saved.data.paymentDate.startsWith(month) &&
      isCalendarDate(saved.data.paymentDate)
        ? saved.data.paymentDate
        : fallback;
    return [{ month, paymentDate }];
  });
}

export async function payrollUnconfirmedActions(
  db: Db,
  today: CalendarDate,
): Promise<ActionItem[]> {
  return (await pendingPayrollMonths(db, today))
    .filter(({ paymentDate }) => paymentDate <= addDays(today, 7))
    .map(({ month, paymentDate }) => ({
      key: `unconfirmed-payroll:${month}`,
      kind: "deadline",
      category: "deadline",
      date: paymentDate,
      dueDate: paymentDate,
      title: `${yearMonthLabel(month)}の給与`,
      status: "未確定",
      label: "給与を確定する",
      href: `/payroll/runs/new?month=${month}`,
    }));
}
