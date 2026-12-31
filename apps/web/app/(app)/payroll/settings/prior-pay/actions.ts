"use server";

import {
  getPrismaClient,
  previewPriorPay,
  priorPayTemplate,
  savePriorPay,
  deletePriorPay,
  type PriorSource,
  SettingsError,
} from "@niho-finance/db";
import { priorFields } from "@niho-finance/payroll";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorizeAction } from "@/lib/authz";
import { actor } from "@/lib/actor";
import { attemptPayroll } from "../../_lib/errors";

const edit = z.object({
  id: z.string().min(1),
  version: z.number().int().positive(),
  reason: z.string().max(500),
});
const manual = z.object({
  employeeId: z.string().min(1),
  cells: z.partialRecord(z.enum(priorFields), z.string().max(500)),
  edit: edit.optional(),
});
const mapping = z.object({
  fields: z.record(z.enum(priorFields), z.array(z.string()).max(200)),
  ignored: z.array(z.string()),
  timeFormat: z.null(),
  socialTotalIncludesEmployment: z.boolean().optional(),
});

async function input(form: FormData, options: unknown): Promise<PriorSource> {
  if (form.has("manual")) return manual.parse(options);
  const selected = mapping.optional().parse(options);
  const file = form.get("file");
  const paste = form.get("paste");
  if (file instanceof File && file.size > 0 && file.size <= 300000)
    return { csv: new Uint8Array(await file.arrayBuffer()), mapping: selected };
  if (typeof paste === "string" && paste.trim() && paste.length <= 300000)
    return { paste, mapping: selected };
  throw new SettingsError("300 KB 以下の CSV または表を選んでください");
}

export async function priorTemplateAction() {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attemptPayroll(() => priorPayTemplate(getPrismaClient()));
}

export async function previewPriorAction(form: FormData, options: unknown) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attemptPayroll(async () => previewPriorPay(getPrismaClient(), await input(form, options)));
}

export async function savePriorAction(form: FormData, options: unknown, version: string) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attemptPayroll(async () => {
    const result = await savePriorPay(getPrismaClient(), await input(form, options), version, {
      actor: await actor(),
    });
    revalidatePath("/payroll", "layout");
    return result;
  });
}

export async function deletePriorAction(options: unknown) {
  const denied = await authorizeAction("payroll");
  if (denied) return denied;
  return attemptPayroll(async () => {
    const result = await deletePriorPay(getPrismaClient(), edit.parse(options), {
      actor: await actor(),
    });
    revalidatePath("/payroll", "layout");
    return result;
  });
}
