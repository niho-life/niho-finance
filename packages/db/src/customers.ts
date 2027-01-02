// Requires features: customers
import { features } from "./features";
import { appendAuditLog, changedFields, type Db } from "./audit";
import type { ActorOptions } from "./actor-types";
import {
  customerContactSchema,
  customerSchema,
  customerRevision,
  isPhoneLike,
  normalizeCustomerText,
} from "./customer-schemas";
import { integrationIdOf } from "./integrations";
import { RevisionConflict, SettingsError } from "./errors";
import { newId } from "./ids";
import { Prisma, type CustomerKind, type CustomerRecordKind, type CustomerContact } from "./prisma";
import { runInTransaction, type Tx } from "./transaction";
import {
  canHandleCustomers,
  CUSTOMER_ACCESS_MESSAGE,
  OWNER_ONLY_MESSAGE,
  resolveUserAccess,
} from "./users";

export const userName = { select: { id: true, name: true, email: true } } as const;
export const active = { deletedAt: null };
export const visibleCustomer = { ...active, erasedAt: null };
/** Open tasks. The ones of a deleted deal go and come back with it. */
export const pending = {
  ...active,
  doneAt: null,
  OR: [{ dealId: null }, { deal: active }],
};
export const openDeal = { ...active, stage: { kind: "open" } } as const;

export async function customerActor(tx: Tx, { actor }: ActorOptions, ownerOnly = false) {
  const [company] = await tx.$queryRaw<{ enabled: boolean }[]>`
    SELECT customers_enabled AS enabled FROM company ORDER BY created_at LIMIT 1 FOR SHARE`;
  const integrationId = integrationIdOf(actor);
  if (integrationId) {
    if (!company?.enabled) throw new SettingsError("顧客・案件をオンにしてください");
    if (ownerOnly) throw new SettingsError(OWNER_ONLY_MESSAGE);
    return { id: null, role: "accountant" as const, integrationId };
  }
  await tx.$queryRaw`SELECT id FROM app_user WHERE email = ${actor.trim().toLowerCase()} FOR SHARE`;
  const access = await resolveUserAccess(tx, actor);
  if (
    access.state !== "registered" ||
    !canHandleCustomers({ ...access.user, payrollOnly: access.payrollOnly })
  )
    throw new SettingsError(CUSTOMER_ACCESS_MESSAGE);
  if (!company?.enabled) throw new SettingsError("顧客・案件をオンにしてください");
  if (ownerOnly && access.user.role !== "owner") throw new SettingsError(OWNER_ONLY_MESSAGE);
  return { ...access.user, integrationId: null };
}

export async function customerUser(tx: Tx, options: ActorOptions, ownerOnly = false) {
  const user = await customerActor(tx, options, ownerOnly);
  if (!user.id) throw new SettingsError(CUSTOMER_ACCESS_MESSAGE);
  return user;
}

export async function customerHandlerId(tx: Tx, email: string) {
  const user = await tx.user.findFirst({
    where: { ...handler, email: email.trim().toLowerCase() },
    select: { id: true },
  });
  if (!user) throw new SettingsError("顧客を扱える利用者を選んでください");
  return user.id;
}

export function checkRevision(row: { revision: number }, expectedRevision: number) {
  if (row.revision !== expectedRevision) throw new RevisionConflict("画面を読み込み直してください");
}

export async function lockCustomer(
  tx: Tx,
  id: string,
  deleted: boolean | null = false,
  merged = false,
) {
  await tx.$queryRaw`SELECT id FROM customer WHERE id = ${id} FOR UPDATE`;
  const row = await tx.customer.findUnique({ where: { id } });
  if (
    !row ||
    row.erasedAt ||
    !!row.mergedIntoId !== merged ||
    (deleted !== null && !!row.deletedAt !== deleted)
  )
    throw new SettingsError("顧客が見つかりません");
  return row;
}

const handler = {
  isActive: true,
  OR: [{ role: "owner" }, { role: { in: ["accountant", "employee"] }, customerAccess: true }],
} satisfies Prisma.UserWhereInput;

/** Who can be in charge. */
export function listCustomerHandlers(db: Db) {
  return db.user.findMany({
    where: handler,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    ...userName,
  });
}

