import type { AssetSchedule } from "@niho-finance/reports";
import { summarizeAssetSchedules } from "@niho-finance/reports";
import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { formatAmountDisplay, formatDate, formatYenDisplay } from "@/lib/format";

export function AnnualSchedule({
  assets,
  viewer,
}: {
  assets: readonly AssetSchedule[];
  viewer: boolean;
}) {
  const { years, rows } = summarizeAssetSchedules(assets);
  if (!rows.length) return <EmptyState title="償却予定がありません" />;
  return (
    <div className="overflow-x-auto rounded-card border border-border">
      <table className="w-full border-collapse text-[13px]">
        <caption className="sr-only">年度別の償却予定（円）</caption>
        <thead className="bg-surface-2">
          <tr>
            <th scope="col" className="sticky left-0 min-w-36 bg-surface-2 p-2 text-left">
              固定資産
            </th>
            {years.map((year) => (
              <th
                scope="col"
                key={year.startDate + year.endDate}
                className="min-w-28 p-2 text-right"
              >
                {year.fiscalYearNo === null ? "予定" : `第 ${year.fiscalYearNo} 期`}
                <span className="num block whitespace-nowrap text-[11px] font-normal text-muted">
                  期末 {formatDate(year.endDate)}
                </span>
              </th>
            ))}
            <th scope="col" className="min-w-28 p-2 text-right">
              合計（円）
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-b border-border">
              <th scope="row" className="sticky left-0 bg-surface p-2 text-left">
                {viewer ? (
                  row.name
                ) : (
                  <Link href={`/closing/assets/${row.id}`} className="underline underline-offset-4">
                    {row.name}
                  </Link>
                )}
              </th>
              {years.map((year, index) => (
                <td key={year.startDate + year.endDate} className="num p-2 text-right">
                  {formatAmountDisplay(row.amounts[index])}
                </td>
              ))}
              <td className="num p-2 text-right font-bold">{formatYenDisplay(row.total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="bg-surface-2 font-bold">
          <tr>
            <th scope="row" className="sticky left-0 bg-surface-2 p-2 text-left">
              合計（円）
            </th>
            {years.map((year) => (
              <td key={year.startDate + year.endDate} className="num p-2 text-right">
                {formatYenDisplay(year.amount)}
              </td>
            ))}
            <td className="num p-2 text-right">
              {formatYenDisplay(rows.reduce((sum, row) => sum + row.total, 0n))}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
