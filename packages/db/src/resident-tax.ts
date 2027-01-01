import { parseCsvTable, decodeCsvBytes } from "@niho-finance/ledger";
import type { Money } from "@niho-finance/ledger";
import {
  residentTaxMonthly,
  residentTaxSlot,
  residentTaxYearMonth,
  yearMonthOf,
  type YearMonth,
} from "@niho-finance/payroll";
import { z } from "zod";
import type { ActionItem } from "./action-center";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import type { ActorOptions } from "./journal";
import { loadRuns } from "./payroll";
import { getPayrollSettings } from "./payroll-settings-read";
import { idField, nonNegativeYen, requiredText } from "./schemas";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const yearField = z.number().int().min(1900).max(9998);
const monthAmounts = z.array(nonNegativeYen("月の通知額")).length(12);
const municipalityField = requiredText("市区町村", 60).transform((value) =>
  value.normalize("NFKC"),
);
const noticeSchema = z.object({
  year: yearField,
  employeeId: idField("従業員"),
  municipality: municipalityField,
  annual: nonNegativeYen("年税額"),
  amounts: monthAmounts.optional(),
});
type NoticeInput = z.output<typeof noticeSchema>;

async function writeNotice(tx: Tx, input: NoticeInput, actor: string) {
  const { year, employeeId, municipality, annual, amounts } = input;
  const monthly = (amounts ?? residentTaxMonthly(annual)).map(String);
  const key = { year, employeeId };
  const where = { year_employeeId: key };
  const before = await tx.residentTaxYear.findUnique({ where });
  const record = await tx.residentTaxYear.upsert({
    where,
    create: { ...key, municipality, monthly },
    update: { municipality, monthly },
  });
  await appendAuditLog(tx, {
    actor,
    action: "resident_tax_year.save",
    entity: "resident_tax_year",
    entityId: `${year}:${employeeId}`,
    before: before ? { municipality: before.municipality, monthly: before.monthly } : null,
    after: { municipality: record.municipality, monthly: record.monthly },
  });
}

export async function saveResidentTaxNotice(db: Db, input: unknown, { actor }: ActorOptions) {
  const record = noticeSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await writeNotice(tx, record, actor);
  });
}

export async function saveResidentTaxDesignation(db: Db, input: unknown, { actor }: ActorOptions) {
  const { municipality: name, designation } = z
    .object({
      municipality: municipalityField,
      designation: requiredText("特別徴収の指定番号", 40),
    })
    .parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    await tx.residentTaxMunicipality.upsert({
      where: { name },
      create: { name, designation },
      update: { designation },
    });
    await appendAuditLog(tx, {
      actor,
      action: "resident_tax_municipality.save",
      entity: "resident_tax_municipality",
      entityId: name,
    });
  });
}

export const RESIDENT_TAX_COLUMNS = [
  "従業員",
  "市区町村",
  "年税額",
  "6月",
  "7月",
  "8月",
  "9月",
  "10月",
  "11月",
  "12月",
  "1月",
  "2月",
  "3月",
  "4月",
  "5月",
] as const;

export async function importResidentTaxNotices(
  db: Db,
  yearInput: unknown,
  bytes: Uint8Array,
  { actor }: ActorOptions,
) {
  const year = yearField.parse(yearInput);
  const [header, ...rows] = parseCsvTable(decodeCsvBytes(bytes).text);
  if (
    !rows.length ||
    rows.length > 100 ||
    !RESIDENT_TAX_COLUMNS.slice(0, 3).every(
      (value, i) => header?.[i]?.normalize("NFKC").trim() === value,
    )
  ) {
    throw new SettingsError("従業員、市区町村、年税額の順で CSV を作ってください");
  }
  const monthly = (header?.length ?? 0) > 3;
  if (
    monthly &&
    !RESIDENT_TAX_COLUMNS.every((value, i) => header?.[i]?.normalize("NFKC").trim() === value)
  ) {
    throw new SettingsError("月ごとの列は 6 月から翌年 5 月まで順に入れてください");
  }
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const employees = await tx.employee.findMany({
      where: { payrollReady: true },
      select: { id: true, name: true },
    });
    const imports = rows.map(([name, municipality, annual, ...amounts], i) => {
      const matches = employees.filter(
        (employee) => employee.name.normalize("NFKC").trim() === name?.normalize("NFKC").trim(),
      );
      const record = noticeSchema.safeParse({
        employeeId: matches.length === 1 ? matches[0]?.id : undefined,
        year,
        municipality,
        annual,
        amounts: monthly ? amounts : undefined,
      });
      if (!record.success)
        throw new SettingsError(`${i + 2} 行目の氏名・市区町村・通知額を確かめてください`);
      return record.data;
    });
    if (new Set(imports.map(({ employeeId }) => employeeId)).size !== imports.length) {
      throw new SettingsError("同じ従業員が複数行にいます");
    }
    for (const record of imports) await writeNotice(tx, record, actor);
    return imports.length;
  });
}

export async function residentTaxDefaults(db: Db, month: YearMonth) {
  const period = residentTaxYearMonth(month);
  const [notices, addresses] = await Promise.all([
    db.residentTaxYear.findMany({ where: { year: period.year } }),
    db.employeeAddressYear.findMany({
      where: { year: period.year },
      select: { employeeId: true, municipality: true },
    }),
  ]);
  return {
    amounts: new Map(
      notices.map(({ employeeId, monthly }) => [
        employeeId,
        monthAmounts.parse(monthly)[period.index]!,
      ]),
    ),
    municipalities: new Map([
      ...addresses.map(({ employeeId, municipality }) => [employeeId, municipality] as const),
      ...notices.map(({ employeeId, municipality }) => [employeeId, municipality] as const),
    ]),
  };
}

