import type { SalesQueue } from "@niho-finance/db";
import {
  daysBetween,
  INVOICE_STATUS_LABELS,
  type CalendarDate,
  type InvoiceDocType,
  type InvoiceStatus,
} from "@niho-finance/ledger";
type StatusRow = {
  type: InvoiceDocType | "manual" | "receipt";
  amount: bigint;
  total?: bigint;
  dueDate: CalendarDate | null;
  queue: SalesQueue | null;
  status: InvoiceStatus;
  approvalPending?: boolean;
  mailAttemptStatus?: string | null;
  mailScheduled?: boolean;
  missingCardLink?: boolean;
};
export function statusLabel(row: StatusRow, today: CalendarDate): string {
  if (row.missingCardLink && row.status === "issued")
    return "カードの支払いページを作れませんでした";
  if (row.approvalPending) return "申請中";
  const partial = row.total !== undefined && row.amount > 0n && row.amount < row.total;
  if (row.queue === "overdue" && row.dueDate)
    return `期日超過 ${daysBetween(row.dueDate, today)} 日${partial ? " · 一部入金" : ""}`;
  if (row.type === "receipt" && row.queue === "sent") return "送付済み";
  if (row.queue === "receivable") return partial ? "一部入金" : "入金待ち";
  if (row.mailAttemptStatus === "processing") return "送付処理中";
  if (row.mailAttemptStatus === "uncertain") return "結果確認中";
  if (row.queue === "ordered") return "受注済み";
  if (row.queue === "billed") return "請求済み";
  if (
    row.type === "quote" &&
    row.dueDate &&
    row.dueDate < today &&
    row.status !== "draft" &&
    row.status !== "void"
  ) {
    return "期限切れ";
  }
  if (row.mailScheduled) return "送付予約";
  if (row.queue === "awaiting-reply") return "回答待ち";
  if (row.queue === "awaiting-invoice") return "請求待ち";
  if (row.queue === "unsent") return "送付待ち";
  return INVOICE_STATUS_LABELS[row.status];
}
