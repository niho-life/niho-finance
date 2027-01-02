"use server";
import { write, prisma, by } from "./write";

import { cancelIncomingDeposit, reconcileIncomingDeposit } from "@niho-finance/db";
import { parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { authorizeAction } from "@/lib/authz";

export async function reconcileDepositAction(
  id: string,
  values: unknown,
): Promise<ActionResult<{ groupId: string; remembered: string | null }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => reconcileIncomingDeposit(prisma(), parseId(id), values, await by()),
    ({ groupId, remembered }) => ({ groupId, remembered }),
  );
}

export async function cancelDepositAction(id: string, values: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => cancelIncomingDeposit(prisma(), parseId(id), values, await by()),
    () => null,
  );
}
