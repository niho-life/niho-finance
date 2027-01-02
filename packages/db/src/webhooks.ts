import { randomBytes } from "node:crypto";
import { appendAuditLog, type Db } from "./audit";
import {
  deliveryEnabled,
  canReadChange,
  changeData,
  copyChanges,
  numberChanges,
  webhookNames,
} from "./changes";
import { personalDataCipher } from "./crypto";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { OWN_INTEGRATION_ID, lockIntegration, requireExternalApi } from "./integrations";
import type { PrismaClient, WebhookDelivery } from "./prisma";
import { runInTransaction, type Tx } from "./transaction";

export { webhookNames };
const delays = [5, 15, 60, 180, 360, 720, 1440];
const leaseMs = 30_000;
const unavailable = "送信先を確認してください";
const target = (id: string) => ({ field: "webhook_secret" as const, id });

function issue(id: string) {
  const key = "whsec_" + randomBytes(32).toString("base64");
  return { key, secret: personalDataCipher().encrypt(key, target(id)) };
}

function audit(tx: Tx, actor: string, id: string, action: string, url: string, count?: number) {
  return appendAuditLog(tx, {
    actor,
    action: "integration.webhook_" + action,
    entity: "integration",
    entityId: id,
    after: { host: new URL(url).hostname, ...(count === undefined ? {} : { count }) },
  });
}

export async function saveWebhook(
  db: Db,
  id: string,
  input: { url: string; names: string[]; enabled: boolean },
  actor: string,
) {
  const { url, enabled } = input;
  const names = [...new Set(input.names)];
  if (!names.every((name) => webhookNames.some((valid) => valid === name)))
    throw new SettingsError("通知の種類を選び直してください");
  return runInTransaction(db, async (tx) => {
    await requireExternalApi(tx);
    await lockIntegration(tx, id);
    const { latest } = await numberChanges(tx);
    const existing = await tx.webhookEndpoint.findUnique({ where: { integrationId: id } });
    const settings = { url, names, enabled };
    if (existing?.url) {
      // Finish the old selection before changing it.
      await copyChanges(tx);
      await tx.webhookEndpoint.update({ where: { integrationId: id }, data: settings });
      await audit(tx, actor, id, "update", url);
      return null;
    }
    const { key, secret } = issue(id);
    const data = { ...settings, secret, position: latest, startPosition: latest };
    await tx.webhookEndpoint.upsert({
      where: { integrationId: id },
      create: { integrationId: id, ...data },
      update: data,
    });
    await audit(tx, actor, id, "create", url);
    return key;
  });
}

export async function rotateWebhook(db: Db, id: string, actor: string, now = new Date()) {
  return runInTransaction(db, async (tx) => {
    await requireExternalApi(tx);
    await lockIntegration(tx, id);
    const endpoint = await tx.webhookEndpoint.findUnique({ where: { integrationId: id } });
    if (!endpoint?.url || !endpoint.secret) throw new SettingsError(unavailable);
    const { key, secret } = issue(id);
    await tx.webhookEndpoint.update({
      where: { integrationId: id },
      data: {
        secret,
        previousSecret:
          endpoint.previousSecret && endpoint.previousUntil && endpoint.previousUntil > now
            ? endpoint.previousSecret
            : endpoint.secret,
        previousUntil: new Date(now.getTime() + 86_400_000),
      },
    });
    await audit(tx, actor, id, "rotate", endpoint.url);
    return key;
  });
}

export async function removeWebhook(db: Db, id: string, actor: string) {
  return runInTransaction(db, async (tx) => {
    await requireExternalApi(tx);
    await lockIntegration(tx, id);
    const endpoint = await tx.webhookEndpoint.findUnique({ where: { integrationId: id } });
    if (!endpoint?.url) throw new SettingsError(unavailable);
    await tx.webhookEndpoint.update({
      where: { integrationId: id },
      data: {
        url: null,
        enabled: false,
        secret: null,
        previousSecret: null,
        previousUntil: null,
        names: [],
      },
    });
    await tx.webhookDelivery.updateMany({
      where: { endpointId: id, state: { in: ["sending", "waiting"] } },
      data: { state: "stopped", token: null, result: "removed" },
    });
    await audit(tx, actor, id, "remove", endpoint.url);
  });
}

