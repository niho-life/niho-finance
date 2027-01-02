// Requires features: deal-profit
import {
  attachDealTargets,
  deleteDealRecord,
  detachDealTarget,
  fromDbDate,
  getDealProfit,
  listDealProfit,
  receiveDealFeeResults,
  saveDealItem,
  saveDealOrder,
  saveDealPlan,
  type DealProfitDetail,
} from "@niho-finance/db";
import { z } from "zod";
import { ApiError } from "../errors";
import { externalIdField, pageInput, pageOf, pageOutput, safeYen, yen } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";
import { dealsResource } from "../resources";

const access = { access: "dealProfit", feature: "dealProfit" } as const;
const read = { ...access, method: "GET", scope: "deals:read" } as const;
const write = { ...access, scope: "deals:write", status: 200 } as const;
const id = z.string().min(1).max(64);
const date = z.iso.date();
const revision = z.int().nonnegative();
const amount = yen.positive();
const nullableYen = yen.nullable();
const optionalId = id.nullish();
const deal = z.object({
  id,
  title: z.string(),
  customer: z.object({ id, name: z.string() }),
  stage: z.string(),
  assignee: z.string().nullable(),
  due: date.nullable(),
  completedOn: date.nullable(),
  taxBasis: z.enum(["exclusive", "inclusive"]),
  order: nullableYen,
  sales: yen,
  cost: yen.describe("原価に人件費は含みません"),
  outstanding: nullableYen,
  purchaseOutstanding: yen,
  plannedCost: nullableYen,
  workedMinutes: z.int(),
});
const value = (n: bigint | null) => (n === null ? null : safeYen(n));
function summary(d: Awaited<ReturnType<typeof listDealProfit>>["deals"][number], exempt: boolean) {
  return {
    id: d.id,
    title: d.title,
    customer: d.customer,
    stage: d.stage,
    assignee: d.assigneeId ? d.assignee : null,
    due: d.due,
    completedOn: d.completedOn,
    taxBasis: exempt ? ("inclusive" as const) : ("exclusive" as const),
    order: value(d.order),
    sales: safeYen(d.sales),
    cost: safeYen(d.cost - (d.labour?.cost ?? 0n)),
    outstanding: value(d.outstanding),
    purchaseOutstanding: safeYen(d.purchase),
    plannedCost: value(d.plannedCost),
    workedMinutes: d.labour?.minutes ?? 0,
  };
}
const list = defineOperation({
  ...read,
  name: "deals.list",
  summary: "案件の収支の一覧",
  path: "/deals",
  input: z.strictObject({
    status: z
      .enum(["active", "completed", "all"])
      .default("all")
      .describe("active は受注済みで未完了の案件"),
    ...pageInput,
  }),
  output: pageOutput(deal),
  async run(db, input) {
    const result = await listDealProfit(db, input);
    const page = pageOf(
      result.deals.sort((a, b) => a.id.localeCompare(b.id)),
      input,
      (d) => d.id,
    );
    return { ...page, items: page.items.map((d) => summary(d, result.exempt)) };
  },
});
const orderLine = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), id: id.optional(), name: z.string() }),
  z.strictObject({
    kind: z.literal("amount"),
    id: id.optional(),
    name: z.string(),
    quantity: z.string(),
    unit: z.string().nullish(),
    unitPrice: z.string(),
    taxCategoryCode: z.string(),
    amount: z.string().optional(),
  }),
]);
const orderFields = {
  dueOn: date.nullish(),
  lines: z.array(orderLine).min(1).max(100).optional(),
  pricesIncludeTax: z.boolean().optional(),
  orderedOn: date,
  title: z.string(),
  amount: amount.optional(),
  taxAmount: yen.nonnegative().optional(),
  orderNumber: z.string().nullish(),
  quoteId: optionalId,
  note: z.string().nullish(),
};
const itemFields = {
  kind: z.enum(["sales", "cost"]),
  occurredOn: date,
  description: z.string(),
  amount,
};
function validateOrder(value: { lines?: unknown; amount?: number }, ctx: z.RefinementCtx) {
  if (!value.lines && value.amount === undefined)
    ctx.addIssue({ code: "custom", path: ["amount"], message: "受注額を入力してください" });
}
const order = z.object({
  ...orderFields,
  amount,
  taxAmount: yen.nonnegative(),
  dueOn: date.nullable(),
  pricesIncludeTax: z.boolean(),
  lines: z.array(orderLine).nullable(),
  id,
  revision,
  orderNumber: z.string().nullable(),
  quoteId: id.nullable(),
  note: z.string().nullable(),
});
const item = z.object({ ...itemFields, id, revision });
const targetKind = z.enum(["invoice", "recurring", "journal"]);
const record = z.object({
  linkId: id.nullable(),
  kind: targetKind,
  id,
  type: z.string(),
  number: z.string(),
  title: z.string(),
  date,
  amount: yen,
  inheritedFrom: z.array(id),
});
function orderOutput(
  o: Omit<DealProfitDetail["orders"][number], "quote" | "revised" | "progress">,
) {
  return {
    id: o.id,
    revision: o.revision,
    orderedOn: fromDbDate(o.orderedOn),
    dueOn: o.dueOn ? fromDbDate(o.dueOn) : null,
    pricesIncludeTax: o.pricesIncludeTax,
    lines: order.shape.lines.parse(o.lines),
    title: o.title,
    amount: safeYen(o.amount),
    taxAmount: safeYen(o.taxAmount),
    orderNumber: o.orderNumber,
    quoteId: o.quoteId,
    note: o.note,
  };
}
function itemOutput(i: DealProfitDetail["items"][number]) {
  return {
    id: i.id,
    revision: i.revision,
    kind: itemFields.kind.parse(i.kind),
    occurredOn: fromDbDate(i.occurredOn),
    description: i.description,
    amount: safeYen(i.amount),
  };
}
const get = defineOperation({
  ...read,
  name: "deals.get",
  summary: "案件の収支",
  path: "/deals/{id}",
  input: z.strictObject({ id }),
  output: deal.extend({
    orders: z.array(order),
    items: z.array(item),
    records: z.array(record),
    planRevision: revision,
  }),
  async run(db, { id }) {
    const result = await getDealProfit(db, id);
    if (!result) throw new ApiError("not_found", "案件が見つかりません");
    return {
      ...summary(result.deal, result.exempt),
      planRevision: result.deal.planRevision,
      orders: result.orders.map(orderOutput),
      items: result.items.map(itemOutput),
      records: result.rows.map((r) => ({
        id: r.id,
        linkId: r.linkId ?? null,
        kind: r.kind,
        type: r.label,
        number: r.number,
        title: r.title,
        date: r.date,
        amount: safeYen(r.amount ?? r.allocated),
        inheritedFrom: r.inheritedFrom,
      })),
    };
  },
});
const orders = { ...write, entity: "deal_order", path: "/deals/{dealId}/orders", output: order };
const createOrder = defineOperation({
  ...orders,
  name: "deals.orders.create",
  summary: "受注の登録",
  method: "POST",
  status: 201,
  input: z.strictObject({ dealId: id, ...orderFields }).superRefine(validateOrder),
  async run(tx, { dealId, ...input }, context) {
    return orderOutput(await saveDealOrder(tx, dealId, input, context));
  },
});
const updateOrder = defineOperation({
  ...orders,
  name: "deals.orders.update",
  summary: "受注の変更",
  method: "PUT",
  path: orders.path + "/{id}",
  input: z
    .strictObject({ dealId: id, id, expectedRevision: revision, ...orderFields })
    .superRefine(validateOrder),
  async run(tx, { dealId, ...input }, context) {
    return orderOutput(await saveDealOrder(tx, dealId, input, context));
  },
});
const items = { ...write, entity: "deal_item", path: "/deals/{dealId}/items", output: item };
const createItem = defineOperation({
  ...items,
  name: "deals.items.create",
  summary: "売上・原価の登録",
  method: "POST",
  status: 201,
  input: z.strictObject({ dealId: id, ...itemFields }),
  async run(tx, { dealId, ...input }, context) {
    return itemOutput(await saveDealItem(tx, dealId, input, context));
  },
});
const updateItem = defineOperation({
  ...items,
  name: "deals.items.update",
  summary: "売上・原価の変更",
  method: "PUT",
  path: items.path + "/{id}",
  input: z.strictObject({ dealId: id, id, expectedRevision: revision, ...itemFields }),
  async run(tx, { dealId, ...input }, context) {
    return itemOutput(await saveDealItem(tx, dealId, input, context));
  },
});
function remove<K extends "order" | "item">(kind: K) {
  return defineOperation({
    ...write,
    name: `deals.${kind}s.delete` as const,
    summary: kind === "order" ? "受注の削除" : "売上・原価の削除",
    method: "POST",
    path: `/deals/{dealId}/${kind}s/{id}/delete`,
    entity: "deal_" + kind,
    input: z.strictObject({ dealId: id, id, expectedRevision: revision }),
    output: z.object({ id }),
    async run(tx, { dealId, ...input }, context) {
      await deleteDealRecord(tx, dealId, { kind, ...input }, context);
      return { id: input.id };
    },
  });
}
const plan = defineOperation({
  ...write,
  name: "deals.plan.update",
  summary: "予定の登録・変更",
  method: "PUT",
  path: "/deals/{dealId}/plan",
  entity: "deal_plan",
  input: z.strictObject({
    dealId: id,
    expectedRevision: revision.describe("今の planRevision。予定が無いときは 0"),
    dueOn: date.nullish(),
    completedOn: date.nullish(),
    plannedCost: yen.nonnegative().nullish(),
  }),
  output: z.object({ id, revision }),
  async run(tx, { dealId, ...input }, context) {
    const row = await saveDealPlan(
      tx,
      dealId,
      { ...input, plannedCost: input.plannedCost ?? "" },
      context,
    );
    return { id: dealId, revision: row.revision };
  },
});
const feeResults = defineOperation({
  ...write,
  name: "deals.feeResults.replace",
  summary:
    "成果報酬の受け取り。from 以後に確定した成果の全部を毎回送る。目印に氏名などの個人情報を入れない",
  method: "PUT",
  path: "/deals/{dealId}/fee-results",
  entity: "deal_fee",
  entityIdFrom: "dealId",
  input: z.strictObject({
    dealId: id,
    from: date,
    results: z
      .array(
        z.strictObject({
          externalId: externalIdField.describe("案件内で重ならない先方の番号"),
          occurredOn: date,
          label: z
            .string()
            .trim()
            .max(80)
            .optional()
            .describe("種類と番号だけ。目印に氏名などの個人情報を入れない"),
          baseAmount: amount.describe("もとになる金額（税抜・円）"),
        }),
      )
      .max(1000),
  }),
  output: z.object({
    added: revision,
    updated: revision,
    cancelled: revision,
    restored: revision,
    outOfRange: revision,
    unchanged: revision,
    invoiceId: id.nullable(),
  }),
  run(tx, { dealId, ...input }, context) {
    return receiveDealFeeResults(tx, dealId, input, context);
  },
});
const records = {
  ...write,
  entity: "deal_link",
  method: "POST",
  output: z.object({ id }),
} as const;
const attach = defineOperation({
  ...records,
  name: "deals.records.attach",
  summary: "書類・取引を付ける",
  path: "/deals/{dealId}/records",
  status: 201,
  input: z.strictObject({
    dealId: id,
    kind: targetKind,
    id,
    amount: amount.nullish(),
    purchaseOrderId: optionalId,
  }),
  async run(tx, { dealId, ...input }, context) {
    const [link] = await attachDealTargets(
      tx,
      dealId,
      [{ ...input, amount: input.amount ?? "" }],
      context,
    );
    return { id: link!.id };
  },
});
const detach = defineOperation({
  ...records,
  name: "deals.records.detach",
  summary: "書類・取引を外す",
  path: "/deals/{dealId}/records/{linkId}/detach",
  input: z.strictObject({ dealId: id, linkId: id }),
  async run(tx, { dealId, linkId }, context) {
    await detachDealTarget(tx, dealId, linkId, context);
    return { id: linkId };
  },
});
export const dealsOperations = {
  resource: dealsResource.resource,
  label: dealsResource.label,
  contents: dealsResource.contents,
  operations: [
    list,
    get,
    createOrder,
    updateOrder,
    remove("order"),
    createItem,
    updateItem,
    remove("item"),
    plan,
    feeResults,
    attach,
    detach,
  ],
} as const satisfies OperationGroup;