/** Someone who can no longer open the screens keeps what they have, and gets nothing new. */
export async function checkAssignee(tx: Tx, id: string | null, current?: string | null) {
  if (id && id !== current && !(await tx.user.count({ where: { ...handler, id } })))
    throw new SettingsError("担当を選び直してください");
}

/** A save that changes nothing writes nothing. */
export function isUnchanged(row: object, data: object) {
  return !changedFields({ before: row, after: { ...row, ...data } }).length;
}

export function deletion(userId: string | null) {
  return { deletedAt: new Date(), deletedById: userId };
}

export const restored = { deletedAt: null, deletedById: null };

const auditValues = new Set([
  "kind",
  "assigneeId",
  "stageId",
  "customerId",
  "partnerId",
  "dealId",
  "contactId",
  "amount",
  "dueOn",
  "occurredAt",
  "expectedOn",
  "closedOn",
  "lossReason",
  "doneAt",
  "doneById",
  "deletedAt",
  "deletedById",
  "position",
  "isActive",
]);
export function customerAuditFields(before: object | undefined, after: object) {
  const fields = changedFields({ before, after }).filter(
    (key) =>
      !["id", "revision", "updatedAt", "createdAt", "createdById", "searchText"].includes(key),
  );
  const values = (row: object) =>
    Object.fromEntries(
      Object.entries(row).filter(
        ([key]) => key === "customerId" || (fields.includes(key) && auditValues.has(key)),
      ),
    );
  return {
    ...(before && { before: values(before) }),
    after: { ...values(after), changedFields: fields },
  };
}

export function auditCustomer(
  tx: Tx,
  options: ActorOptions,
  action: string,
  before: object | undefined,
  after: { id: string },
) {
  return appendAuditLog(tx, {
    actor: options.actor,
    action,
    entity: action.split(".")[0]!,
    entityId: after.id,
    ...customerAuditFields(before, after),
  });
}

type Contact = Pick<CustomerContact, "name" | "nameKana" | "email" | "phone" | "mobile">;
export function customerSearchText(customer: Contact, contacts: Contact[]) {
  return [customer, ...contacts]
    .flatMap(({ name, nameKana, email, phone, mobile }) => [
      normalizeCustomerText(name),
      normalizeCustomerText(nameKana ?? ""),
      normalizeCustomerText(email ?? ""),
      normalizeCustomerText(phone ?? "", true),
      normalizeCustomerText(mobile ?? "", true),
    ])
    .join("\n");
}

export async function updateCustomer(db: Db, input: unknown, options: ActorOptions) {
  const { id, expectedRevision } = customerRevision.parse(input);
  const data = customerSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await customerActor(tx, options);
    const before = await lockCustomer(tx, id);
    checkRevision(before, expectedRevision);
    if (isUnchanged(before, data)) return before;
    await checkAssignee(tx, data.assigneeId, before.assigneeId);
    const contacts = await tx.customerContact.findMany({ where: { customerId: id, ...active } });
    const row = await tx.customer.update({
      where: { id },
      data: { ...data, searchText: customerSearchText(data, contacts), revision: { increment: 1 } },
    });
    await auditCustomer(tx, options, "customer.update", before, row);
    return row;
  });
}

async function setCustomerDeleted(db: Db, input: unknown, options: ActorOptions, deleted: boolean) {
  const { id, expectedRevision } = customerRevision.parse(input);
  return runInTransaction(db, async (tx) => {
    const user = await customerUser(tx, options, true);
    const before = await lockCustomer(tx, id, !deleted);
    checkRevision(before, expectedRevision);
    const row = await tx.customer.update({
      where: { id },
      data: {
        ...(deleted ? deletion(user.id) : restored),
        partnerId: null,
        revision: { increment: 1 },
      },
    });
    await auditCustomer(tx, options, deleted ? "customer.delete" : "customer.restore", before, row);
    if (!deleted)
      for (const feature of features)
        await feature.onDealRestore?.(tx, {
          customerId: id,
          actor: options.actor,
          userId: user.id,
        });
    return row;
  });
}

export function deleteCustomer(db: Db, input: unknown, options: ActorOptions) {
  return setCustomerDeleted(db, input, options, true);
}
export function restoreCustomer(db: Db, input: unknown, options: ActorOptions) {
  return setCustomerDeleted(db, input, options, false);
}

