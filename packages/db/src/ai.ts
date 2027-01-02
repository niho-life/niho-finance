import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { enabledFeatures, featureColumns } from "./company-features";
import { toDbDate, todayInJapan } from "./dates";
import { SettingsError } from "./errors";
import { features } from "./features";
import { newId } from "./ids";
import { runInTransaction, lockSettings, type Tx } from "./transaction";
import type { AiConnection } from "./prisma";
import { aiUnavailable } from "./ai-config";
import { AI_CLIENTS, aiResource, checkAiQuery, matchesPkce, type AiQuery } from "./ai-oauth";
import { AI_AREAS, type AiArea, type AiUser } from "./ai-tools";

export * from "./ai-oauth";
export { aiUnavailable, AI_AREAS };
export type { AiArea, AiTool, AiResult, AiContext, AiUser } from "./ai-tools";

type Identity = { id: string; payrollOnly?: boolean };
const denied = "AI との連携を利用できません";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");
const minute = 60_000;
const company = (db: Db) =>
  db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      ...featureColumns,
      aiAreas: true,
      aiCustomersConfirmedAt: true,
    },
  });
export async function aiEnabled(db: Db, origin?: string) {
  return !aiUnavailable(origin) && enabledFeatures(await company(db)).ai;
}

async function activeUser(db: Db, id: string, now: Date) {
  return db.user.findFirst({
    where: {
      id,
      isActive: true,
      OR: [
        { employee: null },
        {
          employee: {
            isActive: true,
            OR: [{ leftOn: null }, { leftOn: { gte: toDbDate(todayInJapan(now)) } }],
          },
        },
      ],
    },
    select: {
      id: true,
      email: true,
      role: true,
      employeeId: true,
      customerAccess: true,
      payrollAccess: true,
      aiAccess: true,
      employee: { select: { kind: true, hiredOn: true } },
    },
  });
}
export async function aiSettings(db: Db) {
  const [settings, users] = await Promise.all([
    company(db),
    db.user.findMany({
      where: { isActive: true },
      select: { id: true, name: true, email: true, aiAccess: true },
      orderBy: { email: "asc" },
    }),
  ]);
  // An owner may use every tool, so what is left out is what the company does not use.
  const tools = aiTools({ role: "owner" } as AiUser, enabledFeatures(settings), AI_AREAS);
  return {
    available: AI_AREAS.filter((area) => tools.some((tool) => tool.area === area)),
    areas: settings?.aiAreas ?? [],
    customersConfirmedAt: settings?.aiCustomersConfirmedAt ?? null,
    users,
    userIds: users.filter((u) => u.aiAccess).map((u) => u.id),
    reason: aiUnavailable(),
  };
}

export async function saveAiSettings(
  db: Db,
  actor: string | Identity,
  input: { areas: string[]; userIds: string[]; customersConfirmed?: boolean },
) {
  const parsed = z
    .strictObject({
      areas: z.array(z.enum(AI_AREAS)),
      userIds: z.array(z.string().min(1)),
      customersConfirmed: z.boolean().optional(),
    })
    .safeParse(input);
  if (!parsed.success) throw new SettingsError("範囲と利用者を選び直してください");
  const { areas, userIds, customersConfirmed } = parsed.data;
  await runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    await lockSettings(tx, "users");
    const owner = await tx.user.findFirst({
      where: {
        ...(typeof actor === "string" ? { email: actor } : { id: actor.id }),
        role: "owner",
        isActive: true,
      },
    });
    const current = await company(tx);
    if (
      !owner ||
      !current ||
      !enabledFeatures(current).ai ||
      (typeof actor !== "string" && actor.payrollOnly)
    )
      throw new SettingsError(denied);
    const confirmed =
      current.aiCustomersConfirmedAt ??
      (customersConfirmed === true && areas.includes("customers") ? new Date() : null);
    if (areas.includes("customers") && !confirmed)
      throw new SettingsError("顧客の記録を渡す前に契約とプライバシーポリシーを確認してください");
    if (
      new Set(areas).size !== areas.length ||
      (await tx.user.count({ where: { id: { in: userIds }, isActive: true } })) !== userIds.length
    )
      throw new SettingsError("範囲と利用者を選び直してください");
    const before = await tx.user.findMany({ where: { aiAccess: true }, select: { id: true } });
    await tx.company.update({
      where: { id: current.id },
      data: { aiAreas: areas, aiCustomersConfirmedAt: confirmed },
    });
    await tx.user.updateMany({
      where: { aiAccess: true, id: { notIn: userIds } },
      data: { aiAccess: false },
    });
    await tx.user.updateMany({
      where: { aiAccess: false, id: { in: userIds } },
      data: { aiAccess: true },
    });
    await appendAuditLog(tx, {
      actor: owner.email,
      action: "ai.settings",
      entity: "company",
      entityId: current.id,
      before: { areas: current.aiAreas, userIds: before.map((u) => u.id) },
      after: { areas, userIds, customersConfirmedAt: confirmed },
    });
  });
}

