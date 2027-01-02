// Requires features: customers
import type { ActorOptions } from "./actor-types";
import { appendAuditLog, type Db } from "./audit";
import { customerUser, checkRevision, lockCustomer, deletion, active } from "./customers";
import { toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { features } from "./features";
import { newId } from "./ids";
import { runInTransaction, type Tx } from "./transaction";

async function scope(tx: Tx, id: string) {
  const customer = await tx.customer.findUnique({
    where: { id },
    include: {
      partner: { select: { name: true } },
      contacts: { where: active, select: { email: true }, orderBy: { id: "asc" } },
    },
  });
  if (!customer || customer.erasedAt || customer.mergedIntoId)
    throw new SettingsError("顧客が見つかりません");
  const rows = await tx.$queryRaw<{ id: string }[]>`
 WITH RECURSIVE family AS (SELECT id FROM customer WHERE id=${id}
 UNION SELECT c.id FROM customer c JOIN family f ON c.merged_into_id=f.id)
 SELECT id FROM family`;
  const ids = rows.map((r) => r.id);
  const where = { customerId: { in: ids } };
  const merges = { OR: [{ fromId: { in: ids } }, { intoId: { in: ids } }] };
  const [deals, contacts, records, versions, tasks, merged, fills] = await Promise.all([
    tx.deal.findMany({
      where,
      select: { id: true, stageId: true, stage: { select: { kind: true } } },
    }),
    tx.customerContact.count({ where }),
    tx.customerRecord.count({ where }),
    tx.customerRecordVersion.count({ where: { record: where } }),
    tx.customerTask.count({ where }),
    tx.customerMerge.count({ where: merges }),
    tx.customerImportFill.count({ where }),
  ]);
  const dealIds = deals.map((d) => d.id);
  const extra = { orders: 0, items: 0, hours: 0, documents: 0, entries: 0 };
  for (const feature of features)
    Object.assign(extra, await feature.customerEraseCounts?.(tx, { dealIds }));
  const own = {
    OR: [
      { target: "customer", targetId: { in: ids } },
      { target: "deal", targetId: { in: dealIds } },
    ],
  };
  const counts = {
    own: await tx.ownValue.count({ where: own }),
    customers: ids.length,
    contacts,
    records,
    versions,
    tasks,
    deals: deals.length,
    merges: merged,
    fills,
    ...extra,
  };
  return { customer, ids, where, merges, deals, dealIds, counts, own };
}
export async function previewCustomerErase(db: Db, id: string, options: ActorOptions) {
  return runInTransaction(db, async (tx) => {
    await customerUser(tx, options, true);
    const { customer, counts } = await scope(tx, id);
    const email = customer.email ?? customer.contacts.find((c) => c.email)?.email ?? null;
    const company = await tx.company.findFirstOrThrow({
      orderBy: { createdAt: "asc" },
      select: { name: true },
    });
    return {
      id,
      name: customer.name,
      expectedRevision: customer.revision,
      partner: customer.partner?.name ?? null,
      email,
      company: company.name,
      counts,
    };
  });
}
export function eraseCustomer(
  db: Db,
  input: { id: string; expectedRevision: number; name: string },
  options: ActorOptions,
) {
  return runInTransaction(db, async (tx) => {
    const user = await customerUser(tx, options, true);
    const { id } = input;
    const row = await lockCustomer(tx, id, null);
    checkRevision(row, input.expectedRevision);
    if (row.name !== input.name) throw new SettingsError("顧客の名前が一致しません");
    const { ids, where, merges, deals, dealIds, counts, own } = await scope(tx, id);
    const now = new Date();
    const revision = { increment: 1 };
    const content = "（消去済み）";
    const clear = { nameKana: null, phone: null, mobile: null, email: null, revision };
    const family = await tx.customer.findMany({
      where: { id: { in: ids } },
      select: { partnerId: true, email: true, contacts: { select: { email: true } } },
    });
    const partnerIds = family.flatMap(({ partnerId }) => (partnerId ? [partnerId] : []));
    const emails = family
      .flatMap(({ email, contacts }) => [email, ...contacts.map((c) => c.email)])
      .filter((email): email is string => Boolean(email));
    await tx.customer.updateMany({
      where: { id: { in: ids } },
      data: {
        ...clear,
        name: "消去済みの顧客",
        address: null,
        source: null,
        memo: null,
        searchText: "",
        erasedAt: now,
        erasedById: user.id,
      },
    });
    await tx.customerContact.updateMany({
      where,
      data: { ...clear, name: "消去済み", role: null, ...deletion(user.id) },
    });
    await tx.customerRecord.updateMany({ where, data: { content, searchText: "", revision } });
    await tx.customerRecordVersion.updateMany({ where: { record: where }, data: { content } });
    await tx.customerTask.updateMany({ where, data: { content, revision } });
    await tx.customerTask.updateMany({
      where: { ...where, ...active, doneAt: null },
      data: deletion(user.id),
    });
    await tx.deal.updateMany({
      where,
      data: { title: "消去済みの案件", memo: null, lossNote: null, revision },
    });
    const open = deals.filter((d) => d.stage.kind === "open" || d.stage.kind === "hold");
    if (open.length) {
      const lost = await tx.dealStage.findFirstOrThrow({ where: { kind: "lost" } });
      await tx.deal.updateMany({
        where: { id: { in: open.map((d) => d.id) } },
        data: { stageId: lost.id, lossReason: "other", closedOn: toDbDate(todayInJapan(now)) },
      });
      await tx.dealStageChange.createMany({
        data: open.map((d) => ({
          id: newId(),
          dealId: d.id,
          fromStageId: d.stageId,
          toStageId: lost.id,
          changedAt: now,
          changedById: user.id,
        })),
      });
    }
    await tx.customerMerge.updateMany({ where: merges, data: { fields: {} } });
    await tx.customerImportFill.updateMany({ where, data: { values: {} } });
    await tx.ownValue.deleteMany({ where: own });
    // A response written during a merge can contain the source's data under the
    // destination ID even after the merge has been undone.
    await tx.$executeRaw`WITH RECURSIVE related(id) AS (
       SELECT unnest(${ids}::text[])
       UNION
       SELECT CASE WHEN m.from_id=r.id THEN m.into_id ELSE m.from_id END
       FROM customer_merge m JOIN related r ON m.from_id=r.id OR m.into_id=r.id
     )
     UPDATE integration_request SET response=NULL
     WHERE (entity='customer' AND entity_id IN (SELECT id FROM related))
       OR entity_id=ANY(${[...ids, ...dealIds]}::text[])
       OR entity_id IN (SELECT id FROM customer_contact WHERE customer_id=ANY(${ids}::text[])
       UNION ALL SELECT id FROM customer_record WHERE customer_id=ANY(${ids}::text[])
       UNION ALL SELECT id FROM customer_task WHERE customer_id=ANY(${ids}::text[]))`;
    for (const feature of features)
      await feature.onCustomerErase?.(tx, { dealIds, partnerIds, emails });
    await appendAuditLog(tx, {
      entity: "customer",
      entityId: id,
      actor: options.actor,
      action: "customer.erase",
      after: counts,
    });
    return counts;
  });
}
