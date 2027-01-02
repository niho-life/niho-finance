import { z } from "zod";
import { todayInJapan } from "./dates";
import type { Db } from "./audit";
import type { WorkflowFormInput } from "./workflow-rules";
import type { ExpenseReportActor } from "./actor-types";
import { isCalendarDate } from "@niho-finance/ledger";
import { appendAuditLog, toAuditJson } from "./audit";
import { auditPersonalDataAccess, personalDataCipher } from "./crypto";
import { SettingsError } from "./errors";
import {
  APPROVAL_SKIPPED_LABEL,
  getEffectiveExpenseApprover,
  resolveRequestApproval,
} from "./expense-approver";
import { expenseReportHistory } from "./expense-report-history";
import { newId } from "./ids";
import { queueNotification } from "./notifications";
import type { Prisma, WorkflowStatus, WorkflowRequest, WorkflowStep } from "./prisma";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { userDisplayName } from "./users";
import { eligibleUser, formInput, listWorkflowApprovers, workflowEnabled } from "./workflow-forms";
import { workflowAmount } from "./workflow-rules";
import { requiredText } from "./schemas/fields";

const missing = () => new SettingsError("申請が見つかりません");
const denied = () => new SettingsError("この申請は操作できません");
const person = { id: true, name: true, email: true } as const;
const pageSize = 50;
const editable = (status: WorkflowStatus) => status === "draft" || status === "returned";
const current = (row: WorkflowRequest & { steps: WorkflowStep[] }) =>
  row.steps.find(
    (s) => s.round === row.round && s.position === row.currentStep && s.status === "pending",
  );
const pendingFor = (id: string): Prisma.WorkflowRequestWhereInput => ({
  status: "pending",
  steps: { some: { status: "pending", approverId: id } },
});

export async function workflowVisibility(
  db: Db,
  user: ExpenseReportActor,
): Promise<Prisma.WorkflowRequestWhereInput> {
  const valid = await db.user.findFirst({
    where: { ...eligibleUser(), id: user.id, email: user.email, role: user.role },
    select: { id: true },
  });
  if (!valid) return { id: { in: [] } };
  return {
    OR: [
      { applicantId: user.id },
      // A draft is the applicant's own until it is handed in, also after 取り下げ.
      {
        no: { not: null },
        status: { not: "draft" },
        ...(user.role === "owner"
          ? {}
          : {
              OR: [
                { steps: { some: { approverId: user.id } } },
                ...(user.role === "accountant" ? [{ accountantVisible: true }] : []),
              ],
            }),
      },
    ],
  };
}

async function filter(
  db: Db,
  user: ExpenseReportActor,
  query: WorkflowQuery,
): Promise<Prisma.WorkflowRequestWhereInput> {
  const visibility = await workflowVisibility(db, user);
  const scope: Prisma.WorkflowRequestWhereInput =
    query.scope === "own"
      ? { applicantId: user.id }
      : query.scope === "approval"
        ? pendingFor(user.id)
        : user.role === "owner"
          ? {}
          : user.role === "accountant"
            ? { accountantVisible: true }
            : { id: { in: [] } };
  const { from, to, formId, status } = query;
  const submittedAt: Prisma.DateTimeNullableFilter = {};
  if (from && isCalendarDate(from)) submittedAt.gte = new Date(from + "T00:00:00+09:00");
  if (to && isCalendarDate(to))
    submittedAt.lt = new Date(Date.parse(to + "T00:00:00+09:00") + 86400000);
  return {
    AND: [visibility, scope],
    status: status ?? { not: "cancelled" },
    ...(formId ? { formId } : {}),
    ...(from || to ? { submittedAt } : {}),
  };
}

const listInclude = { applicant: { select: person }, form: true } as const;
type Row = Prisma.WorkflowRequestGetPayload<{ include: typeof listInclude }>;
function snapshot(row: Row) {
  return row.status !== "draft" && row.snapshot
    ? (row.snapshot as WorkflowFormInput)
    : formInput(row.form);
}

function summary(row: Row, user: ExpenseReportActor) {
  const { id, no, title, status, amount, submittedAt, updatedAt } = row;
  return {
    id,
    no,
    title,
    status,
    amount,
    submittedAt,
    updatedAt,
    formName: snapshot(row).name,
    applicant: userDisplayName(row.applicant),
    own: row.applicantId === user.id,
    statusLabel: WORKFLOW_STATUS_LABELS[status],
  };
}

