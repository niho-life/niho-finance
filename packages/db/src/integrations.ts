/**
 * 連携先とキー (27-platform §5.1): the systems of the company that call the API, what each may do,
 * and its keys. The whole key exists only in the answer of `issueIntegrationKey`: the database and
 * the audit log have its SHA-256 and its first characters.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { SettingsError } from "./errors";
import { newId } from "./ids";
import { booleanField, idField, requiredText } from "./schema-fields";
import type { WriteOptions } from "./company-write";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

/** Two at a time: a key can be replaced without stopping the system that uses it. */
export const INTEGRATION_KEY_LIMIT = 2;

export const INTEGRATION_KEY_PATTERN = /nf_[A-Za-z0-9_-]{43}/;
const WHOLE_KEY = new RegExp(`^${INTEGRATION_KEY_PATTERN.source}$`);
const KEY_PREFIX_LENGTH = 8;
/** 最後に使った日時 is written at most this often: a busy system does not write on every call. */
const LAST_USED_INTERVAL_MS = 60_000;
const NOT_FOUND = "連携先が見つかりません。一覧から開き直してください";

const integrationFields = {
  name: requiredText("名前", 100),
  scopes: z
    .array(z.string().regex(/^[a-z_]+:(?:read|write)$/, "権限を選び直してください"))
    .min(1, "権限を選んでください")
    .transform((scopes) => [...new Set(scopes)].sort()),
};
export const integrationCreateSchema = z.object(integrationFields);
export const integrationUpdateSchema = z.object({ id: idField("連携先"), ...integrationFields });
const integrationActiveSchema = z.object({
  id: idField("連携先"),
  isActive: booleanField("状態"),
});

// ---------------------------------------------------------------------------
// The audit log's actor
// ---------------------------------------------------------------------------

const ACTOR_PREFIX = "integration:";

export function isIntegrationActor(actor: string) {
  return (
    actor.startsWith(ACTOR_PREFIX) && actor.length > ACTOR_PREFIX.length && !actor.includes("@")
  );
}

export function integrationIdOf(actor: string) {
  return isIntegrationActor(actor) ? actor.slice(ACTOR_PREFIX.length) : null;
}

export function integrationActor(id: string): string {
  return `${ACTOR_PREFIX}${id}`;
}

/** The names of the 連携先 among `actors`, by actor. */
export async function integrationActorNames(
  db: Db,
  actors: readonly string[],
): Promise<Record<string, string>> {
  const ids = new Set(
    actors.filter((actor) => isIntegrationActor(actor)).map((actor) => integrationIdOf(actor)!),
  );
  if (ids.size === 0) return {};
  const rows = await db.integration.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, name: true },
  });
  return Object.fromEntries(rows.map((row) => [integrationActor(row.id), row.name]));
}

// ---------------------------------------------------------------------------
// 設定 › 外部連携
// ---------------------------------------------------------------------------

export const OWN_INTEGRATION_ID = "own";

export interface IntegrationSummary {
  id: string;
  name: string;
  scopes: string[];
  isActive: boolean;
  lastUsedAt: Date | null;
}

export interface IntegrationKeyView {
  id: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

export interface IntegrationDetail extends Omit<IntegrationSummary, "lastUsedAt"> {
  /** The valid ones first, then the newest. */
  keys: IntegrationKeyView[];
}

export async function listIntegrations(db: Db): Promise<IntegrationSummary[]> {
  const rows = await db.integration.findMany({
    where: { id: { not: OWN_INTEGRATION_ID } },
    orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
    include: {
      keys: {
        where: { lastUsedAt: { not: null } },
        orderBy: { lastUsedAt: "desc" },
        take: 1,
        select: { lastUsedAt: true },
      },
    },
  });
  return rows.map(({ id, name, scopes, isActive, keys }) => ({
    id,
    name,
    scopes,
    isActive,
    lastUsedAt: keys[0]?.lastUsedAt ?? null,
  }));
}

export async function countActiveIntegrations(db: Db): Promise<number> {
  return db.integration.count({ where: { isActive: true, id: { not: OWN_INTEGRATION_ID } } });
}

export async function getIntegration(db: Db, id: string): Promise<IntegrationDetail | null> {
  if (id === OWN_INTEGRATION_ID) return null;
  const row = await db.integration.findUnique({
    where: { id },
    include: {
      keys: {
        orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { id: "desc" }],
        select: { id: true, prefix: true, createdAt: true, lastUsedAt: true, revokedAt: true },
      },
    },
  });
  return (
    row && {
      id: row.id,
      name: row.name,
      scopes: row.scopes,
      isActive: row.isActive,
      keys: row.keys,
    }
  );
}

export async function requireExternalApi(tx: Tx): Promise<void> {
  await lockSettings(tx, "company");
  const company = await tx.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { externalApiEnabled: true },
  });
  if (!company?.externalApiEnabled) {
    throw new SettingsError(
      "外部連携は使わない設定になっています。設定 › 使う機能 で確かめてください",
    );
  }
}

/** The row, locked: changes of one 連携先 and its keys wait for each other. */
export async function lockIntegration(tx: Tx, id: string) {
  if (id === OWN_INTEGRATION_ID) throw new SettingsError(NOT_FOUND);
  await tx.$queryRaw`SELECT 1 AS "locked" FROM "integration" WHERE "id" = ${id} FOR UPDATE`;
  const row = await tx.integration.findUnique({ where: { id } });
  if (!row) throw new SettingsError(NOT_FOUND);
  return row;
}

