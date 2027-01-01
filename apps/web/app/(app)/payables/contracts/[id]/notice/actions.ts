"use server";

import {
  decideServiceRenewal,
  getPrismaClient,
  recordContractNotice,
  setPartnerSpecifiedContractor,
  type ContractNoticeInput,
  type ServiceRenewalInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function saveNoticeAction(
  id: string,
  partnerId: string,
  operation: "subject" | "renewal" | "disclosure" | "notice" | "exempt",
  form: FormData,
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const values = Object.fromEntries(form) as Record<string, string>;
    const db = getPrismaClient();
    const by = await actor();
    if (operation === "subject") {
      await setPartnerSpecifiedContractor(
        db,
        parseId(partnerId),
        values.subject === "yes" ? true : values.subject === "no" ? false : null,
        by,
      );
    } else if (operation === "renewal") {
      await decideServiceRenewal(db, parseId(id), values as ServiceRenewalInput, by);
    } else {
      await recordContractNotice(
        db,
        parseId(id),
        { ...values, kind: operation } as ContractNoticeInput,
        by,
      );
    }
    revalidatePath("/actions");
    revalidatePath(`/payables/contracts/${id}/notice`);
  });
}
