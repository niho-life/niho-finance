import { syncLaborRenewalDates } from "./labor-insurance";
import { CORPORATE_SEGMENT_CODE, type JournalLineInput } from "@niho-finance/ledger";
import { z } from "zod";
import { optionalSignedYen } from "./schemas";
import { appendAuditLog, type Db } from "./audit";
import { todayInJapan, toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { cancelChatQueue } from "./chat";
import { lockSettings, runInTransaction } from "./transaction";

export function usesSegments(segments: readonly { isActive: boolean }[]) {
  return segments.filter((segment) => segment.isActive).length >= 2;
}

function activeSegments(db: Db) {
  return db.segment.findMany({
    where: { isActive: true },
    take: 2,
    select: { id: true, code: true, isActive: true },
  });
}

/**
 * 使う機能 (10 §4.9), in the order of the settings. `column` is on the company; `requires` must be on
 * as well for the feature to count.
 */
export const COMPANY_FEATURES = [
  { key: "invoicing", column: "invoicingEnabled" },
  { key: "payables", column: "payablesEnabled" },
  { key: "expenseRequests", column: "expenseRequestsEnabled" },
  { key: "preapproval", column: "preapprovalEnabled", requires: "expenseRequests" },
  { key: "paidLeave", column: "paidLeaveEnabled" },
  { key: "attendance", column: "attendanceEnabled" },
  { key: "payroll", column: "payrollEnabled" },
  { key: "planning", column: "planningEnabled" },
  { key: "chatNotifications", column: "chatNotificationsEnabled" },
  { key: "monthlyAdjustments", column: "monthlyAdjustmentsEnabled" },
  { key: "externalApi", column: "externalApiEnabled" },
] as const satisfies readonly { key: string; column: string; requires?: string }[];
export type CompanyFeatureKey = (typeof COMPANY_FEATURES)[number]["key"];

const featureColumns = {
  invoicingEnabled: true,
  payablesEnabled: true,
  expenseRequestsEnabled: true,
  preapprovalEnabled: true,
  paidLeaveEnabled: true,
  attendanceEnabled: true,
  payrollEnabled: true,
  planningEnabled: true,
  chatNotificationsEnabled: true,
  monthlyAdjustmentsEnabled: true,
  externalApiEnabled: true,
} as const satisfies Record<(typeof COMPANY_FEATURES)[number]["column"], true>;

export function isCompanyFeatureKey(value: unknown): value is CompanyFeatureKey {
  return COMPANY_FEATURES.some(({ key }) => key === value);
}

export async function getCompanyFeatures(db: Db) {
  const today = toDbDate(todayInJapan());
  const activeEmployment = {
    isActive: true,
    OR: [{ leftOn: null }, { leftOn: { gte: today } }],
  };
  const [company, segments, employee, linkedAccounting] = await Promise.all([
    db.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { ...featureColumns, laborInsuranceNumber: true },
    }),
    activeSegments(db),
    db.employee.findFirst({
      where: { ...activeEmployment, kind: "employee" },
      select: { id: true },
    }),
    db.user.findFirst({
      where: {
        isActive: true,
        role: { in: ["owner", "accountant"] },
        employee: activeEmployment,
      },
      select: { id: true },
    }),
  ]);
  return {
    segments: usesSegments(segments),
    invoicing: company?.invoicingEnabled ?? true,
    payables: company?.payablesEnabled ?? true,
    expenseRequests: company?.expenseRequestsEnabled ?? true,
    preapproval: Boolean(company?.expenseRequestsEnabled && company.preapprovalEnabled),
    paidLeave: company?.paidLeaveEnabled ?? false,
    attendance: company?.attendanceEnabled ?? false,
    payroll: company?.payrollEnabled ?? true,
    planning: company?.planningEnabled ?? true,
    chatNotifications: company?.chatNotificationsEnabled ?? false,
    monthlyAdjustments: company?.monthlyAdjustmentsEnabled ?? false,
    externalApi: company?.externalApiEnabled ?? false,
    employeeSelfService: employee !== null,
    yearEndSelfService: employee !== null || linkedAccounting !== null,
    laborRegisters: employee !== null,
    annualLaborRenewal: Boolean(company?.laborInsuranceNumber),
  };
}

export async function newEntrySegmentOverride(db: Db): Promise<string | null> {
  const segments = await activeSegments(db);
  if (usesSegments(segments)) return null;
  return segments.find((segment) => segment.code === CORPORATE_SEGMENT_CODE)?.id ?? null;
}

export function applyNewEntrySegment<T extends Partial<Pick<JournalLineInput, "segmentId">>>(
  lines: readonly T[],
  segmentId: string | null,
) {
  return segmentId ? lines.map((line) => ({ ...line, segmentId })) : lines;
}

/** 使う機能: one switch (10 §4.9). Nothing but the company's own row changes. */
export function setCompanyFeature(
  db: Db,
  key: CompanyFeatureKey,
  enabled: boolean,
  options: { actor: string },
) {
  const feature = COMPANY_FEATURES.find((item) => item.key === key);
  if (!feature) throw new SettingsError("機能が見つかりません");
  const value = z.boolean().parse(enabled);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const before = await tx.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, ...featureColumns },
    });
    if (!before) throw new SettingsError("会社の情報を登録してください");
    const required =
      "requires" in feature
        ? COMPANY_FEATURES.find((item) => item.key === feature.requires)
        : undefined;
    if (value && required && !before[required.column]) {
      throw new SettingsError("先に経費の申請をオンにしてください");
    }
    if (before[feature.column] === value) return;
    if (key === "chatNotifications" && !value) await cancelChatQueue(tx, before.id);
    await tx.company.update({ where: { id: before.id }, data: { [feature.column]: value } });
    if (key === "payroll") await syncLaborRenewalDates(tx, options.actor);
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.feature",
      entity: "company",
      entityId: before.id,
      before: { [feature.column]: before[feature.column] },
      after: { [feature.column]: value },
    });
  });
}

/** 事前申請 (23 §10): the switch is in 使う機能, the amount in 設定 › 申請. */
export async function getPreapprovalSettings(db: Db) {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { expenseRequestsEnabled: true, preapprovalEnabled: true, preapprovalThreshold: true },
  });
  return {
    enabled: Boolean(company?.expenseRequestsEnabled && company.preapprovalEnabled),
    threshold: company?.preapprovalThreshold ?? null,
  };
}

export function savePreapprovalThreshold(db: Db, input: unknown, options: { actor: string }) {
  const threshold = optionalSignedYen("事前申請を求める金額")
    .refine((amount) => amount === null || amount > 0n, "金額は 1 円以上にしてください")
    .parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const before = await tx.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, preapprovalThreshold: true },
    });
    if (!before) throw new SettingsError("会社の情報を登録してください");
    if (before.preapprovalThreshold === threshold) return;
    await tx.company.update({
      where: { id: before.id },
      data: { preapprovalThreshold: threshold },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.preapproval",
      entity: "company",
      entityId: before.id,
      before: { preapprovalThreshold: before.preapprovalThreshold },
      after: { preapprovalThreshold: threshold },
    });
  });
}
