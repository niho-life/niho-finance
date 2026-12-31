import { listPendingLeaveRequests } from "./leave-requests";
import { paidLeaveWork } from "./paid-leave";
import { attendanceActions } from "./attendance-closing";
import { yearMonthLabel } from "@niho-finance/payroll";
import { listPendingCorrections } from "./workdays";
import { tradeOrigin } from "./trade-origin";
import {
  expenseClosedPeriods,
  expenseReportHistory,
  expenseReportLines,
  isExpenseDateClosed,
} from "./expense-reports";
import { documentSplitSchema, documentSplitCount } from "@niho-finance/reader";
import {
  addDays,
  daysBetween,
  DOCUMENT_KIND_LABELS,
  INVOICE_DOC_TYPE_LABELS,
  PAYABLE_DUE_SOON_DAYS,
  type CalendarDate,
  type InvoiceDocType,
} from "@niho-finance/ledger";
import type { Db } from "./audit";
import { listServiceContractActions, serviceContractCalendarHref } from "./service-contracts";
import {
  laborRenewalHref,
  showLaborRenewals,
  LABOR_INSURANCE_FILING_PATH,
  LABOR_INSURANCE_FILING_PREFIX,
} from "./labor-insurance";
import {
  ELECTRONIC_BOOKS_NOTICE_HREF,
  ELECTRONIC_BOOKS_NOTICE_KEY,
  DEADLINE_WINDOW_DAYS,
  calendarVisible,
  filingCalendarSection,
  FILING_PREPARATION_KEYS,
  visibleDeadline,
  laborNoticeCalendarHref,
} from "./calendar";
import { isPayrollCalendarItem } from "./payroll-privacy";
import { loadCommentActions } from "./comments";
import type { UserRole } from "./prisma";
import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "./dates";
import { loadCardReceiptDefaults } from "./card-receipts";
import { expenseEvidenceDetails } from "./document-expenses";
import {
  listTimestampAttention,
  type TimestampAttention,
  type TimestampSettings,
} from "./document-timestamps";
import { ACTION_EVIDENCE_WHERE, findRecordedPayments } from "./documents";
import { waitForOriginalWhere } from "./evidence-correspondence";
import { expenseEvidenceProblem } from "./evidence-review";
import { listExpenseWaits } from "./expense-waits";
import { formatStatementGap, listStatementCoverage } from "./statement-gaps";
import { invoicePaymentStart } from "@niho-finance/ledger";
import { listActionInvoices } from "./invoices";
import { listManualOpenTrades } from "./manual-trades";
import { listOpenPayables } from "./payables";
import { loadOutgoingMatches } from "./reconcile-outgoing";
import { yearEndReviewActionItems } from "./year-end-self-service";
import { payrollUnconfirmedActions } from "./payroll-edit-draft";
import { getPayrollSettings } from "./payroll-settings";
import { payrollTableActionItems } from "./payroll-table-actions";
import { payrollRevisionActionItems } from "./payroll-filings";
import { residentTaxActionItems } from "./resident-tax";
import { payrollDeliveryActionItems } from "./payroll-delivery";
import { listUnresolvedFeePayables } from "./payable-withholding";
import { listProfileChanges, onboardingActionItems } from "./payroll-onboarding";
import {
  loadReadingProposals,
  loadReadingStates,
  parseDocumentExtraction,
  type ReadingState,
} from "./reading";
import { canResolveReceiptMail } from "./receipt-delivery";
import { listDueRecurringInvoices } from "./recurring-invoices";
import { listDueRecurringOccurrences } from "./recurring-post";
import { payerDirectory } from "./partner-payer-names";
import { listStatementDeposits, matchesDepositPartner } from "./statement-deposits";

import { PENDING_STATEMENT_WORK_WHERE } from "./statements";
import { listPendingStatementMail } from "./statement-mail";

export const ACTION_CATEGORY_LABELS = {
  record: "記録",
  sales: "請求・入金",
  payment: "支払",
  deadline: "期限",
} as const;

export type ActionCategory = keyof typeof ACTION_CATEGORY_LABELS;

type ActionKind =
  | "statement"
  | "document"
  | "receivedInvoice"
  | "deposit"
  | "invoice"
  | "payment"
  | "deadline"
  | "problem"
  | "waiting"
  | "comment";

export interface ActionItem {
  key: string;
  category: ActionCategory;
  kind: ActionKind;
  salesDocumentType?: InvoiceDocType | "receipt";
  convertToInvoiceHref?: string;
  date: CalendarDate | null;
  dueDate?: CalendarDate | null;
  title: string;
  partner?: string | null | undefined;
  detail?: string | null;
  status: string;
  tone?: "ok" | "warn" | "danger";
  amount?: bigint | null;
  /** Precise display-only amount read from a non-JPY document. */
  foreignAmount?: { currency: string; amount: string } | null;
  /** Unsaved values shown with the proposal treatment. */
  estimated?: { date?: boolean; amount?: boolean; partner?: boolean };
  label: string;
  href?: string;
  statementId?: string;
  documentId?: string;
  waitId?: string;
  calendarId?: string;
  walletId?: string;
  canRecordReceipt?: boolean;
  evidence?: EvidenceCandidate[];
}

interface NamedAmount {
  id: string;
  date: CalendarDate | null;
  amount: bigint | null;
  partner: string | null;
  walletKind?: string;
  foreignAmount?: { currency: string; amount: string } | null;
}

interface EvidenceCandidate {
  id: string;
  date: CalendarDate;
  amount: bigint | null;
  foreignAmount?: { currency: string; amount: string } | null;
  title: string | null;
  partner: string | null;
  samePartner: boolean;
  days: number;
}

function normalizedPartner(name: string | null) {
  return name?.normalize("NFKC").trim().replace(/\s+/gu, " ") ?? "";
}

/**
 * First bank withdrawals can have neither a rule nor a transfer candidate yet. The destination
 * wallet kind and an unambiguous bank description are enough to avoid calling that movement a
 * missing receipt; they never settle the statement.
 */
export function isLikelyWalletTransfer(
  description: string,
  sourceKind: string,
  amount: bigint,
  wallets: readonly { kind: string; name: string }[],
): boolean {
  if (amount >= 0n || sourceKind !== "bank") return false;
  const text = description
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s\u3000]/gu, "");
  const hasCashDestination = wallets.some((wallet) => wallet.kind === "cash");
  const cardWallets = wallets.filter((wallet) => wallet.kind === "card");
  const matchesCardName = cardWallets.some((wallet) => {
    const name = wallet.name
      .normalize("NFKC")
      .toUpperCase()
      .replace(/[\s\u3000]/gu, "");
    return name.length >= 2 && text.includes(name);
  });
  const cashWithdrawal =
    hasCashDestination &&
    /ATM|現金/u.test(text) &&
    !/手数料|FEE/u.test(text) &&
    /引出|引き出し|お引出|出金|シュッキン/u.test(text);
  const cardDebit =
    cardWallets.length > 0 &&
    (/カード|クレジット|VISA|JCB|MASTER|AMEX|DINERS/u.test(text) || matchesCardName) &&
    /引落|引き落とし|支払|利用代金|口座振替/u.test(text);
  return cashWithdrawal || cardDebit;
}

