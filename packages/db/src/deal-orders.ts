// Requires features: deal-profit
import { features } from "./features";
import {
  computeInvoiceTotals,
  formatQuantity,
  parseQuantity,
  parseUnitPrice,
  type OrderLine,
  type CalendarDate,
} from "@niho-finance/ledger";
import { loadTaxRules } from "./tax-rules";
import { lockOrders, orderLines, orderRecords, quoteFamily } from "./order-documents";
import { Prisma } from "./prisma";
import { z } from "zod";
import { appendAuditLog, changedFields, type Db } from "./audit";
import type { ActorOptions } from "./actor-types";
import { isIntegrationActor } from "./integrations";
import { RevisionConflict, SettingsError } from "./errors";
import { newId } from "./ids";
import { fromDbDate, toDbDate, todayInJapan } from "./dates";
import {
  booleanField,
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
      Object.entries(row)
        .filter(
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
        )
        .map(([k, v]) => [
          k,
          k === "lines" && Array.isArray(v)
            ? (v as OrderLine[]).map((line) =>
                line.kind === "text"
                  ? { id: line.id }
                  : {
                      id: line.id,
                      quantity: line.quantity,
                      unitPrice: line.unitPrice,
                      taxCategoryCode: line.taxCategoryCode,
                    },
              )
            : v,
        ]),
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
const orderAmount = positiveYen("受注額");
const orderTax = nonNegativeYen("消費税", { emptyAs: 0n });
const orderSchema = z.object({
  ...version,
  orderedOn: requiredDate("受注日"),
  title: requiredText("件名"),
  dueOn: optionalDate("納期").optional(),
  pricesIncludeTax: booleanField("単価の税").optional(),
  lines: z
    .array(
      z.discriminatedUnion("kind", [
        z.object({
          id: idField("明細").optional(),
          kind: z.literal("text"),
          name: requiredText("品名"),
        }),
        z.object({
          id: idField("明細").optional(),
          kind: z.literal("amount"),
          name: requiredText("品名"),
          quantity: z.string(),
          unit: optionalText("単位", 20),
          unitPrice: z.string(),
          taxCategoryCode: z.string(),
        }),
      ]),
    )
    .min(1)
    .max(100)
    .optional(),
  amount: z.unknown().optional(),
  taxAmount: z.unknown().optional(),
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
async function calculateOrder(
  tx: Tx,
  dealId: string,
  date: CalendarDate,
  include: boolean,
  lines: NonNullable<z.output<typeof orderSchema>["lines"]>,
  id?: string,
) {
  const previous = id ? (await orderRecords(tx, [id]))[0] : undefined;
  const existing = new Set(previous?.lines.map((line) => line.id));
  const used = new Set<string>();
  const normalized = lines.map((line, index) => {
    if (line.id && (!existing.has(line.id) || used.has(line.id)))
      throw new SettingsError("受注の明細を選び直してください");
    const key = line.id ?? newId();
    used.add(key);
    if (line.kind === "text") return { ...line, id: key };
    const quantity = parseQuantity(line.quantity);
    const unitPrice = parseUnitPrice(line.unitPrice);
    if (!quantity)
      throw new SettingsError("数量を確認してください", { field: "lines." + index + ".quantity" });
    if (unitPrice === null)
      throw new SettingsError("単価を確認してください", { field: "lines." + index + ".unitPrice" });
    return { ...line, id: key, quantity, unitPrice };
  });
  const amounts = normalized.filter((line) => line.kind === "amount");
  if (!amounts.length) throw new SettingsError("金額のある行を 1 行以上入れてください");
  for (const row of previous?.progress.rows ?? []) {
    const delivery = row.delivery + row.deliveryDraft;
    const billed = row.billed + row.billingDraft;
    const minimum = delivery > billed ? delivery : billed;
    if (!minimum) continue;
    const line = amounts.find((l) => l.id === row.line.id);
    if (
      !line ||
      line.name !== row.line.name ||
      line.unit !== row.line.unit ||
      String(line.unitPrice) !== row.line.unitPrice ||
      line.taxCategoryCode !== row.line.taxCategoryCode ||
      include !== previous?.order.pricesIncludeTax ||
      line.quantity < minimum
    )
      throw new SettingsError("書類にある明細を確認してください");
  }
  const deal = await tx.deal.findUniqueOrThrow({
    where: { id: dealId },
    select: {
      customer: {
        select: {
          partner: {
            select: { invoiceRounding: true, mergedInto: { select: { invoiceRounding: true } } },
          },
        },
      },
    },
  });
  const partner = deal.customer.partner;
  const company = await tx.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { invoiceRounding: true },
  });
  const totals = computeInvoiceTotals(amounts, {
    issueDate: date,
    pricesIncludeTax: include,
    rounding:
      (partner?.mergedInto ?? partner)?.invoiceRounding ?? company?.invoiceRounding ?? "truncate",
    taxRules: await loadTaxRules(tx),
  });
  const amount = totals.rates.reduce((sum, r) => sum + r.amountExclusive, 0n);
  if (amount <= 0n) throw new SettingsError("受注額は 1 円以上にしてください");
  let index = 0;
  const stored: OrderLine[] = normalized.map((line) =>
    line.kind === "text"
      ? line
      : {
          ...line,
          quantity: formatQuantity(line.quantity),
          unitPrice: String(line.unitPrice),
          amount: String(totals.lineAmounts[index++]),
        },
  );
  return { lines: stored, amount, taxAmount: totals.total - amount };
}
export function saveDealOrder(db: Db, dealId: string, input: unknown, options: ActorOptions) {
  return profitWrite(db, dealId, options, async (tx, createdById) => {
    const {
      id,
      expectedRevision,
      orderedOn,
      lines: sent,
      dueOn,
      pricesIncludeTax,
      amount,
      taxAmount,
      ...fields
    } = orderSchema.parse(input);

    if (id) await lockOrders(tx, [id]);
    const before = id
      ? await tx.dealOrder.findFirst({ where: { id, dealId, deletedAt: null } })
      : null;
    if (id && !before) throw new SettingsError("受注が見つかりません");
    checkVersion(before, expectedRevision);
    if (before && input && typeof input === "object" && !("quoteId" in input))
      fields.quoteId = before.quoteId;
    if (before?.lines && fields.quoteId !== before.quoteId)
      throw new SettingsError("受注の見積書は変更できません");

    // 明細を送らない更新: 額は明細で決まるので変えられない。納期と単価の税は今の明細で計算し直す。
    if (before?.lines && !sent) {
      if (amount !== undefined && orderAmount.parse(amount) !== before.amount)
        throw new SettingsError("受注額は明細で変更してください", { field: "amount" });
      if (taxAmount !== undefined && orderTax.parse(taxAmount) !== before.taxAmount)
        throw new SettingsError("消費税は明細で変更してください", { field: "taxAmount" });
    }
    const lines =
      sent ??
      (before?.lines && (dueOn !== undefined || pricesIncludeTax !== undefined)
        ? orderLines(before.lines)
        : undefined);

    const include = pricesIncludeTax ?? before?.pricesIncludeTax ?? false;
    const date = dueOn === undefined ? (before?.dueOn ?? null) : dueOn ? toDbDate(dueOn) : null;
    const totals = lines
      ? await calculateOrder(
          tx,
          dealId,
          date ? fromDbDate(date) : orderedOn,
          include,
          lines,
          id ?? undefined,
        )
      : before?.lines
        ? { amount: before.amount, taxAmount: before.taxAmount }
        : {
            amount: orderAmount.parse(amount),
            taxAmount: orderTax.parse(taxAmount),
          };
    if (fields.quoteId && (fields.quoteId !== before?.quoteId || (lines && !before?.lines))) {
      const family = await quoteFamily(tx, fields.quoteId);
      if (!family.length) throw new SettingsError("発行済みの見積書を選んでください");
      await tx.$queryRaw`SELECT id FROM invoice WHERE id IN (${Prisma.join(family)}) ORDER BY id FOR UPDATE`;
      const quote = await tx.invoice.findFirst({
        where: { id: fields.quoteId, docType: "quote", status: { in: ["issued", "sent"] } },
      });
      if (!quote) throw new SettingsError("発行済みの見積書を選んでください");
      if (
        await tx.dealOrder.findFirst({
          where: { quoteId: { in: family }, deletedAt: null, id: { not: id ?? undefined } },
        })
      )
        throw new SettingsError("この見積書は受注になっています");
      if (lines) {
        const deliveries = await tx.invoice.findMany({
          where: { docType: "delivery", sourceInvoiceId: { in: family } },
          select: { id: true },
        });
        const sources = [...family, ...deliveries.map((d) => d.id)];
        if (
          await tx.invoice.findFirst({
            where: {
              status: { not: "void" },
              docType: { in: ["invoice", "delivery"] },
              OR: [
                { sourceInvoiceId: { in: sources } },
                { consolidationSources: { some: { sourceId: { in: sources } } } },
              ],
            },
          })
        )
          throw new SettingsError("見積書から納品書か請求書を作成済みです");
      } else if (
        invoiceNet(quote) !== totals.amount ||
        quote.total - totals.amount !== totals.taxAmount
      )
        throw new SettingsError("見積書の金額を確認してください");
    }
    if (before && before.amount > totals.amount && !fields.note)
      throw new SettingsError("減額の理由をメモに入力してください");
    const data = {
      ...fields,
      ...totals,
      pricesIncludeTax: before?.lines && !lines ? before.pricesIncludeTax : include,
      dueOn: before?.lines && !lines ? before.dueOn : date,
      orderedOn: toDbDate(orderedOn),
    };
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
    if (kind === "order") {
      await lockOrders(tx, [id]);
      if ((await orderRecords(tx, [id]))[0]?.documents.length)
        throw new SettingsError("書類がある受注は削除できません");
    }
    const after =
      kind === "order"
        ? await tx.dealOrder.update({ where: { id }, data })
        : kind === "item"
          ? await tx.dealItem.update({ where: { id }, data })
          : await tx.dealPlan.update({ where: { dealId }, data });
    await auditProfit(tx, options.actor, `deal_${kind}`, id, before, after, "delete");
  });
}
