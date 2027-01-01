"use server";

import { saveDocument } from "@/lib/document-deals";
import { requireBooks } from "@/lib/books-guard";
import { payrollVisibility } from "@/lib/authz";

import {
  correctJournalEntry,
  attachExpenseSchedule,
  type ExpenseScheduleInput,
  correctJournalEntries,
  previewBulkCorrection,
  type BulkCorrectionPreview,
  getPrismaClient,
  getJournalEntryDetail,
  saveEntryTemplate,
  previewVoucherCopyTax,
  SettingsError,
  postSimpleEntry,
  postExpenseWithAssetDecision,
  postSimpleEntryWithDocument,
  postVoucherEntry,
  voidJournalEntryWithOpenDate,
  type CorrectEntryInput,
  type SimpleEntryFormInput,
  type VoucherEntryFormInput,
} from "@niho-finance/db";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt, parseId } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

/*
 * Server Actions of /entries (11 §4–§6). The repository validates every input with its Zod schemas
 * and posts through the ledger (numbering, the rules, the audit log as the signed-in user,
 * `lib/actor.ts`).
 * Expected failures come back as `{ ok: false }` with the field of each problem.
 */

const prisma = () => getPrismaClient();
const by = async () => ({ actor: await actor() });

/** Form values from the client: a plain object (the repository checks every field). */
const valuesSchema = z.record(z.string(), z.unknown());

export interface PostedEntry {
  id: string;
  no: number;
  openTradeId?: string;
}

async function write<T, R>(
  run: () => Promise<T>,
  toData: (value: T) => R,
): Promise<ActionResult<R>> {
  const result = await attempt(run);
  if (!result.ok) return result;
  // The list, the detail, the home and the fiscal years (entry counts) read the journal.
  revalidatePath("/", "layout");
  return { ok: true, data: toData(result.data) };
}

/** 収入 / 支出 / 振替. */
export async function postSimpleEntryAction(
  values: unknown,
  documentId?: string,
  assetDecision?: unknown,
  dealId?: unknown,
): Promise<ActionResult<PostedEntry>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  if (documentId || assetDecision !== undefined) await requireBooks();
  return write(
    async () => {
      const input = valuesSchema.parse(values) as SimpleEntryFormInput;
      const options = await by();
      return saveDocument(
        prisma(),
        (tx) => {
          if (assetDecision !== undefined)
            return postExpenseWithAssetDecision(tx, input, assetDecision, {
              ...options,
              ...(documentId ? { documentId: parseId(documentId) } : {}),
            });
          return documentId
            ? postSimpleEntryWithDocument(tx, input, parseId(documentId), options)
            : postSimpleEntry(tx, input, options);
        },
        "journal",
        options,
        dealId,
      );
    },
    (entry) => ({
      id: entry.id,
      no: entry.no,
      ...(entry.openTradeId ? { openTradeId: entry.openTradeId } : {}),
    }),
  );
}

export async function attachExpenseScheduleAction(
  id: string,
  lines: { lineNo: number; schedule: ExpenseScheduleInput }[],
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => attachExpenseSchedule(prisma(), parseId(id), lines, await by()),
    (result) => ({ id: result.replacement.id }),
  );
}

/** コピー元の税額を指定日で再計算して表示する。 */
export async function previewVoucherCopyTaxAction(entryId: string, date: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(async () => {
    if (!isCalendarDate(date)) throw new SettingsError("日付を確認してください");
    const source = await getJournalEntryDetail(
      prisma(),
      parseId(entryId),
      await payrollVisibility(),
    );
    if (!source || !["normal", "adjusting", "transfer"].includes(source.kind))
      throw new SettingsError("この取引はコピーできません");
    const preview = await previewVoucherCopyTax(
      prisma(),
      {
        ...source,
        accountingMethod: source.fiscalYear.accountingMethod,
        lines: source.lines.map((line) => ({
          ...line,
          memoTagIds: line.memoTags.map((tag) => tag.id),
        })),
      },
      date,
    );
    return {
      review: preview.review,
      original: {
        accountingMethod: source.fiscalYear.accountingMethod,
        rows: preview.lines.map((line) => ({
          side: line.side,
          accountId: line.accountId,
          subAccountId: line.subAccountId ?? "",
          amount: line.amount.toString(),
          taxCategoryCode: line.taxCategoryCode,
          taxAmount: line.taxAmount.toString(),
        })),
      },
    };
  });
}

/** 伝票. */
export async function postVoucherEntryAction(
  values: unknown,
  copyFrom?: string,
  copyPreviewDate?: string,
  templateId?: string,
  dealId?: unknown,
): Promise<ActionResult<PostedEntry>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => {
      const options = await by();
      return saveDocument(
        prisma(),
        (tx) =>
          postVoucherEntry(tx, valuesSchema.parse(values) as VoucherEntryFormInput, {
            ...options,
            ...(copyFrom ? { copyFrom: parseId(copyFrom) } : {}),
            ...(copyPreviewDate && isCalendarDate(copyPreviewDate) ? { copyPreviewDate } : {}),
            ...(templateId ? { templateId: parseId(templateId) } : {}),
          }),
        "journal",
        options,
        dealId,
      );
    },
    (entry) => ({ id: entry.id, no: entry.no }),
  );
}

export interface VoidedEntry {
  no: number;
  reversalNo: number;
  /** The date the reversal was given (the first open date when the entry's month is closed). */
  reversalDate: CalendarDate;
}

/** 取消: the reversal is dated on the entry's date, or the first open date when it is closed. */
export async function voidEntryAction(
  id: string,
  values: { reason: string },
): Promise<ActionResult<VoidedEntry>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      voidJournalEntryWithOpenDate(
        prisma(),
        parseId(id),
        { reason: valuesSchema.parse(values).reason },
        await by(),
      ),
    ({ voided, reversal }) => ({
      no: voided.no,
      reversalNo: reversal.no,
      reversalDate: reversal.entryDate,
    }),
  );
}

export interface CorrectedEntry extends PostedEntry {
  voidedNo: number;
}

/** 訂正. The replacement's field errors come back without the `replacement.` prefix. */
export async function correctEntryAction(
  id: string,
  values: { reason: string; replacement: unknown },
): Promise<ActionResult<CorrectedEntry>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  const result = await write(
    async () => {
      const input = valuesSchema.parse(values);
      return correctJournalEntry(
        prisma(),
        parseId(id),
        { reason: input.reason, replacement: input.replacement } as CorrectEntryInput,
        await by(),
      );
    },
    ({ voided, replacement }) => ({ id: replacement.id, no: replacement.no, voidedNo: voided.no }),
  );
  if (result.ok) return result;
  const fieldErrors = Object.fromEntries(
    Object.entries(result.fieldErrors).map(([field, message]) => [
      field.replace(/^replacement\./, ""),
      message,
    ]),
  );
  return { ...result, fieldErrors };
}

export async function previewBulkCorrectionAction(
  values: unknown,
): Promise<ActionResult<BulkCorrectionPreview>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return attempt(() => previewBulkCorrection(prisma(), values));
}

export async function correctEntriesAction(
  values: unknown,
  expected: BulkCorrectionPreview,
): Promise<ActionResult<number>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () => correctJournalEntries(prisma(), values, { ...(await by()), expected }),
    (result) => result.length,
  );
}

export async function saveEntryTemplateAction(
  entryId: string,
  values: unknown,
): Promise<ActionResult<string>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(
    async () =>
      saveEntryTemplate(prisma(), parseId(entryId), values, await by(), await payrollVisibility()),
    (id) => id,
  );
}
