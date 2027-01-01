import type { ExpenseReportActor as Actor } from "./expense-reports";
import { APPROVAL_SKIPPED_LABEL, resolveRequestApproval } from "./expense-approver";
import { expenseReportHistory } from "./expense-report-history";
import { SettingsError } from "./errors";
import { appendAuditLog, toAuditJson } from "./audit";
import { queueNotification } from "./notifications";
import { lockSettings, type Tx } from "./transaction";
import { requiredText } from "./schema-fields";
import { todayInJapan, toDbDate } from "./dates";
import type { Prisma } from "./prisma";

type Entity = "attendance_correction" | "leave_request";
type ReviewRow = {
  id: string;
  requestedBy: string;
  approverId: string | null;
  status: string;
  revision: number;
  history: Prisma.JsonValue;
};
export interface ReviewInput {
  id: string;
  expectedRevision: number;
  actor: Actor;
}

export async function startReview(tx: Tx, actor: Actor, reason: string | null, action = "申請") {
  await lockSettings(tx, "users");
  const { approverId } = await resolveRequestApproval(tx, actor.id);
  const approvalSkipped = approverId === null;
  const status: "approved" | "pending" = approvalSkipped ? "approved" : "pending";
  const history = [
    {
      action,
      at: new Date().toISOString(),
      by: actor.email,
      reason: approvalSkipped ? APPROVAL_SKIPPED_LABEL : (reason ?? ""),
    },
  ];

  return { requestedBy: actor.id, approverId, approvalSkipped, status, history };
}

export async function recordReview(
  tx: Tx,
  entity: Entity,
  actor: Actor,
  row: ReviewRow & { reason: string | null; approvalSkipped: boolean },
) {
  const { approverId } = row;
  if (approverId) {
    await queueNotification(tx, {
      kind: `${entity}_requested`,
      recipientId: approverId,
      resourceId: row.id,
      eventKey: `${row.id}:${row.revision}`,
    });
  }
  await appendAuditLog(tx, {
    actor: actor.email,
    entity,
    entityId: row.id,
    action: `${entity}.request`,
    after: row,
    reason: row.approvalSkipped ? APPROVAL_SKIPPED_LABEL : row.reason,
  });
}

export async function finishReview<T extends ReviewRow>(
  tx: Tx,
  entity: Entity,
  input: ReviewInput,
  row: T,
  status: "approved" | "returned" | "withdrawn",
  comment: string | undefined,
  apply: () => Promise<void>,
  update: (data: {
    status: typeof status;
    revision: { increment: number };
    history: Prisma.InputJsonValue;
  }) => Promise<T>,
) {
  const { actor, expectedRevision, id } = input;
  const withdrawing = status === "withdrawn";
  if (
    withdrawing
      ? row.requestedBy !== actor.id
      : row.approverId !== actor.id || row.requestedBy === actor.id
  )
    throw new SettingsError("この申請を扱う権限がありません");
  if (row.status !== "pending" || row.revision !== expectedRevision)
    throw new SettingsError(
      (entity === "attendance_correction" ? "勤務" : "申請") +
        "が変わりました。画面を読み込み直してください",
    );
  const reason = status === "returned" ? requiredText("差戻しの理由", 500).parse(comment) : null;
  const action = { approved: "承認", returned: "差戻し", withdrawn: "取下げ" }[status];
  const history = [
    ...expenseReportHistory(row.history),
    {
      action,
      by: actor.email,
      at: new Date().toISOString(),
      ...(reason ? { reason } : {}),
    },
  ];

  if (status === "approved") await apply();
  const updated = await update({
    status,
    revision: { increment: 1 },
    history: toAuditJson(history),
  });
  await tx.notification.updateMany({
    where: { kind: `${entity}_requested`, resourceId: id, status: "pending" },
    data: { status: "skipped" },
  });
  if (!withdrawing) {
    await queueNotification(tx, {
      kind: status === "approved" ? `${entity}_approved` : `${entity}_returned`,
      recipientId: row.requestedBy,
      resourceId: id,
      eventKey: `${id}:${updated.revision}`,
    });
  }
  await appendAuditLog(tx, {
    actor: actor.email,
    entity,
    entityId: id,
    action: `${entity}.${status}`,
    before: { status: row.status, revision: row.revision },
    after: { status, revision: updated.revision },
    reason,
  });

  return updated;
}

export function pendingReview(userId: string) {
  return {
    approverId: userId,
    status: "pending" as const,
    approver: {
      isActive: true,
      role: { not: "viewer" as const },
      OR: [
        { employee: null },
        { employee: { leftOn: null } },
        { employee: { leftOn: { gte: toDbDate(todayInJapan()) } } },
      ],
    },
  };
}
