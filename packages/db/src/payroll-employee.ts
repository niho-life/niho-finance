import type { CalendarDate, Money } from "@niho-finance/ledger";
import {
  calculateWage,
  dailyCommute,
  type AttendanceInput,
  type WageTerms,
  type Commuting,
  type ShortTimeCategory,
  type WorkerKind,
} from "@niho-finance/payroll";
import { SettingsError } from "./errors";
import type { Db } from "./audit";
import { fromDbDate, fromDbDateOrNull, toDbDate } from "./dates";
import type { Employee } from "./prisma";
import type { ParsedEmployeeInput } from "./schemas/payroll";

export interface EmployeeRecord extends Commuting {
  shortTime: ShortTimeCategory;
  id: string;
  name: string;
  kind: WorkerKind;
  birthDate: CalendarDate;
  payType: Employee["payType"];
  unitPay: Money | null;
  dailyWorkMinutes: number | null;
  commuteDaily: boolean;
  basePay: Money;
  commuteAllowance: Money;
  socialInsured: boolean;
  insuredFrom: CalendarDate | null;
  healthSmr: Money | null;
  pensionSmr: Money | null;
  employmentInsured: boolean;
  taxColumn: "kou" | "otsu";
  dependents: number;
  residentTax: Money;
  isActive: boolean;
  hiredOn: CalendarDate | null;
  /** 退職日 (22-payroll §12.3); `null` = 在職. */
  leftOn: CalendarDate | null;
}

export async function assertPayrollReady(db: Db, employeeId: string) {
  const employee = await db.employee.findUnique({
    where: { id: employeeId },
    select: { payrollReady: true },
  });
  if (!employee?.payrollReady) throw new SettingsError("給与の情報が未登録です");
}

export function toEmployeeRecord(row: Employee): EmployeeRecord {
  if (!row.payrollReady || !row.birthDate) throw new SettingsError("給与の情報が未登録です");
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    birthDate: fromDbDate(row.birthDate),
    payType: row.payType,
    unitPay: row.unitPay,
    dailyWorkMinutes: row.dailyWorkMinutes,
    shortTime: row.shortTime,
    commuteMethod: row.commuteMethod,
    commuteKm: row.commuteKm.toNumber(),
    commuteFare: row.commuteFare,
    commuteParking: row.commuteParking,
    commuteToll: row.commuteToll,
    commuteDaily: row.commuteDaily,
    basePay: row.basePay,
    commuteAllowance: row.commuteAllowance,
    socialInsured: row.socialInsured,
    insuredFrom: fromDbDateOrNull(row.insuredFrom),
    healthSmr: row.healthSmr,
    pensionSmr: row.pensionSmr,
    employmentInsured: row.employmentInsured,
    taxColumn: row.taxColumn,
    dependents: row.dependents,
    residentTax: row.residentTax,
    isActive: row.isActive,
    hiredOn: fromDbDateOrNull(row.hiredOn),
    leftOn: fromDbDateOrNull(row.leftOn),
  };
}

export function employeeData(data: ParsedEmployeeInput) {
  return {
    name: data.name,
    kind: data.kind,
    payrollReady: true,
    birthDate: toDbDate(data.birthDate),
    payType: data.payType,
    unitPay: data.unitPay,
    dailyWorkMinutes: data.dailyWorkMinutes,
    shortTime: data.shortTime,
    commuteMethod: data.commuteMethod,
    commuteKm: data.commuteKm ?? undefined,
    commuteFare: data.commuteFare ?? undefined,
    commuteParking: data.commuteParking,
    commuteToll: data.commuteToll,
    commuteDaily: data.commuteDaily,
    basePay: data.basePay,
    commuteAllowance: data.commuteAllowance,
    socialInsured: data.socialInsured,
    insuredFrom: data.insuredFrom ? toDbDate(data.insuredFrom) : null,
    healthSmr: data.healthSmr,
    pensionSmr: data.pensionSmr,
    employmentInsured: data.employmentInsured,
    taxColumn: data.taxColumn,
    dependents: data.dependents,
    residentTax: data.residentTax,
    ...(data.hiredOn === undefined
      ? {}
      : { hiredOn: data.hiredOn ? toDbDate(data.hiredOn) : null }),
    leftOn: data.leftOn ? toDbDate(data.leftOn) : null,
  };
}

/** 役員が先、次に追加の順。無効の従業員は後ろ. */
export function employeeOrder(a: Employee, b: Employee): number {
  if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
  if (a.kind !== b.kind) return a.kind === "officer" ? -1 : 1;
  return a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1);
}

/** Employees with payroll information, active ones first (the screen folds the inactive ones). */
export async function listEmployees(db: Db): Promise<EmployeeRecord[]> {
  const rows = await db.employee.findMany({ where: { payrollReady: true } });
  return rows.sort(employeeOrder).map(toEmployeeRecord);
}

export function wageTerms(employee: EmployeeRecord): WageTerms | undefined {
  const { payType, unitPay, dailyWorkMinutes, commuteDaily } = employee;
  if (payType === "monthly") return;
  if (!unitPay || !dailyWorkMinutes)
    throw new SettingsError("単価と所定労働時間を確認してください");
  return { payType, unitPay, dailyWorkMinutes, commuteDaily };
}

export function calculatedAmounts(employee: EmployeeRecord, summary?: AttendanceInput) {
  const terms = wageTerms(employee);
  return {
    calculatedBase: terms && summary ? (calculateWage(terms, summary)?.basePay ?? null) : null,
    calculatedCommute:
      terms?.commuteDaily && summary
        ? dailyCommute(employee.commuteAllowance, summary.workedDays ?? summary.attendedDays)
        : null,
  };
}
