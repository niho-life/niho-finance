// Requires features: deal-profit
import { features } from "./features";
import { Prisma } from "./prisma";
import { z } from "zod";
import { appendAuditLog, changedFields, type Db } from "./audit";
import type { ActorOptions } from "./actor-types";
import { isIntegrationActor } from "./integrations";
import { RevisionConflict, SettingsError } from "./errors";
import { newId } from "./ids";
import { toDbDate, todayInJapan } from "./dates";
import {
  idField,
  optionalIdField,
  requiredDate,
  optionalDate,
  requiredText,
  optionalText,
  positiveYen,
  nonNegativeYen,
} from "./schema-fields";
import { lockSettings, runInTransaction, type Tx } from "./transaction";
import {
  canHandleDealProfit,
  DEAL_PROFIT_ACCESS_MESSAGE,
  resolveUserAccess,
  roleAtLeast,
} from "./users";
import { updateDeal } from "./deals";
import { invoiceNet } from "./deal-profit";

/**
 * 案件と粗利のロックは、会計期間や書類のロックより先に取る。複数の案件は一度に渡す。
 * `copy`: 書類の複製（案件の権限は見ない）。`claim`: 申請の承認（申請した人が案件を選び済み）。
 */
export async function lockProfitWrite(
  tx: Tx,
  dealId: string | string[],
  options: ActorOptions,
  carry?: "copy" | "claim",
) {
  const [company] = await tx.$queryRaw<
    { enabled: boolean }[]
  >`SELECT customers_enabled AND deal_profit_enabled AS enabled FROM company ORDER BY created_at LIMIT 1 FOR SHARE`;
  if (!company?.enabled && carry) return null;
  let userId: string | null = null;
  if (carry || !isIntegrationActor(options.actor)) {
    await tx.$queryRaw`SELECT id FROM app_user WHERE email = ${options.actor.trim().toLowerCase()} FOR SHARE`;

    const access = await resolveUserAccess(tx, options.actor);
    if (
      access.state !== "registered" ||
      (carry === "copy" && !roleAtLeast(access.user.role, "accountant")) ||
      (!carry && !canHandleDealProfit({ ...access.user, payrollOnly: access.payrollOnly }))
    )
      throw new SettingsError(DEAL_PROFIT_ACCESS_MESSAGE);
    userId = access.user.id;
  }
  if (!company?.enabled) throw new SettingsError("受注・粗利をオンにしてください");
  if (dealId.length) {
    const deals = await tx.$queryRaw<
      { id: string }[]
    >`SELECT d.id FROM deal d JOIN customer c ON c.id=d.customer_id WHERE d.id IN (${Prisma.join([dealId].flat())}) AND d.deleted_at IS NULL AND c.deleted_at IS NULL AND c.erased_at IS NULL ORDER BY d.id FOR SHARE OF c FOR UPDATE OF d`;
    if (!deals.length && carry === "claim") return null;
    if (!deals.length) throw new SettingsError("案件が見つかりません");
  }
  await lockSettings(tx, "dealProfit");
  return userId;
}

export function profitWrite<T>(
  db: Db,
  dealId: string,
  options: ActorOptions,
  run: (tx: Tx, userId: string | null) => Promise<T>,
) {
  return runInTransaction(db, async (tx) => {
    if (!dealId) throw new SettingsError("案件が見つかりません");
    const userId = await lockProfitWrite(tx, dealId, options);
    return run(tx, userId);
  });
}

type Entity =
  "deal_order" | "deal_item" | "deal_plan" | "deal_link" | "deal_fee" | "deal_fee_result";
export async function auditProfit(
  tx: Tx,
  actor: string,
  entity: Entity,
  id: string,
  before: object | undefined,
  after: object,
  action = before ? "update" : "create",
) {
  const fields = changedFields({ before, after }).filter(
    (k) => !["id", "revision", "createdAt", "createdById"].includes(k),
  );
  const values = (row: object) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([k]) =>
          ![
            "title",
            "description",
            "note",
            "orderNumber",
            "baseName",
            "itemName",
            "label",
            "createdAt",
            "revision",
          ].includes(k),
      ),
    );
  await appendAuditLog(tx, {
    actor,
    entity,
    entityId: id,
    action: entity + "." + action,
    ...(before && { before: values(before) }),
    after: { ...values(after), changedFields: fields },
  });
}

