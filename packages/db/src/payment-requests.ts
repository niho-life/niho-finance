import {
  defaultPayableDueDate,
  purchaseTaxCategoryOfRate,
  taxCategoryCodeOn,
} from "@niho-finance/ledger";
import { z } from "zod";
import { appendAuditLog, toAuditJson, type Db } from "./audit";
import { fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { newEntrySegmentOverride } from "./company-features";
import { SettingsError } from "./errors";
import { normalizeEvidenceNumber } from "./evidence-correspondence";
import { APPROVAL_SKIPPED_LABEL, resolveRequestApproval } from "./expense-approver";
import {
  expenseReportHistory,
  nextExpenseReportStatus,
  type ExpenseReportActor,
} from "./expense-reports";
import { PREAPPROVAL_SUMMARY, requirePreapprovalHandoff } from "./preapproval-links";
import { newId } from "./ids";
import { PAYMENT_REQUEST_NOTIFICATION_PREFIX, queueNotification } from "./notifications";
import { assertInvoiceAvailable } from "./payment-request-identity";
import { cancelPayable, getPayableDetail, registerPayable } from "./payables";
import { parseDocumentExtraction } from "./reading";
import {
  idField,
  optionalDate,
  optionalIdField,
  optionalText,
  positiveYen,
  requiredDate,
  requiredText,
} from "./schemas/fields";
import type { Partner, PaymentRequest, Prisma } from "./prisma";
import { lockSettings, runInTransaction } from "./transaction";

const editable = (status: string) => status === "draft" || status === "returned";
const accounting = (actor: ExpenseReportActor) =>
  actor.role === "owner" || actor.role === "accountant";

function readTaxCategory(
  reading: NonNullable<ReturnType<typeof parseDocumentExtraction>>["reading"] | undefined,
) {
  if (reading?.rates.length !== 1) return null;
  return purchaseTaxCategoryOfRate(reading.rates[0]?.ratePercent);
}

function visible(actor: ExpenseReportActor): Prisma.PaymentRequestWhereInput {
  return accounting(actor)
    ? {}
    : {
        OR: [{ claimantId: actor.id }, { approverId: actor.id, status: { not: "draft" } }],
      };
}

const details = z.object({
  partnerId: idField("取引先"),
  invoiceNumber: optionalText("請求書番号", 100),
  invoiceDate: requiredDate("受領日"),
  dueDate: optionalDate("支払期日"),
  amount: positiveYen("請求額"),
  description: requiredText("内容", 200),
  taxCategoryCode: optionalText("税区分", 40),
  accountId: optionalIdField("科目"),
});

export async function attachPaymentRequestInvoice(
  db: Db,
  documentId: string,
  actor: ExpenseReportActor,
  preapprovalId?: string,
) {
  if (actor.role === "viewer") throw new SettingsError("支払依頼を作成できません");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "paymentRequests");
    const doc = await tx.document.findUnique({ where: { id: documentId } });
    if (!doc || doc.status === "voided" || (doc.kind !== "invoice_in" && doc.kind !== "other")) {
      throw new SettingsError("受領した請求書を選んでください");
    }
    const source = preapprovalId
      ? await requirePreapprovalHandoff(tx, preapprovalId, actor, actor.id, "invoice")
      : null;
    const ownDraft = await tx.paymentRequest.findFirst({
      where: { documentId, claimantId: actor.id, status: { in: ["draft", "returned"] } },
      select: { id: true, preapprovalId: true, description: true, amount: true },
    });
    if (ownDraft) {
      if (source && ownDraft.preapprovalId !== source.id) {
        if (ownDraft.preapprovalId)
          throw new SettingsError("この下書きは別の事前申請に紐づいています");
        const after = await tx.paymentRequest.update({
          where: { id: ownDraft.id },
          data: {
            preapprovalId: source.id,
            description: ownDraft.description || source.title,
            amount: ownDraft.amount ?? source.estimatedAmount,
          },
          select: { preapprovalId: true, description: true, amount: true },
        });
        await appendAuditLog(tx, {
          actor: actor.email,
          action: "payment_request.link_preapproval",
          entity: "payment_request",
          entityId: ownDraft.id,
          before: ownDraft,
          after,
        });
      }
      return ownDraft.id;
    }
    await assertInvoiceAvailable(tx, { documentId, requesterId: actor.id });
    const request = await tx.paymentRequest.create({
      data: {
        id: newId(),
        claimantId: actor.id,
        documentId,
        history: [],
        ...(source
          ? { preapprovalId: source.id, description: source.title, amount: source.estimatedAmount }
          : {}),
      },
    });
    await appendAuditLog(tx, {
      actor: actor.email,
      action: "payment_request.create",
      entity: "payment_request",
      entityId: request.id,
      after: {
        documentId,
        claimantId: actor.id,
        status: request.status,
        preapprovalId: request.preapprovalId,
      },
    });
    return request.id;
  });
}

