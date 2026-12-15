"use server";

import { getPrismaClient, issueLaborNotice } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function issueNoticeAction(employeeId: string, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const result = await issueLaborNotice(
      getPrismaClient(),
      parseId(employeeId),
      formValues(form),
      await actor(),
    );
    revalidatePath("/", "layout");
    return result;
  });
}
