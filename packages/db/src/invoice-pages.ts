import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  BANK_ACCOUNT_TYPE_LABELS,
  invoiceCardAmount,
  invoicePaymentInstructions,
  type CalendarDate,
} from "@niho-finance/ledger";
import { appendAuditLog, type Db } from "./audit";
import { personalDataCipher } from "./crypto";
import { todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import type { InvoicePageContent } from "./invoice-page-content";
import { getInvoiceDetail, lockInvoice, type InvoiceDetail } from "./invoices";
import { Prisma } from "./prisma";
import { getInvoiceReceipts, issueReceipt } from "./receipts";
import { requireCompanyRow } from "./settings-read";
import { isCommitted, lockSettings, runInTransaction, type Tx } from "./transaction";

export type { InvoicePageContent } from "./invoice-page-content";
type Reader = (key: string) => Promise<Uint8Array>;
type Options = { actor: string; readFile: Reader };
const unavailable = "受取ページを作れませんでした";

export function invoicePageOrigin() {
  const origin = process.env.NIHO_FINANCE_PAGE_URL?.replace(/\/$/, "");
  if (!origin) return null;
  try {
    const url = new URL(origin);
    if (url.protocol === "https:" && url.origin === origin) return origin;
  } catch {
    // The configured value may contain credentials.
  }
  throw new SettingsError(unavailable);
}

/** null = no public host, false = available but switched off. */
export async function invoicePageSetting(db: Db) {
  try {
    if (!invoicePageOrigin()) return null;
  } catch (error) {
    if (error instanceof SettingsError) return null;
    throw error;
  }
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { invoicePageEnabled: true, invoicingEnabled: true },
  });
  return !!company?.invoicingEnabled && company.invoicePageEnabled;
}

export async function invoicePageState(db: Db, invoiceId: string) {
  if (!(await invoicePageSetting(db))) return null;
  const page = await db.invoicePage.findUnique({
    where: { invoiceId },
    select: { stoppedAt: true, expiresAt: true, lastOpenedAt: true },
  });
  return {
    created: !!page,
    stopped: !!page && (page.stoppedAt !== null || page.expiresAt <= new Date()),
    lastOpenedAt: page?.lastOpenedAt ?? null,
  };
}

export async function updateInvoicePageEnabled(
  db: Db,
  enabled: boolean,
  options: { actor: string },
) {
  if (enabled && !invoicePageOrigin()) throw new SettingsError(unavailable);
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    if (company.invoicePageEnabled === enabled) return;
    await tx.company.update({ where: { id: company.id }, data: { invoicePageEnabled: enabled } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.invoice_page",
      entity: "company",
      entityId: company.id,
      before: { enabled: company.invoicePageEnabled },
      after: { enabled },
    });
  });
}

type PublicSource = Pick<
  InvoiceDetail,
  | "docType"
  | "status"
  | "number"
  | "title"
  | "issueDate"
  | "dueDate"
  | "paidOn"
  | "total"
  | "balance"
  | "advances"
  | "paymentMethods"
  | "cardPaymentSkipped"
  | "cardPaymentActive"
  | "cardPaymentPaid"
  | "cardPaymentUrl"
> & {
  issuer: Pick<
    InvoiceDetail["issuer"],
    "name" | "address" | "buildingName" | "logoImage" | "bankAccount"
  >;
  recipient: Pick<InvoiceDetail["recipient"], "name" | "honorific">;
};