async function saveContact(
  db: Db,
  customerId: string,
  id: string | null,
  data: (Contact & { role: string | null }) | null,
  options: ActorOptions,
  expectedRevision?: number,
) {
  return runInTransaction(db, async (tx) => {
    const user = await customerActor(tx, options);
    const customer = await lockCustomer(tx, customerId);
    const before =
      id !== null
        ? await tx.customerContact.findFirst({ where: { id, customerId, ...active } })
        : null;
    if (!before && (id !== null || !data)) throw new SettingsError("連絡先が見つかりません");
    if (before && expectedRevision !== undefined) checkRevision(before, expectedRevision);
    if (before && data && isUnchanged(before, data)) return before;
    const row = before
      ? await tx.customerContact.update({
          where: { id: before.id },
          data: { ...(data ?? deletion(user.id)), revision: { increment: 1 } },
        })
      : await tx.customerContact.create({ data: { id: newId(), customerId, ...data! } });
    const contacts = await tx.customerContact.findMany({ where: { customerId, ...active } });
    await tx.customer.update({
      where: { id: customerId },
      data: { searchText: customerSearchText(customer, contacts) },
    });
    const action = !before
      ? "customer_contact.create"
      : data
        ? "customer_contact.update"
        : "customer_contact.delete";
    await auditCustomer(tx, options, action, before ?? undefined, row);
    return row;
  });
}

export function createCustomerContact(
  db: Db,
  customerId: string,
  input: unknown,
  options: ActorOptions,
) {
  return saveContact(db, customerId, null, customerContactSchema.parse(input), options);
}
export function updateCustomerContact(
  db: Db,
  customerId: string,
  id: string,
  input: unknown,
  options: ActorOptions,
) {
  const { expectedRevision } = customerRevision.partial().parse(input);
  return saveContact(
    db,
    customerId,
    id,
    customerContactSchema.parse(input),
    options,
    expectedRevision,
  );
}
export function deleteCustomerContact(
  db: Db,
  customerId: string,
  id: string,
  options: ActorOptions,
  expectedRevision?: number,
) {
  return saveContact(db, customerId, id, null, options, expectedRevision);
}

/** Customers with the same phone or email, their own or of a contact. */
export async function findDuplicateCustomers(
  db: Db,
  input: { phone?: string; mobile?: string; email?: string; excludeId?: string },
) {
  const keys = [
    normalizeCustomerText(input.phone ?? "", true),
    normalizeCustomerText(input.mobile ?? "", true),
    normalizeCustomerText(input.email ?? ""),
  ].filter(Boolean);
  if (!keys.length) return [];
  return db.$queryRaw<{ id: string; name: string }[]>`
    SELECT id, name FROM customer
    WHERE deleted_at IS NULL AND erased_at IS NULL AND id <> ${input.excludeId ?? ""}
      AND string_to_array(search_text, E'\\n') && ${keys}::text[]
    ORDER BY created_at, id LIMIT 5`;
}

