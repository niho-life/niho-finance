"use server";
import {
  getPrismaClient,
  saveAiSettings,
  revokeAiConnection,
  SettingsError,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { attempt } from "@/lib/action-result";

export async function saveAiSettingsAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    const areas = form.getAll("areas"),
      userIds = form.getAll("userIds");
    if (!areas.every((v) => typeof v === "string") || !userIds.every((v) => typeof v === "string"))
      throw new SettingsError("選び直してください");
    await saveAiSettings(getPrismaClient(), await selfServiceIdentity("ai"), {
      areas,
      userIds,
      customersConfirmed: form.get("customersConfirmed") === "on",
    });
    revalidatePath("/settings/ai");
  });
}
export async function revokeAiConnectionAction(id: string) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    await revokeAiConnection(getPrismaClient(), await selfServiceIdentity("ai"), id);
    revalidatePath("/settings/ai");
  });
}