export async function workflowApplications(db: Db, user: ExpenseReportActor) {
  const visibility = await workflowVisibility(db, user);
  if (visibility.id) return { own: [], waiting: [], starts: [] };
  const [rows, forms] = await Promise.all([
    db.workflowRequest.findMany({
      where: {
        AND: [visibility, { OR: [{ applicantId: user.id }, pendingFor(user.id)] }],
        status: { not: "cancelled" },
      },
      include: listInclude,
      orderBy: { updatedAt: "desc" },
    }),
    (await workflowEnabled(db))
      ? db.workflowForm.findMany({ where: { isActive: true }, orderBy: { position: "asc" } })
      : [],
  ]);
  const items = rows.map((row) => summary(row, user));
  return {
    own: items.filter((row) => row.own),
    waiting: items.filter((row) => !row.own),
    starts: forms.map((f) => ({
      label: f.name,
      href: "/me/requests/new?form=" + encodeURIComponent(f.id),
    })),
  };
}

export async function workflowExport(
  db: Db,
  user: ExpenseReportActor,
  query: Omit<WorkflowQuery, "scope">,
) {
  if (!query.formId || !(await canListAllWorkflowRequests(db, user))) return null;
  const rows = await db.workflowRequest.findMany({
    where: await filter(db, user, { ...query, scope: "all" }),
    include: listInclude,
    orderBy: [{ no: "asc" }, { id: "asc" }],
  });
  const fields = new Map<string, string>();
  const form = await db.workflowForm.findUnique({ where: { id: query.formId } });
  if (!form) return null;
  for (const field of formInput(form).fields) fields.set(field.key, field.label);
  for (const row of rows)
    for (const field of snapshot(row).fields) {
      if (Object.hasOwn(row.values as object, field.key) && !fields.has(field.key))
        fields.set(field.key, field.label);
    }
  return [
    ["番号", "状態", "申請者", "申請日", "決まった日", "件名", ...fields.values()],
    ...rows.map((row) => {
      const values = row.values as Record<string, string | boolean>;
      return [
        row.no,
        WORKFLOW_STATUS_LABELS[row.status],
        userDisplayName(row.applicant),
        row.submittedAt && todayInJapan(row.submittedAt),
        row.decidedAt && todayInJapan(row.decidedAt),
        row.title,
        ...Array.from(fields.keys(), (key) =>
          typeof values[key] === "boolean" ? (values[key] ? "はい" : "いいえ") : values[key],
        ),
      ];
    }),
  ];
}

function validateValues(form: WorkflowFormInput, input: Record<string, unknown>, submit: boolean) {
  const values: Record<string, string | boolean> = {};
  let amount: bigint | null = null;
  const errors: z.core.$ZodIssue[] = [];
  for (const field of form.fields) {
    const raw = input[field.key];
    const value = typeof raw === "string" ? raw.trim() : raw;
    const fail = (message: string) =>
      errors.push({ code: "custom", path: ["field:" + field.key], message });
    if (field.kind === "check") {
      if (
        value !== undefined &&
        ![true, false, "true", "false"].includes(value as string | boolean)
      )
        fail("チェックを確認してください");
      values[field.key] = value === true || value === "true";
      if (submit && field.required && !values[field.key]) fail("チェックしてください");
      continue;
    }
    if (value === undefined || value === "") {
      if (submit && field.required) fail("入力してください");
      continue;
    }
    if (typeof value !== "string" || value.includes("\0")) {
      fail("入力を確認してください");
      continue;
    }
    values[field.key] = value;
    switch (field.kind) {
      case "text":
        if (value.length > 200 || /[\r\n]/.test(value)) fail("1行200字までです");
        break;
      case "longText":
        if (value.length > 2000) fail("2000字までです");
        break;
      case "number":
        if (!/^[+-]?\d+(?:\.\d+)?$/.test(value)) fail("整数か小数を入力してください");
        break;
      case "amount":
        amount = workflowAmount(value);
        if (amount === null) fail("円の整数を入力してください");
        else values[field.key] = amount.toString();
        break;
      case "date":
        if (!isCalendarDate(value)) fail("日付を確認してください");
        break;
      case "select":
        if (!field.options.includes(value)) fail("候補から選んでください");
        break;
    }
  }
  if (errors.length) throw new z.ZodError(errors);
  return { values, amount };
}

