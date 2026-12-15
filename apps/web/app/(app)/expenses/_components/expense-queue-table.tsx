import type { CalendarDate } from "@niho-finance/ledger";
import Link from "next/link";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { TransferSelectAll, TransferToggle } from "../../payables/transfers/selection";
import { formatDate, formatYenDisplay } from "@/lib/format";

export interface ExpenseQueueTableRow {
  id: string;
  transferRefs?: string[];
  date: CalendarDate;
  payee: string;
  partnerId?: string | null;
  subtext?: string;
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
  transferable = false,
}: {
  rows: readonly ExpenseQueueTableRow[];
  transferable?: boolean;
}) {
  return (
    <Table label="経費・支払の一覧">
      <TableHead {...COLUMNS}>
        <Th>期日・日付</Th>
        <Th>支払先</Th>
        <Th>科目・内容</Th>
        <Th>支払方法</Th>
        <Th align="right">金額（円）</Th>
        <Th>証憑</Th>
        <Th align="right">{transferable ? <TransferSelectAll /> : "操作"}</Th>
      </TableHead>
      {rows.map((row) => (
        <TableRow key={row.id} {...COLUMNS} className="hover:bg-black/[0.02]">
          <Td sm="hide" className="num">
            {formatDate(row.date)}
          </Td>
          <Td className="min-w-0">
            <Link
              href={row.partnerId ? `/settings/partners/${row.partnerId}` : row.href}
              title={row.payee === "支払先なし" ? undefined : row.payee}
              className={`block break-words underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${row.payee === "支払先なし" ? "text-muted" : "font-semibold"}`}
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
            <Link href={row.href} className="underline-offset-4 hover:underline">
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
            <TransferToggle refs={row.transferRefs ?? [row.id]} label={row.payee} />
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
