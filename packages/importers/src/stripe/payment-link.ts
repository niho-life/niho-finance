import Stripe from "stripe";

export const INVOICE_METADATA_KEY = "nihoFinanceInvoiceId";

export type PaymentLinkFailure = "permission" | "network" | "rejected";
export type PaymentLinkResult<T> =
  { ok: true; value: T } | { ok: false; failure: PaymentLinkFailure; responded: boolean };

export interface PaymentLinkInput {
  invoiceId: string;
  attempt: number;
  metadataId: string;
  number: string;
  amount: bigint;
}

export type PaymentLinkClient = Pick<Stripe["paymentLinks"], "create" | "update">;

function client(apiKey: string) {
  return new Stripe(apiKey, { maxNetworkRetries: 1, timeout: 15000 }).paymentLinks;
}

function failed(error: unknown): PaymentLinkResult<never> {
  if (error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError)
    throw error;
  const responded =
    error instanceof Stripe.errors.StripeError &&
    !(error instanceof Stripe.errors.StripeConnectionError) &&
    error.statusCode !== undefined;
  if (
    error instanceof Stripe.errors.StripePermissionError ||
    error instanceof Stripe.errors.StripeAuthenticationError
  )
    return { ok: false, responded, failure: "permission" };
  if (
    error instanceof Stripe.errors.StripeConnectionError ||
    error instanceof Stripe.errors.StripeAPIError ||
    error instanceof Stripe.errors.StripeRateLimitError
  )
    return { ok: false, responded, failure: "network" };
  return { ok: false, responded, failure: "rejected" };
}

export async function createPaymentLink(
  apiKey: string,
  input: PaymentLinkInput,
  sdk?: PaymentLinkClient,
): Promise<PaymentLinkResult<{ id: string; url: string; active: boolean }>> {
  const amount = Number(input.amount);
  if (!Number.isSafeInteger(amount) || amount < 50 || amount > 99999999)
    return { ok: false, responded: false, failure: "rejected" };
  try {
    const link = await (sdk ?? client(apiKey)).create(
      {
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "jpy",
              unit_amount: amount,
              product_data: { name: `請求書 ${input.number}` },
            },
          },
        ],
        payment_method_types: ["card"],
        restrictions: { completed_sessions: { limit: 1 } },
        payment_intent_data: { metadata: { [INVOICE_METADATA_KEY]: input.metadataId } },
        inactive_message: "この請求書のお支払いは受け付けていません",
      },
      { idempotencyKey: `invoice-card-${input.invoiceId}-${input.attempt}` },
    );
    return { ok: true, value: { id: link.id, url: link.url, active: link.active } };
  } catch (error) {
    return failed(error);
  }
}

export async function setPaymentLinkActive(
  apiKey: string,
  id: string,
  active: boolean,
  sdk?: PaymentLinkClient,
): Promise<PaymentLinkResult<boolean>> {
  try {
    const link = await (sdk ?? client(apiKey)).update(id, { active });
    return { ok: true, value: link.active };
  } catch (error) {
    return failed(error);
  }
}
