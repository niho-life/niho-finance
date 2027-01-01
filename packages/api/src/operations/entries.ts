import {
  findByExternalId,
  getPartner,
  getJournalEntryDetail,
  listDocumentLinks,
  listJournalEntries,
  postSimpleEntry,
  postVoucherEntry,
  voidJournalEntryWithOpenDate,
  type Db,
  type JournalEntryListRow,
} from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { z } from "zod";
import { accountIdOf, segmentIdOf } from "../codes";
import { ApiError } from "../errors";
import { dates, externalIdField, pageInput, pageOf, pageOutput, safeYen, yen } from "../fields";
import { defineOperation, type OperationGroup, type OperationContext } from "../operation";
import { createNumbered, missing, numbers } from "./books";

const read = { method: "GET", scope: "entries:read", access: "viewer", feature: null } as const;
const write = {
  method: "POST",
  scope: "entries:write",
  access: "accountant",
  feature: null,
  entity: "journal_entry",
  status: 201,
} as const;
const id = z.string();
const common = { entryDate: z.iso.date(), no: z.int(), status: z.enum(["posted", "voided"]) };
const hidden = z.object({ ...common, restricted: z.literal(true) });
const visible = z.object({
  ...common,
  restricted: z.literal(false),
  id,
  externalId: externalIdField.nullable(),
  description: z.string(),
  amount: yen,
});
const summary = z.discriminatedUnion("restricted", [hidden, visible]);
const detail = visible.extend({
  lines: z.array(
    z.object({
      side: z.enum(["debit", "credit"]),
      accountCode: z.string(),
      taxCategoryCode: z.string(),
      taxAmount: yen,
      amount: yen,
      segmentCode: z.string().nullable(),
      partnerId: id.nullable(),
      description: z.string().nullable(),
    }),
  ),
  documentIds: z.array(id),
  reversalOfId: id.nullable(),
  reversalId: id.nullable(),
});
const payrollDetail = (context: OperationContext) => context.scopes.includes("payroll:read");
function header(row: Pick<JournalEntryListRow, "entryDate" | "no" | "status">) {
  return { entryDate: row.entryDate, no: row.no, status: row.status };
}

const list = defineOperation({
  ...read,
  name: "entries.list",
  summary: "取引の一覧",
  path: "/entries",
  input: z.strictObject({
    ...pageInput,
    ...dates,
    accountCode: z.string().optional(),
    partnerId: id.optional(),
    externalId: externalIdField.optional(),
  }),
  output: pageOutput(summary),
  async run(db, input, context) {
    const { from, to, partnerId, accountCode, externalId } = input;
    if (from && to && from > to)
      throw new ApiError("invalid_request", "終了日は開始日以後にしてください");
    const account = await accountIdOf(db, accountCode, "accountCode");
    const allowed = payrollDetail(context);
    const rows: JournalEntryListRow[] = [];
    const numbered = externalId
      ? new Set(
          (
            await db.externalReference.findMany({
              where: { integrationId: context.integrationId, entity: "journal_entry", externalId },
              select: { entityId: true },
            })
          ).map((ref) => ref.entityId),
        )
      : null;
    let page = 1;
    let afterFound = input.after === undefined;
    // Filter before paging. A protected row must never be a match for a content filter.
    const filtered =
      accountCode !== undefined || partnerId !== undefined || externalId !== undefined;
    do {
      const result = await listJournalEntries(
        db,
        {
          status: "all",
          from: from as CalendarDate,
          to: to as CalendarDate,
          account: account ?? undefined,
          partner: partnerId,
        },
        page,
        { pageSize: 100, payrollDetail: allowed },
      );
      for (const row of result.rows) {
        if (filtered && !allowed && row.sourceKind === "payroll") continue;
        if (numbered && !numbered.has(row.id)) continue;
        if (!afterFound) {
          afterFound = row.id === input.after;
          continue;
        }
        rows.push(row);
        if (rows.length > input.limit) break;
      }
      if (page >= result.pageCount) break;
      page++;
    } while (rows.length <= input.limit);
    if (!afterFound)
      throw new ApiError(
        "invalid_request",
        "続きの位置が見つかりません。after を付けずに読み直してください",
      );
    const result = pageOf(rows, { limit: input.limit }, (row) => row.id);
    const refs = await numbers(
      db,
      context,
      "journal_entry",
      result.items.map((row) => row.id),
    );
    return {
      next: result.next,
      items: result.items.map((row) =>
        !allowed && row.sourceKind === "payroll"
          ? { ...header(row), restricted: true as const }
          : {
              ...header(row),
              restricted: false as const,
              id: row.id,
              externalId: refs.get(row.id) ?? null,
              description: row.description,
              amount: safeYen(row.amount),
            },
      ),
    };
  },
});

