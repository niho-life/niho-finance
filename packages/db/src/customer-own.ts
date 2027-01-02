// Requires features: customers
import { SettingsError } from "./errors";
import type { Db } from "./audit";
import type { Tx } from "./transaction";
export type OwnFields = readonly { key: string; label: string }[];
type Values = Record<string, string | boolean>;
export async function customerValues(db: Db, target: "customer" | "deal", ids: string[]) {
  const rows = await db.ownValue.findMany({ where: { target, targetId: { in: ids } } });
  return new Map(rows.map((r) => [r.targetId, r.values as Values]));
}
export async function compareOwn(db: Db, a: string, b: string, fields: OwnFields) {
  const values = await customerValues(db, "customer", [a, b]);
  const left = values.get(a) ?? {},
    right = values.get(b) ?? {};
  const rows = fields.map(({ key, label }) => {
    const x = left[key],
      y = right[key];
    return {
      key: "own." + key,
      label,
      left: x,
      right: y,
      status: x === y ? "同じ" : x === undefined || y === undefined ? "片方だけ" : "食い違う",
    };
  });
  return { rows, left, right };
}
async function save(tx: Tx, id: string, values: Values) {
  const where = { target_targetId: { target: "customer", targetId: id } };
  await tx.ownValue.upsert({
    where,
    create: { target: "customer", targetId: id, values },
    update: { values },
  });
}
export async function mergeOwn(
  tx: Tx,
  into: string,
  a: string,
  b: string,
  fields: OwnFields,
  choices: Partial<Record<string, "a" | "b">>,
) {
  const { left, right } = await compareOwn(tx, a, b, fields);
  const before = into === a ? left : right;
  const after = { ...(into === a ? right : left), ...before };
  for (const { key } of fields) {
    if (left[key] === undefined || right[key] === undefined || left[key] === right[key]) continue;
    const choice = choices["own." + key];
    if (choice !== "a" && choice !== "b") throw new SettingsError("追加の項目を選んでください");
    after[key] = (choice === "a" ? left : right)[key]!;
  }
  const changes: Record<string, { before: string | boolean | null; after: string | boolean }> = {};
  for (const [key, value] of Object.entries(after)) {
    if (before[key] !== value) changes[key] = { before: before[key] ?? null, after: value };
  }
  if (Object.keys(changes).length) await save(tx, into, after);
  return changes;
}
export async function undoOwn(
  tx: Tx,
  id: string,
  changes: Awaited<ReturnType<typeof mergeOwn>> | undefined,
) {
  if (!changes || !Object.keys(changes).length) return;
  const values = (await customerValues(tx, "customer", [id])).get(id) ?? {};
  for (const [key, change] of Object.entries(changes)) {
    if (values[key] !== change.after) continue;
    if (change.before === null) delete values[key];
    else values[key] = change.before;
  }
  await save(tx, id, values);
}
