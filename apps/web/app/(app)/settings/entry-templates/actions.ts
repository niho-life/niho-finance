"use server";

import { getPrismaClient, updateEntryTemplate } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function updateTemplateAction(
  id: string,
  change: ({ name: string } | { isActive: false }) & { updatedAt: string },
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () =>
    updateEntryTemplate(getPrismaClient(), parseId(id), change, { actor: await actor() }),
  );
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
