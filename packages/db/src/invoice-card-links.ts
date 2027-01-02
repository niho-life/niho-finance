import { randomUUID } from "node:crypto";
import {
  createPaymentLink,
  setPaymentLinkActive,
  type PaymentLinkClient,
  type PaymentLinkFailure,
} from "@niho-finance/importers";
import { invoiceCardAmount } from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import type { Invoice, InvoiceCardLink } from "./prisma";
import { resolveStripeApiKey } from "./stripe-key";
import { isCommitted, runInTransaction, type Tx } from "./transaction";

export const CARD_LINK_ERROR = "カードの支払いページを作れませんでした";

export function needsInvoiceCardLink(
  invoice: Pick<Invoice, "docType" | "paymentMethods">,
  link: Pick<InvoiceCardLink, "skippedAt" | "url"> | null,
) {
  return (
    invoice.docType === "invoice" &&
    invoice.paymentMethods.includes("card") &&
    !link?.skippedAt &&
    !link?.url
  );
}

/** What the page asks for: the 前受金 printed on the invoice are already taken off (18 §22.4). */
export function cardAmountOf(invoice: Pick<Invoice, "total" | "advances">) {
  return invoiceCardAmount(invoice.total, invoice.advances as { amount: string }[] | null);
}

export function wantsCardLinkActive(
  status: Invoice["status"],
  hasPayment: boolean,
  cardPaid: boolean,
  skipped: boolean,
) {
  return (status === "issued" || status === "sent") && !hasPayment && !cardPaid && !skipped;
}

export function cardInvoiceId(raw: unknown) {
  if (!raw || typeof raw !== "object" || !("nihoFinanceInvoiceId" in raw)) return null;
  const id = raw.nihoFinanceInvoiceId;
  return typeof id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
    ? id.toLowerCase()
    : null;
}

export async function initializeInvoiceCardLink(
  tx: Tx,
  invoice: Invoice,
  stripeAccountLinkId: string,
  amount: bigint,
) {
  await tx.invoiceCardLink.create({
    data: {
      invoiceId: invoice.id,
      stripeAccountLinkId,
      metadataId: randomUUID(),
      amount,
    },
  });
}

export async function markCardPaid(tx: Tx, invoiceId: string, actor: string) {
  const result = await tx.invoiceCardLink.updateMany({
    where: { invoiceId, paidAt: null },
    data: { paidAt: new Date() },
  });
  if (result.count) await audit(tx, invoiceId, actor, "invoice.card_link", { paid: true });
}

type Options = { actor: string; sdk?: PaymentLinkClient };
type LinkState = Pick<InvoiceCardLink, "paidAt" | "skippedAt"> & {
  invoice: Pick<Invoice, "status" | "payments">;
};
function desired(link: LinkState) {
  const payments = link.invoice.payments;
  const hasPayment =
    Array.isArray(payments) &&
    payments.some(
      (payment) =>
        payment &&
        typeof payment === "object" &&
        !Array.isArray(payment) &&
        !payment.cancelledAt &&
        !payment.printed,
    );
  return wantsCardLinkActive(link.invoice.status, hasPayment, !!link.paidAt, !!link.skippedAt);
}

async function audit(tx: Tx, invoiceId: string, actor: string, action: string, after: unknown) {
  await appendAuditLog(tx, { actor, action, entity: "invoice", entityId: invoiceId, after });
}

