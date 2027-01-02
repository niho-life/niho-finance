// Requires features: books
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { duplexPair } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Client, DatabaseError } from "pg";
import {
  createPrismaClient,
  getPrismaClient,
  countActiveIntegrations,
  getIntegration,
  listIntegrations,
  issueIntegrationKey,
  findByExternalId,
} from "../src/index.ts";
import { approveOwn, pendingReview } from "../../../apps/web/lib/own/approval.ts";
import { eraseChanges } from "../src/changes.ts";
import { ownValues, saveOwnValues } from "../../../apps/web/lib/own/values.ts";
import { runOwn, sendOwn } from "../../../apps/web/lib/own/runtime.ts";
import { testBox } from "../../../apps/web/scripts/own/test-box.mjs";
import { externalApi } from "../src/features/external-api.ts";
import { restoreOwnSnapshot, readOwnSnapshot } from "../src/own-backup.ts";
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
import { migrate, restoreOwnTables } from "./own-migrate.mjs";
import { install } from "./own-publish.mjs";
import { link } from "../../../apps/web/scripts/own/link.mjs";
import { ownSql } from "../src/own.ts";
import { restoreBackupSnapshot } from "../src/backup.ts";
import { ownApproval } from "../../../apps/web/lib/own/declaration.ts";
import { executeOwn, OwnPaused } from "../../../apps/web/lib/own/exchange.ts";
import { encode, MB } from "../../../apps/web/lib/own/protocol.ts";
import { webhooksJob } from "../../../apps/web/lib/jobs/webhooks.ts";

