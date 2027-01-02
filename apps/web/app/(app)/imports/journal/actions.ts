"use server";
import { requireBooks } from "@/lib/books-guard";
import {
  getPrismaClient,
  journalFileLastDate,
  MAX_CSV_FILE_BYTES,
  previewJournalImport,
  registerJournalImport,
  SettingsError,
  voidJournalImport,
  type JournalImportInput,
} from "@niho-finance/db";
import {
  ACCOUNT_GROUPS,
  ACCOUNT_KINDS,
  isCalendarDate,
  isTaxCategoryCode,
  type TaxCategoryCode,
} from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, parseId } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

const pair = z.tuple([z.string(), z.string()]);
const source = z.object({ account: z.string(), subAccount: z.string().nullish() });
const columns = z
  .object({
    account: z.number().int(),
    subAccount: z.number().int(),
    opening: z.number().int(),
    debit: z.number().int(),
    credit: z.number().int(),
    closing: z.number().int(),
    rowType: z.number().int(),
  })
  .partial();
const schema = z.object({
  throughDate: z.custom<JournalImportInput["throughDate"]>(isCalendarDate),
  accounts: z.array(source.extend({ accountId: z.string(), subAccountId: z.string().nullish() })),
  departments: z.array(pair),
  partners: z.array(pair),
  taxes: z.array(z.tuple([z.string(), z.custom<TaxCategoryCode>(isTaxCategoryCode)])),
  createAccounts: z.array(
    z.object({
      account: z.string(),
      code: z.string(),
      kind: z.enum(ACCOUNT_KINDS),
      group: z.enum(ACCOUNT_GROUPS),
    }),
  ),
  createSubAccounts: z.array(source.extend({ accountId: z.string().optional() })),
  createPartners: z.array(z.string()),
  trialBalances: z.array(
    z.object({ columns: columns.optional(), excludedRows: z.array(z.number().int().positive()) }),
  ),
  differenceReason: z.string().trim().max(1000),
  basis: z.string().optional(),
});
async function input(data: FormData) {
  const options = data.get("options");
  if (typeof options !== "string") throw new SettingsError("照合の内容を確認してください");
  const values = schema.parse(JSON.parse(options));
  const files = [data.get("file"), ...data.getAll("trialBalances")];
  if (files.some((f) => !(f instanceof File) || !f.size))
    throw new SettingsError("ファイルを選んでください");
  const selected = files as File[];
  if (selected.reduce((sum, file) => sum + file.size, 0) > MAX_CSV_FILE_BYTES)
    throw new SettingsError("ファイルの合計は 10 MB までです");
  const [file, ...balances] = await Promise.all(
    selected.map(async (f) => ({ fileName: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
  );
  return {
    file: file!,
    throughDate: values.throughDate,
    basis: values.basis ?? "",
    differenceReason: values.differenceReason,
    mapping: {
      accounts: values.accounts,
      departments: new Map(values.departments),
      partners: new Map(values.partners),
      taxes: new Map(values.taxes),
    },
    createAccounts: values.createAccounts,
    createSubAccounts: values.createSubAccounts,
    createPartners: values.createPartners,
    trialBalances: balances.map((f, i) => ({ ...f, ...values.trialBalances[i] })),
  };
}
/** The date the 切替日 field starts with once the file is chosen (12 §1.1.1). */
export async function journalFileLastDateAction(data: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    const file = data.get("file");
    if (!(file instanceof File) || file.size > MAX_CSV_FILE_BYTES) return null;
    return journalFileLastDate(new Uint8Array(await file.arrayBuffer()));
  });
}
export async function previewJournalImportAction(data: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => previewJournalImport(getPrismaClient(), await input(data)));
}
export async function registerJournalImportAction(data: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    await registerJournalImport(getPrismaClient(), await input(data), { actor: await actor() });
    revalidatePath("/", "layout");
  });
}
export async function voidJournalImportAction(id: string, reason: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    await voidJournalImport(
      getPrismaClient(),
      { id: parseId(id), reason },
      { actor: await actor() },
    );
    revalidatePath("/", "layout");
  });
}
