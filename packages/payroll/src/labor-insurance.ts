import {
  dateParts,
  daysBetween,
  lastDayOfMonth,
  parseCalendarDate,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import workersCompensation from "../data/2024/workers-compensation.json";
import { add, floorToYen, fromDecimalString, mul, ratio, type Rational } from "./rational";

export const WORKERS_COMPENSATION_INDUSTRIES = workersCompensation.rates;
export const WORKERS_COMPENSATION_SOURCE = workersCompensation.source.url;

export function laborInsuranceYearEnd(date: CalendarDate): CalendarDate {
  const { year, month } = dateParts(date);
  return parseCalendarDate(`${month >= 4 ? year + 1 : year}-03-31`);
}

export function workersCompensationRate(industry: string, date: CalendarDate): Rational | null {
  const row = WORKERS_COMPENSATION_INDUSTRIES.find(({ code }) => code === industry);
  return row && date >= workersCompensation.effectiveFrom
    ? mul(fromDecimalString(row.perMille), ratio(1n, 1000n))
    : null;
}

export function projectLaborWages(monthly: Money, from: CalendarDate, to: CalendarDate): Money {
  if (to < from) return 0n;
  const start = dateParts(from);
  const end = dateParts(to);
  let total = 0n;
  for (
    let number = start.year * 12 + start.month - 1;
    number <= end.year * 12 + end.month - 1;
    number++
  ) {
    const year = Math.floor(number / 12);
    const month = (number % 12) + 1;
    const first = parseCalendarDate(`${year}-${String(month).padStart(2, "0")}-01`);
    const last = lastDayOfMonth(year, month);
    const days = daysBetween(from > first ? from : first, to < last ? to : last) + 1;
    total += (monthly * BigInt(days)) / BigInt(dateParts(last).day);
  }
  return total;
}

/** Keep the two wage bases separate and round at the declaration level. */
export function estimateInitialLaborPremium(input: {
  laborWages: Money;
  employmentWages: Money;
  workersRate: Rational;
  employmentRate: Rational;
  employmentEmployeeRate: Rational;
}) {
  const laborBase = (input.laborWages / 1000n) * 1000n;
  const employmentBase = (input.employmentWages / 1000n) * 1000n;
  if (
    input.laborWages < 0n ||
    input.employmentWages < 0n ||
    input.employmentWages > input.laborWages ||
    input.workersRate.num < 0n ||
    input.employmentRate.num < 0n ||
    input.employmentEmployeeRate.num < 0n ||
    input.employmentEmployeeRate.num * input.employmentRate.den >
      input.employmentRate.num * input.employmentEmployeeRate.den
  )
    throw new RangeError("保険料の賃金と料率を確認してください");

  const labor = mul(ratio(laborBase), input.workersRate);
  const employment = mul(ratio(employmentBase), input.employmentRate);
  const total =
    laborBase === employmentBase
      ? floorToYen(add(labor, employment))
      : floorToYen(labor) + floorToYen(employment);
  const employee = floorToYen(mul(ratio(employmentBase), input.employmentEmployeeRate));
  return { laborBase, employmentBase, total, company: total - employee, employee };
}