test("own: migrations, privileges and user operations", async (t) => {
  const db = createPrismaClient();
  const client = new Client({ connectionString: process.env.OWN_DATABASE_URL });
  const dir = mkdtempSync(join(tmpdir(), "own-db-"));
  t.after(async () => {
    await client.end();
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });
  const sample = await testBox(t, resolve("apps/web/samples/own"));
  const file = join(dir, "manifest.json");
  const install = async (tables, version) => {
    writeFileSync(file, JSON.stringify({ ...sample.manifest, version, tables }));
    await migrate(dir);
  };
  const role = "niho_finance_own";
  const before = await countActiveIntegrations(db);
  await migrate(sample.dist);
  await migrate(sample.dist);
  const owner = await db.user.create({
    data: { id: newId(), email: "approval@example.test", role: "owner" },
  });
  const approve = async (hash) => {
    const pending = await pendingReview(db, hash);
    assert.ok(pending);
    assert.equal(await approveOwn(db, hash, "0".repeat(64), owner.email), false);
    assert.equal(await approveOwn(db, hash, pending.digest, owner.email), true);
    assert.equal(await approveOwn(db, hash, pending.digest, owner.email), false);
    const log = await db.auditLog.findFirstOrThrow({
      where: { action: "own.approve", entityId: hash },
    });
    assert.equal(log.actor, owner.email);
    assert.deepEqual(log.after.rows, pending.rows);
    assert.ok(log.after.approvedAt);
  };
  const paid = async () => {
    const entityId = newId();
    await appendAuditLog(db, {
      actor: owner.email,
      entity: "invoice",
      entityId,
      action: "invoice.pay",
      before: { remaining: "1" },
      after: { id: newId(), cancelledAt: null, remaining: "0" },
    });
    return entityId;
  };
  const newVersion = {
    ...sample.manifest,
    version: "pending",
    changes: { "partner.created": { allow: [] } },
  };
  const activateNew = async () => {
    writeFileSync(file, JSON.stringify(newVersion));
    await migrate(dir);
    const { hash } = await db.ownRelease.findFirstOrThrow({ where: { active: true } });
    await syncOwnChanges(db, newVersion.changes, hash);
    return hash;
  };
  const pendingChange = async () => {
    const a = await paid();
    await queueWebhooks(db);
    const hash = await activateNew();
    const b = newId();
    await appendAuditLog(db, {
      actor: owner.email,
      entity: "partner",
      entityId: b,
      action: "partner.create",
      after: { id: b },
    });
    await queueWebhooks(db);
    assert.equal(await claimWebhook(db, new Date()), undefined);
    for (const entityId of [a, b])
      assert.equal(
        await db.webhookDelivery.count({
          where: { endpointId: "own", entityId, state: "waiting", attempts: 0 },
        }),
        1,
      );
    return { a, b, hash };
  };
  const deliver = async (entityId) => {
    const claim = await claimWebhook(db, new Date());
    assert.equal(claim.endpointId, "own");
    assert.equal(
      await deliverWebhook(
        db,
        claim,
        () => assert.fail(),
        (change) => {
          assert.equal(change.entityId, entityId);
          return Promise.resolve("done");
        },
      ),
      "done",
    );
  };
  await syncOwnChanges(db, sample.manifest.changes, sample.hash);
  const initial = await paid();
  await queueWebhooks(db);
  assert.equal(await claimWebhook(db, new Date()), undefined);
  await approve(sample.hash);
  await deliver(initial);
  const first = await pendingChange();
  await migrate(sample.dist);
  await syncOwnChanges(db, sample.manifest.changes, sample.hash);
  await deliver(first.a);
  const secondChange = await pendingChange();
  await approve(secondChange.hash);
  assert.equal(
    await db.webhookDelivery.count({
      where: { endpointId: "own", entityId: secondChange.a, result: "excluded" },
    }),
    1,
  );
  await deliver(secondChange.b);
  await migrate(sample.dist);
  // It declares more than the version approved last.
  await approve(sample.hash);

  await client.connect();
  assert.equal(await db.ownRelease.count(), 2);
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
    "DELETE FROM public.own_release",
  ])
    await assert.rejects(client.query(statement), statement);
  await client.query("RESET ROLE");
  assert.equal((await client.query("SELECT current_user AS login")).rows[0].login, role);
  await assert.rejects(client.query("SELECT * FROM public.integration"));
  const session = async (write = true, ms = 15000) => {
    const controller = new AbortController();
    const deadline = Date.now() + ms;
    const sql = ownSql(controller.signal, deadline, write);
    t.after(() => sql.close());
    await sql.open();
    return sql;
  };
  const sql = await session();
  const memo = "visit 'test'";
  await sql.sql(
    "INSERT INTO visits (partner_id,visited_on,memo,request_key) VALUES ('partner-1',current_date,$1,'first')",
    [memo],
  );
  assert.deepEqual(await sql.sql("SELECT memo FROM visits", []), [{ memo }]);
  await sql.begin();
  await sql.sql("DELETE FROM visits", []);
  await sql.rollback();
  assert.deepEqual(await sql.sql("SELECT memo FROM visits", []), [{ memo }]);
  await assert.rejects(sql.sql("SELECT * FROM public.integration", []));
  await assert.rejects(sql.sql("SELECT 1; SELECT 2", []));
  await assert.rejects(sql.sql("RESET ROLE", []));
  await assert.rejects(sql.sql("SELECT $1", [{}]));
  const readonly = await session(false);
  await readonly.begin();
  await assert.rejects(readonly.sql("SELECT set_config('transaction_read_only','off',true)", []));
  await assert.rejects(readonly.sql("DELETE FROM visits", []));
  await readonly.rollback();
  await assert.rejects(
    readonly.sql("WITH deleted AS (DELETE FROM visits RETURNING id) SELECT * FROM deleted", []),
  );
  await readonly.close();
  assert.equal((await sql.sql("SELECT * FROM generate_series(1,10000)", [])).length, 10000);
  await assert.rejects(sql.sql("SELECT * FROM generate_series(1,10001)", []));
  await assert.rejects(sql.sql("SELECT 1", []));
  const large = await session();
  await assert.rejects(large.sql("SELECT repeat('x',1048576)", []), /SQL result limit/);
  const huge = await session();
  const rss = process.memoryUsage.rss();
  await assert.rejects(huge.sql("SELECT repeat('x',200000000)", []), /SQL result limit/);
  assert.ok(process.memoryUsage.rss() - rss < 64 * MB);
  const next = await session();
  assert.deepEqual(await next.sql("SELECT 1 AS n", []), [{ n: 1 }]);
  await next.close();
  const slow = await session(true, 1000);
  const beforeSleep = Date.now();
  await assert.rejects(slow.sql("SELECT set_config('statement_timeout','0',true),pg_sleep(8)", []));
  assert.ok(Date.now() - beforeSleep < 5000);
  await slow.close();
  const actor = "owner@example.test";
  const user = { email: actor, role: "accountant" };
  const partner = (
    await runUserOperation(
      db,
      user,
      "partners.create",
      { name: "架空の訪問先", kind: "customer" },
      "visit-partner",
    )
  ).body;
  const request = {
    type: "run",
    kind: "api",
    hash: sample.hash,
    name: "POST /visits",
    input: {},
    key: "retry",
    user: null,
    today: "2027-01-01",
  };
  const execute = (connect) =>
    executeOwn({
      path: sample.path,
      connect,
      request,
      approval: () => ownApproval(db, sample.hash),
      allow: ["own:write"],
      deadline: Date.now() + 15000,
      perform: () => assert.fail(),
    });
  const waitForLock = async (mode) => {
    for (let i = 0; i < 100; i++) {
      const rows =
        await db.$queryRaw`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND mode=${mode} AND NOT granted`;
      if (rows.length) return;
      await sleep(20);
    }
    assert.fail("missing lock");
  };
  const lock = new Client({ connectionString: process.env.DATABASE_URL });
  await lock.connect();
  t.after(() => lock.end());
  await lock.query("BEGIN");
  await lock.query("SELECT pg_advisory_xact_lock(hashtext('own.migration'))");
  let connected = false;
  const staleRun = execute(() => {
    connected = true;
    assert.fail();
  });
  await waitForLock("ShareLock");
  const timed = ownSql(AbortSignal.timeout(500), Date.now() + 500, true);
  await assert.rejects(timed.open());
  await lock.query("UPDATE public.own_release SET active=false WHERE active");
  await lock.query("COMMIT");
  await assert.rejects(staleRun, { message: "release" });
  assert.equal(connected, false);
  await migrate(sample.dist);
  const [socket, peer] = duplexPair();
  const started = once(peer, "data");
  const running = execute(() => {
    queueMicrotask(() => socket.emit("connect"));
    return socket;
  });
  await started;
  const migrating = migrate(sample.dist);
  await waitForLock("ExclusiveLock");
  peer.end(encode({ type: "done", value: null }));
  await running;
  await migrating;

  const commitError = async (severity, explicit) => {
    const query = Client.prototype.query;
    const mock = t.mock.method(Client.prototype, "query", function (statement, ...args) {
      if (statement !== "COMMIT") return query.call(this, statement, ...args);
      if (!severity) return Promise.reject(new Error("connection"));
      const error = new DatabaseError("commit", 0, "error");
      error.severity = severity;
      return Promise.reject(error);
    });
    try {
      const [socket, peer] = duplexPair();
      const messages = explicit
        ? [{ action: "begin" }, { action: "commit" }]
        : [{ action: "sql", text: "SELECT 1", values: [] }];
      let number = 0;
      peer.on("data", () =>
        peer.write(encode({ type: "ask", number: number + 1, ...messages[number++] })),
      );
      await assert.rejects(
        execute(() => {
          queueMicrotask(() => socket.emit("connect"));
          return socket;
        }),
        severity === "ERROR"
          ? { message: "error" }
          : { code: "conflict", message: "結果を確かめてください" },
      );
    } finally {
      mock.mock.restore();
    }
  };
  for (const severity of [null, "FATAL", "ERROR"]) {
    await commitError(severity, true);
    await commitError(severity, false);
  }
  const insert = async (length) => {
    const [socket, peer] = duplexPair();
    const lines = [];
    peer.on("data", (data) => {
      lines.push(data);
      if (lines.length === 1)
        peer.write(
          encode({
            type: "ask",
            number: 1,
            action: "sql",
            text: "INSERT INTO visits(partner_id,visited_on,memo,request_key) VALUES ('p',current_date,'x',$1) RETURNING repeat('x',$2) AS data",
            values: ["boundary", length],
          }),
        );
      else if (data.at(-1) === 10)
        peer.end(encode({ type: "done", value: Buffer.concat(lines.slice(1)).length }));
    });
    return execute(() => {
      queueMicrotask(() => socket.emit("connect"));
      return socket;
    });
  };
  const overhead =
    Buffer.byteLength(encode({ type: "answer", number: 1, value: [{ data: "" }] })) - 1;
  await assert.rejects(insert(MB - overhead + 1));
  assert.equal(
    (await client.query("SELECT id FROM visits WHERE request_key='boundary'")).rowCount,
    0,
  );
  assert.equal(await insert(MB - overhead), MB + 1);
  await client.query("DELETE FROM visits WHERE request_key='boundary'");
  const register = async (box, name, input, table) => {
    const route = box.manifest.api.find((api) => api.method + " " + api.path === name);
    const post = () =>
      runOwn(
        db,
        box,
        name,
        input,
        route.allow,
        {
          kind: "api",
          user,
          identity: { id: owner.id, name: null, role: user.role },
          key: "retry",
        },
        Date.now() + 15000,
      );
    const saved = await post();
    assert.ok(saved.id);
    assert.deepEqual(await post(), saved);
    const rows = await client.query("SELECT id FROM " + table + " WHERE request_key=$1", ["retry"]);
    assert.deepEqual(rows.rows, [saved]);
  };
  await register(
    sample,
    "POST /visits",
    { partnerId: partner.id, on: "2027-01-01", memo: "訪問" },
    "visits",
  );
  await client.query("DELETE FROM visits WHERE request_key='retry'");

  const tables = structuredClone(sample.manifest.tables);
  tables.select = {
    columns: {
      order: { type: "text", default: "a'b" },
      visit: { type: "uuid", references: { table: "visits" }, null: true },
    },
    key: ["order"],
  };
  tables.visits.columns.memo.null = true;
  tables.visits.columns.note = { type: "text", null: true };
  tables.visits.index.push(["note"]);
  await install(tables, "2");
  const second = await db.ownRelease.findFirstOrThrow({ where: { active: true } });
  const stale = await pendingReview(db, second.hash);
  assert.ok(stale);
  await client.query('INSERT INTO "select" DEFAULT VALUES');
  assert.equal((await client.query('SELECT "order" FROM "select"')).rows[0].order, "a'b");
  const removed = structuredClone(tables);
  delete removed.select;
  delete removed.visits.columns.note;
  removed.visits.index.pop();
  await install(removed, "3");
  assert.equal(await approveOwn(db, second.hash, stale.digest, owner.email), false);
  const reduced = await db.ownRelease.findFirstOrThrow({ where: { active: true } });
  assert.ok(reduced.approvedAt);
  assert.equal(reduced.approvedBy, null);
  await assert.rejects(client.query('SELECT * FROM "select"'));
  await assert.rejects(client.query("SELECT note FROM visits"));
  const wrong = structuredClone(tables);
  wrong.visits.columns.note.type = "integer";
  await assert.rejects(install(wrong, "4"));
  wrong.visits.columns.note.type = "text";
  wrong.visits.columns.added = { type: "text" };
  await assert.rejects(install(wrong, "4"));
  assert.equal(await db.ownRelease.count(), 4);
  await install(tables, "5");
  assert.equal((await client.query('SELECT "order" FROM "select"')).rows[0].order, "a'b");
  await db.$executeRaw`ALTER TABLE own.visits ALTER COLUMN note TYPE bigint USING note::bigint`;
  await assert.rejects(install(tables, "6"));
  await db.$executeRaw`ALTER TABLE own.visits ALTER COLUMN note TYPE text`;
  await db.$executeRaw`CREATE TABLE own.own_migration (number integer)`;
  await db.$executeRaw`INSERT INTO own.own_migration VALUES(1)`;
  await assert.rejects(install(tables, "6"), /番号 1/);
  await db.$executeRaw`DROP TABLE own.own_migration`;
  assert.equal(await getIntegration(db, "own"), null);
  assert.equal(
    (await listIntegrations(db)).some((row) => row.id === "own"),
    false,
  );
  assert.equal(await countActiveIntegrations(db), before);

  await assert.rejects(issueIntegrationKey(db, "own", { actor }));
  assert.equal(await db.integrationKey.count({ where: { integrationId: "own" } }), 0);
  const input = { kind: "customer", name: "架空の取引先A", externalId: "visit-1" };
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
  globalThis.ownState = { release: sample, approved: true };
  t.after(async () => {
    delete globalThis.ownState;
    // The job reads the approval with the client of the process.
    await getPrismaClient().$disconnect();
  });
  assert.deepEqual(await saveOwnValues(db, sample.hash, user, "partner", id, { area: "東" }), {
    error: "新しい版に切り替わりました。画面を開き直してください",
  });
  assert.deepEqual((await save()).values, { area: "西" });
  await db.partner.update({ where: { id }, data: { isActive: false } });
  assert.equal((await save()).editable, false);
  await assert.rejects(save({ area: "東" }), { code: "insufficient_scope" });

  const hiddenColumn = structuredClone(tables);
  delete hiddenColumn.visits.columns.memo;
  await install(hiddenColumn, "7");
  const current = await db.ownRelease.findFirstOrThrow({ where: { active: true } });
  await approve(current.hash);
  const { snapshot } = await exportBackup(db);
  assert.equal(snapshot.tables.own_release.length, 6);
  assert.equal(snapshot.own.releases.length, 6);
  assert.deepEqual(snapshot.tables.own_value.find((row) => row.target_id === id).values, {
    area: "西",
  });
  assert.equal(snapshot.own.tables.visits.length, 1);
  const rollback = new Error("rollback");
  await assert.rejects(
    db.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM own."select"`;
      await tx.$executeRaw`DELETE FROM own.visits`;
      await assert.rejects(restoreOwnSnapshot(tx, { ...snapshot.own, shape: "bad" }));
      await assert.rejects(restoreOwnSnapshot(tx, { ...snapshot.own, releases: [] }));
      await restoreOwnSnapshot(tx, snapshot.own);
      assert.deepEqual(await tx.$queryRaw`SELECT memo FROM own.visits`, [{ memo }]);
      throw rollback;
    }),
    (error) => error === rollback,
  );

  await restoreInEmptyDatabase(snapshot);
  const trainings = await testBox(t, resolve("apps/web/samples/own-employees"));
  await migrate(trainings.dist);
  await approve(trainings.hash);
  const employee =
    (await db.employee.findFirst()) ??
    (
      await runUserOperation(
        db,
        { ...user, role: "owner" },
        "employees.create",
        { name: "架空の従業員", kind: "employee", hiredOn: "2027-01-01" },
        "employee",
      )
    ).body;
  await register(
    trainings,
    "POST /trainings",
    { employeeId: employee.id, on: "2027-01-01", name: "研修", expiresOn: "2028-01-01" },
    "trainings",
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
  const source = join(dir, "changes");
  mkdirSync(source);
  writeFileSync(join(source, "finance.json"), '{"version":"6","contract":2}');
  const handler = async (failure) => {
    writeFileSync(
      join(source, "server.ts"),
      `import {defineOwn,defineOwnApi} from "#finance/server";
      import {z} from "zod";
      const create=defineOwnApi({method:"POST",path:"/create",access:"viewer",allow:["partners.create"],input:z.strictObject({}),run:async ({call})=>call("partners.create",{kind:"customer",name:"架空の取引先"},{key:"other"})});
      const write=defineOwnApi({method:"GET",path:"/read",access:"payroll",allow:["own:read"],input:z.strictObject({}),run:async ({sql})=>sql\`DELETE FROM visits\`});
      export default defineOwn({api:[create,write],changes:{
        "entry.posted":{allow:["partners.create"],run:async finance=>{
          const result=await finance.call("partners.create",{kind:"customer",name:"架空の再試行先"},{key:"register"});
          if(!result.id || ${failure})throw new Error();
        }},
        "payroll.confirmed":{allow:[],payroll:true,run:async()=>{}}
      }});`,
    );
    return testBox(t, source);
  };
  let own = await handler(true);
  const callBox = (name, role, key) =>
    runOwn(
      db,
      own,
      name,
      {},
      own.manifest.api.find((a) => a.method + " " + a.path === name).allow,
      {
        kind: "api",
        user: { email: actor, role },
        identity: { id: "u", name: null, role },
        key,
      },
      Date.now() + 15000,
    );
  await assert.rejects(callBox("POST /create", "viewer", "trusted"), OwnPaused);
  await migrate(own.dist);
  await assert.rejects(callBox("POST /create", "viewer", "trusted"), {
    message: "管理者の承認を待っています",
  });
  assert.equal((await pendingReview(db, own.hash)).payroll, true);
  assert.equal(
    await approveOwn(
      db,
      own.hash,
      (await pendingReview(db, own.hash)).digest,
      "absent@example.test",
    ),
    false,
  );
  await assert.rejects(migrate(sample.dist), /payroll/);
  await Promise.all([
    syncOwnChanges(db, own.manifest.changes, own.hash),
    syncOwnChanges(db, own.manifest.changes, own.hash),
  ]);
  assert.equal(await db.webhookEndpoint.count({ where: { integrationId: "own" } }), 1);
  const hidden = await event("payroll");
  assert.equal(await db.changeEvent.count({ where: { entityId: hidden } }), 0);
  const waiting = await event();
  await queueWebhooks(db);
  assert.equal(await claimWebhook(db, new Date()), undefined);
  const pendingActions = (
    await externalApi.actions(db, "2027-01-01", { commentRole: "owner" }).next()
  ).value;
  assert.equal(pendingActions.find((item) => item.key === "own:approval").status, "承認待ち");
  await eraseChanges(db, new Date(Date.now() + 31 * 86400000));
  assert.equal(await db.changeEvent.count({ where: { entityId: waiting } }), 0);
  assert.equal(
    await db.webhookDelivery.count({
      where: { endpointId: "own", entityId: waiting, state: "waiting", attempts: 0 },
    }),
    1,
  );
  await approve(own.hash);
  await assert.rejects(callBox("POST /create", "viewer", "trusted"), {
    code: "insufficient_scope",
  });
  const created = await callBox("POST /create", "accountant", "retry");
  assert.deepEqual(await callBox("POST /create", "accountant", "retry"), created);
  assert.equal(await db.partner.count({ where: { name: "架空の取引先" } }), 1);
  await assert.rejects(callBox("GET /read", "owner", null));
  assert.deepEqual(await db.$queryRaw`SELECT count(*)::int AS n FROM own.visits`, [{ n: 1 }]);
  globalThis.ownState = { release: { ...own, path: join(dir, "missing.sock") }, approved: true };
  for (let n = 0; n < 9; n++) {
    assert.deepEqual(await webhooksJob({ prisma: db, startedAt: new Date() }), {
      sent: 0,
      failed: 0,
    });
    assert.equal(
      await db.webhookDelivery.count({
        where: { endpointId: "own", entityId: waiting, state: "waiting", attempts: 0 },
      }),
      1,
    );
  }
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
  const disconnect = createServer((socket) => socket.once("data", () => socket.destroy()));
  const broken = join(dir, "broken.sock");
  disconnect.listen(broken);
  await once(disconnect, "listening");
  const active = own;
  own = { ...own, path: broken };
  assert.equal(await send(), "failed");
  disconnect.close();
  own = active;
  assert.equal(
    await db.webhookDelivery.count({
      where: { endpointId: "own", entityId: waiting, attempts: 1 },
    }),
    1,
  );
  await db.webhookDelivery.updateMany({
    where: { endpointId: "own", state: "waiting" },
    data: { nextAt: new Date(0) },
  });
  for (let attempt = 1; attempt < 8; attempt++) {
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
  own = await handler(false);
  await migrate(own.dist);
  assert.ok((await db.ownRelease.findUniqueOrThrow({ where: { hash: own.hash } })).approvedAt);
  globalThis.ownState = { release: own, approved: true };
  assert.deepEqual(await webhooksJob({ prisma: db, startedAt: new Date() }), {
    sent: 1,
    failed: 0,
  });
  assert.equal(await db.partner.count({ where: { name: "架空の再試行先" } }), 1);
  assert.equal((await webhookHistory(db, "own")).stoppedCount, 0);
  await db.ownRelease.updateMany({ where: { active: true }, data: { active: false } });
  await stopOwnChanges(db);
  assert.equal(
    (await db.webhookEndpoint.findUniqueOrThrow({ where: { integrationId: "own" } })).enabled,
    false,
  );
});

