import { buildJournal, type JournalEntryRow } from "@niho-finance/reports";
import type { Metadata } from "next";
import Link from "next/link";
import { loadCompanyFeatures } from "@/lib/data";
import { buttonClass } from "@/components/ui/button";
import { Td } from "@/components/ui/table";
import { formatAmountDisplay, formatDate } from "@/lib/format";
import { AutoSubmitSelect } from "../_components/auto-submit-select";
import { COMPACT_CONTROL } from "../_components/condition-form";
import { JournalFilters } from "../_components/journal-filters";
import { NoEntries, NoFiscalYear } from "../_components/empty";
import { Pagination } from "../_components/pagination";
import { ReportsFrame } from "../_components/reports-frame";
import { WideHead, WideRow, WideTable } from "../_components/wide-table";
import { journalFilterLabels, journalFilterParams } from "../_lib/journal-query";
import { entryHref } from "../_lib/links";
import { loadReports, parseReportParams, reportHref, resolvePeriodOrNull } from "../_lib/query";

export const metadata: Metadata = { title: "仕訳帳" };

const COLUMNS =
  "2.75rem minmax(10rem,1.4fr) 6.25rem 6.25rem minmax(8.5rem,1fr) minmax(6rem,0.8fr) minmax(7rem,0.9fr) minmax(7.5rem,1fr)";
const MIN_WIDTH = 980;

function EntryNo({ entry, reportReturn }: { entry: JournalEntryRow; reportReturn: string }) {
  return (
    <Link href={entryHref(entry.id, reportReturn)} className="underline-offset-4 hover:underline">
      No. {entry.no}
    </Link>
  );
}

function EntryRows({
  entry,
  showSegments,
  columns,
  reportReturn,
}: {
  entry: JournalEntryRow;
  showSegments: boolean;
  columns: string;
  reportReturn: string;
}) {
  const voided = entry.status === "voided";
  return (
    <div role="rowgroup">
      <div
        role="row"
        className={`data-group text-[13px] font-normal ${voided ? "text-muted" : "text-text"}`}
      >
        <span
          role="rowheader"
          className="sticky left-3.5 inline-flex max-w-full flex-wrap items-baseline gap-x-3 gap-y-0.5"
        >
          <span className="num">{formatDate(entry.entryDate)}</span>
          <span className="num">
            <EntryNo entry={entry} reportReturn={reportReturn} />
          </span>
          <span className="font-bold">{entry.description}</span>
          <span className="text-[11px] font-semibold text-muted">{entry.kindLabel}</span>
          {entry.stateLabel ? (
            <span className="text-[11px] font-semibold text-muted">{entry.stateLabel}</span>
          ) : null}
        </span>
      </div>
      {entry.finding ? (
        <div className="flex flex-wrap gap-x-3 bg-surface-2 px-3.5 py-2 text-[13px]">
          <span>{entry.finding.reason}</span>
          {entry.finding.duplicates.map(({ id, no }) => (
            <Link key={id} href={entryHref(id, reportReturn)} className="underline">
              No. {no}
            </Link>
          ))}
          {entry.finding.candidates.map(({ id, title }) => (
            <Link key={id} href={`/documents/${id}`} className="underline">
              {title}
            </Link>
          ))}
        </div>
      ) : null}
      {entry.lines.map((line) => (
        <WideRow key={line.lineNo} columns={columns} className={voided ? "text-muted" : ""}>
          <Td className="text-[12px] text-muted">{line.side === "debit" ? "借方" : "貸方"}</Td>
          <Td className="truncate">
            {line.accountName}
            {line.subAccountName ? (
              <span className="text-muted"> / {line.subAccountName}</span>
            ) : null}
          </Td>
          <Td align="right">{line.side === "debit" ? formatAmountDisplay(line.amount) : ""}</Td>
          <Td align="right">{line.side === "credit" ? formatAmountDisplay(line.amount) : ""}</Td>
          <Td className="truncate text-[13px]">
            {line.taxName}
            {line.taxAmount !== 0n ? (
              <span className="num text-muted">（{formatAmountDisplay(line.taxAmount)}）</span>
            ) : null}
          </Td>
          {showSegments ? <Td className="truncate text-[13px]">{line.segmentName ?? ""}</Td> : null}
          <Td className="truncate text-[13px]">{line.partnerName ?? ""}</Td>
          <Td className="truncate text-[13px]">
            {line.description ?? ""}
            {line.memoTagNames.length > 0 ? (
              <span className="text-muted">
                {line.description ? " " : ""}
                {line.memoTagNames.map((name) => `#${name}`).join(" ")}
              </span>
            ) : null}
          </Td>
        </WideRow>
      ))}
    </div>
  );
}

