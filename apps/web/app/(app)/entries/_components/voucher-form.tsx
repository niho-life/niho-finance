"use client";

import { DealField } from "@/components/entry-deal";
import type { DocumentDeal } from "@niho-finance/db";
import { entryHref } from "../../reports/_lib/links";

import type { EntryCandidates, EntryFormOptions } from "@niho-finance/db";
import {
  ENTRY_KIND_LABELS,
  formatYen,
  getTaxCategory,
  isCalendarDate,
  moveTemplateRows,
  parseYenInput,
  taxCategoryCodeOn,
  voucherLineTaxAmount,
  type AccountingMethod,
  type CalendarDate,
  type EntryKind,
  type EntryTemplateBody,
  type Side,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select, Textarea } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { entryNo, formatYenDisplay } from "@/lib/format";
import {
  correctEntryAction,
  postVoucherEntryAction,
  previewVoucherCopyTaxAction,
} from "../actions";
import { defaultEntryDateWithReason, entryDateHelp } from "./entry-date";
import { entryFormKeyDown } from "./entry-keys";
import { templateTaxes, templateVoucherDraft } from "./voucher-draft";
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

export interface VoucherLineDraft {
  key: string;
  unavailable?: string[];
  side: Side;
  accountId: string;
  subAccountId: string;
  amount: string;
  taxCategoryCode: string;
  segmentId: string;
  partnerId: string;
  description: string;
  memoTagIds?: string[];
  /** Chosen by hand on this row: a change of account no longer overwrites it. */
  edited: { taxCategoryCode: boolean; segmentId: boolean };
  /** 税区分 picked by hand here: another date keeps it. */
  taxChosen?: boolean;
  /** 税区分 filled from the account: another date reads the default again (02 §3). */
  taxByDefault?: boolean;
  accountChanged?: boolean;
}

export interface VoucherDraft {
  kind: EntryKind;
  entryDate: string;
  description: string;
  /** The partner of the rows left blank. */
  partnerId: string;
  memoTagIds: string[];
  lines: VoucherLineDraft[];
  /**
   * A tax-exclusive copy changed by hand before its date moved: the rows its split belongs to. While
   * the date's own rows differ, the split is the user's to check.
   */
  splitOf?: readonly OriginalRow[] | undefined;
}

/** A row of the entry being corrected, as the server matches it to keep its tax (amounts as digits). */
export interface OriginalRow {
  side: Side;
  accountId: string;
  subAccountId: string;
  amount: string;
  taxCategoryCode: string;
  taxAmount: string;
}

type OriginalTax = { accountingMethod: AccountingMethod; rows: readonly OriginalRow[] };

export type VoucherMode =
  | {
      kind: "new";
      copy?: { entryId: string; original: OriginalTax; previewDate: CalendarDate; review: boolean };
    }
  | {
      kind: "correct";
      entryId: string;
      no: number;
      /** Under the date: why it starts on the first open day. */
      dateHelp: string | null;
      /** What happens to the original (the reversal and its date). */
      notice: string;
      /** The original's rows and method: unchanged rows keep their tax (`correctJournalEntry`). */
      original: OriginalTax;
    };

/**
 * The tax the server keeps for each row (`keepUnchangedTax` in the repository): a row equal to an
 * original row (side, account, sub-account, amount, tax category; each original row once) keeps the
 * original's tax when the method is the same. `null` = computed.
 */
function keptTaxes(
  lines: readonly VoucherLineDraft[],
  original: OriginalTax | undefined,
  accountingMethod: AccountingMethod,
): (bigint | null)[] {
  if (!original || original.accountingMethod !== accountingMethod) {
    return lines.map(() => null);
  }
  const unmatched = [...original.rows];
  return lines.map((line) => {
    const amount = parseYenInput(line.amount);
    const index = unmatched.findIndex(
      (row) =>
        row.side === line.side &&
        row.accountId === line.accountId &&
        row.subAccountId === line.subAccountId &&
        amount !== null &&
        BigInt(row.amount) === amount &&
        row.taxCategoryCode === line.taxCategoryCode,
    );
    const [match] = index < 0 ? [] : unmatched.splice(index, 1);
    return match ? BigInt(match.taxAmount) : null;
  });
}

/** Whether the rows still have the split of the preview (a sub-account decides no tax). */
function matchesPreview(
  lines: readonly Pick<VoucherLineDraft, "side" | "accountId" | "amount" | "taxCategoryCode">[],
  rows: readonly OriginalRow[],
): boolean {
  return (
    lines.length === rows.length &&
    lines.every((line, index) => {
      const row = rows[index];
      return (
        row &&
        line.side === row.side &&
        line.accountId === row.accountId &&
        parseYenInput(line.amount) === BigInt(row.amount) &&
        line.taxCategoryCode === row.taxCategoryCode
      );
    })
  );
}

