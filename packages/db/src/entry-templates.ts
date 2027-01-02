import { resolveEntryTemplate } from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import {
  getJournalEntryDetail,
  isInventoryEntry,
  isMonthlyAdjustmentEntry,
  type EntryFormOptions,
} from "./entries";
import { entryTemplateBodySchema, parseEntryTemplateBody } from "./entry-template-body";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import type { ActorOptions } from "./journal";
import type { PayrollVisibility } from "./payroll-privacy";
import { requiredText } from "./schema-fields";
import { runInTransaction, type Tx } from "./transaction";

const name = requiredText("名前", 60);

export async function listEntryTemplates(db: Db) {
  const rows = await db.entryTemplate.findMany({
    where: { isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, body: true, updatedAt: true },
  });
  return rows.map((row) => ({ ...row, body: parseEntryTemplateBody(row.body) }));
}

export async function countActiveEntryTemplates(db: Db) {
  return db.entryTemplate.count({ where: { isActive: true } });
}

export async function loadEntryTemplates(db: Db, options: EntryFormOptions) {
  return (await listEntryTemplates(db)).flatMap((row) =>
    row.body ? [{ id: row.id, name: row.name, body: resolveEntryTemplate(row.body, options) }] : [],
  );
}
export type UsableEntryTemplate = Awaited<ReturnType<typeof loadEntryTemplates>>[number];

async function write(db: Db, run: (tx: Tx) => Promise<string>) {
  try {
    return await runInTransaction(db, run);
  } catch (error) {
    if (isUniqueViolation(error))
      throw new SettingsError("この名前は使用中です", { field: "name" });
    throw error;
  }
}

export async function saveEntryTemplate(
  db: Db,
  entryId: string,
  input: unknown,
  options: ActorOptions,
  visibility: PayrollVisibility = {},
) {
  const data = z.object({ name, amounts: z.array(z.boolean()).min(2).max(20) }).parse(input);
  return write(db, async (tx) => {
    const entry = await getJournalEntryDetail(tx, entryId, visibility);
    if (
      !entry ||
      // Everyone who can record sees the templates; payroll entries need their own permission.
      entry.sourceKind === "payroll" ||
      !["normal", "adjusting", "transfer"].includes(entry.kind) ||
      isInventoryEntry(entry) ||
      isMonthlyAdjustmentEntry(entry) ||
      entry.lines.length !== data.amounts.length
    ) {
      throw new SettingsError("この取引はテンプレートに保存できません");
    }
    const body = entryTemplateBodySchema.parse({
      description: entry.description,
      accountingMethod: entry.fiscalYear.accountingMethod,
      entryDate: entry.entryDate,
      lines: entry.lines.map((line, index) => ({
        side: line.side,
        accountId: line.accountId,
        subAccountId: line.subAccountId,
        taxCategoryCode: line.taxCategoryCode,
        partnerId: line.partnerId,
        segmentId: line.segmentId,
        description: line.description,
        amount: data.amounts[index] ? line.amount.toString() : null,
        taxAmount: data.amounts[index] ? line.taxAmount.toString() : null,
      })),
    });
    const row = await tx.entryTemplate.create({ data: { id: newId(), name: data.name, body } });
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "entry_template.create",
      entity: "entry_template",
      entityId: row.id,
      after: row,
    });
    return row.id;
  });
}

export async function updateEntryTemplate(
  db: Db,
  templateId: string,
  input: unknown,
  options: ActorOptions,
) {
  const { updatedAt, ...data } = z
    .union([
      z.strictObject({ name, updatedAt: z.coerce.date() }),
      z.strictObject({ isActive: z.literal(false), updatedAt: z.coerce.date() }),
    ])
    .parse(input);
  return write(db, async (tx) => {
    const current = await tx.entryTemplate.findUnique({ where: { id: templateId } });
    if (!current?.isActive) throw new SettingsError("テンプレートが使えません");
    if ("name" in data && current.name === data.name) return templateId;
    const changed = await tx.entryTemplate.updateMany({
      where: { id: templateId, isActive: true, updatedAt },
      data,
    });
    if (!changed.count)
      throw new SettingsError("テンプレートが変更されました。画面を読み込み直してください");
    await appendAuditLog(tx, {
      actor: options.actor,
      action: "name" in data ? "entry_template.rename" : "entry_template.deactivate",
      entity: "entry_template",
      entityId: templateId,
      before: { name: current.name, isActive: true },
      after: data,
    });
    return templateId;
  });
}
