export const INVOICE_PAGE_URL_TOKEN = "{{受取ページのURL}}";
export const CARD_URL_TOKEN = "{{カード決済のURL}}";
export const CARD_URL_PREVIEW = "発行すると支払いページの URL が入ります";
export const CARD_PAYMENT_NOTE = "合計の全額を、1 回でお支払いください";

export function invoicePaymentInstructions(invoice: {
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
    card: billing && methods.includes("card"),
    directDebit: billing && methods.includes("direct_debit"),
  };
}
