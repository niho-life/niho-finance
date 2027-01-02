"use client";

import { DealField } from "@/components/entry-deal";
import type { DocumentDeal } from "@niho-finance/db";
import { BooksLink, useBooks } from "@/components/app-shell/books-context";
import { NumberedEvidenceFields } from "@/components/ui/numbered-evidence-fields";

import type {
  EntryCandidates,
  EntryFormAccount,
  EntryFormOptions,
  ExpenseWaitDraft,
} from "@niho-finance/db";
import {
  buildDetailedSimpleEntry,
  CORPORATE_SEGMENT_CODE,
  formatYenInput,
  getTaxCategory,
  isCalendarDate,
  LedgerValidationError,
  parseYenInput,
  splitTaxInclusive,
} from "@niho-finance/ledger";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, withoutFieldErrors, type ActionError } from "@/lib/action-types";
import { expenseTaxCategory, selectedEvidenceTax, type TaxSource } from "@/lib/evidence-tax";
import { entryNo, formatYenDisplay } from "@/lib/format";
import { accountFromReading, lateReadingPatch, type ReadingField } from "@/lib/late-reading";
import { actionHref } from "@/lib/action-center-view";
import { Uploader } from "../../documents/_components/uploader";
import {
  AccountAutocomplete,
  dateProblem,
  fiscalYearOn,
  FormAlerts,
  TaxCategoryOptions,
} from "../../entries/_components/form-kit";
import { submitExpenseClaimAction } from "../actions";
import { loadExpenseEvidenceAction, type ExpenseEvidenceSelection } from "../actions";

/** An inbox document to choose (要対応の証憑から選ぶ). */
export interface InboxDocumentView {
  id: string;
  title: string;
  /** 領収書 / 請求書 … */
  kind: string;
  date: string | null;
  /** Formatted, or `null` when the document has none. */
  amount: string | null;
  partner: string | null;
}

export interface ClaimantOption {
  id: string;
  label: string;
}

export interface ExpenseClaimInitial {
  spentOn?: string;
  amount?: string;
  description?: string;
  accountId?: string;
  suggestedAccountId?: string;
  taxCategoryCode?: string;
  /** As in `SimpleEntryInitial`. */
  taxByDefault?: boolean;
  evidenceFoodRate?: number | null;
  segmentId?: string;
  partnerId?: string;
  partnerNameCandidate?: string;
  documentId?: string;
  descriptionTruncated?: boolean;
  registrationNumberPresent?: boolean;
  documentName?: string;
}

interface Draft {
  externalNumber: string;
  duplicateReason: string;
  claimantId: string;
  spentOn: string;
  amount: string;
  description: string;
  accountId: string;
  taxCategoryCode: string;
  segmentId: string;
  partnerId: string;
  documentId: string;
}

/** The fields chosen by hand: the defaults (取引先 → 科目) no longer overwrite them. */
interface Edited {
  accountId: boolean;
  segmentId: boolean;
}

const FIELDS = new Set([
  "externalNumber",
  "duplicateReason",
  "claimantId",
  "spentOn",
  "amount",
  "description",
  "accountId",
  "taxCategoryCode",
  "segmentId",
  "partnerId",
  "documentId",
]);

const DEFAULT_TAX = "purchase_10";

/** A purchase category or 対象外: what a receipt can have. */
function fitsPurchase(code: string | null | undefined): code is string {
  if (!code) return false;
  const direction = getTaxCategory(code)?.direction;
  return direction === "purchase" || direction === "none";
}

/**
 * 立替を出す (23-users-and-expenses §6): 立替えた人 (yourself by default), 利用日, 金額, 内容, and the
 * parts of 支出 (科目・税区分・セグメント・取引先), with a document from the inbox or a new file.
 * 提出 posts the accrual on 利用日 and returns to the list.
 */
