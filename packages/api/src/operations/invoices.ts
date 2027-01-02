import { invoicesResource } from "../resources";
import {
  appendAuditLog,
  getInvoiceItem,
  listInvoiceItems,
  saveInvoiceItem,
  checkInvoiceCardPayment,
  voidInvoice,
  createInvoiceDraft,
  fromDbDate,
  getDocumentApprovalTypes,
  getInvoiceDetail,
  getReceiptPdfDataById,
  issueInvoice,
  issueStandaloneReceipt,
  listInvoiceDocumentsAfter,
  checkDraftAmounts,
  toDbDate,
  loadInvoiceDraftInput,
  lockInvoiceForWrite,
  newId,
  recordInvoicePayment,
  standaloneReceiptSchema,
  todayInJapan,
  updateInvoiceDraft,
  type Db,
  type InvoiceDraftUpdateInput,
  type InvoiceListRow,
  type Tx,
} from "@niho-finance/db";
import {
  CUSTOMER_DOCUMENT_TYPES,
  INVOICE_STATUSES,
  INVOICE_DOC_TYPES,
  type InvoiceRateTotal,
  type CalendarDate,
} from "@niho-finance/ledger";
import { z } from "zod";
import { accountIdOf, segmentIdOf } from "../codes";
import { ApiError } from "../errors";
import { dates, externalIdField, pageInput, pageOf, pageOutput, safeYen, yen } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";
import { createNumbered, missing, numberedIds, numbers, requirePage } from "./books";

const read = {
  method: "GET",
  scope: "invoices:read",
  access: "viewer",
  feature: "invoicing",
} as const;
const write = {
  scope: "invoices:write",
  access: "accountant",
  feature: "invoicing",
  entity: "invoice",
  status: 200,
} as const;
const id = z.string();
const result = z.object({ id });
const docType = z.enum([...INVOICE_DOC_TYPES, "receipt"]);
const draftType = z.enum([...CUSTOMER_DOCUMENT_TYPES, "receipt"]);
const status = z.enum(INVOICE_STATUSES);
const date = z.iso.date();
const text = z.string().nullable();
const pdf = z.enum(["ready", "preparing"]).nullable();
const summary = z.object({
  id,
  externalId: externalIdField.nullable(),
  docType,
  advance: z.literal(true).optional(),
  status,
  number: text,
  partnerId: text,
  title: text,
  issueDate: date,
  dueDate: date.nullable(),
  total: yen,
  balance: yen.nullable(),
});
const line = z.strictObject({
  kind: z.literal("amount").optional(),
  date: date.nullable().optional(),
  name: z.string(),
  quantity: z.string().regex(/^\d+(?:\.\d+)?$/),
  unit: text.optional(),
  unitPrice: z.string().regex(/^-?\d+(?:\.\d+)?$/),
  taxCategoryCode: z.string(),
});
const textLine = z.strictObject({
  kind: z.literal("text"),
  date: date.nullable().optional(),
  name: z.string(),
});
const lines = z.array(z.union([line, textLine]));
const amounts = z.array(z.strictObject({ amount: yen, taxCategoryCode: z.string() }));
const fields = z.strictObject({
  partnerId: id,
  issueDate: date,
  title: text.optional(),
  note: text.optional(),
  dueDate: date.nullable().optional(),
  revenueDate: date.nullable().optional(),
  deliveryDate: date.nullable().optional(),
  deliveryDeadline: date.nullable().optional(),
  deliveryPlace: text.optional(),
  revenueAccountCode: text.optional(),
  segmentCode: text.optional(),
  pricesIncludeTax: z.boolean().optional(),
  lines: lines.optional(),
  transactionDate: date.optional(),
  receivedOn: date.optional(),
  amounts: amounts.optional(),
  proviso: text.optional(),
});
const receiptBody = fields
  .pick({
    partnerId: true,
    issueDate: true,
    title: true,
    note: true,
    transactionDate: true,
    receivedOn: true,
    amounts: true,
    proviso: true,
  })
  .required({ transactionDate: true, receivedOn: true, amounts: true });
const invoiceBody = fields
  .omit({ transactionDate: true, receivedOn: true, amounts: true, proviso: true })
  .required({ lines: true, pricesIncludeTax: true });
