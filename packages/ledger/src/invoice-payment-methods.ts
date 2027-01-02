import { invoiceDueNow } from "./advance-invoices";
import type { Money } from "./money";

export const INVOICE_PAGE_URL_TOKEN = "{{受取ページのURL}}";
export const CARD_URL_TOKEN = "{{カード決済のURL}}";
export const CARD_URL_PREVIEW = "発行すると支払いページの URL が入ります";
export const CARD_PAYMENT_NOTE = "合計の全額を、1 回でお支払いください";

type PrintedAdvances = readonly { amount: string | bigint }[] | null | undefined;

/** 18 §22.4: 今回の請求額, or `null` when the 前受金 printed on the invoice cover all of it. */
export function invoiceCardAmount(total: Money, advances: PrintedAdvances): Money | null {
  const due = invoiceDueNow(
    total,
    (advances ?? []).map((item) => ({ amount: BigInt(item.amount) })),
  );
  return advances?.length && due === 0n ? null : due;
}

export function cardPaymentNote(advances: PrintedAdvances) {
  return advances?.length ? "今回の請求額を、1 回でお支払いください" : CARD_PAYMENT_NOTE;
}

export function invoicePaymentInstructions(invoice: {
  total?: Money;
  advances?: PrintedAdvances;
  docType: string;
  paymentMethods?: string[];
  cardPaymentSkipped?: boolean;
}) {
  const methods = invoice.paymentMethods ?? [];
  const legacy = !methods.length && !invoice.cardPaymentSkipped;
  const billing = invoice.docType === "invoice";
  return {
    legacy,
    // With the card taken off and nothing else chosen, the transfer details are the only way to pay.
    bank: billing && (!methods.length || methods.includes("bank_transfer")),
    card:
      billing &&
      methods.includes("card") &&
      (invoice.total === undefined || invoiceCardAmount(invoice.total, invoice.advances) !== null),
    directDebit: billing && methods.includes("direct_debit"),
  };
}
