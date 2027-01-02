import { loadCompanyFeatures } from "@/lib/data";
import { actorNames } from "@/lib/actor-names";
import { actionReturn, withActionReturn } from "@/lib/action-center-view";
import {
  listBookComments,
  listPendingStatementMail,
  roleAtLeast,
  buildReadingProposal,
  checkRecordedEvidence,
  loadCardReceiptDefaults,
  needsEntryForm,
  expenseEvidenceDetails,
  getWalletTransaction,
  listAccountOptions,
  listTaxCategoryOptions,
  listSegmentOptions,
  loadReadingStates,
  searchDocuments,
  documentSearchSchema,
  documentEmailDetails,
  fromDbDate,
  fromDbDateOrNull,
  expenseEvidenceProblem,
  loadEvidenceCorrespondence,
  findLinkCandidates,
  findRecordedPayments,
  getDocumentDetail,
  getDocumentSplitContext,
  getDocumentTimestamp,
  evidenceRetention,
  listDocumentRetentionYears,
  listPartners,
  loadDocumentPayableStatus,
  type DocumentDetail,
  type DocumentLinkEntry,
} from "@niho-finance/db";
import {
  DOCUMENT_KIND_LABELS,
  DOCUMENT_LINK_KIND_LABELS,
  DOCUMENT_SOURCE_LABELS,
  ENTRY_STATUS_LABELS,
  formatYenInput,
  offersTaxCategory,
  taxCategoryCodeOn,
} from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { InfoButton } from "@/components/ui/info-button";
import { MoreMenu } from "@/components/ui/more-menu";
import { PageHeader } from "@/components/ui/page-header";
import { currentUser, payrollVisibility } from "@/lib/authz";
import { CommentPanel } from "../../_comments/comment-panel";
import { db } from "@/lib/data";
import { formatDate, formatDateTime, formatPeriod, formatYenDisplay } from "@/lib/format";
import { ntaStatus, readerStatus } from "@/lib/reader/config";
import { timestampConfig } from "@/lib/timestamp/config";
import { Band } from "../_components/band";
import { DocumentHistory } from "../_components/document-history";
import { DocumentLinks, type LinkView } from "../_components/document-links";
import { DocumentMeta, type DocumentItems } from "../_components/document-meta";
import { DocumentPreview } from "../_components/document-preview";
import { LinkCandidates, type CandidateView } from "../_components/link-candidates";
import { documentTitle } from "../_components/list-query";
import { mailReadingFailure, ReadingSection, readingView } from "../_components/reading-section";
import { StartDocumentReading } from "../_components/reading-proposal";
import { ExpenseReview, type ExpenseReviewProps } from "../_components/expense-review";
import { ReadingProgress } from "../_components/reading-progress";
import { EvidenceAssessment } from "../_components/evidence-assessment";
import {
  EmailAttachmentDispositionButton,
  EmailEvidenceAttachments,
} from "../_components/email-evidence";
import { CancelRecordedEvidenceButton } from "../_components/cancel-recorded-evidence";
import { DiscardDocumentButton } from "../_components/discard-document";
import { hasRecordedLink, registrationActions } from "../_components/registration-actions";
import { recordedEvidenceSummary } from "../_components/recorded-evidence";
import { ReplaceDocumentButton } from "../_components/replace-document";
import { TimestampSection } from "../_components/timestamp-section";
import { timestampSummary } from "../_components/timestamp-summary";
import { VoidDocumentButton } from "../_components/void-document";

export const metadata: Metadata = { title: "証憑の詳細" };

const DOCUMENTS_BACK = { href: "/documents", label: "証憑" };

/** States of a statement line (05-ui-ux §2.2), for the summaries. */
const LINE_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: "未処理",
  registered: "登録済み",
  transfer: "振替",
  ignored: "無視",
};

function apart(days: number): string {
  return days === 0 ? "同じ日" : `${days} 日差`;
}

/** 「登録済み · 証憑あり」: a candidate that another document already evidences is marked. */
function candidateNote(status: string | null, documentCount: number): string | null {
  const notes = [status, documentCount > 0 ? "証憑あり" : null].filter(Boolean);
  return notes.length > 0 ? notes.join(" · ") : null;
}

