"use server";
import { saveDocument } from "@/lib/document-deals";

import { requireBooks } from "@/lib/books-guard";
import {
  applyInvoiceAdvance,
  refundInvoiceAdvance,
  cancelInvoicePayment,
  createInvoiceDraft,
  createQuoteRevisionDraft,
  discardInvoiceDraft,
  getPrismaClient,
  saveCustomerReplyTo,
  recordOtherDelivery,
  getInvoiceDetail,
  todayInJapan,
  invoicePaymentSchema,
  invoiceVoidSchema,
  undoManualInvoiceSending,
  issueInvoice,
  issueReceipt,
  issueSaleReceipt,
  issueStandaloneReceipt,
  linkStandaloneReceipt,
  type StandaloneReceiptInput,
  markInvoiceSent,
  resolveInvoiceMailAttempt,
  invoiceMailSchema,
  invoiceSendSchema,
  recordInvoicePayment,
  SettingsError,
  updateInvoiceDraft,
  updateInvoiceSeal,
  updateInvoiceLogo,
  saveDocumentPreset,
  setDocumentApprovalTypes,
  addDocumentMailAttachment,
  removeDocumentMailAttachment,
  documentPresetTypes,
  updateInvoiceSettings,
  updateInvoicePaymentMethods,
  updateInvoicePageEnabled,
  invoicePageSetting,
  ensureInvoicePageUrl,
  renewInvoicePageUrl,
  stopInvoicePage,
  skipInvoiceCardLink,
  updateBillingSettings,
  voidInvoice,
  voidReceipt,
  type CancelInvoicePaymentInput,
  type InvoiceDraftInput,
  type InvoiceDraftUpdateInput,
  type InvoicePaymentInput,
  type InvoiceRecord,
  type InvoiceSendInput,
  type InvoiceVoidInput,
  type ReceiptIssueInput,
  type ReceiptVoidInput,
  type ReceiptView,
} from "@niho-finance/db";
import type { InvoiceStatus } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, formInput, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { normalizeInvoiceSeal } from "@/lib/invoice-seal";
import {
  prepareIssuedInvoice,
  readFile,
  keepInvoicePdfAsDocument,
  keepReceiptPdfAsDocument,
} from "./_lib/evidence";
import {
  deliverReviewedInvoiceMail,
  sendInvoiceMail,
  type InvoiceMailOutcome,
  type SentInvoiceMail,
} from "./_lib/mail";

/*
 * Server Actions of /invoices (18 §8–§10). The repository validates every input with its Zod
 * schemas, locks the document and writes the audit log as the signed-in user (`lib/actor.ts`). Expected failures
 * come back as `{ ok: false }` with the field of each problem. Amounts go back as decimal text:
 * bigint stays on the server.
 */

import { write, prisma, by, checkedInvoiceAction, type InvoiceActionResult } from "./write";
import { shouldRemind } from "./_lib/mail-draft";

/** Values from the client: a plain object (the repository checks every field). */
const valuesSchema = z.record(z.string(), z.unknown());
/** What the screens need after a write. */
export interface SavedInvoice {
  id: string;
  /** Raw number (`invoiceNumberLabel` shows a draft's as 下書き). */
  number: string;
  status: InvoiceStatus;
  remembered?: string | null;
  /** 残高 as decimal text (請求書 only). */
  balance: string | null;
}

export interface IssuedInvoice extends SavedInvoice {
  /** The 証憑 the issued PDF was saved as; `null` when saving it failed (offered again on the detail). */
  pdfDocumentId: string | null;
  mailOutcome: InvoiceMailOutcome | null;
}

/** A receipt after a write (18 §15.4). */
export interface SavedReceipt {
  id: string;
  number: string;
  voided: boolean;
  /** The 証憑 its PDF was saved as; `null` when saving it failed (offered again on the detail). */
  pdfDocumentId: string | null;
}

function savedReceipt(receipt: ReceiptView, pdfDocumentId = receipt.pdfDocumentId): SavedReceipt {
  return { id: receipt.id, number: receipt.number, voided: receipt.voided, pdfDocumentId };
}

const PDF_NOT_SAVED =
  "PDF を証憑に保存できませんでした。もう一度試してください。続くときは 設定 › 証憑の規程 の保存先を確かめてください";

