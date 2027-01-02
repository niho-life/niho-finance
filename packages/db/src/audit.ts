import type { Prisma, PrismaClient } from "./prisma";
import { changeOf, writeAuditWithChanges } from "./changes";
import { isContentWithheld } from "./document-content";
import { newId } from "./ids";

export type Db = PrismaClient | Prisma.TransactionClient;

export interface AuditEntry {
  /** Email of the authenticated user, or `system` / `seed`. */
  actor: string;
  /** `<entity>.<verb>`, e.g. `journal_entry.post`. */
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

/** JSON-safe snapshot: bigint → decimal string, Date → ISO string. */
export function toAuditJson(value: unknown): Prisma.InputJsonValue {
  const text = JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "bigint" ? item.toString() : item,
  );
  return JSON.parse(text) as Prisma.InputJsonValue;
}

/** The names of the items that `entry` changes (13-documents §4.2), without their values. */
export function changedFields(entry: Pick<AuditEntry, "before" | "after">): string[] {
  const before = (toAuditJson(entry.before ?? {}) ?? {}) as Record<string, unknown>;
  const after = (toAuditJson(entry.after ?? {}) ?? {}) as Record<string, unknown>;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null),
  );
}

/**
 * A photo that is only staged can still be cancelled with everything read from it, and this log
 * cannot be erased: until the photo is used, a document's rows name the changed items only.
 */
async function withoutStagedContent(db: Db, entry: AuditEntry): Promise<AuditEntry> {
  if (entry.entity !== "document" || !entry.entityId) return entry;
  const document = await db.document.findUnique({
    where: { id: entry.entityId },
    select: { staging: true, discardedAt: true },
  });
  if (!document || !isContentWithheld(document)) return entry;
  const fields = changedFields(entry);
  return {
    actor: entry.actor,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId,
    ...(fields.length > 0 ? { after: { changedFields: fields } } : {}),
  };
}

/**
 * Appends to the audit log. There is deliberately no update or delete:
 * the table is append-only (DB triggers reject UPDATE / DELETE / TRUNCATE).
 */
function auditLogData(entry: AuditEntry): Prisma.AuditLogCreateManyInput {
  return {
    id: newId(),
    actor: entry.actor,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId ?? null,
    ...(entry.before === undefined ? {} : { before: toAuditJson(entry.before) }),
    ...(entry.after === undefined ? {} : { after: toAuditJson(entry.after) }),
    reason: entry.reason ?? null,
  };
}

export async function appendAuditLog(db: Db, input: AuditEntry): Promise<void> {
  const entry = await withoutStagedContent(db, input);
  const changes = changeOf(entry);
  const data = auditLogData(entry);
  if (changes.length) return writeAuditWithChanges(db, [data], changes);
  await db.auditLog.create({ data });
}

/** Journal import and bulk cancellation pass complete snapshots, in posting order: one statement. */
export async function appendAuditLogs(tx: Prisma.TransactionClient, entries: AuditEntry[]) {
  if (!entries.length) return;
  await writeAuditWithChanges(tx, entries.map(auditLogData), entries.flatMap(changeOf));
}
