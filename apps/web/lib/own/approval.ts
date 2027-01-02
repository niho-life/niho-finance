import { createHash } from "node:crypto";
import {
  appendAuditLog,
  canHandlePayroll,
  lockSettings,
  runInTransaction,
  syncOwnChanges,
  type Db,
} from "@niho-finance/db";
import { validateManifest, type Manifest } from "./contract";
import type { Access } from "./server";

export type Row = [
  kind: "api" | "page" | "card" | "change",
  name: string,
  access: Access | "change",
  permission: string,
];

export function approvalRows(manifest: Manifest): Row[] {
  const rows: Row[] = [];

  function add(kind: Row[0], name: string, access: Row[2], allow: string[]) {
    for (const permission of allow.length ? allow : [""]) {
      rows.push([kind, name, access, permission]);
      if (permission.startsWith("own:")) {
        for (const table of Object.keys(manifest.tables))
          rows.push([kind, name, access, permission + ":" + table]);
      }
      if (permission.startsWith("values:")) {
        const target = permission.split(":")[2] as keyof Manifest["items"];
        for (const item of manifest.items[target] ?? [])
          rows.push([kind, name, access, permission + ":" + item.key]);
      }
    }
  }
  for (const api of manifest.api)
    add("api", api.method + " " + api.path, api.access ?? "owner", api.allow);
  for (const page of manifest.pages) add("page", page.path, page.access ?? "owner", []);
  for (const card of manifest.cards) add("card", card.on, card.access ?? "owner", []);
  for (const [on, fields] of Object.entries(manifest.items)) {
    for (const field of fields) {
      rows.push(["card", on, "accountant", "values:write:" + on + ":" + field.key]);
      rows.push([
        "card",
        on,
        on === "entry" ? "viewer" : "accountant",
        "values:read:" + on + ":" + field.key,
      ]);
    }
  }
  for (const [name, change] of Object.entries(manifest.changes)) {
    if (change) add("change", name, change.payroll ? "payroll" : "change", change.allow);
  }
  return rows.sort((a, b) => {
    const left = JSON.stringify(a),
      right = JSON.stringify(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

const audiences: Record<Row[2], string[]> = {
  owner: ["owner"],
  payroll: ["owner", "payroll"],
  accountant: ["owner", "payroll", "accountant"],
  viewer: ["owner", "payroll", "accountant", "viewer"],
  employee: ["owner", "payroll", "accountant", "employee"],
  change: ["change"],
};
export function additions(rows: Row[], previous: Row[] | null) {
  const seen = new Set<string>();
  for (const [kind, name, access, permission] of previous ?? [])
    for (const person of audiences[access])
      seen.add(JSON.stringify([kind, name, person, permission]));
  return rows.filter(([kind, name, access, permission]) =>
    audiences[access].some((person) => !seen.has(JSON.stringify([kind, name, person, permission]))),
  );
}

export function review(manifest: Manifest, previous: Row[] | null, pastPayroll: boolean) {
  const rows = approvalRows(manifest);
  const added = additions(rows, previous);
  const payroll = pastPayroll || rows.some((row) => row[2] === "payroll");
  const digest = createHash("sha256")
    .update(JSON.stringify({ rows, added, payroll }))
    .digest("hex");
  return { rows, added, payroll, digest, required: previous === null || added.length > 0 };
}

export async function pendingReview(db: Db, hash: string) {
  const current = await db.ownRelease.findFirst({
    where: { hash, active: true },
    select: { manifest: true, approvedAt: true },
  });
  if (!current || current.approvedAt) return null;
  const previous = await db.ownRelease.findFirst({
    where: { approvedAt: { not: null } },
    orderBy: [{ approvedAt: "desc" }, { hash: "desc" }],
    select: { approvedRows: true },
  });
  const pastPayroll = !!(await db.ownRelease.findFirst({
    where: { payroll: true },
    select: { hash: true },
  }));
  const { manifest } = validateManifest(current.manifest, pastPayroll);
  return {
    ...review(manifest, (previous?.approvedRows as Row[] | null) ?? null, pastPayroll),
    changes: manifest.changes,
  };
}

export async function approveOwn(db: Db, hash: string, digest: string, actor: string) {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('own.migration'))::text`;
    await lockSettings(tx, "users");
    const user = await tx.user.findUnique({ where: { email: actor } });
    if (!user?.isActive || user.role !== "owner") return false;
    const pending = await pendingReview(tx, hash);
    if (!pending || pending.digest !== digest || (pending.payroll && !canHandlePayroll(user)))
      return false;
    const [time] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const approvedAt = time!.now;
    await tx.ownRelease.update({
      where: { hash },
      data: { approvedAt, approvedBy: actor, approvedRows: pending.rows },
    });
    await syncOwnChanges(tx, pending.changes, hash);
    await appendAuditLog(tx, {
      actor,
      action: "own.approve",
      entity: "own_release",
      entityId: hash,
      after: { rows: pending.rows, approvedAt },
    });
    return true;
  });
}
