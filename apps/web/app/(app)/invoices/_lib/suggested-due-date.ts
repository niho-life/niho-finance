import {
  defaultDueDate,
  isCalendarDate,
  type InvoiceDocType,
  type PaymentTerms,
} from "@niho-finance/ledger";

export function suggestedDueDate(
  type: InvoiceDocType,
  issueDate: string,
  date: string,
  terms: PaymentTerms | null = null,
) {
  const due = isCalendarDate(date) ? defaultDueDate(type, date, terms) : null;
  if (type === "invoice" && due && isCalendarDate(issueDate) && due < issueDate)
    return defaultDueDate(type, issueDate, terms) ?? "";
  return due ?? "";
}