export async function aiConnections(db: Db, user: Identity, { all = false } = {}) {
  const actor = await activeUser(db, user.id, new Date());
  if (!actor || user.payrollOnly || (all && actor.role !== "owner"))
    throw new SettingsError(denied);
  return db.aiConnection.findMany({
    where: {
      ...(!all && { userId: user.id }),
      revokedAt: null,
      OR: [
        {
          connectedAt: { not: null },
          tokens: { some: { kind: "refresh", usedAt: null, expiresAt: { gt: new Date() } } },
        },
        { tokens: { some: { kind: "code", expiresAt: { gt: new Date() } } } },
      ],
    },
    select: {
      id: true,
      userId: true,
      client: true,
      areas: true,
      connectedAt: true,
      lastUsedAt: true,
      user: { select: { name: true, email: true } },
    },
    orderBy: { connectedAt: "desc" },
  });
}

async function revoke(tx: Tx, connection: AiConnection, reason: string, now: Date, by?: AiUser) {
  await tx.aiConnection.update({
    where: { id: connection.id },
    data: { revokedAt: now, revokedById: by?.id, reason },
  });
  await appendAuditLog(tx, {
    actor: by?.email ?? "system",
    action: "ai.revoke",
    entity: "ai_connection",
    entityId: connection.id,
    after: { client: connection.client, userId: connection.userId, reason },
  });
}
export async function revokeAiConnection(db: Db, user: Identity, id: string) {
  await runInTransaction(db, async (tx) => {
    const actor = await activeUser(tx, user.id, new Date());
    const connection = await tx.aiConnection.findFirst({
      where: { id, revokedAt: null, ...(actor?.role !== "owner" && { userId: user.id }) },
    });
    if (!actor || user.payrollOnly || !connection) throw new SettingsError(denied);
    await tx.$queryRaw`SELECT id FROM app_user WHERE id=${connection.userId} FOR UPDATE`;
    const now = new Date();
    const reason = user.id === connection.userId ? "self" : "owner";
    // A code issued before a disconnect must not restore the same client.
    const pending = connection.connectedAt
      ? await tx.aiConnection.findMany({
          where: {
            userId: connection.userId,
            client: connection.client,
            connectedAt: null,
            revokedAt: null,
            tokens: { some: { kind: "code", usedAt: null } },
          },
        })
      : [];
    const live = await tx.aiConnection.findFirst({ where: { id, revokedAt: null } });
    if (live) await revoke(tx, live, reason, now, actor);
    for (const grant of pending) await revoke(tx, grant, reason, now, actor);
  });
}

