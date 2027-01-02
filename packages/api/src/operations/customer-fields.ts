import {
  active,
  visibleCustomer,
  userName,
  customerAliases,
  lockCustomer,
  mergedCustomerId,
  findByExternalId,
  listExternalIds,
  setExternalId,
  customerHandlerId,
  type Db,
  type Tx,
  Prisma,
  fromDbDate,
  fromDbDateOrNull,
  CUSTOMER_KIND_LABELS,
  CUSTOMER_RECORD_KIND_LABELS,
  DEAL_STAGE_KIND_LABELS,
  DEAL_LOSS_REASON_LABELS,
} from "@niho-finance/db";
import { z } from "zod";
import { ApiError } from "../errors";
import { externalIdField, pageInput, updated, yen, safeYen } from "../fields";
import { type OperationContext } from "../operation";

export const id = z.string().min(1);
const text = z.string().nullable();
const user = z.object({ id, name: text, email: z.string() }).meta({ id: "CustomerUser" });
const kind = z.enum(Object.keys(CUSTOMER_KIND_LABELS) as (keyof typeof CUSTOMER_KIND_LABELS)[]);
const recordKind = z.enum(
  Object.keys(CUSTOMER_RECORD_KIND_LABELS) as (keyof typeof CUSTOMER_RECORD_KIND_LABELS)[],
);
const stageKind = z.enum(
  Object.keys(DEAL_STAGE_KIND_LABELS) as (keyof typeof DEAL_STAGE_KIND_LABELS)[],
);
const reason = z.enum(
  Object.keys(DEAL_LOSS_REASON_LABELS) as (keyof typeof DEAL_LOSS_REASON_LABELS)[],
);
const revision = z.int().positive();
const timestamps = {
  id,
  externalId: text,
  revision,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};
const person = { name: z.string(), nameKana: text, phone: text, mobile: text, email: text };
const basic = { ...person, kind, address: text, source: text };
export const contact = z
  .strictObject({ ...person, role: text })
  .partial()
  .required({ name: true });
export const contactOutput = z
  .object({ ...person, role: text, id, revision })
  .meta({ id: "CustomerContact" });
export const customerOutput = z
  .object({
    ...timestamps,
    ...basic,
    memo: text,
    assignee: user.nullable(),
    partnerId: text,
    contacts: z.array(contactOutput),
  })
  .meta({ id: "Customer" });
export const recordOutput = z
  .object({
    ...timestamps,
    customerId: id,
    dealId: text,
    contactId: text,
    kind: recordKind,
    occurredAt: z.iso.datetime(),
    content: z.string(),
    recordedBy: user.nullable(),
    integration: text,
  })
  .meta({ id: "CustomerRecord" });
export const taskOutput = z
  .object({
    ...timestamps,
    customerId: id,
    dealId: text,
    content: z.string(),
    dueOn: z.iso.date(),
    assignee: user,
    doneAt: z.iso.datetime().nullable(),
    doneBy: user.nullable(),
  })
  .meta({ id: "CustomerTask" });
const stage = z.object({ id, name: z.string(), kind: stageKind }).meta({ id: "CustomerDealStage" });
export const stageOutput = stage.extend({ isActive: z.boolean() }).meta({ id: "CustomerStage" });
export const dealOutput = z
  .object({
    ...timestamps,
    customerId: id,
    title: z.string(),
    stage,
    amount: yen.nullable(),
    expectedOn: z.iso.date().nullable(),
    assignee: user.nullable(),
    closedOn: z.iso.date().nullable(),
    lossReason: reason.nullable(),
    lossNote: text,
    memo: text,
  })
  .meta({ id: "CustomerDeal" });

export const expected = { expectedRevision: revision.optional() };
export const byId = z.strictObject({ id, ...expected });
export const number = { externalId: externalIdField.nullable().optional() };
export const paging = { ...pageInput, ...updated };
export const customerRef = {
  customerId: id.optional(),
  customerExternalId: externalIdField.optional(),
};
export const dealRef = {
  dealId: id.nullable().optional(),
  dealExternalId: externalIdField.nullable().optional(),
};
const assignee = {
  assigneeId: id.nullable().optional(),
  assigneeEmail: z.email().nullable().optional(),
};
export const customerFields = z
  .strictObject({ ...basic, ...assignee })
  .partial()
  .required({ kind: true, name: true });
export const customerInput = customerFields.extend({ memo: text.optional() });
export const recordInput = z.strictObject({
  kind: recordKind.optional(),
  occurredAt: z.iso.datetime().optional(),
  content: z.string(),
  ...number,
});
export const taskInput = z.strictObject({
  content: z.string().optional(),
  dueOn: z.iso.date(),
  ...assignee,
});
export const dealInput = z.strictObject({
  title: z.string(),
  amount: yen.nullable().optional(),
  expectedOn: z.iso.date().nullable().optional(),
  ...assignee,
  memo: text.optional(),
});
export const stageInput = z.strictObject({
  stageId: id,
  closedOn: z.iso.date().nullable().optional(),
  lossReason: reason.nullable().optional(),
  lossNote: text.optional(),
});