const detail = summary.extend({
  pdf,
  pdfDocumentId: text.describe("控えの証憑の ID。GET /documents/{id}/file で取得"),
  pricesIncludeTax: z.boolean(),
  note: text,
  revenueDate: date.nullable(),
  revenueAccountCode: text,
  segmentCode: text,
  lines: z.array(
    z.union([line.extend({ amount: yen, reduced: z.boolean() }), textLine, amounts.element]),
  ),
  rates: z.array(
    z.object({
      taxCategoryCode: z.string(),
      ratePercent: z.int(),
      amountExclusive: yen,
      taxAmount: yen,
      amountInclusive: yen,
    }),
  ),
  payments: z.array(
    z.object({
      id,
      paidOn: date,
      walletId: id.optional(),
      kind: z.enum(["advance", "refund"]).optional(),
      amount: yen,
      fee: yen,
      cancelled: z.boolean(),
      journalEntryId: text,
    }),
  ),
  journalEntryId: text,
  transactionDate: date.nullable(),
  receivedOn: date.nullable(),
  proviso: text,
});
function rates(rows: readonly InvoiceRateTotal[]) {
  return rows.map(
    ({ taxCategoryCode, ratePercent, amountExclusive, taxAmount, amountInclusive }) => ({
      taxCategoryCode,
      ratePercent,
      amountExclusive: safeYen(amountExclusive),
      taxAmount: safeYen(taxAmount),
      amountInclusive: safeYen(amountInclusive),
    }),
  );
}
function pdfState(status: string, documentId: string | null) {
  return documentId
    ? ("ready" as const)
    : status === "draft" || status === "void"
      ? null
      : ("preparing" as const);
}
function receiptTotal(body: z.output<typeof receiptBody>) {
  return body.amounts.reduce((sum, item) => sum + BigInt(item.amount), 0n);
}

function draftSummary(id: string, body: z.output<typeof receiptBody>) {
  return {
    id,
    docType: "receipt" as const,
    status: "draft" as const,
    number: null,
    partnerId: body.partnerId,
    title: body.title ?? null,
    issueDate: body.issueDate,
    dueDate: null,
    total: safeYen(receiptTotal(body)),
    balance: null,
  };
}
function invoiceSummary(
  row: Pick<
    InvoiceListRow,
    | "id"
    | "docType"
    | "advance"
    | "status"
    | "number"
    | "partnerId"
    | "title"
    | "issueDate"
    | "dueDate"
    | "total"
    | "balance"
  >,
) {
  return {
    id: row.id,
    docType: row.docType,
    ...(row.advance ? { advance: true as const } : {}),
    status: row.status,
    number: row.status === "draft" ? null : row.number,
    partnerId: row.partnerId,
    title: row.title,
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    total: safeYen(row.total),
    balance: row.balance === null ? null : safeYen(row.balance),
  };
}

const list = defineOperation({
  ...read,
  name: "invoices.list",
  summary: "請求書類の一覧",
  path: "/invoices",
  input: z.strictObject({
    ...pageInput,
    ...dates,
    docType: docType.optional(),
    status: status.optional(),
    partnerId: id.optional(),
    externalId: externalIdField.optional(),
    unpaid: z.enum(["true", "false"]).optional(),
  }),
  output: pageOutput(summary),
  async run(db, input, context) {
    if (input.from && input.to && input.from > input.to)
      throw new ApiError("invalid_request", "終了日は開始日以後にしてください");
    const rows = requirePage(
      await listInvoiceDocumentsAfter(
        db,
        {
          ...input,
          unpaid: input.unpaid === undefined ? undefined : input.unpaid === "true",
          ids: await numberedIds(db, context, "invoice", input.externalId),
        },
        { today: todayInJapan(), after: input.after, take: input.limit + 1 },
      ),
    );
    const page = pageOf(rows, { limit: input.limit }, (item) => item.row.id);
    const refs = await numbers(
      db,
      context,
      "invoice",
      page.items.map((item) => item.row.id),
    );
    const items = page.items.map((item) => {
      // Older documents may predate the draft limit. Never round an amount in the response.
      try {
        const { row } = item;
        const externalId = refs.get(row.id) ?? null;
        if (item.kind === "draft")
          return { ...draftSummary(item.row.id, receiptBody.parse(item.row.body)), externalId };
        if (item.kind === "receipt") {
          const receipt = item.row;
          return {
            id: receipt.id,
            externalId,
            docType: "receipt" as const,
            status: receipt.voidedAt ? ("void" as const) : ("issued" as const),
            number: receipt.number,
            partnerId: receipt.recipientPartnerId,
            title: receipt.title,
            issueDate: fromDbDate(receipt.issueDate),
            dueDate: null,
            total: safeYen(receipt.amount),
            balance: null,
          };
        }
        return { ...invoiceSummary(item.row), externalId };
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        throw new ApiError(
          "rejected",
          "書類 " +
            item.row.id +
            " の金額が連携できる範囲を超えています。請求の画面で確認してください",
        );
      }
    });
    return { next: page.next, items };
  },
});

