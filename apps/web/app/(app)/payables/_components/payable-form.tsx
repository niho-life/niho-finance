"use client";

import { DealField, PurchaseField, matchingOrders } from "@/components/entry-deal";
import type { DocumentDeal } from "@niho-finance/db";
import { NumberedEvidenceFields } from "@/components/ui/numbered-evidence-fields";

import type { PayableFormAccount, PayableFormOptions, PayableFormPartner } from "@niho-finance/db";
import {
  describePaymentTerms,
  displayDate,
  INPUT_TAX_ACCOUNT_CODE,
  isCalendarDate,
  LedgerValidationError,
  parseYenInput,
  payableDefaults,
  purchaseTaxCategoryOfRate,
  payableTaxCategoryCode,
  paymentTermsProblem,
  splitTaxInclusive,
  type CalendarDate,
  type PaymentTerms,
  type TaxRateRule,
  PAYABLE_FEE_ACCOUNT_CODES,
} from "@niho-finance/ledger";
import { PartnerPicker } from "@/components/partners/partner-picker";
import Link from "next/link";
import { useBooks } from "@/components/app-shell/books-context";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormField, Input, Select } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, withoutFieldErrors, type ActionError } from "@/lib/action-types";
import { entryNo, formatYenDisplay } from "@/lib/format";
import { accountLabel, TaxCategoryOptions } from "../../entries/_components/form-kit";
import { paymentTermsHelp } from "../_lib/view";
import { registerPayableAction, savePaymentTermsAction } from "../actions";
import { FeeWithholdingFields } from "./fee-withholding-fields";
import {
  defaultFeeDraft,
  feeDraftInput,
  payableLineTotals,
  addPayableLine,
  fillPayableRest,
  removePayableLine,
  type PayableLineDraft,
} from "../_lib/fee-draft";

/** What the form needs from the options (no bigint: amounts are text). */
export interface PayableFormModel {
  documentId: string;
  /** The document's own registration number (a qualified invoice even when the partner has none). */
  documentRegistrationNumber: string | null;
  rates: NonNullable<PayableFormOptions["document"]>["rates"];
  evidenceRate?: number | null;
  documentNumber?: string | null;
  feeSpecialDueHeadcount: number;
  feeSpecialDueApproved: boolean;
  partners: PayableFormPartner[];
  accounts: PayableFormAccount[];
  taxCategories: PayableFormOptions["taxCategories"];
  segments: PayableFormOptions["segments"];
  wallets: { id: string; label: string }[];
  fiscalYears: PayableFormOptions["fiscalYears"];
  taxRules: TaxRateRule[];
  defaults: { accountId: string | null; segmentId: string | null };
  initial: {
    partnerId: string;
    invoiceDate: string;
    evidenceDueDate: CalendarDate | null;
    amount: string;
    walletId: string;
  };
}

interface TermsDraft {
  closingDay: string;
  dueMonths: string;
  dueDay: string;
}

interface Draft {
  externalNumber: string;
  duplicateReason: string;
  partnerId: string;
  invoiceDate: string;
  dueDate: string;
  amount: string;
  accountId: string;
  taxCategoryCode: string;
  segmentId: string;
  description: string;
  walletId: string;
  terms: TermsDraft;
}

/** Chosen by hand: a change of the partner, the date or the account no longer moves it. */
interface Edited {
  dueDate: boolean;
  accountId: boolean;
  taxCategoryCode: boolean;
  segmentId: boolean;
  description: boolean;
}

const FIELDS = new Set([
  "externalNumber",
  "duplicateReason",
  "partnerId",
  "invoiceDate",
  "isIndividual",
  "dueDate",
  "amount",
  "accountId",
  "taxCategoryCode",
  "segmentId",
  "description",
  "walletId",
  "closingDay",
  "dueMonths",
  "dueDay",
]);

/** The fields inside 「税区分・支払条件」: it opens by itself only for a problem in one of them. */
const DETAIL_FIELDS = new Set([
  "taxCategoryCode",
  "segmentId",
  "walletId",
  "description",
  "closingDay",
  "dueMonths",
  "dueDay",
]);