/** 「第1期 No. 12 · 2026/11/05 · 摘要 · 1,650」 and the like (13 §4). */
function linkView(link: DocumentLinkEntry): LinkView {
  const label = DOCUMENT_LINK_KIND_LABELS[link.kind];
  switch (link.kind) {
    case "journal_entry":
      return {
        kind: link.kind,
        id: link.id,
        label,
        summary: `第${link.fiscalYearNo}期 No. ${link.no} · ${formatDate(link.entryDate)} · ${link.description} · ${formatYenDisplay(link.amount)}`,
        href: `/entries/${link.id}`,
        note: link.status === "posted" ? null : ENTRY_STATUS_LABELS[link.status],
      };
    case "wallet_transaction":
      return {
        kind: link.kind,
        id: link.id,
        label,
        summary: `${link.walletName} · ${formatDate(link.txnDate)} · ${link.description} · ${formatYenDisplay(link.amount)}`,
        href: null,
        note: link.status === "pending" ? null : (LINE_STATUS_LABELS[link.status] ?? null),
      };
    case "invoice":
      return { kind: link.kind, id: link.id, label, summary: link.number, href: null, note: null };
  }
}

/** 「取込 · 架空カード · 2026/11/01 – 2026/11/30 · 12 件」: the import that read this CSV (S4). */
function importLinkView(batch: DocumentDetail["importBatches"][number]): LinkView {
  const period =
    batch.periodFrom && batch.periodTo ? formatPeriod(batch.periodFrom, batch.periodTo) : null;
  return {
    kind: "import_batch",
    id: batch.id,
    label: "取込",
    summary: [batch.walletName, period, `${batch.importedCount} 件`].filter(Boolean).join(" · "),
    href: `/imports/${batch.id}`,
    note: null,
  };
}

/** 「この証憑から取引を登録」: the 支出 form with the document's items (empty ones left out). */
function newEntryHref(
  detail: DocumentDetail,
  draft: ReturnType<typeof expenseEvidenceDetails>,
): string {
  const params = new URLSearchParams({ type: "expense" });
  if (draft.date) params.set("date", draft.date);
  if (draft.amount) params.set("amount", draft.amount.toString());
  if (draft.partner.kind === "registered") {
    params.set("partner", draft.partner.id);
  } else if (draft.partner.kind === "candidate") {
    params.set("partnerName", draft.partner.name);
  }
  if (draft.note) params.set("description", draft.note);
  if (draft.taxCategoryCode) params.set("tax", draft.taxCategoryCode);
  if (draft.registrationNumberPresent !== null) {
    params.set("registered", draft.registrationNumberPresent ? "1" : "0");
  }
  params.set("document", detail.id);
  return `/entries/new?${params.toString()}`;
}

/** The state bands (13 §4): 無効, 差し替え済み → 新しい証憑, （元）の差し替え. */
function Bands({ detail }: { detail: DocumentDetail }) {
  const bands: ReactNode[] = [];
  if (detail.status === "voided") {
    bands.push(
      <Band key="voided">
        無効（{detail.voidedAt ? formatDateTime(detail.voidedAt) : "—"} · 理由:{" "}
        {detail.voidReason ?? "—"}）
      </Band>,
    );
  }
  if (detail.supersededBy) {
    bands.push(
      <Band key="superseded-by">
        差し替え済み →{" "}
        <Link
          href={`/documents/${detail.supersededBy.id}`}
          className="font-bold underline underline-offset-4"
        >
          {documentTitle(detail.supersededBy)}
        </Link>
      </Band>,
    );
  }
  if (detail.supersedes) {
    bands.push(
      <Band key="supersedes">
        <Link
          href={`/documents/${detail.supersedes.id}`}
          className="font-bold underline underline-offset-4"
        >
          {documentTitle(detail.supersedes)}
        </Link>{" "}
        の差し替え
      </Band>,
    );
  }
  if (detail.status === "voided" && !detail.supersededBy) {
    bands.push(
      <Band key="fixed">
        無効にした証憑は変えられません。正しいファイルは新しい証憑として保存します
      </Band>,
    );
  }
  if (bands.length === 0) return null;
  return <div className="mb-4 flex flex-col gap-2">{bands}</div>;
}

