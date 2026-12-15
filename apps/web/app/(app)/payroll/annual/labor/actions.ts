"use server";

import { getPrismaClient, saveLaborRoster, saveWagePeriod } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function saveLaborRosterAction(id: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await saveLaborRoster(getPrismaClient(), parseId(id), formValues(form), await actor());
    revalidatePath("/payroll/annual/labor");
    return null;
  });
}

export async function saveWagePeriodAction(id: string, month: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await saveWagePeriod(getPrismaClient(), parseId(id), month, formValues(form), await actor());
    revalidatePath("/payroll/annual/labor");
    return null;
  });
}
