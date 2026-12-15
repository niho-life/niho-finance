"use server";

import { getPrismaClient, setPayrollDeliveryConsent } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attemptPayroll } from "@/app/(app)/payroll/_lib/errors";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";

export async function setConsentAction(consent: boolean) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  if (!user.employeeId) {
    return { ok: false as const, error: "経理に給与の登録を確認してください", fieldErrors: {} };
  }
  const result = await attemptPayroll(async () => {
    await setPayrollDeliveryConsent(getPrismaClient(), user.employeeId!, consent, {
      actor: user.email,
    });
    return null;
  });
  if (result.ok) revalidatePath("/me/payslips", "layout");
  return result;
}
