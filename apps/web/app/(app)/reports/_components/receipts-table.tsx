import Link from "next/link";
import { formatAmountDisplay } from "@/lib/format";
import type { ReceiptView } from "../_lib/receipts";

function display(value: string | bigint) {
  return typeof value === "bigint" ? formatAmountDisplay(value) : value;
}

const linkClass = "flex min-h-11 items-center md:min-h-0 underline underline-offset-4";

export function ReceiptsTable({ view }: { view: ReceiptView }) {
  const grid = {
    gridTemplateColumns:
      "minmax(9rem,1.4fr) repeat(" + (view.columns.length - 1) + ",minmax(6.5rem,1fr))",
  };
  return (
    <section className="min-w-0 max-w-full space-y-2 text-sm tabular-nums">
      <h2 className="font-bold">受け取り方（円）</h2>
      {view.prior && <p className="text-muted">前の同じ期間 {view.priorLabel}</p>}
      <div className="overflow-x-auto">
        <div role="table" aria-label="受け取り方" className="md:min-w-min">
          <div
            role="row"
            style={grid}
            className="hidden bg-surface-2 text-right text-muted md:grid"
          >
            {view.columns.map((label) => (
              <div key={label} role="columnheader" className="p-2 first:text-left">
                {label}
              </div>
            ))}
          </div>
          {view.rows.map((row) => (
            <div
              key={row.key}
              role="row"
              style={grid}
              className={`group grid-cols-1 border-b border-border py-2 md:grid ${row.total ? "bg-surface-2 font-bold" : ""}`}
            >
              <div role="rowheader" className="min-w-0 break-words px-2 font-bold md:py-1">
                {row.href ? (
                  <Link href={row.href} className={linkClass}>
                    {row.details[0]?.value}
                  </Link>
                ) : (
                  row.details[0]?.value
                )}
              </div>
              {row.details.slice(1).map(({ label, value, priorValue, note }) => {
                const compact = ["売上", "手数料", "入金", "残り"].includes(label);
                return (
                  <div
                    key={label}
                    role="cell"
                    className={`min-w-0 flex-wrap justify-between gap-x-2 px-2 py-1 text-right md:block ${compact ? "flex" : "hidden group-has-[details[open]]:flex"}`}
                  >
                    <span className="text-muted md:hidden">{label}</span>
                    <div className="min-w-0 break-words">
                      {display(value)}
                      {note && <div className="text-xs text-muted">{note}</div>}
                      {label === "手数料" && row.pendingHref && (
                        <Link href={row.pendingHref} className={linkClass + " justify-end"}>
                          {row.pendingLabel}
                        </Link>
                      )}
                      {priorValue !== undefined && (
                        <div className="text-xs text-muted">前 {display(priorValue)}</div>
                      )}
                    </div>
                  </div>
                );
              })}
              <details className="md:hidden">
                <summary className="flex min-h-11 cursor-pointer items-center gap-1 px-2 text-muted">
                  内訳
                  <span aria-hidden="true" className="group-has-[details[open]]:rotate-180">
                    ▾
                  </span>
                </summary>
              </details>
            </div>
          ))}
        </div>
      </div>
      <p className="flex flex-wrap gap-x-1 break-words">
        {view.check.map((value, i) => (
          <span key={i} className="min-w-0">
            {display(value)}
          </span>
        ))}
      </p>
    </section>
  );
}