/**
 * The rows of a copy with the amounts of another date. 仮払・仮受消費税 can come or go with the rate,
 * so a row is found again by its side and account, in order.
 */
function repricedLines(
  lines: readonly VoucherLineDraft[],
  rows: readonly OriginalRow[],
  date: string,
): VoucherLineDraft[] {
  const left = [...lines];
  return rows.map((row, index) => {
    const at = left.findIndex((line) => line.side === row.side && line.accountId === row.accountId);
    const [line] = at < 0 ? [] : left.splice(at, 1);
    return {
      ...(line ?? {
        ...blankLine(`tax-${date}-${index}`, row.side),
        accountId: row.accountId,
        subAccountId: row.subAccountId,
      }),
      amount: formatYen(BigInt(row.amount)),
      taxCategoryCode: row.taxCategoryCode,
    };
  });
}

/** Header fields with an error line under them. Errors of anything not drawn go above the form. */
const HEADER_FIELDS = new Set(["kind", "entryDate", "description", "partnerId"]);
/** Row inputs with an error line under them (貸借・取引先・摘要 have none). */
const LINE_FIELD = /^lines\.(\d+)\.(accountId|subAccountId|amount|taxCategoryCode|segmentId)$/;
/** The most rows a 伝票 takes (the schema's limit). */
const MAX_LINES = 100;

export function blankLine(key: string, side: Side): VoucherLineDraft {
  return {
    key,
    side,
    accountId: "",
    subAccountId: "",
    amount: "",
    taxCategoryCode: "na",
    segmentId: "",
    partnerId: "",
    description: "",
    edited: { taxCategoryCode: false, segmentId: false },
  };
}

function amountOf(text: string): bigint {
  const amount = parseYenInput(text);
  return amount !== null && amount > 0n ? amount : 0n;
}

/** Debit minus credit of the rows. */
function differenceOf(lines: readonly VoucherLineDraft[]): bigint {
  let difference = 0n;
  for (const line of lines) {
    difference += line.side === "debit" ? amountOf(line.amount) : -amountOf(line.amount);
  }
  return difference;
}

/** A plain Tab (not Shift+Tab, not while an IME converts). */
function isPlainTab(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    event.key === "Tab" &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.nativeEvent.isComposing
  );
}

/**
 * 伝票 (11 §4.4) and 訂正 (11 §6): a header and the debit / credit rows. 登録 stays disabled while
 * the totals differ; the server rejects an unbalanced entry too.
 */
