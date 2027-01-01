import {
  DuplicateExternalIdError,
  lockExternalId,
  setExternalId,
  type Tx,
  type Db,
} from "@niho-finance/db";
import { ApiError } from "../errors";
import type { OperationContext } from "../operation";

type Entity = "journal_entry" | "invoice";

export async function createNumbered(
  tx: Tx,
  context: OperationContext,
  entity: Entity,
  externalId: string | undefined,
  create: () => Promise<{ id: string }>,
) {
  const kind = { integrationId: context.integrationId, entity };
  if (externalId) {
    const taken = await lockExternalId(tx, kind, externalId);
    if (taken) {
      const cancelled =
        entity === "journal_entry"
          ? await tx.journalEntry.findFirst({ where: { id: taken, status: "voided" } })
          : ((await tx.invoice.findFirst({ where: { id: taken, status: "void" } })) ??
            (await tx.receipt.findFirst({ where: { id: taken, voidedAt: { not: null } } })));
      if (!cancelled) throw new DuplicateExternalIdError(externalId, taken);
      await setExternalId(tx, kind, taken, null, context);
    }
  }
  const { id } = await create();
  if (externalId) await setExternalId(tx, kind, id, externalId, context);
  return { id };
}

/** A cancelled record still shows its number, even after the next one takes it. */
export async function numbers(db: Db, context: OperationContext, entity: Entity, ids: string[]) {
  const rows = await db.externalReference.findMany({
    where: { integrationId: context.integrationId, entity, entityId: { in: ids } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { entityId: true, externalId: true },
  });
  return new Map(rows.map((row) => [row.entityId, row.externalId]));
}

export function missing(): never {
  throw new ApiError("not_found", "対象が見つかりません。ID を確かめてください");
}

/** Include historical references, just as numbers() does for a cancelled record. */
export async function numberedIds(
  db: Db,
  context: OperationContext,
  entity: Entity,
  externalId?: string,
) {
  if (externalId === undefined) return undefined;
  const rows = await db.externalReference.findMany({
    where: { integrationId: context.integrationId, entity, externalId },
    select: { entityId: true },
  });
  return rows.map((row) => row.entityId);
}

export function requirePage<T>(rows: T[] | null): T[] {
  if (!rows)
    throw new ApiError(
      "invalid_request",
      "続きの位置が見つかりません。after を付けずに読み直してください",
    );
  return rows;
}
