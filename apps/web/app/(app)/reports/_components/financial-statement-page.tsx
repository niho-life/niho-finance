import { NONE_KEY, statementComparisonPeriod } from "@niho-finance/reports";
import Link from "next/link";
import { formatAmountDisplay } from "@/lib/format";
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
import { AutoSubmitSelect } from "./auto-submit-select";
import { COMPACT_CONTROL } from "./condition-form";
import { NoEntries, NoFiscalYear } from "./empty";
import { SectionHeading, WarningBand } from "./notices";
import { ReportsFrame } from "./reports-frame";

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
            <th className="min-w-40 px-4 py-3 text-left" scope="col">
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
                  <th colSpan={view.columns.length + 1} className="px-4 py-2 text-left">
                    {line.label}
                  </th>
                </tr>
              );
            }
            const emphasis =
              line.kind === "group" || line.kind === "subtotal" || line.kind === "total";
            return (
              <tr key={line.key} className={emphasis ? "border-t border-border font-bold" : ""}>
                <th
                  scope="row"
                  className="px-4 py-1.5 text-left [font-weight:inherit]"
                  style={{ paddingInlineStart: `${1 + line.level * 0.75}rem` }}
                >
                  {line.accountId ? (
                    <Link
                      href={ledgerHref(line.accountId, line.subAccountId)}
                      prefetch={false}
                      className="underline-offset-4 hover:underline"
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
                    {typeof value === "bigint" ? formatAmountDisplay(value) : (value ?? "—")}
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

  const income = tab === "income-statement";
  const selected = income ? period : { ...period, segmentId: null };
  const view = buildFinancialStatementView(tab, source, selected, params);
  const compareAvailable = statementComparisonPeriod(source, selected, "previous-end") !== null;
  const adjustments = params.adjustments ?? "include";
  const exportParams = {
    compare: compareAvailable ? params.statementComparison : null,
    adjustments,
    unit: params.statementUnit,
    partner: income ? params.partner : null,
    tag: income ? params.tag : null,
  };
  const controls = (
    <>
      {compareAvailable ? (
        <AutoSubmitSelect
          name="compare"
          aria-label="比較"
          defaultValue={params.statementComparison}
          className={COMPACT_CONTROL}
        >
          {Object.entries(COMPARISON_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </AutoSubmitSelect>
      ) : null}
      {income ? (
        <>
          <AutoSubmitSelect
            name="partner"
            aria-label="取引先"
            defaultValue={params.partner ?? ""}
            className={`${COMPACT_CONTROL} max-w-56`}
          >
            <option value="">取引先: すべて</option>
            <option value={NONE_KEY}>取引先なし</option>
            {source.partners.map((partner) => (
              <option key={partner.id} value={partner.id}>
                {partner.name}
              </option>
            ))}
          </AutoSubmitSelect>
          <AutoSubmitSelect
            name="tag"
            aria-label="タグ"
            defaultValue={params.tag ?? ""}
            className={`${COMPACT_CONTROL} max-w-56`}
          >
            <option value="">タグ: すべて</option>
            <option value={NONE_KEY}>タグなし</option>
            {source.memoTags.map((tag) => (
              <option key={tag.id} value={tag.id}>
                {tag.name}
              </option>
            ))}
          </AutoSubmitSelect>
        </>
      ) : null}
      <AutoSubmitSelect
        name="adjustments"
        aria-label="決算整理"
        defaultValue={adjustments}
        className={COMPACT_CONTROL}
      >
        {Object.entries(ADJUSTMENT_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </AutoSubmitSelect>
      <AutoSubmitSelect
        name="unit"
        aria-label="表示単位"
        defaultValue={params.statementUnit}
        className={COMPACT_CONTROL}
      >
        <option value="yen">円</option>
        <option value="thousand">千円</option>
      </AutoSubmitSelect>
    </>
  );
  return (
    <ReportsFrame
      tab={tab}
      source={source}
      period={selected}
      controls={controls}
      linkParams={exportParams}
      exportParams={exportParams}
      exportable={!view.empty}
    >
      {view.warnings.length ? <WarningBand messages={view.warnings} /> : null}
      <SectionHeading id="financial-statement" aside={view.range}>
        {view.title}
      </SectionHeading>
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
      <Link
        href={reportHref("trial-balance", selected)}
        className="mt-4 inline-block text-sm text-muted underline underline-offset-4"
      >
        試算表の書き出し
      </Link>
    </ReportsFrame>
  );
}
