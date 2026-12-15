import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { lockInvoice } from "./invoices";
import type { ActorOptions } from "./journal";
import { lockReceipt } from "./receipts";
import { runInTransaction, type Tx } from "./transaction";

export const DOCUMENT_MAIL_FILE_COUNT = 5;
export const DOCUMENT_MAIL_MAX_BYTES = 10 * 1024 * 1024;
export type DocumentMailTarget = { invoiceId: string } | { receiptId: string };

export async function listDocumentMailAttachments(db: Db, target: DocumentMailTarget) {
  return db.documentMailAttachment.findMany({
    where: { ...target, detachedAt: null, document: { status: { not: "voided" } } },
    select: {
      id: true,
      filename: true,
      document: { select: { byteSize: true, mime: true, storageKey: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

export async function matchDocumentMailAttachments(
  db: Db,
  target: DocumentMailTarget,
  reviewed?: string[],
) {
  const files = await listDocumentMailAttachments(db, target);
  if (
    reviewed !== undefined &&
    (files.length !== reviewed.length || files.some(({ id }) => !reviewed.includes(id)))
  ) {
    return null;
  }
  return files;
}

async function assertEditable(tx: Tx, target: DocumentMailTarget) {
  if ("invoiceId" in target) {
    const invoice = await lockInvoice(tx, target.invoiceId);
    if (
      invoice.status === "void" ||
      invoice.mailAttemptStatus === "processing" ||
      invoice.mailAttemptStatus === "uncertain"
    )
      throw new SettingsError("書類の状態を確認してから添付を変更してください");
    return;
  }
  const { row } = await lockReceipt(tx, target.receiptId);
  const delivery = await tx.receiptDelivery.findUnique({ where: target });
  if (row.voidedAt || delivery?.status === "processing" || delivery?.status === "uncertain")
    throw new SettingsError("領収書の状態を確認してから添付を変更してください");
}

export async function addDocumentMailAttachment(
  db: Db,
  target: DocumentMailTarget,
  documentId: string,
  filename: string,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await assertEditable(tx, target);
    const file = await tx.document.findUnique({ where: { id: documentId } });
    if (
      !file ||
      file.status === "voided" ||
      !/^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/.test(file.mime)
    ) {
      throw new SettingsError("添付する PDF または画像を選んでください");
    }
    const attached = await tx.documentMailAttachment.findFirst({
      where: { ...target, documentId, detachedAt: null },
    });
    if (attached) return;
    const current = await listDocumentMailAttachments(tx, target);
    if (
      current.length >= DOCUMENT_MAIL_FILE_COUNT ||
      current.reduce((bytes, item) => bytes + item.document.byteSize, file.byteSize) >
        DOCUMENT_MAIL_MAX_BYTES
    ) {
      throw new SettingsError("添付は 5 件、合計 10 MB までです");
    }
    const row = await tx.documentMailAttachment.create({
      data: { id: newId(), ...target, documentId, filename },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "document.attach_for_mail",
      entity: "invoiceId" in target ? "invoice" : "receipt",
      entityId: "invoiceId" in target ? target.invoiceId : target.receiptId,
      after: row,
    });
  });
}

export async function removeDocumentMailAttachment(
  db: Db,
  target: DocumentMailTarget,
  id: string,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await assertEditable(tx, target);
    const current = await tx.documentMailAttachment.findFirst({
      where: { ...target, id, detachedAt: null },
    });
    if (!current) return;
    await tx.documentMailAttachment.update({ where: { id }, data: { detachedAt: new Date() } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "document.detach_for_mail",
      entity: "invoiceId" in target ? "invoice" : "receipt",
      entityId: "invoiceId" in target ? target.invoiceId : target.receiptId,
      before: { filename: current.filename },
    });
  });
}
