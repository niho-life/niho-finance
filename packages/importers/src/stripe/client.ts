import Stripe from "stripe";
import { INVOICE_METADATA_KEY } from "./payment-link";
import { sourceIdOf } from "./convert";
import type { BalanceTransactionSource, StripeBalanceTransaction } from "./types";

/**
 * Balance transactions from the Stripe API with the official SDK (12-imports §4.1). The key is a
 * read-only restricted key; `stripeAccount` reads a connected account with the platform's key
 * (the `Stripe-Account` header).
 */
export function createStripeBalanceTransactionSource(options: {
  apiKey: string;
  stripeAccount?: string | null;
  requireChargeMetadata?: boolean;
}): BalanceTransactionSource {
  const stripe = new Stripe(options.apiKey, {
    maxNetworkRetries: 2,
    ...(options.stripeAccount ? { stripeAccount: options.stripeAccount } : {}),
  });
  let canExpandSource = true;
  return {
    async list({ createdGte, startingAfter, limit }) {
      const params = {
        limit,
        ...(createdGte === undefined ? {} : { created: { gte: createdGte } }),
        ...(startingAfter === undefined ? {} : { starting_after: startingAfter }),
      };
      const page = await (canExpandSource
        ? stripe.balanceTransactions
            .list({ ...params, expand: ["data.source"] })
            .catch((error: unknown) => {
              if (
                options.requireChargeMetadata ||
                !(error instanceof Stripe.errors.StripePermissionError)
              )
                throw error;
              canExpandSource = false;
              return stripe.balanceTransactions.list(params);
            })
        : stripe.balanceTransactions.list(params));
      return { data: page.data.map(toBalanceTransaction), hasMore: page.has_more };
    },
  };
}

/** Retain only reconciliation IDs from the expanded source. */
export function toBalanceTransaction(bt: Stripe.BalanceTransaction): StripeBalanceTransaction {
  const source = bt.source;
  const id =
    source && typeof source === "object" && source.object === "charge"
      ? source.metadata?.[INVOICE_METADATA_KEY]
      : undefined;
  const invoice =
    id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ? { nihoFinanceInvoiceId: id.toLowerCase() }
      : {};
  const aliases =
    source && typeof source === "object" && source.object === "charge"
      ? {
          paymentIntentId: sourceIdOf(source.payment_intent),
          invoiceId: "invoice" in source ? sourceIdOf(source.invoice) : null,
        }
      : {};
  return { ...bt, ...aliases, ...invoice, source: sourceIdOf(source) };
}
