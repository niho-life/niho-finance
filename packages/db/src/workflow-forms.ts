import { z } from "zod";
import type { Db } from "./audit";
import type { WorkflowFormInput } from "./workflow-rules";
import { appendAuditLog, changedFields, toAuditJson } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import { userDisplayName } from "./users";
import { todayInJapan, toDbDate } from "./dates";
import { WORKFLOW_FIELD_KINDS, workflowAmount } from "./workflow-rules";
import type { Prisma, WorkflowForm } from "./prisma";

const label = z.string().trim().min(1, "名前を入力してください").max(200);
const schema = z.object({
  name: label,
  description: z.string().trim().max(2000),
  fields: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z][a-z0-9]{1,15}$/),
        label,
        kind: z.enum(WORKFLOW_FIELD_KINDS),
        required: z.boolean(),
        options: z.array(label).max(20, "候補は20個までです"),
        unit: z.string().trim().max(50),
      }),
    )
    .max(20, "項目は20個までです"),
  steps: z
    .array(
      z.object({
        approver: z.enum(["manager", "default", "user"]),
        userId: z.string().min(1).max(64).nullable(),
        minAmount: z.string().nullable(),
      }),
    )
    .min(1, "承認を1段以上設定してください")
    .max(3, "承認は3段までです"),
  attachment: z.enum(["none", "optional", "required"]),
  accountantVisible: z.boolean(),
});

export function validateWorkflowForm(input: unknown): WorkflowFormInput {
  const form = schema.parse(input);
  const keys = new Set<string>();
  for (const field of form.fields) {
    if (keys.has(field.key)) throw new SettingsError("項目の識別子が重複しています");
    keys.add(field.key);
    if (
      field.kind === "select" &&
      (!field.options.length || new Set(field.options).size !== field.options.length)
    )
      throw new SettingsError("選択の候補を重複なく入力してください");
    if (field.kind !== "select") field.options = [];
    if (field.kind !== "number") field.unit = "";
  }
  const amounts = form.fields.filter((f) => f.kind === "amount").length;
  if (amounts > 1) throw new SettingsError("金額の項目は1つまでです");
  for (const [index, step] of form.steps.entries()) {
    if (step.approver === "user" && !step.userId)
      throw new SettingsError("承認する人を選んでください");
    if (step.approver !== "user") step.userId = null;
    if (step.minAmount !== null) {
      const value = workflowAmount(step.minAmount);
      if (!index || !amounts || value === null)
        throw new SettingsError("金額の条件は金額の項目がある様式の2段目以降に設定してください");
      step.minAmount = value.toString();
    }
  }
  return form;
}

export function formInput(row: WorkflowForm): WorkflowFormInput {
  const { name, description, fields, steps, attachment, accountantVisible } = row;
  return { name, description, fields, steps, attachment, accountantVisible } as WorkflowFormInput;
}

export const eligibleUser = (): Prisma.UserWhereInput => ({
  isActive: true,
  role: { not: "viewer" },
  OR: [
    { employee: null },
    {
      employee: {
        isActive: true,
        OR: [{ leftOn: null }, { leftOn: { gte: toDbDate(todayInJapan()) } }],
      },
    },
  ],
});

export async function workflowEnabled(db: Db) {
  return Boolean(
    (
      await db.company.findFirst({
        orderBy: { createdAt: "asc" },
        select: { workflowEnabled: true },
      })
    )?.workflowEnabled,
  );
}

async function editForms<T>(db: Db, actor: string, edit: (tx: Tx) => Promise<T>) {
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    await lockSettings(tx, "users");
    if (!(await workflowEnabled(tx))) throw new SettingsError("稟議・届出は切です");
    if (!(await tx.user.findFirst({ where: { ...eligibleUser(), role: "owner", email: actor } })))
      throw new SettingsError("管理者だけが様式を変更できます");
    return edit(tx);
  });
}

async function checkForm(tx: Tx, id: string, revision: number | undefined) {
  const row = await tx.workflowForm.findUnique({ where: { id } });
  if (!row || row.revision !== revision) throw new SettingsError("画面を読み込み直してください");
  return row;
}

