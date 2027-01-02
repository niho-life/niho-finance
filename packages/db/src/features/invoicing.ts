import { features } from "./index";
import { deliveryActions } from "./document-delivery-actions";
import { trialBalancesForBackup } from "../backup-trial-balance";
import { seedAccounting } from "../seed-accounting";
import { invoicePageSetting } from "../invoice-pages";
import { billingDocuments } from "../sales";
import { CARD_LINK_ERROR } from "../invoice-card-links";
import {
  activeInvoiceItems,
  listActionInvoices,
  defaultInvoiceTaxCategory,
  insertInvoiceDraft,
  loadBillingSettings,
  billingTerms,
  requireInvoicePartner,
} from "../invoices";
import { invoiceDraftSchema } from "../schemas/invoicing";
import { listDocumentPresets } from "../document-presets";
import { SettingsError } from "../errors";
import { listDueRecurringInvoices } from "../recurring-invoices";
import { defaultDueDate, INVOICE_DOC_TYPE_LABELS } from "@niho-finance/ledger";
import { fromDbDate } from "../dates";
import type { ActionItem } from "../action-center";
import type { Feature } from "./types";
import { accountingSetup } from "./accounting-setup";
export const invoicing: Feature = {
  keys: ["invoicing"],
  async invoiceItems(db) {
    const company = await db.company.findFirst({
      orderBy: { createdAt: "asc" },
      select: { invoicingEnabled: true },
    });
    return company?.invoicingEnabled ? activeInvoiceItems(db) : [];
  },
  async draftInvoice(tx, input, options) {
    const partner = await requireInvoicePartner(tx, input.partnerId);
    const terms = billingTerms(partner, await loadBillingSettings(tx));
    const due = defaultDueDate("invoice", input.revenueDate, terms);
    const dueDate =
      due && due < input.issueDate ? defaultDueDate("invoice", input.issueDate, terms) : due;
    const parsed = invoiceDraftSchema.safeParse({
      ...input,
      docType: "invoice",
      dueDate,
      pricesIncludeTax: false,
      note: (await listDocumentPresets(tx)).invoice?.note ?? null,
      lines: input.lines.map((line) => ({
        ...line,
        quantity: "1",
        taxCategoryCode: defaultInvoiceTaxCategory,
      })),
    });
    if (!parsed.success) throw new SettingsError(parsed.error.issues[0]!.message);
    return insertInvoiceDraft(tx, parsed.data, options);
  },
  async onCustomerErase(tx, { dealIds, partnerIds, emails }) {
    const linked = { some: { dealId: { in: dealIds } } };
    const invoice = {
      OR: [
        { partnerId: { in: partnerIds } },
        { dealLinks: linked },
        { purchaseLinks: linked },
        { recurringInvoice: { dealLinks: linked } },
      ],
    };
    const addresses = new Set(emails.map((email) => email.toLowerCase()));
    const related = await tx.customerMailDelivery.findMany({
      where: {
        OR: [
          { invoice },
          {
            receipt: {
              OR: [
                { recipientPartnerId: { in: partnerIds } },
                { invoice },
                { journalEntry: { dealLinks: linked } },
              ],
            },
          },
        ],
      },
      select: { id: true },
    });
    const linkedIds = new Set(related.map((row) => row.id));
    const rows = await tx.$queryRaw<
      { id: string; to: string[]; cc: string[]; failedTo: string[]; reasons: string[] }[]
    >`
      SELECT id, "to", cc, failed_to AS "failedTo", reasons FROM customer_mail_delivery
      WHERE id = ANY(${[...linkedIds]}::uuid[])
        OR EXISTS (SELECT 1 FROM unnest("to" || cc) AS email WHERE lower(email) = ANY(${[...addresses]}::text[]))
      FOR UPDATE`;
    for (const row of rows) {
      const keep = (email: string) => !linkedIds.has(row.id) && !addresses.has(email.toLowerCase());
      const failedTo = row.failedTo.filter(keep);
      await tx.customerMailDelivery.update({
        where: { id: row.id },
        data: {
          to: row.to.filter(keep),
          cc: row.cc.filter(keep),
          failedTo,
          reasons: row.reasons.filter((_, index) => keep(row.failedTo[index]!)),
          ...(failedTo.length ? {} : { resolvedAt: new Date() }),
        },
      });
    }
  },
  partnerInvoices: (db, partnerId) => db.invoice.count({ where: { partnerId } }),
  invoices: listActionInvoices,
  billingDocuments,
  async *actions(db, today, options) {
    if (options.commentRole === "viewer") return;
    const items: ActionItem[] = [];
    const invoices = options.invoices ?? [];
    const recurringInvoices = await listDueRecurringInvoices(db, { today });
    for (const invoice of invoices) {
      const draft = invoice.status === "draft";
      const unsent = invoice.status === "issued" && !invoice.sentAt;
      const overdue =
        invoice.docType === "invoice" && invoice.overdue && (invoice.balance ?? 0n) > 0n;
      const missingCardLink = !draft && invoice.missingCardLink;
      if (!draft && !unsent && !overdue && !missingCardLink) continue;
      const href = `/sales/invoices/${invoice.id}`;
      const convertToInvoice = invoice.docType === "quote" && unsent;
      items.push({
        key: `invoice:${invoice.id}`,
        kind: "invoice",
        salesDocumentType: invoice.docType,
        ...(convertToInvoice
          ? {
              convertToInvoiceHref: `/invoices/new?type=invoice&from=${encodeURIComponent(invoice.id)}`,
            }
          : {}),
        category: "sales",
        date: invoice.issueDate,
        dueDate: draft
          ? null
          : invoice.docType === "invoice" && invoice.status !== "paid"
            ? invoice.dueDate
            : null,
        title:
          invoice.title ||
          (draft ? `${INVOICE_DOC_TYPE_LABELS[invoice.docType]}の下書き` : invoice.number),
        partner: invoice.partnerName,
        detail: draft ? null : invoice.number,
        amount: overdue ? invoice.balance : invoice.total,
        status: missingCardLink
          ? CARD_LINK_ERROR
          : overdue
            ? unsent
              ? "期限超過・送付待ち"
              : "入金期限超過"
            : draft
              ? "下書き"
              : "送付待ち",
        label: missingCardLink
          ? "請求書を開く"
          : draft
            ? "発行内容を確認"
            : overdue
              ? "請求書を開く"
              : "送付を確認",
        href: missingCardLink ? href : draft ? `${href}/edit` : `${href}#invoice-sending`,
      });
    }
    const invoiceRows = items.splice(0);
    yield invoiceRows;
    if (!features.some((feature) => feature.statements)) items.push(...(await deliveryActions(db)));
    // A due date whose draft could not be made is in `recurringInvoices` with its reason.
    const automationProblems = await db.recurringInvoiceRun.findMany({
      where: {
        OR: [
          { reason: { not: null } },
          { stage: "sending", updatedAt: { lt: new Date(Date.now() - 20 * 60_000) } },
        ],
      },
      include: {
        recurringInvoice: { select: { name: true } },
        invoice: {
          select: { status: true, sentAt: true, pdfDocumentId: true, mailAttemptStatus: true },
        },
      },
    });
    for (const run of automationProblems) {
      if (!run.invoice || run.invoice.status === "void" || run.invoice.sentAt) continue;
      // A payment settles the invoice, not a mail whose result is unknown.
      if (
        run.invoice.status === "paid" &&
        !["processing", "uncertain"].includes(run.invoice.mailAttemptStatus ?? "")
      )
        continue;
      if (run.stage === "draft" && run.invoice.status !== "draft") continue;
      if (run.stage === "issued" && run.automation === "issue" && run.invoice.pdfDocumentId)
        continue;
      const problem = {
        status: "自動の請求を確認",
        detail:
          run.reason ??
          (run.automation === "send"
            ? "メールの送付結果を確認してください"
            : "PDF の保存を確認してください"),
        tone: "warn" as const,
      };
      // One invoice is one item: its own draft or unsent item carries the reason.
      const own = invoiceRows.find((item) => item.key === `invoice:${run.invoiceId}`);
      if (own) {
        if (own.status === CARD_LINK_ERROR) continue;
        Object.assign(own, problem);
        continue;
      }
      items.push({
        key: `recurring-invoice-run:${run.id}`,
        category: "sales",
        kind: "problem",
        salesDocumentType: "invoice",
        date: fromDbDate(run.date),
        title: run.recurringInvoice.name,
        ...problem,
        label: "請求書を開く",
        href: `/invoices/${run.invoiceId}`,
      });
    }
    for (const item of recurringInvoices) {
      items.push({
        key: `recurring-invoice:${item.key}`,
        kind: "invoice",
        category: "sales",
        date: item.date,
        dueDate: item.date,
        title: item.title || item.name,
        partner: item.partnerName,
        amount: item.total,
        status: item.reason ? "自動の請求を確認" : "定期請求を作成",
        ...(item.reason ? { detail: item.reason, tone: "warn" as const } : {}),
        label: "下書きを作成",
        href: "/sales/invoices/recurring/due",
      });
    }
    if (await invoicePageSetting(db)) {
      const failed = await db.invoicePageReceiptRequest.findMany({
        where: {
          state: "failed",
          page: { invoice: { status: "paid", receipts: { none: { voidedAt: null } } } },
        },
        select: {
          requestedAt: true,
          invoiceId: true,
          page: { select: { invoice: { select: { number: true } } } },
        },
      });
      for (const row of failed)
        items.push({
          key: `invoice-page-receipt:${row.invoiceId}`,
          category: "sales",
          kind: "invoice",
          date: fromDbDate(row.requestedAt),
          title: row.page.invoice.number,
          status: "領収書の依頼を確認",
          label: "請求書を開く",
          href: `/invoices/${row.invoiceId}`,
        });
    }
    if (options.expenseApprovalActorId) {
      const pendingIssues = await db.documentIssueApproval.findMany({
        where: { approverId: options.expenseApprovalActorId, status: "pending" },
        select: { id: true, title: true, issueDate: true, requestedBy: { select: { name: true } } },
      });
      for (const row of pendingIssues)
        items.push({
          key: `document-issue-approval:${row.id}`,
          category: "sales",
          kind: "invoice",
          date: fromDbDate(row.issueDate),
          title: row.title,
          partner: row.requestedBy.name,
          status: "発行の承認待ち",
          label: "申請を確認",
          href: `/me/issue-requests/${row.id}`,
        });
    }
    yield items;
  },
  setup: accountingSetup,
  seed: seedAccounting,
  trialBalances: trialBalancesForBackup,
  async openWork(db) {
    return {
      invoicing: await db.invoice.count({
        where: { docType: "invoice", status: { in: ["draft", "issued", "sent"] } },
      }),
    };
  },
};
