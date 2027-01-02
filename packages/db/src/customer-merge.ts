// Requires features: customers
import type { ActorOptions } from "./actor-types";
import { appendAuditLogs, type Db } from "./audit";
import { keys } from "./customer-import";
import { customerNameKey } from "./customer-import-read";
import { compareOwn, mergeOwn, undoOwn, type OwnFields } from "./customer-own";
import { customerMemoLimit } from "./customer-schemas";
import {
  active,
  checkRevision,
  customerUser,
  customerSearchText,
  deletion,
  restored,
  lockCustomer,
  userName,
  visibleCustomer,
} from "./customers";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { Customer } from "./prisma";
import { runInTransaction, type Tx } from "./transaction";

type Identity = Pick<Customer, "phone" | "mobile" | "email">;
type Candidate = Identity & {
  id: string;
  name: string;
  createdAt: Date;
  assignee: string | null;
  lastRecord: Date | null;
  contacts: Identity[];
  distinct: string[];
};
function pair(a: string, b: string) {
  if (a === b) throw new SettingsError("別の顧客を選んでください");
  return a < b ? { firstId: a, secondId: b } : { firstId: b, secondId: a };
}
export async function listDuplicateCustomers(db: Db) {
  const rows = await db.$queryRaw<Candidate[]>`
 SELECT c.id,c.name,c.phone,c.mobile,c.email,c.created_at AS "createdAt",
 COALESCE(u.name,u.email) AS assignee,
 (SELECT max(occurred_at) FROM customer_record WHERE customer_id=c.id AND deleted_at IS NULL) AS "lastRecord",
 COALESCE((SELECT jsonb_agg(jsonb_build_object('phone',phone,'mobile',mobile,'email',email))
 FROM customer_contact WHERE customer_id=c.id AND deleted_at IS NULL),'[]'::jsonb) AS contacts,
 ARRAY(SELECT second_id FROM customer_distinct WHERE first_id=c.id AND deleted_at IS NULL) AS "distinct"
 FROM customer c LEFT JOIN app_user u ON u.id=c.assignee_id
 WHERE c.deleted_at IS NULL AND c.erased_at IS NULL ORDER BY c.created_at DESC,c.id DESC`;
  const index = new Map<string, Candidate[]>();
  for (const row of rows) {
    const tags = new Set([
      ...keys(row),
      ...row.contacts.flatMap(keys),
      "名前:" + customerNameKey(row.name),
    ]);
    for (const tag of tags) {
      if (tag.endsWith(":")) continue;
      const group = index.get(tag) ?? [];
      group.push(row);
      index.set(tag, group);
    }
  }
  const pairs = new Map<string, { a: Candidate; b: Candidate; reasons: string[] }>();
  for (const [tag, group] of index) {
    // A number shared by a whole office is not a duplicate, and neither is a name used as a filler.
    if (group.length > (tag.startsWith("名前:") ? 50 : 5)) continue;
    const reason = tag.split(":")[0]!;
    for (const [i, a] of group.entries())
      for (const b of group.slice(i + 1)) {
        if (a.distinct.includes(b.id) || b.distinct.includes(a.id)) continue;
        const key = a.id + ":" + b.id;
        const item = pairs.get(key) ?? { a, b, reasons: [] };
        if (!item.reasons.includes(reason)) item.reasons.push(reason);
        pairs.set(key, item);
      }
  }
  return [...pairs.values()]
    .sort(
      (x, y) =>
        y.reasons.length - x.reasons.length ||
        y.a.createdAt.getTime() - x.a.createdAt.getTime() ||
        y.b.createdAt.getTime() - x.b.createdAt.getTime(),
    )
    .slice(0, 100);
}
async function lockPair(tx: Tx, a: string, b: string, undo = false) {
  const { firstId, secondId } = pair(a, b);
  const first = await lockCustomer(tx, firstId, undo && firstId === b, undo && firstId === b);
  const second = await lockCustomer(tx, secondId, undo && secondId === b, undo && secondId === b);
  return firstId === a ? ([first, second] as const) : ([second, first] as const);
}
export function markCustomersDistinct(
  db: Db,
  a: string,
  b: string,
  options: ActorOptions,
  undo = false,
) {
  return runInTransaction(db, async (tx) => {
    const user = await customerUser(tx, options);
    await lockPair(tx, a, b);
    const ids = pair(a, b);
    const where = { firstId_secondId: ids };
    const existing = await tx.customerDistinct.findUnique({ where });
    if (undo !== Boolean(existing && !existing.deletedAt)) return;
    if (existing)
      await tx.customerDistinct.update({
        where,
        data: undo
          ? deletion(user.id)
          : { ...restored, createdAt: new Date(), createdById: user.id },
      });
    else await tx.customerDistinct.create({ data: { ...ids, createdById: user.id } });
    await appendAuditLogs(tx, [
      {
        actor: options.actor,
        entity: "customer_distinct",
        entityId: ids.firstId,
        action: undo ? "customer_distinct.undo" : "customer_distinct.create",
        after: { otherId: ids.secondId },
      },
    ]);
  });
}
export async function mergedCustomerId(db: Db, id: string) {
  const [row] = await db.$queryRaw<{ id: string }[]>`
 WITH RECURSIVE chain AS (
 SELECT id,merged_into_id FROM customer WHERE id=${id} AND merged_into_id IS NOT NULL
 UNION SELECT c.id,c.merged_into_id FROM customer c JOIN chain ON c.id=chain.merged_into_id
 ) SELECT id FROM chain WHERE merged_into_id IS NULL`;
  return row?.id ?? null;
}