export function invoicePageContent(invoice: PublicSource, hasReceipt: boolean): InvoicePageContent {
  const { issuer, recipient, balance } = invoice;
  // 前受金 printed on the invoice are not a payment of it (18 §20.4, §22.4).
  const billed = invoiceCardAmount(invoice.total, invoice.advances) ?? 0n;
  const status =
    invoice.status === "void"
      ? "void"
      : invoice.status === "paid"
        ? "paid"
        : balance !== null && balance < billed
          ? "partial"
          : "unpaid";
  const methods = invoicePaymentInstructions(invoice);
  const bank =
    methods.bank && (status === "unpaid" || status === "partial") ? issuer.bankAccount : null;
  return {
    status,
    issuer: issuer.name ?? "",
    address: [issuer.address, issuer.buildingName].filter(Boolean).join(" "),
    logo: issuer.logoImage ?? null,
    number: invoice.number,
    title: invoice.title,
    recipient:
      recipient.name +
      { company: " 御中", individual: " 様", none: "" }[recipient.honorific ?? "company"],
    issueDate: invoice.issueDate,
    dueDate: invoice.dueDate,
    paidOn: invoice.paidOn,
    total: invoice.total.toString(),
    balance: balance?.toString() ?? null,
    bank: bank
      ? [
          [
            bank.bankName,
            bank.branchName,
            bank.accountType && BANK_ACCOUNT_TYPE_LABELS[bank.accountType],
            bank.accountNumber,
          ]
            .filter(Boolean)
            .join(" "),
          bank.accountHolder && "口座名義 " + bank.accountHolder,
          bank.note,
        ]
          .filter(Boolean)
          .join("\n")
      : null,
    cardUrl:
      status === "unpaid" && methods.card && invoice.cardPaymentActive && !invoice.cardPaymentPaid
        ? (invoice.cardPaymentUrl ?? null)
        : null,
    hasReceipt,
  };
}

const metadata = {
  content: true,
  invoicePdfId: true,
  receiptPdfId: true,
  stoppedAt: true,
  expiresAt: true,
  encryptedToken: true,
} as const;

async function copy(
  tx: Tx,
  invoiceId: string,
  rotate?: { tokenHash: Uint8Array<ArrayBuffer>; encryptedToken: string; expiresAt: Date },
) {
  const page = await tx.invoicePage.findUnique({ where: { invoiceId }, select: metadata });
  if (!rotate && (!page || page.stoppedAt || page.expiresAt <= new Date())) return;
  const today = todayInJapan();
  const invoice = await getInvoiceDetail(tx, invoiceId, { today });
  if (!invoice || invoice.docType !== "invoice" || invoice.status === "draft")
    throw new SettingsError(unavailable);
  const receipt =
    invoice.status === "paid"
      ? (await getInvoiceReceipts(tx, invoiceId, { today }))?.current
      : null;
  const content = invoicePageContent(invoice, !!receipt);
  const invoicePdfId = invoice.status === "void" ? null : invoice.pdfDocumentId;
  const receiptPdfId = receipt?.pdfDocumentId ?? null;
  if (
    !rotate &&
    isDeepStrictEqual(page?.content, content) &&
    page?.invoicePdfId === invoicePdfId &&
    page.receiptPdfId === receiptPdfId
  )
    return;
  const data = {
    content: { ...content },
    copiedAt: new Date(),
    invoicePdfId,
    receiptPdfId,
    ...(page?.invoicePdfId !== invoicePdfId && { invoicePdf: null }),
    ...(page?.receiptPdfId !== receiptPdfId && { receiptPdf: null }),
  };
  if (rotate) {
    const reset = { ...rotate, stoppedAt: null, firstOpenedAt: null, lastOpenedAt: null };
    await tx.invoicePage.upsert({
      where: { invoiceId },
      create: { invoiceId, ...data, ...reset },
      update: { ...data, ...reset },
    });
  } else await tx.invoicePage.update({ where: { invoiceId }, data });
}

