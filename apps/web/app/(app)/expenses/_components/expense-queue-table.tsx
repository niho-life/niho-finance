import type { CalendarDate } from "@niho-finance/ledger";
import Link from "next/link";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import {
  TransferSelectAll,
  TransferToggle,
  type TransferOptions,
} from "../../payables/transfers/selection";
import { formatDate, formatYenDisplay } from "@/lib/format";
import type { ExpenseQueueKey } from "../_lib/queue";

export interface ExpenseQueueTableRow {
  id: string;
  transferRefs?: string[];
  date: CalendarDate;
  payee: string;
  partnerId?: string | null;
  subtext?: string;
  description?: string;
  overdue?: boolean;
  evidenceHref?: string;
  detail: string;
  paymentMethod: string;
  walletName: string | null;
  amount: bigint;
  hasDocument: boolean;
  href: string;
  actionLabel: string;
  actionKind: "primary" | "secondary";
  actionContent?: ReactNode;
}

const COLUMNS = {
  columns: "92px minmax(90px,1.15fr) minmax(80px,1.1fr) minmax(100px,0.9fr) 82px 42px 100px",
  mobileColumns: "minmax(0,1fr) auto",
};

export function ExpenseQueueTable({
  rows,
  queue,
  transferOptions,
  partnerSettingsAvailable = true,
}: {
  rows: readonly ExpenseQueueTableRow[];
  queue: ExpenseQueueKey;
  transferOptions?: TransferOptions;
  partnerSettingsAvailable?: boolean;
}) {
  if (transferOptions) return <TransferTable rows={rows} options={transferOptions} />;
  if (queue === "recorded" || queue === "missing-evidence") return <RecordedTable rows={rows} />;
  return (
    <Table label="経費・支払の一覧">
      <TableHead {...COLUMNS}>
        <Th>期日・日付</Th>
        <Th>支払先</Th>
        <Th>科目・内容</Th>
        <Th>支払方法</Th>
        <Th align="right">金額（円）</Th>
        <Th>証憑</Th>
        <Th align="right">操作</Th>
      </TableHead>
      {rows.map((row) => (
        <TableRow key={row.id} {...COLUMNS} className="hover:bg-black/[0.02]">
          <Td sm="hide" className="num">
            {formatDate(row.date)}
          </Td>
          <Td className="min-w-0">
            <Link
              href={
                row.partnerId && partnerSettingsAvailable
                  ? `/settings/partners/${row.partnerId}`
                  : row.href
              }
              title={row.payee === "支払先なし" ? undefined : row.payee}
              className={`hit-target block break-words underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${row.payee === "支払先なし" ? "text-muted" : "font-semibold"}`}
            >
              {row.payee === "支払先なし" ? "—" : row.payee}
            </Link>
            {row.subtext ? (
              <span className="mt-0.5 hidden truncate text-[12px] text-muted md:block">
                {row.subtext}
              </span>
            ) : null}
            <span className="mt-0.5 block truncate text-[12px] text-muted md:hidden">
              {formatDate(row.date)} · {row.detail} · {row.paymentMethod}
              {row.walletName ? ` · ${row.walletName}` : ""} · 証憑{" "}
              {row.hasDocument ? "あり" : "なし"}
            </span>
          </Td>
          <Td sm="hide" className="break-words">
            <Link
              href={row.href}
              className="hit-target inline-block underline-offset-4 hover:underline"
            >
              {row.detail}
            </Link>
          </Td>
          <Td sm="hide" className="break-words text-[13px]">
            {row.walletName ? `${row.paymentMethod} · ${row.walletName}` : row.paymentMethod}
          </Td>
          <Td align="right" className="font-bold">
            {formatYenDisplay(row.amount)}
          </Td>
          <Td sm="hide" className={row.hasDocument ? "text-success" : "text-muted"}>
            {row.hasDocument ? "あり" : "なし"}
          </Td>
          <Td
            sm="full"
            className="flex flex-wrap items-center justify-between gap-2 md:justify-end"
          >
            {row.actionContent ?? (
              <ButtonLink
                href={row.href}
                size="sm"
                variant={row.actionKind === "primary" ? "primary" : "ghost"}
              >
                {row.actionLabel}
              </ButtonLink>
            )}
          </Td>
        </TableRow>
      ))}
    </Table>
  );
}

const RECORDED_COLUMNS = {
  columns: "110px minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)",
  mobileColumns: "minmax(0,1fr) auto",
};

