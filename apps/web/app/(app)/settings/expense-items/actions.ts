"use server";

import { getPrismaClient, moveExpenseItem, saveExpenseItem } from "@niho-finance/db";
import { parseTenths } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

export async function saveExpenseItemAction(form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    const values = Object.fromEntries(form);
    await saveExpenseItem(
      getPrismaClient(),
      {
        ...values,
        id: values.id || undefined,
        bookOnlyReason: values.bookOnlyReason || null,
        unitPriceTenths:
          values.calculation === "distance"
            ? Number(parseTenths(z.string().parse(values.unitPrice)))
            : null,
        isActive: values.isActive === "on",
        transportDefault: values.transportDefault === "on",
      },
      await actor(),
    );
    return null;
  });
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function moveExpenseItemAction(id: string, direction: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  const result = await attempt(async () => {
    await moveExpenseItem(
      getPrismaClient(),
      parseId(id),
      z.enum(["up", "down"]).parse(direction),
      await actor(),
    );
    return null;
  });
  if (result.ok) revalidatePath("/settings/expense-items");
  return result;
}
