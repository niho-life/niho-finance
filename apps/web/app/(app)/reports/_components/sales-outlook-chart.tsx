import type { CashPlanReport, FrozenBudgetLine } from "@niho-finance/reports";
import { formatAmountDisplay } from "@/lib/format";

const layers = [
  { key: "actual", label: "実績", opacity: 1 },
  { key: "order", label: "受注済みの案件", opacity: 0.78 },
  { key: "recurring", label: "定期請求", opacity: 0.56 },
  { key: "manual", label: "手で足した行", opacity: 0.34 },
  { key: "prospect", label: "商談中の案件", opacity: 1 },
] as const;

export function SalesOutlookChart({
  view,
  salesAccounts,
  budget,
  prospects,
}: {
  view: CashPlanReport;
  salesAccounts: ReadonlySet<string>;
  budget: readonly (FrozenBudgetLine | { month: string; accountId: null })[];
  prospects: boolean;
}) {
  const months = view.columns.map((column) => ({
    key: column.key,
    label: column.label,
    values: new Map<string, bigint>(),
    budget: 0n,
    hasBudget: false,
  }));
  const byMonth = new Map(months.map((month) => [month.key, month]));
  for (const move of view.movements) {
    if (!move.profitMonth || !move.accountId || !salesAccounts.has(move.accountId)) continue;
    const month = byMonth.get(move.profitMonth);
    if (!month) continue;
    const key =
      move.layer ??
      (move.assumptionId ? "manual" : move.key.startsWith("profit:") ? "actual" : null);
    if (!key || (key === "prospect" && !prospects)) continue;
    month.values.set(key, (month.values.get(key) ?? 0n) + move.profit);
  }
  const visible = layers.filter((layer) => months.some((month) => month.values.get(layer.key)));
  if (!visible.length) return null;
  for (const line of budget) {
    const month = byMonth.get(line.month);
    if (!month) continue;
    month.hasBudget = true;
    if (line.accountId && salesAccounts.has(line.accountId)) month.budget += line.amount;
  }

  const stacks = months.map((month) => {
    let up = 0n,
      down = 0n;
    const parts = visible.flatMap((layer) => {
      const amount = month.values.get(layer.key) ?? 0n;
      if (!amount) return [];
      const start = amount > 0n ? up : down;
      if (amount > 0n) up += amount;
      else down += amount;
      return [{ layer, amount, start, end: start + amount }];
    });
    return { parts, up, down };
  });
  const boundaries = months.flatMap((month, i) => [month.budget, stacks[i]!.up, stacks[i]!.down]);
  const hi = boundaries.reduce((max, value) => (max > value ? max : value), 0n);
  const lo = boundaries.reduce((min, value) => (min < value ? min : value), 0n);
  const y = (value: bigint) => 8 + (Number(hi - value) / Number(hi - lo)) * 174;
  const x = (i: number) => i * 64 + 32;
  const hasBudget = months.some((month) => month.hasBudget);
  const summary = months
    .map(
      (month) =>
        month.label +
        " " +
        formatAmountDisplay([...month.values.values()].reduce((sum, value) => sum + value, 0n)) +
        " 円",
    )
    .join("、");
  return (
    <figure className="mb-4">
      <div className="overflow-x-auto">
        <svg
          className="w-full min-w-[768px]"
          viewBox={`0 0 ${months.length * 64} 208`}
          role="img"
          aria-label={`月ごとの売上（${visible.map((layer) => layer.label).join("・")}）${summary}`}
        >
          <defs>
            <pattern
              id="outlook-stripes"
              width="7"
              height="7"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <path d="M0 0V7" stroke="var(--primary)" strokeWidth="3" />
            </pattern>
          </defs>
          {months.map((month, i) => (
            <g key={month.key}>
              {stacks[i]!.parts.map(({ layer, amount, start, end }) => (
                <rect
                  key={layer.key}
                  x={x(i) - 19}
                  width="38"
                  y={Math.min(y(start), y(end))}
                  height={Math.abs(y(start) - y(end))}
                  fill={layer.key === "prospect" ? "url(#outlook-stripes)" : "var(--primary)"}
                  fillOpacity={layer.opacity}
                  stroke={layer.key === "prospect" ? "var(--primary)" : "var(--surface)"}
                  strokeWidth={layer.key === "prospect" ? 1 : 2}
                  vectorEffect="non-scaling-stroke"
                >
                  <title>{`${month.label} ${layer.label} ${formatAmountDisplay(amount)} 円`}</title>
                </rect>
              ))}
              <text x={x(i)} y="201" textAnchor="middle" fontSize="11" fill="var(--muted)">
                {month.label}
              </text>
            </g>
          ))}
          <line x1="0" x2={months.length * 64} y1={y(0n)} y2={y(0n)} stroke="var(--muted)" />
          {hasBudget
            ? months.map((month, i) =>
                month.hasBudget ? (
                  <path
                    key={month.key}
                    d={
                      `M${x(i) - 24} ${y(month.budget)} H${x(i) + 24}` +
                      (months[i + 1]?.hasBudget
                        ? ` L${x(i + 1) - 24} ${y(months[i + 1]!.budget)}`
                        : "")
                    }
                    stroke="var(--text)"
                    strokeWidth="2"
                    fill="none"
                  >
                    <title>{`${month.label} 予算 ${formatAmountDisplay(month.budget)} 円`}</title>
                  </path>
                ) : null,
              )
            : null}
        </svg>
      </div>
      <figcaption className="mt-1 flex flex-wrap gap-3 text-xs text-muted">
        {visible.map((layer) => (
          <span key={layer.key} className="inline-flex items-center gap-1">
            <span
              className="size-3"
              style={{
                background:
                  layer.key === "prospect"
                    ? "repeating-linear-gradient(45deg,var(--primary) 0 2px,transparent 2px 4px)"
                    : "var(--primary)",
                opacity: layer.opacity,
              }}
            />
            {layer.label}
          </span>
        ))}
        {hasBudget ? (
          <span className="inline-flex items-center gap-1">
            <span className="h-0.5 w-4 bg-text" />
            予算
          </span>
        ) : null}
      </figcaption>
    </figure>
  );
}
