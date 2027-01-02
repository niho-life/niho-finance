import type { InvoiceFormOptions } from "@niho-finance/db";
import {
  draftInvoiceNumber,
  formatQuantity,
  invoiceRateLabel,
  isQualifiedInvoice,
  type CalendarDate,
  type InvoiceDocType,
  type InvoiceLineAmountInput,
  type InvoiceTotals,
} from "@niho-finance/ledger";
import type { InvoicePdfData } from "@/lib/pdf/invoice";

export interface DraftDocumentInput {
  advance?: boolean;
  advances?: InvoicePdfData["advances"];
  docType: InvoiceDocType;
  recipientContactName?: string | null;
  recipientHonorific: "company" | "individual" | "none";
  title: string | null;
  note: string | null;
  issueDate: CalendarDate;
  dueDate: CalendarDate | null;
  pricesIncludeTax: boolean;
  paymentMethods?: string[];
  paymentMethod: "bank_transfer" | "direct_debit" | "card" | "cash" | "";
  deliveryDate?: CalendarDate | null;
  deliveryDeadline?: CalendarDate | null;
  deliveryPlace?: string | null;
  supplierDetails?: InvoicePdfData["supplierDetails"];
  issuerContactName: string;
  lines: (
    | (InvoiceLineAmountInput & {
        kind: "amount";
        date: CalendarDate | null;
        name: string;
        unit: string | null;
      })
    | { kind: "text"; date: CalendarDate | null; name: string }
  )[];
}

/** The editable preview and the actual draft PDF use the same document representation. */
export function draftDocument(
  input: DraftDocumentInput,
  options: Pick<InvoiceFormOptions, "issuer" | "bankAccount">,
  partner: InvoiceFormOptions["partners"][number] | undefined,
  totals: InvoiceTotals,
): InvoicePdfData {
  const qualified = !input.advance && isQualifiedInvoice(options.issuer, input.issueDate);
  const rates = input.advance
    ? []
    : totals.rates.map((rate) => ({ ...rate, label: invoiceRateLabel(rate) }));
  const reduced = new Set<string>(
    rates.filter((rate) => rate.reduced).map((rate) => rate.taxCategoryCode),
  );
  let amountIndex = 0;
  const lines = input.lines.map((line) =>
    line.kind === "text"
      ? { kind: "text" as const, date: line.date, name: line.name }
      : {
          kind: "amount" as const,
          date: line.date,
          name: line.name,
          quantity: formatQuantity(line.quantity),
          unit: line.unit,
          unitPrice: line.unitPrice,
          taxCategoryCode: line.taxCategoryCode,
          reduced: reduced.has(line.taxCategoryCode),
          amount: totals.lineAmounts[amountIndex++]!,
        },
  );
  return {
    docType: input.docType,
    advance: input.advance,
    advances: input.advances,
    number: draftInvoiceNumber(input.docType, "preview"),
    status: "draft",
    title: input.title,
    issueDate: input.issueDate,
    dueDate: input.docType === "delivery" ? null : input.dueDate,
    pricesIncludeTax: input.pricesIncludeTax,
    note: input.note,
    deliveryDate: input.deliveryDate || (input.docType === "delivery" ? input.issueDate : null),
    deliveryDeadline: input.deliveryDeadline || null,
    deliveryPlace: input.deliveryPlace || null,
    paymentMethods: input.paymentMethods,
    paymentMethod: input.paymentMethod || null,
    supplierDetails:
      input.docType === "purchase_order"
        ? {
            kind: "order",
            deliveryDeadline: input.deliveryDeadline || null,
            deliveryPlace: input.deliveryPlace || null,
          }
        : input.docType === "payment_notice" && input.supplierDetails?.kind === "notice"
          ? input.supplierDetails
          : null,
    issuer: {
      name: options.issuer?.name ?? null,
      address: options.issuer?.address ?? null,
      buildingName: options.issuer?.buildingName ?? null,
      sealImage: options.issuer?.sealImage,
      logoImage: options.issuer?.logoImage,
      representative: options.issuer?.representative ?? null,
      contactName: input.issuerContactName.trim() || null,
      invoiceRegistrationNumber: qualified
        ? (options.issuer?.invoiceRegistrationNumber ?? null)
        : null,
      invoiceRegisteredOn: qualified ? (options.issuer?.invoiceRegisteredOn ?? null) : null,
      bankAccount: input.docType === "invoice" ? options.bankAccount : null,
      qualified,
    },
    recipient: {
      partnerId: partner?.id ?? "",
      name: partner?.legalName ?? partner?.name ?? "",
      address: partner?.address ?? null,
      contactName: input.recipientContactName?.trim() || null,
      honorific: input.recipientHonorific,
      email: partner?.email ?? null,
      partnerIsActive: partner?.isActive ?? false,
    },
    qualified,
    lines,
    rates,
    hasReducedRate: lines.some((line) => line.kind === "amount" && line.reduced),
    total: totals.total,
    voidReason: null,
  };
}
