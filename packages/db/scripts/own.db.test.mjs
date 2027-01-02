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
import { ownValues } from "../../../apps/web/lib/own/values.ts";
import { sendOwn } from "../../../apps/web/lib/own/changes.ts";
import { defineOwn } from "../../../apps/web/lib/own/server.ts";
import { externalApi } from "../src/features/external-api.ts";
import { restoreOwnSnapshot } from "../src/own-backup.ts";
import {
  appendAuditLog,
  queueWebhooks,
  claimWebhook,
  deliverWebhook,
  webhookHistory,
  retryWebhook,
  stopOwnChanges,
  syncOwnChanges,
  exportBackup,
  eraseIntegrationResponses,
  newId,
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
  assert.deepEqual(rows, [
    { number: 1, name: "0001_visits.sql" },
    { number: 2, name: "0002_plans.sql" },
  ]);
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
  writeFileSync(file("0003_extra.sql"), "CREATE TABLE extra(id int); SELECT 1/0;");
  await assert.rejects(migrate(dir));
  assert.deepEqual(await db.$queryRaw`SELECT to_regclass('own.extra')::text AS name`, [
    { name: null },
  ]);
  writeFileSync(file("0003_extra.sql"), "CREATE TABLE extra(id int REFERENCES visits(id));");
  await assert.rejects(migrate(dir));
  writeFileSync(file("0003_extra.sql"), "CREATE TABLE extra(id int);");
  await migrate(dir);
  assert.deepEqual(await db.$queryRaw`SELECT number FROM own.own_migration ORDER BY number`, [
    { number: 1 },
    { number: 2 },
    { number: 3 },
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

  const id = a.body.id;
  const items = {
    partner: [
      { key: "area", type: "select", options: ["東", "西"], label: "地域" },
      { key: "note", type: "text", label: "記録" },
    ],
  };
  const save = (patch, who = user, fields = items, target = id) =>
    ownValues(db, fields, who, AbortSignal.timeout(10000), "partner", target, patch);
  await Promise.all([save({ area: "西" }), save({ note: "初回" })]);
  assert.deepEqual((await save()).values, { area: "西", note: "初回" });
  const logs = await db.auditLog.findMany({ where: { action: "own.values", entityId: id } });
  assert.equal(logs.length, 2);
  for (const log of logs) assert.equal(Object.keys(log.after).length, 1);
  await save({ note: "" }, user, { partner: [items.partner[1]] });
  assert.deepEqual((await save()).values, { area: "西" });
  await assert.rejects(save({ area: "南" }), { code: "invalid_request" });
  await assert.rejects(save(undefined, user, items, "missing"), { code: "not_found" });
  await assert.rejects(save({ area: "東" }, { ...user, role: "viewer" }), {
    code: "insufficient_scope",
  });
  await db.partner.update({ where: { id }, data: { isActive: false } });
  assert.equal((await save()).editable, false);
  await assert.rejects(save({ area: "東" }), { code: "insufficient_scope" });

  const { snapshot } = await exportBackup(db);
  assert.deepEqual(snapshot.tables.own_value.find((row) => row.target_id === id).values, {
    area: "西",
  });
  assert.equal(snapshot.own.tables.visits.length, 1);
  const rollback = new Error("rollback");
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM own.visits`;
      await restoreOwnSnapshot(tx, snapshot.own);
      assert.deepEqual(await tx.$queryRaw`SELECT memo FROM own.visits`, [{ memo }]);
      throw rollback;
    }),
    (error) => error === rollback,
  );

  await db.company.updateMany({ data: { externalApiEnabled: false } });
  const event = async (sourceKind = "manual") => {
    const entityId = newId();
    await appendAuditLog(db, {
      actor,
      entity: "journal_entry",
      entityId,
      action: "journal_entry.post",
      after: { status: "posted", sourceKind },
    });
    return entityId;
  };
  const without = await event();
  assert.equal(await db.changeEvent.count({ where: { entityId: without } }), 0);
  const own = defineOwn({
    changes: {
      "entry.posted": {
        allow: ["partners.create"],
        run: async (finance) => {
          await finance.call(
            "partners.create",
            { kind: "customer", name: "架空の再試行先" },
            { key: "register" },
          );
          throw new Error("failed");
        },
      },
      "payroll.confirmed": { allow: [], payroll: true, run: async () => {} },
    },
  });
  await Promise.all([syncOwnChanges(db, own.changes), syncOwnChanges(db, own.changes)]);
  assert.equal(await db.webhookEndpoint.count({ where: { integrationId: "own" } }), 1);
  const hidden = await event("payroll");
  assert.equal(await db.changeEvent.count({ where: { entityId: hidden } }), 0);
  await event();
  await queueWebhooks(db);
  const send = async () => {
    const claim = await claimWebhook(db, new Date());
    assert.equal(claim.endpointId, "own");
    return deliverWebhook(
      db,
      claim,
      () => {
        throw new Error("HTTP");
      },
      sendOwn(db, own),
    );
  };
  for (let attempt = 0; attempt < 8; attempt++) {
    assert.equal(await send(), "failed");
    await db.webhookDelivery.updateMany({
      where: { endpointId: "own", state: "waiting" },
      data: { nextAt: new Date(0) },
    });
  }
  assert.equal((await webhookHistory(db, "own")).stoppedCount, 1);
  const actions = async (role) =>
    (await externalApi.actions(db, "2027-01-01", { commentRole: role }).next()).value;
  assert.equal(
    (await actions("owner")).find((item) => item.key === "webhook:own").title,
    "会社専用の処理が停止",
  );
  assert.equal(await actions("accountant"), undefined);
  await eraseIntegrationResponses(db, new Date(Date.now() + 31 * 86400000));
  await retryWebhook(db, "own", actor);
  own.changes["entry.posted"].run = async (finance) => {
    const result = await finance.call(
      "partners.create",
      { kind: "customer", name: "架空の再試行先" },
      { key: "register" },
    );
    assert.ok(result.id);
  };
  assert.equal(await send(), "done");
  assert.equal(await db.partner.count({ where: { name: "架空の再試行先" } }), 1);
  assert.equal((await webhookHistory(db, "own")).stoppedCount, 0);
  await stopOwnChanges(db);
  assert.equal(
    (await db.webhookEndpoint.findUniqueOrThrow({ where: { integrationId: "own" } })).enabled,
    false,
  );
});
