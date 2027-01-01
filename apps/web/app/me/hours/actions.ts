"use server";
import { saveWorkHours } from "@niho-finance/db";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { attempt } from "@/lib/action-result";
import { db } from "@/lib/data";
import { revalidatePath } from "next/cache";

export async function hoursAction(input: unknown) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const result = await attempt(async () =>
    saveWorkHours(await db(), input, { actor: (await selfServiceIdentity()).email }),
  );
  if (result.ok) {
    revalidatePath("/me/hours");
    revalidatePath("/customers", "layout");
    revalidatePath("/actions");
  }
  return result;
}
