import type { CashPlanMovement, CashPlanReport } from "@niho-finance/reports";

export type CashPlanMode = "cash" | "profit";
export interface CashPlanViewRow {
  key: string;
  label: string;
  values: (bigint | null)[];
  assumptionId?: string | null;
  sourceHref?: string;
  detail?: boolean;
  group?: boolean;
}

export function cashPlanViewRows(
  view: CashPlanReport,
  mode: CashPlanMode,
  payrollSummary = false,
): CashPlanViewRow[] {
  const rows = new Map<string, { values: (bigint | null)[]; source: CashPlanMovement }>();
  const columns = new Map(view.columns.map((column, index) => [column.key, index]));
  for (const movement of view.movements) {
    const month = mode === "cash" ? movement.cashMonth : movement.profitMonth;
    const amount = mode === "cash" ? movement.amount : movement.profit;
    if (!month || amount === 0n) continue;
    const index = columns.get(month);
    if (
      index === undefined ||
      (mode === "cash" && (view.columns[index]?.actual || view.columns[index]?.closing === null))
    )
      continue;
    const summary = payrollSummary && movement.key.startsWith("payroll:");
    const key = `${amount > 0n ? "in" : "out"}:${summary ? "payroll" : movement.key}`;
    const source = summary
      ? { ...movement, name: "給与・会社負担 合計", sourceHref: undefined }
      : movement;
    const row = rows.get(key) ?? { source, values: view.columns.map(() => null) };
    row.values[index] = (row.values[index] ?? 0n) + amount;
    rows.set(key, row);
  }
  const groups = (incoming: boolean): CashPlanViewRow[] => {
    const key = incoming ? "in" : "out";
    const label = mode === "cash" ? (incoming ? "入金" : "出金") : incoming ? "売上" : "費用";
    return [
      { key: `group:${key}`, label, values: [], group: true },
      ...Array.from(rows)
        .filter(([rowKey]) => rowKey.startsWith(`${key}:`))
        .map(([rowKey, { source, values }]) => ({
          key: rowKey,
          label: source.name,
          values,
          detail: true,
          assumptionId: source.assumptionId,
          sourceHref: source.sourceHref,
        })),
      {
        key,
        label: `${label} 計`,
        values: view.columns.map((column) =>
          mode === "cash"
            ? incoming
              ? column.cashIn
              : -column.cashOut
            : incoming
              ? column.income
              : -column.expense,
        ),
      },
    ];
  };
  return [
    ...(mode === "cash"
      ? [
          {
            key: "opening",
            label: "月初の現預金",
            values: view.columns.map((month) => month.opening),
          },
        ]
      : []),
    ...groups(true),
    ...groups(false),
    mode === "cash"
      ? {
          key: "closing",
          label: "月末の現預金",
          values: view.columns.map((month) => month.closing),
        }
      : { key: "profit", label: "利益", values: view.columns.map((month) => month.profit) },
  ];
}
