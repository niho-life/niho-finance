import { INVOICE_DOC_TYPES } from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import type { ActorOptions } from "./journal";
import { INVOICE_TEXT_MAX } from "./schemas/invoicing";
import { optionalText } from "./schemas/fields";
import { requireCompanyRow } from "./settings-read";
import { lockSettings, runInTransaction } from "./transaction";

export const documentPresetTypes = [...INVOICE_DOC_TYPES, "receipt"] as const;
export type DocumentPresetType = (typeof documentPresetTypes)[number];

const presetSchema = z.object({
  note: optionalText("既定の備考", INVOICE_TEXT_MAX.note),
  subject: optionalText("メールの件名", 200),
  text: optionalText("メールの本文", 5000),
});

export type DocumentPreset = z.output<typeof presetSchema>;
type DocumentPresets = Partial<Record<DocumentPresetType, DocumentPreset>>;

export function readDocumentPresets(value: unknown): DocumentPresets {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const presets: DocumentPresets = {};
  for (const type of documentPresetTypes) {
    const field = presetSchema.safeParse((value as Record<string, unknown>)[type]);
    if (field.success) presets[type] = field.data;
  }
  return presets;
}

export async function listDocumentPresets(db: Db) {
  const row = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { documentPresets: true },
  });
  return readDocumentPresets(row?.documentPresets);
}

export async function saveDocumentPreset(
  db: Db,
  type: DocumentPresetType,
  value: unknown,
  options: ActorOptions,
) {
  const patch = presetSchema.partial().parse(value);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const company = await requireCompanyRow(tx);
    const presets = readDocumentPresets(company.documentPresets);
    const data = { note: null, subject: null, text: null, ...presets[type], ...patch };
    await tx.company.update({
      where: { id: company.id },
      data: { documentPresets: toAuditJson({ ...presets, [type]: data }) },
    });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "company.update",
      entity: "company",
      entityId: company.id,
      before: { documentPreset: { type, ...presets[type] } },
      after: { documentPreset: { type, ...data } },
    });
  });
}
