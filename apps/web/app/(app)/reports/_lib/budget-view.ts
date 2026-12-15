import { percentageText, type BudgetCell, type buildBudgetComparison } from "@niho-finance/reports";

export type BudgetReport = ReturnType<typeof buildBudgetComparison>;

export function budgetRows(report: BudgetReport) {
  const accountRows = report.rows.map(({ account, values, total }) => ({
    key: account.id,
    label: account.name,
    cells: values,
    total,
    marker:
      account.kind === "expense" && total.difference > 0n
        ? "予算超過"
        : account.kind === "revenue" && total.difference < 0n
          ? "予算未達"
          : null,
    emphasis: false,
    group: account.group,
  }));
  const subtotal = (label: string, total: BudgetCell, cells: BudgetCell[]) => ({
    key: label,
    label,
    cells,
    total,
    marker: null,
    emphasis: true,
  });
  const expenses = (sales: BudgetCell, profit: BudgetCell) => {
    const budget = sales.budget - profit.budget;
    const actual = sales.actual - profit.actual;
    return { budget, actual, difference: actual - budget, ratio: percentageText(actual, budget) };
  };
  const costs = report.rows.some(({ account }) => account.group === "cost_of_sales");
  return [
    subtotal("売上高", report.sales.total, report.sales.months),
    ...accountRows.filter((row) => row.group === "sales"),
    subtotal(
      costs ? "売上原価・販売費及び一般管理費" : "販売費及び一般管理費",
      expenses(report.sales.total, report.operating.total),
      report.sales.months.map((sales, index) => expenses(sales, report.operating.months[index]!)),
    ),
    ...accountRows.filter((row) => row.group === "cost_of_sales" || row.group === "sga"),
    subtotal("営業利益", report.operating.total, report.operating.months),
    ...accountRows.filter(
      (row) => row.group !== "sales" && row.group !== "cost_of_sales" && row.group !== "sga",
    ),
  ];
}

export const BUDGET_LABELS = ["予算", "実績", "差額", "予算比"];

export function budgetCellValues(cell: BudgetCell) {
  return [cell.budget, cell.actual, cell.difference, cell.ratio];
}

export function budgetCsvRows(report: BudgetReport, monthly: boolean) {
  return [
    [
      "科目",
      ...(monthly
        ? report.columns.flatMap(({ label }) => BUDGET_LABELS.map((name) => `${label} ${name}`))
        : BUDGET_LABELS),
      "確認",
    ],
    ...budgetRows(report).map((row) => [
      row.label,
      ...(monthly ? row.cells : [row.total]).flatMap(budgetCellValues),
      row.marker,
    ]),
  ];
}
