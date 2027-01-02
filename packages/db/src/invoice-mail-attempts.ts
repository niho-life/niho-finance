import { queueChatEvent } from "./chat";
import { appendAuditLog, type Db } from "./audit";
import { canReserveScheduledDelivery } from "./document-mail-schedules";
import { matchDocumentMailAttachments } from "./document-mail-attachments";
import { SettingsError } from "./errors";
import { needsInvoiceCardLink } from "./invoice-card-links";
import { lockInvoice, recordInvoiceSending } from "./invoices";
import type { ActorOptions } from "./journal";
import type { Invoice, InvoiceMailAttemptError } from "./prisma";
import { runInTransaction, type Tx } from "./transaction";

export type InvoiceMailReservation =
  "reserved" | "already_sent" | "processing" | "uncertain" | "unavailable";

export type InvoiceMailFailure =
  | {
      status: "failed";
      error: Extract<InvoiceMailAttemptError, "before_smtp" | "smtp_rejected" | "test_transport">;
    }
  | {
      status: "uncertain";
      error: Extract<InvoiceMailAttemptError, "smtp_unknown" | "record_failed">;
    };

type AttemptFields = Pick<
  Invoice,
  "mailAttemptKey" | "mailAttemptStatus" | "mailAttemptStartedAt" | "mailAttemptError"
>;

function attemptFields(row: AttemptFields) {
  return {
    key: row.mailAttemptKey,
    status: row.mailAttemptStatus,
    startedAt: row.mailAttemptStartedAt,
    error: row.mailAttemptError,
  };
}

async function updateAttempt(
  tx: Tx,
  row: Invoice,
  data: Partial<AttemptFields>,
  { actor }: ActorOptions,
) {
  const updated = await tx.invoice.update({ where: { id: row.id }, data });
  await appendAuditLog(tx, {
    actor,
    action: "invoice.mail_attempt",
    entity: "invoice",
    entityId: row.id,
    before: attemptFields(row),
    after: attemptFields(updated),
  });
}

/** An interrupted worker keeps the reservation. An operator can investigate it the next day. */
export function canResolveInvoiceMailAttempt(
  row: Pick<Invoice, "mailAttemptStatus" | "mailAttemptStartedAt">,
  now = Date.now(),
): boolean {
  return (
    row.mailAttemptStatus === "uncertain" ||
    (row.mailAttemptStatus === "processing" &&
      row.mailAttemptStartedAt !== null &&
      now - row.mailAttemptStartedAt.getTime() >= 24 * 60 * 60 * 1000)
  );
}

/** A new send from detail is tied to the last sending displayed at review time. */
export function reserveInvoiceMail(
  db: Db,
  id: string,
  input: {
    key: string;
    pdfDocumentId: string | null;
    attachmentIds?: string[];
    scheduleId?: string;
    review: { mode: "unsent" } | { mode: "detail"; sentAt: string | null };
  },
  options: ActorOptions,
): Promise<InvoiceMailReservation> {
  return runInTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, id);
    if (row.mailAttemptStatus === "processing") {
      return canResolveInvoiceMailAttempt(row) ? "uncertain" : "processing";
    }
    if (row.mailAttemptStatus === "uncertain") return "uncertain";
    if (row.mailAttemptStatus === "succeeded" && row.mailAttemptKey === input.key)
      return "already_sent";
    if (input.review.mode === "unsent" && row.sentAt) return "already_sent";
    if (
      input.review.mode === "detail" &&
      (row.sentAt?.toISOString() ?? null) !== input.review.sentAt
    ) {
      return "already_sent";
    }
    if (
      row.status === "draft" ||
      row.status === "void" ||
      (input.review.mode === "unsent" &&
        row.status !== "issued" &&
        !(input.scheduleId && row.status === "paid")) ||
      (row.pdfDocumentId !== input.pdfDocumentId &&
        !(input.scheduleId && input.pdfDocumentId === null))
    )
      return "unavailable";
    if (
      row.paymentMethods.includes("card") &&
      needsInvoiceCardLink(row, await tx.invoiceCardLink.findUnique({ where: { invoiceId: id } }))
    )
      return "unavailable";
    if (!(await canReserveScheduledDelivery(tx, { invoiceId: id }, input.scheduleId)))
      return "unavailable";
    if (
      input.attachmentIds &&
      !(await matchDocumentMailAttachments(tx, { invoiceId: id }, input.attachmentIds))
    )
      return "unavailable";
    await updateAttempt(
      tx,
      row,
      {
        mailAttemptKey: input.key,
        mailAttemptStartedAt: new Date(),
        mailAttemptStatus: "processing",
        mailAttemptError: null,
      },
      options,
    );
    return "reserved";
  });
}

export function finishInvoiceMail(
  db: Db,
  id: string,
  key: string,
  result:
    | InvoiceMailFailure
    | {
        status: "succeeded";
        sentTo: string;
        subject: string;
        cc?: string[];
        attachments?: string[];
      },
  options: ActorOptions,
): Promise<"recorded" | "already_sent" | "uncertain"> {
  return runInTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, id);
    if (row.mailAttemptKey !== key) return "uncertain";
    if (row.mailAttemptStatus === "succeeded") return "already_sent";
    if (row.mailAttemptStatus !== "processing") return "uncertain";
    if (result.status === "succeeded") {
      await recordInvoiceSending(
        tx,
        row,
        {
          sentTo: result.sentTo,
          mailSubject: result.subject,
          cc: result.cc,
          attachments: result.attachments,
        },
        { ...options, completeMailAttempt: true },
      );
    } else {
      await queueChatEvent(tx, "failure", "mail:" + key);
      await updateAttempt(
        tx,
        row,
        {
          mailAttemptStatus: result.status,
          mailAttemptError: result.error,
        },
        options,
      );
    }
    return "recorded";
  });
}

/** Resolve only the specific attempt the operator verified externally. */
export function resolveInvoiceMailAttempt(
  db: Db,
  id: string,
  key: string,
  outcome: { sent: false } | { sent: true; sentTo: string | null },
  options: ActorOptions,
): Promise<void> {
  return runInTransaction(db, async (tx) => {
    const row = await lockInvoice(tx, id);
    if (row.mailAttemptKey !== key || !canResolveInvoiceMailAttempt(row)) {
      throw new SettingsError("送付の状態が変わりました。画面を読み込み直してください");
    }
    if (outcome.sent) {
      await recordInvoiceSending(
        tx,
        row,
        {
          sentTo: outcome.sentTo,
          mailSubject: null,
        },
        { ...options, completeMailAttempt: true },
      );
    } else {
      await updateAttempt(
        tx,
        row,
        {
          mailAttemptStatus: "failed",
          mailAttemptError: "verified_unsent",
        },
        options,
      );
    }
  });
}
