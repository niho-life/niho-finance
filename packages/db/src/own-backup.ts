import type { Db } from "./audit";
import type { Tx } from "./transaction";
export interface OwnSnapshot {
  releases: string[];
  shape: string;
  tables: Record<string, string[]>;
}
export async function readOwnSnapshot(db: Db) {
  const [row] = await db.$queryRaw<{ data: OwnSnapshot }[]>`SELECT public.own_snapshot() AS data`;
  return row!.data;
}
function quote(name: string) {
  return '"' + name.replaceAll('"', '""') + '"';
}
export function checkOwnSnapshot(current: OwnSnapshot, snapshot: OwnSnapshot) {
  if (
    current.shape !== snapshot.shape ||
    JSON.stringify(current.releases) !== JSON.stringify(snapshot.releases) ||
    JSON.stringify(Object.keys(current.tables).sort()) !==
      JSON.stringify(Object.keys(snapshot.tables).sort()) ||
    Object.values(current.tables).some((rows) => rows.length)
  )
    throw new Error("会社専用の表と移行を確認してください");
}
export async function restoreOwnSnapshot(tx: Tx, snapshot: OwnSnapshot) {
  checkOwnSnapshot(await readOwnSnapshot(tx), snapshot);
  // Until the commit: the entries of the book go in before their lines.
  await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
  for (const [name, rows] of Object.entries(snapshot.tables)) {
    const table = "own." + quote(name);
    const columns = await tx.$queryRaw<{ name: string }[]>`
 SELECT attname AS name FROM pg_attribute WHERE attrelid=${table}::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum`;
    const list = columns.map((c) => quote(c.name)).join(",");
    await tx.$executeRawUnsafe(
      `INSERT INTO ${table} (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM json_populate_recordset(NULL::${table},$1::json)`,
      "[" + rows.join(",") + "]",
    );
  }
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
  // The rest of the snapshot restores journal entries and their lines together.
  await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
}
