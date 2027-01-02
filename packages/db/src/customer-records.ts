// Requires features: customers
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import type { z } from "zod";
import type { ActorOptions } from "./actor-types";
import type { Db } from "./audit";
import {
  createCustomerSchema,
  customerRecordSchema,
  customerRevision,
  customerTaskSchema,
  normalizeCustomerText,
  saveCustomerRecordSchema,
} from "./customer-schemas";
import {
  active,
  visibleCustomer,
  auditCustomer,
  checkAssignee,
  checkRevision,
  customerActor,
  customerSearchText,
  deletion,
  isUnchanged,
  lockCustomer,
  openDeal,
  pending,
  userName,
} from "./customers";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import { newestMerge } from "./customer-merge";
import { changeDealStage } from "./deals";
import { SettingsError } from "./errors";
import { integrationIdOf } from "./integrations";
import { newId } from "./ids";
import { runInTransaction, type Tx } from "./transaction";

async function checkDeal(tx: Tx, customerId: string, dealId: string | null) {
  if (dealId && !(await tx.deal.findFirst({ where: { id: dealId, customerId, ...active } })))
    throw new SettingsError("案件を選び直してください");
}

async function checkLinks(tx: Tx, customerId: string, data: z.output<typeof customerRecordSchema>) {
  await checkDeal(tx, customerId, data.dealId);
  if (
    data.contactId &&
    !(await tx.customerContact.findFirst({ where: { id: data.contactId, customerId, ...active } }))
  )
    throw new SettingsError("連絡先を選び直してください");
}

async function insertRecord(
  tx: Tx,
  customerId: string,
  data: z.output<typeof customerRecordSchema>,
  createdById: string | null,
  options: ActorOptions,
) {
  await checkLinks(tx, customerId, data);
  const row = await tx.customerRecord.create({
    data: {
      ...data,
      customerId,
      createdById,
      integrationId: integrationIdOf(options.actor),
      id: newId(),
      searchText: normalizeCustomerText(data.content),
    },
  });
  await auditCustomer(tx, options, "customer_record.create", undefined, row);
  return row;
}

export function createCustomer(db: Db, input: unknown, options: ActorOptions) {
  const { firstRecord, ...data } = createCustomerSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    await checkAssignee(tx, data.assigneeId);
    const row = await tx.customer.create({
      data: {
        ...data,
        id: newId(),
        createdById: user.id,
        searchText: customerSearchText(data, []),
      },
    });
    await auditCustomer(tx, options, "customer.create", undefined, row);
    if (firstRecord) await insertRecord(tx, row.id, firstRecord, user.id, options);
    return row;
  });
}

export function saveCustomerRecord(db: Db, input: unknown, options: ActorOptions) {
  const { customerId, nextTask, stageChange, completeTask, recordedById, ...data } =
    saveCustomerRecordSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    await lockCustomer(tx, customerId);
    if (recordedById !== undefined) {
      if (!user.integrationId && user.id !== recordedById)
        throw new SettingsError("本人を記入者にしてください");
      await checkAssignee(tx, recordedById);
    }
    const row = await insertRecord(tx, customerId, data, recordedById ?? user.id, options);
    if (nextTask)
      await insertTask(
        tx,
        customerId,
        { ...nextTask, dealId: nextTask.dealId ?? data.dealId },
        user.id,
        options,
      );
    if (stageChange) {
      if (!data.dealId) throw new SettingsError("案件を選んでください");
      await changeDealStage(tx, { id: data.dealId, ...stageChange }, options);
    }
    if (completeTask) {
      const task = await tx.customerTask.findFirst({
        where: { customerId, id: completeTask.id, ...pending },
      });
      if (!task) throw new SettingsError("完了する予定を選び直してください");
      await completeCustomerTask(tx, completeTask, options);
    }
    return row;
  });
}

