/**
 * 先方の番号 (27-platform §5.4): the number an 連携先 has for something in the book, by kind
 * (`entity`, the audit log's name). Numbers are in URLs, which access logs keep: only letters that
 * cannot spell a name or a mail address.
 */
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import type { Tx } from "./transaction";

/** `.` and `..` mean another path in a URL. */
export const EXTERNAL_ID_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._:-]{1,100}$/;

export interface ExternalNumberKind {
  integrationId: string;
  entity: string;
}

/** The number already belongs to something else. `entityId` is what has it. */
export class DuplicateExternalIdError extends SettingsError {
  readonly entityId: string;

  constructor(externalId: string, entityId: string) {
    super(`先方の番号「${externalId}」はすでに使われています`, { field: "externalId" });
    this.name = "DuplicateExternalIdError";
    this.entityId = entityId;
  }
}

/** What has this number now, or `null`. */
export async function findByExternalId(
  db: Db,
  kind: ExternalNumberKind,
  externalId: string,
): Promise<string | null> {
  const row = await db.externalReference.findFirst({
    where: { ...kind, externalId, removedAt: null },
    select: { entityId: true },
  });
  return row?.entityId ?? null;
}

/**
 * `findByExternalId` for a write: until the transaction ends, no other one gets an answer for the
 * same number. Call it before anything else the write locks.
 */
export async function lockExternalId(
  tx: Tx,
  kind: ExternalNumberKind,
  externalId: string,
): Promise<string | null> {
  const key = `external:${kind.integrationId}:${kind.entity}:${externalId}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text AS "locked"`;
  return findByExternalId(tx, kind, externalId);
}

/** The numbers of `entityIds`, by ID. */
export async function listExternalIds(
  db: Db,
  kind: ExternalNumberKind,
  entityIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = await db.externalReference.findMany({
    where: { ...kind, entityId: { in: [...entityIds] }, removedAt: null },
    select: { entityId: true, externalId: true },
  });
  return new Map(rows.map((row) => [row.entityId, row.externalId]));
}

/** Gives `entityId` the number, or takes it away (`null`). The one it had stays as history. */
export async function setExternalId(
  tx: Tx,
  kind: ExternalNumberKind,
  entityId: string,
  externalId: string | null,
  options: { actor: string },
): Promise<void> {
  const current = await tx.externalReference.findFirst({
    where: { ...kind, entityId, removedAt: null },
  });
  if ((current?.externalId ?? null) === externalId) return;
  if (externalId !== null) {
    const taken = await lockExternalId(tx, kind, externalId);
    if (taken) throw new DuplicateExternalIdError(externalId, taken);
  }
  if (current) {
    await tx.externalReference.update({
      where: { id: current.id },
      data: { removedAt: new Date() },
    });
  }
  if (externalId !== null) {
    await tx.externalReference.create({ data: { id: newId(), ...kind, entityId, externalId } });
  }
  await appendAuditLog(tx, {
    actor: options.actor,
    action: `${kind.entity}.external_id`,
    entity: kind.entity,
    entityId,
    before: { externalId: current?.externalId ?? null },
    after: { externalId },
  });
}
