import type { NotificationKind, NotificationStatus } from "./prisma";
import { appendAuditLog, type Db } from "./audit";
import { queueChatEvent } from "./chat";
import { todayInJapan } from "./dates";
import { newId } from "./ids";
import { lockSettings, runInTransaction } from "./transaction";

export const PAYMENT_REQUEST_NOTIFICATION_PREFIX = "payment_request:";

const MAX_ATTEMPTS = 3;
const RETRY_DELAY = 5 * 60_000;
const UNCONFIRMED_AFTER = 20 * 60_000;

interface NotificationEvent {
  recipientId: string;
  kind: NotificationKind;
  eventKey: string;
  resourceId?: string;
  detail?: string;
}

export async function queueNotification(db: Db, event: NotificationEvent): Promise<void> {
  const approval = [
    "approval_requested",
    "document_approval_requested",
    "attendance_correction_requested",
    "leave_request_requested",
    "preapproval_requested",
    "workflow_requested",
  ].includes(event.kind);
  await runInTransaction(db, async (tx) => {
    const id = newId();
    const created = await tx.notification.createMany({
      data: { id, ...event },
      skipDuplicates: true,
    });
    if (
      created.count &&
      approval &&
      !event.eventKey.startsWith("expense_reminder:") &&
      !event.eventKey.startsWith("workflow_reminder:")
    ) {
      await queueChatEvent(tx, "approval", id);
    }
  });
}

async function auditDelivery(
  db: Db,
  id: string,
  outcome: NotificationStatus,
  count: number,
  recipientId: string,
): Promise<void> {
  await appendAuditLog(db, {
    actor: "system",
    action: `notification.${outcome}`,
    entity: "notification",
    entityId: id,
    after: { count, recipientId },
  });
}

/** Claims the oldest eligible recipient/kind, then all ready events in that group. */
export function claimNotificationDelivery(db: Db, now: Date) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "notifications");
    const pending = { status: "pending" as const, nextAttemptAt: { lte: now } };
    const skipped = await tx.notification.updateManyAndReturn({
      where: { status: "pending", recipient: { isActive: false } },
      data: { status: "skipped" },
      select: { id: true, recipientId: true },
    });
    const skippedByRecipient = new Map<string, { id: string; count: number }>();
    for (const row of skipped) {
      const group = skippedByRecipient.get(row.recipientId);
      if (group) group.count += 1;
      else skippedByRecipient.set(row.recipientId, { id: row.id, count: 1 });
    }
    for (const [recipientId, { id, count }] of skippedByRecipient) {
      await appendAuditLog(tx, {
        actor: "system",
        action: "notification.skipped",
        entity: "notification",
        entityId: id,
        after: { recipientId, count },
        reason: "利用者が無効",
      });
    }
    const today = todayInJapan(now);
    await tx.$executeRaw`
      UPDATE notification n SET status='skipped' FROM app_user u
      WHERE n.recipient_id=u.id AND n.status='pending' AND n.kind='customer_tasks_due'
      AND (n.event_key < ${"customer_tasks:" + today} OR NOT u.customer_mail
        OR NOT (u.role='owner' OR (u.role IN ('employee','accountant') AND u.customer_access))
        OR EXISTS (SELECT 1 FROM employee e WHERE e.id=u.employee_id AND e.left_on < ${today}::date)
        OR NOT (SELECT customers_enabled FROM company ORDER BY created_at LIMIT 1))`;
    const first = await tx.notification.findFirst({
      where: {
        ...pending,
        recipient: { isActive: true, notifications: { none: { status: "sending" } } },
      },
      orderBy: [{ nextAttemptAt: "asc" }, { id: "asc" }],
    });
    if (!first) return null;
    const { recipientId, kind } = first;
    const paymentRequest = first.eventKey.startsWith(PAYMENT_REQUEST_NOTIFICATION_PREFIX);
    const prefix = { startsWith: PAYMENT_REQUEST_NOTIFICATION_PREFIX };
    const eventKey = paymentRequest ? prefix : { not: prefix };
    const deliveryId = newId();
    const result = await tx.notification.updateManyAndReturn({
      where: { ...pending, recipientId, kind, eventKey },
      data: { status: "sending", deliveryId, claimedAt: now, attempts: { increment: 1 } },
      select: { resourceId: true, detail: true },
    });
    return {
      id: deliveryId,
      recipientId,
      kind,
      paymentRequest,
      resourceIds: result.map(({ resourceId }) => resourceId),
      details: result.flatMap(({ detail }) => (detail ? [detail] : [])),
    };
  });
}

export async function finishNotificationDelivery(
  db: Db,
  id: string,
  now: Date,
  outcome: "sent" | "retry" | "uncertain" | "skipped",
): Promise<void> {
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "notifications");
    const where = { deliveryId: id, status: "sending" as const };
    const rows = await tx.notification.findMany({ where });
    const first = rows[0];
    if (!first) return;
    if (outcome === "retry" || outcome === "uncertain") {
      await queueChatEvent(tx, "failure", "mail:" + id);
    }
    const nextAttemptAt = new Date(now.getTime() + RETRY_DELAY);
    if (outcome === "retry") {
      const retry = await tx.notification.updateMany({
        where: { ...where, attempts: { lt: MAX_ATTEMPTS } },
        data: { status: "pending", nextAttemptAt, deliveryId: null, claimedAt: null },
      });
      if (retry.count > 0) await auditDelivery(tx, id, "pending", retry.count, first.recipientId);
    }
    const status = outcome === "retry" ? "failed" : outcome;
    const result = await tx.notification.updateMany({ where, data: { status } });
    if (result.count > 0) await auditDelivery(tx, id, status, result.count, first.recipientId);
  });
}

export async function expireUnconfirmedNotifications(db: Db, now: Date): Promise<void> {
  const batches = await db.notification.findMany({
    where: { status: "sending", claimedAt: { lt: new Date(now.getTime() - UNCONFIRMED_AFTER) } },
    distinct: ["deliveryId"],
    select: { deliveryId: true },
  });
  for (const { deliveryId } of batches) {
    if (deliveryId) await finishNotificationDelivery(db, deliveryId, now, "uncertain");
  }
}

export function countNotificationFailures(db: Db): Promise<number> {
  return db.notification.count({ where: { status: { in: ["failed", "uncertain"] } } });
}
