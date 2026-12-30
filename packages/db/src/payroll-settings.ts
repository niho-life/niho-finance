import {
  EMPLOYMENT_INSURANCE_BUSINESSES,
  KENPO_BRANCHES,
  INSURANCE_SETTINGS_REQUIRED,
  MINUTES_PER_MONTH,
  type InsuranceSettings,
  PRORATION_MODES,
  type ProrationMode,
} from "@niho-finance/payroll";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import type { ActorOptions } from "./journal";
import { idField, nonNegativeYen, requiredText } from "./schemas";
import { lockSettings, runInTransaction } from "./transaction";

interface PayrollSettingsValues {
  averageWorkMinutes: number | null;
  kenpoPrefecture: string | null;
  employmentInsuranceBusiness: InsuranceSettings["employmentInsuranceBusiness"] | null;
  proration: ProrationMode;
  weekdays: number[];
  retiredPaperOnly: boolean;
  residentTaxSpecialDue: boolean | null;
  withholdingSpecialDue: boolean | null;
}

const INITIAL_SETTINGS: PayrollSettingsValues = {
  averageWorkMinutes: null,
  kenpoPrefecture: null,
  employmentInsuranceBusiness: null,
  proration: "calendar",
  weekdays: [1, 2, 3, 4, 5],
  retiredPaperOnly: false,
  residentTaxSpecialDue: null,
  withholdingSpecialDue: null,
};

export async function getPayrollSettings(db: Db): Promise<PayrollSettingsValues> {
  const row = await db.payrollSettings.findUnique({ where: { id: 1 } });
  return row
    ? {
        averageWorkMinutes: row.averageWorkMinutes,
        kenpoPrefecture: row.kenpoPrefecture,
        employmentInsuranceBusiness: row.employmentInsuranceBusiness,
        proration: row.proration,
        weekdays: row.weekdays,
        retiredPaperOnly: row.retiredPaperOnly,
        residentTaxSpecialDue: row.residentTaxSpecialDue,
        withholdingSpecialDue: row.withholdingSpecialDue,
      }
    : INITIAL_SETTINGS;
}

export function requireInsuranceSettings(settings: PayrollSettingsValues): InsuranceSettings {
  const { kenpoPrefecture, employmentInsuranceBusiness } = settings;
  if (!kenpoPrefecture || !employmentInsuranceBusiness)
    throw new SettingsError(INSURANCE_SETTINGS_REQUIRED);
  return { kenpoPrefecture, employmentInsuranceBusiness };
}

export function checkPreviewInsurance(
  tables: { kenpo?: { prefecture: string }; employment?: { businessType: string } } | undefined,
  insurance: InsuranceSettings,
) {
  if (
    (tables?.kenpo && tables.kenpo.prefecture !== insurance.kenpoPrefecture) ||
    (tables?.employment && tables.employment.businessType !== insurance.employmentInsuranceBusiness)
  ) {
    throw new SettingsError("保険料率の設定が変わりました。もう一度計算してから確定してください");
  }
}

export async function listPayrollAllowances(db: Db, includeInactive = false) {
  return db.allowance.findMany({
    where: includeInactive ? {} : { isActive: true },
    include: { employeeAllowances: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

const settingsSchema = z.object({
  averageWorkMinutes: z.number().int().min(1).max(MINUTES_PER_MONTH).nullish(),
  kenpoPrefecture: z
    .string()
    .refine(
      (code) => KENPO_BRANCHES.some((branch) => branch.prefecture === code),
      "健康保険の支部を選んでください",
    )
    .nullish(),
  employmentInsuranceBusiness: z.enum(EMPLOYMENT_INSURANCE_BUSINESSES).nullish(),
  proration: z.enum(PRORATION_MODES),
  retiredPaperOnly: z.boolean().optional(),
  residentTaxSpecialDue: z.boolean().optional(),
  withholdingSpecialDue: z.boolean().optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
});

export async function savePayrollSettings(db: Db, input: unknown, { actor }: ActorOptions) {
  const settings = settingsSchema.parse(input);
  const data = { ...settings, weekdays: [...new Set(settings.weekdays)].sort() };
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "payroll");
    const before = await getPayrollSettings(tx);
    const saved = await tx.payrollSettings.upsert({
      where: { id: 1 },
      create: { id: 1, ...data },
      update: data,
    });
    const { attendanceMapping, ...audited } = saved;
    void attendanceMapping;
    await appendAuditLog(tx, {
      actor,
      action: "payroll_settings.update",
      entity: "payroll_settings",
      entityId: "1",
      before,
      after: audited,
    });
  });
}

const allowanceSchema = z.object({
  id: idField("手当・控除").optional(),
  name: requiredText("項目名", 60),
  kind: z.enum(["payment", "deduction"]),
  fixed: z.boolean(),
  attendanceTreatment: z.enum(["none", "basis", "fixed_overtime"]).optional(),
  taxable: z.boolean(),
  socialInsurance: z.boolean(),
  employmentInsurance: z.boolean(),
  isActive: z.boolean(),
  employeeAllowances: z
    .array(
      z.object({
        employeeId: idField("従業員"),
        amount: nonNegativeYen("既定額", { emptyAs: 0n }),
      }),
    )
    .max(100),
});

export async function savePayrollAllowance(db: Db, input: unknown, { actor }: ActorOptions) {
  const { id, employeeAllowances, ...data } = allowanceSchema.parse(input);
  if (
    data.attendanceTreatment &&
    data.attendanceTreatment !== "none" &&
    (!data.fixed || data.kind !== "payment")
  ) {
    throw new SettingsError("割増の基礎と固定残業代は固定の支給項目で設定してください");
  }
  if (new Set(employeeAllowances.map((row) => row.employeeId)).size !== employeeAllowances.length) {
    throw new SettingsError("同じ従業員に複数の既定額が入力されています");
  }
  try {
    return await runInTransaction(db, async (tx) => {
      await lockSettings(tx, "payroll");
      const before = id
        ? await tx.allowance.findUnique({
            where: { id },
            include: { employeeAllowances: true },
          })
        : null;
      if (id && !before) throw new SettingsError("手当・控除が見つかりません");
      const saved = id
        ? await tx.allowance.update({ where: { id }, data })
        : await tx.allowance.create({ data: { id: newId(), ...data } });
      if (employeeAllowances.length > 0) {
        const employees = await tx.employee.count({
          where: { id: { in: employeeAllowances.map((row) => row.employeeId) } },
        });
        if (employees !== employeeAllowances.length)
          throw new SettingsError("従業員が見つかりません");
      }
      for (const row of employeeAllowances) {
        await tx.employeeAllowance.upsert({
          where: { employeeId_allowanceId: { employeeId: row.employeeId, allowanceId: saved.id } },
          create: { ...row, allowanceId: saved.id },
          update: { amount: row.amount },
        });
      }
      const defaults = await tx.employeeAllowance.findMany({ where: { allowanceId: saved.id } });
      await appendAuditLog(tx, {
        actor,
        action: id ? "allowance.update" : "allowance.create",
        entity: "allowance",
        entityId: saved.id,
        before,
        after: { ...saved, employeeAllowances: defaults },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw new SettingsError("この項目名は登録済みです", { field: "name" });
    throw error;
  }
}
