"use server";

import { getPrismaClient, savePreapprovalEnabled } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function saveRequestSettingsAction(enabled: boolean) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    await savePreapprovalEnabled(getPrismaClient(), enabled, await actor());
    revalidatePath("/", "layout");
    return null;
  });
}
