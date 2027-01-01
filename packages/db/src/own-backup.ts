import type { Db } from "./audit";
import type { Tx } from "./transaction";
export interface OwnSnapshot {
  migrations: string[] | null;
  tables: Record<string, string[]>;
}
export async function readOwnSnapshot(db: Db) {
  const [row] = await db.$queryRaw<{ data: OwnSnapshot }[]>`SELECT public.own_snapshot() AS data`;
  return row!.data;
}
function quote(name: string) {
  return '"' + name.replaceAll('"', '""') + '"';
}
export async function restoreOwnSnapshot(tx: Tx, snapshot: OwnSnapshot) {
  const current = await readOwnSnapshot(tx);
  if (
    JSON.stringify(current.migrations) !== JSON.stringify(snapshot.migrations) ||
    JSON.stringify(Object.keys(current.tables).sort()) !==
      JSON.stringify(Object.keys(snapshot.tables).sort()) ||
    Object.values(current.tables).some((rows) => rows.length)
  )
    throw new Error("会社専用の表と移行を確認してください");
  const pending = new Map(Object.entries(snapshot.tables));
  const dependencies = await tx.$queryRaw<{ child: string; parent: string }[]>`
 SELECT child.relname AS child,parent.relname AS parent FROM pg_constraint c
 JOIN pg_class child ON child.oid=c.conrelid JOIN pg_class parent ON parent.oid=c.confrelid
 WHERE c.contype='f' AND child.relnamespace='own'::regnamespace AND parent.oid<>child.oid`;
  while (pending.size) {
    const ready = [...pending].filter(
      ([name]) => !dependencies.some((dep) => dep.child === name && pending.has(dep.parent)),
    );
    if (!ready.length) throw new Error("会社専用の表の参照を確認してください");
    for (const [name, rows] of ready) {
      const table = "own." + quote(name);
      const columns = await tx.$queryRaw<{ name: string; sequence: string | null }[]>`
 SELECT attname AS name,pg_get_serial_sequence(${table},attname) AS sequence
 FROM pg_attribute WHERE attrelid=${table}::regclass AND attnum>0 AND NOT attisdropped AND attgenerated='' ORDER BY attnum`;
      const list = columns.map((c) => quote(c.name)).join(",");
      await tx.$executeRawUnsafe(
        `INSERT INTO ${table} (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM json_populate_recordset(NULL::${table},$1::json)`,
        "[" + rows.join(",") + "]",
      );
      for (const column of columns) {
        if (column.sequence)
          await tx.$queryRawUnsafe(
            `SELECT setval($1::regclass,max(${quote(column.name)}))::text FROM ${table}`,
            column.sequence,
          );
      }
      pending.delete(name);
    }
  }
}