function stoppedDeliveries(id: string, startPosition: bigint) {
  return {
    endpointId: id,
    position: { gt: startPosition },
    state: "stopped",
    name: { not: "test" },
    OR: [{ result: { not: "excluded" } }, { result: null }],
  };
}

export async function webhookHistory(db: Db, id: string) {
  const endpoint = await db.webhookEndpoint.findUnique({
    where: { integrationId: id },
    select: { url: true, names: true, enabled: true, startPosition: true },
  });
  const rows = await db.webhookDelivery.findMany({
    where: { endpointId: id },
    orderBy: [
      { attemptedAt: { sort: "desc", nulls: "last" } },
      { position: "desc" },
      { id: "desc" },
    ],
    take: 20,
    select: {
      id: true,
      name: true,
      state: true,
      result: true,
      attempts: true,
      attemptedAt: true,
      occurredAt: true,
    },
  });
  return {
    endpoint: endpoint?.url
      ? { url: endpoint.url, enabled: endpoint.enabled, names: endpoint.names }
      : null,
    rows,
    stoppedCount:
      endpoint && (endpoint.url || (id === OWN_INTEGRATION_ID && endpoint.enabled))
        ? await db.webhookDelivery.count({ where: stoppedDeliveries(id, endpoint.startPosition) })
        : 0,
  };
}

export async function retryWebhook(db: Db, id: string, actor: string) {
  return runInTransaction(db, async (tx) => {
    const own = id === OWN_INTEGRATION_ID;
    if (!own) await requireExternalApi(tx);
    const integration = own
      ? await tx.integration.findUniqueOrThrow({ where: { id } })
      : await lockIntegration(tx, id);
    const endpoint = await tx.webhookEndpoint.findUnique({ where: { integrationId: id } });
    if (!integration.isActive || !endpoint?.enabled || (!own && !endpoint.url))
      throw new SettingsError(unavailable);
    const { count } = await tx.webhookDelivery.updateMany({
      where: stoppedDeliveries(id, endpoint.startPosition),
      data: { state: "waiting", attempts: 0, nextAt: new Date() },
    });
    if (!count) throw new SettingsError("再送対象を確認してください");
    if (endpoint.url) await audit(tx, actor, id, "retry", endpoint.url, count);
    else
      await appendAuditLog(tx, {
        actor,
        action: "integration.webhook_retry",
        entity: "integration",
        entityId: id,
        after: { count },
      });
    return count;
  });
}

