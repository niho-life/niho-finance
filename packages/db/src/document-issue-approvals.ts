import { INVOICE_DOC_TYPE_LABELS, isSupplierDocument } from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { todayInJapan, toDbDate } from "./dates";
import { ApprovalIssueDateClosed } from "./document-approval-guards";
import { documentPresetTypes, type DocumentPresetType } from "./document-presets";
import { SettingsError, isUniqueViolation } from "./errors";
import { APPROVAL_SKIPPED_LABEL, resolveRequestApproval } from "./expense-approver";
import { newId } from "./ids";
import {
  createInvoiceDraft,
  loadBillingSettings,
  billingTerms,
  getInvoiceDetail,
  issueInvoice,
  loadInvoiceDraftInput,
  lockInvoiceForWrite,
  updateInvoiceDraft,
} from "./invoices";
import { invoicePaymentSettings } from "./invoice-payment-settings";
import { queueNotification } from "./notifications";
import type { DocumentIssueApproval } from "./prisma";
import {
  getInvoiceReceipts,
  getReceiptPdfDataById,
  getSaleReceiptCandidate,
  issueReceipt,
  issueSaleReceipt,
  listSaleReceiptCandidates,
} from "./receipts";
import { receiptAmount } from "./receipts";
import { receiptIssueSchema } from "./schemas/invoicing";
import { requireCompanyRow } from "./settings-read";
import {
  createPaymentNoticeDraft,
  listPaymentNoticeSources,
  type PaymentNoticeSource,
} from "./supplier-documents";
import { lockSettings, runInTransaction, type Tx } from "./transaction";

interface Applicant {
  id: string;
  email: string;
}

const typeSchema = z.enum(documentPresetTypes);
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const reasonSchema = z.string().trim().min(1, "差戻しの理由を入力してください").max(500);
const sourceSchema = z.object({
  kind: z.enum(["invoice", "sale", "document", "manual"]),
  id: idSchema,
});

export async function getDocumentApprovalTypes(db: Db): Promise<DocumentPresetType[]> {
  const company = await db.company.findFirst({
    orderBy: { createdAt: "asc" },
    select: { documentApprovalTypes: true },
  });
  return documentPresetTypes.filter((type) => company?.documentApprovalTypes.includes(type));
}

export async function setDocumentApprovalTypes(db: Db, types: unknown, email: string) {
  const requested = z.array(typeSchema).max(documentPresetTypes.length).parse(types);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "company");
    const current = await requireCompanyRow(tx);
    const next = documentPresetTypes.filter((type) => requested.includes(type));
    if (next.join(",") === current.documentApprovalTypes.join(",")) return;
    await tx.company.update({
      where: { id: current.id },
      data: { documentApprovalTypes: [...next] },
    });
    await appendAuditLog(tx, {
      actor: email,
      action: "company.update",
      entity: "company",
      entityId: current.id,
      before: { documentApprovalTypes: current.documentApprovalTypes },
      after: { documentApprovalTypes: next },
    });
  });
}

async function assertTypeEnabled(db: Db, type: DocumentPresetType) {
  if (!(await getDocumentApprovalTypes(db)).includes(type)) {
    throw new SettingsError("この書類の発行申請は設定されていません");
  }
}

async function listOwnPayables(db: Db, applicant: Applicant) {
  const [docs, manual, rows] = await Promise.all([
    db.document.findMany({
      where: {
        payableEntry: {
          OR: [
            { createdBy: applicant.email },
            { paymentRequests: { some: { claimantId: applicant.id } } },
          ],
        },
      },
      select: { id: true },
    }),
    db.manualOpenTrade.findMany({
      where: {
        direction: "payable",
        voidedAt: null,
        journalEntry: {
          OR: [
            { createdBy: applicant.email },
            { paymentRequests: { some: { claimantId: applicant.id } } },
          ],
        },
      },
      select: { id: true },
    }),
    listPaymentNoticeSources(db),
  ]);
  const documentIds = new Set(docs.map(({ id }) => id));
  const manualIds = new Set(manual.map(({ id }) => id));
  return rows.filter(({ kind, id }) =>
    kind === "document" ? documentIds.has(id) : manualIds.has(id),
  );
}

async function ownedInvoiceReceipts(db: Db, applicant: Applicant) {
  return db.invoice.findMany({
    where: {
      docType: "invoice",
      status: "paid",
      OR: [
        { issueApproval: { requestedById: applicant.id } },
        { journalEntry: { createdBy: applicant.email } },
      ],
      receipts: { none: { voidedAt: null } },
    },
    select: { id: true, number: true, title: true, total: true, payments: true },
  });
}