type Entity = "customer" | "customer_record" | "customer_task" | "deal";
export const read = {
  method: "GET",
  access: "customers",
  feature: "customers",
  scope: "customers:read",
} as const;
export function write(
  entity: Entity | "customer_contact",
  method: "POST" | "PATCH" | "PUT" = "POST",
  status: 200 | 201 = 200,
) {
  return {
    access: "customers",
    feature: "customers",
    scope: "customers:write",
    method,
    status,
    entity,
  } as const;
}
export const missing = (): never => {
  throw new ApiError("not_found", "対象が見つかりません");
};
export const invalid = (message: string): never => {
  throw new ApiError("invalid_request", message);
};
export function one<T>(a: T | undefined, b: T | undefined) {
  if (a !== undefined && b !== undefined) invalid("指定はどちらか一方にしてください");
  return a ?? b;
}
export async function assigneeId(
  tx: Tx,
  input: { assigneeEmail?: string | null | undefined; assigneeId?: string | null | undefined },
  current: string | null = null,
) {
  const { assigneeEmail, assigneeId } = input;
  one(assigneeId, assigneeEmail);
  if (assigneeEmail) return customerHandlerId(tx, assigneeEmail);
  return assigneeEmail === null || assigneeId === null ? null : (assigneeId ?? current);
}
export async function currentCustomer(db: Db, id: string, numbered = false) {
  const target = (await mergedCustomerId(db, id)) ?? id;
  const customer = await db.customer.findUnique({ where: { id: target } });
  if (customer?.erasedAt && numbered)
    throw new ApiError("conflict", "この顧客の個人情報は消去されています");
  if (!customer || customer.deletedAt || customer.erasedAt) return missing();
  return customer;
}
export async function customerId(
  db: Db,
  input: { customerId?: string | undefined; customerExternalId?: string | undefined },
  context: OperationContext,
  writing = false,
) {
  const { customerId, customerExternalId } = input;
  one(customerId, customerExternalId);
  if (customerExternalId) {
    const found = await findByExternalId(
      db,
      { integrationId: context.integrationId, entity: "customer" },
      customerExternalId,
    );
    if (!found) return writing ? missing() : "";
    return (await currentCustomer(db, found, writing)).id;
  }
  if (customerId) return (await currentCustomer(db, customerId)).id;
  if (writing) invalid("顧客を指定してください");
  return undefined;
}
export async function dealId(
  db: Db,
  input: { dealId?: string | null | undefined; dealExternalId?: string | null | undefined },
  context: OperationContext,
  current: string | null = null,
) {
  const { dealId, dealExternalId } = input;
  one(dealId, dealExternalId);
  if (dealExternalId)
    return (
      (await findByExternalId(
        db,
        { integrationId: context.integrationId, entity: "deal" },
        dealExternalId,
      )) ?? missing()
    );
  return dealExternalId === null || dealId === null ? null : (dealId ?? current);
}
export const visible = { ...active, customer: visibleCustomer };
export const taskVisible = {
  ...visible,
  OR: [{ doneAt: { not: null } }, { dealId: null }, { deal: active }],
};
export const contactSelect = {
  id: true,
  revision: true,
  name: true,
  nameKana: true,
  role: true,
  phone: true,
  mobile: true,
  email: true,
} as const;
const includes = {
  customer: {
    assignee: userName,
    contacts: { where: active, orderBy: { id: "asc" }, select: contactSelect },
  },
  customer_record: { createdBy: userName, integration: { select: { name: true } } },
  customer_task: { assignee: userName, doneBy: userName },
  deal: { assignee: userName, stage: { select: { id: true, name: true, kind: true } } },
} as const;

