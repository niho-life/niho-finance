"use server";

import {
  getPrismaClient,
  isCompanyFeatureKey,
  setCompanyFeature,
  SettingsError,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function setCompanyFeatureAction(key: string, enabled: boolean) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    if (!isCompanyFeatureKey(key)) throw new SettingsError("機能が見つかりません");
    await setCompanyFeature(getPrismaClient(), key, enabled, { actor: await actor() });
    revalidatePath("/", "layout");
    return null;
  });
}