async function auditForm(tx: Tx, actor: string, id: string, action: string, fields: string[]) {
  await appendAuditLog(tx, {
    actor,
    entity: "workflow_form",
    action: "workflow_form." + action,
    entityId: id,
    after: { changedFields: fields },
  });
}

type FormOptions = { actor: string; expectedRevision?: number };
export async function listWorkflowForms(
  db: Db,
  options: { activeOnly?: boolean } = {},
): Promise<
  {
    id: string;
    name: string;
    description: string;
    isActive: boolean;
    position: number;
    revision: number;
    openCount: number;
  }[]
> {
  const forms = await db.workflowForm.findMany({
    where: options.activeOnly ? { isActive: true } : {},
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      description: true,
      isActive: true,
      position: true,
      revision: true,
      _count: { select: { requests: { where: { status: { in: ["pending", "returned"] } } } } },
    },
  });
  return forms.map(({ _count, ...form }) => ({ ...form, openCount: _count.requests }));
}

export async function getWorkflowForm(
  db: Db,
  id: string,
): Promise<(WorkflowFormInput & { id: string; isActive: boolean; revision: number }) | null> {
  const row = await db.workflowForm.findUnique({ where: { id } });
  return row ? { ...formInput(row), id, isActive: row.isActive, revision: row.revision } : null;
}

export async function saveWorkflowForm(
  db: Db,
  id: string | null,
  input: unknown,
  options: FormOptions,
): Promise<{ id: string; revision: number }> {
  const form = validateWorkflowForm(input);
  return editForms(db, options.actor, async (tx) => {
    const before = id === null ? null : await checkForm(tx, id, options.expectedRevision);
    const ids = new Set(form.steps.flatMap((step) => (step.userId ? [step.userId] : [])));
    if (
      ids.size &&
      (await tx.user.count({ where: { ...eligibleUser(), id: { in: [...ids] } } })) !== ids.size
    )
      throw new SettingsError("有効な承認者を選んでください");
    const data = { ...form, fields: toAuditJson(form.fields), steps: toAuditJson(form.steps) };
    const row = before
      ? await tx.workflowForm.update({
          where: { id: before.id },
          data: { ...data, revision: { increment: 1 } },
        })
      : await tx.workflowForm.create({
          data: {
            ...data,
            id: newId(),
            position:
              ((await tx.workflowForm.aggregate({ _max: { position: true } }))._max.position ??
                -1) + 1,
          },
        });
    await auditForm(
      tx,
      options.actor,
      row.id,
      before ? "update" : "create",
      changedFields({ before: before ? formInput(before) : {}, after: form }),
    );
    return { id: row.id, revision: row.revision };
  });
}

export async function setWorkflowFormActive(
  db: Db,
  id: string,
  isActive: boolean,
  options: Required<FormOptions>,
): Promise<void> {
  await editForms(db, options.actor, async (tx) => {
    await checkForm(tx, id, options.expectedRevision);
    await tx.workflowForm.update({ where: { id }, data: { isActive, revision: { increment: 1 } } });
    await auditForm(tx, options.actor, id, "active", ["isActive"]);
  });
}

export async function reorderWorkflowForms(
  db: Db,
  ids: string[],
  options: { actor: string },
): Promise<void> {
  await editForms(db, options.actor, async (tx) => {
    const forms = await tx.workflowForm.findMany({ select: { id: true, position: true } });
    const positions = new Map(forms.map((f) => [f.id, f.position]));
    if (
      ids.length !== forms.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !positions.has(id))
    )
      throw new SettingsError("画面を読み込み直してください");
    for (const [position, id] of ids.entries()) {
      if (positions.get(id) === position) continue;
      await tx.workflowForm.update({
        where: { id },
        data: { position, revision: { increment: 1 } },
      });
      await auditForm(tx, options.actor, id, "reorder", ["position"]);
    }
  });
}

export async function listWorkflowApprovers(db: Db): Promise<{ id: string; name: string }[]> {
  const users = await db.user.findMany({
    where: eligibleUser(),
    select: { id: true, name: true, email: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return users.map((user) => ({ id: user.id, name: userDisplayName(user) }));
}
