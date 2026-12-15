import { evidenceRetention, type listDocumentRetentionYears } from "@niho-finance/db";
import type { DocumentLinkCounts, DocumentListRow, ReadingState } from "@niho-finance/db";
import {
  DOCUMENT_GALLERY_STATUS_LABELS,
  DOCUMENT_KIND_LABELS,
  DOCUMENT_STATUS_LABELS,
  type DocumentStatus,
} from "@niho-finance/ledger";
import Link from "next/link";
import type { ReactNode } from "react";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { documentTitle } from "./list-query";

const COLUMNS = {
  columns: "28px 92px minmax(120px,1fr) minmax(160px,1.6fr) 104px minmax(92px,0.8fr) 116px",
  mobileColumns: "24px minmax(0,1fr) auto",
};

/** An empty search item (取引年月日・取引先・金額). */
function Unsorted() {
  return <span className="font-normal text-muted">未整理</span>;
}

/** 「仕訳 1 · 明細 2」 (kinds without links left out), or 「—」. */
export function linkSummary(counts: DocumentLinkCounts): string {
  const parts: string[] = [];
  if (counts.journalEntries > 0) parts.push(`仕訳 ${counts.journalEntries}`);
  if (counts.walletTransactions > 0) parts.push(`明細 ${counts.walletTransactions}`);
  if (counts.invoices > 0) parts.push(`請求書 ${counts.invoices}`);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

/** 未紐づけ / 紐づけ済み / 無効（理由）. */
export function statusText(document: {
  status: DocumentStatus;
  voidReason: string | null;
}): string {
  if (document.status !== "voided") return DOCUMENT_STATUS_LABELS[document.status];
  return document.voidReason ? `無効（${document.voidReason}）` : DOCUMENT_STATUS_LABELS.voided;
}

/** The reading after the state (20-reader §10.2); a saved proposal says nothing. */
const READING_STATE_LABELS: Readonly<Record<ReadingState, string | null>> = {
  awaiting_original: "原本待ち",
  queued: "読み取り待ち",
  reading: "読み取り中",
  proposed: "確認待ち",
  needs_review: "要確認",
  failed: "読み取れず",
  saved: null,
};

function orUnsorted(value: ReactNode | null): ReactNode {
  return value === null ? <Unsorted /> : value;
}

/**
 * The documents (13 §3.3): 取引年月日 ・ 種別 ・ 取引先 ・ 金額 ・ ファイル ・ 紐づけ ・ 状態 on PC, two
 * lines on phones (ファイル名・取引年月日 / 取引先・金額). Each row is one link to the detail.
 */
export function DocumentsTable({
  rows,
  readingStates,
  retentionYears,
  previewHref,
}: {
  rows: readonly DocumentListRow[];
  previewHref: (id: string) => string;
  retentionYears: Readonly<Awaited<ReturnType<typeof listDocumentRetentionYears>>>;
  /** 提案あり / 要確認 / 読み取れず after 状態 (muted like the state: no red in the list). */
  readingStates?: ReadonlyMap<string, ReadingState>;
}) {
  return (
    <Table label="証憑" minWidth={790}>
      <TableHead {...COLUMNS}>
        <Th>
          <span className="sr-only">選択</span>
        </Th>
        <Th>取引年月日</Th>
        <Th>種類</Th>
        <Th>取引先</Th>
        <Th align="right">金額（円）</Th>
        <Th>状態</Th>
        <Th>保存期限</Th>
      </TableHead>
      {rows.map((row) => {
        const voided = row.status === "voided";
        const date = orUnsorted(row.txnDate ? formatDate(row.txnDate) : null);
        const amount = orUnsorted(row.amount === null ? null : formatYenDisplay(row.amount));
        const readingState = readingStates?.get(row.id);
        const reading = readingState === undefined ? null : READING_STATE_LABELS[readingState];
        const status = voided
          ? statusText(row)
          : row.galleryStatus === "recorded"
            ? null
            : DOCUMENT_GALLERY_STATUS_LABELS[row.galleryStatus];
        const phoneStatus = [status, reading !== status ? reading : null]
          .filter(Boolean)
          .join(" · ");
        const retention = evidenceRetention(row.txnDate, retentionYears);
        const dateLabel = retention
          ? `${formatDate(retention.date)}${retention.estimated ? "（目安）" : ""}`
          : "未確定";
        return (
          <TableRow
            key={row.id}
            {...COLUMNS}
            muted={voided}
            className="relative hover:bg-black/[0.02]"
          >
            <Td className="relative z-10 grid min-h-8 place-items-center justify-self-start md:justify-self-auto">
              <input
                type="checkbox"
                name="documentId"
                value={row.id}
                aria-label={`${documentTitle(row)} を選ぶ`}
              />
            </Td>
            <Td sm="hide" className="num">
              {date}
            </Td>
            <Td sm="hide" className="truncate text-[13px]">
              {DOCUMENT_KIND_LABELS[row.kind]}
            </Td>
            <Td className="col-span-2 md:col-span-1">
              <Link
                href={previewHref(row.id)}
                scroll={false}
                className="block truncate font-semibold after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
              >
                {row.partnerName ?? documentTitle(row)}
              </Link>
              <span className="num block truncate text-[11px] text-muted md:hidden">
                {date} · {DOCUMENT_KIND_LABELS[row.kind]}
                {phoneStatus ? ` · ${phoneStatus}` : ""}
              </span>
            </Td>
            <Td align="right" className="col-start-3 font-bold md:col-start-auto">
              {amount}
            </Td>
            <Td sm="hide" className="text-[12px] text-muted">
              <span className="line-clamp-2">
                {phoneStatus || DOCUMENT_GALLERY_STATUS_LABELS[row.galleryStatus]}
              </span>
            </Td>
            <Td
              className="col-start-2 row-start-2 num text-[12px] text-muted md:col-start-auto md:row-start-auto"
              label="保存期限"
            >
              {dateLabel}
            </Td>
          </TableRow>
        );
      })}
    </Table>
  );
}
