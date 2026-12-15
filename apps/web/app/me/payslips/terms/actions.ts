"use server";

import { getPrismaClient, setOwnLaborNoticeConsent } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";

export async function setNoticeConsentAction(consent: boolean) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  return attempt(async () => {
    await setOwnLaborNoticeConsent(getPrismaClient(), user.id, consent === true, user.email);
    revalidatePath("/me/payslips/terms");
    return null;
  });
}
