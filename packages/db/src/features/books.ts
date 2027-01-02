import { deliveryActions } from "./delivery-actions";
import { loadClaims, payableActions, claimActions } from "./payment-actions";
import { calendarDeadlines, deadlineActions, loadDeadlines } from "./deadline-actions";
import { bookExpenses } from "./book-expenses";
import { accountEtaxCode } from "../account-etax";
import { statementOperations } from "./book-statements";
import { manualTransfers } from "../manual-transfers";
import { seedAccounting } from "../seed-accounting";
export { exportReminder } from "./journal-export";

import { trialBalancesForBackup } from "../backup-trial-balance";
import { ensureFiscalYears } from "../settings";
import { accountingSetup } from "./accounting-setup";

import { tradeOrigin } from "../trade-origin";
import { documentSplitSchema, documentSplitCount } from "@niho-finance/reader";
import {
  addDays,
  daysBetween,
  DOCUMENT_KIND_LABELS,
  PAYABLE_DUE_SOON_DAYS,
  type CalendarDate,
} from "@niho-finance/ledger";
import type { Db } from "../audit";
import { listServiceContractActions } from "../service-contracts";

import { fromDbDate, fromDbDateOrNull, toDbDate, todayInJapan } from "../dates";
import { loadCardReceiptDefaults } from "../card-receipts";
import { expenseEvidenceDetails } from "../document-expenses";
import { listTimestampAttention, type TimestampAttention } from "../document-timestamps";
import { ACTION_EVIDENCE_WHERE, findRecordedPayments } from "../documents";
import { waitForOriginalWhere } from "../evidence-correspondence";
import { expenseEvidenceProblem } from "../evidence-review";
import { listExpenseWaits } from "../expense-waits";
import { formatStatementGap, listStatementCoverage } from "../statement-gaps";
import { cardInvoiceId } from "../invoice-card-links";
import { invoiceCardPaymentProblem } from "../invoice-card-payments";
import { invoicePaymentStart } from "@niho-finance/ledger";

import { listManualOpenTrades } from "../manual-trades";
import { listOpenPayables } from "../payables";
import { loadOutgoingMatches } from "../reconcile-outgoing";
import {
  loadReadingProposals,
  loadReadingStates,
  parseDocumentExtraction,
  type ReadingState,
} from "../reading";

import { listDueRecurringOccurrences } from "../recurring-post";
import { payerDirectory } from "../partner-payer-names";
import { listStatementDeposits, matchesDepositPartner } from "../statement-deposits";
import { PENDING_STATEMENT_WORK_WHERE } from "../statement-pending";
import { listPendingStatementMail } from "../statement-mail";

import type { ActionItem, ActionOptions, EvidenceCandidate } from "../action-center";
import type { Feature } from "./types";

