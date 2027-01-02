"use server";

import {
  getPrismaClient,
  todayInJapan,
  saveContract,
  decideContract,
  removeContract,
  restoreContract,
  type ContractDecision,
  type ContractInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import type { ActionResult } from "@/lib/action-types";

export async function saveContractAction(
  id: string | null,
  revision: number | undefined,
  form: FormData,
): Promise<ActionResult<{ id: string; revision: number }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const result = await saveContract(
      getPrismaClient(),
      id === null ? null : parseId(id),
      formValues(form) as ContractInput,
      await selfServiceIdentity(),
      {
        expectedRevision: revision,
        documentIds: form.getAll("documentId").map(parseId),
        today: todayInJapan(),
      },
    );
    revalidatePath("/", "layout");
    return result;
  });
}

export async function decideContractAction(
  id: string,
  revision: number,
  decision: ContractDecision,
): Promise<ActionResult<void>> {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  return attempt(async () => {
    await decideContract(
      getPrismaClient(),
      parseId(id),
      decision,
      await selfServiceIdentity(),
      revision,
      todayInJapan(),
    );
    revalidatePath("/", "layout");
  });
}

export async function removeContractAction(
  id: string,
  revision: number,
): Promise<ActionResult<void>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return deletion(removeContract, id, revision);
}

export async function restoreContractAction(
  id: string,
  revision: number,
): Promise<ActionResult<void>> {
  const denied = await authorizeAction("owner");
  if (denied) return denied;
  return deletion(restoreContract, id, revision);
}

async function deletion(change: typeof removeContract, id: string, revision: number) {
  return attempt(async () => {
    await change(getPrismaClient(), parseId(id), await selfServiceIdentity(), revision);
    revalidatePath("/", "layout");
  });
}
