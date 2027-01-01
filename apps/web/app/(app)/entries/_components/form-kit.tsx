"use client";

import type { EntryFormAccount, EntryFormFiscalYear, EntryFormOptions } from "@niho-finance/db";
import {
  SMALL_PURCHASE_MISSING_BEFORE,
  bookOnlyPurchase,
  bookOnlyPurchaseProblem,
  CHART_TEMPLATE,
  displayDate,
  isCalendarDate,
  offersTaxCategory,
  TAX_DIRECTION_LABELS,
  type CalendarDate,
  type TaxDirection,
} from "@niho-finance/ledger";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, FormField, Input } from "@/components/ui/form";
import { expenseAccountGroup } from "@/lib/expense-account-choices";

/*
 * Pieces shared by the transaction forms (11 §4): the date with the state of its fiscal year, the
 * tags, the grouped tax categories, the recent choices and the messages above the form.
 */

export function fiscalYearOn(
  date: string,
  years: readonly EntryFormFiscalYear[],
): EntryFormFiscalYear | null {
  if (!isCalendarDate(date)) return null;
  return years.find((year) => year.startDate <= date && year.endDate >= date) ?? null;
}

/**
 * What the server will say about the date, shown before sending (the server still decides): outside
 * every fiscal year, closed (決算済み) or on or before the close.
 */
export function dateProblem(date: string, years: readonly EntryFormFiscalYear[]): string | null {
  if (!isCalendarDate(date)) return null;
  const year = fiscalYearOn(date, years);
  if (!year) return `${displayDate(date)} を含む会計期間がありません`;
  if (year.status === "closed") return `第 ${year.no} 期は決算済みです`;
  if (year.lockedThrough && date <= year.lockedThrough) {
    return `${displayDate(year.lockedThrough)} までは締めています。設定 › 会計期間 で締めを戻すと登録できます`;
  }
  return null;
}

export function DateField({
  id,
  value,
  onChange,
  fiscalYears,
  label = "日付",
  error,
  help,
  periodHint = true,
  readOnly = false,
}: {
  id: string;
  value: string;
  onChange: (value: CalendarDate | "") => void;
  fiscalYears: readonly EntryFormFiscalYear[];
  label?: string;
  error?: string | undefined;
  help?: ReactNode;
  /**
   * Whether to tell the problem of the date's fiscal year before sending. The new-entry forms only
   * tell it once the date is changed: they open on a date that can take the entry, or else the
   * server says why when the entry is sent (11 §4).
   */
  periodHint?: boolean;
  readOnly?: boolean;
}) {
  const problem = error || !periodHint ? null : dateProblem(value, fiscalYears);
  return (
    <FormField label={label} htmlFor={id} required error={error} help={problem ?? help}>
      <Input
        id={id}
        type="date"
        required
        readOnly={readOnly}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value as CalendarDate | "")}
      />
    </FormField>
  );
}

/** A row of checkboxes; nothing when there are no tags (11 §4). */
export function TagsField({
  idPrefix,
  tags,
  value,
  onChange,
  error,
}: {
  idPrefix: string;
  tags: EntryFormOptions["memoTags"];
  value: readonly string[];
  onChange: (value: string[]) => void;
  error?: string | undefined;
}) {
  if (tags.length === 0) return null;
  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="mb-1 text-[12px] font-bold text-muted">タグ</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {tags.map((tag) => (
          <Checkbox
            key={tag.id}
            id={`${idPrefix}-tag-${tag.id}`}
            label={tag.isActive ? tag.name : `${tag.name}（無効）`}
            checked={value.includes(tag.id)}
            onChange={(event) =>
              onChange(
                event.currentTarget.checked
                  ? [...value, tag.id]
                  : value.filter((tagId) => tagId !== tag.id),
              )
            }
          />
        ))}
      </div>
      {error ? <p className="text-[12px] font-bold text-danger">{error}</p> : null}
    </fieldset>
  );
}

const DIRECTION_ORDER: readonly TaxDirection[] = ["sales", "purchase", "none"];