// A slow storage read never holds an invoice lock. A concurrent void or replacement invalidates the write.
async function copyFiles(db: Db, invoiceId: string, readFile: Reader) {
  const files = await db.$queryRaw<{ invoice: string | null; receipt: string | null }[]>`
    SELECT CASE WHEN invoice_pdf IS NULL THEN invoice_pdf_id END AS invoice,
           CASE WHEN receipt_pdf IS NULL THEN receipt_pdf_id END AS receipt
    FROM invoice_page WHERE invoice_id = ${invoiceId} AND stopped_at IS NULL AND expires_at > now()
  `;
  const file = files[0];
  if (!file) return;
  for (const kind of ["invoice", "receipt"] as const) {
    const id = file[kind];
    if (!id) continue;
    const { storageKey, sha256 } = await db.document.findUniqueOrThrow({
      where: { id },
      select: { storageKey: true, sha256: true },
    });
    const bytes = await readFile(storageKey);
    if (createHash("sha256").update(bytes).digest("hex") !== sha256)
      throw new SettingsError(unavailable);
    const matches =
      kind === "invoice"
        ? { invoicePdfId: id, invoicePdf: null }
        : { receiptPdfId: id, receiptPdf: null };
    await db.invoicePage.updateMany({
      where: { invoiceId, stoppedAt: null, expiresAt: { gt: new Date() }, ...matches },
      data:
        kind === "invoice"
          ? { invoicePdf: Buffer.from(bytes) }
          : { receiptPdf: Buffer.from(bytes) },
    });
  }
}

async function pageUrl(db: Db, invoiceId: string, options: Options, renew: boolean) {
  const origin = invoicePageOrigin();
  if (!origin || !isCommitted(db)) throw new SettingsError(unavailable);
  const token = await runInTransaction(db, async (tx) => {
    const company = await requireCompanyRow(tx);
    if (!company.invoicingEnabled || !company.invoicePageEnabled)
      throw new SettingsError(unavailable);
    const invoice = await lockInvoice(tx, invoiceId);
    if (invoice.docType !== "invoice" || !invoice.issuedAt || invoice.status === "void")
      throw new SettingsError(unavailable);
    const page = await tx.invoicePage.findUnique({ where: { invoiceId }, select: metadata });
    const cipher = personalDataCipher();
    const target = { field: "invoice_page_url", id: invoiceId } as const;
    if (!renew && page) {
      if (page.stoppedAt || page.expiresAt <= new Date()) throw new SettingsError(unavailable);
      await copy(tx, invoiceId);
      return cipher.decrypt(page.encryptedToken, target);
    }
    const value = randomBytes(32).toString("base64url");
    const expiresAt = new Date();
    expiresAt.setUTCFullYear(expiresAt.getUTCFullYear() + 1);
    await copy(tx, invoiceId, {
      tokenHash: createHash("sha256").update(value).digest(),
      encryptedToken: cipher.encrypt(value, target),
      expiresAt,
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: "invoice",
      entityId: invoiceId,
      action: page ? "invoice.page_renew" : "invoice.page_create",
      after: { expiresAt },
    });
    return value;
  });
  await copyFiles(db, invoiceId, options.readFile).catch(() => {
    throw new SettingsError(unavailable);
  });
  return `${origin}/i/${token}`;
}

export const ensureInvoicePageUrl = (db: Db, id: string, options: Options) =>
  pageUrl(db, id, options, false);
export const renewInvoicePageUrl = (db: Db, id: string, options: Options) =>
  pageUrl(db, id, options, true);

export async function stopInvoicePage(db: Db, invoiceId: string, options: { actor: string }) {
  await runInTransaction(db, async (tx) => {
    await lockInvoice(tx, invoiceId);
    const { count } = await tx.invoicePage.updateMany({
      where: { invoiceId, stoppedAt: null },
      data: { stoppedAt: new Date() },
    });
    if (count)
      await appendAuditLog(tx, {
        actor: options.actor,
        entity: "invoice",
        entityId: invoiceId,
        action: "invoice.page_stop",
      });
  });
}

export async function syncInvoicePage(db: Db, invoiceId: string, readFile?: Reader) {
  if (!invoicePageOrigin() || !isCommitted(db)) return;
  const page = await db.invoicePage.findFirst({
    where: { invoiceId, stoppedAt: null, expiresAt: { gt: new Date() } },
    select: { invoiceId: true },
  });
  if (!page) return;
  await runInTransaction(db, async (tx) => {
    await lockInvoice(tx, invoiceId);
    await copy(tx, invoiceId);
  });
  if (readFile) await copyFiles(db, invoiceId, readFile);
}