export async function settleAdvanceAction(
  id: string,
  kind: "advance" | "refund",
  values: unknown,
): Promise<InvoiceActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return checkedInvoiceAction(async (check) => {
    const invoiceId = parseId(id);
    const options = await by();
    if (kind === "advance") await check(invoiceId, options);
    const settle = kind === "refund" ? refundInvoiceAdvance : applyInvoiceAdvance;
    const record = await settle(prisma(), invoiceId, values, options);
    revalidatePath("/", "layout");
    return saved(record);
  });
}

function saved(record: InvoiceRecord): SavedInvoice {
  return {
    id: record.id,
    number: record.number,
    status: record.status,
    balance: record.balance === null ? null : record.balance.toString(),
    ...(record.remembered ? { remembered: record.remembered } : {}),
  };
}

/** 新規 / 変換 / 複製: saves a draft. */
export async function createInvoiceDraftAction(
  values: unknown,
  dealId?: string,
  copiedFrom?: string,
): Promise<ActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(async () => {
    const options = await by();
    return saveDocument(
      prisma(),
      (tx) =>
        createInvoiceDraft(tx, valuesSchema.parse(values) as InvoiceDraftInput, {
          ...options,
          copiedFrom,
        }),
      "invoice",
      options,
      dealId,
      copiedFrom,
    );
  }, saved);
}

export async function createQuoteRevisionDraftAction(
  sourceId: string,
  values: unknown,
  dealId?: string,
): Promise<ActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(async () => {
    const options = await by();
    return saveDocument(
      prisma(),
      (tx) =>
        createQuoteRevisionDraft(
          tx,
          parseId(sourceId),
          valuesSchema.parse(values) as InvoiceDraftUpdateInput,
          options,
        ),
      "invoice",
      options,
      dealId,
    );
  }, saved);
}

/** 編集 of a draft. */
export async function updateInvoiceDraftAction(
  id: string,
  values: unknown,
  dealId?: string,
): Promise<ActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(async () => {
    const options = await by();
    return saveDocument(
      prisma(),
      (tx) =>
        updateInvoiceDraft(
          tx,
          parseId(id),
          valuesSchema.parse(values) as InvoiceDraftInput,
          options,
        ),
      "invoice",
      options,
      dealId,
    );
  }, saved);
}

const attachmentIdSchema = z.array(z.string().transform(parseId)).max(5).optional();

const issueReviewSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  mail: z
    .object({
      key: z.uuid(),
      attachmentIds: attachmentIdSchema,
      to: z.string().max(1280),
      cc: z.string().max(1280).optional(),
      subject: z.string().max(200),
      text: z.string().max(5000),
    })
    .optional(),
});

/** Issue first, then use the reserved mail delivery path when the user reviewed a message. */
export async function issueInvoiceAction(
  id: string,
  reviewed?: unknown,
): Promise<ActionResult<IssuedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const invoiceId = parseId(id);
      const review = issueReviewSchema.optional().parse(reviewed);
      const mail = review?.mail ? invoiceMailSchema.parse(review.mail) : null;
      const options = await by();
      const db = prisma();
      const record = await issueInvoice(db, invoiceId, {
        ...options,
        ...(review ? { reviewToken: review.token } : {}),
      });
      const { pdfDocumentId, error } = await prepareIssuedInvoice(db, record.id, options);
      let mailOutcome: InvoiceMailOutcome | null = null;
      if (review?.mail && mail) {
        try {
          mailOutcome = error
            ? { status: "retryable", message: error }
            : await deliverReviewedInvoiceMail(
                db,
                record.id,
                {
                  key: review.mail.key,
                  pdfDocumentId,
                  attachmentIds: review.mail.attachmentIds,
                  review: { mode: "unsent" },
                },
                {
                  ...mail,
                  subject: mail.subject.replaceAll("{{書類番号}}", record.number),
                  text: mail.text.replaceAll("{{書類番号}}", record.number),
                },
                options,
              );
        } catch {
          // Issue was already committed. Let the detail show the recorded delivery state.
          mailOutcome = { status: "unavailable" };
        }
      }
      return { ...saved(record), pdfDocumentId, mailOutcome };
    },
    (result) => result,
  );
}

