import { hasReceipts, type ReportPeriod, type ReportSource } from "@niho-finance/reports";
import { loadCompanyFeatures } from "@/lib/data";
import type { ReactNode } from "react";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { fiscalYearLabel } from "../_lib/format";
import { exportHref, type ExtraParams } from "../_lib/query";
import type { ReportTab } from "../_lib/tabs";
import { ConditionForm } from "./condition-form";
import { ReportTabs } from "./report-tabs";

/**
 * The frame of every tab (14-reports §2): 「帳簿」 with 第 n 期, the conditions, 「CSV」「PDF」 for
 * the tab as it is shown, and the tab row.
 */
export async function ReportsFrame({
  tab,
  source,
  period,
  hidden,
  linkParams,
  controls,
  exportParams = {},
  exportable,
  conditions = true,
  segmentSwitch,
  meta,
  headerActions,
  leadingControls,
  children,
}: {
  tab: ReportTab;
  source: ReportSource;
  period: ReportPeriod;
  /** Tab parameters the condition form keeps (総勘定元帳's account and sub-account). */
  hidden?: ExtraParams;
  /** Tab parameters that are form controls, kept by the 今月 / 前月 / 今期 / 任意 links (仕訳帳's state). */
  linkParams?: ExtraParams;
  controls?: ReactNode;
  /** Tab parameters of the CSV / PDF links. */
  exportParams?: ExtraParams;
  /** `false` when there is nothing to write (empty report, no account chosen). */
  exportable: boolean;
  /** `false`: the tab takes no conditions (資金繰り, 21 §6) and the form is left out. */
  conditions?: boolean;
  /** Overrides whether the segment switch is shown (集計's segment axis hides it). */
  segmentSwitch?: boolean;
  /** Replaces 「第 n 期 …」 next to the title (資金繰り shows its 90 days). */
  meta?: ReactNode;
  headerActions?: ReactNode;
  leadingControls?: ReactNode;
  children: ReactNode;
}) {
  const { segments, books } = await loadCompanyFeatures();
  // Plain links (not next/link): a download must not be prefetched or fetched as a page, or the
  // audit log would record exports nobody asked for.
  const combinedTrialBalance = tab === "balance-sheet" || tab === "income-statement";
  const exportLink = (format: "csv" | "pdf", label: string, report: ReportTab = tab) => (
    <a
      href={exportHref(report, format, period, report === tab ? exportParams : {})}
      className={buttonClass({ variant: "secondary", size: "sm", className: "min-h-11" })}
    >
      {label}
    </a>
  );
  return (
    <>
      <PageHeader
        title="帳簿"
        meta={meta ?? fiscalYearLabel(period)}
        actions={
          <>
            {headerActions}
            {exportable || combinedTrialBalance ? (
              <details className="relative">
                <summary className="control flex min-h-11 w-max cursor-pointer items-center whitespace-nowrap py-1 text-[13px]">
                  書き出す
                </summary>
                <div className="absolute right-0 z-20 mt-1 grid w-max gap-1 rounded-card border border-border bg-surface p-2 shadow-md">
                  {exportable ? (
                    <>
                      {exportLink("csv", combinedTrialBalance ? "この表（CSV）" : "CSV")}
                      {exportParams.view === "plan"
                        ? null
                        : exportLink("pdf", combinedTrialBalance ? "この表（PDF）" : "PDF")}
                    </>
                  ) : null}
                  {combinedTrialBalance ? (
                    <>
                      {exportLink("csv", "試算表（CSV）", "trial-balance")}
                      {exportLink("pdf", "試算表（PDF）", "trial-balance")}
                    </>
                  ) : null}
                </div>
              </details>
            ) : null}
          </>
        }
      />
      <SectionTabs section="books" current="reports" />
      <ReportTabs
        current={tab}
        showSegments={segments}
        showReceipts={books && hasReceipts(source, period.fiscalYear)}
        period={period}
        statementParams={
          tab === "balance-sheet" || tab === "income-statement" ? linkParams : undefined
        }
      />
      {conditions || leadingControls ? (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {leadingControls}
          {conditions ? (
            <ConditionForm
              tab={tab}
              source={source}
              period={period}
              hidden={hidden}
              linkParams={linkParams}
              controls={controls}
              segmentSwitch={segments ? segmentSwitch : false}
            />
          ) : null}
        </div>
      ) : null}
      {children}
    </>
  );
}