export function VoucherForm({
  deal,
  options,
  candidates,
  today,
  entryDate,
  initial,
  template: openedTemplate,
  focusAmount,
  kinds,
  mode,
  reportReturn,
}: {
  deal?: DocumentDeal | null;
  options: EntryFormOptions;
  /** The recent accounts and partners (11 §4.7); none on 訂正. */
  candidates?: EntryCandidates;
  today: CalendarDate;
  /** The date of a new 伝票 (`?date=`); `defaultEntryDate` otherwise. */
  entryDate?: CalendarDate;
  /** The rows to start from (訂正); a blank 借方 / 貸方 pair otherwise. */
  initial?: VoucherDraft;
  /** The 取引テンプレート `initial` came from: its amounts follow the date (11 §6.3). */
  template?: { id: string; body: EntryTemplateBody } | undefined;
  focusAmount?: boolean;
  kinds: readonly EntryKind[];
  mode: VoucherMode;
  reportReturn?: string | undefined;
}) {
  const [dealId, setDealId] = useState("");
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const nextKey = useRef(0);
  useEffect(() => {
    if (!focusAmount) return;
    const first = initial?.lines.find((line) => !line.amount);
    if (first) document.getElementById(`${id}-line-${first.key}-amount`)?.focus();
  }, [focusAmount, id, initial]);
  /** The row whose first field takes the focus once drawn (Tab on the last row, 11 §4.4). */
  const focusLine = useRef<string | null>(null);
  const blankLines = () => {
    nextKey.current += 2;
    return [
      blankLine(`blank-${nextKey.current - 1}`, "debit"),
      blankLine(`blank-${nextKey.current}`, "credit"),
    ];
  };
  const initialDate = defaultEntryDateWithReason(today, options.fiscalYears);
  const [draft, setDraft] = useState<VoucherDraft>(
    () =>
      initial ?? {
        kind: kinds[0] ?? "normal",
        entryDate: entryDate ?? initialDate.date,
        description: "",
        partnerId: "",
        memoTagIds: [],
        lines: [blankLine("line-1", "debit"), blankLine("line-2", "credit")],
      },
  );
  /**
   * The template in use; none once the form starts over. `shown` = the rows as of `date`, derived
   * from `source`: while they are unchanged, another date starts from `source` again.
   */
  const [template, setTemplate] = useState(
    openedTemplate && {
      ...openedTemplate,
      date: today,
      shown: draft.lines,
      source: {
        accountingMethod: openedTemplate.body.accountingMethod,
        entryDate: openedTemplate.body.entryDate,
        lines: templateVoucherDraft(openedTemplate.body, options, openedTemplate.body.entryDate)
          .lines,
      },
    },
  );
  /** On a new 伝票 the date's problem is told once the date is changed (11 §4: none on opening). */
  const [dateChanged, setDateChanged] = useState(mode.kind === "correct" || Boolean(mode.copy));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  const accounts = new Map(options.accounts.map((account) => [account.id, account]));
  const year = fiscalYearOn(draft.entryDate, options.fiscalYears);
  const method = year?.accountingMethod ?? "tax_inclusive";
  const copy = mode.kind === "new" ? mode.copy : undefined;
  const [copyPreview, setCopyPreview] = useState(copy);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const copyId = copy?.entryId;
  const dateChangedSincePreview = Boolean(copy && draft.entryDate !== copyPreview?.previewDate);
  const previewReady = !copy || !dateChangedSincePreview;
  const kept = keptTaxes(
    draft.lines,
    mode.kind === "correct"
      ? mode.original
      : copy
        ? previewReady
          ? copyPreview?.original
          : undefined
        : template && isCalendarDate(draft.entryDate)
          ? templateTaxes(template.body, draft.entryDate, options)
          : undefined,
    method,
  );

  useEffect(() => {
    if (
      !copyId ||
      !copyPreview ||
      draft.entryDate === copyPreview.previewDate ||
      !isCalendarDate(draft.entryDate)
    )
      return;
    let cancelled = false;
    const date = draft.entryDate;
    const previous = copyPreview;
    void previewVoucherCopyTaxAction(copyId, date)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setPreviewError(result.error);
          return;
        }
        const next = result.data;
        setDraft((current) => {
          const splitOf = current.splitOf ?? previous.original.rows;
          if (matchesPreview(current.lines, splitOf)) {
            const lines = repricedLines(current.lines, next.original.rows, date);
            // A tax category chosen by hand stays (02 §3), even when it is the one copied.
            const overridesChoice = current.lines.some(
              (line) =>
                line.taxChosen &&
                lines.find(({ key }) => key === line.key)?.taxCategoryCode !== line.taxCategoryCode,
            );
            if (!overridesChoice) return { ...current, lines, splitOf: undefined };
          }
          // Net amounts belong to their rate: a tax-exclusive entry changes as a whole or not at all.
          if (next.original.accountingMethod === "tax_exclusive") return { ...current, splitOf };
          return {
            ...current,
            lines: current.lines.map((line) => {
              const shown = previous.original.rows.findIndex(
                (row) =>
                  row.accountId === line.accountId && row.taxCategoryCode === line.taxCategoryCode,
              );
              const row = next.original.rows[shown];
              return row && !line.taxChosen
                ? { ...line, taxCategoryCode: row.taxCategoryCode }
                : line;
            }),
          };
        });
        setCopyPreview({ entryId: copyId, previewDate: date, ...next });
      })
      .catch(() => {
        if (!cancelled) setPreviewError("消費税を確認できませんでした。日付を選び直してください。");
      });
    return () => {
      cancelled = true;
    };
  }, [copyId, copyPreview, draft.entryDate]);

  function purchaseGross(line: VoucherLineDraft, selected: string): bigint {
    const partner = line.partnerId || draft.partnerId;
    return draft.lines.reduce((total, current, index) => {
      if (current.side !== line.side || (current.partnerId || draft.partnerId) !== partner)
        return total;
      const code = current === line ? selected : current.taxCategoryCode;
      if (getTaxCategory(code)?.direction !== "purchase") return total;
      const amount = amountOf(current.amount);
      const tax = current.taxCategoryCode === code ? kept[index] : undefined;
      return (
        total +
        amount +
        (method === "tax_exclusive" && isCalendarDate(draft.entryDate)
          ? (tax ??
            voucherLineTaxAmount(amount, code, draft.entryDate, method, options.taxRules) ??
            0n)
          : 0n)
      );
    }, 0n);
  }

  const change = (patch: Partial<VoucherDraft>) => setDraft({ ...draft, ...patch });

  function accountTaxOn(accountId: string, date: string): string {
    const account = accounts.get(accountId);
    return taxCategoryCodeOn(account?.defaultTaxCategoryCode ?? "na", {
      date,
      origin: "default",
      accountCode: account?.code,
    });
  }

  function changeDate(entryDate: string) {
    setDateChanged(true);
    setPreviewError(null);
    if (!template || !isCalendarDate(entryDate) || !fiscalYearOn(entryDate, options.fiscalYears)) {
      change({
        entryDate,
        // The same rows otherwise: a template still sees that they are its own.
        ...(draft.lines.some((line) => line.taxByDefault)
          ? {
              lines: draft.lines.map((line) =>
                line.taxByDefault
                  ? { ...line, taxCategoryCode: accountTaxOn(line.accountId, entryDate) }
                  : line,
              ),
            }
          : {}),
      });
      return;
    }
    const source =
      draft.lines === template.shown
        ? template.source
        : {
            accountingMethod:
              fiscalYearOn(template.date, options.fiscalYears)?.accountingMethod ?? "tax_inclusive",
            entryDate: template.date,
            lines: draft.lines,
          };
    const lines = moveTemplateRows(source.lines, source, entryDate, options);
    setTemplate({ ...template, date: entryDate, shown: lines, source });
    change({ entryDate, lines });
  }

  function changeLine(key: string, patch: Partial<VoucherLineDraft>) {
    setDraft({
      ...draft,
      lines: draft.lines.map((line) => {
        if (line.key !== key) return line;
        const next = { ...line, ...patch, edited: { ...line.edited, ...patch.edited } };
        next.unavailable = line.unavailable?.filter((field) => !(field in patch));
        if (patch.taxCategoryCode !== undefined) {
          next.taxChosen = true;
          next.taxByDefault = false;
        }
        if (patch.accountId !== undefined && patch.accountId !== line.accountId) {
          // A new account: its sub-accounts differ, and its defaults fill what was not chosen.
          const account = accounts.get(patch.accountId);
          next.accountChanged = true;
          next.subAccountId = "";
          if (!next.edited.taxCategoryCode) {
            next.taxCategoryCode = accountTaxOn(patch.accountId, draft.entryDate);
            next.taxByDefault = true;
          }
          if (!next.edited.segmentId) next.segmentId = account?.defaultSegmentId ?? "";
        }
        return next;
      }),
    });
  }

  let debitTotal = 0n;
  let creditTotal = 0n;
  for (const line of draft.lines) {
    if (line.side === "debit") debitTotal += amountOf(line.amount);
    else creditTotal += amountOf(line.amount);
  }
  const difference = debitTotal - creditTotal;
  const lastLine = draft.lines.at(-1);
  /** What the rows above the last one leave for it (「差額を入れる」). */
  const remainder = differenceOf(draft.lines.slice(0, -1));

  useEffect(() => {
    if (!focusLine.current) return;
    document.getElementById(`${id}-line-${focusLine.current}-side`)?.focus();
    focusLine.current = null;
  }, [id, draft.lines]);

  /** A row; with the difference on the short side. `focus`: its first field takes the focus. */
  function addLine(focus = false) {
    if (draft.lines.length >= MAX_LINES) return;
    nextKey.current += 1;
    const side: Side = difference > 0n ? "credit" : "debit";
    const line = blankLine(`added-${nextKey.current}`, side);
    if (difference !== 0n) line.amount = formatYen(difference > 0n ? difference : -difference);
    if (focus) focusLine.current = line.key;
    setError(null);
    setDraft({ ...draft, lines: [...draft.lines, line] });
  }

  /**
   * 「差額を入れる」 (11 §4.4): the last row takes what the other rows leave, on the short side
   * (credit when the debits are more); its account and the rest stay.
   */
  function fillDifference() {
    if (!lastLine || remainder === 0n) return;
    changeLine(lastLine.key, {
      side: remainder > 0n ? "credit" : "debit",
      amount: formatYen(remainder > 0n ? remainder : -remainder),
    });
  }

  /**
   * Tab out of the last row's 摘要 adds a row (the difference on its short side) and goes to its
   * first field while the totals differ; balanced, Tab goes on to the buttons. Shift+Tab only goes
   * back.
   */
  function tabOutOfLastRow(event: KeyboardEvent<HTMLInputElement>) {
    if (!isPlainTab(event) || difference === 0n || draft.lines.length >= MAX_LINES) return;
    event.preventDefault();
    addLine(true);
  }

  function removeLine(key: string) {
    setError(null);
    setDraft({ ...draft, lines: draft.lines.filter((line) => line.key !== key) });
  }

  const values = () => ({
    kind: draft.kind,
    entryDate: draft.entryDate,
    description: draft.description,
    partnerId: draft.partnerId,
    memoTagIds: draft.memoTagIds,
    lines: draft.lines.map(
      ({
        key: _key,
        edited: _edited,
        taxChosen: _taxChosen,
        taxByDefault: _taxByDefault,
        accountChanged: _accountChanged,
        ...line
      }) => line,
    ),
  });

  function send(keepGoing: boolean) {
    startTransition(async () => {
      if (mode.kind === "correct") {
        const result = await correctEntryAction(mode.entryId, {
          reason,
          replacement: values(),
        });
        if (!result.ok) {
          setError(result);
          return;
        }
        toast(
          `${entryNo(result.data.voidedNo)} を取り消し、${entryNo(result.data.no)} として登録しました`,
        );
        router.push(entryHref(result.data.id, reportReturn));
        return;
      }
      const result = await postVoucherEntryAction(
        values(),
        mode.copy?.entryId,
        copyPreview?.previewDate,
        template?.id,
        draft.kind === "transfer" ? undefined : dealId || undefined,
      );
      if (!result.ok) {
        setError(result);
        return;
      }
      setError(null);
      if (keepGoing) {
        toast(`${entryNo(result.data.no)} を登録しました`, {
          link: { href: `/entries/${result.data.id}`, label: "開く" },
        });
        // The kind and the date stay; the rest starts over from a blank 借方 / 貸方 pair (11 §4.5).
        const lines = blankLines();
        setDealId("");
        setTemplate(undefined);
        setDraft((current) => ({
          ...current,
          description: "",
          partnerId: "",
          memoTagIds: [],
          lines,
        }));
        document.getElementById(`${id}-description`)?.focus();
      } else {
        toast(`${entryNo(result.data.no)} を登録しました`);
        router.push(`/entries/${result.data.id}`);
      }
    });
  }

  /** 訂正: 訂正を登録. New: 続けて登録 (the submit button; 登録して開く is a plain button). */
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (difference !== 0n || !previewReady) return;
    send(mode.kind === "new" && !mode.copy);
  }

  const fieldError = (field: string) => error?.fieldErrors[field];
  const subAccountsOf = (accountId: string) =>
    options.subAccounts.filter((sub) => sub.accountId === accountId);
  /** Only the fields an error is drawn under; the rest (e.g. `lines`: 100 行まで) go above. */
  const shows = (field: string) => {
    if (HEADER_FIELDS.has(field)) return true;
    if (field === "memoTagIds") return options.memoTags.length > 0;
    if (field === "reason") return mode.kind === "correct";
    const match = LINE_FIELD.exec(field);
    const line = match ? draft.lines[Number(match[1])] : undefined;
    if (!match || !line) return false;
    return match[2] !== "subAccountId" || subAccountsOf(line.accountId).length > 0;
  };

  const accountChoiceList = options.accounts.map((account) => ({
    value: account.id,
    label: accountLabel(account, options.accounts),
  }));
  const partnerChoiceList = options.partners.map((partner) => ({
    value: partner.id,
    label: partnerLabel(partner),
  }));
  const recentPartners = candidates?.recentPartnerIds ?? [];

  return (
    <form
      onSubmit={submit}
      onKeyDown={mode.kind === "new" ? entryFormKeyDown : undefined}
      noValidate
      className="flex flex-col gap-5"
    >
      {mode.kind === "correct" ? (
        <section className="flex flex-col gap-3 rounded-card border border-border px-4 py-3.5">
          <p className="text-[14px] font-bold">{mode.notice}</p>
          <FormField label="理由" htmlFor={`${id}-reason`} required error={fieldError("reason")}>
            <Textarea
              id={`${id}-reason`}
              value={reason}
              maxLength={500}
              onChange={(event) => setReason(event.currentTarget.value)}
            />
          </FormField>
        </section>
      ) : null}
      <FormAlerts
        messages={[
          ...(copyPreview?.review ||
          (draft.splitOf &&
            copyPreview &&
            !matchesPreview(draft.splitOf, copyPreview.original.rows))
            ? ["コピー元と消費税の計算条件が異なります。仮払消費税と費用の内訳を確認してください。"]
            : []),
          ...(previewError && dateChangedSincePreview ? [previewError] : []),
          ...formLevelErrors(error, shows),
        ]}
      />

      <div className="grid gap-4 md:grid-cols-[160px_180px_minmax(0,1fr)]">
        <FormField label="種類" htmlFor={`${id}-kind`} error={fieldError("kind")}>
          <Select
            id={`${id}-kind`}
            value={draft.kind}
            onChange={(event) => change({ kind: event.currentTarget.value as EntryKind })}
          >
            {kinds.map((kind) => (
              <option key={kind} value={kind}>
                {ENTRY_KIND_LABELS[kind]}
              </option>
            ))}
          </Select>
        </FormField>
        <DateField
          id={`${id}-date`}
          value={draft.entryDate}
          onChange={changeDate}
          fiscalYears={options.fiscalYears}
          error={fieldError("entryDate")}
          help={
            mode.kind === "correct"
              ? mode.dateHelp
              : !dateChanged && !initial && !entryDate
                ? entryDateHelp(initialDate, draft.entryDate)
                : null
          }
          periodHint={dateChanged}
        />
        <FormField
          label="摘要"
          htmlFor={`${id}-description`}
          required
          error={fieldError("description")}
        >
          <Input
            id={`${id}-description`}
            value={draft.description}
            maxLength={200}
            onChange={(event) => change({ description: event.currentTarget.value })}
          />
        </FormField>
        <FormField
          label="取引先"
          htmlFor={`${id}-partner`}
          error={fieldError("partnerId")}
          help="行の取引先が空のときに使います"
        >
          <Select
            id={`${id}-partner`}
            value={draft.partnerId}
            onChange={(event) => change({ partnerId: event.currentTarget.value })}
          >
            <option value="">なし</option>
            <ChoiceOptions choices={partnerChoiceList} recent={recentPartners} />
          </Select>
        </FormField>
        <DealField
          deal={draft.kind === "transfer" ? null : deal}
          partnerId={draft.partnerId}
          value={dealId}
          onChange={setDealId}
        />
        <div className="md:col-span-2">
          <TagsField
            idPrefix={id}
            tags={options.memoTags}
            value={draft.memoTagIds}
            onChange={(memoTagIds) => change({ memoTagIds })}
            error={fieldError("memoTagIds")}
          />
        </div>
      </div>

      <section aria-labelledby={`${id}-lines`} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 id={`${id}-lines`} className="text-[15px] font-extrabold">
            行
          </h2>
          <p className="text-[12px] text-muted">
            {method === "tax_exclusive"
              ? "税抜経理の期: 金額は税抜で入れ、仮受・仮払消費税の行も書きます"
              : "金額は税込で入れます"}
          </p>
        </div>
        <div
          aria-hidden="true"
          className="voucher-line hidden rounded-t-lg bg-surface-2 px-3 py-2 text-[11px] font-bold text-muted lg:grid"
        >
          <span style={{ gridArea: "side" }}>貸借</span>
          <span style={{ gridArea: "account" }}>科目</span>
          <span style={{ gridArea: "sub" }}>補助科目</span>
          <span style={{ gridArea: "amount" }} className="text-right">
            金額（円）
          </span>
          <span style={{ gridArea: "tax" }}>税区分</span>
          <span style={{ gridArea: "taxamt" }} className="text-right">
            税額
          </span>
        </div>
        <ol className="flex flex-col">
          {draft.lines.map((line, index) => {
            const at = `${id}-line-${line.key}`;
            const row = index + 1;
            const subAccounts = subAccountsOf(line.accountId);
            const defaultTax =
              line.accountChanged && line.accountId
                ? accountTaxOn(line.accountId, draft.entryDate)
                : "";
            const suggestion =
              defaultTax && defaultTax !== line.taxCategoryCode
                ? options.taxCategories.find((category) => category.code === defaultTax)
                : null;
            const amount = parseYenInput(line.amount);
            let tax: string;
            try {
              const computed =
                kept[index] ??
                (amount !== null && amount > 0n && isCalendarDate(draft.entryDate)
                  ? voucherLineTaxAmount(
                      amount,
                      line.taxCategoryCode,
                      draft.entryDate,
                      method,
                      options.taxRules,
                    )
                  : 0n);
              tax =
                computed === null ? "規則なし" : computed === 0n ? "—" : formatYenDisplay(computed);
            } catch {
              tax = "規則なし";
            }
            const lineError = (field: string) =>
              fieldError(`lines.${index}.${field}`) ??
              (line.unavailable?.includes(field) ? "選び直してください" : undefined);
            const label = (text: string, htmlFor: string) => (
              <label htmlFor={htmlFor} className="text-[11px] font-bold text-muted lg:sr-only">
                {row} 行目の{text}
              </label>
            );
            const errorText = (field: string) =>
              lineError(field) ? (
                <p role="alert" className="text-[12px] font-bold text-danger">
                  {lineError(field)}
                </p>
              ) : null;
            return (
              <li
                key={line.key}
                className="voucher-line border-b border-border px-3 py-3 last:border-b-0"
              >
                <div style={{ gridArea: "side" }} className="flex min-w-0 flex-col gap-1">
                  {label("貸借", `${at}-side`)}
                  <select
                    id={`${at}-side`}
                    className="control"
                    value={line.side}
                    onChange={(event) =>
                      changeLine(line.key, { side: event.currentTarget.value as Side })
                    }
                  >
                    <option value="debit">借方</option>
                    <option value="credit">貸方</option>
                  </select>
                </div>
                <div style={{ gridArea: "account" }} className="flex min-w-0 flex-col gap-1">
                  {label("科目", `${at}-account`)}
                  <select
                    id={`${at}-account`}
                    className="control"
                    value={line.accountId}
                    aria-invalid={lineError("accountId") ? true : undefined}
                    onChange={(event) =>
                      changeLine(line.key, { accountId: event.currentTarget.value })
                    }
                  >
                    <option value="">選んでください</option>
                    <ChoiceOptions
                      choices={accountChoiceList}
                      recent={candidates?.recentAccounts.voucher}
                    />
                  </select>
                  {errorText("accountId")}
                </div>
                <div style={{ gridArea: "sub" }} className="flex min-w-0 flex-col gap-1">
                  {subAccounts.length > 0 || line.unavailable?.includes("subAccountId") ? (
                    <>
                      {label("補助科目", `${at}-sub`)}
                      <select
                        id={`${at}-sub`}
                        className="control"
                        value={line.subAccountId}
                        aria-invalid={lineError("subAccountId") ? true : undefined}
                        onChange={(event) =>
                          changeLine(line.key, { subAccountId: event.currentTarget.value })
                        }
                      >
                        <option value="">なし</option>
                        {subAccounts.map((sub) => (
                          <option key={sub.id} value={sub.id}>
                            {sub.isActive ? sub.name : `${sub.name}（無効）`}
                          </option>
                        ))}
                      </select>
                      {errorText("subAccountId")}
                    </>
                  ) : (
                    <span
                      aria-hidden="true"
                      className="hidden min-h-10 items-center text-muted lg:flex"
                    >
                      —
                    </span>
                  )}
                </div>
                <div style={{ gridArea: "amount" }} className="flex min-w-0 flex-col gap-1">
                  {label("金額（円）", `${at}-amount`)}
                  <MoneyInput
                    id={`${at}-amount`}
                    value={line.amount}
                    aria-invalid={lineError("amount") ? true : undefined}
                    onValueChange={(text) => changeLine(line.key, { amount: text })}
                  />
                  {errorText("amount")}
                </div>
                <div style={{ gridArea: "tax" }} className="flex min-w-0 flex-col gap-1">
                  {label("税区分", `${at}-tax`)}
                  <select
                    id={`${at}-tax`}
                    className="control"
                    value={line.taxCategoryCode}
                    aria-invalid={lineError("taxCategoryCode") ? true : undefined}
                    onChange={(event) =>
                      changeLine(line.key, {
                        taxCategoryCode: event.currentTarget.value,
                        edited: { ...line.edited, taxCategoryCode: true },
                      })
                    }
                  >
                    {!line.taxCategoryCode && <option value="">税区分を選ぶ</option>}
                    <TaxCategoryOptions
                      categories={options.taxCategories}
                      bookOnly={{
                        date: draft.entryDate,
                        year,
                        gross: (code) => purchaseGross(line, code),
                        selected: line.taxCategoryCode,
                      }}
                    />
                  </select>
                  {suggestion ? (
                    <div className="flex flex-wrap items-center gap-1 text-xs text-muted">
                      科目の既定: {suggestion.name}
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          changeLine(line.key, {
                            taxCategoryCode: defaultTax,
                            edited: { ...line.edited, taxCategoryCode: true },
                          })
                        }
                      >
                        既定にする
                      </Button>
                    </div>
                  ) : null}
                  {errorText("taxCategoryCode")}
                </div>
                <div
                  style={{ gridArea: "taxamt" }}
                  className="flex min-w-0 flex-col gap-1 lg:justify-center"
                >
                  <span className="text-[11px] font-bold text-muted lg:sr-only">税額</span>
                  <span className="num min-h-10 content-center text-right text-[14px] text-muted">
                    {tax}
                  </span>
                </div>
                <div style={{ gridArea: "remove" }} className="flex items-start justify-end">
                  <button
                    type="button"
                    onClick={() => removeLine(line.key)}
                    disabled={draft.lines.length <= 2}
                    aria-label={`${row} 行目を消す`}
                    className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-[18px] text-muted hover:bg-black/5 hover:text-text disabled:opacity-30"
                  >
                    ×
                  </button>
                </div>
                {options.showSegments || line.unavailable?.includes("segmentId") ? (
                  <div style={{ gridArea: "segment" }} className="flex min-w-0 flex-col gap-1">
                    {label("セグメント", `${at}-segment`)}
                    <select
                      id={`${at}-segment`}
                      className="control"
                      value={line.segmentId}
                      aria-invalid={lineError("segmentId") ? true : undefined}
                      onChange={(event) =>
                        changeLine(line.key, {
                          segmentId: event.currentTarget.value,
                          edited: { ...line.edited, segmentId: true },
                        })
                      }
                    >
                      <option value="">セグメントなし</option>
                      {options.segments.map((segment) => (
                        <option key={segment.id} value={segment.id}>
                          {segment.isActive ? segment.name : `${segment.name}（無効）`}
                        </option>
                      ))}
                    </select>
                    {errorText("segmentId")}
                  </div>
                ) : null}
                <div style={{ gridArea: "partner" }} className="flex min-w-0 flex-col gap-1">
                  {label("取引先", `${at}-partner`)}
                  <select
                    id={`${at}-partner`}
                    className="control"
                    aria-invalid={lineError("partnerId") ? true : undefined}
                    value={line.partnerId}
                    onChange={(event) =>
                      changeLine(line.key, { partnerId: event.currentTarget.value })
                    }
                  >
                    <option value="">取引先は仕訳のもの</option>
                    <ChoiceOptions choices={partnerChoiceList} recent={recentPartners} />
                  </select>
                  {errorText("partnerId")}
                </div>
                <div style={{ gridArea: "desc" }} className="flex min-w-0 flex-col gap-1">
                  {label("摘要", `${at}-description`)}
                  <input
                    id={`${at}-description`}
                    className="control"
                    value={line.description}
                    maxLength={200}
                    placeholder="行の摘要（任意）"
                    onChange={(event) =>
                      changeLine(line.key, { description: event.currentTarget.value })
                    }
                    onKeyDown={line === lastLine ? tabOutOfLastRow : undefined}
                  />
                  {line.memoTagIds?.length ? (
                    <div className="flex flex-wrap gap-1 text-xs">
                      {line.memoTagIds.map((tagId) => {
                        const tag = options.memoTags.find((item) => item.id === tagId);
                        return tag ? (
                          <button
                            key={tag.id}
                            type="button"
                            className="rounded-md border border-border px-2 py-1 text-muted"
                            aria-label={`${row} 行目のタグ「${tag.name}」を外す`}
                            onClick={() =>
                              changeLine(line.key, {
                                memoTagIds: line.memoTagIds?.filter((id) => id !== tagId) ?? [],
                              })
                            }
                          >
                            {tag.name} ×
                          </button>
                        ) : null;
                      })}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="ghost"
            onClick={() => addLine()}
            disabled={draft.lines.length >= MAX_LINES}
          >
            ＋ 行を追加
          </Button>
          {draft.lines.length >= MAX_LINES ? (
            <span className="text-[12px] text-muted">行は {MAX_LINES} 行までです</span>
          ) : null}
        </div>
      </section>

      <section
        aria-live="polite"
        className="flex flex-wrap items-baseline justify-end gap-x-5 gap-y-1 border-t border-border pt-3 text-[14px]"
      >
        <span>
          借方合計 <span className="num font-bold">{formatYenDisplay(debitTotal)}</span>
        </span>
        <span>
          貸方合計 <span className="num font-bold">{formatYenDisplay(creditTotal)}</span>
        </span>
        <span className={difference === 0n ? "text-muted" : "font-extrabold"}>
          差額{" "}
          <span className="num">
            {formatYenDisplay(difference < 0n ? -difference : difference)}
          </span>
        </span>
        {difference !== 0n && remainder !== 0n ? (
          <Button size="sm" onClick={fillDifference} className="self-center">
            差額を入れる
          </Button>
        ) : null}
        {difference !== 0n ? (
          <span className="basis-full text-right text-[12px] text-muted">
            借方と貸方の合計が同じになると登録できます
          </span>
        ) : null}
      </section>

      {mode.kind === "new" && !mode.copy ? (
        <EntryFormActions
          pending={pending}
          disabled={difference !== 0n || !previewReady}
          divider={false}
          onOpen={() => send(false)}
        />
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="submit"
            variant="primary"
            disabled={pending || difference !== 0n || !previewReady}
          >
            {pending ? "登録中…" : mode.kind === "correct" ? "訂正を登録" : "登録する"}
          </Button>
        </div>
      )}
    </form>
  );
}
