"use client";
import { useId, useState } from "react";
import type { DealProfitDetail } from "@niho-finance/db";
import { segmentClass, segmentedClass } from "@/components/ui/segmented";
import { formatAmountDisplay as yen } from "@/lib/format";
import { Chart } from "./chart";
import { rate, TaxLabel } from "./numbers";

type Amount = bigint | null;
/** 上の行の内訳。字下げする。 */
const parts = ["登録済み", "受注残", "仕入と経費", "人件費"];
function percentage(gross: Amount, sales: Amount) {
  return gross === null || sales === null ? "—" : rate(gross, sales);
}
export function Comparison({ result, edit }: { result: DealProfitDetail; edit: () => void }) {
  const { deal } = result;
  const { budget, breakdown } = deal;
  const [forecast, setForecast] = useState(!deal.completed);
  const id = useId();
  const label = forecast ? "見込み" : "実績";
  const sales = forecast ? deal.forecastSales : deal.sales;
  const cost = forecast ? deal.forecastCost : deal.cost;
  const gross = forecast ? deal.forecast : deal.gross;
  const labour = forecast ? breakdown.labour : (deal.labour?.cost ?? 0n);
  const rows: (readonly [string, Amount, Amount, string])[] = [
    ["売上", budget.sales, sales, "売上"],
    ...(forecast
      ? ([
          ["登録済み", null, breakdown.sales, "売上"],
          ["受注残", null, breakdown.outstanding, "受注"],
        ] as const)
      : []),
    ["原価", budget.cost, cost, "原価"],
    [
      "仕入と経費",
      budget.expenses,
      forecast ? breakdown.expenses : deal.cost - labour,
      "仕入・経費",
    ],
    ...(deal.labour ? ([["人件費", budget.labour, labour, "人件費"]] as const) : []),
    ["粗利", budget.gross, gross, ""],
  ];
  const noBudget = budget.sales === null && budget.expenses === null && budget.labour === null;
  // 比べる売上がどちらも分かるときと、予算を決めていないときだけ図にする。
  const charted = sales !== null && (budget.sales !== null || noBudget);
  return (
    <section className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">収支</h2>
        <div role="tablist" aria-label="収支" className={segmentedClass}>
          {["見込み", "実績"].map((name, i) => (
            <button
              key={name}
              type="button"
              role="tab"
              id={id + i}
              aria-controls={id + "panel"}
              aria-selected={name === label}
              tabIndex={name === label ? 0 : -1}
              onClick={() => setForecast(i === 0)}
              onKeyDown={(e) => {
                if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
                e.preventDefault();
                const index = e.key === "Home" ? 0 : e.key === "End" ? 1 : 1 - i;
                setForecast(index === 0);
                document.getElementById(id + index)?.focus();
              }}
              className={segmentClass}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <TaxLabel result={result} />
      <div
        role="tabpanel"
        id={id + "panel"}
        aria-labelledby={id + (forecast ? 0 : 1)}
        className={
          "grid min-w-0 gap-3 " +
          (charted ? "min-[1280px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] min-[1280px]:gap-8" : "")
        }
      >
        {noBudget && sales === null && (
          <div className="flex flex-wrap items-center gap-3">
            予算がありません{" "}
            <button type="button" className="min-h-11 text-primary-ink font-bold" onClick={edit}>
              予算を決める
            </button>
          </div>
        )}
        {charted && (
          <Chart budget={budget} actual={{ sales, cost, gross }} label={label} edit={edit} />
        )}
        <table className="w-full table-fixed text-sm num [overflow-wrap:anywhere]">
          <thead className="text-muted">
            <tr className="whitespace-nowrap text-right">
              <th className="w-[29%] text-left">内訳（円）</th>
              <th>予算</th>
              <th>{label}</th>
              <th className="max-[389px]:hidden">差</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, planned, value, section]) => {
              const diff = planned === null || value === null ? null : value - planned;
              const delta =
                diff === null ? "—" : diff === 0n ? "" : (diff > 0n ? "+" : "") + yen(diff);
              const warning = name === "粗利" && forecast && value !== null && value < 0n;
              const amount = value === 0n ? "" : yen(value);
              const part = parts.includes(name);
              return (
                <tr key={name} className="border-b border-border text-right">
                  <th
                    scope="row"
                    className={
                      "text-left py-3 whitespace-nowrap " + (part ? "pl-4 font-normal" : "")
                    }
                  >
                    {name}
                  </th>
                  <td>{planned === 0n ? "" : yen(planned)}</td>
                  <td className={warning ? "text-danger" : ""}>
                    {section && value !== null && value !== 0n ? (
                      <a
                        href={"#" + section}
                        className="inline-flex max-w-full min-h-11 items-center underline underline-offset-4"
                      >
                        {amount}
                      </a>
                    ) : (
                      amount
                    )}
                    {warning && <span className="block">赤字見込み</span>}
                    <span className="block min-[390px]:hidden text-xs text-muted">
                      {!!diff && "差 " + delta}
                    </span>
                  </td>
                  <td className="max-[389px]:hidden">{delta}</td>
                </tr>
              );
            })}
            <tr className="text-right">
              <th scope="row" className="text-left py-3 whitespace-nowrap">
                粗利率
              </th>
              <td>{percentage(budget.gross, budget.sales)}</td>
              <td>{percentage(gross, sales)}</td>
              <td className="max-[389px]:hidden" />
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
