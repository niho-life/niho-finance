"use client";

import type { DocumentDeal } from "@niho-finance/db";
import type {
  EntryCandidates,
  ExpenseFormOptions,
  ExpenseWaitDraft,
  loadExpenseAssetLimits,
} from "@niho-finance/db";
import {
  DOCUMENT_KIND_LABELS,
  extensionForMime,
  formatYenInput,
  isPreviewableMime,
  type CalendarDate,
} from "@niho-finance/ledger";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { DefaultWalletsButton } from "@/components/wallets/default-wallets-button";
import { Button, ButtonLink } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { useReadingStates } from "@/lib/documents/use-reading-states";
import { evidenceFoodRate, selectedEvidenceTax } from "@/lib/evidence-tax";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { DiscardDocumentButton } from "../../documents/_components/discard-document";
import { loadExpenseEvidenceAction, type ExpenseEvidenceSelection } from "../../expenses/actions";
import {
  ExpenseClaimForm,
  type ExpenseClaimInitial,
} from "../../expenses/_components/expense-claim-form";
import {
  SimpleEntryForm,
  type GuidedExpensePayment,
  type SimpleEntryInitial,
} from "./simple-entry-form";

type Method = GuidedExpensePayment["kind"] | "employee";

const METHODS: readonly { key: Method; title: string; description: string }[] = [
  { key: "company", title: "会社の口座・カード", description: "明細と照合して記録します" },
  { key: "cash", title: "現金", description: "現金から支払った経費です" },
  { key: "owner", title: "役員が自分のお金で払った", description: "役員立替として記録します" },
  { key: "employee", title: "従業員が立て替えた", description: "立替精算として未払で記録します" },
  { key: "unpaid", title: "まだ払っていない", description: "支払予定として記録します" },
];