interface NamedAmount {
  id: string;
  date: CalendarDate | null;
  amount: bigint | null;
  partner: string | null;
  walletKind?: string;
  foreignAmount?: { currency: string; amount: string } | null;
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

export function isDepositCandidate(
  deposit: { remaining: bigint; amount: bigint },
  targets: readonly { balance: bigint | null }[],
) {
  return (
    deposit.remaining < deposit.amount ||
    targets.reduce((total, item) => total + (item.balance ?? 0n), 0n) >= deposit.amount
  );
}

export function missingRecordedFields(document: {
  partnerId: string | null;
  partnerName: string | null;
  txnDate: Date | null;
  amount: bigint | null;
}) {
  return [
    !document.partnerId && !document.partnerName?.trim() ? "取引先" : "",
    !document.txnDate ? "日付" : "",
    document.amount === null ? "金額" : "",
  ]
    .filter(Boolean)
    .join("・");
}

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

async function* actions(db: Db, today: CalendarDate, options: ActionOptions) {
  const enabled = options.books === true;
  if (options.commentRole === "viewer") return;
  const soon = addDays(today, PAYABLE_DUE_SOON_DAYS);
  const [
    lines,
    statementMail,
    documents,
    waits,
    deposits,
    payables,
    manualSales,
    manualPayments,
    claims,
    deadlines,
    years,
    wallets,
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
        raw: true,
        category: true,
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
        partnerId: true,
        partnerName: true,
        partner: { select: { name: true } },
        originalName: true,
        uploadedAt: true,
        note: true,
        payableDueDate: true,
        payableEntry: { select: { status: true } },
        links: {
          where: {
            OR: [
              { journalEntry: { status: "posted" } },
              { walletTransaction: { status: "registered", cancelledAt: null } },
            ],
          },
          take: 1,
          select: { id: true },
        },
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
    listOpenPayables(db, today),
    enabled ? listManualOpenTrades(db, "receivable", { status: "late", today }) : [],
    enabled ? listManualOpenTrades(db, "payable") : [],
    loadClaims(db),
    loadDeadlines(db, today),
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

  const invoiceTargets = (options.invoices ?? []).filter((invoice) => (invoice.balance ?? 0n) > 0n);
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
  const cardIds = new Set(lines.filter((line) => cardInvoiceId(line.raw)).map((line) => line.id));
  const matchedDeposits = new Map(
    deposits.flatMap((deposit) => {
      if (cardIds.has(deposit.id)) return [];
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
      return isDepositCandidate(deposit, targets)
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
  // Rows stay in `items` after they are yielded: a later round looks up and amends them.
  let yielded = 0;
  const round = () => {
    const batch = items.slice(yielded, (yielded = items.length));
    if (enabled) return batch;
    return batch.filter(
      (item) =>
        !item.statementId &&
        !item.href?.match(
          /^\/(closing|calendar|record|imports|statements|entries|settings\/(wallets|recurring)|books\/(statements|transactions))(\/|\?|$)/u,
        ) &&
        !(item.kind === "document" && !item.href),
    );
  };

  // Keep the original insertion points for stable ties across features.
  yield;
  items.push(...(await deliveryActions(db)));
  const unlinkedReceipts = enabled
    ? await db.receipt.findMany({
        where: { standalone: true, voidedAt: null, invoiceId: null, journalEntryId: null },
        select: { id: true, receivedOn: true, amount: true, number: true },
      })
    : [];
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
    if (cardInvoiceId(line.raw)) {
      items.push({
        key: `deposit:${line.id}`,
        kind: "deposit",
        category: "sales",
        date: fromDbDate(line.txnDate),
        title: "カードの入金を確認",
        detail: line.wallet.name,
        walletId: line.walletId,
        statementId: line.id,
        amount: line.amount,
        status: (await invoiceCardPaymentProblem(db, line)) ?? "入金の記録を確認してください",
        label: "入金を確認",
        href: `/sales/invoices/apply?statement=${line.id}&from=actions`,
      });
      continue;
    }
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
    const recorded = document.links.length > 0 || document.payableEntry?.status === "posted";
    const missing = recorded ? missingRecordedFields(document) : "";
    const canSetPayable =
      !recorded &&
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
      status: missing
        ? `${missing}が未入力`
        : (expenseProblem ??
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
                    : "未紐づけ")),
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
      label: missing
        ? "入力する"
        : expenseProblem || mailReview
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
      ...(!recorded
        ? {
            canRecordReceipt:
              enabled &&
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
          }
        : {}),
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
      canRecordStatement: !deposit.partial,
      label: "入金に充てる",
      href: `/sales/invoices/apply?statement=${deposit.id}&from=actions${deposit.target ? `&target=${deposit.target}` : ""}`,
    });
  }
  items.push(...(await payableActions(db, payables, outgoingTargets)));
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
  items.push(...claimActions(claims, outgoingTargets));
  items.push(...contractActions);
  yield round();
  const actionableContracts = new Set(contractActions.map((item) => item.href));
  const byId = new Map(years.map((year) => [year.id, year]));
  const upcomingOwnerAction =
    options.commentRole === "owner" || options.commentRole === "accountant";
  const [lastYear] = enabled ? years : [];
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
  items.push(
    ...(await deadlineActions(db, deadlines, options, byId, actionableContracts, outgoingTargets)),
  );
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
  yield round();
  if (options.timestamp) {
    const attention = await listTimestampAttention(db, options.timestamp, new Date());
    items.push(...attention.map((entry) => timestampActionItem(entry, today)));
  }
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
  yield round();
  return enabled ? waiting : [];
}

import { aiOverview } from "./ai-books";
export const books: Feature = {
  aiTools: [aiOverview],
  ...calendarDeadlines,
  bookExpenses,
  accountEtaxCode,
  statements: statementOperations,
  transferSources: [manualTransfers],
  keys: ["books", "planning", "monthlyAdjustments"],
  actions,
  setup: accountingSetup,
  seed: seedAccounting,
  trialBalances: trialBalancesForBackup,
  connectedWalletLabel: "NIHO アプリ",
  async onSwitch(tx, { key, enabled }) {
    if (key === "books" && !enabled) await ensureFiscalYears(tx, todayInJapan());
  },
};
