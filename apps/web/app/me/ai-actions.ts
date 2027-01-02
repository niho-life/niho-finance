"use server";
import {
  AI_CLIENTS,
  aiResource,
  aiEnabled,
  getPrismaClient,
  revokeAiConnection,
  SettingsError,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { startAiCookie } from "@/lib/ai-cookie";

export async function startAiConnectionAction(name: string) {
  const denied = await authorizeAction("ai");
  if (denied) return denied;
  return attempt(async () => {
    const db = getPrismaClient(),
      user = await selfServiceIdentity("ai");
    const url = aiResource();
    if (
      !url ||
      !AI_CLIENTS.some((c) => c.name === name) ||
      !(await aiEnabled(db)) ||
      !(await db.user.findFirst({
        where: { id: user.id, isActive: true, aiAccess: true },
        select: { id: true },
      }))
    )
      throw new SettingsError("AI との連携を利用できません");
    await startAiCookie(name);
    return { url };
  });
}

export async function revokeAiConnectionAction(id: string) {
  const denied = await authorizeAction("ai");
  if (denied) return denied;
  return attempt(async () => {
    await revokeAiConnection(getPrismaClient(), await selfServiceIdentity("ai"), id);
    revalidatePath("/me/profile");
  });
}
