import { dateParts, lastDayOfMonth, type CalendarDate, type Money } from "@niho-finance/ledger";
import {
  aggregateSocialInsurance,
  calculatePayroll,
  determineStandardRemuneration,
  employedInPayMonth,
  employmentInsurancePremium,
  findEmploymentInsuranceTable,
  findKenpoTable,
  findPensionTable,
  findWithholdingTable,
  floorToYen,
  payrollBreakdown,
  PayrollTableMissingError,
  premiumMonthFor,
  nextWageCutoffDate,
  yearMonthOf,
  prorationFor,
  REGISTERED_TABLES,
  socialInsurancePremiums,
  socialInsuranceSlot,
  withholdingSlot,
  residentTaxSlot,
  yearMonthParts,
  type PayrollTable,
  type InsuranceSettings,
  type YearMonth,
} from "@niho-finance/payroll";
import {
  cashPlanMonths,
  type CashPlanMovement,
  type ReportSource,
  type PlanningRole,
} from "@niho-finance/reports";
import type { Db } from "./audit";
import { fromDbDate, fromDbDateOrNull } from "./dates";
import { employeeCoverage, listEmployees, taxColumnOf } from "./payroll";
import { type getPayrollSettings } from "./payroll-settings-read";
import { listPayrollAllowances, requireInsuranceSettings } from "./payroll-settings";

function planningTable<Table extends PayrollTable>(
  kind: Table["kind"],
  month: YearMonth,
  select: (period: YearMonth) => Table,
  matches: (table: PayrollTable) => boolean = () => true,
): Table {
  try {
    return select(month);
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    const latest = REGISTERED_TABLES.filter((table) => table.kind === kind && matches(table)).at(
      -1,
    );
    if (!latest) throw error;
    const effectiveFrom = kind === "withholding-monthly" ? (`${month}-01` as CalendarDate) : month;
    return { ...latest, effectiveFrom, effectiveTo: null } as Table;
  }
}

function tablesFor(insurance: InsuranceSettings, month: YearMonth, employmentMonth = month) {
  return {
    kenpo: planningTable(
      "kyokai-kenpo",
      month,
      (period) => findKenpoTable(period, insurance.kenpoPrefecture),
      (table) => table.kind === "kyokai-kenpo" && table.prefecture === insurance.kenpoPrefecture,
    ),
    pension: planningTable("pension", month, findPensionTable),
    employment: planningTable(
      "employment-insurance",
      employmentMonth,
      (period) => findEmploymentInsuranceTable(period, insurance.employmentInsuranceBusiness),
      (table) =>
        table.kind === "employment-insurance" &&
        table.businessType === insurance.employmentInsuranceBusiness,
    ),
  };
}

