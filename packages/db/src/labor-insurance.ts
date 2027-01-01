import { addDays } from "@niho-finance/ledger";
import {
  laborInsuranceYearEnd,
  laborDueDates,
  projectLaborWages,
  WORKERS_COMPENSATION_INDUSTRIES,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { todayInJapan, fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { Prisma } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";
import { enabledFeatures, featureColumns } from "./company-features";

const companyFields = {
  id: true,
  name: true,
  address: true,
  laborInsuranceNumber: true,
  payrollEnabled: true,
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
  return db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { ...featureColumns, ...companyFields },
  });
}

async function hires(db: Db) {
  const rows = await db.employee.findMany({
    where: { payrollReady: true, kind: "employee", hiredOn: { not: null } },
    orderBy: [{ hiredOn: "asc" }, { id: "asc" }],
    select: {
      hiredOn: true,
      leftOn: true,
      basePay: true,
      commuteAllowance: true,
      commuteDaily: true,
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
  const [company, employees, calendar] = await Promise.all([
    getLaborInsuranceSettings(db),
    hires(db),
    db.calendarItem.findMany({
      where: { fiscalYearId: null, ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
    }),
  ]);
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
      employee.basePay + employee.commuteAllowance * (employee.commuteDaily ? 20n : 1n),
      employee.hiredOn,
      end,
    );
    laborWages += wages;
    if (employee.employmentInsured) employmentWages += wages;
  }

  const filings = filingTypes.map((filing) => {
    const start = filing.key === "employment" ? employmentOn : establishedOn;
    const registered = Boolean(
      company.laborInsuranceNumber ||
      (filing.key === "employment" && company.employmentOfficeNumber),
    );
    const ruleKey = LABOR_INSURANCE_FILING_PREFIX + filing.key;
    const completed =
      registered || Boolean(calendar.find((row) => row.ruleKey === ruleKey)?.completedAt);
    return {
      ...filing,
      ruleKey,
      dueDate: start ? addDays(start, filing.days) : null,
      completed,
      registered,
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
  await syncLaborRenewalDates(tx, actor);
  const rows = await tx.calendarItem.findMany({
    where: { fiscalYearId: null, ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
  });
  for (const filing of basis.filings) {
    const existing = rows.find((row) => row.ruleKey === filing.ruleKey);
    const due = filing.dueDate;
    if (existing?.completedAt) {
      if (!due || filing.registered) continue;
      const completion = await tx.auditLog.findFirst({
        where: { entity: "calendar_item", entityId: existing.id, action: "calendar_item.complete" },
        orderBy: [{ at: "desc" }, { id: "desc" }],
      });
      if (completion?.reason !== "対象の入社日なし") continue;
      const reopened = await tx.calendarItem.update({
        where: { id: existing.id },
        data: {
          completedAt: null,
          completedBy: null,
          dueDate: toDbDate(due),
          lastNotifiedOn: null,
        },
      });
      await appendAuditLog(tx, {
        actor,
        entity: "calendar_item",
        entityId: existing.id,
        action: "calendar_item.reopen",
        before: existing,
        after: reopened,
        reason: "対象の入社日を再登録",
      });
      continue;
    }
    if (!existing && (!due || filing.registered)) continue;
    const completed = filing.registered || !due;
    if (existing && !completed && fromDbDate(existing.dueDate) === due) continue;
    const after = existing
      ? await tx.calendarItem.update({
          where: { id: existing.id },
          data: completed
            ? { completedAt: new Date(), completedBy: actor }
            : { dueDate: toDbDate(due), lastNotifiedOn: null },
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
      reason: completed
        ? filing.registered
          ? "事業所の保険番号を記録"
          : "対象の入社日なし"
        : null,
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
    // The company row is written here and by changes that then reach the labour filings: the
    // company lock comes first, or the two would wait for each other.
    await lockSettings(tx, "company");
    await lockSettings(tx, "initialLaborInsurance");
    const before = await getLaborInsuranceSettings(tx);
    if (!before) throw new SettingsError("会社情報を登録してください");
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

/** The first hire: the day the insurance began, as in the first filings. */
export async function laborStart(db: Db) {
  const first = await db.employee.findFirst({
    where: { payrollReady: true, kind: "employee", hiredOn: { not: null } },
    orderBy: { hiredOn: "asc" },
    select: { hiredOn: true },
  });
  return fromDbDateOrNull(first?.hiredOn ?? null);
}

export const RENEWAL_PREFIX = "payroll.labor_renewal.";
export function laborRenewalHref(ruleKey: string | null) {
  const year = ruleKey?.match(/^payroll\.labor_renewal\.(\d{4})\.[123]$/)?.[1];
  return year ? `/payroll/annual/labor-insurance?year=${year}` : null;
}

/** The year the insurance began is declared with the first estimate, not here. */
export function renewalApplies(year: number, startedOn: string | null) {
  return !startedOn || startedOn < `${year}-04-01`;
}

export async function showLaborRenewals(db: Db, rows: readonly { ruleKey: string | null }[]) {
  if (!rows.some((row) => laborRenewalHref(row.ruleKey))) return false;
  const company = await getLaborInsuranceSettings(db);
  return Boolean(enabledFeatures(company).payroll && company?.laborInsuranceNumber);
}

export async function syncLaborRenewalDates(
  tx: Prisma.TransactionClient,
  actor: string,
  requestedYear?: number,
) {
  await lockSettings(tx, "initialLaborInsurance");
  const company = await getLaborInsuranceSettings(tx);
  const existing = await tx.calendarItem.findMany({
    where: { fiscalYearId: null, ruleKey: { startsWith: RENEWAL_PREFIX } },
  });
  const years = new Set<number>();
  if (enabledFeatures(company).payroll && company?.laborInsuranceNumber) {
    const today = todayInJapan();
    const current = Number(today.slice(0, 4)) - (today.slice(5, 7) < "04" ? 1 : 0);
    // A company that starts here after the due date has filed this year elsewhere.
    if (today <= laborDueDates(current)[0]!) years.add(current);
    if (requestedYear) years.add(requestedYear);
    const fiscal = await tx.fiscalYear.findMany({
      where: { endDate: { gte: toDbDate(today) } },
      select: { endDate: true },
    });
    for (const { endDate } of fiscal) {
      const last = fromDbDate(endDate);
      const end = Number(last.slice(0, 4)) - (last.slice(5, 7) < "07" ? 1 : 0);
      for (let year = current + 1; year <= end; year++) years.add(year);
    }
    for (const row of existing) years.add(Number(row.ruleKey!.split(".")[2]));
    const startedOn = await laborStart(tx);
    for (const year of years) if (!renewalApplies(year, startedOn)) years.delete(year);
  }
  const wanted = new Map<string, { title: string; dueDate: Date }>();
  const savedYears = await tx.laborInsuranceYear.findMany({
    where: { year: { in: [...years] } },
    orderBy: { version: "asc" },
    select: { year: true, installments: true },
  });
  const installments = new Map(savedYears.map((row) => [row.year, row.installments]));
  for (const year of years) {
    laborDueDates(year)
      .slice(0, installments.get(year) ? 3 : 1)
      .forEach((date, index) => {
        wanted.set(`${RENEWAL_PREFIX}${year}.${index + 1}`, {
          title: `${year}年度 労働保険の年度更新・第${index + 1}期`,
          dueDate: toDbDate(date),
        });
      });
  }
  for (const row of existing) {
    const key = row.ruleKey!;
    const target = wanted.get(key);
    wanted.delete(key);
    const removed = row.completedAt && row.completedBy === "labor-renewal";
    if (target ? !removed : Boolean(row.completedAt)) continue;
    const after = await tx.calendarItem.update({
      where: { id: row.id },
      data: {
        completedAt: target ? null : new Date(),
        completedBy: target ? null : "labor-renewal",
        lastNotifiedOn: null,
      },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "calendar_item",
      entityId: row.id,
      action: target ? "calendar_item.reopen" : "calendar_item.complete",
      before: row,
      after,
    });
  }
  for (const [ruleKey, data] of wanted) {
    const after = await tx.calendarItem.create({
      data: { id: newId(), ruleKey, kind: "filing", ...data },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "calendar_item",
      entityId: after.id,
      action: "calendar_item.create",
      after,
    });
  }
}
