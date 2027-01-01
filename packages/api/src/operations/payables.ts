import { payablesResource } from "../resources";
import {
  getPayableDetail,
  payablesForApi,
  payPayable,
  registerPayable,
  todayInJapan,
  type Db,
  type PayableListRow,
} from "@niho-finance/db";
import { FEE_WITHHOLDING_KINDS, PAYABLE_STATES } from "@niho-finance/ledger";
import { z } from "zod";
import { accountIdOf, segmentIdOf } from "../codes";
import { ApiError } from "../errors";
import {
  dates,
  dateRange,
  externalIdField,
  pageInput,
  pageOf,
  pageOutput,
  safeYen,
  updated,
  yen,
} from "../fields";
import { defineOperation, type OperationContext, type OperationGroup } from "../operation";
import { visibleDocument } from "./documents";
import { createNumbered, missing, numberedIds, numbers } from "./books";
import { onePartner, partnerError, partnerSchema, partnerIdOf } from "./entries";

const read = {
  method: "GET",
  feature: "payables",
  access: "accountant",
  scope: "payables:read",
} as const;
const write = {
  ...read,
  method: "POST",
  scope: "payables:write",
  status: 201,
  entity: "payable",
} as const;
const id = z.string();
const date = z.iso.date();
const status = z.enum(PAYABLE_STATES);
const hidden = z.object({ invoiceDate: date, no: z.int(), status, restricted: z.literal(true) });
const visible = hidden.extend({
  restricted: z.literal(false),
  id,
  externalId: externalIdField.nullable(),
  entryId: id,
  partnerId: id.nullable(),
  title: z.string(),
  dueDate: date.nullable(),
  amount: yen,
  paid: yen,
  remaining: yen,
});
const detail = visible.extend({
  lines: z.array(
    z.object({ accountCode: z.string(), taxCategoryCode: z.string(), amount: yen, taxAmount: yen }),
  ),
  payments: z.array(z.object({ id, paidOn: date, amount: yen, fee: yen, withheld: yen })),
});
function header(row: PayableListRow) {
  return { invoiceDate: row.invoiceDate, no: row.registration.no, status: row.state };
}
function describe(row: PayableListRow, externalId: string | null) {
  return {
    ...header(row),
    restricted: false as const,
    id: row.documentId,
    externalId,
    entryId: row.registration.id,
    partnerId: row.partnerId,
    title: row.title,
    dueDate: row.dueDate,
    amount: safeYen(row.amount),
    paid: safeYen(row.paid),
    remaining: safeYen(row.remaining),
  };
}
function restricted(row: { payroll: boolean }, context: OperationContext) {
  return row.payroll && !context.scopes.includes("payroll:read");
}