export async function approvalCreationChoices(
  db: Db,
  applicant: Applicant,
  type: DocumentPresetType,
) {
  await assertTypeEnabled(db, type);
  if (type === "payment_notice") {
    return {
      partners: [],
      sources: (await listOwnPayables(db, applicant)).map((row) => ({
        key: `${row.kind}:${row.id}`,
        title: row.title,
        partner: row.partnerName,
        amount: row.amount.toString(),
      })),
    };
  }
  if (type === "receipt") {
    const [invoices, entries, sales] = await Promise.all([
      ownedInvoiceReceipts(db, applicant),
      db.journalEntry.findMany({
        where: { createdBy: applicant.email, status: "posted" },
        select: { id: true },
      }),
      listSaleReceiptCandidates(db),
    ]);
    const entryIds = new Set(entries.map(({ id }) => id));
    return {
      partners: [],
      sources: [
        ...invoices
          .filter((row) => receiptAmount(row) > 0n)
          .map((row) => ({
            key: `invoice:${row.id}`,
            title: row.title ?? row.number,
            partner: row.number,
            amount: receiptAmount(row).toString(),
          })),
        ...sales
          .filter(({ id }) => entryIds.has(id))
          .map((row) => ({
            key: `sale:${row.id}`,
            title: row.description,
            partner: row.recipientName ?? "",
            amount: row.amount.toString(),
          })),
      ],
    };
  }
  const partners = await db.partner.findMany({
    where: {
      isActive: true,
      mergedIntoId: null,
      kind: isSupplierDocument(type) ? { in: ["vendor", "both"] } : { not: "vendor" },
    },
    select: {
      id: true,
      name: true,
      billingClosingDay: true,
      billingDueMonths: true,
      billingDueDay: true,
    },
    orderBy: { name: "asc" },
  });
  const billing = await loadBillingSettings(db);
  const payment = type === "invoice" ? await invoicePaymentSettings(db) : null;
  return {
    paymentMethods: payment?.methods,
    cardPaymentAvailable: payment ? !payment.reason : false,
    partners: partners.map((partner) => ({ ...partner, terms: billingTerms(partner, billing) })),
    sources: [],
  };
}

const approvalInfo = {
  requestedBy: { select: { id: true, email: true, name: true } },
  approver: { select: { id: true, email: true, name: true } },
  invoice: { select: { status: true, number: true, total: true } },
  issuedReceipt: { select: { number: true, amount: true } },
} as const;

export async function listDocumentIssueApprovals(db: Db, userId: string) {
  return db.documentIssueApproval.findMany({
    where: { OR: [{ requestedById: userId }, { approverId: userId, status: "pending" }] },
    include: approvalInfo,
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
  });
}

export async function getDocumentIssueApproval(db: Db, id: string, userId: string) {
  const row = await db.documentIssueApproval.findFirst({
    where: {
      id,
      OR: [{ requestedById: userId }, { approverId: userId, status: { not: "draft" } }],
    },
    include: approvalInfo,
  });
  if (!row) return null;
  const [document, values, receipt, paidInvoice, paidSale] = await Promise.all([
    row.invoiceId ? getInvoiceDetail(db, row.invoiceId, { today: todayInJapan() }) : null,
    row.invoiceId ? loadInvoiceDraftInput(db, row.invoiceId) : null,
    row.issuedReceiptId ? getReceiptPdfDataById(db, row.issuedReceiptId) : null,
    row.sourceInvoiceId ? getInvoiceReceipts(db, row.sourceInvoiceId) : null,
    row.journalEntryId ? getSaleReceiptCandidate(db, row.journalEntryId) : null,
  ]);
  return {
    row,
    document,
    values: values?.values ?? null,
    receipt,
    receiptDraft: row.receiptDraft ? receiptIssueSchema.parse(row.receiptDraft) : null,
    receiptSource: paidInvoice?.defaults ?? paidSale,
  };
}

