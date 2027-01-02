import type { ActionItem } from "./action-center";
import type { Db } from "./audit";
import { cardGroup, cardOffset } from "./card-offsets";
import { fromDbDate } from "./dates";
import { cardInvoiceId } from "./invoice-card-links";
import { DUPLICATE, invoiceCardPaymentProblem } from "./invoice-card-payments";
import type { WalletTransaction } from "./prisma";
import { isCardRefund, stripeId } from "./stripe-disputes";
import { calendarDateOfUnix } from "@niho-finance/importers";

type Line = Pick<
  WalletTransaction,
  "id" | "amount" | "walletId" | "raw" | "category" | "txnDate" | "descriptionRaw"
> & {
  wallet: { name: string };
};

export async function cardActions(db: Db, lines: Line[]): Promise<ActionItem[]> {
  const disputes = await db.stripeDispute.findMany({
    where: { status: { in: ["needs_response", "unknown", "won", "lost"] } },
    include: { invoice: { select: { number: true } }, stripeAccountLink: true },
  });
  const items: ActionItem[] = [];
  for (const dispute of disputes) {
    if (!["needs_response", "unknown"].includes(dispute.status)) continue;
    const dueDate = dispute.dueAt
      ? calendarDateOfUnix(dispute.dueAt.getTime() / 1000, "Asia/Tokyo")
      : null;
    items.push({
      key: `dispute:${dispute.stripeAccountLinkId}:${dispute.disputeId}`,
      category: "deadline",
      kind: "deadline",
      title: "チャージバックに回答",
      walletId: dispute.stripeAccountLink.walletId,
      date: null,
      dueDate,
      detail: dispute.invoice?.number ?? null,
      status: dueDate ? "回答期限" : "期限は Stripe で確かめてください",
      amount: dispute.amount,
      label: "Stripe で回答する",
      stripe: {
        account: dispute.stripeAccountLink.stripeAccountId,
        id: dispute.disputeId,
        kind: "dispute",
      },
    });
  }
  const covered = new Set<string>();
  for (const line of lines) {
    if (!["charge", "payment", "dispute"].includes(line.category ?? "")) continue;
    const card = await db.invoiceCardLink.findFirst({
      where: {
        metadataId: cardInvoiceId(line.raw)!,
        stripeAccountLink: { walletId: line.walletId },
      },
      include: { stripeAccountLink: true, invoice: { select: { number: true } } },
    });
    const base = {
      category: "sales" as const,
      date: fromDbDate(line.txnDate),
      amount: line.amount,
      walletId: line.walletId,
      detail: card?.invoice.number ?? line.wallet.name,
    };
    const pending = { ...line, status: "pending" as const };
    const dispute = line.category === "dispute";
    const result = dispute
      ? disputes.find(
          (d) =>
            d.stripeAccountLink.walletId === line.walletId &&
            d.disputeId === stripeId(line.raw, "disputeId"),
        )
      : undefined;
    if (result && ["needs_response", "unknown"].includes(result.status)) continue;
    const offset = await cardOffset(db, pending);
    if (offset) {
      for (const id of offset.ids) covered.add(id);
      items.push({
        ...base,
        key: `offset:${line.id}`,
        kind: "problem",
        offsetId: line.id,
        title: dispute ? "チャージバックを確認" : "カードの入金を確認",
        status: dispute ? "認められました" : "全額を返金済みです",
        label: dispute ? "支払と返還を相殺する" : "入金と返金を相殺する",
      });
      continue;
    }
    if (dispute) {
      if (result?.status === "lost" || result?.status === "won") {
        items.push({
          ...base,
          key: `statement:${line.id}`,
          kind: "statement",
          statementId: line.id,
          cardReview: true,
          title: "チャージバックを確認",
          status: result.status === "lost" ? "認められませんでした" : "認められました",
          label: "明細を登録する",
        });
      }
      continue;
    }
    const status = await invoiceCardPaymentProblem(db, line);
    const charge = stripeId(line.raw, "source");
    const group = status === DUPLICATE && charge ? await cardGroup(db, pending) : null;
    const refunded = group?.rows.reduce((sum, row) => sum + row.amount, 0n) ?? 0n;
    items.push({
      ...base,
      key: `deposit:${line.id}`,
      kind: "deposit",
      title: "カードの入金を確認",
      statementId: line.id,
      status: status ?? "入金の記録を確認してください",
      label: "入金を確認",
      href: `/sales/invoices/apply?statement=${line.id}&from=actions`,
      ...(card && charge && group && refunded === 0n
        ? {
            stripe: {
              account: card.stripeAccountLink.stripeAccountId,
              id: charge,
              kind: "payment" as const,
            },
          }
        : {}),
    });
  }
  for (const line of lines) {
    if (covered.has(line.id) || ["charge", "payment", "dispute"].includes(line.category ?? ""))
      continue;
    const refund = isCardRefund(line);
    const invoice = await db.invoiceCardLink.findFirst({
      where: {
        metadataId: cardInvoiceId(line.raw)!,
        stripeAccountLink: { walletId: line.walletId },
      },
      select: { invoice: { select: { number: true } } },
    });
    items.push({
      key: `statement:${line.id}`,
      kind: "statement",
      category: "sales",
      date: fromDbDate(line.txnDate),
      amount: line.amount,
      walletId: line.walletId,
      title: refund ? "請求書の返金を確認" : line.descriptionRaw,
      detail: invoice?.invoice.number ?? line.wallet.name,
      status: refund ? "返金" : "未登録",
      label: "明細を登録する",
      statementId: line.id,
      cardReview: true,
    });
  }
  return items;
}