export async function issueSaleReceiptAction(
  entryId: string,
  values: unknown,
): Promise<ActionResult<SavedReceipt>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      await requireBooks();
      const id = parseId(entryId);
      const byActor = await by();
      const receipt = await issueSaleReceipt(
        prisma(),
        id,
        valuesSchema.parse(values) as ReceiptIssueInput,
        byActor,
      );
      const pdfDocumentId = await keepReceiptPdfAsDocument(
        prisma(),
        { receiptId: receipt.id },
        byActor,
      );
      revalidatePath(`/entries/${id}`);
      return { receipt, pdfDocumentId };
    },
    ({ receipt, pdfDocumentId }) => savedReceipt(receipt, pdfDocumentId),
  );
}

export async function issueStandaloneReceiptAction(
  values: unknown,
): Promise<ActionResult<SavedReceipt>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const byActor = await by();
      const receipt = await issueStandaloneReceipt(
        prisma(),
        valuesSchema.parse(values) as StandaloneReceiptInput,
        byActor,
      );
      const pdfDocumentId = await keepReceiptPdfAsDocument(
        prisma(),
        { receiptId: receipt.id },
        byActor,
      );
      return { receipt, pdfDocumentId };
    },
    ({ receipt, pdfDocumentId }) => savedReceipt(receipt, pdfDocumentId),
  );
}

export async function linkStandaloneReceiptAction(
  receiptId: string,
  source: unknown,
): Promise<ActionResult<SavedReceipt>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const target = z
        .object({ kind: z.enum(["invoice", "sale"]), id: z.string().transform(parseId) })
        .parse(source);
      if (target.kind === "sale") await requireBooks();
      return linkStandaloneReceipt(prisma(), parseId(receiptId), target, await by());
    },
    (receipt) => savedReceipt(receipt),
  );
}

/** PDF を証憑に保存: for an issued document whose PDF was not saved on issue (18 §11). */
export async function saveInvoicePdfAction(id: string): Promise<ActionResult<string>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const documentId = await keepInvoicePdfAsDocument(prisma(), parseId(id), await by());
      if (!documentId) throw new SettingsError(PDF_NOT_SAVED);
      return documentId;
    },
    (documentId) => documentId,
  );
}

/** 破棄 of a draft (logical). */
export async function discardInvoiceDraftAction(id: string): Promise<ActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(async () => discardInvoiceDraft(prisma(), parseId(id), await by()), saved);
}

/** 送付済みにする. */
export async function markInvoiceSentAction(
  id: string,
  values: unknown,
): Promise<ActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      markInvoiceSent(
        prisma(),
        parseId(id),
        valuesSchema.parse(values) as InvoiceSendInput,
        await by(),
      ),
    saved,
  );
}

/**
 * メールで送付: the PDF goes to the partner by mail; a mail that went out (SMTP) records 送付済み.
 */
export async function sendInvoiceMailAction(
  id: string,
  values: unknown,
): Promise<InvoiceActionResult<SentInvoiceMail>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return checkedInvoiceAction(async (check) => {
    const invoiceId = parseId(id);
    const input = z
      .object({
        key: z.uuid(),
        pdfDocumentId: z.string().max(64).nullable(),
        attachmentIds: attachmentIdSchema,
        sentAt: z.iso.datetime().nullable(),
        to: z.string().max(1280),
        cc: z.string().max(1280).optional(),
        subject: z.string().max(200),
        text: z.string().max(5000),
      })
      .parse(values);
    const options = await by();
    const detail = await getInvoiceDetail(prisma(), invoiceId, { today: todayInJapan() });
    if (detail && shouldRemind(detail)) await check(invoiceId, options);
    try {
      return await sendInvoiceMail(
        prisma(),
        invoiceId,
        input,
        {
          key: input.key,
          pdfDocumentId: input.pdfDocumentId,
          attachmentIds: input.attachmentIds,
          review: { mode: "detail", sentAt: input.sentAt },
        },
        options,
        detail,
      );
    } finally {
      revalidatePath("/sales");
      revalidatePath(`/invoices/${invoiceId}`);
    }
  });
}