export function ExpenseClaimForm({
  deal,
  claimants,
  defaultClaimantId,
  options,
  accounts,
  inbox,
  ownerWalletId,
  today,
  initial,
  candidates,
  onEvidenceChange,
  waitResolution,
  returnNext,
  completedHref,
  lateEvidence,
  nextHref,
}: {
  deal?: DocumentDeal | null;
  claimants: readonly ClaimantOption[];
  defaultClaimantId: string;
  options: EntryFormOptions;
  /** What 支出 offers (`loadExpenseFormOptions().expenseAccounts`). */
  accounts: readonly EntryFormAccount[];
  inbox: readonly InboxDocumentView[];
  ownerWalletId: string | null;
  today: string;
  initial?: ExpenseClaimInitial;
  candidates?: EntryCandidates;
  onEvidenceChange?: (evidence: ExpenseEvidenceSelection | null) => void;
  waitResolution?: ExpenseWaitDraft | undefined;
  returnNext?: string;
  completedHref?: string;
  /** A reading that finished while the form was open: it fills what has not been changed. */
  lateEvidence?: ExpenseEvidenceSelection | null;
  /** 続けて記録: the next document, opened once this one is submitted. */
  nextHref?: string | undefined;
}) {
  const [dealId, setDealId] = useState("");
  const id = useId();
  const router = useRouter();
  const toast = useToast();

  const lookups = useMemo(
    () => ({
      accounts: new Map(accounts.map((account) => [account.id, account])),
      partners: new Map(options.partners.map((partner) => [partner.id, partner])),
      corporateSegmentId:
        options.segments.find((segment) => segment.code === CORPORATE_SEGMENT_CODE)?.id ?? "",
    }),
    [accounts, options],
  );

  /** 取引先の前回 → 取引先 → 読み取りの候補, for the fields not chosen by hand (11 §4). */
  function withDefaults(
    draft: Draft,
    edited: Edited,
    taxSource: TaxSource,
    suggestion: string | undefined,
  ): Draft {
    const partner = lookups.partners.get(draft.partnerId);
    const accountId = edited.accountId
      ? draft.accountId
      : ([
          candidates?.partnerPresets[draft.partnerId]?.expense?.accountId,
          partner?.defaultAccountId,
          suggestion,
        ].find((candidate): candidate is string =>
          Boolean(candidate && lookups.accounts.has(candidate)),
        ) ?? draft.accountId);
    const account = lookups.accounts.get(accountId);
    const exempt = fiscalYearOn(draft.spentOn, options.fiscalYears)?.consumptionTax === "exempt";
    const tax = (
      exempt
        ? [account?.defaultTaxCategoryCode]
        : [partner?.defaultTaxCategoryCode, account?.defaultTaxCategoryCode]
    ).find(fitsPurchase);
    return {
      ...draft,
      accountId,
      taxCategoryCode: expenseTaxCategory({
        exempt,
        resumed: Boolean(waitResolution),
        source: taxSource,
        defaults: tax,
        fallback: DEFAULT_TAX,
        date: draft.spentOn,
        accountCode: account?.code,
      }),
      segmentId: edited.segmentId
        ? draft.segmentId
        : (partner?.defaultSegmentId ?? account?.defaultSegmentId ?? lookups.corporateSegmentId),
    };
  }

  const initialEdited: Edited = {
    accountId: Boolean(initial?.accountId),
    segmentId: Boolean(initial?.segmentId),
  };
  // Opened from a document, the initial 税区分 is that document's; a saved draft keeps its own.
  const openedFromDocument = Boolean(initial?.documentId) && !waitResolution;
  const initialTaxSource: TaxSource = {
    own: openedFromDocument ? undefined : initial?.taxCategoryCode,
    ownByDefault: initial?.taxByDefault,
    evidence: {
      registrationNumberPresent: initial?.registrationNumberPresent,
      proposal: openedFromDocument ? initial?.taxCategoryCode : null,
      foodRate: initial?.evidenceFoodRate,
    },
  };
  const [edited, setEdited] = useState<Edited>(initialEdited);
  const [taxSource, setTaxSource] = useState<TaxSource>(initialTaxSource);
  const [suggestedAccountId, setSuggestedAccountId] = useState(initial?.suggestedAccountId);
  /** What a late reading leaves alone: changed here, or given when the form opened. */
  const touched = useRef(new Set<ReadingField>());
  const given = useRef(
    new Set(
      (
        [
          ["entryDate", initial?.spentOn],
          ["amount", initial?.amount],
          ["partnerId", initial?.partnerId],
          ["description", initial?.description],
        ] as const
      ).flatMap(([field, value]) => (value ? [field] : [])),
    ),
  );
  const [draft, setDraft] = useState<Draft>(() =>
    withDefaults(
      {
        claimantId: defaultClaimantId,
        spentOn: initial?.spentOn ?? today,
        amount: initial?.amount ?? "",
        externalNumber: "",
        duplicateReason: "",
        description: (initial?.description ?? "").slice(0, 60),
        accountId: initial?.accountId ?? "",
        taxCategoryCode: initial?.taxCategoryCode ?? DEFAULT_TAX,
        segmentId: initial?.segmentId ?? "",
        partnerId: initial?.partnerId ?? "",
        documentId: initial?.documentId ?? waitResolution?.documentId ?? "",
      },
      initialEdited,
      initialTaxSource,
      initial?.suggestedAccountId,
    ),
  );
  /** A file added here (not in the inbox list yet). */
  const [uploaded, setUploaded] = useState<{ id: string; title: string } | null>(null);
  const [evidenceHints, setEvidenceHints] = useState({
    partnerNameCandidate: initial?.partnerNameCandidate,
    registrationNumberPresent: initial?.registrationNumberPresent,
    descriptionTruncated: initial?.descriptionTruncated,
  });
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();

  function change(
    patch: Partial<Draft>,
    by?: keyof Edited,
    nextTaxSource = taxSource,
    /** `null` takes the candidate away; omitted, it stays. */
    suggestionPatch?: string | null,
  ) {
    const nextSuggestion =
      suggestionPatch === undefined ? suggestedAccountId : (suggestionPatch ?? undefined);
    const nextEdited = by ? { ...edited, [by]: true } : edited;
    if (by) setEdited(nextEdited);
    setTaxSource(nextTaxSource);
    setSuggestedAccountId(nextSuggestion);
    // A candidate that no longer holds is taken out unless it was chosen.
    const stale = suggestedAccountId !== nextSuggestion ? suggestedAccountId : undefined;
    const base =
      stale && !nextEdited.accountId && draft.accountId === stale
        ? { ...draft, accountId: "" }
        : draft;
    setDraft(withDefaults({ ...base, ...patch }, nextEdited, nextTaxSource, nextSuggestion));
    setError((current) => withoutFieldErrors(current, Object.keys(patch)));
  }

  /** A change typed or chosen by the person. */
  function typed(field: "spentOn" | "amount" | "partnerId" | "description", value: string) {
    if (value !== draft[field]) touched.current.add(field === "spentOn" ? "entryDate" : field);
    change({ [field]: value });
  }

  const fillFromReading = useEffectEvent((evidence: ExpenseEvidenceSelection) => {
    if (draft.documentId !== evidence.id) return;
    const { entryDate, ...patch } = lateReadingPatch(evidence, {
      keep: new Set([...touched.current, ...given.current]),
      partnerIds: new Set(
        options.partners.filter((partner) => partner.isActive).map((partner) => partner.id),
      ),
      descriptionMax: 60,
    });
    setEvidenceHints((hints) => ({
      partnerNameCandidate: touched.current.has("partnerId")
        ? hints.partnerNameCandidate
        : (evidence.partnerName ?? hints.partnerNameCandidate),
      registrationNumberPresent: evidence.registrationNumberPresent ?? undefined,
      descriptionTruncated:
        patch.description !== undefined && (evidence.description?.length ?? 0) > 60,
    }));
    change(
      { ...patch, ...(entryDate ? { spentOn: entryDate } : {}) },
      undefined,
      { ...taxSource, evidence: selectedEvidenceTax(evidence) },
      evidence.suggestedAccountId ?? null,
    );
  });
  const filled = useRef(lateEvidence);
  useEffect(() => {
    if (!lateEvidence || filled.current === lateEvidence) return;
    filled.current = lateEvidence;
    fillFromReading(lateEvidence);
  }, [lateEvidence]);

  async function selectEvidence(documentId: string) {
    if (!documentId) {
      setUploaded(null);
      setEvidenceHints((hints) => ({ ...hints, registrationNumberPresent: undefined }));
      change({ documentId: "" }, undefined, { ...taxSource, evidence: undefined }, null);
      onEvidenceChange?.(null);
      return;
    }
    const result = await loadExpenseEvidenceAction(documentId);
    if (!result.ok) {
      setError(result);
      return;
    }
    const evidence = result.data;
    const partnerId =
      evidence.partnerId &&
      options.partners.some((partner) => partner.id === evidence.partnerId && partner.isActive)
        ? evidence.partnerId
        : "";
    const amount = evidence.amount === null ? null : BigInt(evidence.amount);
    setError(null);
    setUploaded({ id: evidence.id, title: evidence.title });
    setEvidenceHints({
      partnerNameCandidate: partnerId ? undefined : (evidence.partnerName ?? undefined),
      registrationNumberPresent: evidence.registrationNumberPresent ?? undefined,
      descriptionTruncated: evidence.description !== null && evidence.description.length > 60,
    });
    onEvidenceChange?.(evidence);
    given.current.clear();
    change(
      {
        documentId: evidence.id,
        ...(evidence.txnDate && !waitResolution ? { spentOn: evidence.txnDate } : {}),
        ...(amount !== null && amount > 0n && !waitResolution
          ? { amount: formatYenInput(amount) }
          : {}),
        partnerId,
        ...(evidence.description ? { description: evidence.description.slice(0, 60) } : {}),
      },
      undefined,
      { ...taxSource, evidence: selectedEvidenceTax(evidence) },
      evidence.suggestedAccountId ?? null,
    );
  }

  const fieldError = (field: keyof Draft) => error?.fieldErrors[field];
  const year = fiscalYearOn(draft.spentOn, options.fiscalYears);
  const retainedDetails = (waitResolution?.form.detailLines ?? []).map((line) => ({
    ...line,
    amount: BigInt(line.amount),
    segmentId: line.segmentId || null,
  }));
  const total = parseYenInput(draft.amount);
  const mainAmount =
    total === null ? null : retainedDetails.reduce((amount, line) => amount - line.amount, total);
  // The split the ledger makes (`splitTaxInclusive`), as 支出 shows it.
  const taxNote = (() => {
    if (year?.consumptionTax === "exempt") return null;
    if (mainAmount === null || mainAmount <= 0n || !isCalendarDate(draft.spentOn)) return null;
    try {
      const split = splitTaxInclusive(mainAmount, draft.taxCategoryCode, draft.spentOn, {
        accountingMethod: year?.accountingMethod ?? "tax_inclusive",
        taxRules: options.taxRules,
      });
      const separate =
        split.taxLineAmount > 0n
          ? `（税抜経理: 仮払消費税 ${formatYenDisplay(split.taxLineAmount)} 円の行を足します）`
          : "";
      return {
        warn: false,
        text: `${retainedDetails.length ? "主明細の消費税" : "うち消費税"} ${formatYenDisplay(split.taxAmount)} 円${separate}`,
      };
    } catch (problem) {
      const message =
        problem instanceof LedgerValidationError ? problem.errors[0]?.message : undefined;
      return { warn: true, text: message ?? "税率の規則が重なっています" };
    }
  })();

  const preview = (() => {
    const payable = options.accounts.find((account) => account.code === "2100");
    if (!mainAmount || !draft.accountId || !year || !payable || !isCalendarDate(draft.spentOn))
      return null;
    try {
      return buildDetailedSimpleEntry(
        {
          type: "expense",
          entryDate: draft.spentOn,
          description: draft.description,
          amount: mainAmount,
          accountId: draft.accountId,
          taxCategoryCode: draft.taxCategoryCode,
          segmentId: draft.segmentId || null,
          partnerId: draft.partnerId || null,
          memoTagIds: waitResolution?.form.memoTagIds ?? [],
          detailLines: retainedDetails,
          counterpart: { kind: "account", accountId: payable.id },
        },
        {
          accountingMethod: year.accountingMethod,
          accounts: new Map(options.accounts.map((account) => [account.id, account])),
          wallets: new Map(
            options.wallets
              .filter((wallet) => wallet.accountId !== payable.id)
              .map((wallet) => [wallet.id, wallet]),
          ),
          corporateSegmentId: lookups.corporateSegmentId || null,
          taxRules: options.taxRules,
        },
      ).lines;
    } catch {
      return null;
    }
  })();

  const books = useBooks();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      const wait = waitResolution
        ? { id: waitResolution.id, updatedAt: waitResolution.updatedAt }
        : undefined;
      const result = await submitExpenseClaimAction({ ...draft }, wait, dealId || undefined);
      if (!result.ok) {
        setError(result);
        return;
      }
      setError(null);
      const number = entryNo(result.data.entryNo);
      const onward = nextHref ?? completedHref;
      if (!books) {
        toast("立替精算を提出しました");
        router.push(onward ?? "/expenses?queue=claims");
      } else if (onward) {
        toast(`立替精算を提出しました（仕訳 ${number}）`, {
          link: { href: `/entries/${result.data.entryId}`, label: "仕訳を開く" },
        });
        router.push(onward);
      } else if (waitResolution) {
        toast(`立替精算を提出し、会社明細待ちを終了しました（仕訳 ${number}）`, {
          link: { href: `/entries/${result.data.entryId}`, label: "仕訳を開く" },
        });
        router.replace(
          actionHref({
            category: "waiting",
            item: `wait:${waitResolution.id}`,
            ...(returnNext ? { next: returnNext } : {}),
          }),
        );
      } else {
        toast(`立替精算を提出しました（仕訳 ${number}）`);
        router.push("/expenses?queue=claims");
      }
    });
  }

  const alerts = formLevelErrors(error, (field) => FIELDS.has(field));
  const datehelp = error ? null : dateProblem(draft.spentOn, options.fiscalYears);
  const chosenDocument =
    uploaded && uploaded.id === draft.documentId
      ? uploaded.title
      : (inbox.find((document) => document.id === draft.documentId)?.title ??
        initial?.documentName ??
        waitResolution?.documentName);

  return (
    <form onSubmit={submit} noValidate className="flex max-w-3xl flex-col gap-4">
      <FormAlerts messages={alerts} />
      <div className="grid gap-4 md:grid-cols-2">
        <FormField
          label="立替えた人"
          htmlFor={`${id}-claimant`}
          required
          error={fieldError("claimantId")}
        >
          <Select
            id={`${id}-claimant`}
            value={draft.claimantId}
            onChange={(event) => change({ claimantId: event.currentTarget.value })}
          >
            {draft.claimantId === "" ? <option value="">選んでください</option> : null}
            {claimants.map((claimant) => (
              <option key={claimant.id} value={claimant.id}>
                {claimant.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          label="利用日"
          htmlFor={`${id}-spent-on`}
          required
          error={fieldError("spentOn")}
          help={datehelp}
        >
          <Input
            id={`${id}-spent-on`}
            type="date"
            required
            readOnly={Boolean(waitResolution)}
            value={draft.spentOn}
            onChange={(event) => typed("spentOn", event.currentTarget.value)}
          />
        </FormField>
        <FormField
          label={
            waitResolution?.form.detailLines.length
              ? "内訳を含む合計（税込・円）"
              : "金額（税込・円）"
          }
          htmlFor={`${id}-amount`}
          required
          error={fieldError("amount")}
          help={taxNote && !taxNote.warn ? <span className="num">{taxNote.text}</span> : undefined}
        >
          <MoneyInput
            id={`${id}-amount`}
            value={draft.amount}
            onValueChange={(amount) => typed("amount", amount)}
          />
        </FormField>
        <NumberedEvidenceFields
          id={id}
          number={draft.externalNumber}
          reason={draft.duplicateReason}
          onChange={change}
          error={error}
        />
        <FormField
          label="内容"
          htmlFor={`${id}-description`}
          required
          error={fieldError("description")}
          help={
            evidenceHints.descriptionTruncated
              ? waitResolution
                ? "先頭 60 字"
                : "証憑のメモが 60 字を超えるため、先頭 60 字を候補にしています"
              : "例: 客先までのタクシー代"
          }
        >
          <Input
            id={`${id}-description`}
            value={draft.description}
            maxLength={60}
            onChange={(event) => typed("description", event.currentTarget.value)}
          />
        </FormField>
        <FormField
          label="科目"
          htmlFor={`${id}-account`}
          required
          error={fieldError("accountId")}
          help={
            accountFromReading({
              byHand: edited.accountId,
              accountId: draft.accountId,
              suggestion: suggestedAccountId,
              preferred: [
                candidates?.partnerPresets[draft.partnerId]?.expense?.accountId,
                lookups.partners.get(draft.partnerId)?.defaultAccountId,
              ],
            })
              ? "読み取りの候補"
              : undefined
          }
        >
          <AccountAutocomplete
            id={`${id}-account`}
            accounts={accounts}
            value={draft.accountId}
            recent={candidates?.recentAccounts.expense ?? []}
            error={fieldError("accountId")}
            onChange={(accountId) => change({ accountId }, "accountId")}
          />
        </FormField>
        <FormField label="取引先" htmlFor={`${id}-partner`} error={fieldError("partnerId")}>
          <Select
            id={`${id}-partner`}
            value={draft.partnerId}
            onChange={(event) => typed("partnerId", event.currentTarget.value)}
          >
            <option value="">なし</option>
            {options.partners.map((partner) => (
              <option key={partner.id} value={partner.id}>
                {partner.isActive ? partner.name : `${partner.name}（無効）`}
              </option>
            ))}
          </Select>
        </FormField>
        <DealField deal={deal} partnerId={draft.partnerId} value={dealId} onChange={setDealId} />
      </div>

      {waitResolution &&
      (waitResolution.form.detailLines.length > 0 || waitResolution.form.memoTagIds.length > 0) ? (
        <details className="rounded-card border border-border px-3 py-2 text-[13px]">
          <summary className="cursor-pointer font-bold">引き継ぐ内訳・メモタグ</summary>
          <ul className="mt-2 space-y-1">
            {retainedDetails.map((line, index) => {
              const account = options.accounts.find((item) => item.id === line.accountId)?.name;
              const tax = options.taxCategories.find(
                (item) => item.code === line.taxCategoryCode,
              )?.name;
              const segment = options.showSegments
                ? options.segments.find((item) => item.id === line.segmentId)?.name
                : null;
              return (
                <li key={index} className="break-words">
                  {[account ?? "既存の科目", `${formatYenDisplay(line.amount)} 円`, tax, segment]
                    .filter(Boolean)
                    .join(" · ")}
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-muted">
            主明細の金額は、合計から上の内訳を差し引いた金額です。各行のメモタグも引き継ぎます。
          </p>
        </details>
      ) : null}
      {evidenceHints.partnerNameCandidate && !draft.partnerId ? (
        <p className="-mt-2 text-[12px] text-muted">
          取引先候補: {evidenceHints.partnerNameCandidate}
        </p>
      ) : null}

      <details className="rounded-card border border-border px-3 py-2">
        <summary className="cursor-pointer text-sm font-bold">
          詳細（税区分・仕訳プレビュー）
        </summary>
        <div className="mt-3 grid gap-4 md:grid-cols-2">
          {year?.consumptionTax === "exempt" ? null : (
            <FormField
              label="税区分"
              htmlFor={`${id}-tax`}
              required
              error={fieldError("taxCategoryCode")}
              help={
                taxNote?.warn ? (
                  <span className="font-bold text-warn">{taxNote.text}</span>
                ) : evidenceHints.registrationNumberPresent === true ? (
                  "証憑から登録番号を読み取りました。税区分を確認してください"
                ) : evidenceHints.registrationNumberPresent === false ? (
                  "登録番号を確認できませんでした。原本も確認してください"
                ) : undefined
              }
            >
              <Select
                id={`${id}-tax`}
                value={draft.taxCategoryCode}
                onChange={(event) =>
                  change({}, undefined, { ...taxSource, byHand: event.currentTarget.value })
                }
              >
                <TaxCategoryOptions
                  categories={options.taxCategories.filter(
                    (category) => category.direction !== "sales",
                  )}
                  first="purchase"
                  date={draft.spentOn}
                  selected={draft.taxCategoryCode}
                />
              </Select>
            </FormField>
          )}
          {options.showSegments ? (
            <FormField
              label="セグメント"
              htmlFor={`${id}-segment`}
              error={fieldError("segmentId")}
              help="費用の科目では必須です"
            >
              <Select
                id={`${id}-segment`}
                value={draft.segmentId}
                onChange={(event) => change({ segmentId: event.currentTarget.value }, "segmentId")}
              >
                <option value="">なし</option>
                {options.segments.map((segment) => (
                  <option key={segment.id} value={segment.id}>
                    {segment.isActive ? segment.name : `${segment.name}（無効）`}
                  </option>
                ))}
              </Select>
            </FormField>
          ) : null}
        </div>
        {preview ? (
          <ul
            className="mt-3 divide-y divide-border rounded-lg bg-surface-2 px-3 text-sm"
            aria-label="仕訳プレビュー"
          >
            {preview.map((line, index) => {
              const account = options.accounts.find((candidate) => candidate.id === line.accountId);
              return (
                <li key={index} className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-2 py-1.5">
                  <span className="text-muted">{line.side === "debit" ? "借方" : "貸方"}</span>
                  <span>{account?.name}</span>
                  <span className="num">{formatYenDisplay(line.amount)} 円</span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </details>

      <section aria-labelledby={`${id}-documents`} className="flex flex-col gap-2">
        <h2 id={`${id}-documents`} className="text-[12px] font-bold text-muted">
          証憑
        </h2>
        {chosenDocument ? (
          <p className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 px-3.5 py-2.5 text-[14px]">
            <span className="min-w-0 flex-1 break-words">
              「{chosenDocument}」を計上の仕訳に紐づけます
            </span>
            {waitResolution?.documentId ? null : (
              <Button size="sm" variant="ghost" onClick={() => void selectEvidence("")}>
                外す
              </Button>
            )}
          </p>
        ) : null}
        {fieldError("documentId") ? (
          <p role="alert" className="text-[12px] font-bold text-danger">
            {fieldError("documentId")}
          </p>
        ) : null}
        {!waitResolution?.documentId ? (
          <Uploader
            compact
            onSaved={(outcome) => {
              const documentId = outcome.saved[0] ?? outcome.duplicates[0];
              if (!documentId) return;
              void selectEvidence(documentId);
            }}
          />
        ) : null}
        {!waitResolution?.documentId && inbox.length > 0 ? (
          <FormField label="要対応の証憑から選ぶ" htmlFor={`${id}-inbox`}>
            <Select
              id={`${id}-inbox`}
              value={
                inbox.some((document) => document.id === draft.documentId) ? draft.documentId : ""
              }
              onChange={(event) => void selectEvidence(event.currentTarget.value)}
            >
              <option value="">選ばない</option>
              {inbox.map((document) => (
                <option key={document.id} value={document.id}>
                  {[
                    document.title,
                    document.date,
                    document.amount === null ? null : `${document.amount} 円`,
                    document.partner,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </option>
              ))}
            </Select>
          </FormField>
        ) : null}
      </section>

      {waitResolution || !books ? null : (
        <p className="text-[12px] text-muted">
          役員が自分のお金で支払った経費は{" "}
          {ownerWalletId ? (
            <BooksLink
              href={`/entries/new?type=expense&counterpart=wallet:${ownerWalletId}`}
              className="font-bold text-text underline underline-offset-4"
            >
              役員立替を支払元にして取引を登録
            </BooksLink>
          ) : (
            <Link
              href="/settings/wallets#default-wallets"
              className="font-bold text-text underline underline-offset-4"
            >
              現金と役員立替を作る
            </Link>
          )}
          。
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "提出中…" : waitResolution ? "社員立替として記録する" : "提出"}
        </Button>
      </div>
    </form>
  );
}
