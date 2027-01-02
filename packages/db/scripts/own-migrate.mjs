import { review } from "../../../apps/web/lib/own/approval.ts";
import { checkOwnSnapshot } from "../src/own-backup.ts";
import { newId } from "../src/ids.ts";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, lstatSync } from "node:fs";
import { resolve, join } from "node:path";
import { Client } from "pg";
import { finance, validateManifest, recordedTables } from "../../../apps/web/lib/own/contract.ts";
import { requireDatabaseUrl, describeDatabaseUrl, assertNihoFinanceDatabase } from "../src/env.ts";
import { applyTables } from "./own-tables.mjs";

const root = resolve(import.meta.dirname, "../../..");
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
    CREATE OR REPLACE FUNCTION public.own_snapshot() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $snapshot$
    DECLARE
      item record;
      data jsonb := '{}'::jsonb;
      content jsonb;
    BEGIN
      FOR item IN SELECT relname FROM pg_class WHERE relnamespace='own'::regnamespace
        AND relkind IN ('r','p') AND NOT relispartition
      LOOP
        EXECUTE format('SELECT coalesce(jsonb_agg(row_to_json(t)::text ORDER BY row_to_json(t)::text),''[]''::jsonb) FROM own.%I t',item.relname) INTO content;
        data := data || jsonb_build_object(item.relname,content);
      END LOOP;
      RETURN jsonb_build_object('tables',data,'releases',
        (SELECT jsonb_agg(hash ORDER BY hash) FROM public.own_release),
        'shape',(SELECT jsonb_agg(jsonb_build_array(c.relname,a.attname,format_type(a.atttypid,a.atttypmod),a.attnotnull,
            pg_get_expr(d.adbin,d.adrelid),
            (SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY pg_get_constraintdef(k.oid)) FROM pg_constraint k WHERE k.conrelid=c.oid),
            (SELECT jsonb_agg(pg_get_indexdef(i.indexrelid) ORDER BY pg_get_indexdef(i.indexrelid)) FROM pg_index i WHERE i.indrelid=c.oid))
          ORDER BY c.relname,a.attname)::text FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid
          LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
          WHERE c.relnamespace='own'::regnamespace AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped));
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

async function withMigration(run) {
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
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('own.migration'))");
    await run(client, password);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

export async function migrate(dir) {
  const bytes = readFileSync(join(dir, "manifest.json"));
  if (bytes.length > 1024 * 1024) throw new Error("own: manifest too large");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const raw = JSON.parse(bytes);
  await withMigration(async (client, password) => {
    const legacy = await client.query("SELECT to_regclass('own.own_migration') AS name");
    if (legacy.rows[0].name) {
      const { rowCount } = await client.query("SELECT 1 FROM own.own_migration LIMIT 1");
      if (rowCount) throw new Error("own: 番号 1 の移行記録がある DB は使えません");
      await client.query("DROP TABLE own.own_migration");
    }
    const { rows } = await client.query(
      "SELECT hash,manifest,payroll,active FROM public.own_release ORDER BY applied_at,hash",
    );
    const { manifest, payroll } = validateManifest(
      raw,
      rows.some((row) => row.payroll),
    );
    await setup(client, password);
    await applyTables(
      client,
      rows.map((row) => recordedTables(row.manifest)),
      manifest.tables,
    );
    if (!rows.some((row) => row.active && row.hash === hash)) {
      const {
        rows: [previous],
      } = await client.query(
        "SELECT approved_rows FROM public.own_release WHERE approved_at IS NOT NULL ORDER BY approved_at DESC,hash DESC LIMIT 1",
      );
      const decision = review(
        manifest,
        previous?.approved_rows ?? null,
        rows.some((row) => row.payroll),
      );
      const approved = decision.required ? null : JSON.stringify(decision.rows);
      await client.query("UPDATE public.own_release SET active=false WHERE active");
      await client.query(
        `
        INSERT INTO public.own_release(hash,manifest,payroll,applied_at,active,approved_rows,approved_at)
        VALUES($1,$2,$3,clock_timestamp(),true,$4,CASE WHEN $4::jsonb IS NOT NULL THEN clock_timestamp() END)
        ON CONFLICT(hash) DO UPDATE SET active=true,applied_at=excluded.applied_at,
        approved_rows=excluded.approved_rows,approved_at=excluded.approved_at,approved_by=NULL`,
        [hash, manifest, payroll, approved],
      );
      if (approved)
        await client.query(
          `
        INSERT INTO public.audit_log(id,actor,action,entity,entity_id,after)
        SELECT $1,'system','own.approve','own_release',hash,jsonb_build_object('rows',approved_rows,'approvedAt',approved_at)
        FROM public.own_release WHERE hash=$2`,
          [newId(), hash],
        );
    }
  });
}

