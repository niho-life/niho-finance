import type { Db } from "./audit";

export async function customerFamily(tx: Db, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
 WITH RECURSIVE family AS (SELECT id FROM customer WHERE id=${id}
 UNION SELECT c.id FROM customer c JOIN family f ON c.merged_into_id=f.id)
 SELECT id FROM family`;
  return rows.map((r) => r.id);
}

export async function mergedCustomerId(db: Db, id: string) {
  const [row] = await db.$queryRaw<{ id: string }[]>`
 WITH RECURSIVE chain AS (
 SELECT id,merged_into_id FROM customer WHERE id=${id} AND merged_into_id IS NOT NULL
 UNION SELECT c.id,c.merged_into_id FROM customer c JOIN chain ON c.id=chain.merged_into_id
 ) SELECT id FROM chain WHERE merged_into_id IS NULL`;
  return row?.id ?? null;
}
