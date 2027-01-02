"use server";

import {
  getPrismaClient,
  importInvoiceItemsCsv,
  previewInvoiceItemsCsv,
  previousInvoiceItems,
  registerPreviousInvoiceItems,
  saveInvoiceItem,
} from "@niho-finance/db";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { attempt, formValues, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";
import { readCsvFile } from "../../../sales/csv/file";

async function change(fn: (user: string) => Promise<unknown>) {
  return attempt(async () => {
    await fn(await actor());
    revalidatePath("/invoices/settings/items");
    return null;
  });
}

export async function saveItemAction(form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return change(async (user) => {
    const { id, pricesIncludeTax, ...values } = formValues(form);
    await saveInvoiceItem(
      getPrismaClient(),
      { ...values, pricesIncludeTax: pricesIncludeTax === "true" },
      user,
      id ? parseId(id) : undefined,
    );
  });
}

export async function toggleItemAction(id: string, isActive: boolean) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return change((user) => saveInvoiceItem(getPrismaClient(), { isActive }, user, parseId(id)));
}

export async function previousItemsAction() {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(() => previousInvoiceItems(getPrismaClient()));
}

export async function registerItemsAction(form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return change((user) =>
    registerPreviousInvoiceItems(
      getPrismaClient(),
      z.array(z.string()).max(50).parse(form.getAll("name")),
      user,
    ),
  );
}

export async function previewItemsAction(form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () =>
    previewInvoiceItemsCsv(getPrismaClient(), (await readCsvFile(form)).bytes),
  );
}

export async function importItemsAction(form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return change(async (user) =>
    importInvoiceItemsCsv(
      getPrismaClient(),
      (await readCsvFile(form)).bytes,
      z.string().parse(form.get("token")),
      user,
    ),
  );
}
