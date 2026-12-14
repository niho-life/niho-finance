"use client";

import type { EntryCandidates, EntryFormOptions } from "@niho-finance/db";
import {
  buildDetailedSimpleEntry,
  CORPORATE_SEGMENT_CODE,
  getTaxCategory,
  isCalendarDate,
  isReservedAccount,
  LedgerValidationError,
  parseYenInput,
  SIMPLE_DETAIL_LIMIT,
  splitTaxInclusive,
  walletAccountIdsOf,
  type CalendarDate,
  type EntryCounterpart,
  type TaxDirection,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { DefaultWalletsButton } from "@/components/wallets/default-wallets-button";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { entryNo, formatYenDisplay, walletLabel } from "@/lib/format";
import { postSimpleEntryAction } from "../actions";
import { defaultSimpleEntryCounterpart } from "./default-counterpart";
import { defaultEntryDate } from "./entry-date";
import { entryFormKeyDown } from "./entry-keys";
import {
  accountLabel,
  ChoiceOptions,
  DateField,
  EntryFormActions,
  fiscalYearOn,
  FormAlerts,
  partnerLabel,
  TagsField,
  TaxCategoryOptions,
} from "./form-kit";

type FlowType = "income" | "expense";

interface Draft {
  entryDate: string;
  description: string;
  /** `wallet:<id>` or `account:<id>` (11 §4.1). */
  counterpart: string;
  accountId: string;
  amount: string;
  taxCategoryCode: string;
  segmentId: string;
  partnerId: string;
  memoTagIds: string[];
}

type Detail = Pick<
  Draft,
  "accountId" | "amount" | "taxCategoryCode" | "segmentId" | "memoTagIds"
> & {
  key: number;
  deduction: boolean;
};

function detailValues(row: Detail) {
  const { key: _key, deduction, ...fields } = row;
  const amount = parseYenInput(fields.amount);
  return {
    ...fields,
    amount: amount !== null && deduction ? (-amount).toString() : fields.amount,
  };
}

/** The fields the owner chose by hand: defaults no longer overwrite them (11 §4). */
interface Edited {
  accountId: boolean;
  taxCategoryCode: boolean;
  segmentId: boolean;
}

const FIELDS = new Set([
  "entryDate",
  "description",
  "counterpart",
  "accountId",
  "amount",
  "taxCategoryCode",
  "segmentId",
  "partnerId",
  "memoTagIds",
  "dueDate",
]);

const TEXT = {
  income: {
    counterpart: "入金先",
    account: "科目",
    direction: "sales",
    defaultTax: "sales_10",
    taxLine: "仮受消費税",
  },
  expense: {
    counterpart: "支払元",
    account: "科目",
    direction: "purchase",
    defaultTax: "purchase_10",
    taxLine: "仮払消費税",
  },
} as const satisfies Record<
  FlowType,
  {
    counterpart: string;
    account: string;
    direction: TaxDirection;
    defaultTax: string;
    taxLine: string;
  }
>;

const REVENUE_GROUP_ORDER = ["sales", "non_operating_income", "extraordinary_income"];

type Account = EntryFormOptions["accounts"][number];

/**
 * 収入: revenue (売上高・営業外収益 の順). 支出: expenses, then non-cash assets, then liabilities.
 * The accounts the ledger refuses here are left out (`isReservedAccount`: wallets' accounts, cash,
 * 仮払・仮受消費税): money in a wallet is chosen as the wallet.
 */
function accountChoices(
  type: FlowType,
  accounts: readonly Account[],
  walletAccountIds: ReadonlySet<string>,
): Account[] {
  const usable = accounts.filter((account) => !isReservedAccount(account, walletAccountIds));
  if (type === "income") {
    return usable
      .filter((account) => account.kind === "revenue")
      .sort(
        (a, b) =>
          REVENUE_GROUP_ORDER.indexOf(a.group) - REVENUE_GROUP_ORDER.indexOf(b.group) ||
          a.code.localeCompare(b.code),
      );
  }
  return [
    ...usable.filter((account) => account.kind === "expense"),
    ...usable.filter((account) => account.kind === "asset"),
    ...usable.filter((account) => account.kind === "liability"),
  ];
}

/** 入金先: assets and liabilities (例: 売掛金). 支払元: liabilities (例: 未払費用). Same exclusions. */
function counterpartAccounts(
  type: FlowType,
  accounts: readonly Account[],
  walletAccountIds: ReadonlySet<string>,
): Account[] {
  return accounts.filter(
    (account) =>
      !isReservedAccount(account, walletAccountIds) &&
      (account.kind === "liability" || (type === "income" && account.kind === "asset")),
  );
}

/** A tax category the form can default to: one of its direction, or outside the tax. */
function fitsDirection(code: string | null | undefined, direction: TaxDirection): code is string {
  if (!code) return false;
  const category = getTaxCategory(code);
  return Boolean(category && (category.direction === direction || category.direction === "none"));
}

/** First values of the form; a 科目・税区分・セグメント given here counts as chosen (no defaults over it). */
export interface SimpleEntryInitial {
  entryDate?: string;
  /** 3-digit grouping. */
  amount?: string;
  partnerId?: string;
  /** `wallet:<id>` / `account:<id>`. */
  counterpart?: string;
  accountId?: string;
  taxCategoryCode?: string;
  /** The unmatched read or saved free-text vendor name; shown as a candidate, never auto-created. */
  partnerNameCandidate?: string;
  registrationNumberPresent?: boolean;
  descriptionTruncated?: boolean;
  segmentId?: string;
  description?: string;
}

export function SimpleEntryForm({
  type,
  options,
  candidates,
  today,
  initial,
  linkDocument,
}: {
  type: FlowType;
  options: EntryFormOptions;
  /** The recent accounts and partners, and each partner's last 収入 / 支出 (11 §4.7). */
  candidates: EntryCandidates;
  today: CalendarDate;
  /**
   * First values from 「この証憑から取引を登録」 (date, amount, partner, memo, tax hint) or
   * 「テンプレートから」 (21-cashflow §10.7: the recurring item's wallet, account, tax, partner,
   * segment, amount, name).
   */
  initial?: SimpleEntryInitial;
  /** The document to link to the entry once it is registered (13 §4). */
  linkDocument?: { id: string; name: string };
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const text = TEXT[type];

  const lookups = useMemo(() => {
    const walletAccountIds = walletAccountIdsOf(options.wallets);
    const choices = accountChoices(type, options.accounts, walletAccountIds);
    return {
      choices,
      choiceIds: new Set(choices.map((account) => account.id)),
      counterAccounts: counterpartAccounts(type, options.accounts, walletAccountIds),
      accounts: new Map(options.accounts.map((account) => [account.id, account])),
      wallets: new Map(options.wallets.map((wallet) => [wallet.id, wallet])),
      partners: new Map(options.partners.map((partner) => [partner.id, partner])),
      taxCodes: new Set(options.taxCategories.map((category) => category.code)),
      segmentIds: new Set(options.segments.map((segment) => segment.id)),
    };
  }, [type, options]);

  /**
   * Fills the fields the owner has not chosen (11 §4): the partner's last 収入 / 支出 (as a whole,
   * while its account is offered and in place), then the partner's defaults, then the account's
   * (and the wallet's segment). The order of 明細の推定 (15 §4, steps 3–5).
   */
  function withDefaults(draft: Draft, edited: Edited): Draft {
    const partner = lookups.partners.get(draft.partnerId);
    const preset = draft.partnerId ? candidates.partnerPresets[draft.partnerId]?.[type] : undefined;
    const usablePreset = preset && lookups.choiceIds.has(preset.accountId) ? preset : undefined;
    const accountId = edited.accountId
      ? draft.accountId
      : ([usablePreset?.accountId, partner?.defaultAccountId].find(
          (candidate): candidate is string =>
            Boolean(candidate && lookups.choiceIds.has(candidate)),
        ) ?? draft.accountId);
    const last = usablePreset?.accountId === accountId ? usablePreset : undefined;
    const account = lookups.accounts.get(accountId);
    const wallet = draft.counterpart.startsWith("wallet:")
      ? lookups.wallets.get(draft.counterpart.slice("wallet:".length))
      : undefined;
    const tax = [
      last?.taxCategoryCode,
      partner?.defaultTaxCategoryCode,
      account?.defaultTaxCategoryCode,
    ].find((code) => fitsDirection(code, text.direction) && lookups.taxCodes.has(code));
    const segment = [
      last?.segmentId,
      partner?.defaultSegmentId,
      account?.defaultSegmentId,
      wallet?.defaultSegmentId,
    ].find((segmentId) => Boolean(segmentId && lookups.segmentIds.has(segmentId)));
    return {
      ...draft,
      accountId,
      taxCategoryCode: edited.taxCategoryCode
        ? draft.taxCategoryCode
        : (tax ?? draft.taxCategoryCode),
      segmentId: edited.segmentId ? draft.segmentId : (segment ?? ""),
    };
  }

  const initialEdited: Edited = {
    accountId: Boolean(initial?.accountId),
    taxCategoryCode: Boolean(initial?.taxCategoryCode),
    segmentId: Boolean(initial?.segmentId),
  };
  const edited = useRef<Edited>(initialEdited);
  const [draft, setDraft] = useState<Draft>(() =>
    withDefaults(
      {
        entryDate: initial?.entryDate ?? defaultEntryDate(today, options.fiscalYears),
        description: initial?.description ?? "",
        counterpart: defaultSimpleEntryCounterpart(options.wallets, initial?.counterpart),
        accountId: initial?.accountId ?? "",
        amount: initial?.amount ?? "",
        taxCategoryCode: initial?.taxCategoryCode || text.defaultTax,
        segmentId: initial?.segmentId ?? "",
        partnerId: initial?.partnerId ?? "",
        memoTagIds: [],
      },
      initialEdited,
    ),
  );
  const [timing, setTiming] = useState<"settled" | "later">("settled");
  const later = timing === "later";
  const [dueDate, setDueDate] = useState("");
  const [details, setDetails] = useState<Detail[]>([]);
  const nextDetail = useRef(0);

  function addDetail(deduction: boolean) {
    const key = nextDetail.current++;
    setDetails((rows) => [
      ...rows,
      {
        key,
        deduction,
        accountId: "",
        amount: "",
        taxCategoryCode: text.defaultTax,
        segmentId: draft.segmentId,
        memoTagIds: [],
      },
    ]);
  }

  function changeDetail(key: number, patch: Partial<Detail>) {
    setDetails((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  /** The date's problem is told once the date is changed (11 §4: none on opening). */
  const [dateChanged, setDateChanged] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  /** Linked to the first entry registered here only (続けて登録 does not link it again). */
  const [pendingLink, setPendingLink] = useState(linkDocument ?? null);

  function change(patch: Partial<Draft>, by?: keyof Edited) {
    const nextEdited = by ? { ...edited.current, [by]: true } : edited.current;
    edited.current = nextEdited;
    setDraft((current) => withDefaults({ ...current, ...patch }, nextEdited));
  }

  const fieldError = (field: keyof Draft | "dueDate") => error?.fieldErrors[field];
  const year = fiscalYearOn(draft.entryDate, options.fiscalYears);
  // The same split the ledger makes (`splitTaxInclusive`): in tax-exclusive years the 仮受・仮払
  // line, which for a purchase without a qualified invoice is only the creditable share (経過措置).
  const taxNote = (() => {
    const amount = parseYenInput(draft.amount);
    if (amount === null || amount <= 0n || !isCalendarDate(draft.entryDate)) return null;
    let split: ReturnType<typeof splitTaxInclusive>;
    try {
      split = splitTaxInclusive(amount, draft.taxCategoryCode, draft.entryDate, {
        accountingMethod: year?.accountingMethod ?? "tax_inclusive",
        taxRules: options.taxRules,
      });
    } catch (problem) {
      const message =
        problem instanceof LedgerValidationError ? problem.errors[0]?.message : undefined;
      return {
        warn: true,
        text: message ?? "税率の規則が重なっています。設定 › 税区分 で確かめてください",
      };
    }
    const separate =
      split.taxLineAmount > 0n
        ? `（税抜経理: ${text.taxLine} ${formatYenDisplay(split.taxLineAmount)} 円の行を足します）`
        : "";
    return { warn: false, text: `うち消費税 ${formatYenDisplay(split.taxAmount)} 円${separate}` };
  })();

  const preview = (() => {
    if (!isCalendarDate(draft.entryDate) || !year) return null;
    const amount = parseYenInput(draft.amount);
    if (amount === null || !draft.accountId) return null;
    const parts = details.map(detailValues);
    const parsed = parts.flatMap((row) => {
      const value = parseYenInput(row.amount, { allowNegative: true });
      return value === null || !row.accountId
        ? []
        : [{ ...row, amount: value, segmentId: row.segmentId || null }];
    });
    if (parsed.length !== parts.length) return null;
    const [kind, counterpartId] = draft.counterpart.split(":");
    const counterpart: EntryCounterpart | null = !counterpartId
      ? null
      : kind === "wallet"
        ? { kind: "wallet", walletId: counterpartId }
        : { kind: "account", accountId: counterpartId };
    if (!later && !counterpart) return null;
    try {
      const journal = buildDetailedSimpleEntry(
        {
          ...draft,
          type,
          entryDate: draft.entryDate,
          amount,
          counterpart: later ? null : counterpart,
          segmentId: draft.segmentId || null,
          partnerId: draft.partnerId || null,
          detailLines: parsed,
        },
        {
          accountingMethod: year.accountingMethod,
          accounts: new Map(options.accounts.map((account) => [account.id, account])),
          wallets: new Map(options.wallets.map((wallet) => [wallet.id, wallet])),
          corporateSegmentId:
            options.segments.find((segment) => segment.code === CORPORATE_SEGMENT_CODE)?.id ?? null,
          taxRules: options.taxRules,
        },
      );
      return { lines: journal.lines };
    } catch (problem) {
      return {
        error: problem instanceof LedgerValidationError ? problem.errors[0]?.message : undefined,
      };
    }
  })();

  /** 続けて登録 (Enter on the button, Cmd+Enter) stays on the form; 登録して開く opens the entry. */
  function send(keepGoing: boolean) {
    const values = {
      type,
      ...draft,
      timing,
      dueDate: later ? dueDate : "",
      detailLines: details.map(detailValues),
    };
    startTransition(async () => {
      const result = await postSimpleEntryAction(values, pendingLink?.id);
      if (!result.ok) {
        setError(result);
        return;
      }
      setError(null);
      const no = entryNo(result.data.no);
      if (result.data.openTradeId) {
        const target = type === "income" ? "/receivables" : "/payables";
        if (pendingLink) setPendingLink(null);
        toast(pendingLink ? `${no} を登録し、証憑を紐づけました` : `${no} を登録しました`);
        router.push(`${target}?registered=${result.data.openTradeId}`);
        return;
      }
      const link = keepGoing ? { link: { href: `/entries/${result.data.id}`, label: "開く" } } : {};
      toast(pendingLink ? `${no} を登録し、証憑を紐づけました` : `${no} を登録しました`, link);
      if (pendingLink) setPendingLink(null);
      if (keepGoing) {
        setDetails([]);
        // The type, the date and the 支払元 / 入金先 stay; the rest starts over (11 §4.5).
        const none: Edited = { accountId: false, taxCategoryCode: false, segmentId: false };
        edited.current = none;
        setDraft((current) =>
          withDefaults(
            {
              ...current,
              amount: "",
              description: "",
              partnerId: "",
              accountId: "",
              taxCategoryCode: text.defaultTax,
              segmentId: "",
              memoTagIds: [],
            },
            none,
          ),
        );
        document.getElementById(`${id}-partner`)?.focus();
      } else {
        router.push(`/entries/${result.data.id}`);
      }
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send(!later);
  }

  // Errors of fields that are not drawn (the tags when there are none) go above the form.
  const alerts = formLevelErrors(error, (field) => {
    if (field === "dueDate") return later;
    if (field === "counterpart") return !later;
    if (field.endsWith("memoTagIds") && !options.memoTags.length) return false;
    return (
      FIELDS.has(field) ||
      /^detailLines\.\d+\.(accountId|amount|taxCategoryCode|segmentId|memoTagIds)$/.test(field)
    );
  });
  const wallets = options.wallets.filter((wallet) => wallet.isActive);
  const accountChoiceList = lookups.choices.map((account) => ({
    value: account.id,
    label: accountLabel(account, lookups.choices),
  }));
  const partnerChoiceList = options.partners.map((partner) => ({
    value: partner.id,
    label: partnerLabel(partner),
  }));

  return (
    <form
      onSubmit={submit}
      onKeyDown={entryFormKeyDown}
      noValidate
      className="flex max-w-3xl flex-col gap-4"
    >
      {pendingLink ? (
        <p className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-[14px] break-words">
          証憑「{pendingLink.name}」を紐づけて登録します
        </p>
      ) : null}
      <FormAlerts messages={alerts} />
      <FormField label="入出金状況" htmlFor={`${id}-timing`} className="max-w-xs">
        <Select
          id={`${id}-timing`}
          value={timing}
          onChange={(event) => {
            setTiming(event.currentTarget.value === "later" ? "later" : "settled");
            setError(null);
          }}
        >
          <option value="settled">入出金済み</option>
          <option value="later">後日入出金</option>
        </Select>
      </FormField>
      <div className="grid gap-4 md:grid-cols-2">
        <DateField
          id={`${id}-date`}
          label={later ? "発生日" : "日付"}
          value={draft.entryDate}
          onChange={(entryDate) => {
            setDateChanged(true);
            change({ entryDate });
          }}
          fiscalYears={options.fiscalYears}
          error={fieldError("entryDate")}
          periodHint={dateChanged}
        />
        {later ? (
          <FormField
            label={type === "income" ? "入金期日" : "支払期日"}
            htmlFor={`${id}-due`}
            required
            error={fieldError("dueDate")}
          >
            <Input
              id={`${id}-due`}
              type="date"
              min={draft.entryDate}
              value={dueDate}
              onChange={(event) => setDueDate(event.currentTarget.value)}
            />
          </FormField>
        ) : (
          <>
            <FormField
              label={text.counterpart}
              htmlFor={`${id}-counterpart`}
              required
              error={fieldError("counterpart")}
            >
              <Select
                id={`${id}-counterpart`}
                value={draft.counterpart}
                onChange={(event) => change({ counterpart: event.currentTarget.value })}
              >
                {draft.counterpart === "" ? <option value="">選んでください</option> : null}
                {wallets.length > 0 ? (
                  <optgroup label="口座">
                    {wallets.map((wallet) => (
                      <option key={wallet.id} value={`wallet:${wallet.id}`}>
                        {walletLabel(wallet)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                <optgroup label="科目">
                  {lookups.counterAccounts.map((account) => (
                    <option key={account.id} value={`account:${account.id}`}>
                      {accountLabel(account, lookups.counterAccounts)}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </FormField>
            {type === "expense" &&
            !["cash", "owner"].every((kind) =>
              options.wallets.some((wallet) => wallet.kind === kind && wallet.isActive),
            ) ? (
              <DefaultWalletsButton
                variant="secondary"
                onCreated={({ cashWalletId }) => change({ counterpart: `wallet:${cashWalletId}` })}
              />
            ) : null}
          </>
        )}
        <FormField
          label="取引先"
          htmlFor={`${id}-partner`}
          required={later}
          error={fieldError("partnerId")}
        >
          <Select
            id={`${id}-partner`}
            value={draft.partnerId}
            onChange={(event) => change({ partnerId: event.currentTarget.value })}
          >
            <option value="">なし</option>
            <ChoiceOptions choices={partnerChoiceList} recent={candidates.recentPartnerIds} />
          </Select>
        </FormField>
        {initial?.partnerNameCandidate && !draft.partnerId ? (
          <p className="-mt-3 text-[12px] text-muted">取引先候補: {initial.partnerNameCandidate}</p>
        ) : null}
        <FormField
          label={text.account}
          htmlFor={`${id}-account`}
          required
          error={fieldError("accountId")}
        >
          <Select
            id={`${id}-account`}
            value={draft.accountId}
            onChange={(event) => change({ accountId: event.currentTarget.value }, "accountId")}
          >
            <option value="">選んでください</option>
            <ChoiceOptions choices={accountChoiceList} recent={candidates.recentAccounts[type]} />
          </Select>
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
          label="税区分"
          htmlFor={`${id}-tax`}
          required
          error={fieldError("taxCategoryCode")}
          help={(() => {
            if (taxNote?.warn) return <span className="font-bold text-warn">{taxNote.text}</span>;
            if (initial?.registrationNumberPresent === true)
              return "証憑から登録番号を読み取りました。税区分を確認してください";
            if (initial?.registrationNumberPresent === false)
              return "登録番号を確認できませんでした。原本も確認してください";
            return undefined;
          })()}
        >
          <Select
            id={`${id}-tax`}
            value={draft.taxCategoryCode}
            onChange={(event) =>
              change({ taxCategoryCode: event.currentTarget.value }, "taxCategoryCode")
            }
          >
            <TaxCategoryOptions categories={options.taxCategories} first={text.direction} />
          </Select>
        </FormField>
        <FormField
          label="摘要"
          htmlFor={`${id}-description`}
          required
          error={fieldError("description")}
          help={
            initial?.descriptionTruncated
              ? "証憑のメモが 200 字を超えるため、先頭 200 字を候補にしています"
              : undefined
          }
          className="md:col-span-2"
        >
          <Input
            id={`${id}-description`}
            value={draft.description}
            maxLength={200}
            onChange={(event) => change({ description: event.currentTarget.value })}
          />
        </FormField>
        <FormField
          label="セグメント"
          htmlFor={`${id}-segment`}
          error={fieldError("segmentId")}
          help="収益・費用の科目では必須です"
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
        <TagsField
          idPrefix={id}
          tags={options.memoTags}
          value={draft.memoTagIds}
          onChange={(memoTagIds) => change({ memoTagIds })}
          error={fieldError("memoTagIds")}
        />
      </div>
      {details.map((row, index) => {
        const prefix = `${id}-detail-${row.key}`;
        const problem = (field: keyof Detail) =>
          error?.fieldErrors[`detailLines.${index}.${field}`];
        return (
          <fieldset
            key={row.key}
            className="grid min-w-0 gap-4 rounded-card border border-border p-3 md:grid-cols-2"
          >
            <legend className="px-1 text-[13px] font-bold">
              {row.deduction ? "控除" : "内訳"} {index + 2}
            </legend>
            <FormField
              label={text.account}
              htmlFor={`${prefix}-account`}
              required
              error={problem("accountId")}
            >
              <Select
                id={`${prefix}-account`}
                value={row.accountId}
                onChange={(event) => {
                  const accountId = event.currentTarget.value;
                  const account = lookups.choices.find((choice) => choice.id === accountId);
                  changeDetail(row.key, {
                    accountId,
                    taxCategoryCode: account?.defaultTaxCategoryCode ?? row.taxCategoryCode,
                    segmentId: account?.defaultSegmentId ?? row.segmentId,
                  });
                }}
              >
                <option value="">選んでください</option>
                <ChoiceOptions choices={accountChoiceList} />
              </Select>
            </FormField>
            <FormField
              label={row.deduction ? "控除額（税込・円）" : "金額（税込・円）"}
              htmlFor={`${prefix}-amount`}
              required
              error={problem("amount")}
            >
              <MoneyInput
                id={`${prefix}-amount`}
                value={row.amount}
                onValueChange={(amount) => changeDetail(row.key, { amount })}
              />
            </FormField>
            <FormField
              label="税区分"
              htmlFor={`${prefix}-tax`}
              required
              error={problem("taxCategoryCode")}
            >
              <Select
                id={`${prefix}-tax`}
                value={row.taxCategoryCode}
                onChange={(event) =>
                  changeDetail(row.key, { taxCategoryCode: event.currentTarget.value })
                }
              >
                <TaxCategoryOptions categories={options.taxCategories} first={text.direction} />
              </Select>
            </FormField>
            <FormField
              label="セグメント"
              htmlFor={`${prefix}-segment`}
              error={problem("segmentId")}
            >
              <Select
                id={`${prefix}-segment`}
                value={row.segmentId}
                onChange={(event) =>
                  changeDetail(row.key, { segmentId: event.currentTarget.value })
                }
              >
                <option value="">なし</option>
                {options.segments.map((segment) => (
                  <option key={segment.id} value={segment.id}>
                    {segment.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <TagsField
              idPrefix={prefix}
              tags={options.memoTags}
              value={row.memoTagIds}
              error={problem("memoTagIds")}
              onChange={(memoTagIds) => changeDetail(row.key, { memoTagIds })}
            />
            <div className="flex justify-end md:col-span-2">
              <Button
                size="sm"
                variant="ghost"
                aria-label={`${row.deduction ? "控除" : "内訳"} ${index + 2} を削除`}
                onClick={() => setDetails((rows) => rows.filter((item) => item.key !== row.key))}
              >
                削除
              </Button>
            </div>
          </fieldset>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={details.length >= SIMPLE_DETAIL_LIMIT}
          onClick={() => addDetail(false)}
        >
          内訳を追加
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={details.length >= SIMPLE_DETAIL_LIMIT}
          onClick={() => addDetail(true)}
        >
          控除を追加
        </Button>
      </div>
      {preview?.lines ? (
        <details className="rounded-card border border-border px-3 py-2" open>
          <summary className="cursor-pointer text-sm font-bold">仕訳プレビュー</summary>
          <ul className="mt-2 divide-y divide-border text-sm">
            {preview.lines.map((line, index) => {
              const account = options.accounts.find((candidate) => candidate.id === line.accountId);
              const subAccount = options.subAccounts.find(
                (candidate) => candidate.id === line.subAccountId,
              );
              return (
                <li key={index} className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-2 py-1.5">
                  <span className="text-muted">{line.side === "debit" ? "借方" : "貸方"}</span>
                  <span className="break-words">
                    {account?.name}
                    {subAccount ? `（${subAccount.name}）` : ""}
                  </span>
                  <span className="num text-right">{formatYenDisplay(line.amount)} 円</span>
                </li>
              );
            })}
          </ul>
        </details>
      ) : preview?.error ? (
        <p className="text-sm text-warn">{preview.error}</p>
      ) : null}
      {later ? (
        <div className="flex justify-end border-t border-border pt-4">
          <Button type="submit" variant="primary" disabled={pending} data-entry-continue="">
            {pending
              ? "登録中…"
              : type === "income"
                ? "登録して入金確認を開く"
                : "登録して支払を開く"}
          </Button>
        </div>
      ) : (
        <EntryFormActions pending={pending} onOpen={() => send(false)} />
      )}
    </form>
  );
}
