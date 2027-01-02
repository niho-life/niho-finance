"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { decodeCsvBytes, detectDelimiter, parseCsvTable } from "@niho-finance/ledger";
import {
  importCustomers,
  previewCustomerImport,
  previewUndoCustomerImport,
  undoCustomerImport,
  SettingsError,
  importFields,
  type ImportChoice,
} from "@niho-finance/db";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { attempt, parseId } from "@/lib/action-result";
import { db, loadCompanyFeatures } from "@/lib/data";

async function read(form: FormData) {
  const file = form.get("file");
  if (!(file instanceof File) || file.size > 10 * 1024 * 1024)
    throw new SettingsError("表は 10 MB までです");
  const { text } = decodeCsvBytes(new Uint8Array(await file.arrayBuffer()));
  if (text.includes("\0")) throw new SettingsError("表を読み取れません");
  const table = parseCsvTable(text, detectDelimiter(text));
  const raw = form.get("settings");
  if (typeof raw !== "string") throw new SettingsError("列の対応を確認してください");
  const settings = z
    .object({
      mapping: z.array(z.enum(["", ...Object.values(importFields).flat()])).optional(),
      assigneeId: z.string().optional(),
      source: z.string().optional(),
      fileName: z.string().nullable(),
    })
    .parse(JSON.parse(raw));
  return { ...settings, table };
}
async function enabled() {
  if (!(await loadCompanyFeatures()).customers)
    throw new SettingsError("顧客・案件をオンにしてください");
  return db();
}
export async function previewImportAction(form: FormData) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return attempt(async () => previewCustomerImport(await enabled(), await read(form)));
}
export async function importAction(
  form: FormData,
  token: string,
  choices: Record<number, ImportChoice>,
) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  const result = await attempt(async () =>
    importCustomers(
      await db(),
      { ...(await read(form)), token, choices },
      { actor: (await selfServiceIdentity()).email },
    ),
  );
  if (result.ok) revalidatePath("/customers", "layout");
  return result;
}
export async function previewUndoAction(id: string) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  return attempt(async () => previewUndoCustomerImport(await enabled(), parseId(id)));
}
export async function undoAction(id: string) {
  const denied = await authorizeAction("customers");
  if (denied) return denied;
  const result = await attempt(async () =>
    undoCustomerImport(await db(), parseId(id), { actor: (await selfServiceIdentity()).email }),
  );
  if (result.ok) revalidatePath("/customers", "layout");
  return result;
}
