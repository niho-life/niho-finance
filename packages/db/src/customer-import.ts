// Requires features: customers
import { createHash } from "node:crypto";
import type { ActorOptions } from "./actor-types";
import { appendAuditLogs, type AuditEntry, type Db } from "./audit";
import {
  active,
  visibleCustomer,
  customerUser,
  customerAuditFields,
  customerSearchText,
  deletion,
  listCustomerHandlers,
  userName,
} from "./customers";
import {
  customerNameKey,
  readCustomerImport,
  type ImportInput,
  type ImportRow,
} from "./customer-import-read";
import { customerMemoLimit, normalizeCustomerText } from "./customer-schemas";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { Prisma, Customer, CustomerContact } from "./prisma";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

export type ImportChoice = "append" | "separate" | "skip";
type Choices = Record<number, ImportChoice>;
type Relation = "新規" | "一致" | "要確認" | "変更なし" | "取り込めない";
type Identity = Pick<Customer, "phone" | "mobile" | "email">;
export function keys(value: Identity) {
  return [value.phone, value.mobile]
    .flatMap((phone) => (phone ? ["電話:" + normalizeCustomerText(phone, true)] : []))
    .concat(value.email ? ["メール:" + normalizeCustomerText(value.email)] : []);
}
const customerFields = [
  "nameKana",
  "phone",
  "mobile",
  "email",
  "address",
  "source",
  "memo",
  "assigneeId",
] as const;
const contactFields = ["nameKana", "phone", "mobile", "email", "role"] as const;
type CustomerData = ImportRow["customer"] & { id: string; searchText: string };
type ContactData = NonNullable<ImportRow["contact"]> & { id: string; customerId: string };
type RecordData = {
  customerId: string;
  contactId: string | null;
  content: string;
  occurredAt: Date;
  searchText: string;
};
type Existing = Customer & {
  contacts: CustomerContact[];
  records?: { content: string; occurredAt: Date }[];
};
type Change<T> = { before?: T; after: T; fill: Record<string, string> };
type Target = {
  customer: Change<CustomerData>;
  contacts: Map<string, Change<ContactData>>;
  others: CustomerContact[];
  records: RecordData[];
  contents: Set<string>;
  dated: Set<string>;
};
export function target(row: ImportRow, existing?: Existing): Target {
  const customer: CustomerData = existing
    ? {
        id: existing.id,
        kind: existing.kind,
        name: existing.name,
        searchText: existing.searchText,
        nameKana: existing.nameKana,
        phone: existing.phone,
        mobile: existing.mobile,
        email: existing.email,
        address: existing.address,
        source: existing.source,
        memo: existing.memo,
        assigneeId: existing.assigneeId,
      }
    : { ...row.customer, id: newId(), searchText: "" };
  const contacts = new Map<string, Change<ContactData>>();
  const others: CustomerContact[] = [];
  for (const contact of existing?.contacts ?? []) {
    const key = customerNameKey(contact.name);
    if (!contacts.has(key)) contacts.set(key, { before: contact, after: { ...contact }, fill: {} });
    else others.push(contact);
  }
  const records = existing?.records ?? [];
  return {
    customer: { before: existing ? { ...customer } : undefined, after: customer, fill: {} },
    contacts,
    others,
    records: [],
    contents: new Set(records.map((r) => r.content)),
    dated: new Set(records.map((r) => r.occurredAt.getTime() + ":" + r.content)),
  };
}
const fieldLabels: Record<string, string> = {
  nameKana: "ふりがな",
  phone: "電話",
  mobile: "携帯",
  email: "メール",
  address: "住所",
  source: "きっかけ",
  memo: "メモ",
  assigneeId: "担当",
  role: "部署・役職",
};
function sameValue(key: string, a: string, b: string) {
  const phone = key === "phone" || key === "mobile";
  return normalizeCustomerText(a, phone) === normalizeCustomerText(b, phone);
}
/** Fills the empty fields only. `unused` gets the fields whose other value stays. */
function fill<T extends object, K extends keyof T & string>(
  change: Change<T>,
  data: Pick<T, K>,
  fields: readonly K[],
  unused: string[],
) {
  let changed = false;
  for (const key of fields) {
    const value = data[key];
    if (typeof value !== "string" || !value) continue;
    const now = change.after[key];
    let next = value as string;
    if (typeof now === "string") {
      if (sameValue(key, now, value)) continue;
      if (key === "memo" && now.includes(value)) continue;
      const added = !change.before || change.fill[key];
      next = now + "\n" + value;
      if (key !== "memo" || !added || next.length > customerMemoLimit) {
        unused.push(fieldLabels[key]!);
        continue;
      }
    }
    Object.assign(change.after, { [key]: next });
    change.fill[key] = next;
    changed = true;
  }
  return changed;
}
export function addRow(state: Target, row: ImportRow, now: Date) {
  const unused: string[] = [];
  const phone = state.customer.after.phone;
  let { customer, contact: person } = row;
  // 1 人 1 行の表では、会社の番号と違う電話はその人の番号。
  if (person && !person.phone && phone && customer.phone)
    if (!sameValue("phone", phone, customer.phone)) {
      person = { ...person, phone: customer.phone };
      customer = { ...customer, phone: null };
    }
  let changed = fill(state.customer, customer, customerFields, unused);
  const customerId = state.customer.after.id;
  let contactId: string | null = null;
  if (person) {
    const key = customerNameKey(person.name);
    const contact = state.contacts.get(key);
    if (contact) {
      contactId = contact.after.id;
      if (fill(contact, person, contactFields, unused)) changed = true;
    } else {
      contactId = newId();
      state.contacts.set(key, { after: { ...person, id: contactId, customerId }, fill: {} });
      changed = true;
    }
  }
  // 同じ行を分割した結果、同じ内容が続いても元の文字数を保つ。
  const start = state.records.length;
  for (const record of row.records) {
    const occurredAt = record.occurredAt ?? now;
    const key = occurredAt.getTime() + ":" + record.content;
    if (record.occurredAt ? state.dated.has(key) : state.contents.has(record.content)) continue;
    state.records.push({
      customerId,
      contactId,
      occurredAt,
      content: record.content,
      searchText: normalizeCustomerText(record.content),
    });
    changed = true;
  }
  for (const record of state.records.slice(start)) {
    state.contents.add(record.content);
    state.dated.add(record.occurredAt.getTime() + ":" + record.content);
  }
  return { changed, unused, contactId };
}

