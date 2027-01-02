// Requires features: customers
import type { ActorOptions } from "./actor-types";
import { appendAuditLog, type Db } from "./audit";
import { customerActor } from "./customers";
import { todayInJapan } from "./dates";
import { queueNotification } from "./notifications";
import { runInTransaction } from "./transaction";

export async function queueCustomerTasksDue(db: Db, now: Date) {
  const hour = (now.getUTCHours() + 9) % 24;
  if (hour < 8 || hour >= 12) return;
  const today = todayInJapan(now);
  const rows = await db.$queryRaw<{ recipientId: string; due: number; overdue: number }[]>`
 SELECT u.id AS "recipientId", count(*) FILTER (WHERE t.due_on=${today}::date)::int AS due,
 count(*) FILTER (WHERE t.due_on<${today}::date)::int AS overdue
 FROM customer_task t JOIN customer c ON c.id=t.customer_id
 JOIN app_user u ON u.id=t.assignee_id LEFT JOIN employee e ON e.id=u.employee_id
 LEFT JOIN deal d ON d.id=t.deal_id
 WHERE (SELECT customers_enabled FROM company ORDER BY created_at LIMIT 1)
 AND c.deleted_at IS NULL AND c.erased_at IS NULL AND t.deleted_at IS NULL AND t.done_at IS NULL
 AND d.deleted_at IS NULL AND t.due_on<=${today}::date
 AND u.is_active AND u.customer_mail AND (e.left_on IS NULL OR e.left_on>=${today}::date)
 AND (u.role='owner' OR (u.role IN ('employee','accountant') AND u.customer_access))
 GROUP BY u.id HAVING bool_or(t.due_on=${today}::date)`;
  for (const { recipientId, due, overdue } of rows) {
    await queueNotification(db, {
      recipientId,
      kind: "customer_tasks_due",
      eventKey: "customer_tasks:" + today,
      detail: due + " 件" + (overdue ? "（期限超過 " + overdue + " 件）" : ""),
    });
  }
}
export function setCustomerMail(db: Db, enabled: boolean, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    const where = { id: user.id, customerMail: !enabled };
    const changed = await tx.user.updateMany({ where, data: { customerMail: enabled } });
    if (changed.count)
      await appendAuditLog(tx, {
        actor: options.actor,
        entity: "user",
        entityId: user.id,
        action: "user.customer_mail",
        after: { customerMail: enabled },
      });
  });
}
