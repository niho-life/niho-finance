"use server";

import { getPrismaClient, importDocumentCsv, previewDocumentCsv } from "@niho-finance/db";
import { INVOICE_DOC_TYPES } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { readCsvFile } from "./file";
import { z } from "zod";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

async function csvInput(type: unknown, form: FormData) {
  const docType = z.enum(INVOICE_DOC_TYPES).parse(type);
  return { docType, ...(await readCsvFile(form)) };
}

export async function previewDocumentCsvAction(type: unknown, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const { docType, bytes } = await csvInput(type, form);
    return previewDocumentCsv(getPrismaClient(), docType, bytes);
  });
}

export async function importDocumentCsvAction(type: unknown, form: FormData) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const { docType, bytes, filename } = await csvInput(type, form);
    const token = z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .parse(form.get("token"));
    const operationId = z.uuid().parse(form.get("operationId"));
    const result = await importDocumentCsv(
      getPrismaClient(),
      docType,
      bytes,
      { filename, token, operationId },
      { actor: await actor() },
    );
    revalidatePath("/sales");
    revalidatePath("/expenses");
    return result;
  });
}