function groups(rows: ImportRow[]) {
  const parents = new Map<number, number>();
  const seen = new Map<string, number>();
  function root(n: number) {
    let id = n;
    while (parents.has(id)) id = parents.get(id)!;
    while (parents.has(n)) {
      const next = parents.get(n)!;
      parents.set(n, id);
      n = next;
    }
    return id;
  }
  for (const row of rows) {
    if (row.reason) continue;
    const name = customerNameKey(row.customer.name);
    const identifiers =
      row.customer.kind === "company"
        ? [JSON.stringify(["company", name])]
        : keys(row.customer).map((key) => JSON.stringify(["person", name, key]));
    for (const identifier of identifiers) {
      const previous = seen.get(identifier);
      if (previous !== undefined) {
        const a = root(previous),
          b = root(row.number);
        if (a !== b) parents.set(Math.max(a, b), Math.min(a, b));
      }
      seen.set(identifier, row.number);
    }
  }
  return new Map(rows.map((row) => [row.number, root(row.number)]));
}
export function intakeTags(row: ImportRow) {
  return [
    "名前:" + customerNameKey(row.customer.name),
    ...keys(row.customer),
    ...keys(row.contact ?? { phone: null, mobile: null, email: null }),
  ];
}
export function matches(customers: Existing[]) {
  const index = new Map<string, Existing[]>();
  for (const existing of customers) {
    const tags = [
      "名前:" + customerNameKey(existing.name),
      ...keys(existing),
      ...existing.contacts.flatMap(keys),
    ];
    for (const tag of new Set(tags)) {
      const bucket = index.get(tag) ?? [];
      bucket.push(existing);
      index.set(tag, bucket);
    }
  }
  return (row: ImportRow) => {
    const tags = intakeTags(row);
    const candidates = new Map<Existing, Set<string>>();
    for (const tag of tags)
      for (const customer of index.get(tag) ?? []) {
        const clues = candidates.get(customer) ?? new Set<string>();
        clues.add(tag.slice(0, tag.indexOf(":")));
        candidates.set(customer, clues);
      }
    let score = 0,
      existing: Existing | undefined,
      clues: string[] = [];
    for (const [candidate, found] of candidates) {
      const sameName = found.has("名前");
      const linked = found.has("電話") || found.has("メール");
      const exact =
        sameName && (linked || (row.customer.kind === "company" && candidate.kind === "company"));
      const rank = (exact ? 2 : 0) + (linked ? 1 : 0) + 1;
      if (
        rank > score ||
        (rank === score &&
          existing &&
          (candidate.createdAt < existing.createdAt ||
            (candidate.createdAt.getTime() === existing.createdAt.getTime() &&
              candidate.id < existing.id)))
      ) {
        score = rank;
        existing = candidate;
        clues = [...found];
      }
    }
    return {
      existing,
      clues,
      relation: (score >= 3 ? "一致" : score ? "要確認" : "新規") as Relation,
    };
  };
}
async function plan(db: Db, input: ImportInput) {
  const now = new Date();
  const handlers = await listCustomerHandlers(db);
  if (input.assigneeId && !handlers.some((h) => h.id === input.assigneeId))
    throw new SettingsError("担当を選び直してください");
  const { columns, hasName, rows } = readCustomerImport(input, handlers, now);
  const customers = hasName
    ? await db.customer.findMany({
        where: visibleCustomer,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          contacts: { where: active, orderBy: { id: "asc" } },
          records: { where: active, select: { content: true, occurredAt: true } },
        },
      })
    : [];
  const match = matches(customers);
  const leaders = groups(rows);
  const targets = new Map<string, Target>();
  const decisions = new Map<number, ReturnType<typeof match>>();
  const changes = new Set<number>();
  const preview = rows.map((row) => {
    const first = leaders.get(row.number)!;
    const decision = decisions.get(first) ?? match(row);
    decisions.set(first, decision);
    const { existing, clues } = decision;
    let relation: Relation = row.reason ? "取り込めない" : decision.relation;
    let canAppend = false;
    let unused: string[] = [];
    if (!row.reason) {
      const key = existing && relation === "一致" ? existing.id : String(first);
      const state = targets.get(key) ?? target(row, existing);
      targets.set(key, state);
      const added = addRow(state, row, now);
      canAppend = !!existing && added.changed;
      if (canAppend) changes.add(first);
      else if (relation === "一致") relation = "変更なし";
      // まとめて選んだ値は、空欄の行のための物。
      unused = added.unused.filter(
        (label) =>
          (label !== "担当" || row.customer.assigneeId !== input.assigneeId) &&
          (label !== "きっかけ" || row.customer.source !== input.source),
      );
    }
    return {
      number: row.number,
      first,
      relation,
      canAppend,
      clues,
      match: existing ? { id: existing.id, name: existing.name } : null,
      customer: row.customer,
      contact: row.contact,
      records: row.records.length,
      notices: row.notices,
      unused,
      reason: row.reason,
    };
  });
  for (const row of preview)
    if (row.first === row.number && row.relation === "変更なし" && changes.has(row.first))
      row.relation = "一致";
  const matched = new Set([...decisions.values()].map((d) => d.existing).filter(Boolean));
  const token = createHash("sha256")
    .update(JSON.stringify([input, columns, preview, rows.map((r) => r.records), [...matched]]))
    .digest("hex");
  return { result: { columns, hasName, rows: preview, token }, rows, decisions, now };
}
export type ImportPreview = Awaited<ReturnType<typeof plan>>["result"];
export async function previewCustomerImport(db: Db, input: ImportInput) {
  return (await plan(db, input)).result;
}