export async function listCustomers(
  db: Db,
  filters: {
    q?: string;
    assigneeId?: string;
    kind?: CustomerKind;
    page?: number;
    importId?: string;
  } = {},
) {
  const q = normalizeCustomerText(filters.q ?? "");
  const phone = isPhoneLike(q) ? normalizeCustomerText(q, true) : "";
  const page = Math.max(1, Math.trunc(filters.page ?? 1));
  const filter = Prisma.sql`
    WHERE c.deleted_at IS NULL AND c.erased_at IS NULL
    ${
      filters.importId
        ? Prisma.sql`AND (c.import_id = ${filters.importId}
      OR c.id IN (SELECT customer_id FROM customer_import_fill WHERE import_id = ${filters.importId}
        UNION SELECT customer_id FROM customer_contact WHERE import_id = ${filters.importId}
        UNION SELECT customer_id FROM customer_record WHERE import_id = ${filters.importId}))`
        : Prisma.empty
    }
    ${filters.kind ? Prisma.sql`AND c.kind = ${filters.kind}::customer_kind` : Prisma.empty}
    ${!q && filters.assigneeId ? Prisma.sql`AND c.assignee_id = ${filters.assigneeId}` : Prisma.empty}
    ${
      q
        ? Prisma.sql`AND (strpos(c.search_text, ${q}) > 0
      OR EXISTS (
        SELECT 1 FROM customer_record s
        WHERE s.customer_id = c.id AND s.deleted_at IS NULL AND strpos(s.search_text, ${q}) > 0
      )
      ${phone ? Prisma.sql`OR strpos(c.search_text, ${phone}) > 0` : Prisma.empty})`
        : Prisma.empty
    }`;
  const selected = await db.$queryRaw<
    {
      id: string;
      occurredAt: Date | null;
      kind: CustomerRecordKind | null;
      total: bigint;
    }[]
  >`
    SELECT c.id, r.occurred_at AS "occurredAt", r.kind, count(*) OVER () AS total
    FROM customer c
    LEFT JOIN LATERAL (
      SELECT occurred_at, kind FROM customer_record
      WHERE customer_id = c.id AND deleted_at IS NULL
      ORDER BY occurred_at DESC, id DESC LIMIT 1
    ) r ON true
    ${filter}
    ORDER BY r.occurred_at DESC NULLS LAST, c.id DESC
    LIMIT 50 OFFSET ${(page - 1) * 50}`;
  const total =
    selected[0]?.total ??
    (page === 1
      ? 0n
      : (
          await db.$queryRaw<
            { total: bigint }[]
          >`SELECT count(*) AS total FROM customer c ${filter}`
        )[0]!.total);
  const rows = await db.customer.findMany({
    where: { id: { in: selected.map((row) => row.id) }, ...visibleCustomer },
    select: {
      id: true,
      name: true,
      kind: true,
      assignee: userName,
      revision: true,
      tasks: {
        where: pending,
        orderBy: [{ dueOn: "asc" }, { id: "asc" }],
        take: 1,
        select: { id: true, dueOn: true },
      },
      deals: { where: openDeal, select: { amount: true } },
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    page,
    total: Number(total),
    rows: selected.flatMap(({ id, occurredAt, kind }) => {
      const row = byId.get(id);
      if (!row) return [];
      const { deals, tasks, ...customer } = row;
      return [
        {
          ...customer,
          lastRecord: occurredAt && kind ? { occurredAt, kind } : null,
          nextTask: tasks[0] ?? null,
          ...dealTotals(deals),
        },
      ];
    }),
  };
}

export function dealTotals(deals: { amount: bigint | null }[]) {
  return {
    count: deals.length,
    totalAmount: deals.reduce((sum, row) => sum + (row.amount ?? 0n), 0n),
    unknownCount: deals.filter((row) => row.amount === null).length,
  };
}

export function listDeletedCustomers(db: Db) {
  return db.customer.findMany({
    where: {
      mergedIntoId: null,
      erasedAt: null,
      deletedAt: { not: null },
      OR: [{ importId: null }, { batch: { undoneAt: null } }],
    },
    orderBy: [{ deletedAt: "desc" }, { id: "asc" }],
    take: 200,
    select: { id: true, name: true, revision: true },
  });
}

export function listDeletedDeals(db: Db, customerId: string) {
  return db.deal.findMany({
    where: { customerId, customer: active, deletedAt: { not: null } },
    orderBy: [{ deletedAt: "desc" }, { id: "asc" }],
    select: { id: true, title: true, revision: true },
  });
}

/** The customers to choose from when adding a deal; `more` when the rest must be searched for. */
export async function listDealCustomers(db: Db, search = "") {
  const q = normalizeCustomerText(search);
  const rows = await db.customer.findMany({
    where: {
      ...visibleCustomer,
      ...(q && {
        OR: [
          { searchText: { contains: q } },
          { searchText: { contains: isPhoneLike(q) ? normalizeCustomerText(q, true) : q } },
        ],
      }),
    },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 51,
    select: { id: true, name: true },
  });
  return { rows: rows.slice(0, 50), more: rows.length > 50 };
}

export function getCustomer(db: Db, id: string) {
  return db.customer.findFirst({
    where: { id, ...active },
    include: {
      assignee: userName,
      contacts: { where: active, orderBy: { id: "asc" } },
      tasks: {
        where: pending,
        include: { assignee: userName, deal: true },
        orderBy: [{ dueOn: "asc" }, { id: "asc" }],
      },
      deals: {
        where: active,
        include: { stage: true, assignee: userName },
        orderBy: { id: "desc" },
      },
    },
  });
}