export async function hasWebhooks(db: PrismaClient) {
  const [row] = await db.$queryRaw<{ enabled: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM webhook_endpoint e JOIN integration i ON i.id=e.integration_id
      WHERE e.enabled AND i.is_active AND ${deliveryEnabled}
    ) AS enabled
  `;
  return row!.enabled;
}

export async function queueWebhooks(db: PrismaClient) {
  if (!(await hasWebhooks(db))) return false;
  await runInTransaction(db, async (tx) => {
    await numberChanges(tx);
    await copyChanges(tx);
  });
  return true;
}

export interface WebhookClaim {
  id: string;
  endpointId: string;
  token: string;
  attempts: number;
  name: string;
}
export async function claimWebhook(db: PrismaClient, now: Date, skip: string[] = []) {
  const token = newId();
  const [row] = await db.$queryRaw<WebhookClaim[]>`
    WITH expired AS (
      UPDATE webhook_delivery SET state='stopped', token=NULL, result='timeout'
      WHERE id IN (SELECT id FROM webhook_delivery
        WHERE state='sending' AND next_at<=${now} AND (attempts=8 OR name='test')
        FOR UPDATE SKIP LOCKED)
    ), candidate AS (
      SELECT d.id FROM webhook_delivery d JOIN webhook_endpoint e ON e.integration_id=d.endpoint_id
      JOIN integration i ON i.id=e.integration_id
      WHERE d.state IN ('waiting','sending') AND d.next_at <= ${now} AND d.attempts<8 AND d.name<>'test'
        AND e.enabled AND i.is_active AND ${deliveryEnabled}
        AND (d.endpoint_id<>'own' OR ${process.env.NODE_ENV === "development"}
          OR EXISTS (SELECT 1 FROM own_release WHERE active AND approved_at IS NOT NULL))
        AND NOT (d.endpoint_id = ANY(${skip}::text[]))
      ORDER BY d.next_at,d.position,d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE webhook_delivery d SET state='sending', token=${token}, attempted_at=${now},
      attempts=d.attempts+1, next_at=${new Date(now.getTime() + leaseMs)}
    FROM candidate WHERE d.id=candidate.id
    RETURNING d.id, d.endpoint_id AS "endpointId", d.attempts, d.token, d.name
  `;
  return row;
}

export function webhookOutcome(attempts: number, result: string, now: Date) {
  const delay = delays[attempts - 1];
  const state =
    result === "done" || /^2\d\d$/.test(result)
      ? "sent"
      : !delay || result === "410" || result === "excluded"
        ? "stopped"
        : "waiting";
  return {
    result,
    state,
    token: null,
    nextAt: state === "waiting" ? new Date(now.getTime() + delay! * 60_000) : now,
  };
}

export async function finishWebhook(
  db: PrismaClient,
  claim: WebhookClaim,
  result: string,
  now: Date,
  sentUrl: string | null,
) {
  return runInTransaction(db, async (tx) => {
    const { endpointId, id, token } = claim;
    // Lock in the same order as removal. Only the owner of this lease can disable an endpoint.
    const endpoint =
      result === "410"
        ? await tx.$queryRaw<
            { url: string }[]
          >`SELECT url FROM webhook_endpoint WHERE integration_id=${endpointId} FOR UPDATE`
        : [];
    const gone = sentUrl && endpoint[0]?.url === sentUrl;
    const outcome = webhookOutcome(
      claim.name === "test" ? 8 : claim.attempts,
      result === "410" && !gone ? "error" : result,
      now,
    );
    const { count } = await tx.webhookDelivery.updateMany({
      where: { id, token, state: "sending" },
      data:
        result === "paused" && claim.name !== "test"
          ? { state: "waiting", token: null, attempts: { decrement: 1 }, nextAt: now }
          : { ...outcome, result },
    });
    if (count && gone) {
      await tx.webhookEndpoint.update({
        where: { integrationId: endpointId },
        data: { enabled: false },
      });
      await audit(tx, "system", endpointId, "gone", sentUrl);
    }
    return count === 1;
  });
}

export interface WebhookMessage {
  id: string;
  keys: string[];
  body: {
    type: string;
    timestamp: string;
    data: { entity: string; id: string; externalId: string | null; relatedId: string | null };
  };
}
type PreparedWebhook = WebhookMessage | "paused" | "excluded";
export type WebhookSend = (
  url: string,
  prepare: () => Promise<PreparedWebhook>,
  timeoutMs: number,
) => Promise<string>;

async function prepare(
  db: PrismaClient,
  row: WebhookDelivery,
  url: string,
  token: string,
): Promise<PreparedWebhook> {
  const [change] = await changeData(db, row.endpointId, [
    { ...row, id: row.changeId, createdAt: row.occurredAt },
  ]);
  // DNS and external number lookups can both wait. Recheck the lease and every gate last.
  const [endpoint] = await db.$queryRaw<
    {
      secret: string;
      previousSecret: string | null;
      previousUntil: Date | null;
      names: string[];
      scopes: string[];
    }[]
  >`
    SELECT e.secret, e.previous_secret AS "previousSecret", e.previous_until AS "previousUntil", e.names, i.scopes
    FROM webhook_delivery d JOIN webhook_endpoint e ON e.integration_id=d.endpoint_id
    JOIN integration i ON i.id=e.integration_id
    WHERE d.id=${row.id} AND d.token=${token} AND d.state='sending' AND d.next_at>clock_timestamp()
      AND e.url=${url} AND e.enabled AND i.is_active AND ${deliveryEnabled}
  `;
  if (!endpoint?.secret || !change) return "paused";
  if (
    row.name !== "test" &&
    (!canReadChange(row, endpoint.scopes) ||
      (endpoint.names.length && !endpoint.names.includes(row.name)))
  )
    return "excluded";
  const cipher = personalDataCipher();
  const keys = [cipher.decrypt(endpoint.secret, target(row.endpointId))];
  if (
    endpoint.previousSecret &&
    endpoint.previousUntil &&
    endpoint.previousUntil.getTime() > Date.now()
  )
    keys.push(cipher.decrypt(endpoint.previousSecret, target(row.endpointId)));
  const { entity, entityId, externalId, relatedId } = change;
  return {
    id: row.changeId,
    keys,
    body: {
      type: row.name,
      timestamp: change.occurredAt,
      data: { entity, id: entityId, externalId, relatedId },
    },
  };
}

export type OwnSend = (change: {
  id: string;
  name: string;
  entity: string;
  entityId: string;
  relatedId: string | null;
  occurredAt: string;
}) => Promise<string>;
export async function deliverWebhook(
  db: PrismaClient,
  claim: WebhookClaim,
  send: WebhookSend,
  ownSend?: OwnSend,
) {
  const row = await db.webhookDelivery.findFirst({
    where: { id: claim.id, token: claim.token },
    include: { endpoint: { select: { url: true } } },
  });
  const url = row?.endpoint.url ?? null;
  let result = "paused";
  if (row && row.endpointId === OWN_INTEGRATION_ID) {
    const [endpoint] = await db.$queryRaw<{ names: string[]; scopes: string[] }[]>`
      SELECT e.names,i.scopes FROM webhook_delivery d JOIN webhook_endpoint e ON e.integration_id=d.endpoint_id
      JOIN integration i ON i.id=e.integration_id
      WHERE d.id=${row.id} AND d.token=${claim.token} AND d.state='sending' AND d.next_at>clock_timestamp()
      AND e.enabled AND i.is_active AND ${deliveryEnabled}`;
    if (endpoint) {
      if (
        !endpoint.names.includes(row.name) ||
        (row.restricted && !endpoint.scopes.includes("payroll:read:" + row.name)) ||
        !canReadChange(row, endpoint.scopes)
      )
        result = "excluded";
      else if (ownSend)
        result = await ownSend({
          id: row.changeId,
          name: row.name,
          entity: row.entity,
          entityId: row.entityId,
          relatedId: row.relatedId,
          occurredAt: row.occurredAt.toISOString(),
        }).catch(() => "failed");
    }
  } else if (row && url) {
    try {
      result = await send(url, () => prepare(db, row, url, claim.token), 10_000);
    } catch {
      result = "error";
    }
  }
  await finishWebhook(db, claim, result, new Date(), url);
  return result;
}

export async function testWebhook(db: PrismaClient, id: string, actor: string, send: WebhookSend) {
  const claim = await runInTransaction(db, async (tx) => {
    await requireExternalApi(tx);
    const integration = await lockIntegration(tx, id);
    const endpoint = await tx.webhookEndpoint.findUnique({ where: { integrationId: id } });
    if (!integration.isActive || !endpoint?.url || !endpoint.enabled)
      throw new SettingsError(unavailable);
    const now = new Date();
    const token = newId();
    const changeId = newId();
    const row = await tx.webhookDelivery.create({
      data: {
        id: newId(),
        endpointId: id,
        changeId,
        position: endpoint.position,
        name: "test",
        entity: "test",
        entityId: changeId,
        restricted: false,
        occurredAt: now,
        attemptedAt: now,
        state: "sending",
        token,
        attempts: 1,
        nextAt: new Date(now.getTime() + leaseMs),
      },
    });
    await audit(tx, actor, id, "test", endpoint.url);
    return { ...row, token };
  });
  return deliverWebhook(db, claim, send);
}