function audit(
  actor: string,
  entity: string,
  after: { id: string; deletedAt?: Date | null },
  before?: object,
): AuditEntry {
  return {
    actor,
    entity,
    entityId: after.id,
    action: entity + "." + (after.deletedAt ? "delete" : before ? "update" : "create"),
    ...customerAuditFields(before, after),
  };
}
async function writeUpdates(tx: Tx, customers: CustomerData[], contacts: ContactData[]) {
  if (customers.length)
    await tx.$executeRaw`
 UPDATE customer c SET name_kana=u."nameKana", phone=u.phone, mobile=u.mobile, email=u.email, address=u.address, source=u.source, memo=u.memo, assignee_id=u."assigneeId", search_text=u."searchText", revision=c.revision+1, updated_at=clock_timestamp()
 FROM jsonb_to_recordset(${JSON.stringify(customers)}::jsonb) AS u(id text,"nameKana" text,phone text,mobile text,email text,address text,source text,memo text,"assigneeId" text,"searchText" text)
 WHERE c.id=u.id`;
  if (contacts.length)
    await tx.$executeRaw`
 UPDATE customer_contact c SET name_kana=u."nameKana", phone=u.phone, mobile=u.mobile, email=u.email, role=u.role, revision=c.revision+1
 FROM jsonb_to_recordset(${JSON.stringify(contacts)}::jsonb) AS u(id text,"nameKana" text,phone text,mobile text,email text,role text)
 WHERE c.id=u.id`;
}
export async function insertCustomerRows(
  tx: Tx,
  targets: Target[],
  importId: string | null,
  createdById: string | null,
  actor: string,
  logs: AuditEntry[],
) {
  const customers: Prisma.CustomerCreateManyInput[] = [];
  const contacts: Prisma.CustomerContactCreateManyInput[] = [];
  const records: Prisma.CustomerRecordCreateManyInput[] = [];
  const fills: Prisma.CustomerImportFillCreateManyInput[] = [];
  const updates: CustomerData[] = [],
    contactUpdates: ContactData[] = [];
  for (const state of targets) {
    const { after, before, fill } = state.customer;
    const customerId = after.id;
    const changedContacts = [...state.contacts.values()].filter(
      (c) => !c.before || Object.keys(c.fill).length,
    );
    if (!before || Object.keys(fill).length || changedContacts.length) {
      after.searchText = customerSearchText(
        after,
        [...state.contacts.values()].map((c) => c.after).concat(state.others),
      );
      if (!before) customers.push({ ...after, importId, createdById });
      else {
        updates.push(after);
        if (importId && Object.keys(fill).length)
          fills.push({ id: newId(), importId, customerId, values: fill });
      }
      logs.push(audit(actor, "customer", after, before));
    }
    for (const change of changedContacts) {
      const contact = change.after;
      if (change.before) {
        contactUpdates.push(contact);
        if (importId)
          fills.push({
            id: newId(),
            importId,
            customerId,
            contactId: contact.id,
            values: change.fill,
          });
      } else contacts.push({ ...contact, importId });
      logs.push(audit(actor, "customer_contact", contact, change.before));
    }
    for (const record of state.records) {
      const data = { ...record, id: newId(), importId, createdById, kind: "memo" as const };
      records.push(data);
      logs.push(audit(actor, "customer_record", data));
    }
  }
  for (let i = 0; i < customers.length; i += 1000)
    await tx.customer.createMany({ data: customers.slice(i, i + 1000) });
  for (let i = 0; i < contacts.length; i += 1000)
    await tx.customerContact.createMany({ data: contacts.slice(i, i + 1000) });
  for (let i = 0; i < records.length; i += 1000)
    await tx.customerRecord.createMany({ data: records.slice(i, i + 1000) });
  for (let i = 0; i < fills.length; i += 1000)
    await tx.customerImportFill.createMany({ data: fills.slice(i, i + 1000) });
  await writeUpdates(tx, updates, contactUpdates);
  await appendAuditLogs(tx, logs);
}

