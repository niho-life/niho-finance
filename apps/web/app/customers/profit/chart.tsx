import { formatAmountDisplay as yen } from "@/lib/format";

type Amounts = { sales: bigint | null; cost: bigint | null; gross: bigint | null };
function short(value: bigint | null) {
  if (value === null) return "—";
  const abs = value < 0n ? -value : value;
  const unit = abs >= 100000000n ? 100000000n : 10000n;
  if (abs < 10000n) return yen(value);
  const tenths = (abs * 10n + unit / 2n) / unit;
  return (
    (value < 0n ? "−" : "") +
    tenths / 10n +
    (tenths % 10n ? "." + (tenths % 10n) : "") +
    (unit === 10000n ? "万" : "億")
  );
}

export function Chart({
  budget,
  actual,
  label,
  edit,
}: {
  budget: Amounts & { labour: bigint | null; expenses: bigint | null };
  actual: Amounts;
  label: string;
  edit: () => void;
}) {
  const noBudget = budget.sales === null && budget.expenses === null && budget.labour === null;
  if (actual.sales === null || (budget.sales === null && !noBudget)) return null;
  const values = [budget, actual];
  const heights = values.flatMap(({ sales, cost, gross }) => [
    sales ?? 0n,
    gross ?? 0n,
    (sales ?? 0n) - (cost ?? 0n),
  ]);
  const high = heights.reduce((a, b) => (a > b ? a : b), 0n);
  const low = heights.reduce((a, b) => (a < b ? a : b), 0n);
  const range = high - low || 1n;
  const y = (value: bigint) => 30 + Number(((high - value) * 1200n) / range) / 10;
  const zero = y(0n);
  return (
    <div className="grid grid-cols-2 gap-2">
      {values.map(({ sales, cost, gross }, i) => {
        const title = i ? label : "予算";
        if (!i && noBudget)
          return (
            <div key={title} className="grid place-content-center gap-2 text-center">
              <p>予算がありません</p>
              <button type="button" className="min-h-11 font-bold text-primary-ink" onClick={edit}>
                予算を決める
              </button>
            </div>
          );
        return (
          <div key={title} className="min-w-0 text-center">
            <h3 className="font-bold">{title}</h3>
            <svg
              role="img"
              aria-label={
                title +
                "、売上 " +
                yen(sales) +
                " 円、原価 " +
                yen(cost) +
                " 円、粗利 " +
                yen(gross) +
                " 円"
              }
              viewBox="0 0 132 180"
              className="mx-auto w-full max-w-[164px]"
              textAnchor="middle"
              fontSize="10"
              fill="var(--text)"
            >
              <line x1="0" x2="132" y1={zero} y2={zero} stroke="var(--border-2)" />
              {(
                [
                  ["売上", sales, "--muted"],
                  ["原価", cost, "--border-2"],
                  ["粗利", gross, "--primary"],
                ] as const
              ).map(([name, value, color], j) => {
                const x = 22 + 44 * j;
                const start = j === 1 ? y(sales ?? 0n) : zero;
                const end = j === 1 ? y((sales ?? 0n) - (value ?? 0n)) : y(value ?? 0n);
                const r = Math.min(4, Math.abs(end - start));
                const bend = end + (end < start ? r : -r);
                return (
                  <g key={name}>
                    <title>{name + " " + yen(value) + " 円"}</title>
                    {value !== null && (
                      <path
                        fill={"var(" + color + ")"}
                        d={
                          "M" +
                          (x - 15) +
                          " " +
                          start +
                          " V" +
                          bend +
                          " Q" +
                          (x - 15) +
                          " " +
                          end +
                          " " +
                          (x - 15 + r) +
                          " " +
                          end +
                          " H" +
                          (x + 15 - r) +
                          " Q" +
                          (x + 15) +
                          " " +
                          end +
                          " " +
                          (x + 15) +
                          " " +
                          bend +
                          " V" +
                          start +
                          " Z"
                        }
                      />
                    )}
                    <text x={x} y={Math.min(start, end) - 6}>
                      {short(value)}
                    </text>
                    <text x={x} y="172">
                      {name}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        );
      })}
    </div>
  );
}