async function claim(db: Db, invoiceId: string, create: boolean) {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT invoice_id FROM invoice_card_link WHERE invoice_id = ${invoiceId} FOR UPDATE`;
    const link = await tx.invoiceCardLink.findUnique({
      where: { invoiceId },
      include: { invoice: true, stripeAccountLink: true },
    });
    if (!link || link.skippedAt) return { ready: true } as const;
    if (link.claimedAt && Date.now() - link.claimedAt.getTime() < 120000)
      return { ready: false } as const;
    if (!link.paymentLinkId && (!create || link.invoice.status === "void"))
      return { ready: false } as const;
    const active = desired(link);
    if (link.paymentLinkId && link.active === active && !link.failure && !link.claimedAt)
      return { ready: true } as const;
    const claimedAt = new Date();
    await tx.invoiceCardLink.update({ where: { invoiceId }, data: { claimedAt } });
    return { link, active, claimedAt } as const;
  });
}

/** The lease and the Stripe idempotency key survive retries across processes. */
export async function syncInvoiceCardLink(
  db: Db,
  invoiceId: string,
  options: Options,
  create = false,
): Promise<boolean> {
  if (!isCommitted(db)) throw new Error("Card links require a committed invoice");
  const work = await claim(db, invoiceId, create);
  if ("ready" in work) return work.ready === true;
  const { link, active, claimedAt } = work;
  const name = link.stripeAccountLink.paymentSecretName;
  const key = name ? resolveStripeApiKey(name) : null;
  let advanceAttempt = false;
  let failure: PaymentLinkFailure | null = null;
  let changes: { paymentLinkId?: string; url?: string; active?: boolean } = {};
  if (!key) failure = "permission";
  else if (!link.paymentLinkId) {
    const result = await createPaymentLink(
      key,
      {
        invoiceId,
        metadataId: link.metadataId,
        attempt: link.attempt,
        number: link.invoice.number,
        amount: link.amount,
      },
      options.sdk,
    );
    if (result.ok)
      changes = {
        paymentLinkId: result.value.id,
        url: result.value.url,
        active: result.value.active,
      };
    else {
      failure = result.failure;
      advanceAttempt = result.responded;
    }
  } else {
    const result = await setPaymentLinkActive(key, link.paymentLinkId, active, options.sdk);
    if (result.ok) changes = { active: result.value };
    else failure = result.failure;
  }
  const saved = await runInTransaction(db, async (tx) => {
    const result = await tx.invoiceCardLink.updateMany({
      where: { invoiceId, claimedAt },
      data: {
        ...changes,
        claimedAt: null,
        failure,
        ...(advanceAttempt ? { attempt: { increment: 1 } } : {}),
        ...(failure ? {} : { syncedAt: new Date() }),
      },
    });
    if (!result.count) return null;
    await audit(tx, invoiceId, options.actor, "invoice.card_link", {
      failure,
      attempt: link.attempt + Number(advanceAttempt),
      active: changes.active ?? link.active,
    });
    return tx.invoiceCardLink.findUniqueOrThrow({
      where: { invoiceId },
      include: { invoice: true },
    });
  });
  if (!saved || failure) return false;
  // A payment or void can commit during the HTTP call.
  if (saved.active !== desired(saved)) {
    if (link.paymentLinkId && saved.active !== active) return false;
    return syncInvoiceCardLink(db, invoiceId, options);
  }
  return true;
}

export async function ensureInvoiceCardLink(db: Db, invoiceId: string, options: Options) {
  const invoice = await db.invoice.findUnique({
    where: { id: invoiceId },
    include: { cardLink: true },
  });
  if (!invoice || invoice.status === "draft" || invoice.status === "void") return false;
  if (!needsInvoiceCardLink(invoice, invoice.cardLink)) return true;
  if (!invoice.cardLink) return false;
  return syncInvoiceCardLink(db, invoiceId, options, true);
}

export async function skipInvoiceCardLink(db: Db, invoiceId: string, options: Options) {
  await runInTransaction(db, async (tx) => {
    const result = await tx.invoiceCardLink.updateMany({
      where: {
        invoiceId,
        claimedAt: null,
        skippedAt: null,
        paymentLinkId: null,
        failure: { not: null },
        invoice: { status: { in: ["issued", "sent"] }, pdfDocumentId: null, sentAt: null },
      },
      data: { skippedAt: new Date() },
    });
    if (!result.count) throw new SettingsError("カード決済を外せる状態ではありません");
    await audit(tx, invoiceId, options.actor, "invoice.skip_card", { skipped: true });
  });
}

export async function afterInvoiceChange<T>(
  db: Db,
  id: string,
  options: Options,
  change: Promise<T>,
) {
  const result = await change;
  if (isCommitted(db)) {
    // The ledger is already committed. A later sync retries an interrupted update.
    await syncInvoiceCardLink(db, id, options).catch(() => false);
    if (process.env.NIHO_FINANCE_PAGE_URL) {
      const { syncInvoicePage } = await import("./invoice-pages");
      await syncInvoicePage(db, id).catch(() => undefined);
    }
  }
  return result;
}

/**
 * 18-invoicing §22.4: the API has no Stripe key, so a payment or a void made there, or one that
 * could not reach Stripe, leaves the page as it was. The job that holds the key puts it right.
 * A missing permission or a refusal waits for the daily sync.
 */
export async function syncChangedInvoiceCardLinks(db: Db, options: Options) {
  const links = await db.invoiceCardLink.findMany({
    where: {
      paymentLinkId: { not: null },
      skippedAt: null,
      AND: [
        { OR: [{ failure: null }, { failure: "network" }] },
        {
          OR: [{ active: true }, { paidAt: null, invoice: { status: { in: ["issued", "sent"] } } }],
        },
      ],
    },
    select: {
      invoiceId: true,
      active: true,
      paidAt: true,
      skippedAt: true,
      invoice: { select: { status: true, payments: true } },
    },
  });
  let synced = 0,
    failed = 0;
  for (const link of links) {
    if (link.active === desired(link)) continue;
    if (await syncInvoiceCardLink(db, link.invoiceId, options).catch(() => false)) synced++;
    else failed++;
  }
  return { synced, failed };
}
