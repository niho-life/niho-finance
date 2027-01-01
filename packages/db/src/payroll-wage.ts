import type { CalendarDate } from "@niho-finance/ledger";
import {
  calculateWage,
  comparableWage,
  dailyCommute,
  payrollBreakdown,
  monthlyPayStatus,
  type YearMonth,
} from "@niho-finance/payroll";
import { attendanceAdjustments, type attendanceInput } from "./attendance";
import { SettingsError } from "./errors";
import { wageTerms, type EmployeeRecord } from "./payroll-employee";
import type { ParsedPayrollRun } from "./schemas";

export function payForRow(
  employee: EmployeeRecord,
  row: ParsedPayrollRun["items"][number],
  index: number,
  month: YearMonth,
  summary: ReturnType<typeof attendanceInput> | undefined,
  allowances: Parameters<typeof attendanceAdjustments>[3],
  proration: Parameters<typeof attendanceAdjustments>[4],
  premiumBasis = allowances,
  paymentDate: CalendarDate = `${month}-01`,
) {
  const terms = wageTerms(employee);
  const calculation = terms && summary ? calculateWage(terms, summary) : null;
  const field = `items.${index}.taxablePay`;
  if (calculation && row.taxablePay !== null)
    throw new SettingsError("基本給は勤怠から計算しています。画面を読み込み直してください", {
      field,
    });
  const base = calculation?.basePay ?? row.taxablePay;
  const afterLeave =
    monthlyPayStatus(employee.leftOn, month, employee.hiredOn, summary ? "summary" : null) ===
    "after_leave";
  if (base === null)
    throw new SettingsError(
      terms
        ? "勤怠を取り込むか、基本給を入力してください"
        : afterLeave
          ? "退職後の支給です。未払いの基本給を入力してください（無ければ 0）"
          : employee.kind === "officer"
            ? "役員報酬を入力してください"
            : "基本給を入力してください",
      { field },
    );
  const corrected = base + row.salaryCorrection;
  if (corrected < 0n)
    throw new SettingsError(`${employee.name}: 訂正後の課税支給額が 0 円未満です`, {
      field: `items.${index}.salaryCorrection`,
    });
  const wage = terms && {
    ...terms,
    ...(calculation?.target ?? { targetMinutes: null, targetDays: null }),
  };
  const counted =
    terms?.commuteDaily && summary
      ? dailyCommute(employee.commuteAllowance, summary.workedDays ?? summary.attendedDays)
      : null;
  if (counted !== null && row.commuteAllowance !== null)
    throw new SettingsError("通勤手当は勤怠から計算しています。画面を読み込み直してください", {
      field: `items.${index}.commuteAllowance`,
    });
  const commute = counted ?? row.commuteAllowance ?? (terms?.commuteDaily ? null : 0n);
  if (commute === null)
    throw new SettingsError("勤怠を取り込むか、当月の通勤手当を入力してください", {
      field: `items.${index}.commuteAllowance`,
    });
  let computed;
  try {
    computed =
      summary && (!terms || calculation)
        ? attendanceAdjustments(
            month,
            afterLeave ? employee.basePay : corrected,
            summary,
            premiumBasis,
            proration,
            terms,
            calculation,
            afterLeave ? corrected : undefined,
          )
        : null;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new SettingsError(`${employee.name}: ${error.message}`, { field: `items.${index}` });
  }
  const breakdown = payrollBreakdown(
    corrected,
    commute,
    [
      ...allowances.map(({ attendanceTreatment, ...item }) => {
        void attendanceTreatment;
        return item;
      }),
      ...(computed?.adjustments ?? []),
    ],
    proration,
    wage && {
      ...wage,
      comparable: comparableWage(wage),
      comparableCommute: wage.commuteDaily ? employee.commuteAllowance * 20n : commute,
    },
    { paymentDate, terms: employee },
  );
  if (wage) breakdown.wage = wage;
  if (summary && (computed || wage)) breakdown.attendance = summary;
  if (computed) breakdown.attendanceNotes = computed.detail;
  return breakdown;
}
