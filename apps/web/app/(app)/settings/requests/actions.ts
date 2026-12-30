"use server";

import { getPrismaClient, savePreapprovalThreshold } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function saveRequestSettingsAction(threshold: string) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    await savePreapprovalThreshold(getPrismaClient(), threshold, { actor: await actor() });
    revalidatePath("/", "layout");
    return null;
  });
}
