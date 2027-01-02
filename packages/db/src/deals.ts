// Requires features: customers
import { features } from "./features";
import { addMonthsClamped, type CalendarDate } from "@niho-finance/ledger";
import type { ActorOptions } from "./actor-types";
import type { Db } from "./audit";
import {
  createDealSchema,
  customerRevision,
  dealSchema,
  dealStageChangeSchema,
  dealStageName,
} from "./customer-schemas";
import {
  active,
  auditCustomer,
  checkAssignee,
  checkRevision,
  customerActor,
  deletion,
  isUnchanged,
  lockCustomer,
  pending,
  userName,
} from "./customers";
import { fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { DealStageKind } from "./prisma";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

const stageOrder = [{ position: "asc" }, { id: "asc" }] as const;
export function listDealStages(db: Db, includeInactive = false) {
  return db.dealStage.findMany({
    where: includeInactive ? {} : { isActive: true },
    orderBy: [...stageOrder],
  });
}

async function lockStages(tx: Tx) {
  await tx.$queryRaw`SELECT id FROM deal_stage ORDER BY id FOR SHARE`;
}

async function lockStageSettings(tx: Tx, options: ActorOptions) {
  await customerActor(tx, options, true);
  await lockSettings(tx, "dealStages");
  await tx.$queryRaw`SELECT id FROM deal_stage ORDER BY id FOR UPDATE`;
  return listDealStages(tx, true);
}

function checkName(stages: { id: string; name: string }[], name: string, id?: string) {
  if (stages.some((stage) => stage.id !== id && stage.name === name))
    throw new SettingsError("同じ名前のフェーズがあります");
}

export function createDealStage(db: Db, input: unknown, options: ActorOptions) {
  const name = dealStageName.parse(input);
  return runInTransaction(db, async (tx) => {
    const stages = await lockStageSettings(tx, options);
    checkName(stages, name);
    const position = Math.max(-1, ...stages.map((stage) => stage.position)) + 1;
    const row = await tx.dealStage.create({ data: { id: newId(), name, kind: "open", position } });
    await auditCustomer(tx, options, "deal_stage.create", undefined, row);
    return row;
  });
}

export function renameDealStage(db: Db, id: string, input: unknown, options: ActorOptions) {
  const name = dealStageName.parse(input);
  return runInTransaction(db, async (tx) => {
    const stages = await lockStageSettings(tx, options);
    const before = stages.find((stage) => stage.id === id);
    if (!before) throw new SettingsError("フェーズが見つかりません");
    checkName(stages, name, id);
    if (name === before.name) return before;
    const row = await tx.dealStage.update({ where: { id }, data: { name } });
    await auditCustomer(tx, options, "deal_stage.update", before, row);
    return row;
  });
}

export function setDealStageInOutlook(
  db: Db,
  id: string,
  inOutlook: boolean,
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const stages = await lockStageSettings(tx, options);
    const before = stages.find((stage) => stage.id === id);
    if (!before?.isActive || before.kind !== "open")
      throw new SettingsError("進行中のフェーズを選んでください");
    if (before.inOutlook === inOutlook) return before;
    const row = await tx.dealStage.update({ where: { id }, data: { inOutlook } });
    await auditCustomer(tx, options, "deal_stage.update", before, row);
    return row;
  });
}

export function reorderDealStages(db: Db, ids: string[], options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const stages = await lockStageSettings(tx, options);
    const byId = new Map(stages.map((row) => [row.id, row]));
    if (
      ids.length !== stages.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !byId.has(id))
    )
      throw new SettingsError("画面を読み込み直してください");
    for (const [position, id] of ids.entries()) {
      const before = byId.get(id)!;
      if (before.position === position) continue;
      const row = await tx.dealStage.update({ where: { id }, data: { position } });
      await auditCustomer(tx, options, "deal_stage.reorder", before, row);
    }
  });
}

export function setDealStageActive(db: Db, id: string, isActive: boolean, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const stages = await lockStageSettings(tx, options);
    const before = stages.find((stage) => stage.id === id);
    if (!before) throw new SettingsError("フェーズが見つかりません");
    if (before.isActive === isActive) return before;
    if (!isActive) {
      if (before.kind !== "open") throw new SettingsError("受注・失注・保留は使用を停止できません");
      if (!stages.some((stage) => stage.id !== id && stage.isActive && stage.kind === "open"))
        throw new SettingsError("進行中のフェーズを1つ以上残してください");
      if (await tx.deal.count({ where: { stageId: id, ...active } }))
        throw new SettingsError("このフェーズを使っている案件があります");
    }
    const row = await tx.dealStage.update({ where: { id }, data: { isActive } });
    await auditCustomer(
      tx,
      options,
      isActive ? "deal_stage.reactivate" : "deal_stage.deactivate",
      before,
      row,
    );
    return row;
  });
}