const get = defineOperation({
  ...read,
  name: "invoices.get",
  summary: "請求書類の明細",
  path: "/invoices/{id}",
  input: z.strictObject({ id }),
  output: detail,
  async run(db, { id }, context) {
    const externalId = (await numbers(db, context, "invoice", [id])).get(id) ?? null;
    const row = await getInvoiceDetail(db, id, { today: todayInJapan() });
    if (row)
      return {
        ...invoiceSummary(row),
        externalId,
        pdf: pdfState(row.status, row.pdfDocumentId),
        pdfDocumentId: row.pdfDocumentId,
        pricesIncludeTax: row.pricesIncludeTax,
        note: row.note,
        revenueDate: row.revenueDate ?? null,
        revenueAccountCode: row.revenueAccount?.code ?? null,
        segmentCode: row.segment?.code ?? null,
        lines: row.lines.map((item) =>
          item.kind === "text"
            ? item
            : { ...item, unitPrice: String(item.unitPrice), amount: safeYen(item.amount) },
        ),
        rates: rates(row.rates),
        payments: row.payments.map((p) => ({
          id: p.id,
          paidOn: p.paidOn,
          ...(p.walletId ? { walletId: p.walletId } : {}),
          ...(p.kind ? { kind: p.kind } : {}),
          amount: safeYen(p.amount),
          fee: safeYen(p.fee),
          cancelled: p.cancelled,
          journalEntryId: p.journalEntry?.id ?? null,
        })),
        journalEntryId: row.journalEntry?.id ?? null,
        transactionDate: null,
        receivedOn: null,
        proviso: null,
      };
    const common = {
      externalId,
      pricesIncludeTax: true,
      revenueDate: null,
      revenueAccountCode: null,
      segmentCode: null,
      payments: [],
    };
    const draft = await db.apiReceiptDraft.findFirst({ where: { id, issuedAt: null } });
    const data = await getReceiptPdfDataById(db, id);
    if (data) {
      const r = data.receipt;
      return {
        ...common,
        id,
        docType: "receipt" as const,
        status: r.voided ? ("void" as const) : ("issued" as const),
        number: r.number,
        partnerId: r.recipientPartnerId,
        title: r.title,
        issueDate: r.issueDate,
        dueDate: null,
        total: safeYen(r.amount),
        balance: null,
        pdf: pdfState(r.voided ? "void" : "issued", r.pdfDocumentId),
        pdfDocumentId: r.pdfDocumentId,
        note: r.note,
        lines: data.rates.map((rate) => ({
          taxCategoryCode: rate.taxCategoryCode,
          amount: safeYen(rate.amountInclusive),
        })),
        rates: rates(data.rates),
        journalEntryId: r.journalEntryId,
        transactionDate: r.transactionDate,
        receivedOn: r.receivedOn,
        proviso: r.proviso,
      };
    }
    if (!draft) return missing();
    const body = receiptBody.parse(draft.body);
    return {
      ...common,
      ...draftSummary(id, body),
      pdf: null,
      pdfDocumentId: null,
      note: body.note ?? null,
      lines: body.amounts,
      rates: [],
      journalEntryId: null,
      transactionDate: body.transactionDate,
      receivedOn: body.receivedOn,
      proviso: body.proviso ?? null,
    };
  },
});

