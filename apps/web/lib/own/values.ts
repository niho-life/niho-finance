import { ApiError } from "@niho-finance/api";
import {
  appendAuditLog,
  canHandlePayroll,
  roleAtLeast,
  ownTarget,
  runInTransaction,
  getCompanyFeatures,
  type Db,
} from "@niho-finance/db";
import type { OperationUser } from "@niho-finance/api";
import { ownApproval, release } from "./declaration";
import { valid, type Items, type Target, type Stored } from "./items";
const forbidden = () => new ApiError("insufficient_scope", "この操作を行う権限がありません");
const invalid = () => new ApiError("invalid_request", "追加の項目を確かめてください");
export async function ownValues(
  db: Db,
  items: Items,
  user: OperationUser,
  signal: AbortSignal,
  on: Target,
  id: string,
  patch?: unknown,
) {
  signal.throwIfAborted();
  const fields = Object.hasOwn(items, on) ? items[on] : undefined;
  if (!fields?.length || typeof id !== "string" || !id) throw invalid();
  const write = patch !== undefined;
  const editor = roleAtLeast(user.role, "accountant");
  if (user.payrollOnly || user.role === "employee" || (!editor && (write || on !== "entry")))
    throw forbidden();
  return runInTransaction(db, async (tx) => {
    signal.throwIfAborted();
    const features = await getCompanyFeatures(tx);
    if (
      (on === "invoice" && !features.invoicing) ||
      (on === "payable" && !features.payables) ||
      (on === "entry" && !features.books)
    )
      throw forbidden();
    signal.throwIfAborted();
    const active = await ownTarget(
      tx,
      on,
      id,
      canHandlePayroll(user) && (!user.change || user.payrollAccess === true),
      write,
    );
    if (active === undefined) throw new ApiError("not_found", "対象が見つかりません");
    if (write && !active) throw forbidden();
    const where = { target_targetId: { target: on, targetId: id } };
    signal.throwIfAborted();
    const stored = await tx.ownValue.findUnique({ where });
    const values = Object.assign(Object.create(null) as Stored, stored?.values);
    if (write) {
      if (
        !patch ||
        typeof patch !== "object" ||
        Array.isArray(patch) ||
        Object.keys(patch).some((key) => !fields.some((f) => f.key === key))
      )
        throw invalid();
      const before: Record<string, string | boolean | null> = {};
      const after: typeof before = {};
      for (const field of fields) {
        const { key } = field;
        const next = Object.hasOwn(patch, key)
          ? (patch as Record<string, unknown>)[key]
          : values[key];
        const value = next === "" || next === null ? undefined : next;
        if (value !== undefined && !valid(field, value)) throw invalid();
        if (value === values[key]) continue;
        before[key] = values[key] ?? null;
        after[key] = (value as string | boolean | undefined) ?? null;
        if (value === undefined) delete values[key];
        else values[key] = value as string | boolean;
      }
      if (Object.keys(after).length) {
        signal.throwIfAborted();
        await tx.ownValue.upsert({
          where,
          create: { target: on, targetId: id, values },
          update: { values },
        });
        await appendAuditLog(tx, {
          actor: user.email,
          entity: on === "entry" ? "journal_entry" : on,
          entityId: id,
          action: "own.values",
          before,
          after,
        });
        signal.throwIfAborted();
      }
    }
    return {
      editable: active && editor,
      values: Object.fromEntries(
        fields.filter((f) => Object.hasOwn(values, f.key)).map((f) => [f.key, values[f.key]]),
      ),
    };
  });
}

export async function saveOwnValues(
  db: Db,
  hash: string,
  user: OperationUser,
  on: Target,
  id: string,
  patch: unknown,
) {
  return runInTransaction(db, async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtext('own.migration'))::text`;
    const own = release();
    if (!own || own.hash !== hash || !(await ownApproval(tx, hash)))
      return { error: "新しい版に切り替わりました。画面を開き直してください" };
    const { values } = await ownValues(
      tx,
      own.manifest.items,
      user,
      AbortSignal.timeout(15000),
      on,
      id,
      patch,
    );
    return { values: values as Stored };
  });
}