export async function listPaymentRequests(
  db: Db,
  actor: ExpenseReportActor,
  scope: "visible" | "self_service" = "visible",
) {
  const rows = await db.paymentRequest.findMany({
    where:
      scope === "visible" && accounting(actor)
        ? {}
        : { OR: [{ claimantId: actor.id }, { approverId: actor.id, status: "pending" }] },
    include: {
      claimant: { select: { name: true } },
      partner: { select: { name: true } },
      document: { select: { originalName: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return Promise.all(
    rows.map(async (row) => {
      if (row.status !== "payable") return row;
      const payable = await getPayableDetail(db, row.documentId, { today: todayInJapan() });
      const status =
        !payable ||
        payable.registration.id !== row.registrationEntryId ||
        payable.state === "cancelled"
          ? ("void" as const)
          : payable.state === "paid"
            ? ("paid" as const)
            : row.status;
      return { ...row, status };
    }),
  );
}

export async function getPaymentRequest(db: Db, id: string, actor: ExpenseReportActor) {
  const row = await db.paymentRequest.findFirst({
    where: { id, ...visible(actor) },
    include: {
      claimant: { select: { name: true } },
      approver: { select: { name: true } },
      preapproval: { select: PREAPPROVAL_SUMMARY },
      document: {
        select: {
          id: true,
          originalName: true,
          extraction: true,
          txnDate: true,
          partnerId: true,
          amount: true,
          evidenceNumber: true,
          storageKey: true,
          mime: true,
        },
      },
      partner: { select: { name: true } },
    },
  });
  if (!row) return null;
  const reading = parseDocumentExtraction(row.document.extraction)?.reading;
  const matches =
    !row.document.partnerId && reading?.issuerName
      ? await db.partner.findMany({
          where: {
            isActive: true,
            mergedIntoId: null,
            OR: [{ name: reading.issuerName }, { legalName: reading.issuerName }],
          },
          select: { id: true },
          take: 2,
        })
      : [];
  const payable = row.registrationEntryId
    ? await getPayableDetail(db, row.documentId, { today: todayInJapan() })
    : null;
  const state =
    row.status !== "payable"
      ? row.status
      : !payable ||
          payable.registration.id !== row.registrationEntryId ||
          payable.state === "cancelled"
        ? "void"
        : payable.state === "paid"
          ? "paid"
          : row.status;
  return {
    ...row,
    status: state,
    payable: accounting(actor) ? payable : null,
    latestPayment: payable?.payments.at(-1) ?? null,
    preset: {
      partnerId:
        row.partnerId ?? row.document.partnerId ?? (matches.length === 1 ? matches[0]!.id : ""),
      partnerName: row.partner?.name ?? reading?.issuerName ?? "",
      invoiceNumber:
        row.invoiceNumber ?? row.document.evidenceNumber ?? reading?.documentNumber ?? "",
      invoiceDate:
        fromDbDateOrNull(row.invoiceDate ?? row.document.txnDate) ?? reading?.transactionDate ?? "",
      dueDate: fromDbDateOrNull(row.dueDate) ?? reading?.dueDate ?? "",
      amount: String(row.amount ?? row.document.amount ?? reading?.totalAmount ?? ""),
    },
  };
}

async function postApprovedRequest(
  tx: Db,
  row: PaymentRequest & { partner: Partner | null },
  actor: ExpenseReportActor,
) {
  const invoiceDate = fromDbDateOrNull(row.invoiceDate);
  if (!row.partner || !row.amount || !invoiceDate || !row.taxCategoryCode)
    throw new SettingsError("請求書の項目を確認してください");
  const partner = row.partner.mergedIntoId
    ? await tx.partner.findUniqueOrThrow({ where: { id: row.partner.mergedIntoId } })
    : row.partner;
  const accountId =
    row.accountId ??
    partner.defaultAccountId ??
    (
      await tx.account.findUniqueOrThrow({
        where: { code: partner.isIndividual ? "5110" : "5100" },
        select: { id: true },
      })
    ).id;
  const registered = await registerPayable(
    tx,
    {
      documentId: row.documentId,
      partnerId: partner.id,
      invoiceDate,
      dueDate: fromDbDateOrNull(row.dueDate) ?? "",
      amount: row.amount,
      accountId,
      taxCategoryCode: row.taxCategoryCode,
      description: row.description,
      segmentId: row.segmentId ?? "",
      walletId: "",
    },
    { actor: actor.email, paymentRequestId: row.id, invoiceNumber: row.invoiceNumber },
  );
  return registered.entry.id;
}

export async function savePaymentRequest(
  db: Db,
  id: string,
  input: unknown,
  actor: ExpenseReportActor,
  submit: boolean,
) {
  const data = details.parse(input);
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "paymentRequests");
    const row = await tx.paymentRequest.findFirst({ where: { id, claimantId: actor.id } });
    if (!row || !editable(row.status)) throw new SettingsError("編集できる依頼を選んでください");
    const partner = await tx.partner.findFirst({
      where: { id: data.partnerId, isActive: true, mergedIntoId: null },
    });
    if (!partner) throw new SettingsError("取引先を選んでください", { field: "partnerId" });
    if (data.invoiceDate > todayInJapan())
      throw new SettingsError("請求書を受領した日を入力してください", { field: "invoiceDate" });
    const dueDate =
      data.dueDate ??
      defaultPayableDueDate(
        data.invoiceDate,
        partner.paymentClosingDay && partner.paymentDueMonths !== null && partner.paymentDueDay
          ? {
              closingDay: partner.paymentClosingDay,
              dueMonths: partner.paymentDueMonths,
              dueDay: partner.paymentDueDay,
            }
          : null,
      );
    if (dueDate < data.invoiceDate)
      throw new SettingsError("支払期日は受領日以後にしてください", { field: "dueDate" });
    const invoiceNumber = normalizeEvidenceNumber(data.invoiceNumber);
    await assertInvoiceAvailable(tx, {
      documentId: row.documentId,
      partnerId: partner.id,
      invoiceNumber,
      requestId: id,
      requesterId: actor.id,
    });
    const claimant = await tx.user.findUniqueOrThrow({
      where: { id: actor.id },
      select: { defaultSegmentId: true },
    });
    const commonSegment = await newEntrySegmentOverride(tx);
    const segment = commonSegment
      ? null
      : await tx.segment.findFirst({
          where: {
            isActive: true,
            ...(claimant.defaultSegmentId
              ? { id: claimant.defaultSegmentId }
              : { code: "corporate" }),
          },
          select: { id: true },
        });
    const segmentId = commonSegment ?? segment?.id;
    if (submit && !segmentId) throw new SettingsError("有効なセグメントを選んでください");
    if (submit) await lockSettings(tx, "users");
    const approval = submit ? await resolveRequestApproval(tx, actor.id) : null;
    const skipped = approval?.kind === "skipped";
    const status = approval ? (skipped ? "payable" : "pending") : row.status;
    const savedTaxCategory =
      data.taxCategoryCode ?? (row.partnerId === partner.id ? row.taxCategoryCode : null);
    const extraction = savedTaxCategory
      ? null
      : (
          await tx.document.findUniqueOrThrow({
            where: { id: row.documentId },
            select: { extraction: true },
          })
        ).extraction;
    const taxCategoryCode =
      savedTaxCategory ??
      readTaxCategory(parseDocumentExtraction(extraction)?.reading) ??
      // No screen of the request shows it, so a saved 8% stays (02 §3).
      taxCategoryCodeOn(partner.defaultTaxCategoryCode ?? "purchase_10", {
        date: data.invoiceDate,
        origin: "saved",
      });
    const stored = await tx.paymentRequest.update({
      where: { id },
      data: {
        ...data,
        partnerId: partner.id,
        invoiceNumber,
        invoiceDate: toDbDate(data.invoiceDate),
        dueDate: toDbDate(dueDate),
        taxCategoryCode,
        accountId: data.accountId ?? partner.defaultAccountId,
        status,
        approverId: approval ? approval.approverId : row.approverId,
        approvalSkipped: approval ? skipped : row.approvalSkipped,
        segmentId,
        submittedAt: submit ? new Date() : row.submittedAt,
        history: toAuditJson([
          ...expenseReportHistory(row.history),
          {
            action: submit ? "申請" : "下書きを編集",
            by: actor.email,
            at: new Date().toISOString(),
          },
          ...(skipped
            ? [{ action: APPROVAL_SKIPPED_LABEL, by: actor.email, at: new Date().toISOString() }]
            : []),
        ]),
      },
    });
    const registrationEntryId = skipped
      ? await postApprovedRequest(tx, { ...stored, partner }, actor)
      : stored.registrationEntryId;
    if (approval?.kind === "approval") {
      await queueNotification(tx, {
        recipientId: approval.approverId,
        resourceId: id,
        kind: "approval_requested",
        eventKey: `${PAYMENT_REQUEST_NOTIFICATION_PREFIX}${id}:${expenseReportHistory(stored.history).length}`,
      });
    }
    if (skipped) {
      await tx.paymentRequest.update({ where: { id }, data: { registrationEntryId } });
    }
    await appendAuditLog(tx, {
      actor: actor.email,
      action: submit ? "payment_request.submit" : "payment_request.update",
      entity: "payment_request",
      entityId: id,
      before: row,
      after: { ...stored, registrationEntryId },
      reason: skipped ? APPROVAL_SKIPPED_LABEL : null,
    });
  });
}

const commandSchema = z.enum(["approve", "return", "reject", "void"]);
export async function transitionPaymentRequest(
  db: Db,
  id: string,
  command: unknown,
  comment: unknown,
  actor: ExpenseReportActor,
) {
  const action = commandSchema.parse(command);
  const reason = z.string().trim().max(500).parse(comment);
  if (action !== "approve" && !reason) throw new SettingsError("理由を書いてください");
  return runInTransaction(db, async (tx) => {
    await lockSettings(tx, "paymentRequests");
    const row = await tx.paymentRequest.findFirst({
      where: { id, ...visible(actor) },
      include: { partner: true },
    });
    if (!row) throw new SettingsError("依頼が見つかりません");
    const status = nextExpenseReportStatus(row.status, action, {
      requester: row.claimantId === actor.id,
      approver: row.approverId === actor.id && row.claimantId !== actor.id,
      accounting: accounting(actor),
    });
    if (!status) throw new SettingsError("この状態の依頼は操作できません");
    let registrationEntryId = row.registrationEntryId;
    if (action === "approve") {
      registrationEntryId = await postApprovedRequest(tx, row, actor);
    }
    if (action === "void" && row.status === "payable") {
      await cancelPayable(tx, row.documentId, { reason }, { actor: actor.email });
    }
    const updated = await tx.paymentRequest.update({
      where: { id },
      data: {
        status,
        registrationEntryId,
        history: toAuditJson([
          ...expenseReportHistory(row.history),
          {
            action: { approve: "承認", return: "差戻し", reject: "却下", void: "取消" }[action],
            at: new Date().toISOString(),
            by: actor.email,
            ...(reason ? { reason } : {}),
          },
        ]),
      },
    });
    if (row.status === "pending") {
      const skipped = await tx.notification.updateMany({
        where: {
          kind: "approval_requested",
          resourceId: id,
          eventKey: { startsWith: PAYMENT_REQUEST_NOTIFICATION_PREFIX },
          status: "pending",
        },
        data: { status: "skipped" },
      });
      if (skipped.count && row.approverId) {
        await appendAuditLog(tx, {
          actor: actor.email,
          action: "notification.skipped",
          entity: "notification",
          after: { recipientId: row.approverId, count: skipped.count },
          reason: "支払依頼の承認待ちが終了",
        });
      }
    }
    if (action === "return" || action === "reject") {
      await queueNotification(tx, {
        recipientId: row.claimantId,
        resourceId: id,
        kind: action === "return" ? "expense_returned" : "expense_rejected",
        detail: reason.split("\n")[0],
        eventKey: `${PAYMENT_REQUEST_NOTIFICATION_PREFIX}${id}:${expenseReportHistory(updated.history).length}`,
      });
    } else if (
      action === "void" &&
      row.status === "payable" &&
      accounting(actor) &&
      row.claimantId !== actor.id
    ) {
      await queueNotification(tx, {
        recipientId: row.claimantId,
        resourceId: id,
        kind: "expense_cancelled",
        detail: reason.split("\n")[0],
        eventKey: `${PAYMENT_REQUEST_NOTIFICATION_PREFIX}${id}:${expenseReportHistory(updated.history).length}`,
      });
    }
    await appendAuditLog(tx, {
      actor: actor.email,
      action: `payment_request.${action}`,
      entity: "payment_request",
      entityId: id,
      before: { status: row.status },
      after: { status: updated.status, registrationEntryId, reason },
    });
  });
}
