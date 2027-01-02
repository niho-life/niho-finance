"use server";
import { authorizeAction, currentUser } from "@/lib/authz";
import { release, enableOwn, approvedRelease, refreshApproval } from "@/lib/own/declaration";
import { approveOwn } from "@/lib/own/approval";
import { retryWebhook, getPrismaClient } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
export async function retryOwn() {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const manifest = approvedRelease()?.manifest;
  if (!manifest) return { error: "会社専用の部分がありません" };
  try {
    await retryWebhook(getPrismaClient(), "own", (await currentUser()).email);
    revalidatePath("/settings/own");
  } catch {
    return { error: "やり直せませんでした" };
  }
  return { error: "" };
}

export async function approveOwnAction(hash: string, digest: string) {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  const db = getPrismaClient();
  const actor = (await currentUser()).email;
  await refreshApproval();
  const ok = release()?.hash === hash && (await approveOwn(db, hash, digest, actor));
  if (ok) enableOwn(hash);
  revalidatePath("/", "layout");
  return ok
    ? { ok: true, error: "" }
    : { error: "承認内容が変わりました。新しい内容を確認してください" };
}