export async function advanceOpenResidentTaxDeadline(tx: Tx, month: YearMonth, actor: string) {
  const before = residentTaxSlot(month, true);
  const after = residentTaxSlot(month, false);
  const item = await tx.calendarItem.findFirst({
    where: {
      ruleKey: before.ruleKey,
      fiscalYearId: null,
      completedAt: null,
      dueDate: { gt: toDbDate(after.dueDate) },
    },
  });
  if (!item) return;
  await tx.calendarItem.update({
    where: { id: item.id },
    data: {
      dueDate: toDbDate(after.dueDate),
      note: "納期の特例の失効月までの分。市区町村へ変更の届出を行います。",
    },
  });
  await appendAuditLog(tx, {
    actor,
    action: "calendar_item.update",
    entity: "calendar_item",
    entityId: item.id,
    before: { dueDate: fromDbDate(item.dueDate) },
    after: { dueDate: after.dueDate },
  });
}

export async function loadResidentTaxYear(db: Db, year: number) {
  const [notices, municipalities, employees, runs, settings] = await Promise.all([
    db.residentTaxYear.findMany({ where: { year } }),
    db.residentTaxMunicipality.findMany(),
    db.employee.findMany({
      where: { payrollReady: true },
      select: { id: true, name: true, isActive: true, leftOn: true, hiredOn: true },
      orderBy: { name: "asc" },
    }),
    loadRuns(db),
    getPayrollSettings(db),
  ]);
  const names = new Map(employees.map(({ id, name }) => [id, name]));
  const designations = new Map(municipalities.map(({ name, designation }) => [name, designation]));
  const sourceIds = runs.filter((run) => residentTaxYearMonth(run.payMonth).year === year);
  const ledger = await db.journalEntry.findMany({
    where: { id: { in: sourceIds.map(({ row }) => row.payEntryId) }, status: "posted" },
    select: { id: true },
  });
  const posted = new Set(ledger.map(({ id }) => id));
  const deadlines = await db.calendarItem.findMany({
    where: { fiscalYearId: null, ruleKey: { startsWith: "payroll.resident_tax." } },
  });
  const deadlinesByKey = new Map(deadlines.map((entry) => [entry.ruleKey, entry]));
  const payments = new Map<
    string,
    {
      dueDate: string;
      paid: boolean;
      breakdown: Map<string, Money>;
      months: { month: YearMonth; total: Money }[];
    }
  >();
  for (const run of sourceIds) {
    if (!posted.has(run.row.payEntryId) || run.summary.residentTax === 0n) continue;
    const slot = residentTaxSlot(run.payMonth, run.row.residentTaxSpecialDue);
    const actual = deadlinesByKey.get(slot.ruleKey);
    const group = payments.get(slot.ruleKey) ?? {
      dueDate: actual ? fromDbDate(actual.dueDate) : slot.dueDate,
      paid: Boolean(actual?.completedAt),
      breakdown: new Map<string, Money>(),
      months: [] as { month: YearMonth; total: Money }[],
    };
    group.months.push({ month: run.payMonth, total: run.summary.residentTax });
    for (const { input, result } of run.items) {
      if (result.residentTax === 0n) continue;
      const place = input.residentTaxMunicipality ?? "";
      group.breakdown.set(place, (group.breakdown.get(place) ?? 0n) + result.residentTax);
    }
    payments.set(slot.ruleKey, group);
  }
  const today = todayInJapan();
  const headcount = employees.filter(
    ({ isActive, leftOn, hiredOn }) =>
      isActive &&
      (!leftOn || fromDbDate(leftOn) >= today) &&
      (!hiredOn || fromDbDate(hiredOn) <= today),
  ).length;
  return {
    special:
      headcount < 10 &&
      (settings.residentTaxSpecialDue ?? runs.at(-1)?.row.residentTaxSpecialDue ?? false),
    specialUnavailable:
      headcount >= 10 &&
      (settings.residentTaxSpecialDue ?? runs.at(-1)?.row.residentTaxSpecialDue ?? false),
    employees: employees.filter(({ isActive }) => isActive),
    notices: notices
      .map(({ employeeId, municipality, monthly }) => ({
        employeeId,
        municipality,
        designation: designations.get(municipality) ?? null,
        name: names.get(employeeId) ?? "",
        amounts: monthAmounts.parse(monthly),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "ja")),
    payments: [...payments.entries()]
      .map(([key, { dueDate, paid, breakdown, months }]) => ({
        key,
        dueDate,
        paid,
        months,
        breakdown: [...breakdown.entries()]
          .sort(([a], [b]) => a.localeCompare(b, "ja"))
          .map(([municipality, amount]) => ({
            municipality,
            amount,
            designation: designations.get(municipality) ?? null,
          })),
      }))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
  };
}

export async function residentTaxActionItems(
  db: Db,
  today = todayInJapan(),
): Promise<ActionItem[]> {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  if (month !== 5 && month !== 6) return [];
  const [missing, june] = await Promise.all([
    db.employee.count({
      where: {
        payrollReady: true,
        isActive: true,
        residentTax: { gt: 0n },
        residentTaxYears: { none: { year } },
      },
    }),
    db.payrollRun.findUnique({ where: { payMonth: `${year}-06` }, select: { id: true } }),
  ]);
  if (june || missing === 0) return [];
  return [
    {
      key: `resident-tax:${year}`,
      category: "payment",
      kind: "problem",
      date: today,
      title: "住民税の通知書の額を入れる",
      status: "6 月の支給まで",
      label: "住民税を開く",
      href: `/payroll/annual/resident-tax?year=${year}`,
    },
  ];
}

export function taxYearForDate(now: Date) {
  return residentTaxYearMonth(yearMonthOf(todayInJapan(now))).year;
}
