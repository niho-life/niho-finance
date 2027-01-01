import { Pool, type PoolClient } from "pg";
import { assertNihoFinanceDatabase, loadRootEnv } from "./env";

const shared = globalThis as typeof globalThis & { ownPool?: Pool };
function pool() {
  if (shared.ownPool) return shared.ownPool;
  loadRootEnv();
  const connectionString = process.env.OWN_DATABASE_URL;
  const url = connectionString ? new URL(connectionString) : null;
  if (!connectionString || url?.username !== "niho_finance_own" || url.searchParams.has("user"))
    throw new Error("Check OWN_DATABASE_URL");
  assertNihoFinanceDatabase(connectionString);
  const db = new Pool({
    connectionString,
    max: 2,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
  });
  db.on("error", () => console.error("own: pool error"));
  shared.ownPool = db;
  return db;
}

type Query = <Row extends object>(
  parts: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Row[]>;
function statement(client: PoolClient, signal: AbortSignal): Query {
  return async <Row extends object>(parts: TemplateStringsArray, ...values: unknown[]) => {
    signal.throwIfAborted();
    if (
      !Array.isArray(parts) ||
      !Array.isArray(parts.raw) ||
      !Object.isFrozen(parts) ||
      !Object.isFrozen(parts.raw) ||
      parts.length !== values.length + 1
    )
      throw new TypeError("Use a SQL template");
    const text = parts.reduce((sql, part, i) => sql + "$" + i + part);
    if (!/^\s*(select|insert|update|delete|with)\b/i.test(text))
      throw new TypeError("Expected a data statement");
    // Extended protocol accepts exactly one statement even without parameters.
    const query = { text, values, queryMode: "extended" };
    return (await client.query<Row>(query)).rows;
  };
}

export function ownSql(signal: AbortSignal) {
  async function transaction<T>(run: (sql: Query) => Promise<T>) {
    signal.throwIfAborted();
    const client = await pool().connect();
    let closed = false;
    const abort = () => {
      closed = true;
      client.release(true);
    };
    signal.addEventListener("abort", abort, { once: true });
    const local = new AbortController();
    try {
      signal.throwIfAborted();
      await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout=5000");
      const { rows } = await client.query<{
        allowed: boolean;
      }>(`SELECT session_user='niho_finance_own'
        AND current_user=session_user AND NOT has_schema_privilege('public','USAGE')
        AND NOT has_schema_privilege('own','CREATE') AS allowed`);
      if (!rows[0]?.allowed) throw new Error("Invalid own privileges");
      const result = await run(statement(client, local.signal));
      local.abort();
      signal.throwIfAborted();
      const resultStatus = await client.query("COMMIT");
      if (resultStatus.command !== "COMMIT") throw new Error("own transaction rolled back");
      return result;
    } catch (error) {
      local.abort();
      if (!closed) await client.query("ROLLBACK").catch(abort);
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      if (!closed) client.release();
    }
  }
  const sql: Query = (parts, ...values) => transaction((query) => query(parts, ...values));
  return Object.assign(sql, { transaction });
}
