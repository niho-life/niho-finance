import { createHash } from "node:crypto";

const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
const list = (keys) => keys.map(quote).join(",");
const table = (name) => "own." + quote(name);
const role = "niho_finance_own";
const invalid = () => new Error("own: 表の形を確認し、新しい列を足してください");
function defaultValue(col) {
  const value = col.default;
  if (value === undefined) return "";
  if (col.type === "uuid" && value === "uuid") return " DEFAULT pg_catalog.gen_random_uuid()";
  if (col.type === "timestamptz" && value === "now") return " DEFAULT pg_catalog.now()";
  const literal = col.type === "jsonb" ? JSON.stringify(value) : String(value);
  return " DEFAULT '" + literal.replaceAll("'", "''") + "'::" + col.type;
}
function definition(col) {
  return col.type + defaultValue(col) + (col.null ? "" : " NOT NULL");
}
function reference(tables, col) {
  if (!col.references) return null;
  const { table, column } = col.references;
  return { table, column: column ?? tables[table].key[0] };
}
function indexName(name, kind, keys) {
  const suffix = createHash("sha256")
    .update(JSON.stringify([name, kind, keys]))
    .digest("hex");
  return "own_" + suffix.slice(0, 48);
}
function indexes(name, decl) {
  return [
    ...(decl.key ? [["primary", decl.key]] : []),
    ...(decl.unique ?? []).map((keys) => ["unique", keys]),
    ...(decl.index ?? []).map((keys) => ["index", keys]),
  ].map(([kind, keys]) => ({ kind, keys, name: indexName(name, kind, keys) }));
}
function compare(before, after) {
  if (
    before.type !== after.type ||
    before.default !== after.default ||
    JSON.stringify(before.ref) !== JSON.stringify(after.ref) ||
    (before.null && !after.null)
  )
    throw invalid();
}
function history(versions) {
  const known = new Map();
  for (const tables of versions) {
    for (const [name, decl] of Object.entries(tables)) {
      if (!known.has(name))
        known.set(name, { key: decl.key, columns: new Map(), indexes: new Map() });
      const old = known.get(name);
      if (JSON.stringify(old.key) !== JSON.stringify(decl.key)) throw invalid();
      for (const [key, col] of Object.entries(decl.columns)) {
        const next = { ...col, ref: reference(tables, col) };
        const prev = old.columns.get(key);
        if (prev) compare(prev, next);
        old.columns.set(key, next);
      }
      for (const index of indexes(name, decl)) old.indexes.set(index.name, index);
    }
  }
  return known;
}

async function inspect(client, known) {
  const { rows } = await client.query(`SELECT c.relname AS name,a.attname AS key,
   format_type(a.atttypid,a.atttypmod) AS type, NOT a.attnotnull AS nullable,
   d.oid IS NOT NULL AS has_default,
   (SELECT jsonb_build_object('table',p.relname,'column',att.attname)
     FROM pg_constraint k JOIN pg_class p ON p.oid=k.confrelid
      JOIN pg_attribute att ON att.attrelid=p.oid AND att.attnum=k.confkey[1]
     WHERE k.conrelid=c.oid AND k.contype='f' AND k.conkey=ARRAY[a.attnum]) AS ref
   FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
   LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
   WHERE c.relnamespace='own'::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped`);
  const expected = [...known.values()].reduce((n, t) => n + t.columns.size, 0);
  if (rows.length !== expected) throw invalid();
  for (const row of rows) {
    const col = known.get(row.name)?.columns.get(row.key);
    if (
      !col ||
      row.type !==
        ({ integer: "integer", timestamptz: "timestamp with time zone" }[col.type] ?? col.type) ||
      row.nullable !== !!col.null ||
      row.has_default !== (col.default !== undefined) ||
      row.ref?.table !== col.ref?.table ||
      row.ref?.column !== col.ref?.column
    )
      throw invalid();
  }
  const { rows: actual } = await client.query(`SELECT c.relname AS name,idx.relname AS "index",
  i.indisprimary AS "primary",i.indisunique AS "unique",i.indisvalid AS valid,
  ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY AS x(num,ord)
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=x.num ORDER BY x.ord) AS keys
  FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_class idx ON idx.oid=i.indexrelid
  WHERE c.relnamespace='own'::regnamespace`);
  if (actual.length !== [...known.values()].reduce((n, t) => n + t.indexes.size, 0))
    throw invalid();
  for (const row of actual) {
    const idx = known.get(row.name)?.indexes.get(row.index);
    if (
      !idx ||
      !row.valid ||
      row.primary !== (idx.kind === "primary") ||
      row.unique !== (idx.kind !== "index") ||
      JSON.stringify(row.keys) !== JSON.stringify(idx.keys)
    )
      throw invalid();
  }
}

export async function applyTables(client, versions, tables) {
  await client.query("SET LOCAL standard_conforming_strings=on; SET LOCAL search_path=pg_catalog");
  const known = history(versions);
  await inspect(client, known);
  history([...versions, tables]);
  const references = [];
  for (const [name, decl] of Object.entries(tables)) {
    const old = known.get(name);
    const columns = Object.entries(decl.columns);
    if (!old)
      await client.query(
        "CREATE TABLE " +
          table(name) +
          " (" +
          columns.map(([key, col]) => quote(key) + " " + definition(col)).join(",") +
          ")",
      );
    for (const [key, col] of columns) {
      const prev = old?.columns.get(key);
      if (prev) {
        if (!prev.null && col.null)
          await client.query(
            "ALTER TABLE " + table(name) + " ALTER COLUMN " + quote(key) + " DROP NOT NULL",
          );
        continue;
      }
      if (old) {
        if (!col.null && col.default === undefined) throw invalid();
        await client.query(
          "ALTER TABLE " + table(name) + " ADD COLUMN " + quote(key) + " " + definition(col),
        );
      }
      const ref = reference(tables, col);
      if (ref)
        references.push(
          "ALTER TABLE " +
            table(name) +
            " ADD FOREIGN KEY (" +
            quote(key) +
            ") REFERENCES " +
            table(ref.table) +
            " (" +
            quote(ref.column) +
            ") DEFERRABLE INITIALLY IMMEDIATE",
        );
    }
    for (const idx of indexes(name, decl)) {
      if (old?.indexes.has(idx.name)) continue;
      const keys = "(" + list(idx.keys) + ")";
      if (idx.kind === "index")
        await client.query("CREATE INDEX " + quote(idx.name) + " ON " + table(name) + keys);
      else
        await client.query(
          "ALTER TABLE " +
            table(name) +
            " ADD CONSTRAINT " +
            quote(idx.name) +
            (idx.kind === "primary" ? " PRIMARY KEY " : " UNIQUE ") +
            keys,
        );
    }
  }
  for (const sql of references) await client.query(sql);
  for (const name of new Set([...known.keys(), ...Object.keys(tables)])) {
    const declared = Object.hasOwn(tables, name) ? Object.keys(tables[name].columns) : [];
    const keys = list([...new Set([...(known.get(name)?.columns.keys() ?? []), ...declared])]);
    await client.query("REVOKE ALL ON " + table(name) + " FROM PUBLIC," + role);
    await client.query("REVOKE ALL (" + keys + ") ON " + table(name) + " FROM PUBLIC," + role);
    if (declared.length) {
      const columns = "(" + list(declared) + ")";
      await client.query(
        "GRANT SELECT " +
          columns +
          ",INSERT " +
          columns +
          ",UPDATE " +
          columns +
          ",DELETE ON " +
          table(name) +
          " TO " +
          role,
      );
    }
  }
}
