"use server";

import {
  DOCUMENT_CSV_MAX_BYTES,
  getPrismaClient,
  importDocumentCsv,
  previewDocumentCsv,
  SettingsError,
} from "@niho-finance/db";
import { INVOICE_DOC_TYPES } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

async function csvInput(type: unknown, form: FormData) {
  const docType = z.enum(INVOICE_DOC_TYPES).parse(type);
  const file = form.get("file");
  if (!(file instanceof File) || file.size > DOCUMENT_CSV_MAX_BYTES || !/\.csv$/i.test(file.name)) {
    throw new SettingsError("512 KB 以下の CSV を選んでください");
  }
  return {
    docType,
    bytes: new Uint8Array(await file.arrayBuffer()),
    filename: file.name.slice(-200),
  };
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
