import { Client, DatabaseError, Query, types } from "pg";
import { assertNihoFinanceDatabase, loadRootEnv } from "./env";

const limit = 1024 * 1024;
export class CommitUnknown extends Error {}

function connection() {
  loadRootEnv();
  const connectionString = process.env.OWN_DATABASE_URL;
  const url = connectionString ? new URL(connectionString) : null;
  if (!connectionString || url?.username !== "niho_finance_own" || url.searchParams.has("user"))
    throw new Error("Check OWN_DATABASE_URL");
  assertNihoFinanceDatabase(connectionString);
  return new Client({
    connectionString,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    types: {
      getTypeParser(oid, format) {
        if (oid === types.builtins.DATE && format !== "binary") return (value: string) => value;
        return types.getTypeParser(oid, format) as (value: string) => unknown;
      },
    },
  });
}

async function terminate(pid: number) {
  const control = connection();
  control.on("error", () => {});
  try {
    await control.connect();
    const query = { text: "SELECT pg_terminate_backend($1)", values: [pid], query_timeout: 2000 };
    await control.query(query);
  } finally {
    await control.end();
  }
}

function rows(client: Client, text: string, values: unknown[], number: number, stop: () => void) {
  return new Promise<object[]>((resolve, reject) => {
    const config = { text, values, queryMode: "extended" };
    const query = new Query<Record<string, unknown>>(config);
    const result: object[] = [];
    let size = Buffer.byteLength(JSON.stringify({ type: "answer", number, value: [] }));
    let received = 0;
    const stream = client.connection.stream;
    function count(chunk: Buffer) {
      received += chunk.length;
      if (received > 4 * limit) {
        stream.destroy();
        reject(new Error("SQL result limit"));
        stop();
      }
    }
    // Count before pg buffers a complete row, including on a TLS connection.
    stream.prependListener("data", count);
    const cleanup = () => stream.off("data", count);
    query.on("row", (row) => {
      if (size > limit) return;
      size += Buffer.byteLength(JSON.stringify(row)) + (result.length ? 1 : 0);
      if (result.length >= 10000 || size > limit) {
        size = limit + 1;
        stop();
        reject(new Error("SQL result limit"));
        return;
      }
      result.push(row);
    });
    query.on("error", cleanup);
    query.on("end", cleanup);
    query.on("error", reject);
    query.on("end", () => resolve(result));
    client.query(query);
  });
}

export function ownSql(signal: AbortSignal, deadline: number, write: boolean) {
  let client: Client | undefined;
  let pid: number | undefined;
  let closed = false;
  let committing = false;
  let transaction = false;
  let opening = false;
  let tail: Promise<unknown> = Promise.resolve();
  let ending: Promise<void> | undefined;
  function close() {
    closed = true;
    signal.removeEventListener("abort", stop);
    if (client) ending ??= client.end();
    return ending;
  }
  function stop() {
    if (closed) return;
    if (opening) client?.connection.stream.destroy();
    if (pid && (transaction || opening)) void terminate(pid).catch(() => {});
    void close()?.catch(() => {});
  }
  signal.addEventListener("abort", stop, { once: true });
  function check() {
    signal.throwIfAborted();
    if (closed || Date.now() >= deadline) throw new Error("SQL closed");
  }
  async function open(disconnected?: () => void) {
    check();
    if (client) throw new Error("SQL already open");
    client = connection();
    client.on("error", () => {
      stop();
      disconnected?.();
    });
    opening = true;
    const timer = setTimeout(stop, deadline - Date.now());
    try {
      await client.connect();
      check();
      const result = await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      pid = result.rows[0]!.pid;
      check();
      await client.query("SET statement_timeout=" + (deadline - Date.now()));
      await client.query("SELECT pg_advisory_lock_shared(hashtext('own.migration'))");
      check();
      await client.query("SET statement_timeout=5000");
      check();
    } catch (error) {
      stop();
      throw error;
    } finally {
      clearTimeout(timer);
      opening = false;
    }
  }
  async function begin() {
    check();
    if (!client) throw new Error("SQL closed");
    await client.query(write ? "BEGIN" : "BEGIN READ ONLY");
    transaction = true;
    const result = await client.query<{ allowed: boolean }>(
      `SELECT session_user='niho_finance_own' AND current_user=session_user
    AND NOT has_schema_privilege('public','USAGE') AND NOT has_schema_privilege('own','CREATE')
    AND ($1::boolean OR current_setting('transaction_read_only')='on') AS allowed`,
      [write],
    );
    if (!result.rows[0]?.allowed) throw new Error("Invalid own privileges");
  }
  async function finish(action: "COMMIT" | "ROLLBACK") {
    check();
    committing = action === "COMMIT";
    const timer = setTimeout(stop, Math.min(5000, deadline - Date.now()));
    const result = await client!
      .query(action)
      .catch((error: unknown) => {
        // The server refused the commit. Without its answer the result stays unknown.
        if (committing && !(error instanceof DatabaseError && error.severity === "ERROR"))
          throw new CommitUnknown();
        committing = false;
        throw error;
      })
      .finally(() => clearTimeout(timer));
    committing = false;
    transaction = false;
    if (result.command !== action) throw new Error("own transaction rolled back");
  }
  function serial<T>(fn: () => Promise<T>) {
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  }
  function sql(text: string, values: unknown[], number = 1000) {
    return serial(async () => {
      check();
      if (
        !/^\s*(select|insert|update|delete|with)\b/i.test(text) ||
        !Array.isArray(values) ||
        values.some(
          (v) =>
            v !== null && typeof v !== "boolean" && typeof v !== "string" && !Number.isFinite(v),
        )
      )
        throw new Error("Invalid SQL");
      const implicit = !transaction;
      if (implicit) await begin();
      const remaining = Math.min(5000, deadline - Date.now());
      check();
      const timer = setTimeout(stop, remaining);
      try {
        await client!.query("SET LOCAL statement_timeout=" + remaining);
        check();
        const result = await rows(client!, text, values, number, stop);
        if (implicit) await finish("COMMIT");
        return result;
      } catch (error) {
        if (implicit && !closed && transaction) await finish("ROLLBACK").catch(stop);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    });
  }
  return {
    open,
    sql,
    begin: () => serial(begin),
    commit: () => serial(() => finish("COMMIT")),
    rollback: () => serial(() => finish("ROLLBACK")),
    close,
    get committing() {
      return committing;
    },
  };
}
