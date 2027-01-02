import {
  addDays,
  addMonthsClamped,
  DEPRECIATION_EXPENSE_CODE,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import type { FrozenBudgetLine } from "./budget";
import type { CashPlanMovement } from "./cash-plan";
import { buildMonthlyTrend } from "./monthly";
import { firstDayOfMonth, type ReportPeriod } from "./period";
import {
  isPersonnelRole,
  withoutClosingOf,
  type ReportAccount,
  type ReportFiscalYear,
  type ReportSource,
} from "./source";
import { buildTrialBalance } from "./trial-balance";

interface Scenario {
  movements: readonly CashPlanMovement[];
  closing: Money;
}

export interface FiscalLandingInput {
  source: ReportSource;
  fiscalYear: ReportFiscalYear;
  today: CalendarDate;
  certain: Scenario;
  withProspects: Scenario;
  budget: readonly FrozenBudgetLine[];
  previous?: ReportFiscalYear | null;
  payrollDetail?: boolean;
}

function actual(
  source: ReportSource,
  fiscalYear: ReportFiscalYear,
  to: CalendarDate = fiscalYear.endDate,
) {
  const period: ReportPeriod = {
    fiscalYear,
    from: fiscalYear.startDate,
    to,
    preset: to === fiscalYear.endDate ? "year" : "custom",
    segmentId: null,
  };
  const { incomeStatement, balanceSheet } = buildTrialBalance(source, period);
  const cashIds = new Set(
    source.accounts.filter((account) => account.isCashLike).map((account) => account.id),
  );
  const cash = balanceSheet.rows.reduce(
    (sum, row) =>
      row.kind === "account" && row.accountId && cashIds.has(row.accountId)
        ? sum + row.value.balance
        : sum,
    0n,
  );
  return {
    sales: incomeStatement.groupTotals.sales.period,
    profit: incomeStatement.subtotals.pretaxIncome.period,
    cash,
  };
}

function uncoveredExpenses(
  input: FiscalLandingInput,
  accounts: ReadonlyMap<string, ReportAccount>,
  first: CalendarDate | null,
) {
  const { source, today, fiscalYear, withProspects, payrollDetail } = input;
  if (!first) return [];
  const current = firstDayOfMonth(today);
  const oldest = addMonthsClamped(current, -6);
  const from = first > oldest ? firstDayOfMonth(first) : oldest;
  if (from >= current) return [];
  const to = addDays(current, -1);
  // The six months can straddle a close. Exclude both the transfer and its reversal.
  const history = source.fiscalYears.reduce(
    (book, year) =>
      year.endDate >= from && year.startDate <= to ? withoutClosingOf(book, year.id) : book,
    source,
  );
  const trend = buildMonthlyTrend(history, {
    fiscalYear,
    from,
    to,
    preset: "custom",
    segmentId: null,
  });
  const planned = new Set(
    withProspects.movements
      .filter(
        (move) =>
          !move.side &&
          move.profitMonth &&
          move.profitMonth >= current.slice(0, 7) &&
          move.profitMonth <= fiscalYear.endDate.slice(0, 7),
      )
      .map((move) => move.accountId),
  );
  const result = [];
  for (const row of trend.rows) {
    if (row.kind !== "account" || !row.accountId || planned.has(row.accountId)) continue;
    const account = accounts.get(row.accountId);
    if (
      account?.kind !== "expense" ||
      account.group === "income_taxes" ||
      account.code === DEPRECIATION_EXPENSE_CODE ||
      (!payrollDetail && isPersonnelRole(account.planningRole))
    )
      continue;
    const average = (row.value.at(-1) ?? 0n) / BigInt(trend.columns.length);
    if (average >= 10_000n) result.push({ accountId: account.id, name: account.name, average });
  }
  return result.sort((a, b) =>
    a.average === b.average
      ? a.accountId.localeCompare(b.accountId)
      : a.average > b.average
        ? -1
        : 1,
  );
}

export function buildFiscalLanding(input: FiscalLandingInput) {
  const { source, fiscalYear, today, budget, previous } = input;
  const accounts = new Map(source.accounts.map((account) => [account.id, account]));
  const { sales, profit } = actual(source, fiscalYear);
  const booked = { sales, profit };
  const prior = previous ? actual(source, previous) : null;
  const from = fiscalYear.startDate.slice(0, 7);
  const to = fiscalYear.endDate.slice(0, 7);
  function project(scenario: Scenario) {
    let sales = booked.sales;
    let profit = booked.profit;
    for (const move of scenario.movements) {
      if (move.side || !move.profitMonth || move.profitMonth < from || move.profitMonth > to)
        continue;
      const account = move.accountId ? accounts.get(move.accountId) : undefined;
      if (account?.group === "income_taxes") continue;
      profit += move.profit;
      // Without an account for the sales, a layer of the outlook still is a sale (except its costs).
      if (
        account?.group === "sales" ||
        (!move.accountId && move.layer && move.layer !== "orderCost")
      )
        sales += move.profit;
    }
    return { sales, profit, cash: scenario.closing };
  }
  const certain = project(input.certain);
  const withProspects = project(input.withProspects);
  const target = { sales: 0n, profit: 0n };
  for (const row of budget) {
    const account = accounts.get(row.accountId);
    if (!account || account.group === "income_taxes") continue;
    if (account.group === "sales") target.sales += row.amount;
    if (account.kind === "revenue") target.profit += row.amount;
    if (account.kind === "expense") target.profit -= row.amount;
  }
  // A budget frozen during the year has no months before the plan started. The landing covers the
  // whole year, so those months count with what was booked, and the difference is the budget's own.
  const budgetStart = budget.reduce<string | null>(
    (first, row) => (!first || row.month < first ? row.month : first),
    null,
  );
  const budgetFrom = budgetStart && budgetStart > from ? budgetStart : null;
  if (budgetFrom) {
    const before = actual(source, fiscalYear, addDays(`${budgetFrom}-01` as CalendarDate, -1));
    target.sales += before.sales;
    target.profit += before.profit;
  }
  function metric(key: "sales" | "profit" | "cash") {
    const comparison =
      key !== "cash" && budget.length
        ? { kind: "budget" as const, amount: target[key], from: budgetFrom }
        : prior
          ? { kind: "previous" as const, amount: prior[key], from: null }
          : null;
    return { certain: certain[key], withProspects: withProspects[key], comparison };
  }
  let first: CalendarDate | null = null;
  let firstTransaction: CalendarDate | null = null;
  for (const entry of source.entries) {
    if (entry.entryDate > today) continue;
    if (!first || entry.entryDate < first) first = entry.entryDate;
    if (entry.kind !== "opening" && (!firstTransaction || entry.entryDate < firstTransaction))
      firstTransaction = entry.entryDate;
  }
  return {
    fiscalYear: { no: fiscalYear.no, endDate: fiscalYear.endDate },
    sales: metric("sales"),
    profit: metric("profit"),
    cash: metric("cash"),
    booked,
    beforeConsumptionTax:
      fiscalYear.accountingMethod === "tax_inclusive" && fiscalYear.consumptionTax !== "exempt",
    state:
      !firstTransaction || addMonthsClamped(firstTransaction, 1) > today
        ? ("starting" as const)
        : ("ready" as const),
    uncovered: uncoveredExpenses(input, accounts, first),
  };
}

export type FiscalLanding = ReturnType<typeof buildFiscalLanding>;
