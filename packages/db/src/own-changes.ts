import { numberChanges, copyChanges, readScopes, webhookNames, type ChangeName } from "./changes";
import { OWN_INTEGRATION_ID as id } from "./integrations";
import { runInTransaction } from "./transaction";
import type { Db } from "./audit";

const entities = {
  partner: "partner",
  invoice: "invoice",
  entry: "journal_entry",
  payable: "payable",
  attendance: "attendance_closing",
  payroll: "payroll_run",
} as const;
export async function syncOwnChanges(
  db: Db,
  changes: Partial<Record<ChangeName, { payroll?: boolean }>>,
  hash: string | null,
) {
  const names = Object.keys(changes).sort() as ChangeName[];
  if (
    names.some(
      (name) =>
        !webhookNames.includes(name) || (name === "payroll.confirmed" && !changes[name]?.payroll),
    )
  )
    throw new Error("Invalid own changes");
  const scopes = new Set<string>();
  for (const name of names) {
    const key = name.split(".")[0] as keyof typeof entities;
    scopes.add(readScopes[entities[key]]);
    if (changes[name]?.payroll) {
      scopes.add("payroll:read");
      scopes.add("payroll:read:" + name);
    }
  }
  await runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('own.migration'))::text`;
    const current = await tx.ownRelease.findFirst({
      where: { active: true },
      select: { hash: true, approvedAt: true },
    });
    if ((current?.hash ?? null) !== hash) return;
    const pending = current && !current.approvedAt && process.env.NODE_ENV !== "development";
    const { latest } = await numberChanges(tx);
    const old = await tx.webhookEndpoint.findUnique({
      where: { integrationId: id },
      include: { integration: true },
    });
    if (pending && old?.enabled) {
      for (const name of old.names)
        if (!names.includes(name as ChangeName)) names.push(name as ChangeName);
      names.sort();
      for (const scope of old.integration.scopes) scopes.add(scope);
    }
    const enabled = names.length > 0;
    const settings = { names, enabled };
    const integration = { name: "会社専用の処理", isActive: enabled, scopes: [...scopes] };
    if (
      old?.enabled === enabled &&
      old.integration.isActive === enabled &&
      old.integration.name === integration.name &&
      JSON.stringify(old.names) === JSON.stringify(names) &&
      JSON.stringify(old.integration.scopes) === JSON.stringify(integration.scopes)
    )
      return;
    if (old?.enabled) await copyChanges(tx);
    await tx.integration.upsert({
      where: { id },
      create: { id, createdBy: id, ...integration },
      update: integration,
    });
    if (!old && !enabled) return;
    const start = { position: latest, startPosition: latest };
    await tx.webhookEndpoint.upsert({
      where: { integrationId: id },
      create: { integrationId: id, ...settings, ...start },
      update: { ...settings, ...(!old?.enabled ? start : {}) },
    });
    if (pending) return;
    await tx.webhookDelivery.updateMany({
      where: {
        endpointId: id,
        state: { in: ["waiting", "sending", "stopped"] },
        OR: [
          { name: { notIn: names } },
          { restricted: true, name: { notIn: names.filter((name) => changes[name]?.payroll) } },
        ],
      },
      data: { state: "stopped", token: null, result: "excluded" },
    });
  });
}

/** Once the company's part is removed, nothing runs its changes: stop collecting them. */
export async function stopOwnChanges(db: Db) {
  const endpoint = await db.webhookEndpoint.findUnique({
    where: { integrationId: id },
    select: { enabled: true },
  });
  if (endpoint?.enabled) await syncOwnChanges(db, {}, null);
}
