import type { RecurringInvoiceListRow } from "@niho-finance/db";
import { INVOICE_AUTOMATION_LABELS } from "@niho-finance/ledger";
import Link from "next/link";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { formatAmountDisplay, formatDate } from "@/lib/format";

const COLUMNS = {
  columns: "minmax(0,1.3fr) minmax(0,1fr) minmax(0,0.9fr) 112px 104px",
  mobileColumns: "minmax(0,1fr) auto",
};

export function RecurringSalesRows({
  rows,
  list,
}: {
  rows: RecurringInvoiceListRow[];
  list: string;
}) {
  return (
    <Table label="定期請求の一覧">
      <TableHead {...COLUMNS}>
        <Th>名前</Th>
        <Th sm="hide">取引先</Th>
        <Th sm="hide">周期</Th>
        <Th sm="hide">次の予定日</Th>
        <Th align="right">金額（円）</Th>
      </TableHead>
      {rows.map((row) => (
        <TableRow
          key={row.id}
          {...COLUMNS}
          muted={!row.isActive}
          className="relative hover:bg-surface-2"
        >
          <Td className="min-w-0">
            <Link
              href={`/invoices/recurring/${row.id}?list=${encodeURIComponent(list)}`}
              className="block break-words font-bold after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-primary"
            >
              {row.name}
            </Link>
            {row.automation !== "none" ? (
              <span className="block text-xs text-muted">
                自動処理: {INVOICE_AUTOMATION_LABELS[row.automation]}
              </span>
            ) : null}
            <span className="block break-words text-xs text-muted md:hidden">
              {row.partnerName} · {row.scheduleLabel}
            </span>
          </Td>
          <Td sm="hide" className="break-words">
            {row.partnerName}
          </Td>
          <Td sm="hide" className="break-words">
            {row.scheduleLabel}
          </Td>
          <Td sm="hide" className="num">
            {row.isActive ? formatDate(row.nextDate) : "停止中"}
          </Td>
          <Td align="right" className="font-bold">
            {formatAmountDisplay(row.total)}
            <span className="block text-xs font-normal text-muted md:hidden">
              {row.isActive ? formatDate(row.nextDate) : "停止中"}
            </span>
          </Td>
        </TableRow>
      ))}
    </Table>
  );
}
