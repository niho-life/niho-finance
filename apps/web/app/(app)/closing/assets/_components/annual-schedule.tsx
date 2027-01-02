import type { CalendarDate } from "@niho-finance/ledger";
import type { AssetSchedule } from "@niho-finance/reports";
import { summarizeAssetSchedules } from "@niho-finance/reports";
import Link from "next/link";
import { EmptyState } from "@/components/ui/empty-state";
import { formatAmountDisplay, formatDate, formatYenDisplay } from "@/lib/format";

const VISIBLE_YEARS = 5;

export function AnnualSchedule({
  assets,
  viewer,
  from,
}: {
  assets: readonly AssetSchedule[];
  viewer: boolean;
  from?: CalendarDate;
}) {
  const { years, rows } = summarizeAssetSchedules(
    assets
      .map((asset) => ({
        ...asset,
        periods: asset.periods.filter((period) => !from || period.startDate >= from),
      }))
      .filter((asset) => asset.periods.length > 0),
  );
  if (!rows.length) return <EmptyState title="償却予定がありません" />;
  const visible = years.slice(0, VISIBLE_YEARS);
  const later = years.slice(VISIBLE_YEARS).reduce((sum, year) => sum + year.amount, 0n);
  return (
    <div className="min-w-0 rounded-card border border-border">
      <table className="w-full table-fixed border-collapse text-[13px] md:hidden">
        <thead className="bg-surface-2">
          <tr>
            <th scope="col" className="p-2 text-left">
              期
            </th>
            <th scope="col" className="p-2 text-right">
              償却額（円）
            </th>
          </tr>
        </thead>
        <tbody>
          {visible.map((year) => (
            <tr key={year.startDate + year.endDate} className="border-b border-border">
              <th scope="row" className="p-2 text-left">
                {year.fiscalYearNo === null ? "予定" : `第 ${year.fiscalYearNo} 期`}
                <span className="num block text-[11px] text-muted">
                  {formatDate(year.endDate)} 期末
                </span>
              </th>
              <td className="num p-2 text-right">{formatYenDisplay(year.amount)}</td>
            </tr>
          ))}
          <tr>
            <th scope="row" className="p-2 text-left">
              以降
            </th>
            <td className="num p-2 text-right">{formatYenDisplay(later)}</td>
          </tr>
        </tbody>
      </table>
      <table className="hidden w-full table-fixed border-collapse text-[12px] md:table lg:text-[13px]">
        <caption className="sr-only">年度別の償却予定（円）</caption>
        <thead className="bg-surface-2">
          <tr>
            <th scope="col" className="w-[20%] p-2 text-left">
              固定資産
            </th>
            {visible.map((year) => (
              <th scope="col" key={year.startDate + year.endDate} className="p-2 text-right">
                {year.fiscalYearNo === null ? "予定" : `第 ${year.fiscalYearNo} 期`}（円）
                <span className="num block text-[11px] font-normal text-muted">
                  {formatDate(year.endDate)} 期末
                </span>
              </th>
            ))}
            <th scope="col" className="p-2 text-right">
              以降（円）
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-b border-border">
              <th scope="row" className="p-2 text-left break-words">
                {viewer ? (
                  row.name
                ) : (
                  <Link href={`/closing/assets/${row.id}`} className="underline underline-offset-4">
                    {row.name}
                  </Link>
                )}
                {row.accumulatedBefore
                  .filter((value) => value !== null)
                  .slice(0, 1)
                  .map((value) => (
                    <span key={row.id} className="block text-xs font-normal text-muted">
                      期首の償却累計額 {formatYenDisplay(value)} 円
                    </span>
                  ))}
              </th>
              {visible.map((year, index) => (
                <td key={year.startDate + year.endDate} className="num p-2 text-right break-all">
                  {formatAmountDisplay(row.amounts[index])}
                </td>
              ))}
              <td className="num p-2 text-right break-all">
                {formatYenDisplay(
                  row.amounts
                    .slice(VISIBLE_YEARS)
                    .reduce<bigint>((sum, amount) => sum + (amount ?? 0n), 0n),
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="bg-surface-2 font-bold">
          <tr>
            <th scope="row" className="p-2 text-left">
              合計（円）
            </th>
            {visible.map((year) => (
              <td key={year.startDate + year.endDate} className="num p-2 text-right break-all">
                {formatYenDisplay(year.amount)}
              </td>
            ))}
            <td className="num p-2 text-right break-all">{formatYenDisplay(later)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