const labels = {
  name: "名前",
  kind: "区分",
  phone: "電話",
  mobile: "携帯",
  email: "メール",
  address: "住所",
  source: "きっかけ",
  assigneeId: "担当",
  partnerId: "取引先",
  memo: "メモ",
} as const;
type Field = keyof typeof labels;
type Choices = Partial<Record<Field | `own.${string}`, "a" | "b">>;
type Values = Pick<Customer, Field | "nameKana">;
const fields = Object.keys(labels) as Field[];
function compare(a: Customer, b: Customer) {
  const older =
    a.createdAt.getTime() === b.createdAt.getTime() ? a.id < b.id : a.createdAt < b.createdAt;
  const into = older ? a : b;
  const from = older ? b : a;
  const memo = [into.memo, from.memo].filter(Boolean).join("\n");
  const rows = fields.map((key) => {
    const left = a[key],
      right = b[key];
    const status =
      left === right
        ? "同じ"
        : !left || !right
          ? "片方だけ"
          : key === "memo" && memo.length <= customerMemoLimit
            ? "連結"
            : "食い違う";
    return { key, label: labels[key], left, right, status };
  });
  return {
    into,
    from,
    rows,
    memo,
    initial: a.updatedAt >= b.updatedAt ? ("a" as const) : ("b" as const),
  };
}
export async function previewCustomerMerge(db: Db, a: string, b: string, fields: OwnFields = []) {
  pair(a, b);
  const customers = await db.customer.findMany({
    where: { id: { in: [a, b] }, ...visibleCustomer },
    include: {
      assignee: userName,
      partner: { select: { name: true } },
      _count: {
        select: {
          records: { where: active },
          tasks: { where: active },
          deals: { where: active },
          contacts: { where: active },
        },
      },
    },
  });
  const left = customers.find((c) => c.id === a),
    right = customers.find((c) => c.id === b);
  if (!left || !right) throw new SettingsError("顧客が見つかりません");
  const { rows, into, initial, memo } = compare(left, right);
  const sameName = customerNameKey(left.name) === customerNameKey(right.name);
  const own = fields.length ? (await compareOwn(db, a, b, fields)).rows : [];
  return { a: left, b: right, rows, own, intoId: into.id, initial, memo, sameName };
}
function choose(a: Customer, b: Customer, choices: Choices) {
  const { rows, into, from, memo } = compare(a, b);
  const sameName = customerNameKey(a.name) === customerNameKey(b.name);
  const values: Values = { ...into };
  const changes: Record<string, { before: string | null; after: string | null }> = {};
  const other = {
    name: into.name,
    nameKana: into.nameKana,
    phone: null as string | null,
    mobile: null as string | null,
    email: null as string | null,
  };
  for (const { key, status } of rows) {
    const pick = choices[key];
    if (status === "食い違う" && pick !== "a" && pick !== "b")
      throw new SettingsError(labels[key] + "を選んでください");
    const selected = status === "食い違う" ? (pick === "a" ? a : b) : into[key] ? into : from;
    const unused = selected === a ? b : a;
    Object.assign(values, { [key]: status === "連結" ? memo : selected[key] });
    if (key === "name") {
      values.nameKana = selected.nameKana ?? (sameName ? unused.nameKana : null);
      other.name = unused.name;
      other.nameKana = unused.nameKana;
    }
    if (status === "食い違う" && (key === "phone" || key === "mobile" || key === "email"))
      other[key] = unused[key];
  }
  for (const key of [...fields, "nameKana"] as const) {
    if (values[key] !== into[key]) changes[key] = { before: into[key], after: values[key] };
  }
  const contact = !sameName || other.phone || other.mobile || other.email ? other : null;
  return { into, from, changes, contact };
}
type Moved = { records: string[]; tasks: string[]; deals: string[]; contacts: string[] };
function mergeCounts(moved: Moved) {
  return {
    records: moved.records.length,
    tasks: moved.tasks.length,
    deals: moved.deals.length,
    contacts: moved.contacts.length,
  };
}
async function collect(tx: Tx, customerId: string) {
  const select = { id: true };
  const [records, tasks, deals, contacts] = await Promise.all([
    tx.customerRecord.findMany({ where: { customerId }, select }),
    tx.customerTask.findMany({ where: { customerId }, select }),
    tx.deal.findMany({ where: { customerId }, select }),
    tx.customerContact.findMany({ where: { customerId }, select }),
  ]);
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
  return { records: ids(records), tasks: ids(tasks), deals: ids(deals), contacts: ids(contacts) };
}