type Draft = z.output<typeof fields>;
async function invoiceInput(db: Db, body: Draft): Promise<InvoiceDraftUpdateInput> {
  const { revenueAccountCode, segmentCode, ...rest } = invoiceBody.parse(body);
  return {
    ...rest,
    revenueAccountId: await accountIdOf(db, revenueAccountCode, "revenueAccountCode"),
    segmentId: await segmentIdOf(db, segmentCode, "segmentCode"),
  };
}
function receiptInput(id: string, body: z.output<typeof receiptBody>) {
  const { partnerId, amounts, ...rest } = body;
  return {
    ...rest,
    requestId: id,
    recipientPartnerId: partnerId,
    amounts: amounts.map((item) => ({ ...item, amount: String(item.amount) })),
  };
}
async function saveReceipt(
  tx: Tx,
  id: string,
  input: Draft,
  actor: string,
  before?: z.output<typeof receiptBody>,
) {
  const body = receiptBody.parse(input);
  const parsed = standaloneReceiptSchema.safeParse(receiptInput(id, body));
  if (!parsed.success)
    throw new z.ZodError(
      parsed.error.issues.map((issue) => ({
        ...issue,
        path: issue.path.map((key) => (key === "recipientPartnerId" ? "partnerId" : key)),
      })),
    );
  checkDraftAmounts([...parsed.data.amounts.map((item) => item.amount), receiptTotal(body)]);
  const data = {
    body,
    issueDate: toDbDate(body.issueDate as CalendarDate),
    partnerId: body.partnerId,
  };
  if (before) await tx.apiReceiptDraft.update({ where: { id }, data });
  else await tx.apiReceiptDraft.create({ data: { id, ...data } });
  await appendAuditLog(tx, {
    actor,
    entity: "invoice",
    entityId: id,
    action: before ? "invoice.update" : "invoice.create",
    before,
    after: body,
  });
  return { id };
}
const create = defineOperation({
  ...write,
  status: 201,
  method: "POST",
  name: "invoices.create",
  summary: "書類の下書き",
  path: "/invoices",
  input: fields.extend({ docType: draftType, externalId: externalIdField.optional() }),
  output: result,
  run: (tx, { docType, externalId, ...body }, context) =>
    createNumbered(tx, context, "invoice", externalId, async () => {
      if (docType === "receipt") return saveReceipt(tx, newId(), body, context.actor);
      return createInvoiceDraft(
        tx,
        { docType, ...(await invoiceInput(tx, body)) },
        { ...context, api: true },
      );
    }),
});