async function locked(tx: Tx, id: string, user: ExpenseReportActor, revision: number | undefined) {
  await tx.$queryRaw`SELECT id FROM workflow_request WHERE id=${id} FOR UPDATE`;
  const row = await tx.workflowRequest.findFirst({
    where: { AND: [{ id }, await workflowVisibility(tx, user)] },
    include: {
      ...listInclude,
      steps: true,
      attachments: { where: { removedAt: null }, select: { id: true } },
    },
  });
  if (!row) throw missing();
  if (row.revision !== revision) throw new SettingsError("画面を読み込み直してください");
  return row;
}

async function write<T>(db: Db, fn: (tx: Tx) => Promise<T>) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    await lockSettings(tx, "users");
    return fn(tx);
  });
}

async function audit(
  tx: Tx,
  user: ExpenseReportActor,
  id: string,
  action: string,
  changedFields: string[],
) {
  await appendAuditLog(tx, {
    actor: user.email,
    entity: "workflow_request",
    entityId: id,
    action: "workflow." + action,
    after: { changedFields },
  });
}

const attachmentError = (message: string) => new SettingsError(message, { field: "attachments" });
async function attachments(
  tx: Tx,
  id: string,
  options: SaveOptions,
  previous: { id: string }[],
  form: WorkflowFormInput,
) {
  const add = options.add ?? [];
  const remove = new Set(options.removeAttachmentIds);
  if ([...remove].some((file) => !previous.some((a) => a.id === file)))
    throw attachmentError("添付を確認してください");
  const count = previous.length - remove.size + add.length;
  if (count > 5) throw attachmentError("添付は5件までです");
  if (count && form.attachment === "none") throw attachmentError("この様式には添付できません");
  if (add.some((a) => !a.bytes.length || a.bytes.length > 3000000))
    throw attachmentError("添付は1件3 MBまでです");
  if (add.reduce((sum, a) => sum + a.bytes.length, 0) > 10000000)
    throw attachmentError("添付は合計10 MBまでです");
  if (remove.size)
    await tx.workflowAttachment.updateMany({
      where: { requestId: id, id: { in: [...remove] } },
      data: { removedAt: new Date() },
    });
  for (const file of add) {
    if (!["application/pdf", "image/png", "image/jpeg"].includes(file.mime))
      throw attachmentError("PDF、PNG または JPEG を添付してください");
    const fileId = newId();
    const encrypted = personalDataCipher().encrypt(Buffer.from(file.bytes).toString("base64"), {
      id: fileId,
      field: "workflow_attachment",
    });
    await tx.workflowAttachment.create({
      data: {
        id: fileId,
        requestId: id,
        mime: file.mime,
        name: requiredText("添付の名前", 255).parse(file.name),
        encrypted,
      },
    });
  }
  return Boolean(add.length || remove.size);
}

async function notify(
  tx: Tx,
  row: Row,
  recipientId: string,
  kind: "workflow_requested" | "workflow_returned" | "workflow_approved" | "workflow_rejected",
  eventKey: string,
) {
  const recipient = await tx.user.findFirst({
    where: { id: recipientId, ...eligibleUser() },
    select: { id: true, email: true, role: true },
  });
  if (
    !recipient ||
    !(await tx.workflowRequest.findFirst({
      where: {
        AND: [
          { id: row.id, revision: row.revision },
          await workflowVisibility(tx, recipient),
          kind === "workflow_requested" ? pendingFor(recipientId) : { applicantId: recipientId },
        ],
      },
    }))
  )
    return;
  await queueNotification(tx, {
    recipientId,
    kind,
    resourceId: row.id,
    eventKey,
    detail: [row.title, snapshot(row).name, userDisplayName(row.applicant)].join("・"),
  });
}

export async function queueOverdueWorkflowApprovals(db: Db, now: Date) {
  const interval = 3 * 86400000;
  const rows = await db.workflowRequest.findMany({
    where: { status: "pending", updatedAt: { lte: new Date(now.getTime() - interval) } },
    include: { ...listInclude, steps: { where: { status: "pending" } } },
  });
  for (const row of rows) {
    const approverId = current(row)?.approverId;
    if (approverId)
      await runInTransaction(db, (tx) =>
        notify(
          tx,
          row,
          approverId,
          "workflow_requested",
          `workflow_reminder:${row.id}:${row.revision}:${Math.floor(now.getTime() / interval)}`,
        ),
      );
  }
}