const DAYS = Array.from({ length: 30 }, (_, index) => index + 1);
const MONTHS = [
  { value: "0", label: "当月" },
  { value: "1", label: "翌月" },
  { value: "2", label: "翌々月" },
  { value: "3", label: "3 か月後" },
];

function termsText(terms: PaymentTerms | null): TermsDraft {
  return terms
    ? {
        closingDay: String(terms.closingDay),
        dueMonths: String(terms.dueMonths),
        dueDay: String(terms.dueDay),
      }
    : { closingDay: "", dueMonths: "", dueDay: "" };
}

/** The terms in the fields: `null` when empty, `undefined` while incomplete or not valid. */
function parseTerms(draft: TermsDraft): PaymentTerms | null | undefined {
  const values = [draft.closingDay, draft.dueMonths, draft.dueDay];
  if (values.every((value) => value === "")) return null;
  if (values.some((value) => value === "")) return undefined;
  const terms = {
    closingDay: Number(draft.closingDay),
    dueMonths: Number(draft.dueMonths),
    dueDay: Number(draft.dueDay),
  };
  return paymentTermsProblem(terms) === null ? terms : undefined;
}

function sameTerms(a: PaymentTerms | null, b: PaymentTerms | null): boolean {
  if (a === null || b === null) return a === b;
  return a.closingDay === b.closingDay && a.dueMonths === b.dueMonths && a.dueDay === b.dueDay;
}

/**
 * 未払として登録 (25 §7.1): the partner and the invoice date, the due date of the partner's payment
 * terms, the tax-inclusive amount with 「うち消費税」, the account, the tax category, the segment, the
 * description and the planned wallet; the partner's terms can be edited here and saved for it. The
 * defaults follow the partner, the date and the account until the owner chooses them
 * (`payableDefaults`, the server's rule).
 */
