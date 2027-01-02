import { isPlanIncome, type CashPlanMovement, type CashPlanReport } from "@niho-finance/reports";

import { formatAmountDisplay } from "@/lib/format";
import type { loadCashPlan } from "@niho-finance/db";
export type Plan = Awaited<ReturnType<typeof loadCashPlan>>;
export type BreakdownItem = NonNullable<CashPlanMovement["item"]> & {
  month: string;
  amount: bigint;
};
export type CashPlanMode = "cash" | "profit";
export interface CashPlanViewRow {
  key: string;
  label: string;
  values: (bigint | null)[];
  assumptionId?: string | null;
  sourceHref?: string;
  detail?: boolean;
  group?: boolean;
  layer?: CashPlanMovement["layer"];
  items?: BreakdownItem[];
  overlapMonths?: string[];
}

export function cashPlanViewRows(
  view: CashPlanReport,
  mode: CashPlanMode,
  payrollSummary = false,
  overlaps: Record<string, string[]> = {},
): CashPlanViewRow[] {
  const rows = new Map<
    string,
    { values: (bigint | null)[]; source: CashPlanMovement; items: BreakdownItem[] }
  >();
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
    const incoming = mode === "cash" ? amount > 0n : isPlanIncome(movement);
    const key = `${incoming ? "in" : "out"}:${summary ? "payroll" : movement.key}`;
    const source = summary
      ? { ...movement, name: "給与・会社負担 合計", sourceHref: undefined }
      : movement;
    const row = rows.get(key) ?? { source, values: view.columns.map(() => null), items: [] };
    if (movement.item) row.items.push({ ...movement.item, month, amount });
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
        .map(([rowKey, { source, values, items }]) => ({
          key: rowKey,
          label: source.name,
          values,
          detail: true,
          assumptionId: source.assumptionId,
          sourceHref: source.sourceHref,
          layer: source.layer,
          items,
          overlapMonths: overlaps[source.key],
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

export function outlookParams(mode: CashPlanMode, prospects: boolean) {
  return { view: "plan", mode, prospects: prospects ? "1" : undefined };
}

export function outlookTitle(mode: CashPlanMode) {
  return mode === "cash" ? "収支の見込み（資金）" : "収支の見込み（損益）";
}

export function outlookNotices(
  plan: Pick<
    Plan,
    "undated" | "prospectsWithoutDate" | "excludedReceipts" | "recurringInvoiceOverlap"
  >,
  customerDetail: boolean,
) {
  const { undated, prospectsWithoutDate, excludedReceipts, recurringInvoiceOverlap } = plan;
  const notices: { text: string; link?: { href: string; label: string } }[] = [];
  const deals = customerDetail ? { href: "/customers/deals", label: "案件を見る" } : undefined;
  if (undated.count)
    notices.push({
      text:
        `時期か金額が未定の受注 ${undated.count} 件・${formatAmountDisplay(undated.amount)} 円は入っていません` +
        (undated.cost ? `（原価 ${formatAmountDisplay(undated.cost)} 円も入っていません）` : ""),
      link: deals,
    });
  else if (undated.cost)
    notices.push({
      text: `時期が未定の案件の原価 ${formatAmountDisplay(undated.cost)} 円は入っていません`,
      link: deals,
    });
  if (prospectsWithoutDate.count)
    notices.push({
      text: `金額か受注予定日が未定、または受注予定日を過ぎた商談中の案件 ${prospectsWithoutDate.count} 件は入っていません`,
      link: deals,
    });
  if (excludedReceipts.count)
    notices.push({
      text: `入っていない入金 ${excludedReceipts.count} 件・${formatAmountDisplay(excludedReceipts.amount)} 円（期限が今日・過ぎた・無い請求書）`,
      link: { href: "/receivables", label: "売掛を見る" },
    });
  if (recurringInvoiceOverlap.length)
    notices.push({
      text: `定期請求と同じ取引先・同じ額の定期取引を除いています · ${recurringInvoiceOverlap.join("、")}。別の契約なら、定期取引の設定で「定期請求と別に数える」を入にしてください`,
      link: { href: "/settings/recurring", label: "定期取引の設定を開く" },
    });
  return notices;
}

export function lineStatus(plan: Plan, line: Plan["lines"][number]) {
  const month = plan.today.slice(0, 7);
  if (
    line.direction !== "in" ||
    line.partnerId ||
    line.startMonth > month ||
    (line.kind === "once" ? line.startMonth !== month : line.endMonth && line.endMonth < month)
  )
    return;
  const actual = line.accountId
    ? plan.source.entries.reduce((sum, entry) => {
        if (entry.kind === "closing" || entry.entryDate.slice(0, 7) !== month) return sum;
        return entry.lines.reduce(
          (value, item) =>
            item.accountId === line.accountId
              ? value + (item.side === "credit" ? item.amount : -item.amount)
              : value,
          sum,
        );
      }, 0n)
    : null;
  return {
    actual,
    settled: !!line.settledThrough && line.settledThrough >= month,
    updatedAt: line.updatedAt.toISOString(),
  };
}