export async function importCustomers(
  db: Db,
  input: ImportInput & { token: string; choices?: Choices },
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const user = await customerUser(tx, options);
    await lockSettings(tx, "customerImport");
    await tx.$queryRaw`SELECT id FROM customer WHERE deleted_at IS NULL AND erased_at IS NULL ORDER BY id FOR UPDATE`;
    const { token, choices = {}, ...table } = input;
    const { result, rows, decisions, now } = await plan(tx, table);
    if (token !== result.token)
      throw new SettingsError("顧客が更新されています。もう一度確かめてください");
    const selectable = new Set(
      result.rows
        .filter((r) => r.first === r.number && ["一致", "要確認"].includes(r.relation))
        .map((r) => String(r.number)),
    );
    for (const [number, choice] of Object.entries(choices))
      if (!selectable.has(number) || !["append", "separate", "skip"].includes(choice))
        throw new SettingsError("取り込み方を選び直してください");
    const targets = new Map<string, Target>();
    const skipped: { number: number; reason: string }[] = [];
    for (const [i, row] of rows.entries()) {
      const { first } = result.rows[i]!;
      const decision = decisions.get(first)!;
      const choice = choices[first] ?? (decision.relation === "一致" ? "append" : "separate");
      if (row.reason || choice === "skip" || !result.hasName) {
        skipped.push({ number: row.number, reason: row.reason ?? "取り込まない" });
        continue;
      }
      const existing = choice === "append" ? decision.existing : undefined;
      const key = existing?.id ?? String(first);
      const state = targets.get(key) ?? target(row, existing);
      const { changed } = addRow(state, row, now);
      if (!existing || changed) targets.set(key, state);
    }
    if (!targets.size) throw new SettingsError("取り込む顧客がありません");
    const added = [...targets.values()].filter((t) => !t.customer.before).length;
    const counts = { added, appended: targets.size - added, skipped: skipped.length };
    const id = newId();
    await tx.customerImport.create({
      data: { id, fileName: input.fileName ?? null, createdById: user.id, ...counts },
    });
    await insertCustomerRows(tx, [...targets.values()], id, user.id, options.actor, [
      {
        actor: options.actor,
        entity: "customer_import",
        entityId: id,
        action: "customer_import.create",
        after: { ...counts, hasFileName: !!input.fileName },
      },
    ]);
    return { id, ...counts, skippedRows: skipped };
  });
}
export function listCustomerImports(db: Db) {
  return db.customerImport.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 20,
    include: { createdBy: userName },
  });
}