async function finish(
  tx: Tx,
  row: Row,
  user: ExpenseReportActor,
  action: string,
  changes: Prisma.WorkflowRequestUpdateInput,
  reason: string | null,
  approverId: string | null,
) {
  const history = expenseReportHistory(row.history);
  history.push({
    action,
    at: new Date().toISOString(),
    by: user.email,
    ...(reason ? { reason } : {}),
  });
  const updated = await tx.workflowRequest.update({
    where: { id: row.id },
    data: { ...changes, revision: { increment: 1 }, history: toAuditJson(history) },
    include: listInclude,
  });
  if (row.status === "pending")
    await tx.notification.updateMany({
      where: { resourceId: row.id, kind: "workflow_requested", status: "pending" },
      data: { status: "skipped" },
    });
  const key = updated.id + ":" + updated.revision;
  if (approverId) await notify(tx, updated, approverId, "workflow_requested", key);
  else if (
    updated.status === "approved" ||
    updated.status === "returned" ||
    updated.status === "rejected"
  )
    await notify(tx, updated, row.applicantId, `workflow_${updated.status}`, key);
  await audit(tx, user, row.id, action.startsWith("承認者を変更") ? "reassign" : action, [
    ...Object.keys(changes),
    "steps",
    "history",
    "revision",
  ]);
  return updated.status;
}

export const WORKFLOW_STATUS_LABELS: Record<WorkflowStatus, string> = {
  draft: "下書き",
  pending: "承認待ち",
  approved: "承認済み",
  returned: "差戻し",
  rejected: "却下",
  cancelled: "取消済み",
};

export type { WorkflowStatus } from "./prisma";
export type WorkflowCommand = "submit" | "withdraw" | "approve" | "return" | "reject" | "cancel";
export type WorkflowQuery = {
  scope: "own" | "approval" | "all";
  formId?: string;
  status?: WorkflowStatus;
  from?: string;
  to?: string;
  page?: number;
};

type RequestInput = { formId: string; title: string; values: Record<string, unknown> };
type SaveOptions = {
  expectedRevision?: number;
  add?: { bytes: Uint8Array; name: string; mime: string }[];
  removeAttachmentIds?: string[];
};

