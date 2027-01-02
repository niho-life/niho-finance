"use server";
import { revalidatePath } from "next/cache";
import {
  saveDealOrder,
  linkCustomerPartner,
  searchDealTargets,
  saveDealItem,
  saveDealPlan,
  saveDealEdit,
  deleteDealRecord,
  attachDealTargets,
  detachDealTarget,
  divideDealTarget,
  type Db,
} from "@niho-finance/db";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { attempt, formValues, parseId } from "@/lib/action-result";

async function write(
  form: FormData,
  run: (
    db: Db,
    id: string,
    fields: Record<string, string>,
    options: { actor: string },
  ) => Promise<unknown>,
) {
  const result = await attempt(async () => {
    const user = await selfServiceIdentity();
    const fields = formValues(form);
    await run(await db(), parseId(fields.dealId), fields, { actor: user.email });
    return null;
  });
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function orderAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  const result = await attempt(async () => {
    const user = await selfServiceIdentity();
    const fields = formValues(form);
    const row = await saveDealOrder(
      await db(),
      parseId(fields.dealId),
      { ...fields, ...(fields.lines && { lines: JSON.parse(fields.lines) as unknown }) },
      { actor: user.email },
    );
    return row.id;
  });
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
export async function itemAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  return write(form, saveDealItem);
}
export async function editAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  return write(form, saveDealEdit);
}
export async function planAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  return write(form, saveDealPlan);
}
export async function deleteRecordAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  return write(form, deleteDealRecord);
}
export async function attachAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  return write(form, (db, id, fields, options) =>
    attachDealTargets(
      db,
      id,
      form.getAll("target").map((value) => {
        const key = parseId(value);
        return { id: key, kind: fields["kind:" + key], purchaseOrderId: fields["purchase:" + key] };
      }),
      options,
    ),
  );
}
export async function detachAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  return write(form, (db, id, fields, options) =>
    detachDealTarget(db, id, parseId(fields.id), options),
  );
}
export async function divideAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  return write(form, divideDealTarget);
}

export async function searchDealTargetsAction(
  dealId: string,
  filter: Parameters<typeof searchDealTargets>[2],
) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  return attempt(async () => searchDealTargets(await db(), parseId(dealId), filter));
}

export async function linkPartnerAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  if (!(await loadCompanyFeatures()).invoicing)
    return { ok: false as const, error: "請求をオンにしてください", fieldErrors: {} };
  return write(form, (db, id, fields, options) =>
    linkCustomerPartner(db, id, parseId(fields.partnerId), options),
  );
}

export async function customerPartnerAction(form: FormData) {
  const denied = await authorizeAction("dealProfit");
  if (denied) return denied;
  const enabled = await loadCompanyFeatures();
  if (!enabled.invoicing || !enabled.dealProfit)
    return { ok: false as const, error: "請求をオンにしてください", fieldErrors: {} };
  const result = await attempt(async () => {
    const user = await selfServiceIdentity();
    const fields = formValues(form);
    await linkCustomerPartner(
      await db(),
      { customerId: parseId(fields.id), expectedRevision: Number(fields.expectedRevision) },
      fields.unlink === "true" ? null : parseId(fields.partnerId),
      { actor: user.email },
    );
    return null;
  });
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
