"use server";
import { authorizeAction, currentUser } from "@/lib/authz";
import { manifest } from "@/.own/runtime";
import { retryWebhook, getPrismaClient } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
export async function retryOwn() {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  if (!manifest) return { error: "会社専用の部分がありません" };
  try {
    await retryWebhook(getPrismaClient(), "own", (await currentUser()).email);
    revalidatePath("/settings/own");
  } catch {
    return { error: "やり直せませんでした" };
  }
  return { error: "" };
}
