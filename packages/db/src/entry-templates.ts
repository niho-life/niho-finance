import { isTaxCategoryCode, SIDES } from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, type Db } from "./audit";
import { getJournalEntryDetail, isInventoryEntry, type EntryFormOptions } from "./entries";
import { isUniqueViolation, SettingsError } from "./errors";
import { newId } from "./ids";
import type { ActorOptions } from "./journal";
import type { PayrollVisibility } from "./payroll-privacy";
import { requiredText } from "./schema-fields";
import { runInTransaction, type Tx } from "./transaction";

const id = z.string().trim().min(1).max(64);
const maxYen = ((1n << 63n) - 1n).toString();
const name = requiredText("名前", 60);
const bodySchema = z
  .strictObject({
    description: z.string().trim().min(1).max(200),
    lines: z
      .array(
        z.strictObject({
          side: z.enum(SIDES),
          accountId: id,
          subAccountId: id.nullable(),
          taxCategoryCode: z.string().refine(isTaxCategoryCode),
          partnerId: id.nullable(),
          segmentId: id.nullable(),
          description: z.string().max(200).nullable(),
          amount: z
            .string()
            .regex(/^[1-9][0-9]{0,18}$/)
            .refine((value) => value.length < maxYen.length || value <= maxYen)
            .nullable(),
        }),
      )
      .min(2)
      .max(20),
  })
  .refine(
    (body) =>
      body.lines.some((line) => line.side === "debit") &&
      body.lines.some((line) => line.side === "credit"),
  );

export type EntryTemplateBody = z.infer<typeof bodySchema>;
export function parseEntryTemplateBody(json: unknown): EntryTemplateBody | null {
  const result = bodySchema.safeParse(json);
  return result.success ? result.data : null;
}

export async function listEntryTemplates(db: Db) {
  const rows = await db.entryTemplate.findMany({
    where: { isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, body: true },
  });
  return rows.map((row) => ({ ...row, body: parseEntryTemplateBody(row.body) }));
}

export async function countActiveEntryTemplates(db: Db) {
  return db.entryTemplate.count({ where: { isActive: true } });
}

type TemplateOptions = {
  [K in "accounts" | "partners" | "segments"]: Pick<
    EntryFormOptions[K][number],
    "id" | "isActive"
  >[];
} & {
  subAccounts: Pick<EntryFormOptions["subAccounts"][number], "id" | "accountId" | "isActive">[];
  taxCategories: Pick<EntryFormOptions["taxCategories"][number], "code" | "isActive">[];
};

export function resolveEntryTemplate(body: EntryTemplateBody, options: TemplateOptions) {
  return {
    ...body,
    lines: body.lines.map((line) => {
      const accountId = options.accounts.some((item) => item.id === line.accountId && item.isActive)
        ? line.accountId
        : "";
      const resolved = {
        ...line,
        accountId,
        subAccountId: options.subAccounts.some(
          (item) => item.id === line.subAccountId && item.accountId === accountId && item.isActive,
        )
          ? line.subAccountId
          : null,
        partnerId: options.partners.some((item) => item.id === line.partnerId && item.isActive)
          ? line.partnerId
          : null,
        segmentId: options.segments.some((item) => item.id === line.segmentId && item.isActive)
          ? line.segmentId
          : null,
        taxCategoryCode: options.taxCategories.some(
          (item) => item.code === line.taxCategoryCode && item.isActive,
        )
          ? line.taxCategoryCode
          : "",
      };
      const unavailable = (
        ["accountId", "subAccountId", "partnerId", "segmentId", "taxCategoryCode"] as const
      ).filter((field) => line[field] && !resolved[field]);
      return { ...resolved, unavailable };
    }),
  };
}

export async function loadEntryTemplates(db: Db, options: EntryFormOptions) {
  return (await listEntryTemplates(db)).flatMap((row) =>
    row.body ? [{ ...row, body: resolveEntryTemplate(row.body, options) }] : [],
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
      !["normal", "adjusting", "transfer"].includes(entry.kind) ||
      isInventoryEntry(entry) ||
      entry.lines.length !== data.amounts.length
    ) {
      throw new SettingsError("この取引はテンプレートに保存できません");
    }
    const body = bodySchema.parse({
      description: entry.description,
      lines: entry.lines.map((line, index) => ({
        side: line.side,
        accountId: line.accountId,
        subAccountId: line.subAccountId,
        taxCategoryCode: line.taxCategoryCode,
        partnerId: line.partnerId,
        segmentId: line.segmentId,
        description: line.description,
        amount: data.amounts[index] ? line.amount.toString() : null,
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
  const data = z
    .union([z.strictObject({ name }), z.strictObject({ isActive: z.literal(false) })])
    .parse(input);
  return write(db, async (tx) => {
    const current = await tx.entryTemplate.findUnique({ where: { id: templateId } });
    if (!current?.isActive) throw new SettingsError("テンプレートが使えません");
    if ("name" in data && current.name === data.name) return templateId;
    const changed = await tx.entryTemplate.updateMany({
      where: { id: templateId, isActive: true, updatedAt: current.updatedAt },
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