export function aiTools(
  user: AiUser,
  enabled: ReturnType<typeof enabledFeatures>,
  areas: readonly string[],
) {
  return features
    .flatMap((f) => f.aiTools ?? [])
    .filter((t) => areas.includes(t.area) && t.allowed(user, enabled));
}
async function current(db: Db, id: string, now: Date, origin?: string, connection?: AiConnection) {
  const settings = await company(db);
  const enabled = enabledFeatures(settings);
  if (!settings || !enabled.ai || aiUnavailable(origin)) return null;
  if (connection && (connection.revokedAt || connection.resource !== aiResource(origin)))
    return null;
  const user = await activeUser(db, id, now);
  if (!user?.aiAccess) return null;
  const areas = AI_AREAS.filter(
    (area) =>
      settings.aiAreas.includes(area) &&
      (area !== "customers" || settings.aiCustomersConfirmedAt) &&
      (!connection || connection.areas.includes(area)),
  );
  const tools = aiTools(user, enabled, areas);
  return { user, enabled, areas: areas.filter((area) => tools.some((t) => t.area === area)) };
}
export type AiRequest =
  | { error: string; url?: string }
  | { client: (typeof AI_CLIENTS)[number]; host: string; areas: AiArea[] };
export async function aiRequest(
  db: Db,
  user: Identity,
  query: AiQuery,
  now = new Date(),
): Promise<AiRequest> {
  const checked = checkAiQuery(query);
  if (!checked.client) return { error: checked.error, url: checked.url };
  const access = user.payrollOnly ? null : await current(db, user.id, now);
  if (!access?.areas.length) return { error: denied, url: checked.reply("error", "access_denied") };
  return { client: checked.client, host: checked.client.host, areas: access.areas };
}