async function editRecord(db: Db, input: unknown, options: ActorOptions, remove: boolean) {
  const { id, expectedRevision } = customerRevision.parse(input);
  const data = remove ? null : customerRecordSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    const ref = await tx.customerRecord.findFirst({
      where: { id, ...active },
      select: { customerId: true },
    });
    if (!ref) throw new SettingsError("対応の記録が見つかりません");
    await lockCustomer(tx, ref.customerId);
    const before = await tx.customerRecord.findUniqueOrThrow({ where: { id } });
    checkRevision(before, expectedRevision);
    if (before.deletedAt) throw new SettingsError("対応の記録が見つかりません");
    const own = user.integrationId
      ? before.integrationId === user.integrationId
      : before.createdById === user.id;
    if (user.role !== "owner" && !own)
      throw new SettingsError("ほかの人の記録を変更・削除できるのは管理者だけです");
    if (data && isUnchanged(before, data)) return before;
    if (data) {
      await checkLinks(tx, before.customerId, data);
      await tx.customerRecordVersion.create({
        data: {
          id: newId(),
          recordId: id,
          kind: before.kind,
          occurredAt: before.occurredAt,
          content: before.content,
          editedAt: new Date(),
          editedById: user.id,
          integrationId: user.integrationId,
        },
      });
    }
    const row = await tx.customerRecord.update({
      where: { id },
      data: {
        ...(data
          ? { ...data, searchText: normalizeCustomerText(data.content) }
          : deletion(user.id)),
        revision: { increment: 1 },
      },
    });
    await auditCustomer(
      tx,
      options,
      remove ? "customer_record.delete" : "customer_record.update",
      before,
      row,
    );
    return row;
  });
}

export function updateCustomerRecord(db: Db, input: unknown, options: ActorOptions) {
  return editRecord(db, input, options, false);
}
export function deleteCustomerRecord(db: Db, input: unknown, options: ActorOptions) {
  return editRecord(db, input, options, true);
}

async function insertTask(
  tx: Tx,
  customerId: string,
  data: z.output<typeof customerTaskSchema>,
  createdById: string | null,
  options: ActorOptions,
) {
  await checkDeal(tx, customerId, data.dealId);
  await checkAssignee(tx, data.assigneeId);
  const row = await tx.customerTask.create({
    data: { ...data, customerId, createdById, id: newId(), dueOn: toDbDate(data.dueOn) },
  });
  await auditCustomer(tx, options, "customer_task.create", undefined, row);
  return row;
}

export function createCustomerTask(
  db: Db,
  customerId: string,
  input: unknown,
  options: ActorOptions,
) {
  const data = customerTaskSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    await lockCustomer(tx, customerId);
    return insertTask(tx, customerId, data, user.id, options);
  });
}

async function editTask(
  db: Db,
  input: unknown,
  options: ActorOptions,
  action: "update" | "complete" | "reopen" | "delete",
) {
  const { id, expectedRevision } = customerRevision.parse(input);
  const data = action === "update" ? customerTaskSchema.parse(input) : null;
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    const ref = await tx.customerTask.findFirst({
      where: { id, ...active },
      select: { customerId: true },
    });
    if (!ref) throw new SettingsError("予定が見つかりません");
    await lockCustomer(tx, ref.customerId);
    const before = await tx.customerTask.findUniqueOrThrow({ where: { id } });
    checkRevision(before, expectedRevision);
    if (before.deletedAt) throw new SettingsError("予定が見つかりません");
    const change = data && { ...data, dueOn: toDbDate(data.dueOn) };
    if (change) {
      if (isUnchanged(before, change)) return before;
      await checkDeal(tx, before.customerId, change.dealId);
      await checkAssignee(tx, change.assigneeId, before.assigneeId);
    }
    if ((action === "complete" && before.doneAt) || (action === "reopen" && !before.doneAt))
      throw new SettingsError("画面を読み込み直してください");
    const row = await tx.customerTask.update({
      where: { id },
      data: {
        ...change,
        ...(action === "complete" && {
          doneAt: new Date(),
          doneById: user.id,
          integrationId: user.integrationId,
        }),
        ...(action === "reopen" && { doneAt: null, doneById: null, integrationId: null }),
        ...(action === "delete" && deletion(user.id)),
        revision: { increment: 1 },
      },
    });
    await auditCustomer(tx, options, "customer_task." + action, before, row);
    return row;
  });
}
export function updateCustomerTask(db: Db, input: unknown, options: ActorOptions) {
  return editTask(db, input, options, "update");
}
export function completeCustomerTask(db: Db, input: unknown, options: ActorOptions) {
  return editTask(db, input, options, "complete");
}
export function reopenCustomerTask(db: Db, input: unknown, options: ActorOptions) {
  return editTask(db, input, options, "reopen");
}
export function deleteCustomerTask(db: Db, input: unknown, options: ActorOptions) {
  return editTask(db, input, options, "delete");
}

export async function hasNextCustomerTask(db: Db, customerId: string, dealId: string | null) {
  return (
    (await db.customerTask.count({
      where: {
        ...pending,
        customerId,
        customer: visibleCustomer,
        ...(dealId && { OR: [{ dealId }, { dealId: null }] }),
      },
    })) > 0
  );
}

export function taskGroup(due: CalendarDate, today: CalendarDate) {
  if (due < today) return "overdue";
  if (due === today) return "today";
  return due <= addDays(today, 7) ? "withinWeek" : "later";
}