async function restoreInEmptyDatabase(snapshot) {
  const source = process.env.DATABASE_URL;
  const login = process.env.OWN_DATABASE_URL;
  const directory = process.env.NIHO_FINANCE_OWN_DIR;
  const name = "niho_finance_restore_" + newId().toLowerCase();
  const admin = new Client({ connectionString: source });
  await admin.connect();
  const target = (url) => {
    const next = new URL(url);
    next.pathname = "/" + name;
    return next.href;
  };
  let db;
  let own;
  try {
    await admin.query("CREATE DATABASE " + name);
    process.env.DATABASE_URL = target(source);
    process.env.OWN_DATABASE_URL = target(login);
    process.env.NIHO_FINANCE_OWN_DIR = join(tmpdir(), name);
    execFileSync(
      process.execPath,
      [resolve("node_modules/prisma/build/index.js"), "migrate", "deploy"],
      { cwd: resolve("packages/db"), stdio: "pipe" },
    );
    db = createPrismaClient();
    const bad = structuredClone(snapshot);
    bad.tables.own_release.at(-1).manifest.tables.visits.columns.extra = {
      type: "text",
      null: true,
    };
    await assert.rejects(restoreOwnTables(bad));
    bad.tables.own_release.at(-1).manifest.tables.visits.columns.extra = { type: "invalid" };
    await assert.rejects(restoreOwnTables(bad));
    assert.equal(await db.ownRelease.count(), 0);
    assert.equal(
      (await db.$queryRaw`SELECT to_regclass('own.visits')::text AS name`)[0].name,
      null,
    );
    await restoreOwnTables(snapshot);
    await restoreOwnTables(snapshot);
    await restoreBackupSnapshot(db, snapshot);
    // The columns can come in another order: the history starts from the version applied first.
    const parsed = ({ tables, ...own }) => ({
      ...own,
      tables: Object.entries(tables)
        .map(([table, rows]) => [table, rows.map((row) => JSON.parse(row))])
        .sort(),
    });
    assert.deepEqual(parsed(await readOwnSnapshot(db)), parsed(snapshot.own));
    const { snapshot: restored } = await exportBackup(db);
    assert.deepEqual(restored.tables.own_release, snapshot.tables.own_release);
    assert.deepEqual(restored.tables.own_value, snapshot.tables.own_value);
    own = new Client({ connectionString: process.env.OWN_DATABASE_URL });
    await own.connect();
    assert.equal((await own.query("SELECT note FROM visits")).rowCount, 1);
    await assert.rejects(own.query("SELECT memo FROM visits"), { code: "42501" });
    await assert.rejects(own.query("SELECT * FROM public.own_release"));
  } finally {
    process.env.DATABASE_URL = source;
    process.env.OWN_DATABASE_URL = login;
    if (directory === undefined) delete process.env.NIHO_FINANCE_OWN_DIR;
    else process.env.NIHO_FINANCE_OWN_DIR = directory;
    await own?.end();
    await db?.$disconnect();
    await admin.query("DROP DATABASE IF EXISTS " + name);
    await admin.end();
  }
}

