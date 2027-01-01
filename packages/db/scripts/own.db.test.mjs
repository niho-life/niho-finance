// Requires features: books
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "pg";
import {
  createPrismaClient,
  countActiveIntegrations,
  getIntegration,
  listIntegrations,
  issueIntegrationKey,
  findByExternalId,
} from "../src/index.ts";
import { runUserOperation } from "../../api/src/run.ts";
import { migrate } from "./own-migrate.mjs";
import { ownSql } from "../src/own.ts";

test("own: migrations, privileges and user operations", async (t) => {
  const db = createPrismaClient();
  const client = new Client({ connectionString: process.env.OWN_DATABASE_URL });
  const dir = mkdtempSync(join(tmpdir(), "own-db-"));
  t.after(async () => {
    await client.end();
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });
  cpSync(resolve("apps/web/samples/own"), dir, { recursive: true });
  const file = (name) => join(dir, "migrations", name);
  const role = "niho_finance_own";
  const before = await countActiveIntegrations(db);
  await migrate(dir);
  await migrate(dir);
  await client.connect();
  const rows = await db.$queryRaw`SELECT number, name FROM own.own_migration ORDER BY number`;
  assert.deepEqual(rows, [{ number: 1, name: "0001_visits.sql" }]);
  assert.equal(
    (await client.query("SELECT current_user AS login, current_schema() AS schema")).rows[0].login,
    role,
  );
  assert.equal((await client.query("SELECT current_schema() AS schema")).rows[0].schema, "own");
  assert.equal(
    (
      await client.query(
        "SELECT count(*)::int AS n FROM pg_auth_members WHERE member=current_user::regrole",
      )
    ).rows[0].n,
    0,
  );
  const [migration] = await db.$queryRaw`SELECT quote_ident(current_user) AS role`;
  for (const statement of [
    `SET ROLE ${migration.role}`,
    `SET SESSION AUTHORIZATION ${migration.role}`,
    "SELECT * FROM public.integration",
    "UPDATE public.integration SET name='test'",
    "CREATE TABLE forbidden (id int)",
    "ALTER TABLE visits ADD COLUMN forbidden text",
    "CREATE FUNCTION forbidden() RETURNS int LANGUAGE sql AS 'SELECT 1'",
    "COPY visits TO PROGRAM 'true'",
    "DELETE FROM own.own_migration",
  ])
    await assert.rejects(client.query(statement), statement);
  await client.query("RESET ROLE");
  assert.equal((await client.query("SELECT current_user AS login")).rows[0].login, role);
  await assert.rejects(client.query("SELECT * FROM public.integration"));
  const sql = ownSql(AbortSignal.timeout(15000));
  const memo = "visit 'test'";
  await sql`INSERT INTO visits (partner_id,visited_on,memo) VALUES ('partner-1',current_date,${memo})`;
  assert.deepEqual(await sql`SELECT memo FROM visits`, [{ memo }]);
  await assert.rejects(
    sql.transaction(async (query) => {
      await query`DELETE FROM visits`;
      throw new Error("rollback");
    }),
  );
  assert.deepEqual(await sql`SELECT memo FROM visits`, [{ memo }]);
  await assert.rejects(sql`SELECT * FROM public.integration`);
  await assert.rejects(sql("SELECT * FROM visits"), TypeError);
  await assert.rejects(sql`SELECT 1; SELECT 2`);
  await assert.rejects(sql`RESET ROLE`, TypeError);
  await assert.rejects(sql`SELECT pg_sleep(6)`, { code: "57014" });
  writeFileSync(file("0002_extra.sql"), "CREATE TABLE extra(id int); SELECT 1/0;");
  await assert.rejects(migrate(dir));
  assert.deepEqual(await db.$queryRaw`SELECT to_regclass('own.extra')::text AS name`, [
    { name: null },
  ]);
  writeFileSync(file("0002_extra.sql"), "CREATE TABLE extra(id int REFERENCES visits(id));");
  await assert.rejects(migrate(dir));
  writeFileSync(file("0002_extra.sql"), "CREATE TABLE extra(id int);");
  await migrate(dir);
  assert.deepEqual(await db.$queryRaw`SELECT number FROM own.own_migration ORDER BY number`, [
    { number: 1 },
    { number: 2 },
  ]);
  writeFileSync(file("0001_visits.sql"), "SELECT 1");
  await assert.rejects(migrate(dir), /changed/);
  assert.equal(await getIntegration(db, "own"), null);
  assert.equal(
    (await listIntegrations(db)).some((row) => row.id === "own"),
    false,
  );
  assert.equal(await countActiveIntegrations(db), before);
  const actor = "owner@example.test";
  await assert.rejects(issueIntegrationKey(db, "own", { actor }));
  assert.equal(await db.integrationKey.count({ where: { integrationId: "own" } }), 0);
  const user = { email: actor, role: "accountant" };
  const input = { kind: "customer", name: "架空の訪問先", externalId: "visit-1" };
  const call = (body) => runUserOperation(db, user, "partners.create", body, "request-1");
  const [a, b] = await Promise.all([call(input), call(input)]);
  assert.deepEqual(a.body, b.body);
  assert.equal(Number(a.replayed) + Number(b.replayed), 1);
  assert.equal(await db.partner.count({ where: { name: input.name } }), 1);
  assert.equal(
    await findByExternalId(db, { entity: "partner", integrationId: "own" }, input.externalId),
    a.body.id,
  );
  assert.equal(
    await db.auditLog.count({ where: { entityId: a.body.id, actor, action: "partner.create" } }),
    1,
  );
  await assert.rejects(call({ ...input, name: "別の訪問先" }), { code: "idempotency_mismatch" });
});
