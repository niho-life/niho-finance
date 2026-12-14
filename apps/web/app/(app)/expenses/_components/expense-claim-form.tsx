"use client";

import type { EntryCandidates, EntryFormAccount, EntryFormOptions } from "@niho-finance/db";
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
import { useId, useMemo, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { entryNo, formatYenDisplay } from "@/lib/format";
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

/** An inbox document to choose (受信箱から選ぶ). */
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
  taxCategoryCode?: string;
  segmentId?: string;
  partnerId?: string;
  partnerNameCandidate?: string;
  documentId?: string;
  descriptionTruncated?: boolean;
  registrationNumberPresent?: boolean;
  documentName?: string;
}

interface Draft {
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
  taxCategoryCode: boolean;
  segmentId: boolean;
}

const FIELDS = new Set([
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
}: {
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
}) {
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

  /** 取引先 → 科目 → 共通, for the fields not chosen by hand (11 §4). */
  function withDefaults(draft: Draft, edited: Edited): Draft {
    const partner = lookups.partners.get(draft.partnerId);
    let accountId = draft.accountId;
    if (
      !edited.accountId &&
      partner?.defaultAccountId &&
      lookups.accounts.has(partner.defaultAccountId)
    ) {
      accountId = partner.defaultAccountId;
    }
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
      taxCategoryCode:
        exempt || !edited.taxCategoryCode ? (tax ?? draft.taxCategoryCode) : draft.taxCategoryCode,
      segmentId: edited.segmentId
        ? draft.segmentId
        : (partner?.defaultSegmentId ?? account?.defaultSegmentId ?? lookups.corporateSegmentId),
    };
  }

  const [edited, setEdited] = useState<Edited>({
    accountId: Boolean(initial?.accountId),
    taxCategoryCode: Boolean(initial?.taxCategoryCode),
    segmentId: Boolean(initial?.segmentId),
  });
  const [draft, setDraft] = useState<Draft>(() =>
    withDefaults(
      {
        claimantId: defaultClaimantId,
        spentOn: initial?.spentOn ?? today,
        amount: initial?.amount ?? "",
        description: (initial?.description ?? "").slice(0, 60),
        accountId: initial?.accountId ?? "",
        taxCategoryCode: initial?.taxCategoryCode ?? DEFAULT_TAX,
        segmentId: initial?.segmentId ?? "",
        partnerId: initial?.partnerId ?? "",
        documentId: initial?.documentId ?? "",
      },
      {
        accountId: Boolean(initial?.accountId),
        taxCategoryCode: Boolean(initial?.taxCategoryCode),
        segmentId: Boolean(initial?.segmentId),
      },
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

  function change(patch: Partial<Draft>, by?: keyof Edited) {
    const nextEdited = by ? { ...edited, [by]: true } : edited;
    if (by) setEdited(nextEdited);
    setDraft(withDefaults({ ...draft, ...patch }, nextEdited));
  }

  async function selectEvidence(documentId: string) {
    if (!documentId) {
      setUploaded(null);
      change({ documentId: "" });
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
    change({
      documentId: evidence.id,
      ...(evidence.txnDate ? { spentOn: evidence.txnDate } : {}),
      ...(amount !== null && amount > 0n ? { amount: formatYenInput(amount) } : {}),
      partnerId,
      ...(evidence.description ? { description: evidence.description.slice(0, 60) } : {}),
    });
  }

  const fieldError = (field: keyof Draft) => error?.fieldErrors[field];
  const year = fiscalYearOn(draft.spentOn, options.fiscalYears);
  // The split the ledger makes (`splitTaxInclusive`), as 支出 shows it.
  const taxNote = (() => {
    if (year?.consumptionTax === "exempt") return null;
    const amount = parseYenInput(draft.amount);
    if (amount === null || amount <= 0n || !isCalendarDate(draft.spentOn)) return null;
    try {
      const split = splitTaxInclusive(amount, draft.taxCategoryCode, draft.spentOn, {
        accountingMethod: year?.accountingMethod ?? "tax_inclusive",
        taxRules: options.taxRules,
      });
      const separate =
        split.taxLineAmount > 0n
          ? `（税抜経理: 仮払消費税 ${formatYenDisplay(split.taxLineAmount)} 円の行を足します）`
          : "";
      return { warn: false, text: `うち消費税 ${formatYenDisplay(split.taxAmount)} 円${separate}` };
    } catch (problem) {
      const message =
        problem instanceof LedgerValidationError ? problem.errors[0]?.message : undefined;
      return { warn: true, text: message ?? "税率の規則が重なっています" };
    }
  })();

  const preview = (() => {
    const amount = parseYenInput(draft.amount);
    const year = fiscalYearOn(draft.spentOn, options.fiscalYears);
    const payable = options.accounts.find((account) => account.code === "2100");
    if (!amount || !draft.accountId || !year || !payable || !isCalendarDate(draft.spentOn))
      return null;
    try {
      return buildDetailedSimpleEntry(
        {
          type: "expense",
          entryDate: draft.spentOn,
          description: draft.description,
          amount,
          accountId: draft.accountId,
          taxCategoryCode: draft.taxCategoryCode,
          segmentId: draft.segmentId || null,
          partnerId: draft.partnerId || null,
          memoTagIds: [],
          detailLines: [],
          counterpart: { kind: "account", accountId: payable.id },
        },
        {
          accountingMethod: year.accountingMethod,
          accounts: new Map(options.accounts.map((account) => [account.id, account])),
          wallets: new Map(options.wallets.map((wallet) => [wallet.id, wallet])),
          corporateSegmentId: lookups.corporateSegmentId || null,
          taxRules: options.taxRules,
        },
      ).lines;
    } catch {
      return null;
    }
  })();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      const result = await submitExpenseClaimAction({ ...draft });
      if (!result.ok) {
        setError(result);
        return;
      }
      setError(null);
      toast(`立替精算を提出しました（仕訳 ${entryNo(result.data.entryNo)}）`);
      router.push("/expenses");
    });
  }

  const alerts = formLevelErrors(error, (field) => FIELDS.has(field));
  const datehelp = error ? null : dateProblem(draft.spentOn, options.fiscalYears);
  const chosenDocument =
    uploaded && uploaded.id === draft.documentId
      ? uploaded.title
      : (inbox.find((document) => document.id === draft.documentId)?.title ??
        initial?.documentName);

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
            value={draft.spentOn}
            onChange={(event) => change({ spentOn: event.currentTarget.value })}
          />
        </FormField>
        <FormField
          label="金額（税込・円）"
          htmlFor={`${id}-amount`}
          required
          error={fieldError("amount")}
          help={taxNote && !taxNote.warn ? <span className="num">{taxNote.text}</span> : undefined}
        >
          <MoneyInput
            id={`${id}-amount`}
            value={draft.amount}
            onValueChange={(amount) => change({ amount })}
          />
        </FormField>
        <FormField
          label="内容"
          htmlFor={`${id}-description`}
          required
          error={fieldError("description")}
          help={
            evidenceHints.descriptionTruncated
              ? "証憑のメモが 60 字を超えるため、先頭 60 字を候補にしています"
              : "例: 客先までのタクシー代"
          }
        >
          <Input
            id={`${id}-description`}
            value={draft.description}
            maxLength={60}
            onChange={(event) => change({ description: event.currentTarget.value })}
          />
        </FormField>
        <FormField label="科目" htmlFor={`${id}-account`} required error={fieldError("accountId")}>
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
            onChange={(event) => change({ partnerId: event.currentTarget.value })}
          >
            <option value="">なし</option>
            {options.partners.map((partner) => (
              <option key={partner.id} value={partner.id}>
                {partner.isActive ? partner.name : `${partner.name}（無効）`}
              </option>
            ))}
          </Select>
        </FormField>
      </div>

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
                  change({ taxCategoryCode: event.currentTarget.value }, "taxCategoryCode")
                }
              >
                <TaxCategoryOptions
                  categories={options.taxCategories.filter(
                    (category) => category.direction !== "sales",
                  )}
                  first="purchase"
                />
              </Select>
            </FormField>
          )}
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
            <Button size="sm" variant="ghost" onClick={() => void selectEvidence("")}>
              外す
            </Button>
          </p>
        ) : null}
        {fieldError("documentId") ? (
          <p role="alert" className="text-[12px] font-bold text-danger">
            {fieldError("documentId")}
          </p>
        ) : null}
        <Uploader
          compact
          onSaved={(outcome) => {
            const documentId = outcome.saved[0] ?? outcome.duplicates[0];
            if (!documentId) return;
            void selectEvidence(documentId);
          }}
        />
        {inbox.length > 0 ? (
          <FormField label="受信箱から選ぶ" htmlFor={`${id}-inbox`}>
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

      <p className="text-[12px] text-muted">
        役員が自分のお金で支払った経費は{" "}
        {ownerWalletId ? (
          <Link
            href={`/entries/new?type=expense&counterpart=wallet:${ownerWalletId}`}
            className="font-bold text-text underline underline-offset-4"
          >
            役員立替を支払元にして取引を登録
          </Link>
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
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "提出中…" : "提出"}
        </Button>
      </div>
    </form>
  );
}
