"use server";

import { saveEmployeeBankAccount, getPrismaClient, SettingsError } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { loadCompanyFeatures } from "@/lib/data";
import { findProfileBanks } from "@/app/me/profile/bank-search";

export async function searchEmployeeBankAction(query: string, bankCode?: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(() => Promise.resolve(findProfileBanks(query, bankCode)));
}

export async function changeEmployeeBankAction(id: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const user = await selfServiceIdentity();
    const features = await loadCompanyFeatures();
    if (
      features.payroll ||
      !(features.payables || features.expenseRequests) ||
      (user.role !== "owner" && user.role !== "accountant")
    )
      throw new SettingsError("従業員の登録先を確認してください");
    const value = Object.fromEntries(form);
    if (value.kind !== "bank") throw new SettingsError("振込先を確認してください");
    await saveEmployeeBankAccount(getPrismaClient(), parseId(id), value, user.email);
    revalidatePath("/employees");
    revalidatePath("/me/profile");
  });
}
