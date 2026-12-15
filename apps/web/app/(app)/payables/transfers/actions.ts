"use server";

import { createTransferBatch, getPrismaClient, type TransferBatchInput } from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function createTransferBatchAction(input: TransferBatchInput) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const id = await createTransferBatch(getPrismaClient(), input, await actor());
    revalidatePath("/", "layout");
    return id;
  });
}
