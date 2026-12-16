"use server";

import { getPrismaClient, requestOwnProfileChange, SettingsError } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";

export async function requestProfileChangeAction(form: FormData) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    if (!user.employeeId) throw new SettingsError("従業員の登録を経理に確認してください");
    await requestOwnProfileChange(
      getPrismaClient(),
      user.employeeId,
      Object.fromEntries(form),
      user.email,
    );
    revalidatePath("/me/profile");
  });
}