export function estimateCashPlanHiringCost(
  month: YearMonth,
  salary: Money,
  insured: boolean,
  insurance: InsuranceSettings,
): Money {
  const tables = tablesFor(insurance, month);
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
  settings: Awaited<ReturnType<typeof getPayrollSettings>>,
  monthCount = 12,
): Promise<CashPlanMovement[]> {
  const [employees, allowances, runs, users] = await Promise.all([
    listEmployees(db),

    listPayrollAllowances(db),
    db.payrollRun.findMany({
      select: {
        payMonth: true,
        paymentDate: true,
        wageCutoffDate: true,
        premiumTiming: true,
        withholdingSpecialDue: true,
        residentTaxSpecialDue: true,
      },
      orderBy: { payMonth: "asc" },
    }),
    db.user.findMany({
      where: { isActive: true, employeeId: { not: null }, defaultSegment: { isActive: true } },
      select: { employeeId: true, defaultSegmentId: true },
    }),
  ]);
  const confirmed = new Set(runs.map((run) => run.payMonth));
  const current = runs.at(-1);
  const payDay = current ? dateParts(fromDbDate(current.paymentDate)).day : 25;
  const account = (role: PlanningRole) =>
    source.accounts.find((candidate) => candidate.isActive && candidate.planningRole === role)
      ?.id ?? null;
  const segments = new Map(users.map((user) => [user.employeeId, user.defaultSegmentId]));
  const moves: CashPlanMovement[] = [];
  for (const column of cashPlanMonths(start, monthCount)) {
    const month = column.key as YearMonth;
    const { year, month: number } = yearMonthParts(month);
    const day = Math.min(payDay, dateParts(lastDayOfMonth(year, number)).day);
    const date = `${month}-${String(day).padStart(2, "0")}` as CalendarDate;
    if (date <= today || confirmed.has(month)) continue;
    const covered = employees.filter(
      (employee) =>
        employee.isActive && employedInPayMonth(employee.leftOn, month, employee.hiredOn),
    );
    if (covered.length === 0) continue;
    const premiumMonth = premiumMonthFor(month, current?.premiumTiming ?? "next_month");
    const wageCutoffDate = current
      ? nextWageCutoffDate(
          fromDbDateOrNull(current.wageCutoffDate),
          fromDbDate(current.paymentDate),
          date,
        )
      : null;
    const insurance = requireInsuranceSettings(settings);
    const tables = tablesFor(insurance, premiumMonth, yearMonthOf(wageCutoffDate ?? date));
    const withholding = planningTable("withholding-monthly", month, (period) =>
      findWithholdingTable(`${period}-01` as CalendarDate),
    );
    const results = covered.map((employee) => {
      const proration = prorationFor(
        month,
        employee.hiredOn,
        employee.leftOn,
        settings.proration,
        settings.weekdays,
      );
      const components = allowances.flatMap(({ employeeAllowances, ...allowance }) => {
        const entry = employeeAllowances.find(({ employeeId }) => employeeId === employee.id);
        return entry ? [{ ...allowance, amount: entry.amount }] : [];
      });
      const pay = payrollBreakdown(
        employee.basePay,
        employee.commuteAllowance * (employee.commuteDaily ? 20n : 1n),
        components,
        proration,
        undefined,
        { paymentDate: date, terms: employee },
      );
      const standard = determineStandardRemuneration(tables, pay.socialRemuneration);
      const result = calculatePayroll(
        {
          paymentDate: date,
          wageCutoffDate,
          premiumMonth,
          worker: employee.kind,
          taxablePay: pay.taxablePay,
          nonTaxablePay: pay.nonTaxablePay,
          employmentWages: pay.employmentWages,
          postTaxDeductions: pay.postTaxDeductions,
          residentTax: employee.residentTax,
          standardRemuneration: {
            health: employee.healthSmr ?? standard.health.smr,
            pension: employee.pensionSmr ?? standard.pension.smr,
          },
          coverage: employeeCoverage(employee, premiumMonth),
          taxColumn: taxColumnOf(employee),
          tables: { ...tables, withholding },
        },
        insurance,
      );
      return { ...result, kind: employee.kind, segmentId: segments.get(employee.id) ?? null };
    });
    const employer = aggregateSocialInsurance(
      results.map((result) => result.socialInsurance),
    ).employerTotal;
    const net = results.reduce((sum, result) => sum + result.netPay, 0n);
    if (net !== 0n) {
      moves.push({
        key: "payroll:net",
        name: "給与の差引支給",
        cashMonth: month,
        profitMonth: null,
        amount: -net,
        profit: 0n,
        accountId: null,
        segmentId: null,
        assumptionId: null,
        sourceHref: "/payroll",
      });
    }
    const remittances = [
      {
        slot: withholdingSlot(
          month,
          settings.withholdingSpecialDue ?? current?.withholdingSpecialDue ?? false,
        ),
        amount: results.reduce((sum, result) => sum + result.incomeTaxTotal, 0n),
      },
      {
        slot: residentTaxSlot(month, current?.residentTaxSpecialDue ?? false),
        amount: results.reduce((sum, result) => sum + result.residentTax, 0n),
      },
      {
        slot: socialInsuranceSlot(premiumMonth),
        amount:
          results.reduce((sum, result) => sum + result.socialInsuranceEmployeeTotal, 0n) + employer,
      },
    ];
    for (const { slot, amount } of remittances) {
      if (amount === 0n || slot.dueDate <= today) continue;
      moves.push({
        key: `payroll:remittance:${slot.ruleKey}`,
        name: slot.title,
        cashMonth: slot.dueDate.slice(0, 7),
        profitMonth: null,
        amount: -amount,
        profit: 0n,
        accountId: null,
        segmentId: null,
        assumptionId: null,
        sourceHref: "/payroll",
      });
    }
    const bySegment = new Map<string | null, typeof results>();
    for (const result of results) {
      const segment = bySegment.get(result.segmentId) ?? [];
      segment.push(result);
      bySegment.set(result.segmentId, segment);
    }
    const groups = Array.from(bySegment, ([segmentId, people]) => ({
      segmentId,
      people,
      social: aggregateSocialInsurance(people.map((person) => person.socialInsurance))
        .employerTotal,
    }));
    // Keep the company-wide rounded social insurance total when distributing it across segments.
    const remainder = employer - groups.reduce((sum, group) => sum + group.social, 0n);
    const insuranceGroup = groups.find((group) => group.social > 0n) ?? groups[0];
    if (insuranceGroup) insuranceGroup.social += remainder;
    for (const { segmentId, people, social } of groups) {
      const rows = [
        {
          key: "officer",
          label: "役員報酬",
          role: "officer_pay",
          total: people
            .filter((result) => result.kind === "officer")
            .reduce((sum, result) => sum + result.grossPay, 0n),
        },
        {
          key: "salary",
          label: "給与",
          role: "salary",
          total: people
            .filter((result) => result.kind === "employee")
            .reduce((sum, result) => sum + result.grossPay, 0n),
        },
        {
          key: "employer",
          label: "会社負担の保険料",
          role: "employer_insurance",
          total: people.reduce(
            (sum, result) =>
              sum +
              (result.employmentInsurance ? floorToYen(result.employmentInsurance.employer) : 0n),
            social,
          ),
        },
      ] as const;
      for (const row of rows) {
        if (row.total <= 0n) continue;
        moves.push({
          key: `payroll:${row.key}`,
          name: row.label,
          cashMonth: month,
          profitMonth: month,
          amount: 0n,
          profit: -row.total,
          accountId: account(row.role),
          segmentId,
          assumptionId: null,
          sourceHref: "/payroll",
        });
      }
    }
  }
  return moves;
}