export async function listCustomerTasks(
  db: Db,
  assigneeId?: string,
  today: CalendarDate = todayInJapan(),
) {
  const where = { customer: visibleCustomer, ...(assigneeId && { assigneeId }) };
  const [tasks, withoutTasks] = await Promise.all([
    db.customerTask.findMany({
      where: { ...where, ...pending },
      orderBy: [{ dueOn: "asc" }, { id: "asc" }],
      include: {
        customer: { select: { name: true } },
        deal: { select: { title: true } },
        assignee: userName,
      },
    }),
    db.deal.findMany({
      where: {
        ...where,
        ...openDeal,
        tasks: { none: pending },
        customer: { ...visibleCustomer, tasks: { none: { ...pending, dealId: null } } },
      },
      orderBy: [{ expectedOn: "asc" }, { id: "asc" }],
      include: { customer: { select: { name: true } }, assignee: userName, stage: true },
    }),
  ]);
  const groups = {
    overdue: [] as typeof tasks,
    today: [] as typeof tasks,
    withinWeek: [] as typeof tasks,
    later: [] as typeof tasks,
  };
  for (const task of tasks) {
    const due = fromDbDate(task.dueOn);
    const group = groups[taskGroup(due, today)];
    group.push(task);
  }
  return { ...groups, withoutTasks };
}

type Cursor = { at: Date; id: string };
export async function listCustomerHistory(
  db: Db,
  customerId: string,
  filters: {
    dealId?: string;
    kind?: "all" | "record" | "change";
    cursor?: Cursor;
  } = {},
) {
  const { dealId, cursor, kind } = filters;
  const where = { customerId, customer: visibleCustomer, ...(dealId && { dealId }) };
  const older = (field: "occurredAt" | "changedAt" | "doneAt" | "createdAt") =>
    cursor
      ? { OR: [{ [field]: { lt: cursor.at } }, { [field]: cursor.at, id: { lt: cursor.id } }] }
      : {};
  const [records, changes, tasks, merges, latest] = await Promise.all([
    kind === "change"
      ? []
      : db.customerRecord.findMany({
          where: { ...where, ...active, ...older("occurredAt") },
          orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
          take: 51,
          include: {
            createdBy: userName,
            integration: { select: { name: true } },
            contact: { select: { name: true } },
            deal: { select: { title: true } },
            versions: {
              orderBy: [{ editedAt: "desc" }, { id: "desc" }],
              include: { editedBy: userName, integration: { select: { name: true } } },
            },
          },
        }),
    kind === "record"
      ? []
      : db.dealStageChange.findMany({
          where: {
            deal: {
              ...active,
              customerId,
              customer: visibleCustomer,
              ...(dealId && { id: dealId }),
            },
            ...older("changedAt"),
          },
          orderBy: [{ changedAt: "desc" }, { id: "desc" }],
          take: 51,
          include: {
            deal: { select: { title: true } },
            fromStage: true,
            toStage: true,
            changedBy: userName,
            integration: { select: { name: true } },
          },
        }),
    kind === "record"
      ? []
      : db.customerTask.findMany({
          where: { ...where, ...active, doneAt: { not: null }, ...older("doneAt") },
          orderBy: [{ doneAt: "desc" }, { id: "desc" }],
          take: 51,
          include: {
            doneBy: userName,
            integration: { select: { name: true } },
            deal: { select: { title: true } },
          },
        }),
    kind === "record" || dealId
      ? []
      : db.customerMerge.findMany({
          where: { intoId: customerId, undoneAt: null, ...older("createdAt") },
          orderBy: [...newestMerge],
          take: 51,
          include: { from: { select: { name: true } } },
        }),
    kind === "record" || dealId
      ? null
      : db.customerMerge.findFirst({
          where: { intoId: customerId, undoneAt: null },
          orderBy: [...newestMerge],
          select: { id: true },
        }),
  ]);
  const rows = [
    ...merges.map((row) => ({
      kind: "merge" as const,
      id: row.id,
      at: row.createdAt,
      row: { name: row.from.name, canUndo: row.id === latest?.id },
    })),
    ...records.map((row) => ({ kind: "record" as const, id: row.id, at: row.occurredAt, row })),
    ...changes.map((row) => ({ kind: "stage" as const, id: row.id, at: row.changedAt, row })),
    ...tasks.map((row) => ({ kind: "task" as const, id: row.id, at: row.doneAt!, row })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));
  const last = rows[49];
  return {
    rows: rows.slice(0, 50),
    nextCursor: rows.length > 50 && last ? { at: last.at, id: last.id } : null,
  };
}
