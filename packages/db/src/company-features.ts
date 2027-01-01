import { CORPORATE_SEGMENT_CODE, type JournalLineInput } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { todayInJapan, toDbDate } from "./dates";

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

export const featureColumns = {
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
  const [company, segments, employee, payrollEmployee, linkedAccounting] = await Promise.all([
    db.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { ...featureColumns, laborInsuranceNumber: true },
    }),
    activeSegments(db),
    db.employee.findFirst({
      where: { ...activeEmployment, kind: "employee" },
      select: { id: true },
    }),
    db.employee.findFirst({
      where: { ...activeEmployment, kind: "employee", payrollReady: true },
      select: { id: true },
    }),
    db.user.findFirst({
      where: {
        isActive: true,
        role: { in: ["owner", "accountant"] },
        employee: { ...activeEmployment, payrollReady: true },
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
    yearEndSelfService: payrollEmployee !== null || linkedAccounting !== null,
    laborRegisters: payrollEmployee !== null,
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
