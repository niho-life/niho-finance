import Stripe from "stripe";
import { INVOICE_METADATA_KEY } from "./payment-link";
import { sourceIdOf } from "./convert";
import type { BalanceTransactionSource, StripeBalanceTransaction, StripeDispute } from "./types";

function disputeFields(dispute: Stripe.Dispute): StripeDispute {
  return {
    chargeId: sourceIdOf(dispute.charge),
    status: dispute.status,
    dueBy: dispute.evidence_details?.due_by || null,
  };
}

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
    async retrieveDispute(id) {
      return disputeFields(await stripe.disputes.retrieve(id));
    },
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
              if (!(error instanceof Stripe.errors.StripePermissionError)) throw error;
              canExpandSource = false;
              return stripe.balanceTransactions.list(params);
            })
        : stripe.balanceTransactions.list(params));
      // A restricted key can read charges even when expanding a dispute is forbidden.
      const data = [];
      for (const bt of page.data) {
        if (
          options.requireChargeMetadata &&
          typeof bt.source === "string" &&
          ["charge", "payment"].includes(bt.reporting_category)
        ) {
          bt.source = await stripe.charges.retrieve(bt.source);
        }
        if (
          options.requireChargeMetadata &&
          typeof bt.source === "string" &&
          bt.source.startsWith("re_") &&
          ["refund", "payment_refund", "refund_failure"].includes(bt.reporting_category)
        ) {
          try {
            const refund = await stripe.refunds.retrieve(bt.source);
            data.push({ ...toBalanceTransaction(bt), chargeId: sourceIdOf(refund.charge) });
            continue;
          } catch (error) {
            if (!(error instanceof Stripe.errors.StripePermissionError)) throw error;
          }
        }
        data.push(toBalanceTransaction(bt));
      }
      return { data, hasMore: page.has_more };
    },
  };
}

/** Retain only reconciliation IDs from the expanded source. */
export function toBalanceTransaction(bt: Stripe.BalanceTransaction): StripeBalanceTransaction {
  const source = bt.source;
  const base = { ...bt, source: sourceIdOf(source) };
  if (source && typeof source === "object" && source.object === "refund")
    return { ...base, chargeId: sourceIdOf(source.charge) };
  if (source && typeof source === "object" && source.object === "dispute") {
    const { chargeId, status, dueBy } = disputeFields(source);
    return { ...base, chargeId, disputeId: source.id, disputeStatus: status, disputeDueBy: dueBy };
  }
  if (typeof source === "string" && ["dispute", "dispute_reversal"].includes(bt.reporting_category))
    return { ...base, disputeId: source };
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
  return { ...base, ...aliases, ...invoice };
}
