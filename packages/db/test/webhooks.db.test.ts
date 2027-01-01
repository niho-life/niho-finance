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
  const send: WebhookSend = async (_url, prepare) => ((await prepare()) ? "204" : "excluded");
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
    expect(await finishWebhook(db, first, "410", new Date())).toBe(false);
    expect(await deliverWebhook(db, next, send)).toBe("204");
    expect((await webhookHistory(db, id)).endpoint?.enabled).toBe(true);
  });

  it("8 回で停止し、管理者の要対応に一行。再送は同じ ID", async () => {
    let row = await queue();
    for (let i = 1; i <= 8; i++) {
      expect(row.attempts).toBe(i);
      await finishWebhook(db, row, "503", new Date());
      if (i < 8) row = await claim(new Date(Date.now() + 86_401_000));
    }
    const items = async (role: "owner" | "accountant") =>
      (await externalApi.actions(db, "2027-01-01", { commentRole: role }).next()).value;
    expect(await items("owner")).toEqual([expect.objectContaining({ key: "webhook:" + id })]);
    expect(await items("accountant")).toBeUndefined();
    await retryWebhook(db, id, row.id, actor);
    const retried = await claim();
    expect(retried).toMatchObject({ id: row.id, attempts: 1 });
    expect(await deliverWebhook(db, retried, send)).toBe("204");
    expect(await items("owner")).toEqual([]);
  });

  it("鍵の交換、24 時間後の旧鍵失効、試験送信の 410", async () => {
    const fresh = await rotateWebhook(db, id, actor);
    const inspect = (keys: string[]) =>
      testWebhook(db, id, actor, async (_url, prepare) => {
        expect((await prepare())?.keys).toEqual(keys);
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
  });

  it("送信直前の権限、連携先の停止、外部連携の切を検査", async () => {
    for (const revoke of [
      () => updateIntegration(db, { ...integration, id, scopes: ["partners:write"] }, options),
      () => setIntegrationActive(db, { id, isActive: false }, options),
      () => setCompanyFeature(db, "externalApi", false, options),
    ]) {
      const row = await queue();
      expect(
        await deliverWebhook(db, row, async (url, prepare, ms) => {
          await revoke();
          return send(url, prepare, ms);
        }),
      ).toBe("excluded");
      await setCompanyFeature(db, "externalApi", true, options);
      await setIntegrationActive(db, { id, isActive: true }, options);
      await updateIntegration(db, { ...integration, id }, options);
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