export async function resolveInvoiceMailAction(
  id: string,
  values: unknown,
): Promise<ActionResult<null>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const input = z.object({ key: z.uuid(), sent: z.boolean() }).parse(values);
      const { sentTo } = invoiceSendSchema.parse(values);
      await resolveInvoiceMailAttempt(
        prisma(),
        parseId(id),
        input.key,
        input.sent ? { sent: true, sentTo } : { sent: false },
        await by(),
      );
    },
    () => null,
  );
}

/** 無効にする: an invoice's 売掛金 entry is reversed. */
export async function voidInvoiceAction(
  id: string,
  values: unknown,
): Promise<InvoiceActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return checkedInvoiceAction(async (check) => {
    const invoiceId = parseId(id);
    const input = valuesSchema.parse(values) as InvoiceVoidInput;
    invoiceVoidSchema.parse(input);
    const options = await by();
    await check(invoiceId, options);
    const record = await voidInvoice(prisma(), invoiceId, input, options);
    revalidatePath("/", "layout");
    return saved(record);
  });
}

/** 入金の登録 (by hand or from a statement line). */
export async function recordInvoicePaymentAction(
  id: string,
  values: unknown,
): Promise<InvoiceActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return checkedInvoiceAction(async (check) => {
    const invoiceId = parseId(id);
    const input = valuesSchema.parse(values) as InvoicePaymentInput;
    const parsed = invoicePaymentSchema.parse(input);
    const options = await by();
    await check(invoiceId, { ...options, walletTransactionId: parsed.walletTransactionId });
    const record = await recordInvoicePayment(prisma(), invoiceId, input, options);
    revalidatePath("/", "layout");
    return saved(record);
  });
}

/** 入金の取消: the payment's entry is reversed and the balance comes back. */
export async function cancelInvoicePaymentAction(
  id: string,
  values: unknown,
): Promise<ActionResult<SavedInvoice>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      cancelInvoicePayment(
        prisma(),
        parseId(id),
        valuesSchema.parse(values) as CancelInvoicePaymentInput,
        await by(),
      ),
    saved,
  );
}

export async function saveInvoiceSealAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const seal =
        formData.get("intent") === "remove"
          ? null
          : await normalizeInvoiceSeal(formData.get("sealImage"));
      await updateInvoiceSeal(prisma(), seal, await by());
    },
    () => null,
  );
}

export async function saveInvoiceLogoAction(form: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const image =
        form.get("intent") === "remove"
          ? null
          : await normalizeInvoiceSeal(form.get("sealImage"), "ロゴ");
      await updateInvoiceLogo(prisma(), image, await by());
    },
    () => null,
  );
}

export async function saveDocumentPresetAction(form: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      saveDocumentPreset(
        prisma(),
        z.enum(documentPresetTypes).parse(form.get("type")),
        formInput(form),
        await by(),
      ),
    () => null,
  );
}

/** 請求の設定: the 振込先 printed on invoices. */
export async function saveBillingSettingsAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => updateBillingSettings(prisma(), formInput(formData), await by()),
    () => null,
  );
}

export async function saveInvoicePageAction(enabled: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write(
    async () => updateInvoicePageEnabled(prisma(), z.boolean().parse(enabled), await by()),
    () => null,
  );
}

export async function manageInvoicePageAction(
  id: string,
  operation: "copy" | "renew" | "stop",
): Promise<ActionResult<string | null>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const invoiceId = parseId(id);
      const db = prisma();
      const options = await by();
      switch (z.enum(["copy", "renew", "stop"]).parse(operation)) {
        case "copy":
          return ensureInvoicePageUrl(db, invoiceId, { ...options, readFile });
        case "renew":
          await renewInvoicePageUrl(db, invoiceId, { ...options, readFile });
          break;
        case "stop":
          if (!(await invoicePageSetting(db)))
            throw new SettingsError("画面を読み込み直してください");
          await stopInvoicePage(db, invoiceId, options);
          break;
      }
      return null;
    },
    (url) => url,
  );
}

export async function savePaymentMethodsAction(methods: string[]): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => updateInvoicePaymentMethods(prisma(), methods, await by()),
    () => null,
  );
}

