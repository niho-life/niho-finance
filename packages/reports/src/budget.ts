import type { Money } from "@niho-finance/ledger";
import type { CashPlanMovement } from "./cash-plan";
import { buildMonthlyTrend } from "./monthly";
import type { ReportPeriod } from "./period";
import { compareAccounts, type ReportSource } from "./source";
import { percentageText } from "./trial-balance";

export interface FrozenBudgetLine {
  layer?: CashPlanMovement["layer"];
  month: string;
  accountId: string;
  segmentId: string | null;
  /** 正常側の金額。戻しは負数。 */
  amount: Money;
}

export function freezeBudgetAmounts(
  source: ReportSource,
  period: ReportPeriod,
  movements: readonly CashPlanMovement[],
): FrozenBudgetLine[] {
  const accounts = new Map(source.accounts.map((account) => [account.id, account]));
  const amounts = new Map<string, FrozenBudgetLine>();
  for (const move of movements) {
    if (!move.profitMonth || !move.accountId || move.profit === 0n) continue;
    if (move.profitMonth < period.from.slice(0, 7) || move.profitMonth > period.to.slice(0, 7))
      continue;
    const account = accounts.get(move.accountId);
    if (!account || (account.kind !== "expense" && account.kind !== "revenue")) continue;
    const key = JSON.stringify([move.profitMonth, account.id, move.segmentId, move.layer]);
    const row = amounts.get(key) ?? {
      ...(move.layer ? { layer: move.layer } : {}),
      month: move.profitMonth,
      accountId: account.id,
      segmentId: move.segmentId,
      amount: 0n,
    };
    row.amount += account.kind === "expense" ? -move.profit : move.profit;
    amounts.set(key, row);
  }
  return [...amounts.values()].sort(
    (a, b) =>
      a.month.localeCompare(b.month) ||
      a.accountId.localeCompare(b.accountId) ||
      (a.segmentId ?? "").localeCompare(b.segmentId ?? "") ||
      (a.layer ?? "").localeCompare(b.layer ?? ""),
  );
}

export interface BudgetCell {
  budget: Money;
  actual: Money;
  difference: Money;
  ratio: string | null;
}

function cell(budget: Money, actual: Money): BudgetCell {
  return { budget, actual, difference: actual - budget, ratio: percentageText(actual, budget) };
}

export function buildBudgetComparison(
  source: ReportSource,
  period: ReportPeriod,
  budget: readonly FrozenBudgetLine[],
  options: { payrollDetail?: boolean } = {},
) {
  const monthly = buildMonthlyTrend(source, { ...period, preset: "custom" });
  const accountActuals = new Map(
    monthly.rows.filter((row) => row.accountId).map((row) => [row.accountId, row.value]),
  );
  const selected = budget.filter(
    (row) =>
      (!period.segmentId || row.segmentId === period.segmentId) &&
      monthly.columns.some((column) => column.key === row.month),
  );
  const planned = new Map<string, Money>();
  for (const row of selected) {
    const key = `${row.month}:${row.accountId}`;
    planned.set(key, (planned.get(key) ?? 0n) + row.amount);
  }
  const accounts = source.accounts
    .filter(
      (account) =>
        accountActuals.has(account.id) || selected.some((row) => row.accountId === account.id),
    )
    .sort(compareAccounts);
  const rows = accounts.map((account) => {
    const values = monthly.columns.map((column, index) =>
      cell(
        planned.get(`${column.key}:${account.id}`) ?? 0n,
        accountActuals.get(account.id)?.[index] ?? 0n,
      ),
    );
    const total = cell(
      values.reduce((sum, amount) => sum + amount.budget, 0n),
      values.reduce((sum, amount) => sum + amount.actual, 0n),
    );
    return { account, values, total };
  });
  const sales = rows.filter((row) => row.account.group === "sales");
  const operatingCosts = rows.filter(
    (row) => row.account.group === "cost_of_sales" || row.account.group === "sga",
  );
  const sum = (data: typeof rows, index?: number) => {
    const chosen = data.map((row) =>
      index === undefined ? row.total : (row.values[index] ?? cell(0n, 0n)),
    );
    return cell(
      chosen.reduce((result, amount) => result + amount.budget, 0n),
      chosen.reduce((result, amount) => result + amount.actual, 0n),
    );
  };
  const profit = (index?: number) => {
    const income = sum(sales, index);
    const costs = sum(operatingCosts, index);
    return cell(income.budget - costs.budget, income.actual - costs.actual);
  };
  const personnel =
    period.segmentId && !options.payrollDetail
      ? rows.filter(
          ({ account }) =>
            account.planningRole === "officer_pay" ||
            account.planningRole === "salary" ||
            account.planningRole === "other_personnel",
        )
      : [];
  const first = personnel[0];
  const visible = first
    ? rows.flatMap((row) =>
        row === first
          ? [
              {
                account: { ...first.account, name: "人件費", code: "", id: "personnel" },
                values: monthly.columns.map((_, i) => sum(personnel, i)),
                total: sum(personnel),
              },
            ]
          : personnel.includes(row)
            ? []
            : [row],
      )
    : rows;
  return {
    columns: monthly.columns,
    rows: visible,
    sales: { total: sum(sales), months: monthly.columns.map((_, i) => sum(sales, i)) },
    operating: { total: profit(), months: monthly.columns.map((_, i) => profit(i)) },
    hasBudget: selected.length > 0,
  };
}
