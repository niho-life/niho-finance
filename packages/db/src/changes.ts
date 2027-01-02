import { isDeepStrictEqual } from "node:util";
import type { AuditEntry, Db } from "./audit";
import { newId } from "./ids";
import { type ChangeEvent, Prisma } from "./prisma";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

export const readScopes = {
  partner: "partners:read",
  journal_entry: "entries:read",
  invoice: "invoices:read",
  payable: "payables:read",
  attendance_closing: "attendance:read",
  payroll_run: "payroll:read",
  payroll_bonus_run: "payroll:read",
} as const;

export const deliveryEnabled = Prisma.sql`(i.id='own' OR EXISTS (SELECT 1 FROM company WHERE external_api_enabled))`;
function isChangeEntity(entity: string): entity is keyof typeof readScopes {
  return Object.hasOwn(readScopes, entity);
}

export const webhookNames = [
  "partner.created",
  "partner.updated",
  "entry.posted",
  "entry.voided",
  "invoice.issued",
  "invoice.voided",
  "invoice.payment_recorded",
  "invoice.paid",
  "invoice.payment_cancelled",
  "payable.registered",
  "payable.paid",
  "attendance.closed",
  "payroll.confirmed",
] as const;
export type ChangeName = (typeof webhookNames)[number];

interface Change {
  name: ChangeName;
  entity: keyof typeof readScopes;
  entityId: string;
  relatedId: string | null;
  restricted: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 27-platform §6. A final payment produces two notices from one audit row. */
export function changeOf(entry: AuditEntry): Change[] {
  const { entity, entityId, action } = entry;
  if (!entityId || !isChangeEntity(entity)) return [];
  const before = record(entry.before);
  const after = record(entry.after);
  const restricted =
    (entity === "journal_entry" || entity === "payable") &&
    (before.sourceKind === "payroll" || after.sourceKind === "payroll");
  const event = (name: ChangeName, target = entityId, relatedId: string | null = null): Change => ({
    name,
    entity,
    entityId: target,
    relatedId,
    restricted,
  });

  if (entity === "payable" && typeof after.entryId === "string" && after.entryId) {
    if (action === "payable.register")
      return [event("payable.registered", entityId, after.entryId)];
    if (action === "payable.pay") return [event("payable.paid", entityId, after.entryId)];
  }
  if (
    entity === "attendance_closing" &&
    action === "attendance_closing.close" &&
    after.month === entityId
  )
    return [event("attendance.closed")];
  if (
    (entity === "payroll_run" || entity === "payroll_bonus_run") &&
    action === `${entity}.confirm` &&
    typeof after.payMonth === "string"
  )
    return [event("payroll.confirmed")];
  if (entity === "partner") {
    switch (action) {
      case "partner.create":
        return after.id === entityId ? [event("partner.created")] : [];
      case "partner.merge":
        return typeof after.targetId === "string" && after.targetId && after.targetId !== entityId
          ? [event("partner.updated", after.targetId)]
          : [];
      case "partner.contact_update":
      case "partner.payment_settings_update":
        return Array.isArray(after.fields) && after.fields.length ? [event("partner.updated")] : [];
      case "partner.payer_name_add":
        return after.partnerId === entityId ? [event("partner.updated")] : [];
      case "partner.payer_name_remove":
        return before.partnerId === entityId ? [event("partner.updated")] : [];
      case "partner.update":
      case "partner.activate":
      case "partner.deactivate":
      case "partner.specified_contractor":
      case "partner.registry_check":
        return entry.before && entry.after && !isDeepStrictEqual(before, after)
          ? [event("partner.updated")]
          : [];
    }
  }
  if (entity === "journal_entry") {
    if (
      action === "journal_entry.post" &&
      after.status === "posted" &&
      after.kind !== "reversal" &&
      !after.reversalOfId
    )
      return [event("entry.posted")];
    if (
      action === "journal_entry.void" &&
      before.status === "posted" &&
      after.status === "voided" &&
      typeof after.reversalEntryId === "string" &&
      after.reversalEntryId
    )
      return [event("entry.voided", entityId, after.reversalEntryId)];
  }
  if (entity === "invoice") {
    if (action === "invoice.issue" && before.status === "draft" && after.status === "issued")
      return [event("invoice.issued")];
    if (
      action === "invoice.void" &&
      ["issued", "sent", "paid"].includes(String(before.status)) &&
      after.status === "void"
    )
      return [event("invoice.voided")];
    if (
      (action === "invoice.pay" || action === "invoice.apply_advance") &&
      typeof after.id === "string" &&
      after.cancelledAt === null
    ) {
      const changes = [event("invoice.payment_recorded")];
      if (/^[1-9][0-9]*$/.test(String(before.remaining)) && String(after.remaining) === "0")
        changes.push(event("invoice.paid"));
      return changes;
    }
    if (
      (action === "invoice.cancel_payment" || action === "invoice.cancel_advance") &&
      record(before.payment).cancelledAt === null &&
      typeof record(after.payment).cancelledAt === "string"
    )
      return [event("invoice.payment_cancelled")];
  }
  return [];
}

/** A data-modifying CTE keeps the audit and all its notices in one round trip, even outside a Tx. */
export async function writeAuditWithChanges(
  db: Db,
  logs: Prisma.AuditLogCreateManyInput[],
  changes: Change[],
) {
  const candidates = changes.map((change) => ({
    ...change,
    id: newId(),
    scope: readScopes[change.entity],
  }));
  // Prisma stamps the other audit rows here too: the database's now() would put this one first.
  const at = new Date();
  await db.$executeRaw`
    WITH audit AS (
      INSERT INTO audit_log (id, at, actor, action, entity, entity_id, before, after, reason)
      SELECT id, ${at}, actor, action, entity, "entityId", before, after, reason
      FROM jsonb_to_recordset(${JSON.stringify(logs)}::jsonb)
        AS log(id text, actor text, action text, entity text, "entityId" text, before jsonb, after jsonb, reason text)
    ), eligible AS MATERIALIZED (
      SELECT candidate.*
      FROM jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb)
        AS candidate(id text, name text, entity text, "entityId" text, "relatedId" text, restricted boolean, scope text)
      WHERE EXISTS (
          SELECT 1 FROM integration i
          WHERE is_active AND ${deliveryEnabled} AND candidate.scope = ANY(scopes)
            AND (i.id<>'own' OR EXISTS (SELECT 1 FROM webhook_endpoint e WHERE e.integration_id=i.id AND e.enabled AND candidate.name=ANY(e.names)))
            AND (NOT candidate.restricted OR ('payroll:read' = ANY(scopes) AND (i.id<>'own' OR ('payroll:read:'||candidate.name)=ANY(scopes))))
        )
    ), superseded AS (
      DELETE FROM change_event
      WHERE transaction_id = pg_current_xact_id() AND name = 'partner.updated'
        AND entity_id IN (SELECT "entityId" FROM eligible WHERE name = 'partner.created')
    )
    INSERT INTO change_event (id, name, entity, entity_id, related_id, restricted)
    SELECT id, name, entity, "entityId", "relatedId", restricted
    FROM eligible AS candidate
    WHERE name <> 'partner.updated' OR NOT EXISTS (
      SELECT 1 FROM change_event
      WHERE transaction_id = pg_current_xact_id() AND name = 'partner.created' AND entity_id = candidate."entityId"
      UNION ALL
      SELECT 1 FROM eligible WHERE name = 'partner.created' AND "entityId" = candidate."entityId"
    )
    ON CONFLICT (transaction_id, name, entity_id) DO NOTHING
  `;
}

/** Acquire before taking the snapshot of unnumbered rows. Waiting readers need a fresh snapshot. */
export async function numberChanges(tx: Tx) {
  await lockSettings(tx, "changes");
  await tx.$executeRaw`
    UPDATE change_event AS event SET position = numbered.position
    FROM (
      SELECT id, nextval('change_event_position_seq') AS position
      FROM change_event WHERE position IS NULL ORDER BY created_at, id
    ) AS numbered
    WHERE event.id = numbered.id
  `;
  const [cursor] = await tx.$queryRaw<{ generation: string; floor: bigint; latest: bigint }[]>`
    SELECT generation,
      GREATEST(expired_through, (SELECT max(position) FROM change_event
        WHERE created_at < now() - interval '720 hours')) AS floor,
      CASE WHEN is_called THEN last_value ELSE 0 END AS latest
    FROM change_cursor CROSS JOIN change_event_position_seq WHERE id = 1
  `;
  if (!cursor) throw new Error("Missing change cursor");
  return cursor;
}

function encode(generation: string, position: bigint) {
  return Buffer.from(`${generation}:${position}`).toString("base64url");
}

export async function latestChange(tx: Tx) {
  const { generation, latest } = await numberChanges(tx);
  return { next: encode(generation, latest) };
}

export async function readChanges(
  tx: Tx,
  { after, limit }: { after?: string | undefined; limit: number },
  { integrationId }: { integrationId: string },
) {
  const { generation, floor, latest } = await numberChanges(tx);
  let position = floor;
  if (after) {
    const decoded = Buffer.from(after, "base64url").toString();
    const match = /^([^:]+):(0|[1-9][0-9]{0,18})$/.exec(decoded);
    if (!match || match[1] !== generation) return null;
    position = BigInt(match[2]!);
    if (position < floor || position > latest || encode(generation, position) !== after)
      return null;
  }
  const rows = await tx.changeEvent.findMany({
    where: { position: { gt: position } },
    orderBy: { position: "asc" },
    take: limit + 1,
  });
  // Read after the rows: what the 連携先 lost while this waited for the lock must not go out.
  const { scopes } = await tx.integration.findUniqueOrThrow({
    where: { id: integrationId, isActive: true },
    select: { scopes: true },
  });
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const visible = page.filter((row) => canReadChange(row, scopes));
  const data = await changeData(tx, integrationId, visible);
  return { data, next: encode(generation, page.at(-1)?.position ?? latest), hasMore };
}

export function canReadChange(row: { entity: string; restricted: boolean }, scopes: string[]) {
  return (
    scopes.includes(readScopes[row.entity as keyof typeof readScopes]) &&
    (!row.restricted || scopes.includes("payroll:read"))
  );
}

export async function changeData(
  tx: Tx,
  integrationId: string,
  visible: Pick<ChangeEvent, "id" | "name" | "entity" | "entityId" | "relatedId" | "createdAt">[],
) {
  const partners = visible.filter((row) => row.entity === "partner").map((row) => row.entityId);
  const aliases = partners.length
    ? await tx.partner.findMany({
        where: { mergedIntoId: { in: partners } },
        select: { id: true, mergedIntoId: true },
        orderBy: { id: "asc" },
      })
    : [];
  const references = visible.length
    ? await tx.externalReference.findMany({
        where: {
          integrationId,
          removedAt: null,
          entityId: {
            in: [...visible.map((row) => row.entityId), ...aliases.map((row) => row.id)],
          },
        },
        select: { entity: true, entityId: true, externalId: true },
      })
    : [];
  const numbers = new Map(
    references.map((row) => [`${row.entity}:${row.entityId}`, row.externalId]),
  );
  for (const alias of aliases) {
    const number = numbers.get(`partner:${alias.id}`);
    const target = `partner:${alias.mergedIntoId}`;
    if (number && !numbers.has(target)) numbers.set(target, number);
  }
  return visible.map(({ id, name, entity, entityId, relatedId, createdAt }) => ({
    id,
    name,
    entity,
    entityId,
    relatedId,
    externalId: numbers.get(`${entity}:${entityId}`) ?? null,
    occurredAt: createdAt.toISOString(),
  }));
}

/** Called under the numbering lock, including immediately before retention. */
export async function copyChanges(tx: Tx) {
  return tx.$executeRaw`
    WITH targets AS MATERIALIZED (
      SELECT e.integration_id, e.position, e.names, i.scopes
      FROM webhook_endpoint e JOIN integration i ON i.id = e.integration_id
      WHERE e.enabled AND i.is_active AND ${deliveryEnabled}
      FOR UPDATE OF e
    ), copied AS (
      INSERT INTO webhook_delivery (id, endpoint_id, change_id, position, name, entity,
        entity_id, related_id, restricted, occurred_at)
      SELECT gen_random_uuid()::text, t.integration_id, c.id, c.position, c.name, c.entity,
        c.entity_id, c.related_id, c.restricted, c.created_at
      FROM targets t JOIN change_event c ON c.position > t.position
      WHERE (cardinality(t.names) = 0 OR c.name = ANY(t.names))
        AND (${JSON.stringify(readScopes)}::jsonb ->> c.entity) = ANY(t.scopes)
        AND (NOT c.restricted OR ('payroll:read' = ANY(t.scopes) AND (t.integration_id<>'own' OR ('payroll:read:'||c.name)=ANY(t.scopes))))
      ORDER BY c.position
      ON CONFLICT (endpoint_id, change_id) DO NOTHING
    )
    UPDATE webhook_endpoint e SET position = last.position
    FROM (SELECT t.integration_id, max(c.position) AS position FROM targets t
          JOIN change_event c ON c.position > t.position GROUP BY t.integration_id) last
    WHERE e.integration_id = last.integration_id
  `;
}

export async function eraseChanges(db: Db, now: Date) {
  const cutoff = new Date(now.getTime() - 30 * 86_400_000);
  return runInTransaction(db, async (tx) => {
    await numberChanges(tx);
    await copyChanges(tx);
    const [result] = await tx.$queryRaw<{ count: number }[]>`
      WITH removed AS (
        DELETE FROM change_event WHERE created_at < ${cutoff} AND position IS NOT NULL
        RETURNING position
      ), expired AS (
        UPDATE change_cursor SET expired_through = GREATEST(expired_through, (SELECT max(position) FROM removed))
        WHERE id = 1 AND EXISTS (SELECT 1 FROM removed)
      )
      SELECT count(*)::int AS count FROM removed
    `;
    return result!.count;
  });
}