export async function restoreOwnTables(snapshot) {
  const releases = snapshot.tables.own_release;
  const invalid = () => new Error("会社専用の表と版の記録を確認してください");
  if (
    !Array.isArray(releases) ||
    !releases.every(
      (row) =>
        typeof row.hash === "string" &&
        /^[0-9a-f]{64}$/.test(row.hash) &&
        typeof row.applied_at === "string" &&
        Number.isFinite(Date.parse(row.applied_at)),
    )
  )
    throw invalid();
  const sorted = [...releases].sort(
    (a, b) => Date.parse(a.applied_at) - Date.parse(b.applied_at) || a.hash.localeCompare(b.hash),
  );
  const versions = sorted.map((row) => recordedTables(row.manifest));
  await withMigration(async (client, password) => {
    const {
      rows: [state],
    } = await client.query(`SELECT EXISTS (SELECT FROM public.own_release) AS existing,
      EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='own' AND c.relkind IN ('r','p','v','m','f')) AS tables`);
    if (state.existing) {
      const { rowCount } = await client.query(
        `WITH incoming AS (
        SELECT * FROM jsonb_populate_recordset(NULL::public.own_release,$1::jsonb)
      )
      (SELECT * FROM public.own_release EXCEPT ALL SELECT * FROM incoming)
      UNION ALL
      (SELECT * FROM incoming EXCEPT ALL SELECT * FROM public.own_release)`,
        [JSON.stringify(sorted)],
      );
      if (rowCount) throw invalid();
    } else {
      if (state.tables) throw invalid();
      await setup(client, password);
      const history = [];
      for (const [index, row] of sorted.entries()) {
        const tables = versions[index];
        await applyTables(client, history, tables);
        history.push(tables);
        await client.query(
          "INSERT INTO public.own_release SELECT * FROM jsonb_populate_record(NULL::public.own_release,$1::jsonb)",
          [row],
        );
      }
      const active = sorted.findIndex((row) => row.active);
      if (active !== sorted.length - 1) await applyTables(client, history, versions[active] ?? {});
    }
    const {
      rows: [{ data }],
    } = await client.query("SELECT public.own_snapshot() AS data");
    checkOwnSnapshot(data, snapshot.own);
  });
}

export function installedHash() {
  const dir = resolve(process.env.NIHO_FINANCE_OWN_DIR || join(root, "apps/web/.own/dist"));
  try {
    const file = join(dir, "manifest.json");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return null;
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

if (process.argv[1] === import.meta.filename) {
  try {
    const source = resolve(root, process.env.OWN_DIR || "apps/web/own");
    const dir = resolve(process.env.NIHO_FINANCE_OWN_DIR || join(root, "apps/web/.own/dist"));
    if (existsSync(join(source, "finance.json")) || process.env.OWN_DIR) {
      const info = finance.safeParse(
        JSON.parse(readFileSync(join(source, "finance.json"), "utf8")),
      );
      if (!info.success) throw new Error("own: finance.json の番号は 2 が必要です");
      if (!process.env.NIHO_FINANCE_OWN_DIR && !process.argv.includes("--check")) {
        const { link } = await import("../../../apps/web/scripts/own/link.mjs");
        await link(source);
      }
    }
    if (existsSync(join(dir, "manifest.json")) || process.env.NIHO_FINANCE_OWN_DIR) {
      if (process.argv.includes("--check"))
        validateManifest(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")));
      else await migrate(dir);
    }
  } catch (error) {
    console.error(
      error.message.startsWith("own:")
        ? error.message.split("\n")[0]
        : "own: 表・宣言・接続設定を確認してください",
    );
    process.exitCode = 1;
  }
}
