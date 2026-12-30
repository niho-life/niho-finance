import {
  isCalendarDate,
  isTaxCategoryCode,
  resolveTaxRule,
  SIDES,
  TAX_LINE_ACCOUNT_CODES,
  type CalendarDate,
} from "@niho-finance/ledger";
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
const bothSides = (lines: readonly { side: string }[]) =>
  lines.some((line) => line.side === "debit") && lines.some((line) => line.side === "credit");
const bodySchema = z
  .strictObject({
    description: z.string().trim().min(1).max(200),
    /** The entry's method and date: they tell whether the saved amounts can be used as they are. */
    accountingMethod: z.enum(["tax_inclusive", "tax_exclusive"]),
    entryDate: z.custom<CalendarDate>((value) => isCalendarDate(value)),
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
  .refine((body) => bothSides(body.lines));

export type EntryTemplateBody = z.infer<typeof bodySchema>;
export function parseEntryTemplateBody(json: unknown): EntryTemplateBody | null {
  const result = bodySchema.safeParse(json);
  return result.success ? result.data : null;
}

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

/**
 * The template for a 伝票 on `date`. Amounts saved in a tax-exclusive year are net and come with the
 * tax lines, so they are kept only while the method and the rates of the lines are the same.
 */
export function entryTemplateOn(
  body: EntryTemplateBody,
  options: {
    fiscalYears: Pick<
      EntryFormOptions["fiscalYears"][number],
      "startDate" | "endDate" | "accountingMethod"
    >[];
    accounts: Pick<EntryFormOptions["accounts"][number], "id" | "code">[];
    taxRules: EntryFormOptions["taxRules"];
  },
  date: CalendarDate,
): EntryTemplateBody {
  const method =
    options.fiscalYears.find((year) => year.startDate <= date && date <= year.endDate)
      ?.accountingMethod ?? "tax_inclusive";
  const sameRates = body.lines.every((line) => {
    const before = resolveTaxRule(line.taxCategoryCode, body.entryDate, options.taxRules);
    const after = resolveTaxRule(line.taxCategoryCode, date, options.taxRules);
    return (
      before?.ratePercent === after?.ratePercent &&
      before?.deductiblePercent === after?.deductiblePercent
    );
  });
  if (method === body.accountingMethod && (method === "tax_inclusive" || sameRates)) return body;
  const taxAccounts = new Set(
    options.accounts
      .filter((account) => TAX_LINE_ACCOUNT_CODES.includes(account.code))
      .map((account) => account.id),
  );
  const rest = body.lines.filter((line) => !taxAccounts.has(line.accountId));
  const lines = method === "tax_inclusive" && bothSides(rest) ? rest : body.lines;
  return { ...body, lines: lines.map((line) => ({ ...line, amount: null })) };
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
      entry.lines.length !== data.amounts.length
    ) {
      throw new SettingsError("この取引はテンプレートに保存できません");
    }
    const body = bodySchema.parse({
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