const list = defineOperation({
  ...read,
  name: "payables.list",
  summary: "支払予定の一覧",
  path: "/payables",
  input: z.strictObject({
    ...pageInput,
    ...dates,
    ...updated,
    externalId: externalIdField.optional(),
    status: status.optional(),
  }),
  output: pageOutput(z.discriminatedUnion("restricted", [hidden, visible])),
  async run(db, input, context) {
    const ids = await numberedIds(db, context, "payable", input.externalId);
    const since = input.updatedFrom ? { gte: new Date(input.updatedFrom) } : undefined;
    const changed = { OR: [{ postedAt: since }, { voidedAt: since }] };
    const rows = await payablesForApi(
      db,
      {
        discardedAt: null,
        id: ids ? { in: ids } : undefined,
        payableEntry: { entryDate: dateRange(input) },
        OR: since
          ? [
              { updatedAt: since },
              { payableEntry: changed },
              { links: { some: { OR: [{ createdAt: since }, { journalEntry: changed }] } } },
            ]
          : undefined,
      },
      todayInJapan(context.now),
    );
    const page = pageOf(
      rows.filter((row) => !input.status || row.state === input.status),
      input,
      (row) => row.documentId,
    );
    const refs = await numbers(
      db,
      context,
      "payable",
      page.items.map((row) => row.documentId),
    );
    return {
      ...page,
      items: page.items.map((row) =>
        restricted(row, context)
          ? { ...header(row), restricted: true as const }
          : describe(row, refs.get(row.documentId) ?? null),
      ),
    };
  },
});
async function payable(db: Db, id: string, context: OperationContext) {
  const [row] = await payablesForApi(db, { id, discardedAt: null }, todayInJapan(context.now));
  return row ?? missing();
}
const get = defineOperation({
  ...read,
  name: "payables.get",
  summary: "支払予定の詳細",
  path: "/payables/{id}",
  input: z.strictObject({ id }),
  output: z.discriminatedUnion("restricted", [hidden, detail]),
  async run(db, { id }, context) {
    const row = await payable(db, id, context);
    if (restricted(row, context)) return { ...header(row), restricted: true as const };
    const entry = await getPayableDetail(db, id, { today: todayInJapan(context.now) });
    if (!entry) return missing();
    return {
      ...describe(entry, (await numbers(db, context, "payable", [id])).get(id) ?? null),
      lines: entry.expenses.map((line) => ({
        accountCode: line.accountCode,
        taxCategoryCode: line.taxCategoryCode,
        amount: safeYen(line.amount),
        taxAmount: safeYen(line.taxAmount),
      })),
      payments: entry.payments.map((payment) => ({
        id: payment.entryId,
        paidOn: payment.paidOn,
        amount: safeYen(payment.amount),
        fee: safeYen(payment.fee),
        withheld: safeYen(payment.withheld),
      })),
    };
  },
});
const line = z.strictObject({
  accountCode: z.string(),
  taxCategoryCode: z.string(),
  segmentCode: z.string().optional(),
  amount: yen,
  description: z.string().optional(),
  withholding: z.boolean().optional(),
});
const create = defineOperation({
  ...write,
  name: "payables.create",
  summary: "支払予定の登録",
  path: "/payables",
  input: z
    .strictObject({
      ...partnerSchema.shape,
      documentId: id,
      invoiceDate: date,
      dueDate: date.optional(),
      amount: yen,
      externalId: externalIdField.optional(),
      description: z.string().optional(),
      walletId: id.optional(),
      externalNumber: z.string().optional(),
      externalIssuer: z.string().optional(),
      duplicateReason: z.string().optional(),
      accountCode: z.string().optional(),
      taxCategoryCode: z.string().optional(),
      segmentCode: z.string().optional(),
      lines: z.array(line).min(1).max(20).optional(),
      withholding: z
        .strictObject({
          kind: z.enum(["none", "unknown", ...FEE_WITHHOLDING_KINDS]),
          baseAmount: yen.optional(),
          overrideTax: yen.optional(),
          reason: z.string().optional(),
        })
        .optional(),
    })
    .refine(onePartner, partnerError)
    .refine(
      (input) =>
        input.lines
          ? !input.accountCode && !input.taxCategoryCode && !input.segmentCode
          : !!input.accountCode && !!input.taxCategoryCode,
      { message: "科目と税区分、または明細を指定してください" },
    ),
  output: z.object({ id, entryId: id }),
  run(tx, input, context) {
    return createNumbered(tx, context, "payable", input.externalId, async () => {
      const doc = await tx.document.findFirst({
        where: { id: input.documentId, ...visibleDocument(context) },
        select: { id: true },
      });
      if (!doc) return missing();
      const {
        withholding,
        lines,
        amount,
        accountCode,
        segmentCode,
        taxCategoryCode,
        partnerExternalId,
        externalId,
        ...header
      } = input;
      const data = {
        ...header,
        amount: String(amount),
        partnerId: (await partnerIdOf(tx, context, input)) ?? "",
        withholding: withholding && {
          ...withholding,
          baseAmount: withholding.baseAmount?.toString(),
          overrideTax: withholding.overrideTax?.toString(),
        },
      };
      const record = await registerPayable(
        tx,
        lines
          ? {
              ...data,
              lines: await Promise.all(
                lines.map(async (row, i) => ({
                  accountId:
                    (await accountIdOf(tx, row.accountCode, "lines." + i + ".accountCode")) ?? "",
                  taxCategoryCode: row.taxCategoryCode,
                  amount: String(row.amount),
                  segmentId: await segmentIdOf(tx, row.segmentCode, "lines." + i + ".segmentCode"),
                  description: row.description,
                  withholding: row.withholding,
                })),
              ),
            }
          : {
              ...data,
              accountId: (await accountIdOf(tx, accountCode, "accountCode")) ?? "",
              taxCategoryCode: taxCategoryCode ?? "",
              segmentId: await segmentIdOf(tx, segmentCode, "segmentCode"),
            },
        context,
      );
      return { id: record.documentId, entryId: record.entry.id };
    });
  },
});
const payment = defineOperation({
  ...write,
  entity: "journal_entry",
  name: "payables.record_payment",
  summary: "支払の記録",
  path: "/payables/{id}/payments",
  input: z.strictObject({
    id,
    paidOn: date,
    walletId: id,
    amount: yen,
    fee: yen.optional(),
    grossPayment: yen.optional(),
  }),
  output: z.object({ id }),
  async run(tx, { id, paidOn, walletId, amount, fee, grossPayment }, context) {
    if (restricted(await payable(tx, id, context), context))
      throw new ApiError("rejected", "給与に関わる取引は給与の画面で確認してください");
    const result = await payPayable(
      tx,
      id,
      { paidOn, walletId, amount: String(amount), grossPayment: grossPayment?.toString() },
      context,
    );
    if (fee !== undefined && result.fee !== BigInt(fee))
      throw new ApiError("rejected", "支払手数料と出金額を確かめてください");
    return { id: result.entry.id };
  },
});
export const payablesOperations = {
  resource: payablesResource.resource,
  label: payablesResource.label,
  operations: [list, get, create, payment],
} as const satisfies OperationGroup;