export function PayableForm({
  deal,
  model,
  completedHref,
}: {
  deal?: DocumentDeal | null;
  model: PayableFormModel;
  completedHref?: string;
}) {
  const [dealId, setDealId] = useState("");
  const [order, setOrder] = useState<string>();
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const books = useBooks();
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  const [savingTerms, startSavingTerms] = useTransition();

  const [added, setAdded] = useState<PayableFormPartner[]>([]);
  const [legal, setLegal] = useState("");
  const partners = new Map([...model.partners, ...added].map((partner) => [partner.id, partner]));
  const [fee, setFee] = useState(() =>
    defaultFeeDraft(partners.get(model.initial.partnerId)?.withholdingKind),
  );
  const accounts = new Map(model.accounts.map((account) => [account.id, account]));

  function withDefaults(draft: Draft, edited: Edited): Draft {
    const partner = partners.get(draft.partnerId) ?? null;
    const preferred =
      partner?.defaultAccountId && accounts.has(partner.defaultAccountId)
        ? partner.defaultAccountId
        : (model.defaults.accountId ?? "");
    const accountId = edited.accountId ? draft.accountId : preferred;
    const terms = parseTerms(draft.terms);
    const defaults = payableDefaults({
      partner: partner
        ? { ...partner, paymentTerms: terms === undefined ? partner.paymentTerms : terms }
        : null,
      account: accounts.get(accountId) ?? null,
      fallbackSegmentId: model.defaults.segmentId,
      documentRegistrationNumber: model.documentRegistrationNumber,
      evidenceRate: model.evidenceRate ?? null,
      invoiceDate: isCalendarDate(draft.invoiceDate) ? draft.invoiceDate : null,
    });
    return {
      ...draft,
      accountId,
      taxCategoryCode: edited.taxCategoryCode
        ? draft.taxCategoryCode
        : (defaults.taxCategoryCode ?? draft.taxCategoryCode),
      segmentId: edited.segmentId ? draft.segmentId : (defaults.segmentId ?? ""),
      dueDate: edited.dueDate ? draft.dueDate : (defaults.dueDate ?? ""),
      description: edited.description ? draft.description : defaults.description,
    };
  }

  const [edited, setEdited] = useState<Edited>({
    dueDate: model.initial.evidenceDueDate !== null,
    accountId: false,
    taxCategoryCode: false,
    segmentId: false,
    description: false,
  });
  const [draft, setDraft] = useState<Draft>(() =>
    withDefaults(
      {
        externalNumber: model.documentNumber ?? "",
        duplicateReason: "",
        partnerId: model.initial.partnerId,
        invoiceDate: model.initial.invoiceDate,
        dueDate: model.initial.evidenceDueDate ?? "",
        amount: model.initial.amount,
        accountId: "",
        taxCategoryCode: "purchase_10",
        segmentId: "",
        description: "",
        walletId: model.initial.walletId,
        terms: termsText(partners.get(model.initial.partnerId)?.paymentTerms ?? null),
      },
      edited,
    ),
  );

  function change(patch: Partial<Draft>, by?: keyof Edited) {
    const nextEdited = by ? { ...edited, [by]: true } : edited;
    if (by) setEdited(nextEdited);
    const next = withDefaults({ ...draft, ...patch }, nextEdited);
    setDraft(next);
    setError((current) => withoutFieldErrors(current, Object.keys(patch)));
    // Split lines still at the default follow the date with it (02 §3).
    if (patch.invoiceDate !== undefined && next.taxCategoryCode !== draft.taxCategoryCode)
      setLines((current) =>
        current.map((line) =>
          !line.taxChosen && line.taxCategoryCode === draft.taxCategoryCode
            ? { ...line, taxCategoryCode: next.taxCategoryCode }
            : line,
        ),
      );
  }

  function changePartner(partnerId: string) {
    setOrder(undefined);
    // Another partner: its own terms, and the description follows unless typed by hand.
    change({ partnerId, terms: termsText(partners.get(partnerId)?.paymentTerms ?? null) });
    setFee(defaultFeeDraft(partners.get(partnerId)?.withholdingKind));
    setLegal("");
    setSingleTarget(true);
  }

  const [lines, setLines] = useState<PayableLineDraft[]>([]);
  const [singleTarget, setSingleTarget] = useState(true);
  const selected = partners.get(draft.partnerId);
  const partner = selected
    ? {
        ...selected,
        isIndividual: selected.isIndividual ?? (legal ? legal === "individual" : null),
      }
    : null;
  const first = {
    accountId: draft.accountId,
    taxCategoryCode: draft.taxCategoryCode,
    amount: draft.amount,
    segmentId: draft.segmentId,
    description: "",
    withholding: singleTarget,
  };
  const split = lines.length > 0;
  const { remaining, base, valid } = payableLineTotals(draft.amount, lines);
  const feeAccount = (split ? lines : [first]).some((line) =>
    PAYABLE_FEE_ACCOUNT_CODES.includes(accounts.get(line.accountId)?.code ?? ""),
  );
  const askLegal = selected?.isIndividual === null && feeAccount;
  const initialKind = feeAccount
    ? (partner?.withholdingKind ?? partner?.recentFeeKind ?? "unknown")
    : "none";
  const feeValue = fee.edited ? fee : { ...fee, kind: initialKind };
  const target = split ? lines.some((line) => line.withholding) : singleTarget;
  function removeLine(index: number) {
    const next = removePayableLine(lines, index);
    setLines(next.lines);
    if (next.single) {
      const { accountId, taxCategoryCode, segmentId, description, withholding } = next.single;
      setDraft({
        ...draft,
        accountId,
        taxCategoryCode,
        segmentId,
        description: description || draft.description,
      });
      setEdited({
        ...edited,
        accountId: true,
        taxCategoryCode: true,
        segmentId: true,
        description: true,
      });
      setSingleTarget(withholding);
    }
  }
  const qualified = Boolean(partner?.invoiceRegistrationNumber || model.documentRegistrationNumber);
  const bookedTax = payableTaxCategoryCode(draft.taxCategoryCode, qualified);
  const invoiceDate = isCalendarDate(draft.invoiceDate) ? draft.invoiceDate : null;
  const year = invoiceDate
    ? model.fiscalYears.find((item) => item.startDate <= invoiceDate && item.endDate >= invoiceDate)
    : undefined;

  let invoiceDateHelp: string | null = null;
  if (invoiceDate && !year) {
    invoiceDateHelp = `${displayDate(invoiceDate)} を含む会計期間がありません。設定 › 会計期間 で期を作ってください`;
  } else if (invoiceDate && year?.lockedThrough && invoiceDate <= year.lockedThrough) {
    invoiceDateHelp = `${displayDate(year.lockedThrough)} までは締めています。この日付では登録できません`;
  }

  // The split the ledger makes (`splitTaxInclusive`): in tax-exclusive years the 仮払消費税 row,
  // which without a qualified invoice is only the creditable share (経過措置).
  function preview(line: PayableLineDraft) {
    const bookedTax = payableTaxCategoryCode(line.taxCategoryCode, qualified);
    const amount = parseYenInput(line.amount);
    if (amount === null || amount <= 0n || !invoiceDate) return null;
    try {
      const split = splitTaxInclusive(amount, bookedTax, invoiceDate, {
        accountingMethod: year?.accountingMethod ?? "tax_inclusive",
        taxRules: model.taxRules,
      });
      const separate =
        split.taxLineAmount > 0n
          ? `（税抜経理: 仮払消費税 ${INPUT_TAX_ACCOUNT_CODE} ${formatYenDisplay(split.taxLineAmount)} 円の行を足します）`
          : "";
      return { warn: false, split, separate, gross: amount } as const;
    } catch (problem) {
      const message =
        problem instanceof LedgerValidationError ? problem.errors[0]?.message : undefined;
      return { warn: true, message: message ?? "税率の規則を確かめてください" } as const;
    }
  }
  const entries = (split ? lines : [first]).map((line) => ({ line, note: preview(line) }));
  const taxNote = entries[0]?.note;
  const taxTotal = entries.reduce(
    (sum, item) => sum + (item.note && !item.note.warn ? item.note.split.taxAmount : 0n),
    0n,
  );
  const taxHelp =
    bookedTax !== draft.taxCategoryCode
      ? "取引先にも証憑にも登録番号がないため「インボイスなし」で計上します"
      : null;

  const formTerms = parseTerms(draft.terms);
  const savedTerms = partner?.paymentTerms ?? null;
  const termsChanged = formTerms !== undefined && !sameTerms(formTerms, savedTerms);
  const termsForHelp = formTerms === undefined ? savedTerms : formTerms;

  function saveTerms() {
    if (!partner) return;
    startSavingTerms(async () => {
      const result = await savePaymentTermsAction({ partnerId: partner.id, ...draft.terms });
      if (!result.ok) {
        setError(result);
        return;
      }
      setError(null);
      toast(
        result.data
          ? `${partner.name} の支払条件を保存しました（${describePaymentTerms(result.data)}）`
          : `${partner.name} の支払条件をなくしました`,
      );
      router.refresh();
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const missing = {
      ...(draft.partnerId ? {} : { partnerId: "支払先を選んでください" }),
      ...(askLegal && !legal ? { isIndividual: "法人・個人を選んでください" } : {}),
      ...(draft.amount.trim() ? {} : { amount: "請求額を入力してください" }),
      ...(invoiceDate ? {} : { invoiceDate: "請求書の日付を入力してください" }),
    };
    if (Object.keys(missing).length > 0) {
      setError({ ok: false, error: "入力を確認してください", fieldErrors: missing });
      return;
    }
    if (split && (!valid || remaining !== 0n)) return;
    const values = {
      externalNumber: draft.externalNumber,
      duplicateReason: draft.duplicateReason,
      documentId: model.documentId,
      ...(askLegal ? { isIndividual: legal === "individual" } : {}),
      partnerId: draft.partnerId,
      invoiceDate: draft.invoiceDate,
      dueDate: draft.dueDate,
      amount: draft.amount,
      accountId: draft.accountId,
      taxCategoryCode: draft.taxCategoryCode,
      segmentId: draft.segmentId,
      description: draft.description,
      walletId: draft.walletId,
      ...(split
        ? {
            lines: lines.map(({ rest: _rest, taxChosen: _taxChosen, ...line }) => ({
              ...line,
              withholding: !!partner?.isIndividual && line.withholding,
            })),
          }
        : !singleTarget
          ? { lines: [first] }
          : {}),
      ...(partner?.isIndividual && target ? { withholding: feeDraftInput(feeValue) } : {}),
    };
    startTransition(async () => {
      const first = matchingOrders(deal, draft.partnerId, dealId)[0];
      const result = await registerPayableAction(
        values,
        dealId || undefined,
        (order ?? first?.id) || undefined,
      );
      if (!result.ok) {
        setError(result);
        return;
      }
      setError(null);
      toast(
        `${result.data.partnerName} の請求書を未払として登録しました（${entryNo(result.data.entryNo)}）`,
      );
      router.push(completedHref ?? `/payables/${result.data.documentId}`);
    });
  }

  const fieldError = (name: string) => error?.fieldErrors[name];
  const alerts = formLevelErrors(
    error,
    (name) => FIELDS.has(name) || (split && name.startsWith("lines.")),
  );
  const field = (name: string) => `${id}-${name}`;
  const invalid = (name: string) => (fieldError(name) ? true : undefined);

  function fields(line: PayableLineDraft, index: number, part: "account" | "tax") {
    const prefix = split ? `lines.${index}.` : "";
    const update = (patch: Partial<PayableLineDraft>, by: keyof Edited) => {
      if (split) {
        const typed = {
          ...(patch.amount === undefined ? {} : { rest: false }),
          ...(patch.taxCategoryCode === undefined ? {} : { taxChosen: true }),
        };
        setLines(
          fillPayableRest(
            draft.amount,
            lines.map((item, i) => (i === index ? { ...item, ...patch, ...typed } : item)),
          ),
        );
      } else change(patch, by);
    };
    const name = (key: string) => field(prefix + key);
    return part === "account" ? (
      <>
        <FormField
          className="col-span-full"
          label="科目"
          htmlFor={name("accountId")}
          required
          error={fieldError(prefix + "accountId")}
        >
          <Select
            id={name("accountId")}
            value={line.accountId}
            onChange={(event) => update({ accountId: event.currentTarget.value }, "accountId")}
          >
            <option value="">選んでください</option>
            {model.accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {accountLabel(account, model.accounts)}
              </option>
            ))}
          </Select>
        </FormField>
        {split && (
          <FormField
            label="金額（税込）"
            htmlFor={name("amount")}
            required
            error={fieldError(prefix + "amount")}
          >
            <MoneyInput
              id={name("amount")}
              value={line.amount}
              onValueChange={(amount) => update({ amount }, "accountId")}
            />
          </FormField>
        )}
      </>
    ) : (
      <>
        <FormField
          label="税区分"
          htmlFor={name("tax")}
          required
          error={fieldError(prefix + "taxCategoryCode")}
          help={
            split ? null : (taxHelp ?? (taxNote && !taxNote.warn ? taxNote.separate || null : null))
          }
        >
          <Select
            id={name("tax")}
            value={line.taxCategoryCode}
            onChange={(event) =>
              update({ taxCategoryCode: event.currentTarget.value }, "taxCategoryCode")
            }
          >
            <TaxCategoryOptions
              categories={model.taxCategories}
              first="purchase"
              bookOnly={{
                date: draft.invoiceDate,
                year: year ?? null,
                gross: parseYenInput(line.amount) ?? 0n,
                selected: line.taxCategoryCode,
              }}
            />
          </Select>
        </FormField>
        {model.segments.length > 0 && (
          <FormField
            label="セグメント"
            htmlFor={name("segment")}
            error={fieldError(prefix + "segmentId")}
          >
            <Select
              id={name("segment")}
              value={line.segmentId}
              onChange={(event) => update({ segmentId: event.currentTarget.value }, "segmentId")}
            >
              <option value="">選んでください</option>
              {model.segments.map((segment) => (
                <option key={segment.id} value={segment.id}>
                  {segment.name}
                </option>
              ))}
            </Select>
          </FormField>
        )}
        {split && (
          <FormField
            label="摘要"
            htmlFor={name("description")}
            error={fieldError(prefix + "description")}
          >
            <Input
              id={name("description")}
              value={line.description}
              maxLength={200}
              onChange={(event) =>
                update({ description: event.currentTarget.value }, "description")
              }
            />
          </FormField>
        )}
        {split && partner?.isIndividual && (
          <label className="flex items-center gap-2 max-md:min-h-11">
            <input
              type="checkbox"
              checked={line.withholding}
              onChange={(event) =>
                update({ withholding: event.currentTarget.checked }, "accountId")
              }
            />
            源泉対象
          </label>
        )}
      </>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-6">
      {alerts.length > 0 ? (
        <div role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
          {alerts.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-4">
        <FormField
          className="col-span-full"
          label="支払先"
          htmlFor={field("partner")}
          required
          error={fieldError("partnerId")}
        >
          <PartnerPicker
            id={field("partner")}
            kind="vendor"
            partners={[...partners.values()]}
            selectedId={draft.partnerId}
            invalid={invalid("partnerId")}
            onSelect={changePartner}
            onCreated={(created) => {
              setAdded([
                ...added,
                {
                  ...created,
                  nameKana: null,
                  invoiceRegistrationNumber: null,
                  defaultTaxCategoryCode: null,
                  paymentTerms: null,
                  isIndividual: null,
                  withholdingKind: null,
                },
              ]);
              changePartner(created.id);
            }}
          />
        </FormField>
        <DealField
          deal={deal}
          partnerId={draft.partnerId}
          value={dealId}
          onChange={(value) => {
            setDealId(value);
            setOrder(undefined);
          }}
        />
        <PurchaseField
          deal={deal ?? null}
          partnerId={draft.partnerId}
          dealId={dealId}
          onChange={setOrder}
        />
        {askLegal && (
          <FormField
            className="col-span-full"
            label="法人・個人"
            htmlFor={field("legal")}
            required
            error={fieldError("isIndividual")}
          >
            <Select
              id={field("legal")}
              value={legal}
              aria-invalid={invalid("isIndividual")}
              onChange={(event) => {
                setLegal(event.target.value);
                setError((current) => withoutFieldErrors(current, ["isIndividual"]));
              }}
            >
              <option value="">選んでください</option>
              <option value="company">法人</option>
              <option value="individual">個人</option>
            </Select>
          </FormField>
        )}
        <FormField
          label="請求額（税込）"
          htmlFor={field("amount")}
          required
          error={fieldError("amount")}
        >
          <MoneyInput
            id={field("amount")}
            value={draft.amount}
            aria-invalid={invalid("amount")}
            onValueChange={(text) => {
              change({ amount: text });
              setLines(fillPayableRest(text, lines));
            }}
          />
        </FormField>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs font-bold text-muted">うち消費税</span>
          <output className="num flex min-h-10 items-center rounded-lg border border-border bg-surface-2 px-3 text-sm">
            {entries.every(({ note }) => note && !note.warn)
              ? `${formatYenDisplay(taxTotal)} 円`
              : "—"}
          </output>
        </div>
        <FormField
          label="請求書の日付"
          htmlFor={field("invoice-date")}
          required
          error={fieldError("invoiceDate")}
          help={invoiceDateHelp}
        >
          <Input
            id={field("invoice-date")}
            type="date"
            value={draft.invoiceDate}
            aria-invalid={invalid("invoiceDate")}
            onChange={(event) => change({ invoiceDate: event.currentTarget.value })}
          />
        </FormField>
        <FormField
          label="支払期日"
          htmlFor={field("due-date")}
          error={fieldError("dueDate")}
          help={termsForHelp || draft.dueDate ? paymentTermsHelp(termsForHelp) : undefined}
        >
          <Input
            id={field("due-date")}
            type="date"
            value={draft.dueDate}
            aria-invalid={invalid("dueDate")}
            onChange={(event) => change({ dueDate: event.currentTarget.value }, "dueDate")}
          />
        </FormField>
        {entries.map(
          ({ note }, index) =>
            note?.warn && (
              <p key={index} className="col-span-full text-xs text-warn">
                {note.message}
              </p>
            ),
        )}
        {split ? (
          <div className="col-span-full grid min-w-0 gap-3">
            {lines.map((line, index) => (
              <fieldset
                key={index}
                aria-label={`${index + 1} 行目`}
                className="grid min-w-0 gap-3 rounded-card border border-border p-3 sm:grid-cols-2"
              >
                <div className="col-span-full flex items-center justify-between gap-3">
                  <span className="text-[13px] font-bold">{index + 1} 行目</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="max-md:min-h-11"
                    aria-label={`${index + 1} 行目を削除`}
                    onClick={() => removeLine(index)}
                  >
                    削除
                  </Button>
                </div>
                {fields(line, index, "account")}
                {fields(line, index, "tax")}
              </fieldset>
            ))}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                disabled={lines.length >= 20}
                onClick={() => setLines(addPayableLine(lines, remaining))}
              >
                行を追加
              </Button>
              <output className={remaining === 0n ? "num" : "num text-danger"}>
                残り {remaining === null ? "—" : formatYenDisplay(remaining)} 円
              </output>
              {remaining === 0n && !valid && (
                <span className="text-xs text-muted">金額が空の行があります</span>
              )}
            </div>
          </div>
        ) : (
          <>
            {fields(first, 0, "account")}
            <div className="col-span-full flex flex-wrap gap-2">
              <Button
                size="sm"
                className="max-md:min-h-11"
                onClick={() => setLines(addPayableLine([first], 0n))}
              >
                行を分ける
              </Button>
              {model.rates.length > 1 && (
                <Button
                  size="sm"
                  onClick={() =>
                    setLines(
                      model.rates.map((rate) => ({
                        ...first,
                        amount: rate.amount,
                        taxCategoryCode:
                          purchaseTaxCategoryOfRate(rate.ratePercent) ?? "purchase_exempt",
                        taxChosen: true,
                      })),
                    )
                  }
                >
                  税率で分ける
                </Button>
              )}
              {!singleTarget && partner?.isIndividual && (
                <Button size="sm" onClick={() => setSingleTarget(true)}>
                  源泉対象にする
                </Button>
              )}
            </div>
          </>
        )}
        {partner?.isIndividual && target ? (
          <FeeWithholdingFields
            value={feeValue}
            change={(next) => setFee({ ...next, edited: true })}
            defaultKind={partner.withholdingKind}
            gross={parseYenInput(draft.amount)}
            defaultBase={split ? base : parseYenInput(draft.amount)}
            date={draft.dueDate}
            headcount={model.feeSpecialDueHeadcount}
            specialDueApproved={model.feeSpecialDueApproved}
          />
        ) : null}
        {entries.every(({ line, note }) => line.accountId && note && !note.warn) &&
        (!split || remaining === 0n) ? (
          <details className="col-span-full rounded-lg border border-border p-3 text-sm">
            <summary className="cursor-pointer font-semibold">仕訳を見る</summary>
            <p className="mt-2 text-xs text-muted">支払予定を登録したときの仕訳</p>
            <div className="num mt-1">
              {entries.map(
                ({ line, note }, index) =>
                  note &&
                  !note.warn && (
                    <p key={index}>
                      借方 {accounts.get(line.accountId)?.name}{" "}
                      {formatYenDisplay(note.split.amount)} 円
                    </p>
                  ),
              )}
              {entries.some(({ note }) => note && !note.warn && note.split.taxLineAmount > 0n) && (
                <p>
                  借方 仮払消費税{" "}
                  {formatYenDisplay(
                    entries.reduce(
                      (sum, { note }) => sum + (note && !note.warn ? note.split.taxLineAmount : 0n),
                      0n,
                    ),
                  )}{" "}
                  円
                </p>
              )}
              <p>貸方 未払金 {formatYenDisplay(parseYenInput(draft.amount) ?? 0n)} 円</p>
            </div>
          </details>
        ) : null}
      </div>
      <NumberedEvidenceFields
        id={id}
        number={draft.externalNumber}
        reason={draft.duplicateReason}
        onChange={change}
        error={error}
      />
      <details
        className="rounded-card border border-border px-4 py-3"
        open={
          error && Object.keys(error.fieldErrors).some((name) => DETAIL_FIELDS.has(name))
            ? true
            : undefined
        }
      >
        <summary className="cursor-pointer text-sm font-semibold">
          {split ? "" : "税区分・"}支払条件
        </summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          {!split && fields(first, 0, "tax")}
          <FormField label="支払元の予定" htmlFor={field("wallet")} error={fieldError("walletId")}>
            <Select
              id={field("wallet")}
              value={draft.walletId}
              aria-invalid={invalid("walletId")}
              onChange={(event) => change({ walletId: event.currentTarget.value })}
            >
              <option value="">決めていない</option>
              {model.wallets.map((wallet) => (
                <option key={wallet.id} value={wallet.id}>
                  {wallet.label}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="sm:col-span-2">
            <FormField
              label="摘要"
              htmlFor={field("description")}
              error={fieldError("description")}
            >
              <Input
                id={field("description")}
                value={draft.description}
                maxLength={200}
                aria-invalid={invalid("description")}
                onChange={(event) =>
                  change({ description: event.currentTarget.value }, "description")
                }
              />
            </FormField>
          </div>
        </div>

        <fieldset className="flex flex-col gap-3 rounded-card border border-border px-4 py-4">
          <legend className="px-1 text-[12px] font-bold text-muted">支払条件</legend>
          <div className="grid grid-cols-3 gap-3">
            <FormField label="締め日" htmlFor={field("closing")} error={fieldError("closingDay")}>
              <Select
                id={field("closing")}
                value={draft.terms.closingDay}
                disabled={!partner}
                onChange={(event) =>
                  change({ terms: { ...draft.terms, closingDay: event.currentTarget.value } })
                }
              >
                <option value="">なし</option>
                {DAYS.map((day) => (
                  <option key={day} value={String(day)}>
                    {day} 日
                  </option>
                ))}
                <option value="31">末日</option>
              </Select>
            </FormField>
            <FormField label="何か月後" htmlFor={field("months")} error={fieldError("dueMonths")}>
              <Select
                id={field("months")}
                value={draft.terms.dueMonths}
                disabled={!partner}
                onChange={(event) =>
                  change({ terms: { ...draft.terms, dueMonths: event.currentTarget.value } })
                }
              >
                <option value="">なし</option>
                {MONTHS.map((month) => (
                  <option key={month.value} value={month.value}>
                    {month.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="支払日" htmlFor={field("due-day")} error={fieldError("dueDay")}>
              <Select
                id={field("due-day")}
                value={draft.terms.dueDay}
                disabled={!partner}
                onChange={(event) =>
                  change({ terms: { ...draft.terms, dueDay: event.currentTarget.value } })
                }
              >
                <option value="">なし</option>
                {DAYS.map((day) => (
                  <option key={day} value={String(day)}>
                    {day} 日
                  </option>
                ))}
                <option value="31">末日</option>
              </Select>
            </FormField>
          </div>
          {formTerms === undefined && partner ? (
            <p className="text-[12px] font-bold text-warn">
              締め日・何か月後・支払日の 3 つをそろえてください（当月払いは支払日を締め日以後に）
            </p>
          ) : null}
          <div>
            <Button
              size="sm"
              onClick={saveTerms}
              disabled={!partner || !termsChanged || savingTerms}
            >
              {savingTerms ? "保存中…" : "この取引先の支払条件として保存"}
            </Button>
          </div>
        </fieldset>
      </details>

      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button
          type="submit"
          variant="primary"
          disabled={pending || (split && (!valid || remaining !== 0n))}
        >
          {pending ? "登録中…" : "支払予定を登録"}
        </Button>
        <Link
          href={books ? "/payables" : "/expenses?queue=due"}
          className="text-[13px] font-bold text-muted underline underline-offset-4 hover:text-text"
        >
          キャンセル
        </Link>
      </div>
    </form>
  );
}
