import { queueChatEvent } from "./chat";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { matchDocumentMailAttachments, type DocumentMailTarget } from "./document-mail-attachments";
import { SettingsError } from "./errors";
import { lockInvoice } from "./invoices";
import type { ActorOptions } from "./journal";
import type { DocumentMailSchedule } from "./prisma";
import { lockReceipt } from "./receipts";
import type { invoiceMailSchema } from "./schemas/invoicing";
import { runInTransaction, type Tx } from "./transaction";

const HALF_HOUR = 30 * 60 * 1000;
const MAX_ADVANCE = 30 * 24 * 60 * 60 * 1000;
const STALLED = 20 * 60 * 1000;

const snapshotMail = z.object({
  to: z.array(z.string()).min(1).max(5),
  cc: z.array(z.string()).max(5).optional(),
  subject: z.string(),
  text: z.string(),
});
const snapshotFiles = z
  .array(
    z.object({
      filename: z.string(),
      document: z.object({ mime: z.string(), storageKey: z.string() }),
    }),
  )
  .max(5);

interface ScheduleInput {
  target: DocumentMailTarget;
  timestamp: Date;
  review: {
    pdfDocumentId: string | null;
    attachmentIds: string[];
    scheduleId?: string;
  };
  mail: z.output<typeof invoiceMailSchema>;
}

async function lockedDocument(tx: Tx, target: DocumentMailTarget, allowPaid = false) {
  if ("invoiceId" in target) {
    const invoice = await lockInvoice(tx, target.invoiceId);
    return {
      id: invoice.id,
      kind: "invoice" as const,
      pdfDocumentId: invoice.pdfDocumentId,
      available:
        (invoice.status === "issued" || (allowPaid && invoice.status === "paid")) &&
        !invoice.sentAt &&
        invoice.mailAttemptStatus !== "processing" &&
        invoice.mailAttemptStatus !== "uncertain",
    };
  }
  const { row } = await lockReceipt(tx, target.receiptId);
  const delivery = await tx.receiptDelivery.findUnique({ where: { receiptId: row.id } });
  return {
    id: row.id,
    kind: "receipt" as const,
    pdfDocumentId: row.pdfDocumentId,
    available:
      !row.voidedAt &&
      !delivery?.sentAt &&
      delivery?.status !== "processing" &&
      delivery?.status !== "uncertain",
  };
}

export async function activeDocumentMailSchedule(db: Db, target: DocumentMailTarget) {
  return db.documentMailSchedule.findFirst({
    where: { ...target, status: { in: ["pending", "processing"] } },
  });
}

export async function assertNoDocumentMailSchedule(db: Db, target: DocumentMailTarget) {
  if (await activeDocumentMailSchedule(db, target)) {
    throw new SettingsError("先に書類の送付予約を取り消してください");
  }
}

export async function canReserveScheduledDelivery(
  db: Db,
  target: DocumentMailTarget,
  scheduleId?: string,
) {
  const active = await activeDocumentMailSchedule(db, target);
  return scheduleId ? active?.id === scheduleId && active.status === "processing" : !active;
}

export function readDocumentMailSchedule(row: DocumentMailSchedule) {
  return { ...row, mail: snapshotMail.parse(row.mail), files: snapshotFiles.parse(row.files) };
}

export async function scheduleDocumentMail(
  db: Db,
  entries: ScheduleInput[],
  options: ActorOptions & { now?: Date },
) {
  const now = options.now ?? new Date();
  for (const { timestamp } of entries) {
    const time = timestamp.getTime();
    if (
      !Number.isFinite(time) ||
      time % HALF_HOUR ||
      time <= now.getTime() ||
      time > now.getTime() + MAX_ADVANCE
    ) {
      throw new SettingsError("30 日先までの 30 分刻みの日時を選んでください", {
        field: "scheduledAt",
      });
    }
  }
  const ordered = [...entries].sort((a, b) =>
    JSON.stringify(a.target).localeCompare(JSON.stringify(b.target)),
  );
  return runInTransaction(db, async (tx) => {
    for (const { target, timestamp, review, mail } of ordered) {
      const document = await lockedDocument(tx, target, Boolean(review.scheduleId));
      if (!document.available || document.pdfDocumentId !== review.pdfDocumentId) {
        throw new SettingsError("書類の状態が変わりました。送付内容を確認し直してください");
      }
      const active = await activeDocumentMailSchedule(tx, target);
      if (active && (active.status !== "pending" || active.id !== review.scheduleId)) {
        throw new SettingsError("書類に送付予約があります。予約を開き直してください");
      }
      const files = await matchDocumentMailAttachments(tx, target, review.attachmentIds);
      if (!files) throw new SettingsError("添付が変わりました。送付内容を確認し直してください");
      const data = {
        scheduledAt: timestamp,
        heldAt: null,
        scheduledBy: options.actor,
        pdfDocumentId: review.pdfDocumentId,
        mail: toAuditJson(mail),
        files: toAuditJson(snapshotFiles.parse(files)),
      };
      // A claim may start while this document's schedule is re-opened. Only a pending row may change.
      if (active) {
        const result = await tx.documentMailSchedule.updateMany({
          where: { id: active.id, status: "pending" },
          data,
        });
        if (result.count !== 1) throw new SettingsError("書類の送付が始まりました");
      } else {
        await tx.documentMailSchedule.create({ data: { id: randomUUID(), ...target, ...data } });
      }
      await appendAuditLog(tx, {
        actor: options.actor,
        entity: document.kind,
        entityId: document.id,
        action: active ? "document.mail.reschedule" : "document.mail.schedule",
        before: active
          ? { scheduledAt: active.scheduledAt, scheduledBy: active.scheduledBy }
          : null,
        after: { scheduledAt: timestamp, heldAt: null, scheduledBy: options.actor },
      });
    }
  });
}