export async function approveAiRequest(
  db: Db,
  user: Identity,
  query: AiQuery,
  areas: readonly string[],
  now = new Date(),
) {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT id FROM app_user WHERE id=${user.id} FOR UPDATE`;
    const request = await aiRequest(tx, user, query, now);
    if ("error" in request) return request;
    const checked = checkAiQuery(query);
    if (!checked.client) return { error: checked.error, url: checked.url };
    if (
      !Array.isArray(areas) ||
      !areas.length ||
      new Set(areas).size !== areas.length ||
      !areas.every((a) => request.areas.includes(a as AiArea))
    )
      return { error: denied, url: checked.reply("error", "access_denied") };
    const code = random();
    await tx.aiConnection.create({
      data: {
        id: newId(),
        userId: user.id,
        client: checked.client.name,
        resource: checked.resource,
        areas: request.areas.filter((a) => areas.includes(a)),
        tokens: {
          create: {
            hash: hash(code),
            kind: "code",
            challenge: checked.challenge,
            redirectUri: checked.client.redirect_uri,
            expiresAt: new Date(+now + 5 * minute),
          },
        },
      },
    });
    return { url: checked.reply("code", code) };
  });
}

type Grant = { client_id: string; resource: string };
type Code = Grant & { code: string; redirect_uri: string; code_verifier: string };
type Refresh = Grant & { refresh_token: string };
async function rotate(db: Db, input: Code | Refresh, now: Date, origin?: string) {
  const code = "code" in input;
  const value = code ? input.code : input.refresh_token;
  if (!/^[a-zA-Z0-9_-]{43}$/.test(value)) return null;
  const key = hash(value);
  return runInTransaction(db, async (tx) => {
    const ref = await tx.aiToken.findUnique({
      where: { hash: key },
      select: { connectionId: true, connection: { select: { userId: true } } },
    });
    if (!ref) return null;
    await tx.$queryRaw`SELECT id FROM app_user WHERE id=${ref.connection.userId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM ai_connection WHERE id=${ref.connectionId} FOR UPDATE`;
    await tx.$queryRaw`SELECT hash FROM ai_token WHERE hash=${key} FOR UPDATE`;
    const token = await tx.aiToken.findUnique({
      where: { hash: key },
      include: { connection: true },
    });
    if (!token || token.kind !== (code ? "code" : "refresh") || token.expiresAt <= now) return null;
    const c = token.connection;
    const access = await current(tx, c.userId, now, origin, c);
    if (
      !access ||
      c.resource !== input.resource ||
      !AI_CLIENTS.some((client) => client.name === c.client && client.client_id === input.client_id)
    )
      return null;
    if (code) {
      if (
        input.redirect_uri !== token.redirectUri ||
        !matchesPkce(input.code_verifier, token.challenge!)
      )
        return null;
      if (token.usedAt) {
        await revoke(tx, c, "code_reuse", now);
        return null;
      }
      const previous = await tx.aiConnection.findMany({
        where: { userId: c.userId, client: c.client, revokedAt: null, connectedAt: { not: null } },
      });
      for (const old of previous) await revoke(tx, old, "replaced", now, access.user);
      await tx.aiToken.update({ where: { hash: key }, data: { usedAt: now } });
      await appendAuditLog(tx, {
        actor: access.user.email,
        action: "ai.connect",
        entity: "ai_connection",
        entityId: c.id,
        after: { userId: c.userId, client: c.client, areas: c.areas },
      });
    } else if (
      token.usedAt &&
      (c.previousRefreshHash !== key || c.pairUsed || +now - +token.usedAt > minute)
    ) {
      await revoke(tx, c, "refresh_reuse", now);
      return null;
    }
    await tx.aiToken.updateMany({
      where: { connectionId: c.id, usedAt: null },
      data: { usedAt: now },
    });
    const access_token = random(),
      refresh_token = random();
    await tx.aiConnection.update({
      where: { id: c.id },
      data: {
        connectedAt: c.connectedAt ?? now,
        pairUsed: false,
        previousRefreshHash: code || token.usedAt ? null : key,
        tokens: {
          create: [
            { kind: "access", hash: hash(access_token), expiresAt: new Date(+now + 60 * minute) },
            {
              kind: "refresh",
              hash: hash(refresh_token),
              expiresAt: new Date(+now + 90 * 24 * 60 * minute),
            },
          ],
        },
      },
    });
    return { access_token, refresh_token, token_type: "Bearer", expires_in: 3600, scope: "read" };
  });
}

export function exchangeAiCode(db: Db, input: Code, now = new Date(), origin?: string) {
  return rotate(db, input, now, origin);
}
export function refreshAiToken(db: Db, input: Refresh, now = new Date(), origin?: string) {
  return rotate(db, input, now, origin);
}

export async function aiCaller(db: Db, token: string, now: Date, origin?: string) {
  if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  const key = hash(token);
  const row = await db.aiToken.findFirst({
    where: { hash: key, kind: "access", usedAt: null, expiresAt: { gt: now } },
    include: { connection: true },
  });
  if (!row?.connection.connectedAt) return null;
  const connection = row.connection;
  const access = await current(db, connection.userId, now, origin, connection);
  if (!access) return null;
  if (!connection.pairUsed || !connection.lastUsedAt || +now - +connection.lastUsedAt >= minute) {
    const changed = await runInTransaction(db, async (tx) => {
      // A refresh may have replaced the pair while the user's permissions were being read.
      await tx.$queryRaw`SELECT id FROM ai_connection WHERE id=${connection.id} FOR UPDATE`;
      return tx.$executeRaw`UPDATE ai_connection SET pair_used=true,
        last_used_at=CASE WHEN last_used_at IS NULL OR last_used_at<=${new Date(+now - minute)} THEN ${now} ELSE last_used_at END
        WHERE id=${connection.id} AND revoked_at IS NULL AND EXISTS
        (SELECT 1 FROM ai_token WHERE hash=${key} AND used_at IS NULL)`;
    });
    if (!changed) return null;
  }
  return { connection, ...access };
}

export async function reserveAiRead(db: Db, id: string, now: Date) {
  const day = toDbDate(todayInJapan(now));
  return !!(await db.$executeRaw`UPDATE ai_connection SET daily_count=CASE WHEN usage_day=${day} THEN daily_count+1 ELSE 1 END,
    usage_day=${day} WHERE id=${id} AND revoked_at IS NULL AND (usage_day IS DISTINCT FROM ${day} OR daily_count<2000)`);
}
export type AiCaller = NonNullable<Awaited<ReturnType<typeof aiCaller>>>;
