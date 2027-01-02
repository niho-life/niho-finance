import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { Client } from "pg";
import { checkContract } from "../../../apps/web/lib/own/contract.ts";
import { requireDatabaseUrl, describeDatabaseUrl, assertNihoFinanceDatabase } from "../src/env.ts";

const root = resolve(import.meta.dirname, "../../..");
export function migrations(dir) {
  const folder = join(dir, "migrations");
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name, index) => {
      if (!/^\d{4}_[a-zA-Z0-9_-]+\.sql$/.test(name) || Number(name.slice(0, 4)) !== index + 1)
        throw new Error(`own: ${name}: number the migrations from 0001 without a gap`);
      const sql = readFileSync(join(folder, name), "utf8");
      if (
        !sql.trim() ||
        /(?:^|;)\s*(begin|commit|rollback|end|abort|savepoint|start transaction)\b/i.test(sql)
      )
        throw new Error(`own: ${name}: empty, or has BEGIN / COMMIT / ROLLBACK`);
      return {
        number: index + 1,
        name,
        sql,
        sha256: createHash("sha256").update(sql).digest("hex"),
      };
    });
}

async function transaction(client, run) {
  await client.query("BEGIN");
  try {
    await run();
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function setup(client, password) {
  const {
    rows: [{ datname: name }],
  } = await client.query("SELECT current_database() AS datname");
  const datname = name.replaceAll('"', '""');
  await client.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='niho_finance_own') THEN
        CREATE ROLE niho_finance_own LOGIN NOINHERIT NOCREATEROLE NOCREATEDB;
      END IF;
    END $$;
    ALTER ROLE niho_finance_own LOGIN NOINHERIT NOCREATEROLE NOCREATEDB PASSWORD '${password}';
    ALTER ROLE niho_finance_own IN DATABASE "${datname}" SET search_path=own;
    ALTER ROLE niho_finance_own IN DATABASE "${datname}" SET statement_timeout='5s';
    REVOKE CREATE,TEMPORARY ON DATABASE "${datname}" FROM PUBLIC,niho_finance_own;
    GRANT TEMPORARY ON DATABASE "${datname}" TO CURRENT_USER;
    REVOKE ALL ON SCHEMA public FROM PUBLIC,niho_finance_own;
    GRANT USAGE,CREATE ON SCHEMA public TO CURRENT_USER;
    CREATE SCHEMA IF NOT EXISTS own;
    REVOKE ALL ON SCHEMA own FROM PUBLIC,niho_finance_own;
    GRANT USAGE ON SCHEMA own TO niho_finance_own;
    CREATE TABLE IF NOT EXISTS own.own_migration (
      number integer PRIMARY KEY, name text NOT NULL, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    );
    REVOKE ALL ON own.own_migration FROM niho_finance_own;
    CREATE OR REPLACE FUNCTION public.own_snapshot() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $snapshot$
    DECLARE
      item record;
      data jsonb := '{}'::jsonb;
      content jsonb;
    BEGIN
      FOR item IN SELECT relname FROM pg_class WHERE relnamespace='own'::regnamespace
        AND relkind IN ('r','p') AND NOT relispartition AND relname <> 'own_migration'
      LOOP
        EXECUTE format('SELECT coalesce(jsonb_agg(row_to_json(t)::text ORDER BY row_to_json(t)::text),''[]''::jsonb) FROM own.%I t',item.relname) INTO content;
        data := data || jsonb_build_object(item.relname,content);
      END LOOP;
      RETURN jsonb_build_object('tables',data,'migrations',
        (SELECT jsonb_agg(sha256 ORDER BY number) FROM own.own_migration));
    END $snapshot$;
    REVOKE ALL ON FUNCTION public.own_snapshot() FROM PUBLIC;
    DO $$ BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname='niho_finance_app') THEN
        GRANT EXECUTE ON FUNCTION public.own_snapshot() TO niho_finance_app;
        GRANT USAGE ON SCHEMA public TO niho_finance_app;
        GRANT TEMPORARY ON DATABASE "${datname}" TO niho_finance_app;
      END IF;
      IF EXISTS (SELECT FROM pg_roles WHERE rolname='niho_finance_own' AND
        (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR
        EXISTS (SELECT FROM pg_auth_members WHERE member=pg_roles.oid) OR
        has_database_privilege(oid,current_database(),'CREATE,TEMP') OR
        has_schema_privilege(oid,'public','USAGE,CREATE') OR has_schema_privilege(oid,'own','CREATE')))
        THEN RAISE EXCEPTION 'unsafe own privileges';
      END IF;
    END $$;
    INSERT INTO public.integration(id,name,scopes,is_active,created_by,updated_at)
      VALUES ('own','会社専用の処理',ARRAY[]::text[],false,'own',now()) ON CONFLICT(id) DO NOTHING;
  `);
}

export async function migrate(dir) {
  checkContract(JSON.parse(readFileSync(join(dir, "finance.json"), "utf8")));
  const files = migrations(dir);
  const url = requireDatabaseUrl();
  const own = process.env.OWN_DATABASE_URL;
  if (!own) throw new Error("Check OWN_DATABASE_URL");
  assertNihoFinanceDatabase(own);
  const login = new URL(own);
  const base = new URL(url);
  const password = login.password;
  if (
    login.username !== "niho_finance_own" ||
    login.searchParams.has("user") ||
    !/^[a-zA-Z0-9]+$/.test(password) ||
    login.host !== base.host ||
    login.searchParams.get("host") !== base.searchParams.get("host") ||
    describeDatabaseUrl(own).database !== describeDatabaseUrl(url).database
  )
    throw new Error("Check OWN_DATABASE_URL");
  const client = new Client({ connectionString: url });
  try {
    await client.connect();
    await client.query("SELECT pg_advisory_lock(hashtext('own.migration'))");
    await transaction(client, async () => {
      await setup(client, password);
      const { rows } = await client.query(
        "SELECT number,name,sha256 FROM own.own_migration ORDER BY number",
      );
      for (const [index, row] of rows.entries()) {
        const file = files[index];
        if (
          !file ||
          row.number !== file.number ||
          row.name !== file.name ||
          row.sha256 !== file.sha256
        )
          throw new Error(`own: ${row.name}: changed or removed after it was applied`);
      }
      files.splice(0, rows.length);
    });
    for (const file of files) {
      await transaction(client, async () => {
        await client.query("SET LOCAL search_path=own");
        await client.query(file.sql);
        await client.query(
          "GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA own TO niho_finance_own; REVOKE ALL ON own.own_migration FROM niho_finance_own; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA own TO niho_finance_own",
        );
        await client.query("INSERT INTO own.own_migration(number,name,sha256) VALUES ($1,$2,$3)", [
          file.number,
          file.name,
          file.sha256,
        ]);
      }).catch((error) => {
        throw new Error(`own: ${file.name}: ${error.message}`);
      });
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] === import.meta.filename) {
  const dir = resolve(root, process.env.OWN_DIR || "apps/web/own");
  if (existsSync(dir) || process.env.OWN_DIR) {
    try {
      checkContract(JSON.parse(readFileSync(join(dir, "finance.json"), "utf8")));
    } catch (error) {
      console.error(
        error.message.startsWith("own contract ") ? error.message : "own: check finance.json",
      );
      process.exit(1);
    }
    if (!process.argv.includes("--check"))
      await migrate(dir).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
  }
}