async function lockDraft(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM api_receipt_draft WHERE id=${id} FOR UPDATE`;
  const draft = await tx.apiReceiptDraft.findUnique({ where: { id } });
  if (draft) {
    if (draft.issuedAt) throw new ApiError("rejected", "発行済みの書類は変更できません");
    return receiptBody.parse(draft.body);
  }
  if (!(await tx.invoice.findUnique({ where: { id }, select: { id: true } }))) return missing();
  return null;
}

const update = defineOperation({
  ...write,
  method: "PATCH",
  name: "invoices.update",
  summary: "下書きの変更",
  path: "/invoices/{id}",
  input: fields.partial().extend({ id }),
  output: result,
  async run(tx, { id, ...patch }, context) {
    const receipt = await lockDraft(tx, id);
    if (receipt) return saveReceipt(tx, id, { ...receipt, ...patch }, context.actor, receipt);
    const locked = await lockInvoiceForWrite(tx, id);
    if (!draftType.safeParse(locked.docType).success)
      throw new ApiError("rejected", "この書類は請求の画面で変更してください");
    const current = await loadInvoiceDraftInput(tx, id);
    if (!current) return missing();
    const { revenueAccountCode, segmentCode, ...rest } = invoiceBody.partial().parse(patch);
    const input: InvoiceDraftUpdateInput = {
      ...current.values,
      lines: current.values.lines.map((item) =>
        item.kind === "text"
          ? { kind: "text" as const, name: item.name, date: item.date }
          : { ...item, kind: "amount" as const },
      ),
      ...rest,
      revenueAccountId:
        revenueAccountCode === undefined
          ? current.values.revenueAccountId
          : await accountIdOf(tx, revenueAccountCode, "revenueAccountCode"),
      segmentId:
        segmentCode === undefined
          ? current.values.segmentId
          : await segmentIdOf(tx, segmentCode, "segmentCode"),
    };
    return updateInvoiceDraft(tx, id, input, { ...context, api: true });
  },
});

const issue = defineOperation({
  ...write,
  method: "POST",
  name: "invoices.issue",
  summary: "書類の発行",
  path: "/invoices/{id}/issue",
  input: z.strictObject({ id }),
  output: result,
  async run(tx, { id }, context) {
    const receipt = await lockDraft(tx, id);
    const type = receipt ? "receipt" : (await lockInvoiceForWrite(tx, id)).docType;
    if (!draftType.safeParse(type).success)
      throw new ApiError("rejected", "この書類は請求の画面で発行してください");
    if ((await getDocumentApprovalTypes(tx)).includes(type))
      throw new ApiError("rejected", "この書類は本人の画面で申請し、承認して発行してください");
    if (!receipt) return issueInvoice(tx, id, { ...context, api: true });
    const issued = await issueStandaloneReceipt(tx, receiptInput(id, receipt), context);
    await tx.apiReceiptDraft.update({ where: { id }, data: { issuedAt: issued.issuedAt } });
    return issued;
  },
});
async function checkCard(db: Db, { id }: { id: string }, context: { actor: string }) {
  const state = await checkInvoiceCardPayment(db, id, context);
  if (state === "recorded" || state === "review")
    throw new ApiError("conflict", "カードで支払われています。請求書の状態を確認してください");
}

const cancel = defineOperation({
  ...write,
  method: "POST",
  name: "invoices.void",
  summary: "請求書の無効化（カードで支払済みの場合は 409）",
  path: "/invoices/{id}/void",
  input: z.strictObject({ id, reason: z.string().trim().min(1).max(500) }),
  output: result,
  prepare: checkCard,
  async run(tx, { id, reason }, context) {
    const invoice = await tx.invoice.findUnique({ where: { id }, select: { docType: true } });
    if (invoice?.docType !== "invoice") return missing();
    return voidInvoice(tx, id, { reason }, context);
  },
});

const payment = defineOperation({
  ...write,
  method: "POST",
  name: "invoices.record_payment",
  summary: "入金の記録（カードで支払済みの場合は 409）",
  prepare: checkCard,
  path: "/invoices/{id}/payments",
  input: z.strictObject({ id, paidOn: date, walletId: id, amount: yen, fee: yen.optional() }),
  output: result,
  async run(tx, { id, paidOn, walletId, amount, fee }, context) {
    if (!(await tx.invoice.findUnique({ where: { id }, select: { id: true } }))) return missing();
    return recordInvoicePayment(
      tx,
      id,
      {
        paidOn,
        walletId,
        amount: String(amount),
        fee: fee === undefined ? undefined : String(fee),
      },
      context,
    );
  },
});
const itemFields = z.strictObject({
  name: z.string(),
  code: z.string().nullable().optional(),
  unitPrice: z.string().nullable().optional(),
  pricesIncludeTax: z.boolean().nullable().optional(),
  unit: z.string().nullable().optional(),
  taxCategoryCode: z.string(),
  isActive: z.boolean().optional(),
});
const itemOutput = itemFields
  .required()
  .extend({ id, updatedAt: z.iso.datetime() })
  .meta({ id: "InvoiceItem" });
const itemWrite = { ...write, entity: "invoice_item", output: result };
const itemList = defineOperation({
  ...read,
  name: "invoices.items_list",
  summary: "品目の一覧",
  path: "/invoice-items",
  input: z.strictObject({ ...pageInput, query: z.string().optional() }),
  output: pageOutput(itemOutput),
  async run(db, input) {
    const items = await listInvoiceItems(db, input.query);
    return pageOf(
      items.map(({ createdAt: _, ...item }) => ({
        ...item,
        updatedAt: item.updatedAt.toISOString(),
      })),
      input,
      (item) => item.id,
    );
  },
});
const itemGet = defineOperation({
  ...read,
  name: "invoices.items_get",
  summary: "品目の詳細",
  path: "/invoice-items/{id}",
  input: z.strictObject({ id }),
  output: itemOutput,
  async run(db, { id }) {
    const item = await getInvoiceItem(db, id);
    if (!item) throw new ApiError("not_found", "品目が見つかりません");
    const { createdAt: _, ...values } = item;
    return { ...values, updatedAt: item.updatedAt.toISOString() };
  },
});
const itemCreate = defineOperation({
  ...itemWrite,
  name: "invoices.items_create",
  summary: "品目の登録",
  method: "POST",
  path: "/invoice-items",
  status: 201,
  input: itemFields,
  async run(tx, input, context) {
    return { id: (await saveInvoiceItem(tx, input, context.actor)).id };
  },
});
const itemUpdate = defineOperation({
  ...itemWrite,
  name: "invoices.items_update",
  summary: "品目の変更",
  method: "PATCH",
  path: "/invoice-items/{id}",
  input: itemFields.partial().extend({ id }),
  async run(tx, { id, ...patch }, context) {
    if (!(await getInvoiceItem(tx, id))) throw new ApiError("not_found", "品目が見つかりません");
    await saveInvoiceItem(tx, patch, context.actor, id);
    return { id };
  },
});

export const invoiceOperations = {
  resource: invoicesResource.resource,
  label: invoicesResource.label,
  operations: [
    list,
    get,
    create,
    update,
    issue,
    payment,
    cancel,
    itemList,
    itemGet,
    itemCreate,
    itemUpdate,
  ],
} as const satisfies OperationGroup;
