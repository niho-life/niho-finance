"use client";

import type { EntrySideSummary, JournalEntryListRow } from "@niho-finance/db";
import Link from "next/link";
import { useState } from "react";
import { SelectionActions, type BulkOptions } from "./bulk-correction-sheet";
import { canCopyEntry } from "./record-copy";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { entryNo, formatDate, formatYenDisplay } from "@/lib/format";
import { detailHref } from "./list-query";

const COLUMNS = {
  columns:
    "84px 52px minmax(0,1.4fr) minmax(0,1fr) minmax(0,1fr) 104px minmax(72px,0.6fr) minmax(88px,0.7fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

function sideText(side: EntrySideSummary | null): string {
  if (!side) return "—";
  return side.subAccountName ? `${side.accountName} / ${side.subAccountName}` : side.accountName;
}

function Side({ side }: { side: EntrySideSummary | null }) {
  return (
    <>
      <span className="block truncate">{sideText(side)}</span>
      {side && side.others > 0 ? (
        <span className="block text-[11px] text-muted">ほか {side.others} 行</span>
      ) : null}
    </>
  );
}

/** 取消済み / 反対仕訳 / 訂正済み（→ No. x）/ 締め済み (11 §3). */
export function statusLabels(row: JournalEntryListRow): string[] {
  const labels: string[] = [];
  if (row.status === "voided") {
    labels.push(row.replacedBy ? `訂正済み（→ ${entryNo(row.replacedBy.no)}）` : "取消済み");
  }
  if (row.kind === "reversal") labels.push("反対仕訳");
  if (row.isLocked) labels.push("締め済み");
  return labels;
}

/**
 * The journal (仕訳帳) rows: 日付 ・ No. ・ 摘要 ・ 借方 ・ 貸方 ・ 金額 ・ セグメント ・ 状態 on PC, two
 * lines on phones (日付・摘要 / 借方 → 貸方・金額). Each row is one link to the detail.
 */
export function EntriesTable({
  rows,
  showSegments,
  listQuery,
  bulkOptions,
  commentCounts,
}: {
  rows: readonly JournalEntryListRow[];
  showSegments: boolean;
  /** The list's query, carried to the detail so that 戻る keeps the filters. */
  listQuery: string;
  bulkOptions: BulkOptions | null;
  commentCounts: Readonly<Record<string, number>>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const eligible = rows.filter((row) => row.bulkBlockedReason === null);
  const chosen = eligible.filter((row) => selected.includes(row.id));
  const ids = chosen.map((row) => row.id);
  const allSelected = eligible.length > 0 && ids.length === eligible.length;
  const copyId =
    ids.length === 1
      ? eligible.find((row) => row.id === ids[0] && canCopyEntry(row.kind))?.id
      : undefined;
  const grid = showSegments ? COLUMNS.columns : COLUMNS.columns.replace(" minmax(72px,0.6fr)", "");
  const columns = {
    columns: bulkOptions ? `24px ${grid}` : grid,
    mobileColumns: bulkOptions ? `24px ${COLUMNS.mobileColumns}` : COLUMNS.mobileColumns,
  };

  function toggleAll(checked: boolean) {
    setSelected(checked ? eligible.map((row) => row.id) : []);
    const locked = rows.filter((row) => row.bulkBlockedReason === "締めた期間").length;
    const other = rows.length - eligible.length - locked;
    setNotice(
      checked
        ? [
            locked > 0 ? `締めた期間の ${locked} 件は除きました。` : "",
            other > 0 ? `訂正できない ${other} 件は除きました。` : "",
          ].join("")
        : "",
    );
  }

  function selectAll() {
    return (
      <input
        type="checkbox"
        className="size-6 shrink-0 accent-primary"
        aria-label="選べる取引をすべて選ぶ"
        checked={allSelected}
        disabled={eligible.length === 0}
        onChange={(event) => toggleAll(event.target.checked)}
        ref={(input) => {
          if (input) input.indeterminate = ids.length > 0 && !allSelected;
        }}
      />
    );
  }

  return (
    <>
      {bulkOptions ? (
        <>
          <label className="mb-1 flex items-center gap-2 px-3 text-xs text-muted md:hidden">
            {selectAll()} 選べる取引をすべて選ぶ
          </label>
          <p role="status" className={notice ? "mb-2 text-xs text-muted" : "sr-only"}>
            {notice}
          </p>
        </>
      ) : null}
      {bulkOptions && ids.length > 0 ? (
        <SelectionActions
          ids={ids}
          firstDate={chosen.map((row) => row.entryDate).sort()[0]!}
          copyId={copyId}
          total={chosen.reduce((amount, row) => amount + row.amount, 0n)}
          options={bulkOptions}
          onClear={() => {
            setSelected([]);
            setNotice("");
          }}
        />
      ) : null}
      <Table label="仕訳帳" minWidth={showSegments ? 880 : 800}>
        <TableHead {...columns}>
          {bulkOptions ? <Th>{selectAll()}</Th> : null}
          <Th>日付</Th>
          <Th align="right">No.</Th>
          <Th>摘要</Th>
          <Th>借方</Th>
          <Th>貸方</Th>
          <Th align="right">金額（円）</Th>
          {showSegments ? <Th>セグメント</Th> : null}
          <Th>状態</Th>
        </TableHead>
        {rows.map((row) => {
          const labels = statusLabels(row);
          const commentCount = commentCounts[row.id] ?? 0;
          return (
            <TableRow
              key={row.id}
              {...columns}
              muted={row.status === "voided"}
              className="relative hover:bg-black/[0.02]"
            >
              {bulkOptions ? (
                <Td className="relative z-10 row-span-2 flex items-start self-start md:row-span-1 md:self-center">
                  <input
                    type="checkbox"
                    aria-label={`${formatDate(row.entryDate)} ${row.description}を選ぶ`}
                    aria-describedby={
                      row.bulkBlockedReason
                        ? `entry-blocked-${row.id} entry-desktop-blocked-${row.id}`
                        : undefined
                    }
                    className="size-6 accent-primary disabled:opacity-50"
                    checked={ids.includes(row.id)}
                    disabled={row.bulkBlockedReason !== null}
                    onChange={(event) => {
                      setNotice("");
                      setSelected(
                        event.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id),
                      );
                    }}
                  />
                </Td>
              ) : null}
              <Td sm="hide" className="num">
                {formatDate(row.entryDate)}
              </Td>
              <Td sm="hide" align="right" className="text-muted">
                {row.no}
              </Td>
              <Td
                sm={bulkOptions ? undefined : "full"}
                className={bulkOptions ? "col-span-2 md:col-span-1" : undefined}
              >
                <span className="num mr-2 text-[12px] text-muted md:hidden">
                  {formatDate(row.entryDate)} · {entryNo(row.no)}
                </span>
                <Link
                  href={detailHref(row.id, listQuery)}
                  className="font-semibold after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
                >
                  {row.description}
                </Link>
                {commentCount > 0 ? (
                  <span className="block text-[11px] text-muted">コメント {commentCount}</span>
                ) : null}
                {bulkOptions && row.bulkBlockedReason ? (
                  <span
                    id={`entry-blocked-${row.id}`}
                    className="block text-[11px] text-muted md:hidden"
                  >
                    {row.bulkBlockedReason}
                  </span>
                ) : labels.length > 0 ? (
                  <span className="ml-2 text-[11px] text-muted md:hidden">
                    {labels.join(" · ")}
                  </span>
                ) : null}
              </Td>
              <Td sm="hide">
                <Side side={row.debit} />
              </Td>
              <Td sm="hide">
                <Side side={row.credit} />
              </Td>
              <span role="cell" className="min-w-0 truncate text-[12px] text-muted md:hidden">
                {sideText(row.debit)} → {sideText(row.credit)}
              </span>
              <Td align="right" className="font-bold">
                {formatYenDisplay(row.amount)}
              </Td>
              {showSegments ? (
                <Td sm="hide" className="truncate text-[13px]">
                  {row.segment ? `${row.segment.name}${row.segment.others ? " ほか" : ""}` : "—"}
                </Td>
              ) : null}
              <Td sm="hide" className="text-[11px] text-muted">
                {bulkOptions && row.bulkBlockedReason ? (
                  <span id={`entry-desktop-blocked-${row.id}`}>{row.bulkBlockedReason}</span>
                ) : (
                  labels.join(" · ")
                )}
              </Td>
            </TableRow>
          );
        })}
      </Table>
      {ids.length > 0 ? <div aria-hidden className="h-24 md:hidden" /> : null}
    </>
  );
}
