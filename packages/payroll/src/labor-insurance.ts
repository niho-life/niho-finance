import {
  addDays,
  dateParts,
  daysBetween,
  lastDayOfMonth,
  parseCalendarDate,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import workersCompensation from "../data/2024/workers-compensation.json";
import { parseYearMonth, shiftYearMonth, yearMonthParts, type YearMonth } from "./month";
import { PayrollTableMissingError } from "./errors";
import { findEmploymentInsuranceTable } from "./registry";
import type { EmploymentInsuranceBusiness } from "./tables";
import { nextWeekday } from "./leave";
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
  let total = 0n;
  for (let first = from; first <= to;) {
    const { year, month } = dateParts(first);
    const last = lastDayOfMonth(year, month);
    const days = daysBetween(first, to < last ? to : last) + 1;
    total += (monthly * BigInt(days)) / BigInt(dateParts(last).day);
    first = addDays(last, 1);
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
  const { laborBase, employmentBase, total, employee } = laborPremium(input);
  return { laborBase, employmentBase, total, company: total - employee, employee };
}

function laborPremium(input: LaborRates & { laborWages: Money; employmentWages: Money }) {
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
  const workers = floorToYen(labor);
  return {
    laborBase,
    employmentBase,
    total,
    company: total - employee,
    employee,
    workers,
    employment: total - workers,
    combined: laborBase === employmentBase,
  };
}

export type LaborRates = {
  workersRate: Rational;
  employmentRate: Rational;
  employmentEmployeeRate: Rational;
};

export type LaborWage = {
  employeeId: string;
  name: string;
  paymentDate: CalendarDate;
  cutoff: CalendarDate | null;
  bonus: boolean;
  prior: boolean;
  fromMonth?: YearMonth | null;
  officer: boolean;
  insured: boolean;
  amount: Money;
  /** 雇用保険料 withheld from the person with this pay. */
  withheld: Money;
};

export type LaborAdjustment = {
  employeeId: string;
  labor: Money;
  employment: Money;
  reason: string;
};
export type LaborChoices = {
  declared: Money;
  forecast: { labor: Money; employment: Money } | null;
  refund: boolean;
  installments: boolean;
  adjustments: LaborAdjustment[];
};
export type LaborInput = LaborChoices & {
  year: number;
  /** The month the insurance began, when it is inside the base year. */
  since: YearMonth | null;
  wages: LaborWage[];
  previousRates: LaborRates;
  rates: LaborRates;
};

export function laborDueDates(year: number) {
  return [`${year}-07-10`, `${year}-10-31`, `${year + 1}-01-31`].map((date) =>
    nextWeekday(parseCalendarDate(date)),
  );
}

function forecastBase(actual: Money, estimate: Money) {
  if (estimate < 0n) throw new RangeError("見込の賃金総額を確認してください");
  return estimate * 2n >= actual && estimate <= actual * 2n ? actual : estimate;
}

export function laborWageMonth(wage: LaborWage): YearMonth {
  return (wage.bonus ? wage.paymentDate : (wage.cutoff ?? wage.paymentDate)).slice(
    0,
    7,
  ) as YearMonth;
}

/** The months the row pays for, by the month they are counted in. */
function monthsPaid(wage: LaborWage): YearMonth[] {
  const payMonth = wage.paymentDate.slice(0, 7) as YearMonth;
  const month = laborWageMonth(wage);
  const last = yearMonthParts(payMonth);
  const months: YearMonth[] = [];
  for (let paid = wage.fromMonth ?? payMonth; paid <= payMonth; paid = shiftYearMonth(paid, 1)) {
    const current = yearMonthParts(paid);
    months.push(
      shiftYearMonth(month, (current.year - last.year) * 12 + current.month - last.month),
    );
  }
  return months;
}

export function calculateLaborYear(input: LaborInput) {
  const { year, wages, adjustments, declared, previousRates, rates } = input;
  const start = parseYearMonth(`${year - 1}-04`);
  const end = parseYearMonth(`${year}-03`);
  const rows = wages
    .flatMap((wage) => {
      const month = laborWageMonth(wage);
      if (month < start || month > end) return [];
      if (wage.amount < 0n) throw new RangeError("賃金総額を確認してください");
      return [{ ...wage, month, fallback: !wage.bonus && !wage.cutoff }];
    })
    .sort((a, b) => a.month.localeCompare(b.month) || a.paymentDate.localeCompare(b.paymentDate));
  const people = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = people.get(row.employeeId) ?? [];
    list.push(row);
    people.set(row.employeeId, list);
  }
  const corrections = new Map(adjustments.map((row) => [row.employeeId, row]));
  if (
    corrections.size !== adjustments.length ||
    adjustments.some((row) => !people.has(row.employeeId))
  )
    throw new RangeError("兼務役員の対象者を確認してください");
  let laborWages = 0n,
    employmentWages = 0n,
    withheld = 0n,
    workers = 0,
    insured = 0;
  const persons = [...people.entries()]
    .map(([employeeId, months]) => {
      const officer = months.some((row) => row.officer);
      const adjustment = corrections.get(employeeId);
      const gross = months.reduce((sum, row) => sum + row.amount, 0n);
      const insuredGross = months.reduce((sum, row) => sum + (row.insured ? row.amount : 0n), 0n);
      const labor =
        adjustment?.labor ?? months.reduce((sum, row) => sum + (row.officer ? 0n : row.amount), 0n);
      const employment =
        adjustment?.employment ??
        months.reduce((sum, row) => sum + (!row.officer && row.insured ? row.amount : 0n), 0n);
      if (
        adjustment &&
        (!officer ||
          !adjustment.reason.trim() ||
          labor < 0n ||
          employment < 0n ||
          labor > gross ||
          employment > insuredGross ||
          employment > labor)
      )
        throw new RangeError("兼務役員の対象額と理由を確認してください");
      const laborMonths = new Set<string>();
      const employmentMonths = new Set<string>();
      for (const row of months) {
        if (row.officer && !adjustment) continue;
        for (const target of monthsPaid(row)) {
          if (target < start || target > end) continue;
          if (labor > 0n || !row.officer) laborMonths.add(target);
          if (row.insured && (employment > 0n || !row.officer)) employmentMonths.add(target);
        }
      }
      workers += laborMonths.size;
      insured += employmentMonths.size;
      withheld += months.reduce((sum, row) => sum + row.withheld, 0n);
      laborWages += labor;
      employmentWages += employment;
      return {
        employeeId,
        name: months.at(-1)!.name,
        officer,
        months,
        gross,
        insuredGross,
        labor,
        employment,
        adjustment,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ja") || a.employeeId.localeCompare(b.employeeId));
  const final = laborPremium({ ...previousRates, laborWages, employmentWages });
  const contributionRate = ratio(2n, 100000n);
  // 雇用保険 alone does not pay the contribution.
  const contribution = previousRates.workersRate.num
    ? floorToYen(mul(ratio(final.laborBase), contributionRate))
    : 0n;
  const forecast = input.forecast;
  if (forecast && forecast.employment > forecast.labor)
    throw new RangeError("雇用保険の見込額は労災保険の見込額以下にしてください");
  const labor = forecast ? forecastBase(laborWages, forecast.labor) : laborWages;
  const employment = forecast
    ? forecastBase(employmentWages, forecast.employment)
    : employmentWages;
  if (employment > labor)
    throw new RangeError("雇用保険の算定基礎額は労災保険の算定基礎額以下にしてください");
  const estimate = laborPremium({ ...rates, laborWages: labor, employmentWages: employment });
  if (declared < 0n) throw new RangeError("申告済概算保険料を確認してください");
  const shortage = final.total > declared ? final.total - declared : 0n;
  const surplus = declared > final.total ? declared - final.total : 0n;
  const credit = input.refund ? 0n : surplus > estimate.total ? estimate.total : surplus;
  const refund = surplus - credit;
  const canSplit =
    estimate.total >= (rates.workersRate.num && rates.employmentRate.num ? 400000n : 200000n);
  const split = input.installments && canSplit;
  const part = split ? estimate.total / 3n : 0n;
  let remaining = credit;
  let employeeRemaining = estimate.employee;
  const payments = laborDueDates(year)
    .slice(0, split ? 3 : 1)
    .map((dueDate, index) => {
      const premium = index ? part : estimate.total - part * 2n;
      const applied = remaining > premium ? premium : remaining;
      remaining -= applied;
      const employee =
        index === 2 || !split ? employeeRemaining : (estimate.employee * premium) / estimate.total;
      employeeRemaining -= employee;
      return {
        dueDate,
        premium,
        employee,
        applied,
        amount: premium - applied + (index ? 0n : shortage + contribution),
      };
    });
  const since = input.since && input.since > start && input.since <= end ? input.since : start;
  const [first, last] = [yearMonthParts(since), yearMonthParts(end)];
  const span = BigInt((last.year - first.year) * 12 + last.month - first.month + 1);
  // A payroll run settles its month for everyone. 役員 registered from the time before the app say
  // nothing about the employees' wages.
  const recorded = new Set(
    rows
      .filter(
        (row) => !row.bonus && !(row.prior && row.officer && !corrections.has(row.employeeId)),
      )
      .flatMap(monthsPaid),
  );
  const missingMonths: YearMonth[] = [];
  for (let month = since; month <= end; month = shiftYearMonth(month, 1))
    if (!recorded.has(month)) missingMonths.push(month);
  const average = (total: number) => Math.max(1, Number(BigInt(total) / span));
  return {
    year,
    persons,
    laborWages,
    employmentWages,
    workers: average(workers),
    insured: average(insured),
    withheld,
    missing: missingMonths,
    final,
    previousRates,
    contribution,
    contributionRate,
    estimate,
    rates,
    labor,
    employment,
    declared,
    shortage,
    credit,
    refund,
    canSplit,
    split,
    payments,
  };
}

export type LaborYear = ReturnType<typeof calculateLaborYear>;

export function laborYearRates(
  year: number,
  industry: string | null,
  business: EmploymentInsuranceBusiness | null,
) {
  const workersRate = industry
    ? workersCompensationRate(industry, parseCalendarDate(`${year}-04-01`))
    : ratio(0n);
  if (!workersRate) return null;
  if (!business)
    return { workersRate, employmentRate: ratio(0n), employmentEmployeeRate: ratio(0n) };
  // Monthly payroll starts in 2026, but the first renewal settles 2025.
  if (year === 2025) {
    const totals = { general: 145n, agriculture_sake: 165n, construction: 175n };
    return {
      workersRate,
      employmentRate: ratio(totals[business], 10000n),
      employmentEmployeeRate: ratio(business === "general" ? 55n : 65n, 10000n),
    };
  }
  try {
    const { rates } = findEmploymentInsuranceTable(`${year}-04`, business);
    return { workersRate, employmentRate: rates.total, employmentEmployeeRate: rates.employee };
  } catch (error) {
    if (error instanceof PayrollTableMissingError) return null;
    throw error;
  }
}