function audit(
  tx: Tx,
  options: WriteOptions,
  entityId: string,
  action: string,
  change: { before?: unknown; after?: unknown },
) {
  return appendAuditLog(tx, {
    actor: options.actor,
    action: `integration.${action}`,
    entity: "integration",
    entityId,
    ...change,
  });
}

export async function createIntegration(
  db: Db,
  input: z.input<typeof integrationCreateSchema>,
  options: WriteOptions,
): Promise<string> {
  const data = integrationCreateSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await requireExternalApi(tx);
    const { id } = await tx.integration.create({
      data: { id: newId(), ...data, createdBy: options.actor },
      select: { id: true },
    });
    await audit(tx, options, id, "create", { after: data });
    return id;
  });
}

export async function updateIntegration(
  db: Db,
  input: z.input<typeof integrationUpdateSchema>,
  options: WriteOptions,
): Promise<void> {
  const { id, ...after } = integrationUpdateSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    await requireExternalApi(tx);
    const { name, scopes } = await lockIntegration(tx, id);
    const before = { name, scopes };
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    await tx.integration.update({ where: { id }, data: after });
    await audit(tx, options, id, "update", { before, after });
  });
}

/** 停止 / 再開. The keys stay as they are: a stopped 連携先 is refused whatever key it has. */
export async function setIntegrationActive(
  db: Db,
  input: z.input<typeof integrationActiveSchema>,
  options: WriteOptions,
): Promise<void> {
  const { id, isActive } = integrationActiveSchema.parse(input);
  return runInTransaction(db, async (tx) => {
    if (isActive) await requireExternalApi(tx);
    const before = await lockIntegration(tx, id);
    if (before.isActive === isActive) return;
    await tx.integration.update({ where: { id }, data: { isActive } });
    await audit(tx, options, id, isActive ? "activate" : "deactivate", {
      before: { isActive: before.isActive },
      after: { isActive },
    });
  });
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** キーを発行する. Returns the whole key, which cannot be read again. */
export async function issueIntegrationKey(
  db: Db,
  integrationId: string,
  options: WriteOptions,
): Promise<string> {
  const key = `nf_${randomBytes(32).toString("base64url")}`;
  const prefix = key.slice(0, KEY_PREFIX_LENGTH);
  return runInTransaction(db, async (tx) => {
    await requireExternalApi(tx);
    await lockIntegration(tx, integrationId);
    const valid = await tx.integrationKey.count({ where: { integrationId, revokedAt: null } });
    if (valid >= INTEGRATION_KEY_LIMIT) {
      throw new SettingsError(
        `有効なキーは ${INTEGRATION_KEY_LIMIT} 本までです。使っていないキーを失効してください`,
      );
    }
    await tx.integrationKey.create({
      data: { id: newId(), integrationId, prefix, sha256: sha256(key), createdBy: options.actor },
    });
    await audit(tx, options, integrationId, "issue_key", { after: { prefix } });
    return key;
  });
}

export async function revokeIntegrationKey(
  db: Db,
  input: { integrationId: string; keyId: string },
  options: WriteOptions,
): Promise<void> {
  return runInTransaction(db, async (tx) => {
    await lockIntegration(tx, input.integrationId);
    const key = await tx.integrationKey.findUnique({
      where: { id: input.keyId, integrationId: input.integrationId },
    });
    if (!key) throw new SettingsError("キーが見つかりません。画面を読み込み直してください");
    if (key.revokedAt) return;
    await tx.integrationKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
    await audit(tx, options, input.integrationId, "revoke_key", { before: { prefix: key.prefix } });
  });
}

// ---------------------------------------------------------------------------
// The API
// ---------------------------------------------------------------------------

export interface IntegrationCaller {
  integrationId: string;
  scopes: readonly string[];
  keyId: string;
  keyLastUsedAt: Date | null;
}

/** Who has this key; `null` when it is unknown or revoked, or when the 連携先 is stopped. */
export async function findIntegrationByKey(db: Db, key: string): Promise<IntegrationCaller | null> {
  if (!WHOLE_KEY.test(key)) return null;
  const row = await db.integrationKey.findUnique({
    where: {
      sha256: sha256(key),
      revokedAt: null,
      integration: { isActive: true, id: { not: OWN_INTEGRATION_ID } },
    },
    select: { id: true, lastUsedAt: true, integration: { select: { id: true, scopes: true } } },
  });
  return (
    row && {
      integrationId: row.integration.id,
      scopes: row.integration.scopes,
      keyId: row.id,
      keyLastUsedAt: row.lastUsedAt,
    }
  );
}

/** 最後に使った日時. Not part of the request's transaction: a refused write still used the key. */
export async function recordIntegrationKeyUse(
  db: Db,
  caller: IntegrationCaller,
  now: Date,
): Promise<void> {
  const last = caller.keyLastUsedAt?.getTime() ?? 0;
  if (now.getTime() - last < LAST_USED_INTERVAL_MS) return;
  await db.integrationKey.update({ where: { id: caller.keyId }, data: { lastUsedAt: now } });
}