/**
 * 証憑の詳細 (13 §4): the preview, the items edited in place, the links, the candidates, 無効にする,
 * 差し替える, 「この証憑から取引を登録」 and the history. PC: preview left, the rest in 380px right.
 */
export default async function DocumentDetailPage({
  params,
  searchParams,
}: PageProps<"/documents/[id]">) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const origin = actionReturn(
    query.actionReturn ?? (query.origin === "actions" ? "/actions?category=record" : undefined),
  );
  const prisma = await db();
  const visibility = await payrollVisibility();
  const [detail, split, user, threads, expenseDraft] = await Promise.all([
    getDocumentDetail(prisma, id, visibility),
    getDocumentSplitContext(prisma, id),
    currentUser(),
    listBookComments(prisma, "document", id),
    prisma.expenseDraftEvidence.findFirst({
      where: { documentId: id },
      orderBy: { reportId: "desc" },
      select: { reportId: true },
    }),
  ]);
  if (!detail) notFound();
  const { books } = await loadCompanyFeatures();
  const linkedEntry = detail.links.find(
    (link) => link.kind === "journal_entry" && link.id === query.entry,
  );
  const back =
    origin?.back ??
    (books && linkedEntry ? { href: `/entries/${linkedEntry.id}`, label: "取引" } : null);
  const viewer = user.state === "registered" && user.role === "viewer";
  const comments = (
    <CommentPanel
      subject={{ target: "document", targetId: id }}
      threads={threads}
      replyTo={typeof query.reply === "string" ? query.reply : undefined}
      canResolve={!viewer}
    />
  );
  if (viewer) {
    const title = detail.originalName ?? DOCUMENT_KIND_LABELS[detail.kind];
    return (
      <>
        <PageHeader
          title={title}
          back={back ?? { href: "/actions?category=record", label: "要対応" }}
        />
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <DocumentPreview
            id={detail.id}
            mime={detail.mime}
            title={title}
            byteSize={detail.byteSize}
            sha256={detail.sha256}
            readModel={null}
          />
          {comments}
        </div>
      </>
    );
  }
  if (split?.splitChildren.length)
    return (
      <>
        <PageHeader
          title={detail.originalName ?? DOCUMENT_KIND_LABELS[detail.kind]}
          back={origin?.back ?? { href: "/books?tab=evidence", label: "証憑" }}
        />
        <p className="mb-3 text-[13px] text-muted">分割した証憑の元のファイルです。</p>
        <ul className="mb-4 flex flex-wrap gap-2">
          {split.splitChildren.map((child) => (
            <li key={child.id}>
              <ButtonLink href={`/books/evidence/${child.id}`} size="sm">
                {child.originalName ?? "分けた証憑を開く"}
              </ButtonLink>
            </li>
          ))}
        </ul>
        <DocumentPreview
          id={detail.id}
          mime={detail.mime}
          title={detail.originalName ?? "原本"}
          byteSize={detail.byteSize}
          sha256={detail.sha256}
          readModel={null}
        />
        <div className="my-4 lg:ml-auto lg:max-w-xl">{comments}</div>
      </>
    );
  const voided = detail.status === "voided";
  const mailedStatement =
    (await prisma.document.count({ where: { id, statementSections: { not: null } } })) > 0;
  const pendingStatement =
    mailedStatement &&
    user.state !== "unregistered" &&
    roleAtLeast(user.role, "accountant") &&
    (await listPendingStatementMail(prisma, id)).length > 0;
  const timestampSettings = timestampConfig();
  const timestamp = await getDocumentTimestamp(prisma, detail.id, timestampSettings?.from ?? null);
  const [proposal, readingStates, emailDetails, correspondence, retentionYears, paymentRequest] =
    await Promise.all([
      buildReadingProposal(prisma, detail.id),
      loadReadingStates(prisma, [detail.id]),
      detail.source === "email" || detail.mime !== "message/rfc822"
        ? documentEmailDetails(prisma, detail.id)
        : null,
      loadEvidenceCorrespondence(prisma, detail.id),
      listDocumentRetentionYears(prisma),
      prisma.paymentRequest.findFirst({
        where: { documentId: detail.id, status: { in: ["draft", "pending", "returned"] } },
        select: { id: true, status: true },
      }),
    ]);
  const readingState = readingStates.get(detail.id);
  const retention = evidenceRetention(detail.txnDate, retentionYears);
  const card = (await loadCardReceiptDefaults(prisma, [detail.id])).get(detail.id);
  const draft = expenseEvidenceDetails(detail, proposal, card);
  const email = emailDetails?.email;
  const attachments =
    email?.attachments
      .filter(({ document }) => document.status !== "voided")
      .map((attachment) => ({
        ...attachment.document,
        disposition: attachment.disposition,
        confidence: attachment.confidence,
        reason: attachment.reason,
        primary: attachment.primary,
      })) ?? [];
  const isEmailOriginal = detail.mime === "message/rfc822" && Boolean(email);
  const hasClassifiedPrimary = attachments.some(({ primary }) => primary);
  const awaitingOriginal = Boolean(
    email?.needsOriginal && !attachments.some(({ disposition }) => disposition !== "other"),
  );
  const problem = correspondence ? expenseEvidenceProblem(correspondence) : null;
  const canManuallyRecordEmail =
    email?.readAsMessage &&
    !attachments.length &&
    proposal?.status !== "proposed" &&
    readingState !== "queued" &&
    readingState !== "reading";
  const manualEmailKind = detail.kind === "receipt" || detail.kind === "invoice_in";
  const canRecordEmail =
    !mailedStatement &&
    !problem &&
    !hasClassifiedPrimary &&
    (!email ||
      (email.readAsMessage
        ? (canManuallyRecordEmail && manualEmailKind) ||
          correspondence?.expenseDecision === true ||
          readingState === "saved" ||
          readingState === "proposed"
        : !awaitingOriginal && attachments.length === 0));
  const recipient = correspondence?.recipientName ?? null;
  const originalDue = fromDbDateOrNull(email?.originalDueDate ?? null);
  const candidates = voided
    ? null
    : await findLinkCandidates(
        prisma,
        {
          documentId: detail.id,
          ...(draft.date ? { suggestedDate: draft.date } : {}),
          ...(draft.amount ? { suggestedAmount: draft.amount } : {}),
        },
        visibility,
      );
  // 取引と証憑を取り消す (13 §4.2): only for a transaction with this one evidence.
  const recorded = voided ? null : (await checkRecordedEvidence(prisma, detail.id)).target;
  // 支払 (25 §5): a received invoice (or one still in the inbox) without a registration in force
  // can be registered as unpaid; a registered one opens its payable.
  const payable = await loadDocumentPayableStatus(prisma, detail.id);
  const hasPayable = (payable?.state ?? null) !== null;
  const hasEntry = hasRecordedLink(detail.links);
  const booked =
    hasEntry || (hasPayable && payable?.state !== "cancelled") || Boolean(expenseDraft);
  const canRegisterPayable = !booked && !card && Boolean(payable?.canRegister) && canRecordEmail;
  const primaryPayable = canRegisterPayable && detail.kind === "invoice_in";
  const partners = (await listPartners(prisma))
    .filter((partner) => partner.isActive || partner.id === detail.partnerId)
    .map((partner) => ({
      value: partner.id,
      label: partner.isActive ? partner.name : `${partner.name}（無効）`,
    }));

  const names = await actorNames([detail.uploadedBy, ...detail.history.map((row) => row.actor)]);
  const title =
    email?.subject ??
    (detail.displayPartnerName && detail.txnDate && detail.amount !== null
      ? `${detail.displayPartnerName} ${formatDate(detail.txnDate)} ${formatYenDisplay(detail.amount)} 円`
      : documentTitle(detail));
  const meta = [
    ...(card ? [`${card.submitter}が提出`] : []),
    isEmailOriginal ? "メール原本" : DOCUMENT_KIND_LABELS[detail.kind],
    `${formatDateTime(detail.uploadedAt)} に ${names[detail.uploadedBy] ?? "名前未登録"} が保存`,
    DOCUMENT_SOURCE_LABELS[detail.source],
    ...(detail.originalName && detail.originalName !== title ? [detail.originalName] : []),
  ].join(" · ");
  const items: DocumentItems = {
    kind: detail.kind,
    txnDate: detail.txnDate ?? "",
    amount: formatYenInput(detail.amount),
    partnerId: detail.partnerId ?? "",
    partnerName: detail.partnerName ?? "",
    partnerLabel: detail.displayPartnerName ?? "",
    evidenceNumber: detail.evidenceNumber ?? "",
    evidenceReference: detail.evidenceReference ?? "",
    evidenceIssuerName: detail.evidenceIssuerName ?? "",
    invoiceRegistrationNumber: detail.invoiceRegistrationNumber ?? "",
    note: detail.note ?? "",
  };
  const linkKey = detail.links.map((link) => `${link.kind}:${link.id}`).join(",");
  const lineCandidates: CandidateView[] = (candidates?.walletTransactions ?? []).map((line) => ({
    kind: "wallet_transaction",
    id: line.id,
    date: formatDate(line.txnDate),
    apart: apart(line.daysApart),
    where: line.walletName,
    description: line.description,
    amount: formatYenDisplay(line.amount),
    note: candidateNote(
      line.status === "pending" ? null : (LINE_STATUS_LABELS[line.status] ?? null),
      line.documentCount,
    ),
  }));
  const entryCandidates: CandidateView[] = (candidates?.journalEntries ?? []).map((entry) => ({
    kind: "journal_entry",
    id: entry.id,
    date: formatDate(entry.entryDate),
    apart: apart(entry.daysApart),
    where: `第${entry.fiscalYearNo}期 No. ${entry.no}`,
    description: entry.description,
    amount: formatYenDisplay(entry.amount),
    note: candidateNote(null, entry.documentCount),
  }));
  const outboundById = new Map(
    (candidates?.walletTransactions ?? [])
      .filter((line) => line.status === "pending" && line.amount < 0n)
      .map(
        (line) =>
          [
            line.id,
            {
              id: line.id,
              txnDate: line.txnDate,
              walletName: line.walletName,
              description: line.description,
            },
          ] as const,
      ),
  );
  if (!voided) {
    for (const link of detail.links) {
      if (
        link.kind === "wallet_transaction" &&
        link.status === "pending" &&
        link.amount < 0n &&
        !outboundById.has(link.id)
      ) {
        outboundById.set(link.id, {
          id: link.id,
          txnDate: link.txnDate,
          walletName: link.walletName,
          description: link.description,
        });
      }
    }
  }
  const outbound = [...outboundById.values()];
  const reading = {
    documentId: detail.id,
    mime: detail.mime,
    readAsMessage: Boolean(email && (email.readAsMessage || attachments.length === 0)),
    voided,
    proposal,
    reader: readerStatus(),
    ntaEnabled: ntaStatus().enabled,
  };
  const canRegisterEntry = books && canRecordEmail && !booked;
  // The payment is probably booked already: linking comes first, recording again goes to the menu.
  const recordedPayment =
    canRegisterEntry && !primaryPayable && draft.date && draft.amount
      ? (
          await findRecordedPayments(prisma, [
            { id: detail.id, date: draft.date, amount: draft.amount },
          ])
        ).has(detail.id)
      : false;
  const readFirst =
    !card &&
    !isEmailOriginal &&
    canRegisterEntry &&
    !primaryPayable &&
    readingView(reading)?.state === "empty" &&
    readingState !== "queued" &&
    readingState !== "reading";
  const actions = registrationActions({
    canRegisterEntry,
    canRegisterPayable,
    primaryPayable,
    readFirst,
    recordedPayment,
  });
  const complex = needsEntryForm(proposal, card);
  const partnerName = draft.partner.kind === "none" ? null : draft.partner.name;
  const partnerId = draft.partner.kind === "registered" ? draft.partner.id : null;
  let expenseReview: ExpenseReviewProps | null = null;
  if (
    canRecordEmail &&
    !booked &&
    !complex &&
    !hasPayable &&
    draft.date &&
    draft.amount &&
    partnerName &&
    outbound.length
  ) {
    const [accounts, taxes, statement, inbox, segments] = await Promise.all([
      listAccountOptions(prisma, { kinds: ["expense", "asset"] }),
      listTaxCategoryOptions(prisma, { directions: ["purchase", "none"] }),
      outbound.length === 1 ? getWalletTransaction(prisma, outbound[0]!.id) : null,
      searchDocuments(prisma, documentSearchSchema.parse({ tab: "inbox" }), { pageSize: 2 }),
      listSegmentOptions(prisma),
    ]);
    const suggestion = statement?.suggestion;
    const next = inbox.rows.find((row) => row.id !== detail.id);
    const date = draft.date;
    // The statement line's date can be later than the document's, on which the expense is recorded.
    const suggestedTax =
      suggestion?.mode === "register"
        ? taxCategoryCodeOn(suggestion.taxCategoryCode, { date, origin: "saved" })
        : null;
    const taxCategoryCode = draft.taxCategoryCode ?? (card ? null : suggestedTax) ?? "";
    expenseReview = {
      documentId: detail.id,
      date,
      amount: draft.amount.toString(),
      partner: partnerName,
      partnerId,
      lines: outbound.map((line) => ({
        value: line.id,
        label: `${formatDate(line.txnDate)} · ${line.walletName} · ${line.description}`,
      })),
      accounts,
      taxes: taxes.filter((tax) => offersTaxCategory(tax.value, date, taxCategoryCode)),
      segments,
      segmentId: suggestion?.segmentId ?? (segments.length === 1 ? (segments[0]?.value ?? "") : ""),
      readAt: proposal?.readAt.toISOString() ?? "",
      accountId: card
        ? (card.accountId ?? "")
        : suggestion?.mode === "register" && suggestion.sources.account !== "default"
          ? (suggestion.accountId ?? "")
          : "",
      taxCategoryCode,
      hasExistingCandidates: Boolean(
        candidates?.journalEntries.length ||
        candidates?.walletTransactions.some((line) => line.status === "registered"),
      ),
      nextHref: origin?.completed ?? (next ? `/documents/${next.id}` : "/documents"),
    };
  }
  // 提案を保存 makes the saved items equal to the proposal: 項目 starts over from them then, and
  // not on every edit of a cell (which would take the focus away while tabbing through).
  const appliedKey = (proposal?.rows ?? [])
    .filter((row) => row.same)
    .map((row) => row.field)
    .join(",");

  return (
    <>
      <PageHeader
        title={<span className="wrap-anywhere">{title}</span>}
        meta={meta}
        back={back ?? DOCUMENTS_BACK}
        actions={
          voided ? (
            hasPayable ? (
              <ButtonLink
                href={withActionReturn(`/payables/${detail.id}`, origin?.back.href)}
                size="sm"
              >
                支払を開く
              </ButtonLink>
            ) : undefined
          ) : (
            <>
              {books && pendingStatement ? (
                <ButtonLink href={`/imports?document=${id}`} size="sm" variant="primary">
                  内容を確かめる
                </ButtonLink>
              ) : null}
              {hasPayable ? (
                <ButtonLink
                  href={withActionReturn(`/payables/${detail.id}`, origin?.back.href)}
                  size="sm"
                >
                  支払を開く
                </ButtonLink>
              ) : null}
              {actions.payable ? (
                <ButtonLink
                  href={withActionReturn(`/payables/new?document=${detail.id}`, origin?.back.href)}
                  size="sm"
                  variant="primary"
                >
                  支払予定を登録
                </ButtonLink>
              ) : null}
              {readFirst ? <StartDocumentReading documentId={detail.id} /> : null}
              {actions.entry ? (
                <ButtonLink
                  href={withActionReturn(newEntryHref(detail, draft), origin?.back.href)}
                  size="sm"
                  variant="primary"
                >
                  取引を登録
                </ButtonLink>
              ) : null}
              <MoreMenu>
                {actions.menuPayable ? (
                  <ButtonLink
                    href={withActionReturn(
                      `/payables/new?document=${detail.id}`,
                      origin?.back.href,
                    )}
                    size="sm"
                  >
                    支払予定を登録
                  </ButtonLink>
                ) : null}
                {actions.menuEntry ? (
                  <ButtonLink
                    href={withActionReturn(newEntryHref(detail, draft), origin?.back.href)}
                    size="sm"
                  >
                    取引を登録
                  </ButtonLink>
                ) : null}
                {split?.canSplit ? (
                  <ButtonLink href={`/books/evidence/${id}/split`} size="sm">
                    分ける
                  </ButtonLink>
                ) : null}
                <ReplaceDocumentButton documentId={detail.id} title={title} />
                {books && recorded ? (
                  <CancelRecordedEvidenceButton
                    documentId={detail.id}
                    targetId={recorded.id}
                    summary={recordedEvidenceSummary(recorded)}
                    reversalDate={recorded.reversalDate}
                  />
                ) : null}
                {detail.staged ? (
                  <DiscardDocumentButton
                    documentId={detail.id}
                    nextHref={(back ?? DOCUMENTS_BACK).href}
                  />
                ) : null}
                <VoidDocumentButton documentId={detail.id} title={title} />
              </MoreMenu>
            </>
          )
        }
      />
      {expenseDraft?.reportId ? (
        <p className="mb-4 text-sm">
          申請中 ·{" "}
          <Link className="underline" href={`/me/expenses/${expenseDraft.reportId}`}>
            立替精算を開く
          </Link>
        </p>
      ) : null}
      {paymentRequest ? (
        <p className="mb-4 text-sm">
          <Link
            href={`/me/payment-requests/${paymentRequest.id}`}
            className="underline underline-offset-4"
          >
            支払依頼 ·{" "}
            {paymentRequest.status === "pending"
              ? "承認待ち"
              : paymentRequest.status === "returned"
                ? "差戻し"
                : "下書き"}
          </Link>
        </p>
      ) : null}
      <Bands detail={detail} />
      {recordedPayment ? (
        <div className="mb-4">
          <Band tone="warn">
            同じ金額・近い日付の登録済みの取引があります。同じ支払いなら、候補から紐づけてください。
          </Band>
        </div>
      ) : null}
      {split?.splitParent ? (
        <p className="mb-3 text-[13px] text-muted">
          分割元{" "}
          <Link
            href={`/books/evidence/${split.splitParent.id}`}
            className="font-bold underline underline-offset-4"
          >
            {split.splitParent.originalName ?? "元の証憑を開く"}
          </Link>
        </p>
      ) : null}
      {!isEmailOriginal && (readingState === "queued" || readingState === "reading") ? (
        <ReadingProgress state={readingState} />
      ) : (!isEmailOriginal || reading.readAsMessage) && readingState === "failed" && !proposal ? (
        <div className="mb-4">
          <Band>自動読み取りが完了していません。手動で読み取るか、項目を入力してください。</Band>
        </div>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px] lg:items-start">
        <DocumentPreview
          id={detail.id}
          title={title}
          mime={detail.mime}
          byteSize={detail.byteSize}
          sha256={detail.sha256}
          readModel={proposal?.model ?? null}
          {...(email ? { emailText: email.previewText } : {})}
        />
        <div className="flex min-w-0 flex-col gap-6">
          {email && !voided ? (
            <EmailEvidenceAttachments
              id={detail.id}
              awaiting={awaitingOriginal}
              canRead={readerStatus().enabled && (email.readAsMessage || attachments.length === 0)}
              previouslyRead={Boolean(proposal)}
              readingFailure={mailReadingFailure(reading)}
              skipped={email.skippedAttachments}
              attachments={attachments}
              separateAvailable={
                email.readAsMessage &&
                attachments.length > 0 &&
                detail.status === "inbox" &&
                !detail.links.length &&
                !hasPayable &&
                !correspondence?.parent &&
                !correspondence?.followUps.length &&
                proposal?.status !== "proposed" &&
                readingState !== "queued" &&
                readingState !== "reading"
              }
              showManualHint={Boolean(canManuallyRecordEmail && !manualEmailKind && !problem)}
              senderDomain={email.senderDomain}
              linkDomains={email.linkDomains}
              due={originalDue ? formatDate(originalDue) : null}
              subject={email.subject}
              sender={email.sender}
              sentAt={email.sentAt ? formatDateTime(email.sentAt) : null}
              receivedOn={formatDateTime(detail.uploadedAt)}
            />
          ) : null}
          {emailDetails?.sources.map((source) => (
            <div key={source.id} className="flex flex-wrap items-center gap-2">
              <Link
                href={`/documents/${source.id}`}
                className="text-[13px] font-bold underline underline-offset-4"
              >
                元のメールを開く
              </Link>
              {source.disposition === "other" ? (
                <EmailAttachmentDispositionButton
                  id={detail.id}
                  emailId={source.id}
                  disposition="evidence"
                />
              ) : (
                <EmailAttachmentDispositionButton
                  id={detail.id}
                  emailId={source.id}
                  disposition="other"
                />
              )}
              {source.reason ? (
                <span className="text-[13px] text-muted">{source.reason}</span>
              ) : null}
            </div>
          ))}
          {correspondence && !voided ? (
            <EvidenceAssessment
              id={detail.id}
              message={problem}
              recipient={recipient}
              allowExpense={
                correspondence.evidenceDisposition === "other_recipient" ||
                correspondence.evidenceDisposition === "non_transaction"
              }
              decision={correspondence.expenseDecision}
              parent={
                correspondence.parent
                  ? {
                      id: correspondence.parent.id,
                      title: correspondence.parent.originalName ?? "代表の証憑",
                    }
                  : null
              }
              followUps={correspondence.followUps.map((row) => ({
                id: row.id,
                title: row.originalName ?? "関連する証憑",
              }))}
              candidates={correspondence.candidates.map((row) => ({
                id: row.id,
                title: row.originalName ?? "証憑",
                detail: [
                  row.txnDate ? formatDate(fromDbDate(row.txnDate)) : null,
                  row.amount === null ? null : `${formatYenDisplay(row.amount)} 円`,
                ]
                  .filter(Boolean)
                  .join(" · "),
              }))}
            />
          ) : null}
          {expenseReview ? <ExpenseReview key={detail.id} {...expenseReview} /> : null}
          {!isEmailOriginal && !mailedStatement ? (
            <ReadingSection {...reading} hideReadButton={readFirst} />
          ) : null}
          <p className="flex flex-wrap items-center gap-1 text-[13px] font-bold text-muted">
            保存期限{" "}
            {retention
              ? `${formatDate(retention.date)}${retention.estimated ? "（目安）" : ""}`
              : "未確定"}
            <InfoButton label="保存期限">
              申告期限の翌日から 7 年。欠損金がある期は 10 年です。
            </InfoButton>
          </p>
          {timestamp ? (
            <TimestampSection
              documentId={detail.id}
              timestamp={timestampSummary(timestamp, timestampSettings !== null && !voided)}
            />
          ) : null}
          {/* A new link can fill empty items on the server: the cells start over from them. */}
          {!isEmailOriginal ? (
            <DocumentMeta
              key={`${detail.status}|${linkKey}|${appliedKey}`}
              id={detail.id}
              items={items}
              partners={partners}
              voided={voided}
              unsorted={detail.unsorted}
            />
          ) : email?.readAsMessage &&
            !hasClassifiedPrimary &&
            !problem &&
            (canManuallyRecordEmail || manualEmailKind) ? (
            <details
              className="rounded-lg border border-line p-3"
              open={manualEmailKind && !proposal}
            >
              <summary className="cursor-pointer font-bold">本文から証憑を入力</summary>
              <div className="mt-3">
                <DocumentMeta
                  id={detail.id}
                  items={items}
                  partners={partners}
                  voided={voided}
                  unsorted={detail.unsorted}
                />
              </div>
            </details>
          ) : null}
          {comments}
          <DocumentLinks
            documentId={detail.id}
            links={
              books
                ? [...detail.importBatches.map(importLinkView), ...detail.links.map(linkView)]
                : detail.links.filter((link) => link.kind === "invoice").map(linkView)
            }
            canUnlink={!voided}
          />
          {books && !isEmailOriginal && candidates && canRecordEmail ? (
            <LinkCandidates
              documentId={detail.id}
              basis={candidates.basis}
              walletTransactions={lineCandidates}
              journalEntries={entryCandidates}
            />
          ) : null}
        </div>
      </div>
      <DocumentHistory rows={detail.history} names={names} />
    </>
  );
}
