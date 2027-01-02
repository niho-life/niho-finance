"use server";
import { write, prisma, by, checkedInvoiceAction, type InvoiceActionResult } from "./write";

import {
  cancelIncomingDeposit,
  reconcileIncomingDeposit,
  reconciliationInput,
} from "@niho-finance/db";
import { revalidatePath } from "next/cache";
import { parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { authorizeAction } from "@/lib/authz";

export async function reconcileDepositAction(
  id: string,
  values: unknown,
): Promise<InvoiceActionResult<{ groupId: string; remembered: string | null }>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return checkedInvoiceAction(async (check) => {
    const statementId = parseId(id);
    const { allocations } = reconciliationInput.parse(values);
    const invoices = allocations.filter((row) => row.kind === "invoice").map((row) => row.id);
    const options = await by();
    if (invoices.length) await check(invoices, { ...options, walletTransactionId: statementId });
    const { groupId, remembered } = await reconcileIncomingDeposit(
      prisma(),
      statementId,
      values,
      options,
    );
    revalidatePath("/", "layout");
    return { groupId, remembered };
  });
}

export async function cancelDepositAction(id: string, values: unknown): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return write(
    async () => cancelIncomingDeposit(prisma(), parseId(id), values, await by()),
    () => null,
  );
}
