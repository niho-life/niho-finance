import {
  NONE_KEY,
  partnerFilterLabel,
  statementComparisonPeriod,
  tagFilterLabel,
} from "@niho-finance/reports";
import Link from "next/link";
import { InfoButton } from "@/components/ui/info-button";
import { FormField, Select } from "@/components/ui/form";
import { formatAmountDisplay, withDisplayMinus } from "@/lib/format";
import {
  ADJUSTMENT_LABELS,
  buildFinancialStatementView,
  COMPARISON_LABELS,
  type FinancialStatementView,
} from "../_lib/financial-statement-view";
import {
  loadReports,
  parseReportParams,
  reportHref,
  resolvePeriodOrNull,
  type RawSearchParams,
} from "../_lib/query";
import type { StatementTab } from "../_lib/tabs";
import { segmentName } from "../_lib/format";
import { NoEntries, NoFiscalYear } from "./empty";
import { FilterChips } from "./filter-chips";
import { SectionHeading, WarningBand } from "./notices";
import { ReportFilters } from "./report-filters";
import { ReportsFrame } from "./reports-frame";
import { MonthlyStatement } from "./monthly-statement";
import { ReportSwitch } from "./report-switch";
import { StatementDisplaySwitch } from "./statement-display-switch";

function FinancialStatementTable({
  view,
  ledgerHref,
}: {
  view: FinancialStatementView;
  ledgerHref: (account: string, sub: string | null) => string;
}) {
  return (
    <div className="max-w-full overflow-x-auto rounded-card border border-border bg-surface">
      <table aria-label={view.title} className="w-full border-collapse text-sm">
        <thead className="border-b border-border text-xs text-muted">
          <tr>
            <th
              className="sticky left-0 z-[1] min-w-32 bg-surface px-4 py-3 text-left md:min-w-40"
              scope="col"
            >
              科目
            </th>
            {view.columns.map((label) => (
              <th className="whitespace-nowrap px-4 py-3 text-right" scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.rows.map(({ line, values }) => {
            if (line.kind === "section") {
              return (
                <tr key={line.key} className="border-b border-border bg-bg">
                  <th className="sticky left-0 bg-surface px-4 py-2 text-left">{line.label}</th>
                  <td colSpan={view.columns.length} />
                </tr>
              );
            }
            const emphasis =
              line.kind === "group" || line.kind === "subtotal" || line.kind === "total";
            return (
              <tr key={line.key} className={emphasis ? "border-t border-border font-bold" : ""}>
                <th
                  scope="row"
                  className="sticky left-0 max-w-44 bg-surface px-4 py-1.5 text-left [font-weight:inherit] md:max-w-none"
                  style={{ paddingInlineStart: `${1 + line.level * 0.75}rem` }}
                >
                  {line.accountId ? (
                    <Link
                      href={ledgerHref(line.accountId, line.subAccountId)}
                      prefetch={false}
                      className="hit-target inline-block underline-offset-4 hover:underline"
                    >
                      {line.label}
                    </Link>
                  ) : (
                    line.label
                  )}
                </th>
                {values.map((value, index) => (
                  <td
                    key={view.columns[index]}
                    className="num whitespace-nowrap px-4 py-1.5 text-right"
                  >
                    {typeof value === "bigint"
                      ? formatAmountDisplay(value)
                      : withDisplayMinus(value ?? "—")}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export async function FinancialStatementPage({
  tab,
  searchParams,
}: {
  tab: StatementTab;
  searchParams: RawSearchParams;
}) {
  const { source, today } = await loadReports();
  const params = parseReportParams(searchParams, source);
  const period = resolvePeriodOrNull(source, params.query, today);
  if (!period) return <NoFiscalYear />;
  if (params.statementDisplay === "monthly")
    return <MonthlyStatement tab={tab} source={source} period={period} params={params} />;

  const income = tab === "income-statement";
  const selected = income ? period : { ...period, segmentId: null };
  const view = buildFinancialStatementView(tab, source, selected, params);
  const compareAvailable = statementComparisonPeriod(source, selected, "previous-end") !== null;
  const adjustments = params.adjustments ?? "include";
  const comparisonMode = income ? "prior" : "previous-end";
  const comparison = params.statementComparison === comparisonMode ? comparisonMode : "none";
  const exportParams = {
    compare: compareAvailable ? comparison : null,
    adjustments,
    unit: params.statementUnit,
    partner: income ? params.partner : null,
    tag: income ? params.tag : null,
  };
  const controls = (
    <>
      {compareAvailable ? (
        <ReportSwitch
          label="比較"
          showLabel
          choices={(["none", comparisonMode] as const).map((value) => ({
            label: value === "none" ? "なし" : COMPARISON_LABELS[value],
            href: reportHref(tab, selected, { ...exportParams, compare: value }),
            current: comparison === value,
          }))}
        />
      ) : null}
      <StatementDisplaySwitch tab={tab} period={selected} params={exportParams} />
      <ReportFilters
        values={{
          partner: exportParams.partner,
          tag: exportParams.tag,
          adjustments,
          unit: params.statementUnit,
        }}
      >
        {income ? (
          <>
            <FormField label="取引先" htmlFor="statement-partner">
              <Select id="statement-partner" name="partner" defaultValue={params.partner ?? ""}>
                <option value="">すべて</option>
                <option value={NONE_KEY}>取引先なし</option>
                {source.partners.map((partner) => (
                  <option key={partner.id} value={partner.id}>
                    {partner.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="タグ" htmlFor="statement-tag">
              <Select id="statement-tag" name="tag" defaultValue={params.tag ?? ""}>
                <option value="">すべて</option>
                <option value={NONE_KEY}>タグなし</option>
                {source.memoTags.map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                  </option>
                ))}
              </Select>
            </FormField>
          </>
        ) : null}
        <FormField label="決算整理" htmlFor="statement-adjustments">
          <Select id="statement-adjustments" name="adjustments" defaultValue={adjustments}>
            {Object.entries(ADJUSTMENT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          label="表示単位"
          htmlFor="statement-unit"
          info={
            <InfoButton label="千円単位">
              各行と合計はそれぞれ千円未満を切り捨てるため、行を足した額が合計と異なることがあります。
            </InfoButton>
          }
        >
          <Select id="statement-unit" name="unit" defaultValue={params.statementUnit}>
            <option value="yen">円</option>
            <option value="thousand">千円（端数切捨て）</option>
          </Select>
        </FormField>
      </ReportFilters>
    </>
  );
  const remove = (name: "partner" | "tag" | "adjustments" | "unit") =>
    reportHref(tab, selected, { ...exportParams, [name]: null });
  const chips = [
    ...(exportParams.partner
      ? [
          {
            filter: partnerFilterLabel(source, exportParams.partner),
            removeHref: remove("partner"),
          },
        ]
      : []),
    ...(exportParams.tag
      ? [{ filter: tagFilterLabel(source, exportParams.tag), removeHref: remove("tag") }]
      : []),
    ...(adjustments !== "include"
      ? [
          {
            filter: {
              name: "決算整理",
              label: adjustments === "exclude" ? "除く" : "だけ",
              value: adjustments,
            },
            removeHref: remove("adjustments"),
          },
        ]
      : []),
    ...(params.statementUnit === "thousand"
      ? [
          {
            filter: { name: "表示単位", label: "千円", value: "thousand" },
            removeHref: remove("unit"),
          },
        ]
      : []),
  ];
  return (
    <ReportsFrame
      tab={tab}
      source={source}
      period={selected}
      controls={controls}
      hidden={{ compare: exportParams.compare }}
      linkParams={exportParams}
      exportParams={exportParams}
      exportable={!view.empty}
    >
      {view.warnings.length ? <WarningBand messages={view.warnings} /> : null}
      <SectionHeading
        id="financial-statement"
        aside={`${income && selected.segmentId ? segmentName(source.segments, selected.segmentId) : "全社"} · ${view.range}`}
      >
        {view.title}
      </SectionHeading>
      <FilterChips chips={chips} />
      {view.comparisonRange ? (
        <p className="mb-2 text-xs text-muted">{view.comparisonRange}</p>
      ) : null}
      {view.empty ? (
        <NoEntries />
      ) : (
        <FinancialStatementTable
          view={view}
          ledgerHref={(account, sub) =>
            reportHref("ledger", selected, {
              account,
              sub,
              adjustments,
              partner: exportParams.partner,
              tag: exportParams.tag,
            })
          }
        />
      )}
    </ReportsFrame>
  );
}