/** The two sides are unique within the entire candidate graph, before filtering the list. */
export function matchActionEvidence<T extends NamedAmount & { title: string | null }>(
  statements: readonly NamedAmount[],
  documents: readonly T[],
) {
  const amounts = new Map<bigint, T[]>();
  const foreign = new Set<string>();
  for (const document of documents) {
    if (!document.date) continue;
    if (document.foreignAmount) foreign.add(document.id);
    if (document.amount === null || document.amount <= 0n) continue;
    const bucket = amounts.get(document.amount) ?? [];
    bucket.push(document);
    amounts.set(document.amount, bucket);
  }
  const candidates = new Map<string, EvidenceCandidate[]>();
  const linksPerDocument = new Map<string, number>();
  for (const line of statements) {
    const date = line.date;
    if (line.amount === null || line.amount === 0n || !date) continue;
    const amount = line.amount < 0n ? -line.amount : line.amount;
    const name = normalizedPartner(line.partner);
    const possible = [
      ...(amounts.get(amount) ?? []),
      ...(line.amount < 0n && line.walletKind === "card"
        ? documents.filter((document) => foreign.has(document.id))
        : []),
    ];
    const matches = [...new Map(possible.map((document) => [document.id, document])).values()]
      .flatMap((document) => {
        if (!document.date) return [];
        const days = Math.abs(daysBetween(date, document.date));
        if (days > 7) return [];
        if (days <= 3 && !foreign.has(document.id))
          linksPerDocument.set(document.id, (linksPerDocument.get(document.id) ?? 0) + 1);
        return [
          {
            id: document.id,
            date: document.date,
            amount: document.amount,
            ...(document.foreignAmount ? { foreignAmount: document.foreignAmount } : {}),
            title: document.title,
            partner: document.partner,
            samePartner: name !== "" && name === normalizedPartner(document.partner),
            days,
          },
        ];
      })
      .sort(
        (a, b) =>
          Number(a.days > 3) - Number(b.days > 3) ||
          Number(b.samePartner) - Number(a.samePartner) ||
          a.days - b.days ||
          a.id.localeCompare(b.id),
      );
    if (matches.length) candidates.set(line.id, matches);
  }
  const pairs = new Map<string, EvidenceCandidate>();
  for (const [line, options] of candidates) {
    const regular = options.filter((option) => option.days <= 3 && !option.foreignAmount);
    const only = regular[0];
    if (regular.length === 1 && only && linksPerDocument.get(only.id) === 1) pairs.set(line, only);
  }
  return { candidates, pairs };
}

export function summarizeActionItems(items: readonly ActionItem[]) {
  const counts: Record<ActionCategory, number> = { record: 0, sales: 0, payment: 0, deadline: 0 };
  for (const item of items) counts[item.category] += 1;
  return { total: items.length, counts, urgent: items.slice(0, 3) };
}

function compareActionItems(a: ActionItem, b: ActionItem) {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    if (a.dueDate || b.dueDate) return a.dueDate ? -1 : 1;
  }
  const byDate = (b.date ?? "").localeCompare(a.date ?? "");
  if (byDate) return byDate;
  if (a.key.startsWith("statement:") && b.key.startsWith("statement:")) {
    return b.key.localeCompare(a.key);
  }
  return a.key.localeCompare(b.key);
}

const READING_LABELS: Record<ReadingState, string> = {
  awaiting_original: "原本の保存待ち",
  queued: "読み取り準備中",
  reading: "読み取り中",
  proposed: "読み取り済み",
  needs_review: "読み取りを要確認",
  failed: "読み取れませんでした",
  saved: "読み取り済み",
};

const TIMESTAMP_PROBLEMS: Record<
  Extract<TimestampAttention, { kind: "document" }>["state"],
  string
> = {
  overdue: "タイムスタンプの証明書が届いていません",
  unknown: "タイムスタンプの依頼が届いたか分かりません",
  failed: "タイムスタンプの依頼を送れません",
  rejected: "タイムスタンプを確認できません",
};

function timestampActionItem(entry: TimestampAttention, today: CalendarDate): ActionItem {
  const item = { kind: "problem", category: "record", tone: "warn" } as const;
  if (entry.kind === "quota") {
    return {
      ...item,
      key: "timestamp-quota",
      date: today,
      title: `タイムスタンプを待つ写真 ${entry.waiting} 件`,
      status: "今月の枠を使い切りました",
      label: "証憑を見る",
      href: "/books?tab=evidence",
    };
  }
  return {
    ...item,
    key: `timestamp:${entry.documentId}`,
    date: todayInJapan(entry.requestedAt),
    title: entry.title ?? "撮影した写真",
    status: TIMESTAMP_PROBLEMS[entry.state],
    label: "証憑を確認",
    href: `/books/evidence/${entry.documentId}`,
  };
}