const get = defineOperation({
  ...read,
  name: "entries.get",
  summary: "取引の明細",
  path: "/entries/{id}",
  input: z.strictObject({ id }),
  output: z.discriminatedUnion("restricted", [hidden, detail]),
  async run(db, { id }, context) {
    const row = await getJournalEntryDetail(db, id, { payrollDetail: payrollDetail(context) });
    if (!row) return missing();
    if (!payrollDetail(context) && row.sourceKind === "payroll")
      return { ...header(row), restricted: true as const };
    const [refs, documents, segments] = await Promise.all([
      numbers(db, context, "journal_entry", [id]),
      listDocumentLinks(db, { kind: "journal_entry", id }),
      db.segment.findMany({
        where: {
          id: { in: row.lines.flatMap((line) => (line.segmentId ? [line.segmentId] : [])) },
        },
        select: { id: true, code: true },
      }),
    ]);
    const codes = new Map(segments.map((s) => [s.id, s.code]));
    return {
      ...header(row),
      restricted: false as const,
      id,
      externalId: refs.get(id) ?? null,
      description: row.description,
      amount: safeYen(row.debitTotal),
      reversalOfId: row.reversalOf?.id ?? null,
      reversalId: row.reversal?.id ?? null,
      documentIds: documents.map((doc) => doc.id),
      lines: row.lines.map(
        ({
          side,
          accountCode,
          taxCategoryCode,
          taxAmount,
          amount,
          segmentId,
          partnerId,
          description,
        }) => ({
          side,
          accountCode,
          taxCategoryCode,
          taxAmount: safeYen(taxAmount),
          amount: safeYen(amount),
          segmentCode: segmentId ? (codes.get(segmentId) ?? null) : null,
          partnerId,
          description,
        }),
      ),
    };
  },
});

const partnerSchema = z.strictObject({
  partnerId: id.optional(),
  partnerExternalId: externalIdField.optional(),
});
const base = {
  externalId: externalIdField.optional(),
  entryDate: z.iso.date(),
  description: z.string(),
  ...partnerSchema.shape,
};
const lineSchema = z.strictObject({
  accountCode: z.string(),
  amount: yen,
  taxCategoryCode: z.string(),
  segmentCode: z.string().optional(),
});
const result = z.object({ id });
async function partnerIdOf(
  db: Db,
  context: OperationContext,
  input: z.output<typeof partnerSchema>,
  prefix = "",
) {
  if (!input.partnerExternalId) return input.partnerId;
  const found = await findByExternalId(
    db,
    { integrationId: context.integrationId, entity: "partner" },
    input.partnerExternalId,
  );
  if (!found) {
    const message = "取引先の先方の番号が見つかりません";
    throw new ApiError("rejected", message, {
      errors: [{ field: prefix + "partnerExternalId", message }],
    });
  }
  return (await getPartner(db, found))?.id ?? found;
}