export async function cancelDocumentMailSchedule(
  db: Db,
  target: DocumentMailTarget,
  id: string,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const document = await lockedDocument(tx, target);
    const result = await tx.documentMailSchedule.updateMany({
      where: { id, ...target, status: { in: ["pending", "failed"] } },
      data: { status: "canceled", finishedAt: new Date() },
    });
    if (!result.count)
      throw new SettingsError("予約の状態が変わりました。詳細を開き直してください");
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: document.kind,
      entityId: document.id,
      action: "document.mail.cancel",
      after: { schedule: id },
    });
  });
}

export async function holdScheduledDocumentMail(db: Db, now: Date, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const held = await tx.documentMailSchedule.updateManyAndReturn({
      where: { status: "pending", scheduledAt: { lte: now }, heldAt: null },
      data: { heldAt: now },
      select: { id: true, invoiceId: true, receiptId: true },
    });
    for (const row of held) {
      await appendAuditLog(tx, {
        actor: options.actor,
        entity: row.invoiceId ? "invoice" : "receipt",
        entityId: row.invoiceId ?? row.receiptId!,
        action: "document.mail.hold",
        after: { schedule: row.id, heldAt: now },
      });
    }
    return held.length;
  });
}

export async function claimScheduledDocumentMail(db: Db, now: Date, jobStartedAt = now) {
  return runInTransaction(db, async (tx) => {
    const claimed = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "document_mail_schedule"
      WHERE "status" = 'pending' AND "held_at" IS NULL AND "scheduled_at" <= ${now}
      AND ("started_at" IS NULL OR "started_at" < ${jobStartedAt})
      ORDER BY "scheduled_at", "id" LIMIT 1 FOR UPDATE SKIP LOCKED
    `;
    const row = claimed[0];
    if (!row) return null;
    return tx.documentMailSchedule.update({
      where: { id: row.id },
      data: { status: "processing", startedAt: now },
    });
  });
}

export async function finishScheduledDocumentMail(
  db: Db,
  row: DocumentMailSchedule,
  result: { sent: boolean; failure?: string },
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const at = new Date();
    const status = result.sent
      ? "sent"
      : result.failure === "card_link" || result.failure === "mail_sender"
        ? "pending"
        : "failed";
    const failure = result.failure ?? null;
    const updated = await tx.documentMailSchedule.updateMany({
      where: { id: row.id, status: "processing" },
      data: { status, finishedAt: status === "pending" ? null : at, failure },
    });
    if (!result.sent && failure !== "mail_sender")
      await queueChatEvent(tx, "failure", "mail:" + row.id);
    if (!updated.count) return;
    await appendAuditLog(tx, {
      actor: options.actor,
      entity: row.invoiceId ? "invoice" : "receipt",
      entityId: row.invoiceId ?? row.receiptId!,
      action: "document.mail.finish_schedule",
      after: { schedule: row.id, scheduledBy: row.scheduledBy, finishedAt: at, status, failure },
    });
  });
}

export async function closeStalledDocumentMail(db: Db, now: Date, options: ActorOptions) {
  const stalled = await db.documentMailSchedule.findMany({
    where: { status: "processing", startedAt: { lt: new Date(now.getTime() - STALLED) } },
    include: {
      invoice: { select: { mailAttemptKey: true, mailAttemptStatus: true, sentAt: true } },
      receipt: {
        select: { delivery: { select: { attemptKey: true, status: true, sentAt: true } } },
      },
    },
    take: 100,
  });
  for (const row of stalled) {
    const sent =
      ((row.invoice?.mailAttemptKey === row.id ||
        (row.failure === "mail_sender" && Boolean(row.invoice?.sentAt))) &&
        row.invoice?.mailAttemptStatus === "succeeded") ||
      ((row.receipt?.delivery?.attemptKey === row.id ||
        (row.failure === "mail_sender" && Boolean(row.receipt?.delivery?.sentAt))) &&
        row.receipt?.delivery?.status === "succeeded");
    await finishScheduledDocumentMail(
      db,
      row,
      sent ? { sent } : { sent, failure: "check_delivery" },
      options,
    );
  }
  return stalled.length;
}

export async function documentMailScheduleSummary(db: Db, target: DocumentMailTarget) {
  const row = await db.documentMailSchedule.findFirst({
    where: target,
    select: { id: true, status: true, scheduledAt: true, heldAt: true, failure: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!row || row.status === "sent" || row.status === "canceled") return null;
  return {
    id: row.id,
    scheduledAt: row.scheduledAt,
    heldAt: row.heldAt,
    status: row.status,
    pageFailure: row.failure === "invoice_page",
  };
}