function RecordedTable({ rows }: { rows: readonly ExpenseQueueTableRow[] }) {
  return (
    <Table label="経費・支払の一覧">
      <TableHead {...RECORDED_COLUMNS}>
        <Th>日付</Th>
        <Th>内容</Th>
        <Th>科目</Th>
        <Th align="right">金額（円）</Th>
        <Th>証憑</Th>
      </TableHead>
      {rows.map((row) => {
        const title = row.payee === "支払先なし" ? row.description || row.detail : row.payee;
        return (
          <TableRow key={row.id} {...RECORDED_COLUMNS}>
            <Td sm="hide" className={row.overdue ? "num text-warn" : "num"}>
              {formatDate(row.date)}
            </Td>
            <Td className="break-words">
              <Link
                href={row.href}
                className="hit-target inline-block font-semibold underline-offset-4 hover:underline"
              >
                {title}
              </Link>
              <span className="block text-xs text-muted">
                <span className="md:hidden">
                  {formatDate(row.date)} · {row.detail}
                </span>
                {row.description !== title ? (
                  <span className="hidden md:inline">{row.description}</span>
                ) : null}
              </span>
            </Td>
            <Td sm="hide">{row.detail}</Td>
            <Td align="right" className="num font-bold">
              {formatYenDisplay(row.amount)}
            </Td>
            <Td sm="full" className="text-xs">
              {row.hasDocument ? (
                <span className="text-muted">
                  <span className="md:hidden">証憑 </span>あり
                </span>
              ) : (
                (row.actionContent ?? (
                  <Link
                    href={row.evidenceHref ?? row.href}
                    className="hit-target inline-block underline underline-offset-4"
                  >
                    証憑を添える
                  </Link>
                ))
              )}
            </Td>
          </TableRow>
        );
      })}
    </Table>
  );
}

const TRANSFER_COLUMNS = {
  columns: "36px 110px minmax(0,2fr) minmax(0,1fr) minmax(0,1.3fr)",
  mobileColumns: "24px minmax(0,1fr) minmax(78px,auto)",
};

function TransferTable({
  rows,
  options,
}: {
  rows: readonly ExpenseQueueTableRow[];
  options: TransferOptions;
}) {
  const transfers = new Map(options.rows.map((row) => [row.ref, row]));
  return (
    <Table label="振込の対象">
      <TableHead {...TRANSFER_COLUMNS}>
        <Th>
          <TransferSelectAll compact />
        </Th>
        <Th sm="hide">期日</Th>
        <Th>支払先</Th>
        <Th align="right">支払額（円）</Th>
        <Th>振込先</Th>
      </TableHead>
      {rows.map((row) => {
        const refs = row.transferRefs ?? [row.id];
        const items = refs.map((ref) => transfers.get(ref));
        const total = items.every((item) => item !== undefined)
          ? items.reduce((sum, item) => sum + item.amount, 0n)
          : row.amount;
        const withholding = items.reduce((sum, item) => sum + (item?.withholding ?? 0n), 0n);
        return (
          <TableRow key={row.id} {...TRANSFER_COLUMNS}>
            <Td>
              <TransferToggle refs={refs} label={row.payee} part="pick" />
            </Td>
            <Td sm="hide" className={row.overdue ? "num text-warn" : "num"}>
              {formatDate(row.date)}
            </Td>
            <Td className="min-w-0 break-words">
              <Link
                className="hit-target inline-block font-semibold underline-offset-4 hover:underline"
                href={row.href}
              >
                {row.payee}
              </Link>
              <div className="text-xs text-muted">
                <span className="md:hidden">{formatDate(row.date)} · </span>
                {row.detail} · {row.paymentMethod} · 証憑{row.hasDocument ? "あり" : "なし"}
                {withholding > 0n ? ` · 源泉 ${formatYenDisplay(withholding)} 円を差引` : ""}
              </div>
            </Td>
            <Td align="right" className="num font-bold">
              {formatYenDisplay(total)}
            </Td>
            <Td sm="full" className="flex flex-wrap items-center justify-between gap-2">
              <TransferToggle refs={refs} label={row.payee} part="status" />
              {row.actionContent ?? (
                <ButtonLink href={row.href} size="sm" variant="primary">
                  {row.actionLabel}
                </ButtonLink>
              )}
            </Td>
          </TableRow>
        );
      })}
    </Table>
  );
}