async function undoPlan(db: Db, id: string) {
  const batch = await db.customerImport.findUnique({ where: { id } });
  if (!batch || batch.undoneAt) throw new SettingsError("この取り込みは取り消し済みです");
  const customers = await db.customer.findMany({
    where: {
      OR: [
        { importId: id },
        { fills: { some: { importId: id } } },
        { contacts: { some: { importId: id } } },
        { records: { some: { importId: id } } },
      ],
    },
    include: {
      contacts: { where: { OR: [active, { importId: id }] } },
      records: {
        where: { OR: [active, { importId: id }] },
        select: { id: true, revision: true, importId: true, contactId: true, deletedAt: true },
      },
      fills: { where: { importId: id } },
      mergeInto: { where: { undoneAt: null }, select: { id: true } },
      mergeFrom: { where: { undoneAt: null }, select: { id: true } },
      _count: { select: { tasks: { where: active }, deals: { where: active } } },
    },
  });
  const removed: typeof customers = [],
    kept: typeof customers = [],
    appended: typeof customers = [];
  for (const customer of customers) {
    if (customer.erasedAt || customer.mergeInto.length || customer.mergeFrom.length) {
      kept.push(customer);
      continue;
    }
    if (customer.importId !== id) {
      appended.push(customer);
      continue;
    }
    const preserve =
      customer.deletedAt ||
      customer.revision !== 1 ||
      customer.partnerId ||
      customer._count.tasks ||
      customer._count.deals ||
      customer.contacts.some((c) => c.importId !== id || c.revision !== 1) ||
      customer.records.some((r) => r.importId !== id || r.revision !== 1);
    (preserve ? kept : removed).push(customer);
  }
  return { batch, removed, kept, appended };
}
export async function previewUndoCustomerImport(db: Db, id: string) {
  const { removed, kept } = await undoPlan(db, id);
  return { removed: removed.length, kept: kept.length };
}
function clearFill<T extends object>(
  row: T,
  values: Prisma.JsonValue,
  fields: readonly (keyof T & string)[],
) {
  const after = { ...row };
  for (const key of fields) {
    if (values && typeof values === "object" && !Array.isArray(values) && values[key] === row[key])
      Object.assign(after, { [key]: null });
  }
  return after;
}
export async function undoCustomerImport(db: Db, id: string, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    const user = await customerUser(tx, options);
    await lockSettings(tx, "customerImport");
    await tx.$queryRaw`SELECT id FROM customer ORDER BY id FOR UPDATE`;
    const { batch, removed, kept, appended } = await undoPlan(tx, id);
    if (user.role !== "owner" && batch.createdById !== user.id)
      throw new SettingsError("取り込んだ本人か管理者だけが取り消せます");
    const deleted = deletion(user.id);
    const counts = { removed: removed.length, kept: kept.length };
    const logs: AuditEntry[] = [
      {
        actor: options.actor,
        entity: "customer_import",
        entityId: id,
        action: "customer_import.undo",
        after: counts,
      },
    ];
    const contactIds: string[] = [],
      recordIds: string[] = [];
    const updates: CustomerData[] = [],
      contactUpdates: ContactData[] = [];
    for (const customer of [...removed, ...appended]) {
      const references = new Set<string>();
      for (const record of customer.records) {
        if (record.deletedAt) continue;
        if (record.importId === id && record.revision === 1) {
          recordIds.push(record.id);
          logs.push(audit(options.actor, "customer_record", { ...record, ...deleted }, record));
        } else if (record.contactId) references.add(record.contactId);
      }
      const fills = new Map(customer.fills.map((f) => [f.contactId, f.values]));
      const contacts: CustomerContact[] = [];
      let changed = false;
      for (const contact of customer.contacts) {
        if (contact.deletedAt) continue;
        if (contact.importId === id && contact.revision === 1 && !references.has(contact.id)) {
          contactIds.push(contact.id);
          logs.push(audit(options.actor, "customer_contact", { ...contact, ...deleted }, contact));
          changed = true;
          continue;
        }
        const after = clearFill(contact, fills.get(contact.id) ?? null, contactFields);
        if (contactFields.some((key) => contact[key] !== after[key])) {
          contactUpdates.push(after);
          logs.push(audit(options.actor, "customer_contact", after, contact));
          changed = true;
        }
        contacts.push(after);
      }
      if (customer.importId === id) {
        logs.push(audit(options.actor, "customer", { ...customer, ...deleted }, customer));
        continue;
      }
      const after = clearFill(customer, fills.get(null) ?? null, customerFields);
      if (changed || customerFields.some((key) => customer[key] !== after[key])) {
        after.searchText = customerSearchText(after, contacts);
        updates.push(after);
        logs.push(audit(options.actor, "customer", after, customer));
      }
    }
    const data = { ...deleted, revision: { increment: 1 } };
    await tx.customerRecord.updateMany({ where: { id: { in: recordIds } }, data });
    await tx.customerContact.updateMany({ where: { id: { in: contactIds } }, data });
    await tx.customer.updateMany({ where: { id: { in: removed.map((c) => c.id) } }, data });
    await writeUpdates(tx, updates, contactUpdates);
    await tx.customerImport.update({
      where: { id },
      data: { undoneAt: deleted.deletedAt, undoneById: user.id, kept: counts.kept },
    });
    await appendAuditLogs(tx, logs);
    return counts;
  });
}
