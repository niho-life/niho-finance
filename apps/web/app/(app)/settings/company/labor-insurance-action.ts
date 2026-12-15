"use server";

import { getPrismaClient, saveLaborInsuranceSettings } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function saveLaborInsuranceAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    await saveLaborInsuranceSettings(getPrismaClient(), formValues(form), await actor());
    revalidatePath("/", "layout");
    return null;
  });
}
