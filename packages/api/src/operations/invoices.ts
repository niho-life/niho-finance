import {
  appendAuditLog,
  createInvoiceDraft,
  fromDbDate,
  getDocumentApprovalTypes,
  getInvoiceDetail,
  getReceiptPdfDataById,
  issueInvoice,
  issueStandaloneReceipt,
  listInvoices,
  loadInvoiceDraftInput,
  lockInvoice,
  newId,
  recordInvoicePayment,
  standaloneReceiptSchema,
  todayInJapan,
  updateInvoiceDraft,
  type Db,
  type InvoiceDraftUpdateInput,
  type Tx,
} from "@niho-finance/db";
import {
  CUSTOMER_DOCUMENT_TYPES,
  INVOICE_STATUSES,
  INVOICE_DOC_TYPES,
  type InvoiceRateTotal,
} from "@niho-finance/ledger";
import { z } from "zod";
import { accountIdOf, segmentIdOf } from "../codes";
import { ApiError } from "../errors";
import { dates, externalIdField, pageInput, pageOf, pageOutput, safeYen, yen } from "../fields";
import { defineOperation, type OperationGroup } from "../operation";
import { createNumbered, missing, numbers } from "./books";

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
      walletId: id,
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
    total: safeYen(body.amounts.reduce((sum, item) => sum + BigInt(item.amount), 0n)),
    balance: null,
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
    const rows: Omit<z.output<typeof summary>, "externalId">[] = [];
    if (input.docType !== "receipt") {
      const page = await listInvoices(
        db,
        { type: input.docType ?? "all", partner: input.partnerId, status: "all" },
        1,
        { today: todayInJapan(), pageSize: Number.MAX_SAFE_INTEGER },
      );
      if (page.truncated)
        throw new ApiError("invalid_request", "取引先か書類の種類を指定して件数を絞ってください");
      for (const row of page.rows)
        rows.push({
          id: row.id,
          docType: row.docType,
          status: row.status,
          number: row.status === "draft" ? null : row.number,
          partnerId: row.partnerId,
          title: row.title,
          issueDate: row.issueDate,
          dueDate: row.dueDate,
          total: safeYen(row.total),
          balance: row.balance === null ? null : safeYen(row.balance),
        });
    }
    if (!input.docType || input.docType === "receipt") {
      const drafts = await db.apiReceiptDraft.findMany({ where: { issuedAt: null } });

      const receipts = await db.receipt.findMany({
        where: { recipientPartnerId: input.partnerId },
      });
      const issuedIds = new Set(receipts.map((row) => row.id));
      for (const draft of drafts)
        if (!issuedIds.has(draft.id))
          rows.push(draftSummary(draft.id, receiptBody.parse(draft.body)));
      for (const row of receipts)
        rows.push({
          id: row.id,
          docType: "receipt",
          status: row.voidedAt ? "void" : "issued",
          number: row.number,
          partnerId: row.recipientPartnerId,
          title: row.title,
          issueDate: fromDbDate(row.issueDate),
          dueDate: null,
          total: safeYen(row.amount),
          balance: null,
        });
    }
    const matches = rows.filter(
      (row) =>
        (!input.status || row.status === input.status) &&
        (!input.partnerId || row.partnerId === input.partnerId) &&
        (!input.from || row.issueDate >= input.from) &&
        (!input.to || row.issueDate <= input.to) &&
        (input.unpaid === undefined ||
          (input.unpaid === "true") ===
            (row.docType === "invoice" &&
              (row.status === "issued" || row.status === "sent") &&
              row.balance !== null &&
              row.balance > 0)),
    );
    matches.sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.id.localeCompare(a.id));
    const refs = await numbers(
      db,
      context,
      "invoice",
      matches.map((row) => row.id),
    );
    const filtered = matches.filter(
      (row) => !input.externalId || refs.get(row.id) === input.externalId,
    );
    const page = pageOf(filtered, input, (row) => row.id);
    return {
      next: page.next,
      items: page.items.map((row) => ({ ...row, externalId: refs.get(row.id) ?? null })),
    };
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
        id,
        externalId,
        docType: row.docType,
        status: row.status,
        number: row.status === "draft" ? null : row.number,
        partnerId: row.partnerId,
        title: row.title,
        issueDate: row.issueDate,
        dueDate: row.dueDate,
        total: safeYen(row.total),
        balance: row.balance === null ? null : safeYen(row.balance),
        pdf: pdfState(row.status, row.pdfDocumentId),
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
          walletId: p.walletId,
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
  if (before) await tx.apiReceiptDraft.update({ where: { id }, data: { body } });
  else await tx.apiReceiptDraft.create({ data: { id, body } });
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
      return createInvoiceDraft(tx, { docType, ...(await invoiceInput(tx, body)) }, context);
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
    const locked = await lockInvoice(tx, id);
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
    return updateInvoiceDraft(tx, id, input, context);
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
    const type = receipt ? "receipt" : (await lockInvoice(tx, id)).docType;
    if (!draftType.safeParse(type).success)
      throw new ApiError("rejected", "この書類は請求の画面で発行してください");
    if ((await getDocumentApprovalTypes(tx)).includes(type))
      throw new ApiError("rejected", "この書類は本人の画面で申請し、承認して発行してください");
    if (!receipt) return issueInvoice(tx, id, context);
    const issued = await issueStandaloneReceipt(tx, receiptInput(id, receipt), context);
    await tx.apiReceiptDraft.update({ where: { id }, data: { issuedAt: issued.issuedAt } });
    return issued;
  },
});
const payment = defineOperation({
  ...write,
  method: "POST",
  name: "invoices.record_payment",
  summary: "入金の記録",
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
export const invoiceOperations: OperationGroup = {
  resource: "invoices",
  label: "請求書",
  operations: [list, get, create, update, issue, payment],
};