export async function listWorkflowRequests(
  db: Db,
  user: ExpenseReportActor,
  query: WorkflowQuery,
): Promise<{
  rows: {
    id: string;
    no: number | null;
    title: string;
    formName: string;
    applicant: string | null;
    own: boolean;
    status: WorkflowStatus;
    statusLabel: string;
    amount: bigint | null;
    submittedAt: Date | null;
    updatedAt: Date;
  }[];
  total: number;
  pageSize: number;
}> {
  const where = await filter(db, user, query);
  const requested = query.page ?? 1;
  const page = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 40000000) : 1;
  const [rows, total] = await Promise.all([
    db.workflowRequest.findMany({
      where,
      include: listInclude,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.workflowRequest.count({ where }),
  ]);
  return { rows: rows.map((row) => summary(row, user)), total, pageSize };
}

export async function canListAllWorkflowRequests(
  db: Db,
  user: ExpenseReportActor,
): Promise<boolean> {
  if (user.role !== "owner" && user.role !== "accountant") return false;
  const visibility = await workflowVisibility(db, user);
  if (visibility.id) return false;
  return (
    user.role === "owner" ||
    Boolean(
      await db.workflowRequest.findFirst({
        where: { accountantVisible: true, status: { notIn: ["draft", "cancelled"] } },
        select: { id: true },
      }),
    )
  );
}

export async function getWorkflowRequest(
  db: Db,
  id: string,
  user: ExpenseReportActor,
): Promise<null | {
  id: string;
  no: number | null;
  formId: string;
  form: WorkflowFormInput;
  title: string;
  values: Record<string, string | boolean>;
  amount: bigint | null;
  status: WorkflowStatus;
  statusLabel: string;
  revision: number;
  applicant: { id: string; name: string };
  submittedAt: Date | null;
  decidedAt: Date | null;
  attachments: { id: string; name: string }[];
  steps: {
    position: number;
    approverId: string | null;
    approver: string | null;
    status: "waiting" | "pending" | "approved" | "returned" | "rejected" | "skipped";
    comment: string | null;
    decidedAt: Date | null;
  }[];
  history: ReturnType<typeof expenseReportHistory>;
  can: {
    edit: boolean;
    withdraw: boolean;
    decide: boolean;
    reassign: boolean;
    copy: boolean;
    cancel: boolean;
  };
}> {
  const row = await db.workflowRequest.findFirst({
    where: { AND: [{ id }, await workflowVisibility(db, user)] },
    include: {
      ...listInclude,
      steps: { include: { approver: { select: person } }, orderBy: { position: "asc" } },
      attachments: { where: { removedAt: null }, select: { id: true, name: true } },
    },
  });
  if (!row) return null;
  const own = row.applicantId === user.id;
  const pending = row.status === "pending";
  const { no, formId, title, amount, status, revision, submittedAt, decidedAt, attachments } = row;
  const steps = row.steps
    .filter((s) => s.round === row.round)
    .map(({ position, approverId, approver, status, comment, decidedAt }) => ({
      position,
      approverId,
      approver: approver ? userDisplayName(approver) : null,
      status,
      comment,
      decidedAt,
    }));
  const enabled = await workflowEnabled(db);
  return {
    id,
    no,
    formId,
    form: snapshot(row),
    title,
    values: row.values as Record<string, string | boolean>,
    amount,
    status,
    statusLabel: WORKFLOW_STATUS_LABELS[status],
    revision,
    applicant: { id: row.applicantId, name: userDisplayName(row.applicant) },
    submittedAt,
    decidedAt,
    attachments,
    steps,
    history: expenseReportHistory(row.history),
    can: {
      edit: own && editable(status) && (no !== null || (enabled && row.form.isActive)),
      withdraw: own && pending,
      decide: !own && pending && current(row)?.approverId === user.id,
      reassign: pending && user.role === "owner",
      copy: own && (status === "approved" || status === "rejected"),
      cancel: own && status === "draft",
    },
  };
}

export async function saveWorkflowRequest(
  db: Db,
  id: string | null,
  input: RequestInput,
  user: ExpenseReportActor,
  options: SaveOptions = {},
): Promise<{ id: string; revision: number }> {
  return write(db, async (tx) => {
    const before = id === null ? null : await locked(tx, id, user, options.expectedRevision);
    if (
      before &&
      (before.applicantId !== user.id || !editable(before.status) || before.formId !== input.formId)
    )
      throw denied();
    if (!before && (await workflowVisibility(tx, user)).id) throw denied();
    const form = await tx.workflowForm.findUnique({ where: { id: input.formId } });
    if (!form) throw missing();
    if (!before?.no && (!form.isActive || !(await workflowEnabled(tx))))
      throw new SettingsError("この様式は現在使えません");
    const definition = formInput(form);
    const { values, amount } = validateValues(definition, input.values, false);
    const title = requiredText("件名", 200).parse(input.title.trim() || form.name);
    const data = { title, values, amount };
    const row = before
      ? await tx.workflowRequest.update({
          where: { id: before.id },
          data: { ...data, revision: { increment: 1 } },
        })
      : await tx.workflowRequest.create({
          data: { ...data, id: newId(), formId: form.id, applicantId: user.id, history: [] },
        });
    const changed = await attachments(tx, row.id, options, before?.attachments ?? [], definition);
    const old = before?.values as Record<string, unknown> | undefined;
    const keys = new Set([...Object.keys(old ?? {}), ...Object.keys(values)]);
    await audit(tx, user, row.id, before ? "update" : "create", [
      ...(before?.title !== title ? ["title"] : []),
      ...[...keys].filter((key) => old?.[key] !== values[key]).map((key) => "field:" + key),
      ...(changed ? ["attachments"] : []),
    ]);
    return { id: row.id, revision: row.revision };
  });
}

export async function transitionWorkflowRequest(
  db: Db,
  id: string,
  command: WorkflowCommand,
  reason: string,
  user: ExpenseReportActor,
  expectedRevision: number,
): Promise<WorkflowStatus> {
  const action = z
    .enum(["submit", "withdraw", "approve", "return", "reject", "cancel"])
    .parse(command);
  return write(db, async (tx) => {
    const row = await locked(tx, id, user, expectedRevision);
    const own = row.applicantId === user.id;
    const now = new Date();
    if (action === "submit") {
      if (!own || !editable(row.status)) throw denied();
      if (!row.no && (!row.form.isActive || !(await workflowEnabled(tx))))
        throw new SettingsError("この様式は現在使えません");
      const form = formInput(row.form);
      const data = validateValues(form, row.values as Record<string, unknown>, true);
      if (form.attachment === "required" && !row.attachments.length)
        throw attachmentError("添付してください");
      if (form.attachment === "none" && row.attachments.length)
        throw attachmentError("添付を外してください");
      const route = await previewWorkflowRoute(tx, form, data.amount, user.id);
      if ("error" in route) throw new SettingsError(route.error);
      const no =
        row.no ?? ((await tx.workflowRequest.aggregate({ _max: { no: true } }))._max.no ?? 0) + 1;
      const round = row.round + 1;
      const steps = route.approvers.map((person, index) => ({
        requestId: id,
        round,
        position: index + 1,
        approverId: person.id,
        status: index === 0 ? ("pending" as const) : ("waiting" as const),
      }));
      if (steps.length) await tx.workflowStep.createMany({ data: steps });
      return finish(
        tx,
        row,
        user,
        "申請",
        {
          ...data,
          no,
          round,
          snapshot: toAuditJson(form),
          accountantVisible: form.accountantVisible,
          status: route.skipped ? "approved" : "pending",
          currentStep: route.skipped ? null : 1,
          submittedAt: now,
          decidedAt: route.skipped ? now : null,
        },
        route.skipped ? APPROVAL_SKIPPED_LABEL : null,
        steps[0]?.approverId ?? null,
      );
    }
    if (action === "cancel") {
      if (!own || row.status !== "draft") throw denied();
      return finish(tx, row, user, "取消", { status: "cancelled", decidedAt: now }, null, null);
    }
    if (row.status !== "pending") throw denied();
    const step = current(row);
    if (!step) throw denied();
    if (action === "withdraw") {
      if (!own) throw denied();
      await tx.workflowStep.updateMany({
        where: { requestId: id, round: row.round, status: { in: ["pending", "waiting"] } },
        data: { status: "skipped" },
      });
      return finish(
        tx,
        row,
        user,
        "申請を取り下げ",
        { status: "draft", currentStep: null },
        null,
        null,
      );
    }
    if (own || step.approverId !== user.id) throw denied();
    const comment = action === "approve" ? null : requiredText("理由", 500).parse(reason);
    const status =
      action === "approve" ? "approved" : action === "return" ? "returned" : "rejected";
    await tx.workflowStep.update({
      where: {
        requestId_round_position: { requestId: id, round: row.round, position: step.position },
      },
      data: { status, comment, decidedAt: now },
    });
    const next =
      action === "approve"
        ? row.steps.find((s) => s.round === row.round && s.position === step.position + 1)
        : undefined;
    if (next)
      await tx.workflowStep.update({
        where: {
          requestId_round_position: { requestId: id, round: row.round, position: next.position },
        },
        data: { status: "pending" },
      });
    else if (action !== "approve")
      await tx.workflowStep.updateMany({
        where: { requestId: id, round: row.round, status: "waiting" },
        data: { status: "skipped" },
      });
    return finish(
      tx,
      row,
      user,
      action === "approve" ? "承認" : WORKFLOW_STATUS_LABELS[status],
      {
        status: next ? "pending" : status,
        currentStep: next?.position ?? null,
        decidedAt: next ? null : now,
      },
      comment,
      next?.approverId ?? null,
    );
  });
}

export async function reassignWorkflowStep(
  db: Db,
  id: string,
  approverId: string,
  reason: string,
  user: ExpenseReportActor,
  expectedRevision: number,
): Promise<void> {
  await write(db, async (tx) => {
    const row = await locked(tx, id, user, expectedRevision);
    const step = current(row);
    if (
      user.role !== "owner" ||
      row.status !== "pending" ||
      !step ||
      approverId === row.applicantId ||
      approverId === step.approverId
    )
      throw denied();
    const approver = await tx.user.findFirst({
      where: { ...eligibleUser(), id: approverId },
      select: person,
    });
    if (!approver) throw new SettingsError("有効な承認者を選んでください");
    const comment = requiredText("理由", 500).parse(reason);
    await tx.workflowStep.update({
      where: {
        requestId_round_position: { requestId: id, round: row.round, position: step.position },
      },
      data: { approverId },
    });
    await finish(
      tx,
      row,
      user,
      "承認者を変更（" + userDisplayName(approver) + "）",
      {},
      comment,
      approverId,
    );
  });
}

export async function previewWorkflowRoute(
  db: Db,
  form: Pick<WorkflowFormInput, "steps">,
  amount: bigint | null,
  applicantId: string,
): Promise<{ approvers: { id: string; name: string }[]; skipped: boolean } | { error: string }> {
  const people = await listWorkflowApprovers(db);
  const applicant = people.find((p) => p.id === applicantId);
  if (!applicant) return { error: "申請できる利用者を確認してください" };
  const approvers: { id: string; name: string }[] = [];
  const add = (id: string | null) => {
    const person = people.find((p) => p.id === id);
    if (person && person.id !== applicantId && approvers.at(-1)?.id !== person.id)
      approvers.push(person);
  };
  try {
    for (const step of form.steps) {
      if (step.minAmount !== null && (amount === null || amount < BigInt(step.minAmount))) continue;
      if (step.approver === "user") {
        if (step.userId === applicantId) continue;
        if (!people.some((p) => p.id === step.userId))
          return { error: "指定の承認者が使えません。様式の設定を見直してください" };
        add(step.userId);
      } else if (step.approver === "manager") {
        const approval = await resolveRequestApproval(db, applicantId);
        if (approval.approverId && !people.some((p) => p.id === approval.approverId))
          return { error: "承認する人がいません。管理者に承認者の設定を頼んでください" };
        add(approval.approverId);
      } else {
        const fallback = await getEffectiveExpenseApprover(db);
        if (fallback && fallback.id !== applicantId && people.some((p) => p.id === fallback.id))
          add(fallback.id);
        else {
          const owner = await db.user.findFirst({
            where: { ...eligibleUser(), role: "owner", id: { not: applicantId } },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          });
          if (owner) add(owner.id);
        }
      }
    }
    if (!approvers.length) {
      const fallback = await resolveRequestApproval(db, applicantId);
      if (fallback.approverId && !people.some((person) => person.id === fallback.approverId))
        return { error: "承認する人がいません。管理者に承認者の設定を頼んでください" };
      add(fallback.approverId);
    }
    return { approvers, skipped: !approvers.length };
  } catch (error) {
    if (error instanceof SettingsError) return { error: error.message };
    throw error;
  }
}

export async function loadWorkflowAttachment(
  db: Db,
  attachmentId: string,
  user: ExpenseReportActor,
): Promise<{ bytes: Uint8Array; mime: string; name: string } | null> {
  const file = await db.workflowAttachment.findFirst({
    where: { id: attachmentId, removedAt: null, request: await workflowVisibility(db, user) },
  });
  if (!file) return null;
  const target = { id: attachmentId, field: "workflow_attachment" as const };
  const bytes = Buffer.from(personalDataCipher().decrypt(file.encrypted, target), "base64");
  await auditPersonalDataAccess(db, user.email, "export", target);
  return { bytes, name: file.name, mime: file.mime };
}

// Recheck the recipient at delivery: a reassignment or a role change can follow queuing.
export async function visibleWorkflowNotices(
  db: Db,
  recipientId: string,
  kind: string,
  ids: readonly (string | null)[],
) {
  const recipient = await db.user.findFirst({
    where: { id: recipientId, ...eligibleUser() },
    select: { id: true, email: true, role: true },
  });
  if (!recipient) return [];
  const rows = await db.workflowRequest.findMany({
    where: {
      AND: [
        { id: { in: ids.filter((id): id is string => id !== null) } },
        await workflowVisibility(db, recipient),
        kind === "workflow_requested" ? pendingFor(recipientId) : { applicantId: recipientId },
      ],
    },
    include: listInclude,
  });
  return rows.map((row) => ({
    id: row.id,
    detail: [row.title, snapshot(row).name, userDisplayName(row.applicant)].join("・"),
  }));
}