const dbDateOrNull = (date: CalendarDate | null) => (date ? toDbDate(date) : null);

async function recordStage(
  tx: Tx,
  dealId: string,
  fromStageId: string | null,
  toStageId: string,
  changedById: string,
) {
  await tx.dealStageChange.create({
    data: { id: newId(), dealId, fromStageId, toStageId, changedAt: new Date(), changedById },
  });
}

export function createDeal(db: Db, customerId: string, input: unknown, options: ActorOptions) {
  const { stageId, expectedOn, ...data } = createDealSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    await lockCustomer(tx, customerId);
    await checkAssignee(tx, data.assigneeId);
    await lockStages(tx);
    const stage = await tx.dealStage.findFirst({
      where: stageId
        ? { id: stageId, isActive: true, kind: { in: ["open", "hold"] } }
        : { isActive: true, kind: "open" },
      orderBy: [...stageOrder],
    });
    if (!stage) throw new SettingsError("フェーズを選び直してください", { field: "stageId" });
    const row = await tx.deal.create({
      data: {
        ...data,
        expectedOn: dbDateOrNull(expectedOn),
        id: newId(),
        customerId,
        stageId: stage.id,
        createdById: user.id,
      },
    });
    await recordStage(tx, row.id, null, stage.id, user.id);
    await auditCustomer(tx, options, "deal.create", undefined, row);
    return row;
  });
}

async function readDeal(tx: Tx, id: string, expectedRevision: number, deleted = false) {
  const ref = await tx.deal.findUnique({ where: { id }, select: { customerId: true } });
  if (!ref) throw new SettingsError("案件が見つかりません");
  await lockCustomer(tx, ref.customerId);
  const row = await tx.deal.findUniqueOrThrow({ where: { id } });
  checkRevision(row, expectedRevision);
  if (!!row.deletedAt !== deleted) throw new SettingsError("案件が見つかりません");
  return row;
}

export function updateDeal(db: Db, input: unknown, options: ActorOptions) {
  const { id, expectedRevision } = customerRevision.parse(input);
  const { expectedOn, ...fields } = dealSchema.parse(input);
  const data = { ...fields, expectedOn: dbDateOrNull(expectedOn) };
  return runInTransaction(db, async (tx) => {
    await customerActor(tx, options);
    const before = await readDeal(tx, id, expectedRevision);
    if (isUnchanged(before, data)) return before;
    await checkAssignee(tx, data.assigneeId, before.assigneeId);
    const row = await tx.deal.update({
      where: { id },
      data: { ...data, revision: { increment: 1 } },
    });
    await auditCustomer(tx, options, "deal.update", before, row);
    return row;
  });
}

export function changeDealMonth(db: Db, input: unknown, options: ActorOptions) {
  const { id, expectedRevision } = customerRevision.parse(input);
  const { expectedOn } = dealSchema.pick({ expectedOn: true }).required().parse(input);
  return runInTransaction(db, async (tx) => {
    await customerActor(tx, options);
    const before = await readDeal(tx, id, expectedRevision);
    const stage = await tx.dealStage.findUniqueOrThrow({ where: { id: before.stageId } });
    if (stage.kind === "won" || stage.kind === "lost")
      throw new SettingsError("受注・失注の案件の月は、ここでは変えられません");
    const change = { expectedOn: dbDateOrNull(expectedOn) };
    if (isUnchanged(before, change)) return before;
    const row = await tx.deal.update({
      where: { id },
      data: { ...change, revision: { increment: 1 } },
    });
    await auditCustomer(tx, options, "deal.update", before, row);
    return row;
  });
}

