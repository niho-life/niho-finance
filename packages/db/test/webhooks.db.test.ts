import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appendAuditLog } from "../src/audit";
import { externalApi } from "../src/features/external-api";
import {
  claimWebhook,
  createIntegration,
  deliverWebhook,
  eraseChanges,
  finishWebhook,
  newId,
  queueWebhooks,
  removeWebhook,
  retryWebhook,
  rotateWebhook,
  saveWebhook,
  setCompanyFeature,
  setIntegrationActive,
  testWebhook,
  updateIntegration,
  webhookHistory,
  type WebhookSend,
  type PrismaClient,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const actor = "owner@example.com";
const options = { actor };
const config = {
  url: "https://hooks.example.co.jp/notice?private=example",
  names: [] as string[],
  enabled: true,
};
const integration = {
  name: "架空の連携先",
  scopes: ["partners:read", "entries:read", "payroll:read"],
};

describe.skipIf(!hasTestDatabase)("変化の配信", () => {
  let db: PrismaClient;
  let id: string;
  let key: string;
  const change = async () => {
    const entityId = newId();
    await appendAuditLog(db, {
      actor,
      entity: "partner",
      entityId,
      action: "partner.create",
      after: { id: entityId },
    });
    return entityId;
  };
  const claim = async (now = new Date()) => {
    const row = await claimWebhook(db, now);
    expect(row?.endpointId).toBe(id);
    return row!;
  };
  const queue = async () => {
    await change();
    await queueWebhooks(db);
    return claim();
  };
  const send: WebhookSend = async (_url, prepare) => {
    const message = await prepare();
    return typeof message === "string" ? message : "204";
  };
  const items = async (role: "owner" | "accountant") =>
    (await externalApi.actions(db, "2027-01-01", { commentRole: role }).next()).value;
  beforeAll(async () => {
    db = testPrisma();
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({ active: "test", keys: { test: Buffer.alloc(32, 4).toString("base64url") } }),
    );
    await setCompanyFeature(db, "externalApi", true, options);
  });
  beforeEach(async () => {
    id = await createIntegration(db, integration, options);
    await change();
    key = (await saveWebhook(db, id, config, actor))!;
  });
  afterEach(async () => {
    await setCompanyFeature(db, "externalApi", true, options);
    await removeWebhook(db, id, actor);
    await setIntegrationActive(db, { id, isActive: false }, options);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await setCompanyFeature(db, "externalApi", false, options);
  });

  it("会社専用の配信は開発中だけ承認を省く", async () => {
    const hash = newId();
    const deliveryId = newId();
    const environment = process.env.NODE_ENV ?? "test";
    const now = new Date();
    await db.integration.create({
      data: { id: "own", name: "架空の処理", scopes: [], createdBy: actor },
    });
    try {
      await db.webhookEndpoint.create({
        data: { integrationId: "own", names: [], enabled: true, position: 0n, startPosition: 0n },
      });
      await db.webhookDelivery.create({
        data: {
          id: deliveryId,
          endpointId: "own",
          changeId: newId(),
          position: 1n,
          name: "partner.created",
          entity: "partner",
          entityId: newId(),
          restricted: false,
          occurredAt: now,
          nextAt: now,
        },
      });
      await db.ownRelease.create({ data: { hash, active: true, manifest: {}, payroll: false } });
      vi.stubEnv("NODE_ENV", "production");
      expect(await claimWebhook(db, now, [id])).toBeUndefined();
      vi.stubEnv("NODE_ENV", "development");
      expect((await claimWebhook(db, now, [id]))?.id).toBe(deliveryId);
      await db.webhookDelivery.update({
        where: { id: deliveryId },
        data: { state: "waiting", token: null, nextAt: now },
      });
      vi.stubEnv("NODE_ENV", "production");
      await db.ownRelease.update({ where: { hash }, data: { approvedAt: now } });
      expect((await claimWebhook(db, now, [id]))?.id).toBe(deliveryId);
    } finally {
      vi.stubEnv("NODE_ENV", environment);
      await db.webhookDelivery.deleteMany({ where: { id: deliveryId } });
      await db.webhookEndpoint.deleteMany({ where: { integrationId: "own" } });
      await db.integration.delete({ where: { id: "own" } });
      await db.ownRelease.deleteMany({ where: { hash } });
    }
  });

  it("登録前は対象外。採番→取得→送信→結果と監査", async () => {
    await queueWebhooks(db);
    expect((await webhookHistory(db, id)).rows).toHaveLength(0);
    const entityId = await change();
    await queueWebhooks(db);
    const row = await claim();
    const event = await db.changeEvent.findFirstOrThrow({ where: { entityId } });
    const inspect: WebhookSend = async (url, prepare) => {
      expect(url).toBe(config.url);
      expect(await prepare()).toEqual({
        id: event.id,
        keys: [key],
        body: {
          type: "partner.created",
          timestamp: event.createdAt.toISOString(),
          data: { entity: "partner", id: entityId, relatedId: null, externalId: null },
        },
      });
      return "201";
    };
    expect(await deliverWebhook(db, row, inspect)).toBe("201");
    expect((await webhookHistory(db, id)).rows).toMatchObject([
      { attempts: 1, state: "sent", result: "201" },
    ]);
    const logs = await db.auditLog.findMany({
      where: { entityId: id, action: "integration.webhook_create" },
    });
    expect(logs[0]?.after).toEqual({ host: "hooks.example.co.jp" });
    expect(JSON.stringify(logs)).not.toContain(key);
    expect(
      (await db.webhookEndpoint.findUniqueOrThrow({ where: { integrationId: id } })).secret,
    ).not.toContain(key);
  });

  it("支払予定・勤怠の締め・給与の確定は、読める連携先にだけ写す", async () => {
    const append = (entity: string, action: string, after: object, entityId: string = newId()) =>
      appendAuditLog(db, { actor, entity, entityId, action, after });
    const emit = async () => {
      await append("payable", "payable.register", { entryId: newId() });
      await append("payable", "payable.pay", { entryId: newId(), sourceKind: "payroll" });
      await append(
        "attendance_closing",
        "attendance_closing.close",
        { month: "2026-12" },
        "2026-12",
      );
      await append("payroll_bonus_run", "payroll_bonus_run.confirm", { payMonth: "2026-12" });
      await queueWebhooks(db);
      const rows = await db.webhookDelivery.findMany({
        where: { endpointId: id },
        orderBy: { position: "asc" },
      });
      await db.webhookDelivery.deleteMany({ where: { endpointId: id } });
      return rows.map((row) => row.name);
    };
    const scopes = ["payables:read", "attendance:read", "payroll:read"];
    await updateIntegration(db, { id, ...integration, scopes }, options);
    expect(await emit()).toEqual([
      "payable.registered",
      "payable.paid",
      "attendance.closed",
      "payroll.confirmed",
    ]);
    await updateIntegration(db, { id, ...integration, scopes: ["payables:read"] }, options);
    expect(await emit()).toEqual(["payable.registered"]);
  });

  it("同時に二つのジョブが走っても各変化を一度ずつ取得", async () => {
    await change();
    await change();
    await Promise.all([queueWebhooks(db), queueWebhooks(db)]);
    const rows = await Promise.all([claim(), claim()]);
    expect(rows[0].id).not.toBe(rows[1].id);
    expect(await claimWebhook(db, new Date())).toBeUndefined();
    expect(await Promise.all(rows.map((row) => deliverWebhook(db, row, send)))).toEqual([
      "204",
      "204",
    ]);
    expect((await webhookHistory(db, id)).rows).toHaveLength(2);
  });

  it("期限切れの取り直しと古い印の拒否", async () => {
    const first = await queue();
    const next = await claim(new Date(Date.now() + 31_000));
    expect(next).toMatchObject({ id: first.id, attempts: 2 });
    expect(next.token).not.toBe(first.token);
    expect(await finishWebhook(db, first, "410", new Date(), config.url)).toBe(false);
    expect(await deliverWebhook(db, next, send)).toBe("204");
    expect((await webhookHistory(db, id)).endpoint?.enabled).toBe(true);
  });

  it("送信中に URL が変わったら旧 URL の 410 はその行だけ再試行する", async () => {
    const row = await queue();
    const url = "https://new.example.co.jp/notice";
    await deliverWebhook(db, row, async (sentUrl, prepare, ms) => {
      expect(sentUrl).toBe(config.url);
      expect(ms).toBe(10_000);
      expect(await prepare()).toMatchObject({ keys: [key] });
      await saveWebhook(db, id, { ...config, url }, actor);
      return "410";
    });
    expect(await webhookHistory(db, id)).toMatchObject({
      endpoint: { url, enabled: true },
      rows: [{ state: "waiting", attempts: 1, result: "410" }],
    });
    expect(
      await db.auditLog.count({ where: { entityId: id, action: "integration.webhook_gone" } }),
    ).toBe(0);
    const next = await claim(new Date(Date.now() + 301_000));
    expect(next.id).toBe(row.id);
    expect(await deliverWebhook(db, next, send)).toBe("204");
  });

  it("8 回で停止し、管理者の要対応に一行。再送は同じ ID", async () => {
    let row = await queue();
    for (let i = 1; i <= 8; i++) {
      expect(row.attempts).toBe(i);
      await finishWebhook(db, row, "503", new Date(), config.url);
      if (i < 8) row = await claim(new Date(Date.now() + 86_401_000));
    }
    expect(await items("owner")).toEqual([expect.objectContaining({ key: "webhook:" + id })]);
    expect(await items("accountant")).toBeUndefined();
    expect(await retryWebhook(db, id, actor)).toBe(1);
    const retried = await claim();
    expect(retried).toMatchObject({ id: row.id, attempts: 1 });
    expect(await deliverWebhook(db, retried, send)).toBe("204");
    expect(await items("owner")).toEqual([]);
  });

  it("再登録後の停止分を一括再送し、対象外・試験・旧登録を除いて件数を一度だけ記録する", async () => {
    const old = await queue();
    await removeWebhook(db, id, actor);
    await saveWebhook(db, id, config, actor);
    const excluded = await queue();
    await finishWebhook(db, excluded, "excluded", new Date(), config.url);
    await testWebhook(db, id, actor, () => Promise.resolve("503"));
    expect(await items("owner")).toEqual([]);
    const first = await queue();
    const second = await queue();
    await finishWebhook(db, first, "410", new Date(), config.url);
    await finishWebhook(db, second, "410", new Date(), config.url);
    expect((await webhookHistory(db, id)).stoppedCount).toBe(2);
    await saveWebhook(db, id, config, actor);
    expect(await retryWebhook(db, id, actor)).toBe(2);
    const history = await webhookHistory(db, id);
    expect(history.stoppedCount).toBe(0);
    expect(history.rows).toHaveLength(5);
    expect(history.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: old.id, state: "stopped" }),
        expect.objectContaining({ id: excluded.id, state: "stopped" }),
        expect.objectContaining({ name: "test", state: "stopped" }),
        expect.objectContaining({ id: first.id, state: "waiting", attempts: 0 }),
        expect.objectContaining({ id: second.id, state: "waiting", attempts: 0 }),
      ]),
    );
    const logs = await db.auditLog.findMany({
      where: { entityId: id, action: "integration.webhook_retry" },
    });
    expect(logs.map((log) => log.after)).toEqual([{ host: "hooks.example.co.jp", count: 2 }]);
    expect(await items("owner")).toEqual([]);
  });

  it("旧鍵が有効な間に再更新すると元の鍵を残し、期限を再更新から 24 時間後に延ばす", async () => {
    const now = new Date();
    await rotateWebhook(db, id, actor, new Date(now.getTime() - 3_600_000));
    const latest = await rotateWebhook(db, id, actor, now);
    const endpoint = await db.webhookEndpoint.findUniqueOrThrow({ where: { integrationId: id } });
    expect(endpoint.previousUntil).toEqual(new Date(now.getTime() + 86_400_000));
    expect(
      await testWebhook(db, id, actor, async (_url, prepare) => {
        expect(await prepare()).toMatchObject({ keys: [latest, key] });
        return "200";
      }),
    ).toBe("200");
  });

  it("鍵の交換、24 時間後の旧鍵失効、試験送信の 410", async () => {
    const fresh = await rotateWebhook(db, id, actor);
    const inspect = (keys: string[]) =>
      testWebhook(db, id, actor, async (_url, prepare) => {
        expect(await prepare()).toMatchObject({ keys });
        return "200";
      });
    expect(await inspect([fresh, key])).toBe("200");
    await db.webhookEndpoint.update({
      where: { integrationId: id },
      data: { previousUntil: new Date(0) },
    });
    expect(await inspect([fresh])).toBe("200");
    expect(await testWebhook(db, id, actor, () => Promise.resolve("410"))).toBe("410");
    expect((await webhookHistory(db, id)).endpoint?.enabled).toBe(false);
    expect(await items("owner")).toEqual([expect.objectContaining({ key: "webhook:" + id })]);
  });

  it("送信直前の権限失効は対象外、連携先の停止と外部連携の切は再開後に届く", async () => {
    for (const [revoke, expected] of [
      [
        () => updateIntegration(db, { ...integration, id, scopes: ["partners:write"] }, options),
        "excluded",
      ],
      [() => setIntegrationActive(db, { id, isActive: false }, options), "paused"],
      [() => setCompanyFeature(db, "externalApi", false, options), "paused"],
    ] as const) {
      const row = await queue();
      expect(
        await deliverWebhook(db, row, async (url, prepare, ms) => {
          await revoke();
          return send(url, prepare, ms);
        }),
      ).toBe(expected);
      await setCompanyFeature(db, "externalApi", true, options);
      await setIntegrationActive(db, { id, isActive: true }, options);
      await updateIntegration(db, { ...integration, id }, options);
      if (expected === "paused") {
        const resumed = await claim();
        expect(resumed).toMatchObject({ id: row.id, attempts: 1 });
        expect(await deliverWebhook(db, resumed, send)).toBe("204");
      } else {
        expect((await webhookHistory(db, id)).rows).toMatchObject([
          { state: "stopped", result: "excluded" },
        ]);
        expect(await items("owner")).toEqual([]);
      }
    }
  });

  it("削除の前に写す。送信先を消しても結果は残る", async () => {
    const entityId = await change();
    await db.changeEvent.updateMany({
      where: { entityId },
      data: { createdAt: new Date(Date.now() - 31 * 86_400_000) },
    });
    await eraseChanges(db, new Date());
    expect(await db.changeEvent.count({ where: { entityId } })).toBe(0);
    expect(await deliverWebhook(db, await claim(), send)).toBe("204");
    await removeWebhook(db, id, actor);
    expect((await webhookHistory(db, id)).rows).toMatchObject([{ state: "sent" }]);
    await saveWebhook(db, id, config, actor);
    await queueWebhooks(db);
    expect(await claimWebhook(db, new Date())).toBeUndefined();
  });
});