export async function loadActionCenter(
  db: Db,
  today: CalendarDate,
  options: {
    payrollDetail?: boolean;
    commentRole?: UserRole;
    notificationFailures?: number;
    expenseApprovalActorId?: string | undefined;
    showExpenseReportsToPay?: boolean;
    /** Set while タイムスタンプ is on (13 §4.3). */
    timestamp?: TimestampSettings | null;
  } = {},
) {
  const comments = options.commentRole
    ? await loadCommentActions(db, options.commentRole, options)
    : [];
  if (options.commentRole === "viewer") {
    const items = comments.sort(compareActionItems);
    return { items, waiting: [], ...summarizeActionItems(items) };
  }
  const soon = addDays(today, PAYABLE_DUE_SOON_DAYS);
  const [
    lines,
    statementMail,
    documents,
    waits,
    deposits,
    invoices,
    payables,
    manualSales,
    manualPayments,
    claims,
    deadlines,
    years,
    wallets,
    recurringInvoices,
    recurringEntries,
    dueOriginals,
    contractActions,
    coverage,
  ] = await Promise.all([
    db.walletTransaction.findMany({
      where: PENDING_STATEMENT_WORK_WHERE,
      select: {
        id: true,
        txnDate: true,
        amount: true,
        descriptionRaw: true,
        counterpartyRaw: true,
        walletId: true,
        wallet: { select: { name: true, kind: true } },
        _count: {
          select: { documentLinks: { where: { document: { status: { not: "voided" } } } } },
        },
      },
    }),
    db.document.findMany({
      where: { id: { in: await listPendingStatementMail(db) } },
      orderBy: { id: "asc" },
      select: {
        id: true,
        originalName: true,
        emailAttachments: {
          orderBy: { emailId: "asc" },
          take: 1,
          select: { email: { select: { receivedOn: true, subject: true } } },
        },
      },
    }),
    db.document.findMany({
      where: ACTION_EVIDENCE_WHERE,
      select: {
        id: true,
        kind: true,
        status: true,
        txnDate: true,
        amount: true,
        partnerName: true,
        partner: { select: { name: true } },
        originalName: true,
        uploadedAt: true,
        note: true,
        payableDueDate: true,
        payableEntry: { select: { status: true } },
        evidenceDisposition: true,
        expenseDecision: true,
        relatedEvidenceId: true,
        splitSuggestion: true,
        splitDismissedAt: true,
        extraction: true,
        emailReception: { select: { needsOriginal: true, readAsMessage: true, subject: true } },
        emailAttachments: {
          where: { OR: [{ primary: true }, { disposition: "review" }] },
          select: {
            paid: true,
            disposition: true,
            transactionGroup: true,
            email: {
              select: {
                subject: true,
                attachments: {
                  where: { disposition: { not: "other" }, document: { status: { not: "voided" } } },
                  select: { documentId: true, transactionGroup: true },
                },
              },
            },
          },
        },
      },
    }),
    listExpenseWaits(db, { limit: null }),
    listStatementDeposits(db, {}),
    listActionInvoices(db, today),
    listOpenPayables(db, today),
    listManualOpenTrades(db, "receivable", { status: "late", today }),
    listManualOpenTrades(db, "payable"),
    db.expenseClaim.findMany({
      where: { status: "submitted", journalEntry: { status: "posted" } },
      select: {
        id: true,
        spentOn: true,
        description: true,
        amount: true,
        documentId: true,
        claimant: { select: { id: true, name: true, email: true } },
        partner: { select: { name: true } },
        account: { select: { name: true } },
      },
    }),
    db.calendarItem.findMany({
      where: {
        completedAt: null,
        AND: [
          await calendarVisible(db),
          {
            OR: [
              { dueDate: { lte: toDbDate(addDays(today, DEADLINE_WINDOW_DAYS)) } },
              { ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
              {
                ruleKey: { in: FILING_PREPARATION_KEYS },
                dueDate: { lte: toDbDate(addDays(today, 30)) },
              },
            ],
          },
        ],
      },
      select: {
        id: true,
        title: true,
        dueDate: true,
        note: true,
        fiscalYearId: true,
        ruleKey: true,
      },
    }),
    db.fiscalYear.findMany({
      orderBy: { no: "desc" },
      select: { id: true, no: true, endDate: true, status: true },
    }),
    db.wallet.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        kind: true,
        bankApiStatus: true,
        importBatches: {
          where: { cancelledAt: null },
          take: 1,
          orderBy: [{ executedAt: "desc" }, { id: "desc" }],
          select: { id: true, error: true, executedAt: true },
        },
      },
    }),
    listDueRecurringInvoices(db, { today }),
    listDueRecurringOccurrences(db, today),
    db.documentEmail.findMany({
      where: {
        ...waitForOriginalWhere,
        originalDueDate: { lte: toDbDate(soon) },
      },
      select: {
        documentId: true,
        originalDueDate: true,
        subject: true,
        document: { select: { txnDate: true, originalName: true } },
      },
    }),
    listServiceContractActions(db, today),
    listStatementCoverage(db, today),
  ]);
  const waitingLines = new Map<string, typeof waits>();
  for (const row of waits) {
    for (const candidate of row.candidates) {
      const options = waitingLines.get(candidate.id) ?? [];
      options.push(row);
      waitingLines.set(candidate.id, options);
    }
  }
  const states = await loadReadingStates(
    db,
    documents.map((document) => document.id),
  );
  const proposals = await loadReadingProposals(
    db,
    documents.map((document) => document.id),
  );
  const cards = await loadCardReceiptDefaults(
    db,
    documents.map((row) => row.id),
  );
  const evidence = new Map(
    documents.map((document) => {
      const proposal = proposals.get(document.id) ?? null;
      const savedDate = fromDbDateOrNull(document.txnDate);
      const savedPartner = document.partner?.name ?? document.partnerName;
      const draft = expenseEvidenceDetails(
        {
          txnDate: savedDate,
          amount: document.amount,
          partnerId: null,
          partnerName: document.partnerName,
          displayPartnerName: savedPartner,
          invoiceRegistrationNumber: null,
          note: document.note,
        },
        proposal,
        cards.get(document.id),
      );
      return [
        document.id,
        {
          draft,
          foreignAmount: cards.has(document.id) ? null : (proposal?.foreignAmount ?? null),
          estimated: {
            date: !cards.has(document.id) && savedDate === null && draft.date !== undefined,
            amount:
              !cards.has(document.id) && document.amount === null && draft.amount !== undefined,
            partner: savedPartner === null && draft.partner.kind !== "none",
          },
        },
      ] as const;
    }),
  );

  const invoiceTargets = invoices.filter((invoice) => (invoice.balance ?? 0n) > 0n);
  const matchedWithdrawals = await loadOutgoingMatches(db, today, options);
  const outgoingTargets = new Set(
    [...matchedWithdrawals.values()].flatMap((items) =>
      items
        .flatMap((item) =>
          item.parts
            ? item.parts.map((part) => part.ref.replace(/^manual:/, "trade:"))
            : [
                item.kind === "expense"
                  ? `expense:${item.id}`
                  : item.kind === "payroll_tax"
                    ? `payroll_tax:${item.id}`
                    : item.kind === "payroll"
                      ? ""
                      : `${item.kind}:${item.id}`,
              ],
        )
        .filter(Boolean),
    ),
  );
  const directory = deposits.length
    ? await payerDirectory(db)
    : new Map<string, { id: string; names: string[] }>();
  const matchedDeposits = new Map(
    deposits.flatMap((deposit) => {
      // The existing deposit review makes the final choice of receivables and revalidates the balance.
      const targets = [...invoiceTargets, ...manualSales].filter(
        (item) =>
          (!("issueDate" in item) ||
            invoicePaymentStart(item.issueDate, item.revenueDate ?? item.issueDate) <=
              deposit.date) &&
          (directory
            .get(item.partnerId)
            ?.names.some((name) => matchesDepositPartner(deposit, name)) ||
            ("partnerName" in item && matchesDepositPartner(deposit, item.partnerName))),
      );
      const target = targets[0];
      const partial = deposit.remaining < deposit.amount;
      return target || partial
        ? [
            [
              deposit.id,
              {
                ...deposit,
                partial,
                target:
                  new Set(targets.map((item) => directory.get(item.partnerId)?.id)).size === 1
                    ? target?.id
                    : undefined,
              },
            ] as const,
          ]
        : [];
    }),
  );

  const splitSuggestions = new Map(
    documents.flatMap((document) => {
      if (cards.has(document.id) || document.status !== "inbox" || document.splitDismissedAt)
        return [];
      const parsed = documentSplitSchema.safeParse(document.splitSuggestion);
      return parsed.success ? [[document.id, parsed.data] as const] : [];
    }),
  );
  const { candidates, pairs } = matchActionEvidence(
    lines
      .filter(
        (line) =>
          !line._count.documentLinks &&
          !matchedDeposits.has(line.id) &&
          !waitingLines.has(line.id) &&
          !isLikelyWalletTransfer(line.descriptionRaw, line.wallet.kind, line.amount, wallets),
      )
      .map((line) => ({
        ...line,
        date: fromDbDate(line.txnDate),
        partner: line.counterpartyRaw,
        walletKind: line.wallet.kind,
      })),
    documents
      .filter(
        (doc) =>
          doc.status === "inbox" &&
          !splitSuggestions.has(doc.id) &&
          doc.kind !== "invoice_in" &&
          doc.payableEntry?.status !== "posted" &&
          !expenseEvidenceProblem(doc) &&
          (cards.has(doc.id) ||
            !["needs_review", "awaiting_original", "queued", "reading", "failed"].includes(
              states.get(doc.id) ?? "",
            )),
      )
      .map((doc) => {
        const read = evidence.get(doc.id);
        const partner = read?.draft.partner;
        return {
          id: doc.id,
          date: read?.draft.date ?? null,
          amount: read?.draft.amount ?? null,
          title: doc.originalName,
          partner: !partner || partner.kind === "none" ? null : partner.name,
          foreignAmount: read?.foreignAmount ?? null,
        };
      }),
  );
  const pairedDocuments = new Set([...pairs.values()].map((pair) => pair.id));
  const candidateDocuments = new Set(
    [...candidates.values()].flatMap((options) => options.map((item) => item.id)),
  );
  const recordedDocuments = await findRecordedPayments(
    db,
    documents.flatMap((document) => {
      const draft = evidence.get(document.id)?.draft;
      return document.kind === "receipt" &&
        document.status === "inbox" &&
        !candidateDocuments.has(document.id) &&
        draft?.date &&
        draft.amount
        ? [{ id: document.id, date: draft.date, amount: draft.amount }]
        : [];
    }),
  );
  const items: ActionItem[] = [];
  if (options.payrollDetail) {
    const [settings, employeeCount, ...work] = await Promise.all([
      getPayrollSettings(db),
      db.employee.count(),
      onboardingActionItems(db),
      payrollDeliveryActionItems(db),
      residentTaxActionItems(db),
      payrollRevisionActionItems(db, today),
      yearEndReviewActionItems(db),
    ]);
    items.push(...work.flat(), ...payrollTableActionItems(today, settings, employeeCount > 0));
  }
  const sendFailures = await db.documentMailSchedule.findMany({
    where: {
      status: "failed",
      OR: [
        {
          invoice: {
            status: { in: ["issued", "paid"] },
            sentAt: null,
            mailSchedules: { none: { status: { in: ["pending", "processing", "sent"] } } },
          },
        },
        {
          receipt: {
            voidedAt: null,
            OR: [{ delivery: null }, { delivery: { sentAt: null } }],
            mailSchedules: { none: { status: { in: ["pending", "processing", "sent"] } } },
          },
        },
      ],
    },
    select: {
      id: true,
      scheduledAt: true,
      invoice: { select: { id: true, docType: true, number: true, title: true } },
      receipt: { select: { id: true, number: true } },
    },
    orderBy: { scheduledAt: "desc" },
  });
  const seen = new Set<string>();
  for (const failure of sendFailures) {
    const document = failure.invoice ?? failure.receipt;
    if (!document || seen.has(document.id)) continue;
    const latest = await db.documentMailSchedule.findFirst({
      where: failure.invoice ? { invoiceId: document.id } : { receiptId: document.id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if (latest?.id !== failure.id) continue;
    seen.add(document.id);
    items.push({
      key: `document-send:${failure.id}`,
      category: "sales",
      kind: "problem",
      salesDocumentType: failure.invoice?.docType ?? "receipt",
      date: todayInJapan(failure.scheduledAt),
      title: failure.invoice?.title || document.number,
      status: "予約した送付に失敗",
      tone: "warn",
      label: "送付結果を確認",
      href: failure.invoice ? `/invoices/${document.id}` : `/sales/receipts/${document.id}`,
    });
  }
  const unsentReceipts = await db.receipt.findMany({
    where: {
      voidedAt: null,
      OR: [{ delivery: null }, { delivery: { sentAt: null } }],
      mailSchedules: { none: { status: { in: ["pending", "processing", "sent"] } } },
    },
    select: {
      id: true,
      issueDate: true,
      amount: true,
      number: true,
      delivery: { select: { status: true, attemptedAt: true } },
    },
  });
  for (const receipt of unsentReceipts) {
    const needsResultCheck = canResolveReceiptMail(receipt.delivery);
    if (seen.has(receipt.id) || (receipt.delivery?.status === "processing" && !needsResultCheck))
      continue;
    items.push({
      key: `receipt:${receipt.id}`,
      kind: "invoice",
      salesDocumentType: "receipt",
      category: "sales",
      date: fromDbDate(receipt.issueDate),
      title: receipt.number,
      amount: receipt.amount,
      status: needsResultCheck ? "結果確認中" : "送付待ち",
      label: needsResultCheck ? "送付結果を確認" : "送付を確認",
      href: `/sales/receipts/${receipt.id}`,
    });
  }
  const unlinkedReceipts = await db.receipt.findMany({
    where: { standalone: true, voidedAt: null, invoiceId: null, journalEntryId: null },
    select: { id: true, receivedOn: true, amount: true, number: true },
  });
  for (const receipt of unlinkedReceipts) {
    items.push({
      key: `receipt-link:${receipt.id}`,
      kind: "invoice",
      salesDocumentType: "receipt",
      category: "sales",
      date: fromDbDate(receipt.receivedOn),
      title: receipt.number,
      amount: receipt.amount,
      status: "取引未紐づけ",
      label: "取引を確認",
      href: `/sales/receipts/${receipt.id}`,
    });
  }
  for (const line of lines) {
    if (matchedDeposits.has(line.id)) continue;
    const outgoing = matchedWithdrawals.get(line.id) ?? [];
    if (outgoing.some((item) => item.restricted)) {
      items.push({
        key: `outgoing:${line.id}`,
        kind: "payment",
        category: "payment",
        date: fromDbDate(line.txnDate),
        title: "給与の支払",
        status: "給与を扱う人が照合します",
        amount: line.amount,
        label: outgoing.length > 1 ? "候補を確認" : "給与を扱う人が照合します",
        ...(outgoing.length > 1
          ? { href: `/payables/match?statement=${encodeURIComponent(line.id)}` }
          : {}),
      });
      continue;
    }
    if (outgoing.length === 1) {
      const match = outgoing[0]!;
      items.push({
        key: `outgoing:${line.id}`,
        kind: "payment",
        category: "payment",
        date: fromDbDate(line.txnDate),
        title: line.descriptionRaw,
        partner: line.counterpartyRaw,
        detail: line.wallet.name,
        amount: line.amount,
        statementId: line.id,
        walletId: line.walletId,
        status: match.parts
          ? `${match.parts.length} 件の支払予定と一致`
          : `${match.name} と一致する支払予定`,
        label:
          match.kind === "payroll_tax"
            ? "納付に充てる"
            : match.kind === "payroll"
              ? "給与の振込に充てる"
              : "支払に充てる",
        href: `/payables/match?statement=${encodeURIComponent(line.id)}`,
      });
      continue;
    }
    if (outgoing.length > 1) {
      items.push({
        key: `outgoing:${line.id}`,
        kind: "payment",
        category: "payment",
        date: fromDbDate(line.txnDate),
        title: line.descriptionRaw,
        partner: line.counterpartyRaw,
        detail: line.wallet.name,
        amount: line.amount,
        statementId: line.id,
        walletId: line.walletId,
        status: `支払予定の候補 ${outgoing.length} 件`,
        label: "候補を確認",
        href: `/payables/match?statement=${encodeURIComponent(line.id)}`,
      });
      continue;
    }
    const pair = pairs.get(line.id);
    const likelyTransfer = isLikelyWalletTransfer(
      line.descriptionRaw,
      line.wallet.kind,
      line.amount,
      wallets,
    );
    const waitsForLine = waitingLines.get(line.id) ?? [];
    const wait = waitsForLine.length === 1 ? waitsForLine[0] : undefined;
    const submitter = wait?.submitter ?? (pair ? cards.get(pair.id)?.submitter : undefined);
    items.push({
      key: `statement:${line.id}`,
      kind: "statement",
      category: "record",
      date: fromDbDate(line.txnDate),
      title: line.descriptionRaw,
      partner: line.counterpartyRaw,
      detail: submitter ? `${line.wallet.name} · ${submitter}が提出` : line.wallet.name,
      amount: line.amount,
      status: waitsForLine.length
        ? "待機中の経費に一致する明細"
        : pair
          ? "領収書と明細がそろっています"
          : candidates.has(line.id)
            ? "証憑の候補を確認"
            : line._count.documentLinks
              ? "証憑あり"
              : likelyTransfer
                ? "振替候補"
                : line.amount < 0n
                  ? "証憑なし"
                  : "入金",
      ...(pair || waitsForLine.length ? { tone: "ok" } : {}),
      label: waitsForLine.length ? "照合を確認" : pair ? "組み合わせを確認" : "記録",
      statementId: line.id,
      walletId: line.walletId,
      ...(pair ? { documentId: pair.id } : {}),
      ...(wait ? { waitId: wait.id } : {}),
      ...(waitsForLine.length
        ? {
            href: wait
              ? `/expenses/waiting?id=${encodeURIComponent(wait.id)}`
              : "/expenses/waiting",
          }
        : {}),
      evidence: candidates.get(line.id) ?? [],
    });
  }
  for (const document of documents) {
    const split = splitSuggestions.get(document.id);
    if (split) {
      const count = documentSplitCount(split);
      items.push({
        key: `document:${document.id}`,
        kind: "document",
        category: "record",
        date: fromDbDateOrNull(document.txnDate) ?? todayInJapan(document.uploadedAt),
        title:
          split.kind === "photo"
            ? `レシートが ${count} 枚写っています`
            : `${count} 件の証憑が含まれています`,
        detail: document.originalName,
        status: "分割候補",
        amount: null,
        label: `${count} 件に分ける`,
        href: `/books/evidence/${document.id}/split`,
        documentId: document.id,
      });
      continue;
    }
    if (pairedDocuments.has(document.id)) continue;
    const card = cards.get(document.id);
    const state = card ? undefined : states.get(document.id);
    const reading = evidence.get(document.id);
    const date = reading?.draft.date ?? fromDbDateOrNull(document.txnDate);
    const amount = reading?.draft.amount ?? document.amount;
    const partner =
      reading?.draft.partner.kind && reading.draft.partner.kind !== "none"
        ? reading.draft.partner.name
        : (document.partner?.name ?? document.partnerName);
    const receive = document.kind === "invoice_in";
    const mailGroup = document.emailAttachments[0] ?? null;
    const otherAttachments =
      (mailGroup?.email.attachments.filter(
        ({ transactionGroup }) => transactionGroup === mailGroup.transactionGroup,
      ).length ?? 0) - 1;
    const mailReview = mailGroup?.disposition === "review";
    const expenseProblem = expenseEvidenceProblem(document);
    const ready = state === "proposed" || state === "saved";
    const needsInput = !date || amount === null || !partner;
    const canSetPayable =
      receive &&
      !mailGroup?.paid &&
      !mailReview &&
      !card &&
      !reading?.foreignAmount &&
      document.status === "inbox" &&
      !expenseProblem &&
      (!document.emailReception?.needsOriginal ||
        (document.emailReception.readAsMessage && ready)) &&
      (!document.emailReception?.readAsMessage || ready) &&
      document.payableEntry?.status !== "posted" &&
      !needsInput &&
      state !== "failed" &&
      state !== "needs_review";
    const isReading = state === "queued" || state === "reading";
    items.push({
      key: `document:${document.id}`,
      kind: receive ? "receivedInvoice" : "document",
      category: "record",
      date: date ?? todayInJapan(document.uploadedAt),
      title:
        card?.description ||
        document.note ||
        document.emailReception?.subject ||
        document.originalName ||
        mailGroup?.email.subject ||
        DOCUMENT_KIND_LABELS[document.kind],
      partner,
      detail: card
        ? `${card.submitter}が提出`
        : document.emailReception || mailGroup
          ? ["メールで受信", otherAttachments > 0 ? `ほかの添付 ${otherAttachments} 件` : null]
              .filter(Boolean)
              .join(" · ")
          : null,
      status:
        expenseProblem ??
        (mailReview
          ? "証憑ではないかもしれません"
          : candidateDocuments.has(document.id)
            ? "明細の候補を確認"
            : recordedDocuments.has(document.id) && ready
              ? "登録済みの取引の候補を確認"
              : state
                ? READING_LABELS[state]
                : needsInput
                  ? "未整理"
                  : "未紐づけ"),
      ...(expenseProblem || mailReview || state === "failed" || state === "needs_review"
        ? { tone: "warn" }
        : {}),
      ...(receive
        ? {
            dueDate:
              fromDbDateOrNull(document.payableDueDate) ??
              parseDocumentExtraction(document.extraction)?.reading?.dueDate ??
              null,
          }
        : {}),
      amount: amount !== null && (receive || document.kind === "receipt") ? -amount : amount,
      foreignAmount: reading?.foreignAmount ?? null,
      estimated: reading?.estimated,
      label:
        expenseProblem || mailReview
          ? "証憑を確認"
          : canSetPayable
            ? "支払予定を登録"
            : state === "awaiting_original"
              ? "原本を確認"
              : !isReading && (needsInput || state === "failed" || state === "needs_review")
                ? "開いて入力"
                : "証憑を確認",
      href: canSetPayable
        ? `/expenses/payables/new?document=${document.id}`
        : `/books/evidence/${document.id}?origin=actions`,
      documentId: document.id,
      canRecordReceipt:
        !card &&
        document.kind === "receipt" &&
        !reading?.foreignAmount &&
        !expenseProblem &&
        !mailReview &&
        (!document.emailReception?.readAsMessage || ready) &&
        document.status === "inbox" &&
        (!needsInput || state === "proposed") &&
        !candidateDocuments.has(document.id) &&
        !recordedDocuments.has(document.id) &&
        !isReading &&
        state !== "awaiting_original" &&
        state !== "failed" &&
        state !== "needs_review",
    });
  }
  for (const original of dueOriginals) {
    const dueDate = fromDbDateOrNull(original.originalDueDate);
    if (!dueDate) continue;
    items.push({
      key: `evidence-original:${original.documentId}`,
      kind: "problem",
      category: "deadline",
      date: fromDbDateOrNull(original.document.txnDate),
      dueDate,
      title: original.subject ?? original.document.originalName ?? "原本待ちの証憑",
      status: dueDate < today ? "原本の取得期限を過ぎています" : "原本の取得期限が近づいています",
      tone: "warn",
      label: "原本を確認",
      href: `/books/evidence/${original.documentId}`,
    });
  }
  const pendingIds = new Set(lines.map((line) => line.id));
  for (const deposit of matchedDeposits.values()) {
    items.push({
      key: `deposit:${deposit.id}`,
      kind: "deposit",
      category: "sales",
      date: deposit.date,
      title: deposit.description,
      partner: deposit.counterparty,
      detail: deposit.walletName,
      walletId: deposit.walletId,
      amount: deposit.remaining,
      ...(pendingIds.has(deposit.id) ? { statementId: deposit.id } : {}),
      status: deposit.partial ? "一部照合" : "売掛金の入金候補",
      label: "入金に充てる",
      href: `/sales/invoices/apply?statement=${deposit.id}&from=actions${deposit.target ? `&target=${deposit.target}` : ""}`,
    });
  }
  for (const invoice of invoices) {
    const draft = invoice.status === "draft";
    const unsent = invoice.status === "issued" && !invoice.sentAt;
    const overdue =
      invoice.docType === "invoice" && invoice.overdue && (invoice.balance ?? 0n) > 0n;
    if (!draft && !unsent && !overdue) continue;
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
      status: overdue
        ? unsent
          ? "期限超過・送付待ち"
          : "入金期限超過"
        : draft
          ? "下書き"
          : "送付待ち",
      label: draft ? "発行内容を確認" : overdue ? "請求書を開く" : "送付を確認",
      href: draft ? `${href}/edit` : `${href}#invoice-sending`,
    });
  }
  const unresolvedFees = await listUnresolvedFeePayables(db);
  const unresolvedIds = new Set(unresolvedFees.map((row) => row.id));
  for (const row of unresolvedFees) {
    items.push({
      key: `payable:${row.id}`,
      kind: "payment",
      category: "payment",
      date: fromDbDateOrNull(row.txnDate),
      dueDate: fromDbDateOrNull(row.payableDueDate),
      title: row.originalName ?? "受領した請求書",
      partner: row.partner?.name ?? row.partnerName,
      status: "源泉徴収するか未定",
      label: "報酬の種類を選ぶ",
      href: `/payables/${row.id}#fee-withholding`,
    });
  }
  for (const payable of payables) {
    if (
      unresolvedIds.has(payable.documentId) ||
      outgoingTargets.has(`payable:${payable.documentId}`)
    )
      continue;
    items.push({
      key: `payable:${payable.documentId}`,
      kind: "payment",
      category: "payment",
      date: payable.invoiceDate,
      dueDate: payable.dueDate,
      title: payable.title,
      partner: payable.partnerName,
      amount: -payable.remaining,
      status: payable.paid > 0n ? "一部支払" : "支払予定",
      label: "支払を確認",
      href: `/expenses/payables/${payable.documentId}`,
    });
  }
  for (const [category, trades] of [
    ["sales", manualSales],
    ["payment", manualPayments],
  ] as const) {
    for (const trade of trades) {
      if (category === "payment" && outgoingTargets.has(`trade:${trade.id}`)) continue;
      const dueDate = fromDbDate(trade.dueDate);
      const origin = tradeOrigin(trade);
      if (!origin.active) continue;
      const sale = category === "sales";
      items.push({
        key: `trade:${trade.id}`,
        kind: sale ? "invoice" : "payment",
        category,
        date: origin.date,
        dueDate,
        title: origin.title,
        partner: trade.partner.name,
        amount: sale ? trade.balance : -trade.balance,
        status: sale ? "入金期限超過" : "支払予定",
        label: sale ? "入金を確認" : "支払を確認",
        href: sale
          ? `/sales/receivables/manual/${trade.id}`
          : `/expenses/payables/manual/${trade.id}`,
      });
    }
  }
  for (const claim of claims) {
    if (outgoingTargets.has(`expense:${claim.claimant.id}`)) continue;
    items.push({
      key: `claim:${claim.id}`,
      kind: "payment",
      category: "payment",
      date: fromDbDate(claim.spentOn),
      title: claim.description,
      partner: claim.partner?.name,
      detail: claim.claimant.name ?? claim.claimant.email,
      amount: -claim.amount,
      status: "立替未精算",
      label: "精算を記録",
      href: `/expenses?tab=claims#claimant-${claim.claimant.id}`,
    });
  }
  items.push(...contractActions);
  if (options.payrollDetail) {
    items.push(...(await payrollUnconfirmedActions(db, today)));
    for (const { employee, changeRequestId } of await listProfileChanges(db)) {
      items.push({
        key: `employee-profile-change:${changeRequestId}`,
        kind: "problem",
        category: "record",
        date: null,
        title: `${employee.name}の登録情報の変更届`,
        status: "確認待ち",
        label: "変更届を確認する",
        href: "/payroll/employees/profile-changes",
      });
    }
  }
  const actionableContracts = new Set(contractActions.map((item) => item.href));
  const byId = new Map(years.map((year) => [year.id, year]));
  const upcomingOwnerAction =
    options.commentRole === "owner" || options.commentRole === "accountant";
  const [lastYear] = years;
  if (lastYear && upcomingOwnerAction && addDays(fromDbDate(lastYear.endDate), -30) <= today) {
    items.push({
      key: `next-year:${lastYear.id}`,
      kind: "deadline",
      category: "deadline",
      date: fromDbDate(lastYear.endDate),
      title: `第 ${lastYear.no + 1} 期の作成`,
      status: options.commentRole === "owner" ? "未作成" : "管理者に作成を頼む",
      label: options.commentRole === "owner" ? "次の期を作る" : "決算を開く",
      href:
        options.commentRole === "owner"
          ? "/settings/fiscal-years?next=1#create-next-year"
          : `/closing?tab=year-end&year=${lastYear.no}#year-state`,
    });
  }
  const yearToStart = years.filter((year) => fromDbDate(year.endDate) < today).at(0);
  if (upcomingOwnerAction && yearToStart?.status === "open") {
    items.push({
      key: `year-end-start:${yearToStart.id}`,
      kind: "deadline",
      category: "deadline",
      date: addDays(fromDbDate(yearToStart.endDate), 1),
      title: "決算整理を始められます",
      status: "未着手",
      label: "決算を開く",
      href: `/closing?tab=year-end&year=${yearToStart.no}#year-state`,
    });
  }
  const renewals = await showLaborRenewals(db, deadlines);
  for (const item of deadlines) {
    if (!visibleDeadline(item, options.payrollDetail)) continue;
    if (item.ruleKey && outgoingTargets.has(`payroll_tax:${item.id}`)) continue;
    const contractHref = serviceContractCalendarHref(item.ruleKey);
    if (contractHref && actionableContracts.has(contractHref.split("#")[0]!)) continue;
    const dueDate = fromDbDate(item.dueDate);
    const labor = item.ruleKey?.startsWith(LABOR_INSURANCE_FILING_PREFIX);
    const payroll = isPayrollCalendarItem(item);
    const renewal = laborRenewalHref(item.ruleKey);
    if (renewal && !renewals) continue;
    const noticeHref = laborNoticeCalendarHref(item.ruleKey);
    const company = item.ruleKey === ELECTRONIC_BOOKS_NOTICE_KEY;
    const filing = filingCalendarSection(item.ruleKey);
    const year = item.fiscalYearId && byId.get(item.fiscalYearId);
    const filingHref =
      filing && year
        ? `/closing?tab=year-end&year=${year.no}#filing-${filing === "interim" ? "interim" : "procedure"}`
        : null;
    const href =
      renewal ??
      filingHref ??
      (company
        ? ELECTRONIC_BOOKS_NOTICE_HREF
        : (noticeHref ??
          (labor
            ? LABOR_INSURANCE_FILING_PATH
            : (contractHref ?? (payroll ? "/payroll#payments" : null)))));
    items.push({
      key: `deadline:${item.id}`,
      kind: "deadline",
      category: "deadline",
      date: dueDate,
      dueDate,
      title: item.title,
      detail: item.note,
      status: "未完了",
      label: renewal
        ? "年度更新を開く"
        : filingHref
          ? "申告を開く"
          : company
            ? "届出を記録"
            : noticeHref
              ? "通知書を開く"
              : labor
                ? "届出を開く"
                : payroll
                  ? "給与を開く"
                  : contractHref
                    ? "契約を開く"
                    : "完了にする",
      ...(payroll && !options.payrollDetail
        ? { label: "給与を扱う人が確かめます" }
        : href
          ? { href }
          : { calendarId: item.id, href: "/closing?tab=deadlines" }),
    });
  }
  for (const { id, originalName, emailAttachments } of statementMail) {
    const email = emailAttachments[0]?.email;
    if (!email) continue;
    items.push({
      key: `statement-mail:${id}`,
      kind: "problem",
      category: "record",
      date: fromDbDateOrNull(email.receivedOn),
      title: originalName ?? "明細書",
      detail: email.subject,
      status: "届いた明細の確認",
      tone: "warn",
      label: "内容を確かめる",
      href: `/imports?document=${id}`,
      documentId: id,
    });
  }
  const gaps = new Map(coverage.map(({ walletId, gap }) => [walletId, gap]));
  for (const wallet of wallets) {
    const gap = gaps.get(wallet.id);
    if (gap) {
      items.push({
        key: `statement-gap:${wallet.id}`,
        kind: "problem",
        category: "record",
        date: null,
        title: wallet.name,
        detail: formatStatementGap(gap, today),
        status: "明細の取り込み待ち",
        tone: "warn",
        label: "明細を取り込む",
        href: "/imports",
      });
    }
    if (wallet.kind === "bank" && wallet.bankApiStatus === "reauth_required") {
      items.push({
        key: `bank:${wallet.id}`,
        kind: "problem",
        category: "record",
        date: null,
        title: wallet.name,
        status: "銀行との再接続が必要",
        tone: "warn",
        label: "再接続する",
        href: `/settings/wallets/${wallet.id}/bank`,
      });
    }
    const latest = wallet.importBatches[0];
    if (latest?.error) {
      items.push({
        key: `import:${latest.id}`,
        kind: "problem",
        category: "record",
        date: todayInJapan(latest.executedAt),
        title: wallet.name,
        detail: latest.error,
        status: "明細の取込エラー",
        tone: "warn",
        label: "エラーを確認",
        href: `/books/statements/imports/${latest.id}`,
      });
    }
  }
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
    if (run.stage === "issued" && run.automation === "issue" && run.invoice.pdfDocumentId) continue;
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
    const own = items.find((item) => item.key === `invoice:${run.invoiceId}`);
    if (own) {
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
  for (const item of recurringEntries) {
    items.push({
      key: `recurring-entry:${item.key}`,
      kind: "statement",
      category: "record",
      date: item.date,
      dueDate: item.date,
      title: item.name,
      detail: item.walletName,
      amount: item.type === "expense" ? -item.amount : item.amount,
      status: "定期取引を登録",
      label: "登録内容を確認",
      href: "/settings/recurring/due",
    });
  }
  if (options.commentRole === "owner" || options.commentRole === "accountant") {
    const { waiting, urgent } = await paidLeaveWork(db, today);
    if (waiting)
      items.push({
        key: "paid-leave-grants",
        category: "record",
        kind: "problem",
        date: today,
        title: "有給休暇の付与",
        status: waiting + " 人",
        label: "付与を確認する",
        href: "/leave?grant=1",
      });
    if (urgent)
      items.push({
        key: "paid-leave-deadlines",
        category: "record",
        kind: "problem",
        date: today,
        title: "有給休暇の年 5 日",
        status: urgent + " 人・期限まで 90 日以内",
        label: "取得を確認する",
        href: "/leave",
      });
  }
  const attendanceEnabled =
    (options.expenseApprovalActorId ||
      options.commentRole === "owner" ||
      options.commentRole === "accountant") &&
    (
      await db.company.findFirst({
        orderBy: { createdAt: "asc" },
        select: { attendanceEnabled: true },
      })
    )?.attendanceEnabled;
  if (
    attendanceEnabled &&
    (options.commentRole === "owner" || options.commentRole === "accountant")
  ) {
    for (const { month, date, open, warnings, over } of await attendanceActions(db, today)) {
      const href = "/attendance?month=" + month;
      if (open)
        items.push({
          key: "attendance-close:" + month,
          category: "record",
          kind: "problem",
          date,
          title: yearMonthLabel(month) + "の勤怠",
          status: "未締め " + open + " 人",
          label: "勤怠を締める",
          href,
        });
      if (warnings)
        items.push({
          key: "attendance-overtime:" + month,
          category: "record",
          kind: "problem",
          date: date > today ? today : date,
          title: yearMonthLabel(month) + "の時間外",
          status: (over ? "上限超過・接近" : "上限接近") + " " + warnings + " 人",
          tone: over ? "danger" : "warn",
          label: "勤怠を確認",
          href,
        });
    }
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
    if ((await db.company.findFirst({ select: { paidLeaveEnabled: true } }))?.paidLeaveEnabled) {
      for (const row of await listPendingLeaveRequests(db, options.expenseApprovalActorId)) {
        const title = row.cancelOf ? "休暇取消" : "休暇申請";
        items.push({
          key: "leave-request:" + row.id,
          category: "record",
          kind: "waiting",
          date: fromDbDate(row.startsOn),
          title,
          partner: row.employee.name,
          status: title + "の承認待ち",
          label: "申請を確認",
          href: "/me/leave/" + row.id,
        });
      }
    }
    const corrections = attendanceEnabled
      ? await listPendingCorrections(db, options.expenseApprovalActorId)
      : [];
    for (const request of corrections)
      items.push({
        key: `attendance-correction:${request.id}`,
        category: "record",
        kind: "waiting",
        date: fromDbDate(request.workDate),
        title: "勤怠修正",
        partner: request.employee.name,
        status: "勤怠修正の承認待ち",
        label: "申請を確認",
        href: `/me/attendance/corrections/${request.id}`,
      });
    const preapprovals = await db.preapprovalRequest.findMany({
      where: { approverId: options.expenseApprovalActorId, status: "pending" },
      select: {
        id: true,
        title: true,
        plannedOn: true,
        estimatedAmount: true,
        claimant: { select: { name: true } },
      },
    });
    for (const request of preapprovals)
      items.push({
        key: `preapproval:${request.id}`,
        category: "payment",
        kind: "payment",
        date: fromDbDate(request.plannedOn),
        title: request.title,
        partner: request.claimant.name,
        amount: request.estimatedAmount,
        status: "事前申請の承認待ち",
        label: "事前申請を開く",
        href: `/me/preapprovals/${request.id}`,
      });
    const reports = await db.expenseReport.findMany({
      where: { approverId: options.expenseApprovalActorId, status: "pending" },
      select: {
        id: true,
        title: true,
        lines: true,
        history: true,
        createdAt: true,
        claimant: { select: { name: true } },
      },
    });
    for (const report of reports)
      items.push({
        key: `expense-approval:${report.id}`,
        kind: "payment",
        category: "payment",
        date: todayInJapan(
          new Date(
            expenseReportHistory(report.history)
              .filter((entry) => entry.action === "申請")
              .at(-1)?.at ?? report.createdAt,
          ),
        ),
        title: report.title,
        partner: report.claimant.name,
        amount: expenseReportLines(report.lines).reduce(
          (sum, line) => sum + BigInt(line.amount),
          0n,
        ),
        status: "承認待ち",
        label: "申請を開く",
        href: `/me/expenses/${report.id}?from=actions`,
      });
  }
  if (options.expenseApprovalActorId) {
    const requests = await db.paymentRequest.findMany({
      where: { approverId: options.expenseApprovalActorId, status: "pending" },
      select: {
        id: true,
        description: true,
        amount: true,
        submittedAt: true,
        createdAt: true,
        claimant: { select: { name: true } },
      },
    });
    for (const request of requests)
      items.push({
        key: `payment-request-approval:${request.id}`,
        kind: "payment",
        category: "payment",
        date: todayInJapan(request.submittedAt ?? request.createdAt),
        title: request.description,
        partner: request.claimant.name,
        amount: request.amount,
        status: "承認待ち",
        label: "支払依頼を開く",
        href: `/me/payment-requests/${request.id}`,
      });
  }
  if (options.showExpenseReportsToPay) {
    const periods = await expenseClosedPeriods(db);
    const pending = await db.expenseReport.findMany({
      where: { status: "pending" },
      select: { id: true, title: true, lines: true, claimant: { select: { name: true } } },
    });
    for (const report of pending) {
      if (
        !expenseReportLines(report.lines).some((line) => isExpenseDateClosed(line.spentOn, periods))
      )
        continue;
      items.push({
        key: `expense-closed:${report.id}`,
        kind: "payment",
        category: "payment",
        date: today,
        title: report.title,
        partner: report.claimant.name,
        status: "締め済みの利用日を含む申請",
        label: "申請を開く",
        href: `/me/expenses/${report.id}`,
      });
    }
    const payableReports = await db.expenseReport.findMany({
      where: { status: "payable" },
      select: {
        id: true,
        title: true,
        claimant: { select: { name: true } },
        claims: { select: { amount: true } },
      },
    });
    for (const report of payableReports)
      items.push({
        key: `expense-payment:${report.id}`,
        kind: "payment",
        category: "payment",
        date: today,
        title: report.title,
        partner: report.claimant.name,
        status: "支払待ち",
        label: "精算を開く",
        amount: report.claims.reduce((total, claim) => total + claim.amount, 0n),
        href: "/expenses?queue=claims",
      });
  }
  items.push(...comments);
  if (options.timestamp) {
    const attention = await listTimestampAttention(db, options.timestamp, new Date());
    items.push(...attention.map((entry) => timestampActionItem(entry, today)));
  }
  items.sort(compareActionItems);
  const waiting: ActionItem[] = waits.map((wait) => ({
    key: `wait:${wait.id}`,
    kind: "waiting",
    category: "record",
    date: wait.spentOn,
    title: wait.description,
    partner: wait.partnerName,
    detail: wait.submitter ? `${wait.walletName} · ${wait.submitter}が提出` : wait.walletName,
    amount: -BigInt(wait.amount),
    status: wait.candidates.length ? "照合候補あり" : "明細待ち",
    label: "今すぐ記録",
    href: `/record?type=expense&wait=${wait.id}`,
    walletId: wait.walletId,
    waitId: wait.id,
  }));
  if (
    options.commentRole === "owner" &&
    (await db.chatSettings.findFirst({
      where: { stoppedAt: { not: null }, company: { chatNotificationsEnabled: true } },
      select: { companyId: true },
    }))
  ) {
    items.unshift({
      key: "chat-failure",
      category: "record",
      kind: "problem",
      date: today,
      title: "チャットへの通知を確認",
      status: "停止中",
      tone: "warn",
      label: "設定を開く",
      href: "/settings/chat",
    });
  }
  const failures = options.notificationFailures ?? 0;
  if (failures > 0)
    items.unshift({
      key: "notification-failures",
      category: "deadline",
      kind: "problem",
      date: today,
      title: `利用者通知を ${failures} 件確認`,
      status: "送信を要確認",
      tone: "warn",
      label: "記録を見る",
      href: "/settings/audit-log?entity=notification",
    });
  return { items, waiting, ...summarizeActionItems(items) };
}