function onePartner(input: z.output<typeof partnerSchema>) {
  return input.partnerId === undefined || input.partnerExternalId === undefined;
}
const partnerError = {
  path: ["partnerExternalId"],
  message: "取引先は ID か先方の番号のどちらか一つを指定してください",
};
async function postingLine(db: Db, input: z.output<typeof lineSchema>, prefix = "") {
  return {
    accountId: (await accountIdOf(db, input.accountCode, prefix + "accountCode")) ?? "",
    segmentId: await segmentIdOf(db, input.segmentCode, prefix + "segmentCode"),
    taxCategoryCode: input.taxCategoryCode,
    amount: String(input.amount),
  };
}

const incomeExpense = defineOperation({
  ...write,
  name: "entries.create_income_expense",
  summary: "収入・支出の登録",
  path: "/entries/income-expense",
  input: z
    .strictObject({
      ...base,
      ...lineSchema.shape,
      type: z.enum(["income", "expense"]),
      walletId: id.optional(),
      dueDate: z.iso.date().optional(),
      documentId: id.optional(),
    })
    .refine(onePartner, partnerError)
    .refine((input) => !(input.walletId !== undefined && input.dueDate !== undefined), {
      path: ["dueDate"],
      message: "口座と期日はどちらか一つを指定してください",
    }),
  output: result,
  run: (tx, input, context) =>
    createNumbered(tx, context, "journal_entry", input.externalId, async () =>
      postSimpleEntry(
        tx,
        {
          type: input.type,
          entryDate: input.entryDate,
          description: input.description,
          timing: input.dueDate ? "later" : "settled",
          dueDate: input.dueDate,
          counterpart: input.walletId ? "wallet:" + input.walletId : undefined,
          documentId: input.documentId,
          partnerId: await partnerIdOf(tx, context, input),
          ...(await postingLine(tx, input)),
        },
        context,
      ),
    ),
});
const journal = defineOperation({
  ...write,
  name: "entries.create_journal",
  summary: "通常の仕訳の登録",
  path: "/entries/journal",
  input: z
    .strictObject({
      ...base,
      lines: z.array(
        z
          .strictObject({
            ...lineSchema.shape,
            ...partnerSchema.shape,
            side: z.enum(["debit", "credit"]),
            description: z.string().optional(),
          })
          .refine(onePartner, partnerError),
      ),
    })
    .refine(onePartner, partnerError),
  output: result,
  run: (tx, input, context) =>
    createNumbered(tx, context, "journal_entry", input.externalId, async () =>
      postVoucherEntry(
        tx,
        {
          kind: "normal",
          entryDate: input.entryDate,
          description: input.description,
          partnerId: await partnerIdOf(tx, context, input),
          lines: await Promise.all(
            input.lines.map(async (row, i) => {
              const prefix = "lines." + i + ".";
              return {
                side: row.side,
                description: row.description,
                partnerId: await partnerIdOf(tx, context, row, prefix),
                ...(await postingLine(tx, row, prefix)),
              };
            }),
          ),
        },
        context,
      ),
    ),
});
const cancel = defineOperation({
  ...write,
  status: 200,
  name: "entries.void",
  summary: "取引の取消",
  path: "/entries/{id}/void",
  input: z.strictObject({ id, reason: z.string() }),
  output: result,
  async run(tx, { id, reason }, context) {
    const row = await getJournalEntryDetail(tx, id, { payrollDetail: payrollDetail(context) });
    if (!row) return missing();
    if (row.sourceKind !== "manual" && row.blockedReason)
      throw new ApiError("rejected", row.blockedReason);
    if (row.sourceKind === "wallet_txn")
      throw new ApiError("rejected", "明細から作った仕訳です。明細を未処理に戻してください");
    if (row.sourceKind !== "manual")
      throw new ApiError("rejected", "元の記録の画面で取り消してください");
    const { reversal } = await voidJournalEntryWithOpenDate(tx, id, { reason }, context);
    return { id: reversal.id };
  },
});

export const entryOperations: OperationGroup = {
  resource: "entries",
  label: "取引",
  operations: [list, get, incomeExpense, journal, cancel],
};
