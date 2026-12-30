import type { Money } from "@niho-finance/ledger";
import type { AttendanceInput } from "./attendance";
import { ceilToYen, ratio } from "./rational";

export interface WageTerms {
  payType: "hourly" | "daily";
  unitPay: Money;
  dailyWorkMinutes: number;
  commuteDaily: boolean;
}

export type WageSnapshot = WageTerms & {
  targetMinutes: number | null;
  targetDays: number | null;
};

export function wageTarget(payType: WageTerms["payType"], input: AttendanceInput) {
  if (payType === "daily") return { targetMinutes: null, targetDays: input.attendedDays };
  if (input.workedMinutes === null) return null;
  return {
    targetMinutes: input.workedMinutes - input.overtimeMinutes - input.holidayMinutes,
    targetDays: null,
  };
}

export function calculateWage(terms: WageTerms, input: AttendanceInput) {
  const target = wageTarget(terms.payType, input);
  if (!target) return null;
  const { unitPay, dailyWorkMinutes, payType } = terms;
  const divisor = BigInt(payType === "hourly" ? 60 : dailyWorkMinutes);
  const baseTwice =
    BigInt(input.attendedDays * 2) * divisor - BigInt(input.workedLeaveMinutes ?? 0) * 2n;
  const basePay =
    target.targetMinutes === null
      ? ceilToYen(ratio(unitPay * baseTwice, divisor * 2n))
      : ceilToYen(ratio(unitPay * BigInt(target.targetMinutes), divisor));
  const leaveTwice =
    BigInt(input.paidLeaveDays * 2) * BigInt(dailyWorkMinutes) +
    BigInt(input.paidLeaveMinutes) * 2n;
  return {
    basePay,
    paidLeave: ceilToYen(ratio(unitPay * leaveTwice, divisor * 2n)),
    target,
  };
}

export function comparableWage(terms: WageTerms) {
  const days = terms.unitPay * 20n;
  return terms.payType === "daily"
    ? days
    : ceilToYen(ratio(days * BigInt(terms.dailyWorkMinutes), 60n));
}

export function dailyCommute(amount: Money, attendedDays: number) {
  return amount * ((BigInt(attendedDays * 2) + 1n) / 2n);
}