export async function syncChangedInvoicePages(db: Db, readFile: Reader) {
  const now = new Date();
  const cleared = await db.invoicePage.updateMany({
    where: {
      OR: [{ stoppedAt: { not: null } }, { expiresAt: { lte: now } }],
      content: { not: Prisma.DbNull },
    },
    data: {
      content: Prisma.DbNull,
      invoicePdf: null,
      receiptPdf: null,
      invoicePdfId: null,
      receiptPdfId: null,
    },
  });
  let failed = 0;
  if (invoicePageOrigin() && (await requireCompanyRow(db)).invoicePageEnabled) {
    // Compare the revision of each source before loading details or taking locks.
    // The card link and the receipt can change independently of the invoice.
    const pages = await db.$queryRaw<{ invoiceId: string }[]>`
      SELECT p.invoice_id AS "invoiceId"
      FROM invoice_page p JOIN invoice i ON i.id = p.invoice_id
      LEFT JOIN invoice_card_link l ON l.invoice_id = i.id
      LEFT JOIN receipt r ON r.invoice_id = i.id AND r.voided_at IS NULL
      WHERE p.stopped_at IS NULL AND p.expires_at > now()
        AND (i.updated_at >= p.copied_at OR l.synced_at >= p.copied_at
          OR l.skipped_at >= p.copied_at OR l.paid_at >= p.copied_at
          OR (r.id IS NOT NULL) IS DISTINCT FROM (p.content->>'hasReceipt')::boolean
          OR r.pdf_document_id IS DISTINCT FROM p.receipt_pdf_id
          OR (p.invoice_pdf_id IS NOT NULL AND p.invoice_pdf IS NULL)
          OR (p.receipt_pdf_id IS NOT NULL AND p.receipt_pdf IS NULL))
    `;
    for (const { invoiceId } of pages) {
      await syncInvoicePage(db, invoiceId, readFile).catch(() => {
        failed++;
      });
    }
  }
  return { cleared: cleared.count, failed };
}

export async function processInvoicePageReceipts(
  db: Db,
  options: { actor: string; today?: CalendarDate; keep: (id: string) => Promise<string | null> },
) {
  let issued = 0,
    failed = 0;
  if (!invoicePageOrigin() || !(await requireCompanyRow(db)).invoicePageEnabled)
    return { issued, failed };
  const requests = await db.invoicePageReceiptRequest.findMany({
    where: { state: "pending" },
    orderBy: { requestedAt: "asc" },
    select: { invoiceId: true },
  });
  for (const { invoiceId } of requests) {
    try {
      const receipt = await runInTransaction(db, async (tx) => {
        await lockInvoice(tx, invoiceId);
        const request = await tx.invoicePageReceiptRequest.findUniqueOrThrow({
          where: { invoiceId },
        });
        if (request.state !== "pending") return null;
        const today = options.today ?? todayInJapan();
        const current = (await getInvoiceReceipts(tx, invoiceId, { today }))?.current;
        const result =
          current ??
          (await issueReceipt(
            tx,
            invoiceId,
            {
              issueDate: today,
              recipientContactName: request.contactName ?? "",
            },
            { actor: options.actor, today, fromInvoicePage: true },
          ));
        await tx.invoicePageReceiptRequest.update({
          where: { invoiceId },
          data: { state: "issued", contactName: null },
        });
        return result;
      });
      if (!receipt) continue;
      if (!receipt.pdfDocumentId && !(await options.keep(receipt.id))) failed++;
      else issued++;
      await syncInvoicePage(db, invoiceId);
    } catch (error) {
      failed++;
      if (error instanceof SettingsError) {
        await db.invoicePageReceiptRequest
          .updateMany({
            where: { invoiceId, state: "pending" },
            data: { state: "failed", contactName: null },
          })
          .catch(() => undefined);
      }
    }
  }
  return { issued, failed };
}
