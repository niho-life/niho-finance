import type { InvoiceFormOptions } from "@niho-finance/db";
import {
  draftInvoiceNumber,
  formatQuantity,
  invoiceRateLabel,
  isQualifiedInvoice,
  lineAmount,
  type CalendarDate,
  type InvoiceDocType,
  type InvoiceLineAmountInput,
  type InvoiceTotals,
} from "@niho-finance/ledger";
import type { InvoicePdfData } from "@/lib/pdf/invoice";

export interface DraftDocumentInput {
  docType: InvoiceDocType;
  recipientContactName?: string | null;
  title: string | null;
  note: string | null;
  issueDate: CalendarDate;
  dueDate: CalendarDate | null;
  pricesIncludeTax: boolean;
  lines: (InvoiceLineAmountInput & {
    date: CalendarDate | null;
    name: string;
    unit: string | null;
  })[];
}

/** The editable preview and the actual draft PDF use the same document representation. */
export function draftDocument(
  input: DraftDocumentInput,
  options: Pick<InvoiceFormOptions, "issuer" | "bankAccount">,
  partner: InvoiceFormOptions["partners"][number] | undefined,
  totals: InvoiceTotals,
): InvoicePdfData {
  const qualified = isQualifiedInvoice(options.issuer, input.issueDate);
  const rates = totals.rates.map((rate) => ({ ...rate, label: invoiceRateLabel(rate) }));
  const reduced = new Set<string>(
    rates.filter((rate) => rate.reduced).map((rate) => rate.taxCategoryCode),
  );
  const lines = input.lines.map((line) => ({
    date: line.date,
    name: line.name,
    quantity: formatQuantity(line.quantity),
    unit: line.unit,
    unitPrice: line.unitPrice,
    taxCategoryCode: line.taxCategoryCode,
    reduced: reduced.has(line.taxCategoryCode),
    amount: lineAmount(line.quantity, line.unitPrice),
  }));
  return {
    ...input,
    number: draftInvoiceNumber(input.docType, "preview"),
    status: "draft",
    dueDate: input.docType === "delivery" ? null : input.dueDate,
    issuer: {
      name: options.issuer?.name ?? null,
      address: options.issuer?.address ?? null,
      buildingName: options.issuer?.buildingName ?? null,
      sealImage: options.issuer?.sealImage,
      representative: options.issuer?.representative ?? null,
      invoiceRegistrationNumber: qualified
        ? (options.issuer?.invoiceRegistrationNumber ?? null)
        : null,
      invoiceRegisteredOn: qualified ? (options.issuer?.invoiceRegisteredOn ?? null) : null,
      bankAccount: input.docType === "invoice" ? options.bankAccount : null,
      qualified,
    },
    recipient: {
      partnerId: partner?.id ?? "",
      name: partner?.name ?? "",
      address: partner?.address ?? null,
      contactName: input.recipientContactName?.trim() || null,
      email: partner?.email ?? null,
      partnerIsActive: partner?.isActive ?? false,
    },
    qualified,
    lines,
    rates,
    hasReducedRate: lines.some((line) => line.reduced),
    total: totals.total,
    voidReason: null,
  };
}