export function EvidencePreview({
  evidence,
  actions,
}: {
  evidence: ExpenseEvidenceSelection;
  actions?: ReactNode;
}) {
  const fileHref = `/api/documents/${evidence.id}/file`;
  const format = (extensionForMime(evidence.mime) ?? evidence.mime).toUpperCase();
  const preview =
    evidence.mime === "application/pdf" ? (
      <iframe
        src={fileHref}
        title={`${evidence.title} のプレビュー`}
        className="block h-[30vh] min-h-40 w-full bg-surface sm:h-[40vh] lg:h-[70vh]"
      />
    ) : isPreviewableMime(evidence.mime) ? (
      // eslint-disable-next-line @next/next/no-img-element -- evidence is served as stored
      <img
        src={fileHref}
        alt={`${evidence.title} のプレビュー`}
        className="mx-auto block max-h-[30vh] min-h-40 w-auto max-w-full object-contain sm:max-h-[40vh] lg:max-h-[70vh]"
      />
    ) : (
      <p className="px-4 py-10 text-center text-sm text-muted">この形式はプレビューできません</p>
    );

  return (
    <section aria-label="証憑の原本" className="min-w-0">
      <h2 className="mb-2 text-[13px] font-bold text-muted lg:sr-only">証憑の原本</h2>
      <div className="overflow-hidden rounded-card border border-border bg-surface-2">
        {preview}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
        <span className="min-w-0 break-words font-semibold">{evidence.title}</span>
        <a href={fileHref} target="_blank" rel="noopener" className="font-bold underline">
          ファイルを開く
        </a>
        <span className="text-muted">{format}</span>
        {actions}
      </div>
      {evidence.foreignAmount ? (
        <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
          外貨の合計:{" "}
          <span className="num">
            {evidence.foreignAmount.currency} {evidence.foreignAmount.amount}
          </span>
        </p>
      ) : null}
      {evidence.readingIssues?.length ? (
        <div className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn">
          <p className="font-bold">読み取りの指摘</p>
          <ul className="mt-1 list-disc pl-5">
            {evidence.readingIssues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export function ExpenseRecordFlow({
  deal,
  options,
  candidates,
  today,
  initial,
  sourceEvidence,
  defaultClaimantId,
  waitDraft,
  returnNext,
  completedHref,
  initialPayment = null,
  initialCompanyWalletId,
  nextHref,
  discardedHref,
  assetLimits,
}: {
  deal?: DocumentDeal | null;
  options: ExpenseFormOptions;
  candidates: EntryCandidates;
  today: CalendarDate;
  initial: SimpleEntryInitial;
  sourceEvidence?: ExpenseEvidenceSelection | null;
  defaultClaimantId: string;
  waitDraft?: ExpenseWaitDraft | null;
  returnNext?: string;
  completedHref?: string;
  initialPayment?: Method | null;
  /** The account or card the person paid the last evidence with. */
  initialCompanyWalletId?: string | undefined;
  /** 続けて記録: the next document. */
  nextHref?: string | undefined;
  /** Where to go when the photo of the page is cancelled (13 §4.2). */
  discardedHref?: string | undefined;
  assetLimits: Readonly<Awaited<ReturnType<typeof loadExpenseAssetLimits>>>;
}) {
  const [evidence, setEvidence] = useState<ExpenseEvidenceSelection | null>(sourceEvidence ?? null);
  const [formInitial, setFormInitial] = useState(initial);
  const initialWallet = initial.counterpart?.startsWith("wallet:")
    ? options.entry.wallets.find((wallet) => wallet.id === initial.counterpart?.slice(7))
    : undefined;
  const [method, setMethod] = useState<Method | null>(() =>
    waitDraft
      ? initialPayment === "company"
        ? "company"
        : null
      : (initialPayment ??
        (initialWallet?.kind === "bank" || initialWallet?.kind === "card"
          ? "company"
          : initialWallet?.kind === "cash"
            ? "cash"
            : initialWallet?.kind === "owner"
              ? "owner"
              : null)),
  );
  const initialCompanyId =
    waitDraft?.walletId ??
    initialCompanyWalletId ??
    (initialWallet?.kind === "bank" || initialWallet?.kind === "card"
      ? initialWallet.id
      : (options.entry.wallets.find(
          (wallet) => wallet.isActive && (wallet.kind === "bank" || wallet.kind === "card"),
        )?.id ?? ""));
  const [companyWalletId, setCompanyWalletId] = useState(initialCompanyId);
  const [createdWallets, setCreatedWallets] = useState<{
    cashWalletId: string;
    ownerWalletId: string;
  } | null>(null);
  const cashWalletId =
    createdWallets?.cashWalletId ??
    options.entry.wallets.find((wallet) => wallet.kind === "cash" && wallet.isActive)?.id ??
    "";
  const ownerWalletId =
    createdWallets?.ownerWalletId ??
    options.entry.wallets.find((wallet) => wallet.kind === "owner" && wallet.isActive)?.id ??
    "";
  const companyWallets = options.entry.wallets.filter(
    (wallet) => wallet.isActive && (wallet.kind === "bank" || wallet.kind === "card"),
  );
  const claimants = options.claimants.map((claimant) => ({
    id: claimant.id,
    label:
      claimant.name && claimant.name !== claimant.email
        ? `${claimant.name}（${claimant.email}）`
        : claimant.email,
  }));
  const inbox = options.inboxDocuments.map((row) => ({
    id: row.id,
    title: row.originalName ?? DOCUMENT_KIND_LABELS[row.kind],
    kind: DOCUMENT_KIND_LABELS[row.kind],
    date: row.txnDate ? formatDate(row.txnDate) : null,
    amount: row.amount === null ? null : formatYenDisplay(row.amount),
    partner: row.partnerName,
  }));
  // 税区分 of the document the page was opened with leaves with that document.
  const ownTaxCategoryCode = sourceEvidence && !waitDraft ? undefined : initial.taxCategoryCode;
  // 読み取り中の証憑: wait, then hand the values to the open form and to the ones opened later.
  const pendingId = !waitDraft && evidence?.readingPending ? evidence.id : null;
  const { summaries, timedOut } = useReadingStates(pendingId ? [pendingId] : []);
  const readingState = pendingId ? summaries.get(pendingId)?.state : undefined;
  const [lateEvidence, setLateEvidence] = useState<ExpenseEvidenceSelection | null>(null);
  const [unread, setUnread] = useState(false);
  const currentId = useRef(evidence?.id);
  const finishReading = useEffectEvent((next: ExpenseEvidenceSelection, manual: boolean) => {
    if (currentId.current !== next.id) return;
    const done = { ...next, readingPending: false };
    setUnread(manual);
    setEvidence(done);
    setLateEvidence(done);
    const amount = next.amount === null ? null : BigInt(next.amount);
    const partnerId = options.entry.partners.some(
      (partner) => partner.id === next.partnerId && partner.isActive,
    )
      ? (next.partnerId ?? "")
      : "";
    // Only the empty values: a form opened from here on has nothing typed in it yet.
    setFormInitial((current) => ({
      ...current,
      entryDate: current.entryDate ?? next.txnDate ?? undefined,
      amount:
        current.amount ??
        (amount !== null && amount > 0n ? formatYenInput(amount) : current.amount),
      partnerId: current.partnerId || partnerId,
      partnerNameCandidate:
        current.partnerId || partnerId
          ? undefined
          : (current.partnerNameCandidate ?? next.partnerName ?? undefined),
      description: current.description || next.description?.slice(0, 200),
      descriptionTruncated: (next.description?.length ?? 0) > 200,
      suggestedAccountId: next.suggestedAccountId ?? undefined,
      taxCategoryCode: selectedEvidenceTax(next)?.proposal ?? current.taxCategoryCode,
      evidenceFoodRate: evidenceFoodRate(next.taxCategoryCode),
      registrationNumberPresent: next.registrationNumberPresent ?? undefined,
    }));
  });
  const settledId = readingState && readingState !== "reading" ? pendingId : null;
  useEffect(() => {
    if (!settledId) return;
    const manual = readingState === "manual";
    void loadExpenseEvidenceAction(settledId).then((result) => {
      if (result.ok) finishReading(result.data, manual);
      else if (currentId.current === settledId) setUnread(true);
    });
  }, [settledId, readingState]);
  const readingMessage = unread
    ? "読み取れませんでした。手で入力してください"
    : !pendingId
      ? null
      : timedOut
        ? "読み取りに時間がかかっています。手で入力できます"
        : "読み取り中";

  function handleEvidenceChange(next: ExpenseEvidenceSelection | null) {
    currentId.current = next?.id;
    setLateEvidence(null);
    setUnread(false);
    setEvidence(next);
    if (!next) {
      setFormInitial((current) => ({
        ...current,
        taxCategoryCode: ownTaxCategoryCode,
        evidenceFoodRate: null,
        registrationNumberPresent: undefined,
        suggestedAccountId: undefined,
        documentId: undefined,
        documentName: undefined,
      }));
      return;
    }
    if (next.cardReceipt && !waitDraft) {
      setMethod("company");
      setCompanyWalletId(next.cardWalletId ?? "");
    }
    const amount = next.amount === null ? null : BigInt(next.amount);
    const partnerId =
      next.partnerId &&
      options.entry.partners.some((partner) => partner.id === next.partnerId && partner.isActive)
        ? next.partnerId
        : "";
    setFormInitial((current) => ({
      ...current,
      entryDate: next.txnDate ?? current.entryDate,
      amount: amount !== null && amount > 0n ? formatYenInput(amount) : current.amount,
      partnerId,
      partnerNameCandidate: partnerId ? undefined : (next.partnerName ?? undefined),
      description: next.description?.slice(0, 200) ?? current.description,
      descriptionTruncated: (next.description?.length ?? 0) > 200,
      taxCategoryCode: waitDraft
        ? ownTaxCategoryCode
        : next.cardReceipt
          ? (next.taxCategoryCode ?? undefined)
          : (selectedEvidenceTax(next)?.proposal ?? ownTaxCategoryCode),
      evidenceFoodRate: evidenceFoodRate(next.taxCategoryCode),
      registrationNumberPresent: next.registrationNumberPresent ?? undefined,
      ...(next.cardReceipt ? { accountId: next.suggestedAccountId ?? undefined } : {}),
      suggestedAccountId: next.cardReceipt ? undefined : (next.suggestedAccountId ?? undefined),
      documentId: next.id,
      documentName: next.title,
    }));
  }
  const claimAmount = waitDraft
    ? formatYenInput(
        waitDraft.form.detailLines.reduce(
          (total, line) => total + BigInt(line.amount),
          BigInt(waitDraft.form.amount),
        ),
      )
    : formInitial.amount;
  const claimInitial: ExpenseClaimInitial = {
    ...(formInitial.entryDate ? { spentOn: formInitial.entryDate } : {}),
    ...(claimAmount ? { amount: claimAmount } : {}),
    ...(formInitial.description ? { description: formInitial.description } : {}),
    ...(formInitial.accountId ? { accountId: formInitial.accountId } : {}),
    ...(formInitial.suggestedAccountId
      ? { suggestedAccountId: formInitial.suggestedAccountId }
      : {}),
    ...(formInitial.taxCategoryCode ? { taxCategoryCode: formInitial.taxCategoryCode } : {}),
    ...(formInitial.taxByDefault ? { taxByDefault: true } : {}),
    evidenceFoodRate: formInitial.evidenceFoodRate ?? null,
    ...(formInitial.segmentId ? { segmentId: formInitial.segmentId } : {}),
    ...(formInitial.partnerId ? { partnerId: formInitial.partnerId } : {}),
    ...(formInitial.partnerNameCandidate
      ? { partnerNameCandidate: formInitial.partnerNameCandidate }
      : {}),
    ...((formInitial.description?.length ?? 0) > 60
      ? { descriptionTruncated: true }
      : formInitial.descriptionTruncated
        ? { descriptionTruncated: true }
        : {}),
    ...(formInitial.registrationNumberPresent === undefined
      ? {}
      : { registrationNumberPresent: formInitial.registrationNumberPresent }),
    ...(evidence ? { documentId: evidence.id, documentName: evidence.title } : {}),
  };
  const flowInitial: SimpleEntryInitial = {
    ...formInitial,
    documentId: evidence?.id,
    documentName: evidence?.title,
  };
  const evidenceLink = evidence ? { id: evidence.id, name: evidence.title } : undefined;

  function choose(next: Method) {
    setMethod(next);
    if (next === "company" && !companyWalletId && companyWallets[0])
      setCompanyWalletId(companyWallets[0].id);
  }

  return (
    <div
      className={
        evidence
          ? "grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-6"
          : "max-w-3xl"
      }
    >
      {evidence ? (
        <aside className="min-w-0 lg:sticky lg:top-4 lg:self-start">
          <EvidencePreview
            evidence={evidence}
            actions={
              // Only the document the page was opened with: another one belongs to the open form.
              evidence.staged && discardedHref && evidence.id === sourceEvidence?.id ? (
                <DiscardDocumentButton documentId={evidence.id} nextHref={discardedHref} />
              ) : null
            }
          />
        </aside>
      ) : null}
      <section className="min-w-0" aria-labelledby="expense-method-title">
        <p
          aria-live="polite"
          className={
            readingMessage ? "mb-3 rounded-lg bg-surface-2 px-3.5 py-2.5 text-sm" : "sr-only"
          }
        >
          {readingMessage}
        </p>
        {waitDraft && method !== "company" ? (
          <p className="mb-4 text-sm text-muted">会社明細待ち</p>
        ) : null}
        {!method ? (
          <>
            <h2 id="expense-method-title" className="mb-3 text-base font-bold">
              何で払いましたか？
            </h2>
            <div className="grid gap-2 sm:grid-cols-2">
              {METHODS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="min-h-20 rounded-card border border-border bg-surface px-4 py-3 text-left hover:border-border-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  onClick={() => choose(item.key)}
                >
                  <span className="block text-sm font-bold">{item.title}</span>
                  <span className="mt-1 block text-[12px] text-muted">{item.description}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="expense-method-title" className="text-base font-bold">
                {METHODS.find((item) => item.key === method)?.title}
              </h2>
              <Button size="sm" variant="ghost" onClick={() => setMethod(null)}>
                支払方法を選び直す
              </Button>
            </div>
            {method === "company" ? (
              companyWallets.length ? (
                <label className="flex max-w-xl flex-col gap-1 text-[12px] font-bold text-muted">
                  支払元の口座・カード
                  <Select
                    value={companyWalletId}
                    onChange={(event) => setCompanyWalletId(event.currentTarget.value)}
                  >
                    {!companyWalletId ? <option value="">選ぶ</option> : null}
                    {companyWallets.map((wallet) => (
                      <option key={wallet.id} value={wallet.id}>
                        {wallet.name}
                      </option>
                    ))}
                  </Select>
                </label>
              ) : (
                <div className="rounded-lg bg-warn-soft px-3.5 py-3 text-sm">
                  会社の口座・カードがありません
                  <ButtonLink href="/settings/wallets" size="sm" className="mt-2">
                    口座を登録
                  </ButtonLink>
                </div>
              )
            ) : null}
            {method === "employee" ? (
              claimants.length ? (
                <ExpenseClaimForm
                  deal={deal}
                  claimants={claimants}
                  defaultClaimantId={defaultClaimantId}
                  options={options.entry}
                  accounts={options.expenseAccounts}
                  inbox={inbox}
                  ownerWalletId={ownerWalletId || null}
                  today={today}
                  initial={claimInitial}
                  waitResolution={waitDraft ?? undefined}
                  returnNext={returnNext}
                  completedHref={completedHref}
                  candidates={candidates}
                  onEvidenceChange={handleEvidenceChange}
                  lateEvidence={lateEvidence}
                  nextHref={nextHref}
                />
              ) : (
                <p className="rounded-lg bg-warn-soft px-3.5 py-3 text-sm">
                  立替えた人に選べる利用者がいません
                </p>
              )
            ) : method === "cash" || method === "owner" ? (
              (method === "cash" ? cashWalletId : ownerWalletId) ? (
                <SimpleEntryForm
                  deal={deal}
                  key={`${method}:${method === "cash" ? cashWalletId : ownerWalletId}`}
                  type="expense"
                  options={options.entry}
                  assetLimits={assetLimits}
                  initialAssetDecision={waitDraft?.form.assetDecision}
                  candidates={candidates}
                  today={today}
                  initial={flowInitial}
                  linkDocument={evidenceLink}
                  onEvidenceChange={handleEvidenceChange}
                  waitResolution={waitDraft ?? undefined}
                  returnNext={returnNext}
                  completedHref={completedHref}
                  lateEvidence={lateEvidence}
                  nextHref={nextHref}
                  guidedPayment={{
                    kind: method,
                    walletId: method === "cash" ? cashWalletId : ownerWalletId,
                  }}
                  evidenceChoices={options.inboxDocuments}
                />
              ) : (
                <div className="flex flex-col items-start gap-2 rounded-lg bg-warn-soft px-3.5 py-3 text-sm">
                  {method === "cash" ? "現金" : "役員立替"}
                  の口座がありません
                  <DefaultWalletsButton variant="secondary" onCreated={setCreatedWallets} />
                </div>
              )
            ) : method === "company" ? (
              companyWalletId ? (
                <SimpleEntryForm
                  deal={deal}
                  key={`company:${companyWalletId}`}
                  type="expense"
                  options={options.entry}
                  assetLimits={assetLimits}
                  initialAssetDecision={waitDraft?.form.assetDecision}
                  candidates={candidates}
                  today={today}
                  initial={flowInitial}
                  linkDocument={evidenceLink}
                  onEvidenceChange={handleEvidenceChange}
                  lateEvidence={lateEvidence}
                  nextHref={nextHref}
                  guidedPayment={{
                    kind: "company",
                    walletId: companyWalletId,
                    requestId: waitDraft?.requestId,
                  }}
                  evidenceChoices={options.inboxDocuments}
                />
              ) : null
            ) : (
              <SimpleEntryForm
                deal={deal}
                key="unpaid"
                type="expense"
                options={options.entry}
                assetLimits={assetLimits}
                initialAssetDecision={waitDraft?.form.assetDecision}
                candidates={candidates}
                today={today}
                initial={flowInitial}
                linkDocument={evidenceLink}
                onEvidenceChange={handleEvidenceChange}
                lateEvidence={lateEvidence}
                nextHref={nextHref}
                guidedPayment={{ kind: "unpaid" }}
                waitResolution={waitDraft ?? undefined}
                returnNext={returnNext}
                completedHref={completedHref}
                evidenceChoices={options.inboxDocuments}
              />
            )}
          </div>
        )}
      </section>
    </div>
  );
}