/** Moves a deal. With the stage it already has, corrects the date and the reason of its result. */
export function changeDealStage(db: Db, input: unknown, options: ActorOptions) {
  const { id, expectedRevision } = customerRevision.parse(input);
  const data = dealStageChangeSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    const before = await readDeal(tx, id, expectedRevision);
    await lockStages(tx);
    const stage = await tx.dealStage.findFirst({ where: { id: data.stageId, isActive: true } });
    if (!stage) throw new SettingsError("フェーズを選び直してください");
    const lost = stage.kind === "lost";
    const moved = stage.id !== before.stageId;
    const closedOn = data.closedOn ?? (moved ? todayInJapan() : fromDbDateOrNull(before.closedOn));
    const change = {
      stageId: stage.id,
      closedOn: lost || stage.kind === "won" ? dbDateOrNull(closedOn) : null,
      lossReason: lost ? (data.lossReason ?? null) : null,
      lossNote: lost ? data.lossNote : null,
    };
    if (isUnchanged(before, change)) return before;
    const row = await tx.deal.update({
      where: { id },
      data: { ...change, revision: { increment: 1 } },
    });
    if (moved) await recordStage(tx, id, before.stageId, stage.id, user.id);
    await auditCustomer(tx, options, moved ? "deal.stage" : "deal.update", before, row);
    return row;
  });
}

async function setDealDeleted(db: Db, input: unknown, options: ActorOptions, deleted: boolean) {
  const { id, expectedRevision } = customerRevision.parse(input);
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options, true);
    const before = await readDeal(tx, id, expectedRevision, !deleted);
    if (!deleted) {
      await lockStages(tx);
      if (!(await tx.dealStage.findFirst({ where: { id: before.stageId, isActive: true } })))
        throw new SettingsError("先にフェーズの使用を再開してください");
    }
    const row = await tx.deal.update({
      where: { id },
      data: { ...deletion(deleted ? user.id : null), revision: { increment: 1 } },
    });
    await auditCustomer(tx, options, deleted ? "deal.delete" : "deal.restore", before, row);
    if (!deleted)
      for (const feature of features)
        await feature.onDealRestore?.(tx, { dealId: id, actor: options.actor, userId: user.id });
    return row;
  });
}

export function deleteDeal(db: Db, input: unknown, options: ActorOptions) {
  return setDealDeleted(db, input, options, true);
}
export function restoreDeal(db: Db, input: unknown, options: ActorOptions) {
  return setDealDeleted(db, input, options, false);
}

/** The deals of each stage: the first `limit` of them, and the count and sum of all. */
export async function listDeals(
  db: Db,
  filters: {
    kind?: DealStageKind;
    assigneeId?: string;
    closedMonth?: string;
    limit?: number;
  } = {},
) {
  const { kind = "open", assigneeId, closedMonth, limit = 50 } = filters;
  const start =
    (kind === "won" || kind === "lost") && closedMonth
      ? ((closedMonth + "-01") as CalendarDate)
      : null;
  const where = {
    ...active,
    customer: active,
    ...(assigneeId && { assigneeId }),
    ...(start && {
      closedOn: { gte: toDbDate(start), lt: toDbDate(addMonthsClamped(start, 1)) },
    }),
  };
  const task = { orderBy: [{ dueOn: "asc" as const }, { id: "asc" as const }], take: 1 };
  const [stages, totals] = await Promise.all([
    db.dealStage.findMany({
      where: { kind, isActive: true },
      orderBy: [...stageOrder],
      include: {
        deals: {
          where,
          orderBy: [{ expectedOn: "asc" }, { id: "asc" }],
          take: limit,
          include: {
            customer: {
              select: {
                name: true,
                erasedAt: true,
                tasks: { where: { ...pending, dealId: null }, ...task },
              },
            },
            assignee: userName,
            tasks: { where: pending, ...task },
          },
        },
      },
    }),
    db.deal.groupBy({
      by: ["stageId"],
      where: { ...where, stage: { kind } },
      _count: { _all: true, amount: true },
      _sum: { amount: true },
    }),
  ]);
  const byStage = new Map(totals.map((row) => [row.stageId, row]));
  return stages.map(({ deals, ...stage }) => {
    const total = byStage.get(stage.id);
    const count = total?._count._all ?? 0;
    return {
      stage,
      count,
      totalAmount: total?._sum.amount ?? 0n,
      unknownCount: count - (total?._count.amount ?? 0),
      deals: deals.map(({ tasks, customer, ...deal }) => ({
        ...deal,
        customer: { name: customer.name, erasedAt: customer.erasedAt },
        // A task of the customer without a deal counts too (30 §4.1).
        nextTask:
          [...tasks, ...customer.tasks].sort((a, b) => a.dueOn.getTime() - b.dueOn.getTime())[0] ??
          null,
      })),
    };
  });
}