async function lockRequest(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "document_issue_approval" WHERE id = ${id} FOR UPDATE`;
  const row = await tx.documentIssueApproval.findUnique({ where: { id } });
  if (!row) throw new SettingsError("発行申請を開き直してください");
  return row;
}

function assertApplicant(row: DocumentIssueApproval, applicant: Applicant) {
  if (row.requestedById !== applicant.id || (row.status !== "draft" && row.status !== "returned")) {
    throw new SettingsError("編集できる本人の下書きを選び直してください");
  }
}

export async function createDocumentIssueRequest(db: Db, input: unknown, applicant: Applicant) {
  const parsed = z
    .object({
      type: typeSchema,
      source: sourceSchema.optional(),
      values: z.record(z.string(), z.unknown()).default({}),
    })
    .parse(input);
  const { type, source, values } = parsed;
  return runInTransaction(db, async (tx) => {
    await assertTypeEnabled(tx, type);
    const common = { id: newId(), docType: type, requestedById: applicant.id };
    if (type === "receipt") {
      const receipt = receiptIssueSchema.parse(values);
      if (!source || (source.kind !== "invoice" && source.kind !== "sale")) {
        throw new SettingsError("入金済みの元取引を選んでください");
      }
      const { sources } = await approvalCreationChoices(tx, applicant, type);
      const original = sources.find(({ key }) => key === `${source.kind}:${source.id}`);
      if (!original) throw new SettingsError("本人が扱う入金済みの売上を選び直してください");
      const request = await tx.documentIssueApproval.create({
        data: {
          ...common,
          title: original.title,
          issueDate: toDbDate(receipt.issueDate),
          ...(source.kind === "invoice"
            ? { sourceInvoiceId: source.id }
            : { journalEntryId: source.id }),
          receiptDraft: toAuditJson(receipt),
        },
      });
      await appendAuditLog(tx, {
        actor: applicant.email,
        action: "document_issue_approval.create",
        entity: "document_issue_approval",
        entityId: request.id,
        after: { source, receipt },
      });
      return request;
    }
    const options = { actor: applicant.email };
    let invoice;
    if (type === "payment_notice") {
      const payables = await listOwnPayables(tx, applicant);
      const original = payables.find(({ id, kind }) => id === source?.id && kind === source?.kind);
      if (!original) throw new SettingsError("本人が扱う支払予定を選び直してください");
      invoice = await createPaymentNoticeDraft(tx, original satisfies PaymentNoticeSource, options);
    } else {
      invoice = await createInvoiceDraft(
        tx,
        { ...values, docType: type, sourceInvoiceId: "" } as Parameters<
          typeof createInvoiceDraft
        >[1],
        options,
      );
    }
    const record = await tx.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      select: { title: true },
    });
    return tx.documentIssueApproval.create({
      data: {
        ...common,
        title: record.title ?? INVOICE_DOC_TYPE_LABELS[type],
        invoiceId: invoice.id,
        issueDate: toDbDate(invoice.issueDate),
      },
    });
  });
}

export async function saveDocumentIssueRequest(
  db: Db,
  id: string,
  input: unknown,
  applicant: Applicant,
) {
  return runInTransaction(db, async (tx) => {
    const row = await lockRequest(tx, id);
    assertApplicant(row, applicant);
    const values = z.record(z.string(), z.unknown()).parse(input);
    if (row.invoiceId) {
      const draft = await updateInvoiceDraft(
        tx,
        row.invoiceId,
        values as Parameters<typeof updateInvoiceDraft>[2],
        { actor: applicant.email },
      );
      const record = await tx.invoice.findUniqueOrThrow({
        where: { id: draft.id },
        select: { title: true },
      });
      return tx.documentIssueApproval.update({
        where: { id },
        data: { title: record.title ?? row.title, issueDate: toDbDate(draft.issueDate) },
      });
    }
    const receipt = receiptIssueSchema.parse(values);
    const request = await tx.documentIssueApproval.update({
      where: { id },
      data: { issueDate: toDbDate(receipt.issueDate), receiptDraft: toAuditJson(receipt) },
    });
    await appendAuditLog(tx, {
      actor: applicant.email,
      action: "document_issue_approval.update",
      entity: "document_issue_approval",
      entityId: id,
      before: row.receiptDraft,
      after: receipt,
    });
    return request;
  });
}

function approvalAudit(
  db: Db,
  row: DocumentIssueApproval,
  action: string,
  email: string,
  data: unknown,
  reason?: string,
) {
  return appendAuditLog(db, {
    actor: email,
    action: `invoice.approval.${action}`,
    entity: row.invoiceId ? "invoice" : "document_issue_approval",
    entityId: row.invoiceId ?? row.id,
    before: { status: row.status, revision: row.revision },
    after: { requestId: row.id, decision: data },
    reason,
  });
}

async function issueRequestedDocument(tx: Tx, row: DocumentIssueApproval, actor: string) {
  const options = { actor, approvalId: row.id };
  if (row.invoiceId) {
    await issueInvoice(tx, row.invoiceId, options);
    return undefined;
  }
  const input = receiptIssueSchema.parse(row.receiptDraft);
  const receipt = row.sourceInvoiceId
    ? await issueReceipt(tx, row.sourceInvoiceId, input, options)
    : await issueSaleReceipt(tx, row.journalEntryId!, input, options);
  return receipt.id;
}

export async function submitDocumentIssueRequest(
  db: Db,
  id: string,
  applicant: Applicant,
  automatic = false,
) {
  try {
    return await runInTransaction(db, async (tx) => {
      const row = await lockRequest(tx, id);
      assertApplicant(row, applicant);
      await assertTypeEnabled(tx, typeSchema.parse(row.docType));
      if (row.invoiceId) {
        const invoice = await lockInvoiceForWrite(tx, row.invoiceId);
        if (invoice.status !== "draft")
          throw new SettingsError("発行できる下書きを選び直してください");
      } else {
        const candidate = row.sourceInvoiceId
          ? await getInvoiceReceipts(tx, row.sourceInvoiceId)
          : await getSaleReceiptCandidate(tx, row.journalEntryId!);
        if (
          !candidate ||
          ("canIssue" in candidate ? !candidate.canIssue : candidate.currentReceiptId)
        ) {
          throw new SettingsError("元の取引から領収書を発行できるか確認してください");
        }
      }
      await lockSettings(tx, "users");
      const { approverId } = await resolveRequestApproval(tx, applicant.id);
      const revision = row.revision + 1;
      await tx.documentIssueApproval.update({
        where: { id },
        data: { status: "pending", approverId, revision, reason: null },
      });
      if (!approverId && automatic) throw new SettingsError("発行の承認者を設定してください");
      if (!approverId) {
        const receiptId = await issueRequestedDocument(tx, row, applicant.email);
        await tx.documentIssueApproval.update({
          where: { id },
          data: { status: "approved", issuedReceiptId: receiptId, approvalSkipped: true },
        });
        await approvalAudit(
          tx,
          row,
          "submit",
          applicant.email,
          { status: "approved", approverId, approvalSkipped: true, revision, receiptId },
          APPROVAL_SKIPPED_LABEL,
        );
        return { status: "approved" as const, invoiceId: row.invoiceId, receiptId };
      }
      await queueNotification(tx, {
        kind: "document_approval_requested",
        recipientId: approverId,
        resourceId: id,
        eventKey: `${id}:${revision}`,
      });
      await approvalAudit(tx, row, "submit", automatic ? "system" : applicant.email, {
        status: "pending",
        approverId,
        revision,
      });
      return { status: "pending" as const, invoiceId: row.invoiceId, receiptId: undefined };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new SettingsError("同じ元取引の領収書を申請済みです");
    throw error;
  }
}

export async function decideDocumentIssueRequest(
  db: Db,
  id: string,
  decision: { approve: boolean; reason?: string },
  approver: Applicant,
) {
  return runInTransaction(db, async (tx) => {
    const row = await lockRequest(tx, id);
    if (
      row.status !== "pending" ||
      row.approverId !== approver.id ||
      row.requestedById === approver.id
    ) {
      throw new SettingsError("本人に割り当てられた承認待ちの申請を選び直してください");
    }
    let issuedReceiptId: string | undefined;
    let reason = decision.approve ? null : reasonSchema.parse(decision.reason);
    if (decision.approve) {
      try {
        issuedReceiptId = await issueRequestedDocument(tx, row, approver.email);
      } catch (error) {
        if (!(error instanceof ApprovalIssueDateClosed)) throw error;
        reason = error.message;
      }
    }
    const status = reason ? "returned" : "approved";
    await tx.documentIssueApproval.update({
      where: { id },
      data: { status, reason, issuedReceiptId },
    });
    const eventKey = `${id}:${row.revision}`;
    await tx.notification.updateMany({
      where: { kind: "document_approval_requested", resourceId: id, eventKey, status: "pending" },
      data: { status: "skipped" },
    });
    await queueNotification(tx, {
      kind: reason ? "document_approval_returned" : "document_approval_completed",
      recipientId: row.requestedById,
      resourceId: id,
      eventKey,
    });
    await approvalAudit(
      tx,
      row,
      reason ? "return" : "approve",
      approver.email,
      { status, issuedReceiptId },
      reason ?? undefined,
    );
    return { status, reason, invoiceId: row.invoiceId, receiptId: issuedReceiptId };
  });
}
