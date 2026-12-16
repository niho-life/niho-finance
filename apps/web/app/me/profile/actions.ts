"use server";

import {
  getPrismaClient,
  requestOwnProfileChange,
  SettingsError,
  withdrawOwnProfileChange,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { findProfileBanks } from "./bank-search";

export async function searchProfileBankAction(query: string, bankCode?: string) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(() => Promise.resolve(findProfileBanks(query, bankCode)));
}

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

export async function withdrawProfileChangeAction(id: string) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    if (!user.employeeId) throw new SettingsError("従業員の登録を経理に確認してください");
    await withdrawOwnProfileChange(getPrismaClient(), parseId(id), user.employeeId, user.email);
    revalidatePath("/me/profile");
  });
}
