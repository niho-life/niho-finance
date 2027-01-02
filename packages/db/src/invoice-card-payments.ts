import type { PaymentLinkClient } from "@niho-finance/importers";
import { LedgerValidationError } from "@niho-finance/ledger";
import type { Db } from "./audit";
import { requireStatements } from "./book-statements";
import type { StripeSyncOptions } from "./stripe-links";
import { fromDbDate } from "./dates";
import { SettingsError } from "./errors";
import {
  cardAmountOf,
  cardInvoiceId,
  markCardPaid,
  syncInvoiceCardLink,
} from "./invoice-card-links";
import {
  balanceOf,
  fiscalYearOn,
  lockInvoice,
  readPayments,
  recordInvoicePayment,
} from "./invoices";
import { Prisma, type Invoice, type WalletTransaction } from "./prisma";
import { resolveStripeApiKey } from "./stripe-key";
import { isCommitted, lockSettings, runInTransaction } from "./transaction";

export const DUPLICATE = "すでに入金が記録されています。二重に払われていないか確認してください";
const CHECK = "請求書と Stripe の口座を確認してください";

export function cardPaymentProblem(input: {
  status: Invoice["status"];
  amount: bigint;
  total: bigint;
  balance: bigint | null;
  closed: boolean;
  matches: boolean;
  cancelled?: boolean;
}) {
  if (input.status === "void") return "請求書が無効です";
  if (!input.matches || input.status === "draft") return CHECK;
  if (input.amount !== input.total) return "金額が請求書と違います";
  if (input.status === "paid" || input.balance !== input.total || input.cancelled) return DUPLICATE;
  if (input.closed) return "入金日の期間を締めています";
  return null;
}

type Line = Pick<WalletTransaction, "id" | "amount" | "txnDate" | "walletId" | "raw" | "category">;
async function match(db: Db, line: Line) {
  const metadataId = cardInvoiceId(line.raw);
  if (!metadataId) return null;
  return db.invoiceCardLink.findUnique({
    where: { metadataId },
    include: {
      invoice: true,
      stripeAccountLink: { select: { walletId: true } },
    },
  });
}

async function problem(db: Db, line: Line, invoice: Invoice, matches: boolean) {
  const year = await fiscalYearOn(db, fromDbDate(line.txnDate));
  const paymentIds = readPayments(invoice.payments).flatMap((payment) =>
    payment.walletTransactionId ? [payment.walletTransactionId] : [],
  );
  // Cancellation must not turn the same charge, or a second charge, into a new automatic payment.
  const previous =
    paymentIds.length > 0 &&
    (await db.walletTransaction.findFirst({
      where: {
        id: { in: paymentIds },
        raw: { path: ["nihoFinanceInvoiceId"], equals: cardInvoiceId(line.raw)! },
      },
      select: { id: true },
    }));
  return cardPaymentProblem({
    status: invoice.status,
    amount: line.amount,
    total: cardAmountOf(invoice) ?? 0n,
    balance: balanceOf(invoice),
    matches,
    cancelled: !!previous,
    closed:
      !year ||
      year.status !== "open" ||
      !!(year.lockedThrough && year.lockedThrough >= line.txnDate),
  });
}

export async function invoiceCardPaymentProblem(db: Db, line: Line) {
  const link = await match(db, line);
  if (!link) return CHECK;
  return problem(db, line, link.invoice, eligible(line, link));
}

function eligible(line: Line, link: NonNullable<Awaited<ReturnType<typeof match>>>) {
  return (
    link.stripeAccountLink.walletId === line.walletId &&
    !!link.paymentLinkId &&
    !link.skippedAt &&
    link.amount === cardAmountOf(link.invoice) &&
    (line.category === "charge" || line.category === "payment")
  );
}

export async function syncInvoiceCardPayments(
  db: Db,
  walletId: string,
  options: { actor: string; sdk?: PaymentLinkClient },
) {
  if (!isCommitted(db)) throw new Error("Card payments require committed statements");
  const pending = await db.walletTransaction.findMany({
    where: {
      walletId,
      status: "pending",
      cancelledAt: null,
      raw: { path: ["nihoFinanceInvoiceId"], not: Prisma.AnyNull },
    },
    orderBy: [{ txnDate: "asc" }, { id: "asc" }],
  });
  for (const line of pending) {
    const link = await match(db, line);
    if (!link || !eligible(line, link)) continue;
    // A completed card session stays consumed even if posting is blocked or later cancelled.
    await runInTransaction(db, (tx) => markCardPaid(tx, link.invoiceId, options.actor));
    try {
      await runInTransaction(db, async (tx) => {
        await lockSettings(tx, "partners");
        const invoice = await lockInvoice(tx, link.invoiceId);
        if (await problem(tx, line, invoice, true)) return;
        await recordInvoicePayment(
          tx,
          invoice.id,
          {
            walletTransactionId: line.id,
            paidOn: fromDbDate(line.txnDate),
            walletId,
            amount: line.amount.toString(),
            fee: "0",
          },
          options,
        );
      });
    } catch (error) {
      // A concurrent settlement or a ledger refusal leaves the statement for review.
      if (!(error instanceof SettingsError || error instanceof LedgerValidationError)) throw error;
    }
  }
  await reconcileInvoiceCardLinks(db, walletId, options);
}

