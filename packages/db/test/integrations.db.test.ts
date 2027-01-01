import type { PrismaClient } from "../src/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  answerIntegrationRequest,
  claimIntegrationRequest,
  createIntegration,
  describeAuditTargets,
  exportBackupSnapshot,
  findIntegrationByKey,
  getIntegration,
  integrationActor,
  integrationActorNames,
  issueIntegrationKey,
  listIntegrations,
  recordIntegrationKeyUse,
  revokeIntegrationKey,
  setCompanyFeature,
  setIntegrationActive,
  SettingsError,
  updateIntegration,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const options = { actor: "owner@example.com" };
const SCOPES = ["partners:read", "partners:write"];

describe.skipIf(!hasTestDatabase)("連携先とキー", () => {
  let db: PrismaClient;
  beforeAll(async () => {
    db = testPrisma();
    await setCompanyFeature(db, "externalApi", true, options);
  });
  afterAll(() => setCompanyFeature(db, "externalApi", false, options));

  it("外部連携を切にした後は停止と失効だけができる", async () => {
    const input = { name: "架空の連携先", scopes: SCOPES };
    const id = await createIntegration(db, input, options);
    await issueIntegrationKey(db, id, options);
    const keyId = (await getIntegration(db, id))!.keys[0]!.id;
    await setCompanyFeature(db, "externalApi", false, options);
    try {
      const refused = async (action: Promise<unknown>) => {
        await expect(action).rejects.toThrow(SettingsError);
        await expect(action).rejects.toThrow("外部連携は使わない設定");
      };
      await refused(createIntegration(db, input, options));
      await refused(updateIntegration(db, { ...input, id, name: "変更後" }, options));
      await refused(issueIntegrationKey(db, id, options));
      await setIntegrationActive(db, { id, isActive: false }, options);
      await refused(setIntegrationActive(db, { id, isActive: true }, options));
      await revokeIntegrationKey(db, { integrationId: id, keyId }, options);
      const detail = await getIntegration(db, id);
      expect(detail).toMatchObject({ name: input.name, isActive: false });
      expect(detail?.keys).toHaveLength(1);
      expect(detail?.keys[0]?.revokedAt).toBeInstanceOf(Date);
    } finally {
      await setCompanyFeature(db, "externalApi", true, options);
    }
  });

  it("キーは発行の戻り値だけに全文があり、監査ログには先頭だけを残す", async () => {
    const id = await createIntegration(
      db,
      { name: " 基幹システム ", scopes: ["partners:write", "partners:read", "partners:read"] },
      options,
    );
    const key = await issueIntegrationKey(db, id, options);
    expect(key).toMatch(/^nf_[A-Za-z0-9_-]{43}$/);
    const detail = await getIntegration(db, id);
    expect(detail).toMatchObject({ name: "基幹システム", scopes: SCOPES, isActive: true });
    expect(detail?.keys).toMatchObject([{ prefix: key.slice(0, 8), revokedAt: null }]);
    expect(JSON.stringify(detail)).not.toContain(key.slice(8));

    const caller = await findIntegrationByKey(db, key);
    expect(caller).toMatchObject({ integrationId: id, scopes: SCOPES, keyLastUsedAt: null });
    expect(await findIntegrationByKey(db, `${key.slice(0, -1)}!`)).toBeNull();

    const logs = await db.auditLog.findMany({ where: { entityId: id }, orderBy: { id: "asc" } });
    expect(logs.map(({ action }) => action)).toEqual([
      "integration.create",
      "integration.issue_key",
    ]);
    expect(logs[1]?.after).toEqual({ prefix: key.slice(0, 8) });
    expect(JSON.stringify(logs)).not.toContain(key.slice(8));
  });

  it("有効なキーは 2 本まで。同時に発行しても超えない", async () => {
    const id = await createIntegration(db, { name: "入れ替え", scopes: SCOPES }, options);
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => issueIntegrationKey(db, id, options)),
    );
    const issued = results.flatMap((item) => (item.status === "fulfilled" ? [item.value] : []));
    expect(issued).toHaveLength(2);
    await expect(issueIntegrationKey(db, id, options)).rejects.toThrow("2 本まで");

    const first = (await getIntegration(db, id))!.keys.find(
      ({ prefix }) => prefix === issued[0]!.slice(0, 8),
    )!;
    await revokeIntegrationKey(db, { integrationId: id, keyId: first.id }, options);
    expect(await findIntegrationByKey(db, issued[0]!)).toBeNull();
    expect(await findIntegrationByKey(db, issued[1]!)).not.toBeNull();
    await issueIntegrationKey(db, id, options);
    // The valid ones come first.
    expect((await getIntegration(db, id))!.keys.map((key) => key.revokedAt === null)).toEqual([
      true,
      true,
      false,
    ]);
    const other = await createIntegration(db, { name: "別", scopes: SCOPES }, options);
    await expect(
      revokeIntegrationKey(db, { integrationId: other, keyId: first.id }, options),
    ).rejects.toThrow("キーが見つかりません");
  });

  it("名前・権限の変更と停止・再開を記録し、同じ内容なら記録しない", async () => {
    const id = await createIntegration(db, { name: "変更前", scopes: SCOPES }, options);
    const key = await issueIntegrationKey(db, id, options);
    await updateIntegration(db, { id, name: "変更後", scopes: ["partners:read"] }, options);
    await updateIntegration(db, { id, name: "変更後", scopes: ["partners:read"] }, options);
    await setIntegrationActive(db, { id, isActive: false }, options);
    await setIntegrationActive(db, { id, isActive: false }, options);
    expect(await findIntegrationByKey(db, key)).toBeNull();
    await setIntegrationActive(db, { id, isActive: true }, options);
    expect(await findIntegrationByKey(db, key)).toMatchObject({ scopes: ["partners:read"] });
    const logs = await db.auditLog.findMany({ where: { entityId: id }, orderBy: { id: "asc" } });
    expect(logs.map(({ action }) => action)).toEqual([
      "integration.create",
      "integration.issue_key",
      "integration.update",
      "integration.deactivate",
      "integration.activate",
    ]);
    await expect(createIntegration(db, { name: "", scopes: SCOPES }, options)).rejects.toThrow();
    await expect(createIntegration(db, { name: "無し", scopes: [] }, options)).rejects.toThrow(
      "権限を選んでください",
    );
    await expect(updateIntegration(db, { id: "x", name: "x", scopes: SCOPES }, options))
      .rejects //
      .toThrow("連携先が見つかりません");
  });

  it("最後に使った日時は 1 分に 1 回だけ書く", async () => {
    const id = await createIntegration(db, { name: "利用", scopes: SCOPES }, options);
    const key = await issueIntegrationKey(db, id, options);
    const use = async (at: string) => {
      await recordIntegrationKeyUse(db, (await findIntegrationByKey(db, key))!, new Date(at));
      return (await getIntegration(db, id))!.keys[0]!.lastUsedAt?.toISOString();
    };
    expect(await use("2027-01-01T00:00:00.000Z")).toBe("2027-01-01T00:00:00.000Z");
    expect(await use("2027-01-01T00:00:59.000Z")).toBe("2027-01-01T00:00:00.000Z");
    expect(await use("2027-01-01T00:01:00.000Z")).toBe("2027-01-01T00:01:00.000Z");
    expect((await listIntegrations(db)).find((row) => row.id === id)?.lastUsedAt).toEqual(
      new Date("2027-01-01T00:01:00.000Z"),
    );
  });

  it("監査ログの操作者と対象を、連携先の名前で引ける", async () => {
    const id = await createIntegration(db, { name: "監査の連携先", scopes: SCOPES }, options);
    const actor = integrationActor(id);
    expect(await integrationActorNames(db, [actor, "system", options.actor])).toEqual({
      [actor]: "監査の連携先",
    });
    const targets = await describeAuditTargets(db, [{ entity: "integration", entityId: id }]);
    expect(JSON.stringify([...targets.values()])).toContain("監査の連携先");
  });

  it("送った要求の行は消せず、応答だけを消せる。書き出しに応答を入れない", async () => {
    const integrationId = await createIntegration(db, { name: "要求", scopes: SCOPES }, options);
    const id = await db.$transaction(async (tx) => {
      const claim = {
        integrationId,
        idempotencyKey: "guard",
        operation: "partners.create",
        requestSha256: "0".repeat(64),
      };
      const result = await claimIntegrationRequest(tx, claim);
      if (!("claimed" in result)) throw new Error("the key was free");
      await answerIntegrationRequest(tx, result.claimed, {
        entity: "partner",
        entityId: "p",
        status: 201,
        response: { id: "p", name: "架空の応答" },
      });
      return result.claimed;
    });
    const update = (data: Record<string, unknown>) =>
      db.integrationRequest.update({ where: { id }, data });
    await expect(db.integrationRequest.delete({ where: { id } })).rejects.toThrow("ledger guard");
    await expect(db.$executeRaw`TRUNCATE integration_request`).rejects.toThrow("ledger guard");
    await expect(update({ entityId: "q" })).rejects.toThrow("ledger guard");
    await expect(update({ requestSha256: "1".repeat(64) })).rejects.toThrow("ledger guard");
    await expect(update({ response: { id: "q" } })).rejects.toThrow("ledger guard");

    const backup = JSON.stringify(await exportBackupSnapshot(db), (_key, value: unknown) =>
      typeof value === "bigint" ? String(value) : value,
    );
    expect(backup).toContain(id);
    expect(backup).not.toContain("架空の応答");
  });
});
