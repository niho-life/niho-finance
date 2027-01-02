import type {
  CalendarDate,
  InvoiceDocType,
  InvoiceStatus,
  Money,
  RecurringMonth,
} from "@niho-finance/ledger";

export interface InvoiceItemValues {
  name: string;
  code: string | null;
  unitPrice: string | null;
  pricesIncludeTax: boolean | null;
  unit: string | null;
  taxCategoryCode: string;
  isActive: boolean;
}

export interface InvoiceRef {
  id: string;
  docType: InvoiceDocType;
  /** Raw: a draft's placeholder is shown as 「下書き」 by `invoiceNumberLabel`. */
  number: string;
  status: InvoiceStatus;
}

export interface InvoiceListRow {
  advance?: boolean;
  revenueDate?: CalendarDate;
  id: string;
  docType: InvoiceDocType;
  /** Raw (`invoiceNumberLabel` shows a draft's as 「下書き」). */
  number: string;
  partnerId: string;
  /** The name on the document (the copy once issued). */
  partnerName: string;
  title: string | null;
  issueDate: CalendarDate;
  /** 支払期限 / 有効期限 (a delivery note has none). */
  dueDate: CalendarDate | null;
  total: Money;
  /** 残高 (請求書 only). */
  balance: Money | null;
  status: InvoiceStatus;
  sentAt: Date | null;
  missingCardLink?: boolean;
  sentTo: string | null;
  overdue: boolean;
  overdueDays: number;
  /** The first document converted from this one (「→ 請求書 INV-…」). */
  convertedTo: InvoiceRef | null;
  /** Made from a 定期請求 (the 「定期」 mark, 18 §14.5). */
  recurring: InvoiceRecurringRef | null;
  /** The receipt in force (18 §15). */
  receipt: InvoiceReceiptRef | null;
  createdAt: Date;
}

/** The 定期請求 a document was made from, and the month of its due date (18 §14.2). */
export interface InvoiceRecurringRef {
  id: string;
  name: string;
  /** `YYYY-MM` of the due date. */
  month: RecurringMonth;
  /** 「2026年11月」 */
  monthLabel: string;
}

/** The receipt in force of an invoice (18 §15), as the list and the detail show it. */
export interface InvoiceReceiptRef {
  id: string;
  number: string;
  issueDate: CalendarDate;
  pdfDocumentId: string | null;
}

export type SalesQueue =
  | "draft"
  | "unsent"
  | "receivable"
  | "remaining"
  | "overdue"
  | "paid"
  | "awaiting-reply"
  | "ordered"
  | "awaiting-invoice"
  | "billed"
  | "sent"
  | "all";
/**
 * The visible default excludes void documents. The older open and issued filters retain their
 * meaning for existing links and callers.
 */
export const INVOICE_STATUS_FILTERS = [
  "active",
  "open",
  "draft",
  "issued",
  "unsent",
  "sent",
  "paid",
  "void",
  "all",
] as const;
export type InvoiceStatusFilter = (typeof INVOICE_STATUS_FILTERS)[number];