test("own: 配る版の入れ替えと、断ったときの前の版", async (t) => {
  const db = createPrismaClient();
  const dir = mkdtempSync(join(tmpdir(), "own-install-"));
  t.after(async () => {
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  });
  const path = (name) => join(dir, name);
  const [root, dist, source, box] = ["root", "dist", "source", "box.mjs"].map(path);
  mkdirSync(root);
  writeFileSync(box, "box 1");
  const run = async () => {
    await install(root, dist, source, box);
    const active = await db.ownRelease.findFirst({ where: { active: true } });
    const problem = join(root, "problem");
    return {
      active: active?.hash,
      current: existsSync(join(root, "current")) ? readlinkSync(join(root, "current")) : undefined,
      problem: existsSync(problem) ? readFileSync(problem, "utf8") : undefined,
    };
  };
  const write = (version) => {
    writeFileSync(join(source, "finance.json"), JSON.stringify({ contract: 2, version }));
    writeFileSync(
      join(source, "server.ts"),
      'import {defineOwn} from "#finance/server";export default defineOwn({})',
    );
  };
  const none = { active: undefined, current: undefined, problem: undefined };
  assert.deepEqual(await run(), none);
  mkdirSync(source);
  write("1");
  assert.deepEqual(await run(), none);

  await link(source, false, dist, true);
  writeFileSync(join(dist, "current/.DS_Store"), "");
  const previousMask = process.umask(0o077);
  let first;
  try {
    first = await run();
  } finally {
    process.umask(previousMask);
  }
  assert.equal(first.current.split("-")[0], first.active);
  assert.equal(first.problem, undefined);
  assert.equal(readFileSync(join(root, "current/box.mjs"), "utf8"), "box 1");
  if (process.platform !== "win32") {
    assert.equal(statSync(join(root, "current")).mode & 0o777, 0o755);
    const names = ["manifest.json", "server.mjs", "view.html", "box.mjs"];
    for (const name of names) {
      const file = join(root, "current", name);
      assert.equal(statSync(file).mode & 0o777, 0o444);
      chmodSync(file, 0o400);
    }
    chmodSync(join(root, "current"), 0o700);
    assert.deepEqual(await run(), first);
    assert.equal(statSync(join(root, "current")).mode & 0o777, 0o755);
    for (const name of names)
      assert.equal(statSync(join(root, "current", name)).mode & 0o777, 0o444);
  }

  write("2");
  const waiting = await run();
  assert.match(waiting.problem, /own-build/);
  assert.deepEqual({ ...waiting, problem: undefined }, first);
  // The next release brings its own box, and the version in use goes on with it.
  writeFileSync(box, "box 2");
  const next = await run();
  assert.equal(next.active, first.active);
  assert.match(next.problem, /own-build/);
  assert.equal(readFileSync(join(root, "current/box.mjs"), "utf8"), "box 2");

  await link(source, false, dist, true);
  const second = await run();
  assert.notEqual(second.active, first.active);
  assert.equal(second.problem, undefined);
  writeFileSync(join(dist, "current/server.mjs"), "changed");
  const refused = await run();
  assert.match(refused.problem, /ハッシュ/);
  assert.deepEqual({ ...refused, problem: undefined }, second);

  cpSync(dist, path("broken"), { recursive: true });
  rmSync(dist, { recursive: true });
  assert.deepEqual(await run(), none);
  cpSync(path("broken"), dist, { recursive: true });
  const failed = await run();
  assert.equal(failed.active, undefined);
  assert.match(readFileSync(join(root, "current/error"), "utf8"), /ハッシュ/);
});
