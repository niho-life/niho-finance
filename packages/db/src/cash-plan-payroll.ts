import { dateParts, lastDayOfMonth, type CalendarDate, type Money } from "@niho-finance/ledger";
import {
  aggregateSocialInsurance,
  determineStandardRemuneration,
  employedInPayMonth,
  employmentInsurancePremium,
  findEmploymentInsuranceTable,
  findKenpoTable,
  findPensionTable,
  floorToYen,
  PayrollTableMissingError,
  premiumMonthFor,
  REGISTERED_TABLES,
  socialInsurancePremiums,
  yearMonthParts,
  type PayrollTable,
  type YearMonth,
} from "@niho-finance/payroll";
import { cashPlanMonths, type CashPlanMovement, type ReportSource } from "@niho-finance/reports";
import type { Db } from "./audit";
import { fromDbDate } from "./dates";
import { employeeCoverage, listEmployees } from "./payroll";

function planningTable<Table extends PayrollTable>(
  kind: Table["kind"],
  month: YearMonth,
  select: (period: YearMonth) => Table,
): Table {
  try {
    return select(month);
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    const latest = REGISTERED_TABLES.filter((table) => table.kind === kind).at(-1);
    if (!latest) throw error;
    return latest as Table;
  }
}

function tablesFor(month: YearMonth) {
  return {
    kenpo: planningTable("kyokai-kenpo", month, findKenpoTable),
    pension: planningTable("pension", month, findPensionTable),
    employment: planningTable("employment-insurance", month, findEmploymentInsuranceTable),
  };
}

export function estimateCashPlanHiringCost(
  month: YearMonth,
  salary: Money,
  insured: boolean,
): Money {
  const tables = tablesFor(month);
  const standard = determineStandardRemuneration(tables, salary);
  const social = socialInsurancePremiums(
    tables.kenpo,
    tables.pension,
    month,
    { health: standard.health.smr, pension: standard.pension.smr },
    { health: insured, care: false, pension: insured },
  );
  return (
    aggregateSocialInsurance([social]).employerTotal +
    floorToYen(employmentInsurancePremium(tables.employment, salary).employer)
  );
}

export async function cashPlanPayroll(
  db: Db,
  source: ReportSource,
  start: CalendarDate,
  today: CalendarDate,
): Promise<{ moves: CashPlanMovement[]; payrollDays: Set<CalendarDate> }> {
  const [employees, runs] = await Promise.all([
    listEmployees(db),
    db.payrollRun.findMany({
      select: { payMonth: true, paymentDate: true, premiumTiming: true },
      orderBy: { payMonth: "asc" },
    }),
  ]);
  const confirmed = new Set(runs.map((run) => run.payMonth));
  const current = runs.at(-1);
  const payDay = current ? dateParts(fromDbDate(current.paymentDate)).day : 25;
  const account = (code: string) =>
    source.accounts.find((candidate) => candidate.code === code)?.id ?? null;
  const payrollDays = new Set<CalendarDate>();
  const moves: CashPlanMovement[] = [];
  for (const column of cashPlanMonths(start)) {
    const month = column.key as YearMonth;
    const { year, month: number } = yearMonthParts(month);
    const day = Math.min(payDay, dateParts(lastDayOfMonth(year, number)).day);
    const date = `${month}-${String(day).padStart(2, "0")}` as CalendarDate;
    if (date <= today || confirmed.has(month)) continue;
    const covered = employees.filter(
      (employee) => employee.isActive && employedInPayMonth(employee.leftOn, month),
    );
    if (covered.length === 0) continue;
    payrollDays.add(date);
    const premiumMonth = premiumMonthFor(month, current?.premiumTiming ?? "next_month");
    const tables = tablesFor(premiumMonth);
    const social = covered.map((employee) => {
      const pay = employee.basePay + employee.commuteAllowance;
      const standard = determineStandardRemuneration(tables, pay);
      return socialInsurancePremiums(
        tables.kenpo,
        tables.pension,
        premiumMonth,
        {
          health: employee.healthSmr ?? standard.health.smr,
          pension: employee.pensionSmr ?? standard.pension.smr,
        },
        employeeCoverage(employee, premiumMonth),
      );
    });
    const employment = covered.reduce(
      (sum, employee) =>
        sum +
        (employee.employmentInsured
          ? floorToYen(
              employmentInsurancePremium(
                tables.employment,
                employee.basePay + employee.commuteAllowance,
              ).employer,
            )
          : 0n),
      0n,
    );
    const rows = [
      {
        key: "officer",
        label: "役員報酬",
        code: "5200",
        total: covered
          .filter((employee) => employee.kind === "officer")
          .reduce((sum, employee) => sum + employee.basePay + employee.commuteAllowance, 0n),
      },
      {
        key: "salary",
        label: "給与",
        code: "5210",
        total: covered
          .filter((employee) => employee.kind === "employee")
          .reduce((sum, employee) => sum + employee.basePay + employee.commuteAllowance, 0n),
      },
      {
        key: "employer",
        label: "会社負担の保険料",
        code: "5220",
        total: aggregateSocialInsurance(social).employerTotal + employment,
      },
    ];
    for (const row of rows) {
      if (row.total <= 0n) continue;
      moves.push({
        key: `payroll:${row.key}`,
        name: row.label,
        cashMonth: month,
        profitMonth: month,
        amount: -row.total,
        profit: -row.total,
        accountId: account(row.code),
        segmentId: null,
        assumptionId: null,
        sourceHref: "/payroll",
      });
    }
  }
  return { moves, payrollDays };
}
