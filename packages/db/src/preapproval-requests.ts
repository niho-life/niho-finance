import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { getPreapprovalSettings } from "./preapproval-settings";
import { auditPersonalDataAccess, personalDataCipher } from "./crypto";
import { toDbDate } from "./dates";
import { SettingsError } from "./errors";
import { APPROVAL_SKIPPED_LABEL, resolveRequestApproval } from "./expense-approver";
import { expenseReportHistory, type ExpenseReportActor } from "./expense-reports";
import { newId } from "./ids";
import { queueNotification } from "./notifications";
import type { PreapprovalStatus, Prisma } from "./prisma";
import { idField, optionalText, positiveYen, requiredDate, requiredText } from "./schemas/fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

export const PREAPPROVAL_LABELS: Record<PreapprovalStatus, string> = {
  draft: "下書き",
  pending: "承認待ち",
  approved: "承認済み",
  returned: "差戻し",
  rejected: "却下",
};

const inputSchema = z.object({
  title: requiredText("件名", 80),
  purpose: requiredText("目的", 500),
  plannedOn: requiredDate("予定日"),
  estimatedAmount: positiveYen("概算額").refine(
    (amount) => amount <= 999_999_999n,
    "概算額は 999,999,999 円までです",
  ),
  method: z.enum(["reimbursement", "invoice"]),
  memo: optionalText("メモ"),
});

const actions = z.enum(["submit", "withdraw", "approve", "return", "reject"]);
const historyLabels = {
  submit: "申請",
  withdraw: "申請を取り下げ",
  approve: "承認",
  return: "差戻し",
  reject: "却下",
};
const notices = {
  submit: "preapproval_requested",
  approve: "preapproval_approved",
  return: "preapproval_returned",
  reject: "preapproval_rejected",
  withdraw: null,
} as const;
const rejectedChange = () => new SettingsError("この申請は操作できません");

export const PREAPPROVAL_ATTACHMENT_LIMIT = 3_000_000;
const attachmentMime = z.enum(["application/pdf", "image/png", "image/jpeg"]);
type Attachment = { bytes: Uint8Array; name: string; mime: z.infer<typeof attachmentMime> };

function editable(status: PreapprovalStatus) {
  return status === "draft" || status === "returned";
}

function visible(actor: ExpenseReportActor): Prisma.PreapprovalRequestWhereInput {
  if (actor.role === "viewer") return { id: { in: [] } };
  if (actor.role === "owner" || actor.role === "accountant") return {};
  return {
    OR: [
      { claimantId: actor.id },
      { approverId: actor.id, status: { not: "draft" } },
      { expenseReports: { some: { approverId: actor.id, status: { not: "draft" } } } },
      { paymentRequests: { some: { approverId: actor.id, status: { not: "draft" } } } },
    ],
  };
}

export async function listPreapprovalRequests(db: Db, userId: string) {
  return db.preapprovalRequest.findMany({
    where: { OR: [{ claimantId: userId }, { approverId: userId, status: "pending" }] },
    include: { claimant: { select: { name: true } } },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: 200,
  });
}

export function getPreapprovalRequest(db: Db, id: string, actor: ExpenseReportActor) {
  return db.preapprovalRequest.findFirst({
    where: { AND: [{ id }, visible(actor)] },
    include: {
      claimant: { select: { name: true } },
      approver: { select: { name: true } },
      attachment: { select: { name: true } },
    },
  });
}