export async function reconcileInvoiceCardLinks(
  db: Db,
  walletId: string,
  options: { actor: string; sdk?: PaymentLinkClient },
) {
  const links = await db.invoiceCardLink.findMany({
    where: {
      stripeAccountLink: { walletId },
      paymentLinkId: { not: null },
      skippedAt: null,
      OR: [
        { active: true },
        { failure: { not: null } },
        { claimedAt: { not: null } },
        { paidAt: null, invoice: { status: { in: ["issued", "sent"] } } },
      ],
    },
    select: { invoiceId: true },
  });
  for (const { invoiceId } of links) await syncInvoiceCardLink(db, invoiceId, options);
}

export type InvoiceCardCheck = "unpaid" | "recorded" | "review" | "unknown";

const cardSelect = {
  invoiceId: true,
  active: true,
  paidAt: true,
  metadataId: true,
  stripeAccountLink: { select: { walletId: true, secretName: true } },
  invoice: { select: { payments: true } },
} as const;

type Card = Prisma.InvoiceCardLinkGetPayload<{ select: typeof cardSelect }>;

function chargeOf(link: Card) {
  return {
    walletId: link.stripeAccountLink.walletId,
    category: { in: ["charge", "payment"] },
    raw: { path: ["nihoFinanceInvoiceId"], equals: link.metadataId },
  };
}

async function cardStatus(db: Db, link: Card): Promise<InvoiceCardCheck> {
  const ids = readPayments(link.invoice.payments).flatMap((payment) =>
    !payment.cancelledAt && payment.walletTransactionId ? [payment.walletTransactionId] : [],
  );
  const charges = await db.walletTransaction.findMany({
    where: chargeOf(link),
    select: { id: true, status: true },
  });
  if (charges.some((charge) => ids.includes(charge.id))) return "recorded";
  // 入金を取り消して別に処理した決済は、もう請求書の操作を止めない。
  return charges.length && charges.every((charge) => charge.status !== "pending")
    ? "unpaid"
    : "review";
}

/** A timed-out sync may still commit. Posting rechecks the balance under the invoice lock. */
export async function checkInvoiceCardPayment(
  db: Db,
  invoiceId: string | string[],
  options: StripeSyncOptions & { walletTransactionId?: string | null; timeoutMs?: number },
): Promise<InvoiceCardCheck> {
  const ids = typeof invoiceId === "string" ? [invoiceId] : invoiceId;
  const links = await db.invoiceCardLink.findMany({
    where: {
      invoiceId: { in: ids },
      skippedAt: null,
      OR: [{ active: true }, { paidAt: { not: null } }],
    },
    select: cardSelect,
  });
  const wallets = new Set<string>();
  const targets: string[] = [];
  let missingKey = false;
  for (const link of links) {
    if (options.walletTransactionId) {
      const selected = await db.walletTransaction.findFirst({
        where: { ...chargeOf(link), id: options.walletTransactionId },
        select: { id: true },
      });
      if (selected) continue;
    }
    if (link.paidAt) {
      const status = await cardStatus(db, link);
      if (status === "unpaid") continue;
      return status;
    }
    // The API runs without the key: a sync there would only leave a false error on the wallet.
    if (resolveStripeApiKey(link.stripeAccountLink.secretName) === null) missingKey = true;
    else wallets.add(link.stripeAccountLink.walletId);
    targets.push(link.invoiceId);
  }
  if (!targets.length) return "unpaid";
  if (!isCommitted(db)) throw new Error("Card checks require a committed invoice");

  const check = async (): Promise<InvoiceCardCheck> => {
    const statements = requireStatements();
    let failed = missingKey;
    for (const walletId of wallets) {
      const outcome = await statements.syncStripeWallet(db, { walletId }, options);
      if (outcome.error || outcome.failedCount) failed = true;
    }
    const paid = await db.invoiceCardLink.findMany({
      where: { invoiceId: { in: targets }, paidAt: { not: null } },
      select: cardSelect,
    });
    const statuses = [];
    for (const link of paid) statuses.push(await cardStatus(db, link));
    if (statuses.includes("review")) return "review";
    if (statuses.includes("recorded")) return "recorded";
    return failed ? "unknown" : "unpaid";
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<InvoiceCardCheck>((resolve) => {
      timer = setTimeout(() => resolve("unknown"), options.timeoutMs ?? 15000);
    });
    return await Promise.race([check(), timeout]);
  } catch (error) {
    if (error instanceof SettingsError) return "unknown";
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ["P2002", "P2024", "P2028", "P2034"].includes(error.code)
    )
      return "unknown";
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
