"use server";
import {
  estimateHourRate,
  saveWorkCategory,
  closingWarnings,
  runInTransaction,
  saveDealHoursForm,
  previewHourRate,
  saveHourRate,
  setHoursClosedThrough,
  type Db,
} from "@niho-finance/db";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { db } from "@/lib/data";
import { revalidatePath } from "next/cache";

async function write(run: (db: Db, options: { actor: string }) => Promise<unknown>) {
  const result = await attempt(async () => {
    await run(await db(), { actor: (await selfServiceIdentity()).email });
    return null;
  });
  if (result.ok) {
    revalidatePath("/customers", "layout");
    revalidatePath("/me/hours");
  }
  return result;
}
export async function categoryAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return write((db, options) =>
    saveWorkCategory(
      db,
      {
        id: form.get("id") || undefined,
        expectedRevision: Number(form.get("revision")),
        name: form.get("name"),
        position: Number(form.get("position")),
        isActive: form.get("active") === "yes",
      },
      options,
    ),
  );
}
export async function dealAction(form: FormData) {
  const denied = await authorizeAction("hours");
  if (denied) return denied;
  return write((db, options) =>
    runInTransaction(db, (tx) =>
      saveDealHoursForm(tx, parseId(form.get("dealId")), formValues(form), options),
    ),
  );
}
export async function closingWarningsAction(month: string) {
  const denied = await authorizeAction("hours");
  if (denied) return denied;
  return attempt(async () =>
    closingWarnings(await db(), month, { actor: (await selfServiceIdentity()).email }),
  );
}
export async function closeAction(input: {
  month: string | null;
  reason: string;
  expectedClosed: string | null;
}) {
  const denied = await authorizeAction("hours");
  if (denied) return denied;
  return write((db, options) => setHoursClosedThrough(db, input, options));
}
export async function estimateAction() {
  const denied = await authorizeAction("hourRate");
  if (denied) return denied;
  return attempt(async () =>
    estimateHourRate(await db(), { actor: (await selfServiceIdentity()).email }),
  );
}
export async function previewAction(input: unknown) {
  const denied = await authorizeAction("hourRate");
  if (denied) return denied;
  return attempt(async () =>
    previewHourRate(await db(), input, { actor: (await selfServiceIdentity()).email }),
  );
}
export async function rateAction(input: unknown, preview: { deals: number; difference: bigint }) {
  const denied = await authorizeAction("hourRate");
  if (denied) return denied;
  if (!preview)
    return { ok: false as const, error: "人件費の差額を確認してください", fieldErrors: {} };
  return write((db, options) => saveHourRate(db, input, options, preview));
}