async function lockRequest(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM preapproval_request WHERE id = ${id} FOR UPDATE`;
  const row = await tx.preapprovalRequest.findUnique({ where: { id } });
  if (!row) throw rejectedChange();
  return row;
}

export function savePreapprovalRequest(
  db: Db,
  id: string | null,
  input: unknown,
  actor: ExpenseReportActor,
  attachment?: Attachment,
  expectedRevision?: number,
) {
  const parsed = inputSchema.parse(input);
  if (actor.role === "viewer") throw rejectedChange();
  return runInTransaction(db, async (tx) => {
    const before = id ? await lockRequest(tx, idField("事前申請").parse(id)) : null;
    if (
      before &&
      (before.claimantId !== actor.id ||
        !editable(before.status) ||
        before.revision !== expectedRevision)
    )
      throw rejectedChange();
    if (!before) {
      await lockSettings(tx, "company");
      if (!(await getPreapprovalSettings(tx)).enabled) {
        throw new SettingsError("事前申請は設定で有効にしてください");
      }
    }
    const data = { ...parsed, plannedOn: toDbDate(parsed.plannedOn) };
    const row = before
      ? await tx.preapprovalRequest.update({
          where: { id: before.id },
          data: { ...data, revision: { increment: 1 } },
        })
      : await tx.preapprovalRequest.create({
          data: { ...data, id: newId(), claimantId: actor.id, history: [] },
        });
    if (attachment) {
      const { bytes } = attachment;
      if (!bytes.length || bytes.length > PREAPPROVAL_ATTACHMENT_LIMIT) {
        throw new SettingsError("添付は 3 MB 以下の画像または PDF を選んでください");
      }
      const name = requiredText("添付の名前", 255).parse(attachment.name);
      const mime = attachmentMime.parse(attachment.mime);
      const encrypted = personalDataCipher().encrypt(Buffer.from(bytes).toString("base64"), {
        id: row.id,
        field: "preapproval_attachment",
      });
      const file = { name, mime, encrypted };
      await tx.preapprovalAttachment.upsert({
        where: { requestId: row.id },
        create: { requestId: row.id, ...file },
        update: file,
      });
    }
    await appendAuditLog(tx, {
      actor: actor.email,
      action: before ? "preapproval.update" : "preapproval.create",
      entity: "preapproval_request",
      entityId: row.id,
      before,
      after: { ...row, attachmentUpdated: Boolean(attachment) },
    });
    return { id: row.id, revision: row.revision };
  });
}

export async function loadPreapprovalAttachment(db: Db, id: string, actor: ExpenseReportActor) {
  const file = await db.preapprovalAttachment.findFirst({
    where: { requestId: id, request: visible(actor) },
  });
  if (!file) return null;
  const target = { id, field: "preapproval_attachment" as const };
  const bytes = Buffer.from(personalDataCipher().decrypt(file.encrypted, target), "base64");
  await auditPersonalDataAccess(db, actor.email, "export", target);
  return { bytes, mime: file.mime, name: file.name };
}

export function transitionPreapproval(
  db: Db,
  id: string,
  command: unknown,
  comment: unknown,
  actor: ExpenseReportActor,
  expectedRevision: number,
) {
  const action = actions.parse(command);
  const reason =
    action === "return" || action === "reject" ? requiredText("理由", 500).parse(comment) : null;
  if (actor.role === "viewer") throw rejectedChange();
  return runInTransaction(db, async (tx) => {
    const row = await lockRequest(tx, id);
    if (row.revision !== expectedRevision) throw new SettingsError("画面を読み込み直してください");
    const requester = row.claimantId === actor.id;
    const approver = !requester && row.approverId === actor.id;
    const reviewing = action === "approve" || action === "return" || action === "reject";
    if (
      (action === "submit" && (!requester || !editable(row.status))) ||
      (action === "withdraw" && (!requester || row.status !== "pending")) ||
      (reviewing && (!approver || row.status !== "pending"))
    )
      throw rejectedChange();

    let status: PreapprovalStatus;
    let approverId = row.approverId;
    let approvalSkipped = false;
    const revision = row.revision + 1;
    if (action === "submit") {
      await lockSettings(tx, "users");
      const approval = await resolveRequestApproval(tx, actor.id);
      approverId = approval.approverId;
      approvalSkipped = approval.kind === "skipped";
      status = approvalSkipped ? "approved" : "pending";
    } else if (action === "withdraw") {
      status = "draft";
      approverId = null;
    } else {
      status = action === "approve" ? "approved" : action === "return" ? "returned" : "rejected";
    }
    const histories = [
      ...expenseReportHistory(row.history),
      {
        action: historyLabels[action],
        at: new Date().toISOString(),
        by: actor.email,
        ...(approvalSkipped ? { reason: APPROVAL_SKIPPED_LABEL } : reason ? { reason } : {}),
      },
    ];
    await tx.preapprovalRequest.update({
      where: { id },
      data: { status, approverId, approvalSkipped, revision, history: toAuditJson(histories) },
    });
    if (row.status === "pending") {
      await tx.notification.updateMany({
        where: { kind: "preapproval_requested", resourceId: id, status: "pending" },
        data: { status: "skipped" },
      });
    }
    const kind = notices[action];
    const recipientId = action === "submit" ? approverId : row.claimantId;
    if (kind && recipientId) {
      await queueNotification(tx, {
        kind,
        recipientId,
        resourceId: id,
        eventKey: `${id}:${revision}`,
        ...(reason ? { detail: reason.split("\n")[0] } : {}),
      });
    }
    await appendAuditLog(tx, {
      actor: actor.email,
      action: `preapproval.${action}`,
      entity: "preapproval_request",
      entityId: id,
      before: { status: row.status, revision: row.revision },
      after: { status, revision, approverId, approvalSkipped },
      reason: approvalSkipped ? APPROVAL_SKIPPED_LABEL : reason,
    });
    return status;
  });
}