export async function recoverCardPaymentAction(id: string, skip: boolean): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const invoiceId = parseId(id);
      const options = await by();
      const db = prisma();
      if (skip) await skipInvoiceCardLink(db, invoiceId, options);
      const result = await prepareIssuedInvoice(db, invoiceId, options);
      if (result.error) throw new SettingsError(result.error);
      if (!result.pdfDocumentId) throw new SettingsError(PDF_NOT_SAVED);
    },
    () => null,
  );
}

export async function saveReplyToAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => saveCustomerReplyTo(prisma(), formData.get("customerReplyTo"), await by()),
    () => null,
  );
}

export async function recordOtherDeliveryAction(
  id: string,
  receipt: boolean,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      recordOtherDelivery(prisma(), receipt ? { receiptId: id } : { invoiceId: id }, await by()),
    () => null,
  );
}

export async function saveInvoiceSettingsAction(formData: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => updateInvoiceSettings(prisma(), formInput(formData), await by()),
    () => null,
  );
}

/**
 * 領収書を発行 (18 §15.1, §15.3): a paid invoice gets its receipt; then the PDF is kept as a 証憑.
 * The issue stands even when the PDF cannot be saved.
 */
export async function issueReceiptAction(
  invoiceId: string,
  values: unknown,
): Promise<ActionResult<SavedReceipt>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const receipt = await issueReceipt(
        prisma(),
        parseId(invoiceId),
        valuesSchema.parse(values) as ReceiptIssueInput,
        await by(),
      );
      const pdfDocumentId = await keepReceiptPdfAsDocument(
        prisma(),
        { invoiceId, receiptId: receipt.id },
        await by(),
      );
      return { receipt, pdfDocumentId };
    },
    ({ receipt, pdfDocumentId }) => savedReceipt(receipt, pdfDocumentId),
  );
}

/** PDF を証憑に保存: for a receipt whose PDF was not saved on issue (18 §15.3). */
export async function saveReceiptPdfAction(
  invoiceId: string | null,
  receiptId: string,
): Promise<ActionResult<string>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const documentId = await keepReceiptPdfAsDocument(
        prisma(),
        { ...(invoiceId ? { invoiceId: parseId(invoiceId) } : {}), receiptId: parseId(receiptId) },
        await by(),
      );
      if (!documentId) throw new SettingsError(PDF_NOT_SAVED);
      return documentId;
    },
    (documentId) => documentId,
  );
}

/** 領収書を無効にする: the number stays with the reason; a new one can be issued afterwards. */
export async function voidReceiptAction(
  receiptId: string,
  values: unknown,
): Promise<ActionResult<SavedReceipt>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () =>
      voidReceipt(
        prisma(),
        parseId(receiptId),
        valuesSchema.parse(values) as ReceiptVoidInput,
        await by(),
      ),
    (receipt) => savedReceipt(receipt),
  );
}

export async function saveMailAttachmentAction(
  target: unknown,
  value: unknown,
): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const ref = z
        .union([
          z.object({ invoiceId: z.string().transform(parseId) }).strict(),
          z.object({ receiptId: z.string().transform(parseId) }).strict(),
        ])
        .parse(target);
      const file = z
        .object({
          id: z.string().transform(parseId),
          filename: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .refine(
              (name) =>
                !name.includes("/") &&
                !name.includes("\\") &&
                [...name].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
              "ファイル名を確認してください",
            ),
          remove: z.boolean().optional(),
        })
        .parse(value);
      if (file.remove) await removeDocumentMailAttachment(prisma(), ref, file.id, await by());
      else await addDocumentMailAttachment(prisma(), ref, file.id, file.filename, await by());
    },
    () => null,
  );
}

export async function saveDocumentApprovalSettingsAction(form: FormData): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => {
      const enabled = form.get("enabled") === "on";
      const types = enabled ? form.getAll("type") : [];
      if (enabled && !types.length)
        throw new SettingsError("承認を求める書類を一つ以上選んでください");
      await setDocumentApprovalTypes(prisma(), types, await actor());
    },
    () => null,
  );
}

export async function undoManualInvoiceSendingAction(id: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await undoManualInvoiceSending(getPrismaClient(), parseId(id), { actor: await actor() });
    revalidatePath("/", "layout");
  });
}
