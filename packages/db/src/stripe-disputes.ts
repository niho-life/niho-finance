import type {
  BalanceTransactionSource,
  StripeDispute,
  WalletTransactionDraft,
} from "@niho-finance/importers";
import { appendAuditLog, type Db } from "./audit";
import { cardInvoiceId } from "./invoice-card-links";
import type { StripeAccountLink } from "./prisma";
import type { Tx } from "./transaction";

export const refundCategories = ["refund", "payment_refund", "refund_failure"];
export const disputeCategories = ["dispute", "dispute_reversal"];
const finished = ["won", "lost", "warning_closed", "prevented"];

export function stripeId(raw: unknown, field: "source" | "chargeId" | "disputeId") {
  if (!raw || typeof raw !== "object") return null;
  const value = (raw as Record<string, unknown>)[field];
  return typeof value === "string" && value ? value : null;
}

export function isCardRefund(row: { category: string | null; raw: unknown; amount: bigint }) {
  return (
    row.amount < 0n &&
    ["refund", "payment_refund"].includes(row.category ?? "") &&
    !!cardInvoiceId(row.raw)
  );
}

export async function readDisputes(
  db: Db,
  link: StripeAccountLink,
  source: BalanceTransactionSource,
  rows: WalletTransactionDraft[],
) {
  const incoming = rows.flatMap((row) => {
    const id = stripeId(row.raw, "disputeId");
    return id && !(row.raw as { disputeStatus?: string }).disputeStatus ? [id] : [];
  });
  const known = await db.stripeDispute.findMany({
    where: {
      stripeAccountLinkId: link.id,
      OR: [{ status: { notIn: finished } }, { disputeId: { in: incoming } }],
    },
    select: { disputeId: true, status: true },
  });
  const ids = new Set(known.filter((d) => !finished.includes(d.status)).map((d) => d.disputeId));
  const existing = new Set(known.map((d) => d.disputeId));
  for (const id of incoming) if (!existing.has(id)) ids.add(id);
  const updates = new Map<string, StripeDispute>();
  for (const id of ids) {
    if (!source.retrieveDispute) break;
    try {
      updates.set(id, await source.retrieveDispute(id));
    } catch {
      // A denied or unavailable read must not discard the balance transactions.
    }
  }
  return updates;
}

export async function linkStripeRows(
  tx: Tx,
  link: StripeAccountLink,
  rows: WalletTransactionDraft[],
  stored: Set<string>,
  updates: Map<string, StripeDispute>,
  now: Date,
  actor: string,
) {
  const related = rows.filter((row) =>
    [...refundCategories, ...disputeCategories].includes(row.category ?? ""),
  );
  const chargeIds = new Set<string>();
  for (const row of related) {
    const disputeId = stripeId(row.raw, "disputeId");
    const chargeId =
      stripeId(row.raw, "chargeId") ?? (disputeId ? updates.get(disputeId)?.chargeId : null);
    if (chargeId) {
      chargeIds.add(chargeId);
      if (!stored.has(row.externalId)) row.raw = { ...(row.raw as object), chargeId };
    }
  }
  const invoices = new Map<string, string>();
  const remember = (raw: unknown) => {
    const charge = stripeId(raw, "source");
    const metadata = cardInvoiceId(raw);
    if (charge && metadata && chargeIds.has(charge)) invoices.set(charge, metadata);
  };
  for (const row of rows) {
    if (!stored.has(row.externalId) && ["charge", "payment"].includes(row.category ?? ""))
      remember(row.raw);
  }
  if (chargeIds.size) {
    const charges = await tx.walletTransaction.findMany({
      where: {
        walletId: link.walletId,
        cancelledAt: null,
        category: { in: ["charge", "payment"] },
        OR: [...chargeIds].map((id) => ({ raw: { path: ["source"], equals: id } })),
      },
      select: { raw: true },
    });
    for (const charge of charges) remember(charge.raw);
  }
  const disputes = new Map<string, WalletTransactionDraft>();
  const expanded = new Map<string, { disputeStatus?: string; disputeDueBy?: number | null }>();
  for (const row of related) {
    const charge = stripeId(row.raw, "chargeId");
    const metadata = charge && invoices.get(charge);
    if (metadata && !stored.has(row.externalId))
      row.raw = { ...(row.raw as object), nihoFinanceInvoiceId: metadata };
    const id = stripeId(row.raw, "disputeId");
    if (id && row.category === "dispute" && row.amount < 0n) disputes.set(id, row);
    const raw = row.raw as { disputeStatus?: string };
    if (id && raw.disputeStatus) expanded.set(id, raw);
  }
  for (const disputeId of new Set([...disputes.keys(), ...expanded.keys(), ...updates.keys()])) {
    const key = { stripeAccountLinkId: link.id, disputeId };
    const previous = await tx.stripeDispute.findUnique({
      where: { stripeAccountLinkId_disputeId: key },
    });
    if (previous && (finished.includes(previous.status) || previous.checkedAt > now)) continue;
    const row = disputes.get(disputeId);
    const raw = expanded.get(disputeId);
    const update = updates.get(disputeId);
    if (!update && (previous ? !raw : !row)) continue;
    const metadataId = cardInvoiceId(row?.raw);
    const card = metadataId
      ? await tx.invoiceCardLink.findFirst({
          where: { metadataId, stripeAccountLinkId: link.id },
          select: { invoiceId: true },
        })
      : null;
    const dueBy = update ? update.dueBy : raw?.disputeDueBy;
    const data = {
      status: update?.status ?? raw?.disputeStatus ?? "unknown",
      dueAt: dueBy ? new Date(dueBy * 1000) : null,
      checkedAt: now,
      chargeId: previous?.chargeId ?? update?.chargeId ?? stripeId(row?.raw, "chargeId"),
      invoiceId: previous?.invoiceId ?? card?.invoiceId ?? null,
    };
    if (previous)
      await tx.stripeDispute.update({ where: { stripeAccountLinkId_disputeId: key }, data });
    else if (row) await tx.stripeDispute.create({ data: { ...key, ...data, amount: -row.amount } });
    await appendAuditLog(tx, {
      actor,
      action: "stripe_account_link.dispute",
      entity: "stripe_account_link",
      entityId: link.id,
      after: { invoiceId: data.invoiceId, status: data.status, dueAt: data.dueAt, checkedAt: now },
    });
  }
}
