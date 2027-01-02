import type { FiscalLanding } from "@niho-finance/reports";
import { formatAmountDisplay } from "@/lib/format";

export function landingPeriod({ fiscalYear }: FiscalLanding) {
  return `第 ${fiscalYear.no} 期・${fiscalYear.endDate.slice(0, 7).replace("-", "/")} まで`;
}

export function landingMetrics(landing: FiscalLanding) {
  return [
    { key: "sales", label: "売上", metric: landing.sales },
    { key: "profit", label: "利益（税引前）", metric: landing.profit },
    { key: "cash", label: "期末の現預金", metric: landing.cash },
  ] as const;
}

function comparisonLabel(kind: "budget" | "previous") {
  return kind === "budget" ? "予算" : "前の期";
}

export function landingDifference(
  { certain, comparison }: FiscalLanding["profit"],
  showSince = true,
) {
  if (!comparison) return null;
  const difference = certain - comparison.amount;
  const since = showSince && comparison.from ? `（${comparison.from.replace("-", "/")} から）` : "";
  return `${comparisonLabel(comparison.kind)}${since}との差 ${difference > 0n ? "+" : ""}${formatAmountDisplay(difference)} 円`;
}

export function landingTables(landing: FiscalLanding | null, hasProspects: boolean) {
  if (landing?.state !== "ready") return null;
  const metrics = landingMetrics(landing);
  const kinds = new Set(
    metrics.flatMap(({ metric }) => (metric.comparison ? [metric.comparison.kind] : [])),
  );
  const mixed = kinds.size > 1;
  const comparison = mixed ? "比べる額" : kinds.has("budget") ? "予算" : "前の期";
  const columns = [
    "項目",
    "確かな分",
    ...(hasProspects ? ["商談中も入れた分"] : []),
    ...(kinds.size ? [comparison, "差"] : []),
  ];
  const rows = metrics.map(({ label, metric: { certain, withProspects, comparison } }) => {
    const name = mixed && comparison ? `${label}（${comparisonLabel(comparison.kind)}）` : label;
    return [
      name,
      certain,
      ...(hasProspects ? [withProspects] : []),
      ...(kinds.size ? [comparison?.amount, comparison ? certain - comparison.amount : null] : []),
    ];
  });
  const budgetFrom = landing.sales.comparison?.from;
  return {
    title: ["今期の着地", landingPeriod(landing)],
    columns,
    rows,
    notes: [
      ...(landing.beforeConsumptionTax ? ["利益は消費税の納付を引く前です"] : []),
      ...(budgetFrom
        ? [`予算は ${budgetFrom.replace("-", "/")} からの額に、それより前の月の実績を足した額です`]
        : []),
    ],
    expenses: landing.uncovered.map(({ name, average }) => [name, average] as const),
  };
}
