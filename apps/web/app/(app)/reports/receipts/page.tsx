import type { Metadata } from "next";
import { formatPeriod } from "@/lib/format";
import { NoFiscalYear } from "../_components/empty";
import { ReceiptsTable } from "../_components/receipts-table";
import { ReportSwitch } from "../_components/report-switch";
import { ReportsFrame } from "../_components/reports-frame";
import { loadReports, parseReportParams, reportHref, resolvePeriodOrNull } from "../_lib/query";
import { loadReceipts } from "../_lib/receipts";

export const metadata: Metadata = { title: "受け取り方" };

export default async function ReceiptsPage({ searchParams }: PageProps<"/reports/receipts">) {
  const { prisma, source, today } = await loadReports();
  const params = parseReportParams(await searchParams, source);
  const period = resolvePeriodOrNull(source, params.query, today);
  if (!period) return <NoFiscalYear />;
  const view = await loadReceipts(
    prisma,
    source,
    period,
    today,
    params.statementComparison === "prior",
  );
  const { current, prior } = view;
  const extra = { compare: prior ? "prior" : null };
  return (
    <ReportsFrame
      tab="receipts"
      source={source}
      period={current}
      exportable={view.rows.length > 0}
      meta={`第${current.fiscalYear.no}期 ${formatPeriod(current.from, current.to)}`}
      hidden={extra}
      exportParams={extra}
      controls={
        view.previous && (
          <ReportSwitch
            label="比較"
            choices={[
              { label: "比較なし", current: !prior, href: reportHref("receipts", current) },
              {
                label: "前の同じ期間",
                current: !!prior,
                href: reportHref("receipts", current, { compare: "prior" }),
              },
            ]}
          />
        )
      }
    >
      {view.rows.length ? (
        <ReceiptsTable view={view} />
      ) : (
        <p className="text-sm text-muted">受け取り方の集計なし</p>
      )}
    </ReportsFrame>
  );
}
