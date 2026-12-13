import Stripe from "stripe";
import { sourceIdOf } from "./convert";
import type { BalanceTransactionSource, StripeBalanceTransaction } from "./types";

/**
 * Balance transactions from the Stripe API with the official SDK (12-imports §4.1). The key is a
 * read-only restricted key; `stripeAccount` reads a connected account with the platform's key
 * (the `Stripe-Account` header). The only module that imports the SDK.
 */
export function createStripeBalanceTransactionSource(options: {
  apiKey: string;
  stripeAccount?: string | null;
  includeAccountingReferences?: boolean;
}): BalanceTransactionSource {
  const stripe = new Stripe(options.apiKey, {
    maxNetworkRetries: 2,
    ...(options.stripeAccount ? { stripeAccount: options.stripeAccount } : {}),
  });
  return {
    async list({ createdGte, startingAfter, limit }) {
      const params = {
        limit,
        ...(createdGte === undefined ? {} : { created: { gte: createdGte } }),
        ...(startingAfter === undefined ? {} : { starting_after: startingAfter }),
      };
      let page;
      if (options.includeAccountingReferences) {
        try {
          page = await stripe.balanceTransactions.list({ ...params, expand: ["data.source"] });
        } catch (error) {
          if (!(error instanceof Stripe.errors.StripePermissionError)) throw error;
        }
      }
      page ??= await stripe.balanceTransactions.list(params);
      return { data: page.data.map(toBalanceTransaction), hasMore: page.has_more };
    },
  };
}

/** The SDK object as listed, with `source` reduced to its ID (the stored `raw`). */
function toBalanceTransaction(bt: Stripe.BalanceTransaction): StripeBalanceTransaction {
  const source = bt.source;
  const intentId =
    source && typeof source === "object" && "payment_intent" in source
      ? sourceIdOf(source.payment_intent)
      : null;
  const invoiceId =
    source && typeof source === "object" && "invoice" in source ? sourceIdOf(source.invoice) : null;
  return {
    ...bt,
    source: sourceIdOf(source),
    ...(intentId?.startsWith("pi_") ? { sourcePaymentIntentId: intentId } : {}),
    ...(invoiceId?.startsWith("in_") ? { sourceInvoiceId: invoiceId } : {}),
  };
}