async function readRows(db: Db, entity: Entity, ids: string[], context: OperationContext) {
  const where = { id: { in: ids } };
  const args = { orderBy: { id: "asc" } } as const;
  const aliases = entity === "customer" ? await customerAliases(db, ids) : [];
  const numbers = await listExternalIds(db, { integrationId: context.integrationId, entity }, [
    ...ids,
    ...aliases.map((a) => a.id),
  ]);
  for (const alias of aliases) {
    const n = numbers.get(alias.id);
    if (n && !numbers.has(alias.target)) numbers.set(alias.target, n);
  }
  function base(row: { id: string; createdAt: Date; updatedAt: Date }) {
    return {
      externalId: numbers.get(row.id) ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
  switch (entity) {
    case "customer":
      return (
        await db.customer.findMany({
          ...args,
          where: { ...where, ...visibleCustomer },
          include: includes.customer,
        })
      ).map((r) => customerOutput.parse({ ...r, ...base(r) }));
    case "customer_record":
      return (
        await db.customerRecord.findMany({
          ...args,
          where: { ...where, ...visible },
          include: includes.customer_record,
        })
      ).map((r) =>
        recordOutput.parse({
          ...r,
          ...base(r),
          occurredAt: r.occurredAt.toISOString(),
          recordedBy: r.createdBy,
          integration: r.integration?.name ?? null,
        }),
      );
    case "customer_task":
      return (
        await db.customerTask.findMany({
          ...args,
          where: { ...where, ...taskVisible },
          include: includes.customer_task,
        })
      ).map((r) =>
        taskOutput.parse({
          ...r,
          ...base(r),
          dueOn: fromDbDate(r.dueOn),
          doneAt: r.doneAt?.toISOString() ?? null,
        }),
      );
    case "deal":
      return (
        await db.deal.findMany({ ...args, where: { ...where, ...visible }, include: includes.deal })
      ).map((r) =>
        dealOutput.parse({
          ...r,
          ...base(r),
          amount: r.amount === null ? null : safeYen(r.amount),
          expectedOn: fromDbDateOrNull(r.expectedOn),
          closedOn: fromDbDateOrNull(r.closedOn),
        }),
      );
  }
}
export async function get<E extends Entity>(
  db: Db,
  entity: E,
  id: string,
  context: OperationContext,
): Promise<Output[E]> {
  return ((await readRows(db, entity, [id], context))[0] ?? missing()) as Output[E];
}

type Output = {
  customer: z.output<typeof customerOutput>;
  customer_record: z.output<typeof recordOutput>;
  customer_task: z.output<typeof taskOutput>;
  deal: z.output<typeof dealOutput>;
};
export async function list<E extends Entity>(
  db: Db,
  entity: E,
  input: { limit: number; after?: string | undefined; updatedFrom?: string | undefined },
  context: OperationContext,
  filters:
    | Prisma.CustomerWhereInput
    | Prisma.CustomerRecordWhereInput
    | Prisma.CustomerTaskWhereInput
    | Prisma.DealWhereInput,
) {
  const { after, limit, updatedFrom } = input;
  const args = { select: { id: true }, orderBy: { id: "asc" }, take: limit + 1 } as const;
  const where = { ...filters, ...(updatedFrom && { updatedAt: { gte: new Date(updatedFrom) } }) };
  const query = (id: Prisma.StringFilter | string | undefined) => {
    const filter = { ...where, ...(id && { AND: [{ id }] }) };
    switch (entity) {
      case "customer":
        return db.customer.findMany({
          ...args,
          where: { ...filter, ...visibleCustomer } as Prisma.CustomerWhereInput,
        });
      case "customer_record":
        return db.customerRecord.findMany({
          ...args,
          where: { ...filter, ...visible } as Prisma.CustomerRecordWhereInput,
        });
      case "customer_task":
        return db.customerTask.findMany({
          ...args,
          where: { ...filter, ...taskVisible } as Prisma.CustomerTaskWhereInput,
        });
      case "deal":
        return db.deal.findMany({
          ...args,
          where: { ...filter, ...visible } as Prisma.DealWhereInput,
        });
    }
  };
  if (after !== undefined && !(await query(after)).length)
    invalid("続きの位置が見つかりません。after を付けずに読み直してください");
  const rows = await query(after !== undefined ? { gt: after } : undefined);
  const ids = rows.slice(0, limit).map((row) => row.id);
  return {
    items: (await readRows(db, entity, ids, context)) as Output[E][],
    next: rows.length > limit ? (ids.at(-1) ?? null) : null,
  };
}

export async function setNumber(
  tx: Tx,
  entity: "customer" | "deal",
  id: string,
  externalId: string | null | undefined,
  context: OperationContext,
) {
  if (externalId === undefined || (await get(tx, entity, id, context)).externalId === externalId)
    return;
  const kind = { integrationId: context.integrationId, entity };
  if (entity === "customer") {
    for (const alias of await customerAliases(tx, [id]))
      await setExternalId(tx, kind, alias.id, null, context);
  }
  await setExternalId(tx, kind, id, externalId, context);
  const data = { updatedAt: new Date() };
  if (entity === "customer") await tx.customer.update({ where: { id }, data });
  else await tx.deal.update({ where: { id }, data });
}

export async function lockChild(tx: Tx, entity: Exclude<Entity, "customer">, id: string) {
  const table = {
    customer_record: Prisma.sql`customer_record`,
    customer_task: Prisma.sql`customer_task`,
    deal: Prisma.sql`deal`,
  }[entity];
  const ref = await tx.$queryRaw<
    { customer_id: string }[]
  >`SELECT customer_id FROM ${table} WHERE id=${id}`;
  if (!ref.length) return missing();
  const customer = await currentCustomer(tx, ref[0]!.customer_id);
  await lockCustomer(tx, customer.id);
  await tx.$queryRaw`SELECT id FROM ${table} WHERE id=${id} FOR UPDATE`;
}

export async function numberedId(
  db: Db,
  entity: "customer" | "deal",
  externalId: string | undefined,
  context: OperationContext,
) {
  if (!externalId) return undefined;
  const found = await findByExternalId(
    db,
    { integrationId: context.integrationId, entity },
    externalId,
  );
  if (!found) return "";
  return entity === "customer" ? (await currentCustomer(db, found)).id : found;
}