/**
 * 仕訳帳 (14-reports §7): every entry of the period in date and number order, 50 per page, with
 * its lines. Voided entries stay (muted); 「登録済みだけ」 leaves out voided entries and reversals.
 */
export default async function JournalPage({ searchParams }: PageProps<"/reports/journal">) {
  const raw = await searchParams;
  const [{ source, today }, { segments: showSegments }] = await Promise.all([
    loadReports(true, raw.review === "missing"),
    loadCompanyFeatures(),
  ]);
  const columns = showSegments ? COLUMNS : COLUMNS.replace(" minmax(6rem,0.8fr)", "");
  const params = parseReportParams(raw, source);
  const period = resolvePeriodOrNull(source, params.query, today);
  if (!period) return <NoFiscalYear />;

  const report = buildJournal(source, period, {
    status: params.status,
    page: params.page,
    filters: params.journal,
  });
  const status = report.status === "all" ? null : report.status;

  const conditions = { ...journalFilterParams(params.journal), status };
  const reportReturn = reportHref("journal", period, { ...conditions, page: report.page });
  const labels = journalFilterLabels(source, params.journal);

  return (
    <ReportsFrame
      tab="journal"
      source={source}
      period={period}
      linkParams={conditions}
      exportParams={conditions}
      hidden={{ review: conditions.review }}
      exportable={!report.empty}
      controls={
        <>
          <AutoSubmitSelect
            name="status"
            aria-label="状態"
            defaultValue={report.status}
            className={COMPACT_CONTROL}
          >
            <option value="all">すべて</option>
            <option value="posted">登録済みだけ</option>
          </AutoSubmitSelect>
          <JournalFilters filters={params.journal} source={source} />
        </>
      }
    >
      <nav aria-label="仕訳帳の確認" className="mb-3 flex flex-wrap gap-2">
        {(
          [
            { review: null, label: "仕訳" },
            { review: "duplicates", label: "重複の候補" },
            { review: "missing", label: "証憑未添付" },
          ] as const
        ).map(({ review, label }) => (
          <Link
            key={label}
            href={reportHref("journal", period, { ...conditions, review })}
            aria-current={(params.journal.review ?? null) === review ? "page" : undefined}
            className={buttonClass({
              variant: (params.journal.review ?? null) === review ? "primary" : "secondary",
              size: "sm",
            })}
          >
            {label}
          </Link>
        ))}
      </nav>
      {labels.length ? <p className="mb-3 text-sm text-muted">{labels.join(" · ")}</p> : null}
      {report.empty ? (
        <NoEntries />
      ) : (
        <div className="flex flex-col gap-3">
          <WideTable label="仕訳帳" minWidth={showSegments ? MIN_WIDTH : MIN_WIDTH - 100}>
            <WideHead columns={columns}>
              <span role="columnheader">貸借</span>
              <span role="columnheader">科目 / 補助科目</span>
              <span role="columnheader" className="text-right">
                借方（円）
              </span>
              <span role="columnheader" className="text-right">
                貸方（円）
              </span>
              <span role="columnheader">税区分（税額）</span>
              {showSegments ? <span role="columnheader">セグメント</span> : null}
              <span role="columnheader">取引先</span>
              <span role="columnheader">行の摘要</span>
            </WideHead>
            {report.entries.map((entry) => (
              <EntryRows
                key={entry.id}
                entry={entry}
                showSegments={showSegments}
                columns={columns}
                reportReturn={reportReturn}
              />
            ))}
          </WideTable>
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
            <div className="flex gap-2">
              <dt className="text-muted">借方合計</dt>
              <dd className="num font-bold">{formatAmountDisplay(report.debitTotal)} 円</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-muted">貸方合計</dt>
              <dd className="num font-bold">{formatAmountDisplay(report.creditTotal)} 円</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-muted">仕訳</dt>
              <dd className="num font-bold">{report.total.toLocaleString("ja-JP")} 件</dd>
            </div>
          </dl>
          {report.pageCount > 1 ? (
            <Pagination
              page={report.page}
              pageCount={report.pageCount}
              total={report.total}
              unit="件"
              hrefFor={(page) => reportHref("journal", period, { ...conditions, page })}
            />
          ) : null}
        </div>
      )}
    </ReportsFrame>
  );
}