const version = {
  id: optionalIdField("記録"),
  expectedRevision: z.coerce.number().int().nonnegative().default(0),
};
const orderSchema = z.object({
  ...version,
  orderedOn: requiredDate("受注日"),
  title: requiredText("件名"),
  amount: positiveYen("受注額"),
  taxAmount: nonNegativeYen("消費税", { emptyAs: 0n }),
  orderNumber: optionalText("注文番号", 100),
  quoteId: optionalIdField("見積書"),
  note: optionalText("メモ"),
});
const itemSchema = z.object({
  ...version,
  kind: z.enum(["sales", "cost"]),
  occurredOn: requiredDate("日付"),
  description: requiredText("内容"),
  amount: positiveYen("金額"),
});
const planSchema = z.object({
  expectedRevision: version.expectedRevision,
  dueOn: optionalDate("納期"),
  plannedCost: nonNegativeYen("原価の予算", { emptyAs: null }),
  completedOn: optionalDate("完了日"),
});
export function checkVersion(row: { revision: number } | null, expected: number) {
  if ((row?.revision ?? 0) !== expected) throw new RevisionConflict("画面を読み込み直してください");
}
export function saveDealOrder(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, createdById) => {
    const { id, expectedRevision, orderedOn, ...fields } = orderSchema.parse(input);
    const before = id
      ? await tx.dealOrder.findFirst({ where: { id, dealId, deletedAt: null } })
      : null;
    if (id && !before) throw new SettingsError("受注が見つかりません");
    checkVersion(before, expectedRevision);
    if (fields.quoteId && fields.quoteId !== before?.quoteId) {
      const quote = await tx.invoice.findFirst({
        where: { id: fields.quoteId, docType: "quote", status: { in: ["issued", "sent"] } },
      });
      if (!quote) throw new SettingsError("発行済みの見積書を選んでください");
      const net = invoiceNet(quote);
      if (net !== fields.amount || quote.total - net !== fields.taxAmount)
        throw new SettingsError("見積書の金額を確認してください");
    }
    if (before && before.amount > fields.amount && !fields.note)
      throw new SettingsError("減額の理由をメモに入力してください");
    const data = { ...fields, orderedOn: toDbDate(orderedOn) };
    if (before && !changedFields({ before, after: { ...before, ...data } }).length) return before;
    const row = before
      ? await tx.dealOrder.update({
          where: { id: before.id },
          data: { ...data, revision: { increment: 1 } },
        })
      : await tx.dealOrder.create({ data: { ...data, dealId, id: newId(), createdById } });
    await auditProfit(tx, options.actor, "deal_order", row.id, before ?? undefined, row);
    return row;
  });
}
export function saveDealItem(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, createdById) => {
    const { id, expectedRevision, occurredOn, ...fields } = itemSchema.parse(input);
    const before = id
      ? await tx.dealItem.findFirst({ where: { id, dealId, deletedAt: null } })
      : null;
    if (id && !before) throw new SettingsError("記録が見つかりません");
    checkVersion(before, expectedRevision);
    const data = { ...fields, occurredOn: toDbDate(occurredOn) };
    if (before && !changedFields({ before, after: { ...before, ...data } }).length) return before;
    const row = before
      ? await tx.dealItem.update({
          where: { id: before.id },
          data: { ...data, revision: { increment: 1 } },
        })
      : await tx.dealItem.create({ data: { ...data, dealId, id: newId(), createdById } });
    await auditProfit(tx, options.actor, "deal_item", row.id, before ?? undefined, row);
    return row;
  });
}
export function saveDealEdit(
  db: Db,
  dealId: string,
  fields: Record<string, string>,
  options: ActorOptions,
) {
  // 顧客を先にロックする。案件のロック後に顧客の共有ロックを昇格させない。
  return runInTransaction(db, async (tx) => {
    await updateDeal(
      tx,
      { ...fields, id: dealId, expectedRevision: Number(fields.dealRevision) },
      options,
    );
    await saveDealPlan(tx, dealId, fields, options);
  });
}

export function saveDealPlan(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, createdById) => {
    if (input && typeof input === "object" && "hoursRevision" in input) {
      const save = features.find((f) => f.saveDealHours)?.saveDealHours;
      if (!save) throw new SettingsError("工数をオンにしてください");
      await save(tx, dealId, input, options);
    }
    const { expectedRevision, dueOn, plannedCost, completedOn } = planSchema.parse(input);
    if (completedOn && completedOn > todayInJapan())
      throw new SettingsError("完了日は今日以前にしてください");
    const before = await tx.dealPlan.findUnique({ where: { dealId } });
    checkVersion(before?.deletedAt ? null : before, expectedRevision);
    const data = {
      dueOn: dueOn ? toDbDate(dueOn) : null,
      plannedCost,
      completedOn: completedOn ? toDbDate(completedOn) : null,
      deletedAt: null,
      deletedById: null,
    };
    if (before && !changedFields({ before, after: { ...before, ...data } }).length) return before;
    const row = before
      ? await tx.dealPlan.update({
          where: { dealId },
          data: { ...data, revision: { increment: 1 } },
        })
      : await tx.dealPlan.create({ data: { ...data, dealId, createdById } });
    await auditProfit(tx, options.actor, "deal_plan", dealId, before ?? undefined, row);
    return row;
  });
}
export function deleteDealRecord(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, deletedById) => {
    const { id, kind, expectedRevision } = z
      .object({ ...version, id: idField("記録"), kind: z.enum(["order", "item", "plan"]) })
      .parse(input);
    if (kind === "plan" && id !== dealId) throw new SettingsError("予定が見つかりません");
    const data = { deletedById, deletedAt: new Date(), revision: { increment: 1 } };
    const where = { id, dealId, deletedAt: null };
    const before =
      kind === "order"
        ? await tx.dealOrder.findFirst({ where })
        : kind === "item"
          ? await tx.dealItem.findFirst({ where })
          : await tx.dealPlan.findFirst({ where: { dealId, deletedAt: null } });
    if (!before) throw new SettingsError("記録が見つかりません");
    checkVersion(before, expectedRevision);
    const after =
      kind === "order"
        ? await tx.dealOrder.update({ where: { id }, data })
        : kind === "item"
          ? await tx.dealItem.update({ where: { id }, data })
          : await tx.dealPlan.update({ where: { dealId }, data });
    await auditProfit(tx, options.actor, `deal_${kind}`, id, before, after, "delete");
  });
}