async function move(tx: Tx, source: string, target: string, moved: Moved) {
  const { deals, contacts, records, tasks } = moved;
  // 案件の連動更新中は、連絡先との複合外部キーを外す。
  const links = await tx.$queryRaw<
    { id: string; contact: string; keep: boolean; moving: boolean }[]
  >`
 SELECT id,contact_id AS contact, moving, moving = (contact_id=ANY(${contacts}::text[])) AS keep
 FROM (SELECT id,contact_id, CASE WHEN deal_id IS NOT NULL THEN deal_id=ANY(${deals}::text[])
 ELSE id=ANY(${records}::text[]) OR contact_id=ANY(${contacts}::text[]) END AS moving
 FROM customer_record WHERE customer_id=${source} AND contact_id IS NOT NULL
 AND (id=ANY(${records}::text[]) OR deal_id=ANY(${deals}::text[]) OR contact_id=ANY(${contacts}::text[]))) AS refs`;
  const linked = links.map((r) => r.id);
  await tx.customerRecord.updateMany({ where: { id: { in: linked } }, data: { contactId: null } });
  await tx.deal.updateMany({
    where: { customerId: source, id: { in: deals } },
    data: { customerId: target },
  });
  await tx.customerContact.updateMany({
    where: { customerId: source, id: { in: contacts } },
    data: { customerId: target },
  });
  await tx.customerRecord.updateMany({
    where: {
      customerId: source,
      dealId: null,
      id: { in: [...records, ...links.filter((r) => r.moving).map((r) => r.id)] },
    },
    data: { customerId: target },
  });
  await tx.customerTask.updateMany({
    where: { customerId: source, dealId: null, id: { in: tasks } },
    data: { customerId: target },
  });
  await tx.customerRecord.updateMany({
    where: { customerId: target, dealId: { in: deals } },
    data: { updatedAt: new Date() },
  });
  await tx.customerTask.updateMany({
    where: { customerId: target, dealId: { in: deals } },
    data: { updatedAt: new Date() },
  });
  await tx.$executeRaw`UPDATE customer_record r SET contact_id=l.contact,updated_at=clock_timestamp() FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb) AS l(id text,contact text,keep boolean) WHERE r.id=l.id AND l.keep`;
}
async function update(tx: Tx, row: Customer, values: Partial<Values>) {
  const contacts = await tx.customerContact.findMany({ where: { customerId: row.id, ...active } });
  await tx.customer.update({
    where: { id: row.id },
    data: {
      ...values,
      searchText: customerSearchText({ ...row, ...values }, contacts),
      revision: { increment: 1 },
    },
  });
}
async function audit(
  tx: Tx,
  actor: string,
  intoId: string,
  fromId: string,
  moved: Moved,
  undo = false,
) {
  await appendAuditLogs(
    tx,
    [intoId, fromId].map((entityId) => ({
      actor,
      entity: "customer",
      entityId,
      action: undo ? "customer.merge.undo" : "customer.merge",
      after: { intoId, otherId: entityId === intoId ? fromId : intoId, ...mergeCounts(moved) },
    })),
  );
}
export type MergeInput = {
  a: { id: string; expectedRevision: number };
  b: { id: string; expectedRevision: number };
  choices: Choices;
};
export function mergeCustomers(
  db: Db,
  input: MergeInput,
  options: ActorOptions,
  declared: OwnFields = [],
) {
  return runInTransaction(db, async (tx) => {
    const user = await customerUser(tx, options);
    const [a, b] = await lockPair(tx, input.a.id, input.b.id);
    checkRevision(a, input.a.expectedRevision);
    checkRevision(b, input.b.expectedRevision);
    const { into, from, changes, contact } = choose(a, b, input.choices ?? {});
    const moved = await collect(tx, from.id);
    await move(tx, from.id, into.id, moved);
    let contactId: string | null = null;
    if (
      contact &&
      !(await tx.customerContact.count({
        where: {
          ...active,
          customerId: into.id,
          name: contact.name,
          phone: contact.phone,
          mobile: contact.mobile,
          email: contact.email,
        },
      }))
    ) {
      contactId = newId();
      await tx.customerContact.create({
        data: {
          id: contactId,
          customerId: into.id,
          name: contact.name,
          phone: contact.phone,
          mobile: contact.mobile,
          email: contact.email,
        },
      });
    }
    await tx.customer.update({
      where: { id: from.id },
      data: {
        ...deletion(user.id),
        mergedIntoId: into.id,
        partnerId: null,
        searchText: "",
        revision: { increment: 1 },
      },
    });
    const values = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.after]));
    await update(tx, into, values);
    const id = newId();
    const own = await mergeOwn(tx, into.id, a.id, b.id, declared, input.choices ?? {});
    const fields = {
      changes,
      fromPartnerId: from.partnerId,
      ...(Object.keys(own).length && { own }),
    };
    await tx.customerMerge.create({
      data: {
        id,
        intoId: into.id,
        fromId: from.id,
        moved,
        fields,
        contactId,
        createdById: user.id,
        createdAt: new Date(),
      },
    });
    await audit(tx, options.actor, into.id, from.id, moved);
    return { id, intoId: into.id };
  });
}
export const newestMerge = [{ createdAt: "desc" }, { id: "desc" }] as const;
export function undoCustomerMerge(db: Db, id: string, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const user = await customerUser(tx, options);
    const merge = await tx.customerMerge.findUnique({ where: { id } });
    if (!merge || merge.undoneAt) throw new SettingsError("統合が見つかりません");

    const [into, from] = await lockPair(tx, merge.intoId, merge.fromId, true);
    if (from.mergedIntoId !== into.id) throw new SettingsError("統合が見つかりません");
    const current = await tx.customerMerge.findFirst({
      where: { intoId: into.id, undoneAt: null },
      orderBy: [...newestMerge],
    });
    if (current?.id !== id) throw new SettingsError("先に新しい統合を戻してください");
    const moved = merge.moved as Moved;
    const { changes, fromPartnerId, own } = merge.fields as {
      own?: Awaited<ReturnType<typeof mergeOwn>>;
      changes: Record<string, { before: string | null; after: string | null }>;
      fromPartnerId: string | null;
    };
    await undoOwn(tx, into.id, own);
    await move(tx, into.id, from.id, moved);
    if (merge.contactId)
      await tx.customerContact.updateMany({
        where: {
          id: merge.contactId,
          customerId: into.id,
          ...active,
          revision: 1,
          records: { none: {} },
        },
        data: { ...deletion(user.id), revision: { increment: 1 } },
      });
    const values: Partial<Values> = {};
    for (const [key, change] of Object.entries(changes)) {
      if (into[key as keyof Values] === change.after)
        Object.assign(values, { [key]: change.before });
    }
    await update(tx, into, values);
    // The partner may have been linked to another customer since the merge.
    const taken =
      fromPartnerId && (await tx.customer.count({ where: { partnerId: fromPartnerId } })) > 0;
    const partnerId = taken ? null : fromPartnerId;
    await tx.customer.update({
      where: { id: from.id },
      data: { ...restored, mergedIntoId: null, partnerId },
    });
    await update(tx, from, {});
    await tx.customerMerge.update({
      where: { id },
      data: { undoneAt: new Date(), undoneById: user.id },
    });
    await audit(tx, options.actor, into.id, from.id, moved, true);
    return { intoId: into.id, fromId: from.id };
  });
}
