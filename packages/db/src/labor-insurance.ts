import { addDays, type CalendarDate } from "@niho-finance/ledger";
import {
  laborInsuranceYearEnd,
  projectLaborWages,
  WORKERS_COMPENSATION_INDUSTRIES,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { Prisma } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";

const companyFields = {
  id: true,
  name: true,
  address: true,
  laborInsuranceNumber: true,
  employmentOfficeNumber: true,
  workersCompensationIndustry: true,
} as const;

export const LABOR_INSURANCE_FILING_PREFIX = "labor-insurance.initial.";
export const LABOR_INSURANCE_FILING_PATH = "/payroll/employees/labor-insurance";
const filingTypes = [
  { key: "establishment", title: "労働保険の保険関係成立届", office: "労働基準監督署", days: 10 },
  {
    key: "premium",
    title: "労働保険の概算保険料申告・納付",
    office: "労働基準監督署・労働局・金融機関",
    days: 50,
  },
  { key: "employment", title: "雇用保険の適用事業所設置届", office: "ハローワーク", days: 10 },
] as const;

export function getLaborInsuranceSettings(db: Db) {
  return db.company.findFirst({ orderBy: { createdAt: "asc" }, select: companyFields });
}

async function hires(db: Db) {
  const rows = await db.employee.findMany({
    where: { kind: "employee", hiredOn: { not: null } },
    orderBy: [{ hiredOn: "asc" }, { id: "asc" }],
    select: {
      hiredOn: true,
      leftOn: true,
      basePay: true,
      commuteAllowance: true,
      employmentInsured: true,
    },
  });
  return rows.map((row) => ({
    ...row,
    hiredOn: fromDbDate(row.hiredOn!),
    leftOn: fromDbDateOrNull(row.leftOn),
  }));
}

export async function loadInitialLaborFilings(db: Db) {
  const [company, employees] = await Promise.all([getLaborInsuranceSettings(db), hires(db)]);
  if (!company) return null;
  const establishedOn = employees[0]?.hiredOn ?? null;
  const employmentOn = employees.find((row) => row.employmentInsured)?.hiredOn ?? null;
  const yearEnd = establishedOn && laborInsuranceYearEnd(establishedOn);
  const planned = yearEnd ? employees.filter((employee) => employee.hiredOn <= yearEnd) : [];
  let laborWages = 0n;
  let employmentWages = 0n;
  for (const employee of planned) {
    const end = employee.leftOn && employee.leftOn < yearEnd! ? employee.leftOn : yearEnd!;
    const wages = projectLaborWages(
      employee.basePay + employee.commuteAllowance,
      employee.hiredOn,
      end,
    );
    laborWages += wages;
    if (employee.employmentInsured) employmentWages += wages;
  }

  const filings = filingTypes.map((filing) => {
    const start = filing.key === "employment" ? employmentOn : establishedOn;
    const completed = Boolean(
      company.laborInsuranceNumber ||
      (filing.key === "employment" && company.employmentOfficeNumber),
    );
    return {
      ...filing,
      ruleKey: LABOR_INSURANCE_FILING_PREFIX + filing.key,
      dueDate: start ? addDays(start, filing.days) : null,
      completed,
    };
  });
  return {
    company,
    establishedOn,
    employmentOn,
    yearEnd,
    filings,
    laborWages,
    employmentWages,
    laborCount: planned.length,
    employmentCount: planned.filter((person) => person.employmentInsured).length,
  };
}

/** Company-wide rules stay outside the fiscal-year lifecycle. */
export async function syncInitialLaborFilings(tx: Prisma.TransactionClient, actor: string) {
  await lockSettings(tx, "initialLaborInsurance");
  const basis = await loadInitialLaborFilings(tx);
  if (!basis) return;
  const rows = await tx.calendarItem.findMany({
    where: { fiscalYearId: null, ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
  });
  for (const filing of basis.filings) {
    const existing = rows.find((row) => row.ruleKey === filing.ruleKey);
    if (existing?.completedAt) continue;
    const due = filing.dueDate;
    if (!existing && (!due || filing.completed)) continue;
    const completed = filing.completed || !due;
    if (existing && !completed && fromDbDate(existing.dueDate) === due) continue;
    const after = existing
      ? await tx.calendarItem.update({
          where: { id: existing.id },
          data: completed
            ? { completedAt: new Date(), completedBy: actor }
            : { dueDate: toDbDate(due!), lastNotifiedOn: null },
        })
      : await tx.calendarItem.create({
          data: {
            id: newId(),
            ruleKey: filing.ruleKey,
            kind: "filing",
            title: filing.title,
            note: filing.office,
            dueDate: toDbDate(due!),
          },
        });
    await appendAuditLog(tx, {
      actor,
      entity: "calendar_item",
      entityId: after.id,
      action: existing
        ? completed
          ? "calendar_item.complete"
          : "calendar_item.update"
        : "calendar_item.create",
      before: existing,
      after,
      reason: completed ? (filing.completed ? "事業所の保険番号を記録" : "対象の入社日なし") : null,
    });
  }
}

const number = (length: number, label: string) =>
  z
    .string()
    .transform((value) =>
      value
        .normalize("NFKC")
        .trim()
        .replace(/[\s-]+/g, ""),
    )
    .refine(
      (value) => value === "" || (value.length === length && /^\d+$/.test(value)),
      `${label}は ${length} 桁の数字を入力してください`,
    )
    .transform((value) => value || null);

const settings = z.object({
  laborInsuranceNumber: number(14, "労働保険番号"),
  employmentOfficeNumber: number(11, "雇用保険の事業所番号"),
  workersCompensationIndustry: z
    .string()
    .refine(
      (code) =>
        code === "" || WORKERS_COMPENSATION_INDUSTRIES.some((industry) => industry.code === code),
      "労災保険の事業の種類を選んでください",
    )
    .transform((value) => value || null),
});

export function saveLaborInsuranceSettings(db: Db, input: unknown, actor: string) {
  const data = settings.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "initialLaborInsurance");
    const before = await getLaborInsuranceSettings(tx);
    if (!before) throw new SettingsError("事業所を登録してください");
    if (Object.entries(data).every(([key, value]) => before[key as keyof typeof data] === value))
      return;
    const after = await tx.company.update({
      where: { id: before.id },
      data,
      select: companyFields,
    });
    await appendAuditLog(tx, {
      actor,
      action: "company.labor_insurance",
      entity: "company",
      entityId: before.id,
      before,
      after,
    });
    await syncInitialLaborFilings(tx, actor);
  });
}
