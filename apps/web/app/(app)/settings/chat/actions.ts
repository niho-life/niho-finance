"use server";

import { getPrismaClient, requestChatTest, stopChatNotifications } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function requestChatTestAction(form: FormData) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    await requestChatTest(getPrismaClient(), form, await actor());
    revalidatePath("/settings/chat");
    return null;
  });
}

export async function stopChatAction() {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return attempt(async () => {
    await stopChatNotifications(getPrismaClient(), await actor());
    revalidatePath("/", "layout");
    return null;
  });
}
