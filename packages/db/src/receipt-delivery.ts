import { queueChatEvent } from "./chat";
import { appendAuditLog, type Db } from "./audit";
import {
  assertNoDocumentMailSchedule,
  canReserveScheduledDelivery,
} from "./document-mail-schedules";
import { matchDocumentMailAttachments } from "./document-mail-attachments";
import { SettingsError } from "./errors";
import type { ActorOptions } from "./journal";
import type { ReceiptDelivery } from "./prisma";
import { lockReceipt } from "./receipts";
import { finishCustomerDelivery, recordOtherDelivery } from "./customer-mail-delivery";
import { runInTransaction } from "./transaction";

const RESULT_CHECK_AFTER_MS = 10 * 60_000;

export function canResolveReceiptMail(
  delivery: Pick<ReceiptDelivery, "status" | "attemptedAt"> | null,
): boolean {
  if (delivery?.status === "uncertain") return true;
  return (
    delivery?.status === "processing" &&
    delivery.attemptedAt !== null &&
    Date.now() - delivery.attemptedAt.getTime() >= RESULT_CHECK_AFTER_MS
  );
}

export async function reserveReceiptMail(
  db: Db,
  receiptId: string,
  key: string,
  {
    actor,
    pdfDocumentId,
    to,
    attachmentIds,
    scheduleId,
    retryId,
  }: ActorOptions & {
    pdfDocumentId: string | null;
    to: string;
    attachmentIds?: string[];
    scheduleId?: string;
    retryId?: string;
  },
) {
  return runInTransaction(db, async (tx) => {
    const { row } = await lockReceipt(tx, receiptId);
    if (row.voidedAt) throw new SettingsError("無効の領収書は送れません");
    const delivery = await tx.receiptDelivery.findUnique({ where: { receiptId } });
    if (delivery?.status === "processing" || delivery?.status === "uncertain")
      return "pending" as const;
    if (retryId) {
      const failed = await tx.customerMailDelivery.findFirst({
        where: { id: retryId, receiptId, failedAt: { not: null }, resolvedAt: null },
      });
      if (!failed || !delivery?.sentAt || scheduleId) return "changed" as const;
    } else if (delivery?.sentAt) return "sent" as const;
    if (!(await canReserveScheduledDelivery(tx, { receiptId }, scheduleId)))
      return "changed" as const;
    if (
      (row.pdfDocumentId !== pdfDocumentId && !(scheduleId && pdfDocumentId === null)) ||
      (attachmentIds && !(await matchDocumentMailAttachments(tx, { receiptId }, attachmentIds)))
    )
      return "changed" as const;
    if (delivery?.attemptKey === key) return "used" as const;
    const data = {
      status: "processing" as const,
      attemptKey: key,
      attemptedAt: new Date(),
      ...(!delivery?.sentAt ? { sentTo: to } : {}),
    };
    await tx.receiptDelivery.upsert({
      where: { receiptId },
      update: data,
      create: { receiptId, ...data },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "receipt",
      entityId: receiptId,
      action: "receipt.mail.reserve",
      after: { key },
    });
    return "reserved" as const;
  });
}

export async function finishReceiptMail(
  db: Db,
  receiptId: string,
  key: string,
  result:
    | { status: "failed" | "uncertain" }
    | { status: "succeeded"; to: string; subject: string; cc?: string[]; attachments?: string[] },
  { actor }: ActorOptions,
): Promise<boolean> {
  return runInTransaction(db, async (tx) => {
    await lockReceipt(tx, receiptId);
    const successful = result.status === "succeeded";
    const previous = await tx.receiptDelivery.findUnique({ where: { receiptId } });
    const updated = await tx.receiptDelivery.updateMany({
      where: { receiptId, attemptKey: key, status: "processing" },
      data: {
        status: previous?.sentAt && result.status === "failed" ? "succeeded" : result.status,
        ...(successful ? { sentAt: new Date(), sentTo: result.to } : {}),
      },
    });
    if (!successful) await queueChatEvent(tx, "failure", "mail:" + key);
    if (!updated.count) return false;
    await appendAuditLog(tx, {
      actor,
      entity: "receipt",
      entityId: receiptId,
      action: "receipt.mail.finish",
      after: { key, ...result },
    });
    return true;
  });
}

export async function markReceiptDelivered(db: Db, receiptId: string, { actor }: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const { row } = await lockReceipt(tx, receiptId);
    if (row.voidedAt) throw new SettingsError("無効の領収書は送付済みにできません");
    const delivery = await tx.receiptDelivery.findUnique({ where: { receiptId } });
    if (delivery?.sentAt) return;
    await assertNoDocumentMailSchedule(tx, { receiptId });
    if (delivery?.status === "processing" || delivery?.status === "uncertain") {
      throw new SettingsError("領収書の送付結果を確かめてください");
    }
    const data = { status: "succeeded" as const, sentAt: new Date(), sentTo: null };
    await tx.receiptDelivery.upsert({
      where: { receiptId },
      update: data,
      create: { receiptId, ...data },
    });
    await appendAuditLog(tx, {
      actor,
      entity: "receipt",
      entityId: receiptId,
      action: "receipt.delivered",
      after: data,
    });
  });
}

export async function resolveReceiptMail(
  db: Db,
  receiptId: string,
  key: string,
  delivered: boolean,
  { actor }: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    await lockReceipt(tx, receiptId);
    const row = await tx.receiptDelivery.findUnique({ where: { receiptId } });
    if (!canResolveReceiptMail(row) || row?.attemptKey !== key)
      throw new SettingsError("送付の状態を読み込み直してください");
    const data = delivered
      ? { status: "succeeded" as const, sentAt: new Date() }
      : { status: row?.sentAt ? ("succeeded" as const) : ("failed" as const) };
    if (delivered) {
      const tracked = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key)
        ? await finishCustomerDelivery(tx, { receiptId }, key, null, { actor })
        : false;
      if (!tracked) await recordOtherDelivery(tx, { receiptId }, { actor });
    }
    await tx.receiptDelivery.update({ where: { receiptId }, data });
    await appendAuditLog(tx, {
      actor,
      entity: "receipt",
      entityId: receiptId,
      action: "receipt.mail.resolve",
      after: data,
    });
  });
}