/** The tax categories as `<option>`s grouped 売上 / 仕入 / 対象外; `first` comes first. */
export function TaxCategoryOptions({
  categories,
  first,
  bookOnly,
  date = bookOnly?.date,
  selected = bookOnly?.selected,
}: {
  categories: EntryFormOptions["taxCategories"];
  first?: TaxDirection;
  /** The transaction's date: 1%（飲食料品） is left out before its first day. */
  date?: string | undefined;
  selected?: string | undefined;
  bookOnly?: {
    date: string;
    year: EntryFormFiscalYear | null;
    gross: bigint | ((code: string) => bigint);
    selected: string;
  };
}) {
  const visible = categories.filter((category) => {
    if (!offersTaxCategory(category.code, date, selected)) return false;
    if (!bookOnlyPurchase(category.code)) return true;
    if (!bookOnly || first === "sales") return false;
    if (category.code === bookOnly.selected) return true;
    return Boolean(bookOnly.year && bookOnly.year.consumptionTax !== "exempt");
  });

  function disabled(code: string): boolean {
    if (!bookOnlyPurchase(code) || !bookOnly) return false;
    if (bookOnly.year?.bookOnlyMissingBefore && bookOnlyPurchase(code)?.reason.key === "small")
      return true;
    if (code === bookOnly.selected) return false;
    const { date, year, gross } = bookOnly;
    if (!year || !isCalendarDate(date)) return true;
    return (
      bookOnlyPurchaseProblem(code, {
        date,
        gross: typeof gross === "function" ? gross(code) : gross,
        taxable: year.consumptionTax !== "exempt",
        smallEligible: year.bookOnlySmallEligible === true,
      }) !== null
    );
  }
  const order = first
    ? [first, ...DIRECTION_ORDER.filter((direction) => direction !== first)]
    : DIRECTION_ORDER;
  return (
    <>
      {order.map((direction) => {
        const inGroup = visible.filter((category) => category.direction === direction);
        if (inGroup.length === 0) return null;
        return (
          <optgroup key={direction} label={TAX_DIRECTION_LABELS[direction]}>
            {direction === "purchase" && bookOnly?.year?.bookOnlyMissingBefore && (
              <option disabled>{SMALL_PURCHASE_MISSING_BEFORE}</option>
            )}
            {inGroup.map((category) => (
              <option key={category.code} value={category.code} disabled={disabled(category.code)}>
                {category.isActive ? category.name : `${category.name}（無効）`}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );
}

export { accountLabel } from "@/lib/format";

export function partnerLabel(partner: { name: string; isActive: boolean }): string {
  return partner.isActive ? partner.name : `${partner.name}（無効）`;
}

const INTERNAL_TAX_CODE = /(?:purchase|sales)_[a-z0-9_]+/i;

/** Hides a custom note from normal forms when it contains an internal tax or account code. */
export function accountGuidanceNote(
  note: string | null | undefined,
  accountCodes: ReadonlySet<string>,
): string | null {
  if (!note) return null;
  const normalized = note.normalize("NFKC");
  if (INTERNAL_TAX_CODE.test(normalized)) return null;
  const mentionedAccountCodes = normalized.match(/\d{4}/g) ?? [];
  return mentionedAccountCodes.some((code) => accountCodes.has(code)) ? null : note;
}

export interface Choice {
  value: string;
  label: string;
}

/**
 * The options of a select with its recent choices (11 §4): 「最近」 (those still offered, most recent
 * first) above 「すべて」, or the plain list when nothing was used yet.
 */
export function ChoiceOptions({
  choices,
  recent = [],
}: {
  choices: readonly Choice[];
  recent?: readonly string[];
}) {
  const byValue = new Map(choices.map((choice) => [choice.value, choice]));
  const recentChoices = recent.flatMap((value) => {
    const choice = byValue.get(value);
    return choice ? [choice] : [];
  });
  const options = (list: readonly Choice[]) =>
    list.map((choice) => (
      <option key={choice.value} value={choice.value}>
        {choice.label}
      </option>
    ));
  if (recentChoices.length === 0) return <>{options(choices)}</>;
  return (
    <>
      <optgroup label="最近">{options(recentChoices)}</optgroup>
      <optgroup label="すべて">{options(choices)}</optgroup>
    </>
  );
}

/** Expense accounts are the default; other usable kinds stay available under Details. */
export function AccountAutocomplete({
  id,
  accounts,
  value,
  recent = [],
  error,
  onChange,
}: {
  id: string;
  accounts: readonly EntryFormAccount[];
  value: string;
  recent?: readonly string[];
  error?: string | undefined;
  onChange: (id: string) => void;
}) {
  const selected = accounts.find((account) => account.id === value);
  const [queryState, setQueryState] = useState({ accountId: value, text: selected?.name ?? "" });
  const [open, setOpen] = useState(false);
  const query = queryState.accountId === value ? queryState.text : (selected?.name ?? "");
  const expenses = accounts.filter((account) => expenseAccountGroup(account) === "expense");
  const otherAccounts = accounts.filter((account) => expenseAccountGroup(account) !== "expense");
  const accountCodes = useMemo(
    () =>
      new Set([
        ...CHART_TEMPLATE.map((account) => account.code),
        ...accounts.map((account) => account.code),
      ]),
    [accounts],
  );
  const filter = (rows: readonly EntryFormAccount[]) => {
    const needle = (value ? "" : query).normalize("NFKC").trim().toLocaleLowerCase("ja");
    return needle
      ? rows.filter((account) =>
          `${account.name} ${accountGuidanceNote(account.note, accountCodes) ?? ""}`
            .normalize("NFKC")
            .toLocaleLowerCase("ja")
            .includes(needle),
        )
      : rows;
  };
  const recentAccounts = useMemo(() => {
    const byId = new Map(accounts.map((account) => [account.id, account]));
    return recent.flatMap((accountId) => {
      const account = byId.get(accountId);
      return account && expenseAccountGroup(account) === "expense" ? [account] : [];
    });
  }, [accounts, recent]);

  function choose(account: EntryFormAccount) {
    onChange(account.id);
    setQueryState({ accountId: account.id, text: account.name });
    setOpen(false);
  }

  const options = (rows: readonly EntryFormAccount[]) =>
    filter(rows).map((account) => {
      const guidance = accountGuidanceNote(account.note, accountCodes);
      return (
        <li key={account.id}>
          <button
            type="button"
            role="option"
            aria-selected={account.id === value}
            className="flex min-h-10 w-full flex-col items-start rounded-md px-3 py-2 text-left text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary"
            onClick={() => choose(account)}
          >
            <span>{account.name}</span>
            {guidance ? <span className="text-[11px] text-muted">{guidance}</span> : null}
          </button>
        </li>
      );
    });

  return (
    <div
      className="flex flex-col gap-2"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Input
        id={id}
        value={query}
        aria-autocomplete="list"
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-options`}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => {
          setQueryState({ accountId: "", text: event.currentTarget.value });
          onChange("");
        }}
        onKeyDown={(event) => {
          const { key, keyCode, metaKey, ctrlKey } = event;
          if (key !== "Enter" || event.nativeEvent.isComposing || keyCode === 229) return;
          if (metaKey || ctrlKey || value || !query.trim()) return;
          // Enter takes the account the search came down to, and never sends a half-typed name.
          event.preventDefault();
          const matches = filter(expenses);
          const found =
            matches.length === 1 ? matches[0] : matches.find(({ name }) => name === query.trim());
          if (found) choose(found);
        }}
        placeholder="科目名・使い道で検索"
      />
      {recentAccounts.length ? (
        <div className="flex flex-wrap gap-1.5" aria-label="最近使った科目">
          {recentAccounts.map((account) => (
            <button
              key={account.id}
              type="button"
              className={`min-h-8 rounded-full border px-3 text-[12px] font-semibold ${account.id === value ? "border-text bg-track" : "border-border hover:border-border-2"}`}
              onClick={() => choose(account)}
            >
              {account.name}
            </button>
          ))}
        </div>
      ) : null}
      {open ? (
        <>
          <ul
            id={`${id}-options`}
            role="listbox"
            aria-label="費用科目"
            className="max-h-48 overflow-auto rounded-lg border border-border p-1"
          >
            {options(expenses).length ? (
              options(expenses)
            ) : (
              <li className="px-3 py-2 text-xs text-muted">一致する費用科目はありません</li>
            )}
          </ul>
          {otherAccounts.length ? (
            <details className="text-[12px]">
              <summary className="cursor-pointer font-semibold text-muted">
                給与・決算、資産・負債の科目を表示
              </summary>
              <ul
                role="listbox"
                aria-label="資産・負債科目"
                className="mt-1 max-h-48 overflow-auto rounded-lg border border-border p-1"
              >
                {options(otherAccounts)}
              </ul>
            </details>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/**
 * 「登録して開く」 and 「続けて登録」 of a new entry (11 §4.5). Both register. 続けて登録 is the
 * form's submit, marked for `entryFormKeyDown` (Cmd+Enter, Enter in the last field), and stays on
 * the form; 登録して開く opens the entry.
 */
export function EntryFormActions({
  pending,
  disabled = false,
  divider = true,
  onOpen,
  openLabel = "登録して開く",
  continueLabel = "続けて登録",
}: {
  pending: boolean;
  /** Both buttons off (a 伝票 whose totals differ). */
  disabled?: boolean;
  divider?: boolean;
  onOpen: () => void;
  openLabel?: string;
  continueLabel?: string;
}) {
  return (
    <div
      className={`flex flex-wrap justify-end gap-2 ${divider ? "border-t border-border pt-4" : ""}`}
    >
      <Button onClick={onOpen} disabled={pending || disabled}>
        {openLabel}
      </Button>
      {/* `data-entry-continue`: CONTINUE_ATTRIBUTE of entry-keys.ts. */}
      <Button type="submit" variant="primary" disabled={pending || disabled} data-entry-continue="">
        {pending ? "登録中…" : continueLabel}
      </Button>
    </div>
  );
}

/** The messages above the form (problems without a field of their own). */
export function FormAlerts({ messages }: { messages: readonly string[] }) {
  if (messages.length === 0) return null;
  return (
    <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
      {messages.map((message) => (
        <p key={message}>{message}</p>
      ))}
    </div>
  );
}
