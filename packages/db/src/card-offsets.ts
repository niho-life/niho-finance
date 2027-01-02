import type { Db } from "./audit";
import { cardInvoiceId } from "./invoice-card-links";
import { DUPLICATE, invoiceCardPaymentProblem } from "./invoice-card-payments";
import type { WalletTransaction } from "./prisma";
import { disputeCategories, refundCategories, stripeId } from "./stripe-disputes";

type Line = Pick<
  WalletTransaction,
  "id" | "amount" | "walletId" | "raw" | "category" | "status" | "txnDate"
>;

export async function cardGroup(db: Db, line: Line) {
  const metadataId = cardInvoiceId(line.raw);
  if (!metadataId) return null;
  const charge = stripeId(line.raw, "source");
  const dispute = line.category === "dispute" ? stripeId(line.raw, "disputeId") : null;
  if (line.category !== "dispute" && !["charge", "payment"].includes(line.category ?? ""))
    return null;
  if (!charge || (line.category === "dispute" && !dispute)) return null;
  const related = await db.walletTransaction.findMany({
    where: {
      walletId: line.walletId,
      cancelledAt: null,
      category: { in: dispute ? disputeCategories : refundCategories },
      raw: { path: ["nihoFinanceInvoiceId"], equals: metadataId },
    },
  });
  const rows = related.filter((row) =>
    dispute ? stripeId(row.raw, "disputeId") === dispute : stripeId(row.raw, "chargeId") === charge,
  );
  return { rows, dispute, metadataId };
}

export async function cardOffset(db: Db, line: Line) {
  const group = await cardGroup(db, line);
  if (!group || line.status !== "pending" || !group.rows.length) return null;
  const { rows, dispute, metadataId } = group;
  const card = await db.invoiceCardLink.findFirst({
    where: { metadataId, stripeAccountLink: { walletId: line.walletId } },
    include: { invoice: true },
  });
  if (!card) return null;
  const charge = dispute ? stripeId(line.raw, "chargeId") : stripeId(line.raw, "source");
  if (
    !charge ||
    rows.some(
      (row) =>
        row.status !== "pending" ||
        stripeId(row.raw, "chargeId") !== charge ||
        (dispute &&
          row.id !== line.id &&
          (row.category !== "dispute_reversal" || row.amount <= 0n)),
    )
  )
    return null;
  const all = dispute ? rows : [line, ...rows];
  if (all.reduce((total, row) => total + row.amount, 0n) !== 0n) return null;
  if (dispute) {
    const result = await db.stripeDispute.findFirst({
      where: {
        stripeAccountLinkId: card.stripeAccountLinkId,
        disputeId: dispute,
        chargeId: charge,
        invoiceId: card.invoiceId,
        status: "won",
      },
    });
    if (!result || line.amount >= 0n || -line.amount !== result.amount) return null;
  } else if (line.amount <= 0n || (await invoiceCardPaymentProblem(db, line)) !== DUPLICATE)
    return null;
  return {
    ids: all.map((row) => row.id),
    code: dispute ? "1360" : "2200",
    partnerId: card.invoice.partnerId,
  };
}
