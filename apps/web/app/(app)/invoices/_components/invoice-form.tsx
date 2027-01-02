"use client";
import { orderPercentage } from "@niho-finance/ledger";
import { DealField } from "@/components/entry-deal";

import type {
  DocumentDeal,
  InvoiceDraftFormValues,
  InvoiceFormOptions,
  InvoiceLineFormValues,
  InvoiceRef,
} from "@niho-finance/db";
import {
  displayDate,
  INVOICE_DOC_TYPE_LABELS,
  INVOICE_DUE_DATE_LABELS,
  invoiceChecklist,
  advanceLimit,
  invoiceDueNow,
  formatYen,
  parseYenInput,
  isCalendarDate,
  RECIPIENT_CONTACT_NAME_MAX,
  type CalendarDate,
  type InvoiceDocType,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { DeliveryFields } from "@/components/documents/delivery-fields";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { describedBy, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { MoneyInput } from "@/components/ui/money-input";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { recipientAddressee } from "@/lib/recipient-addressee";
import { suggestedDueDate } from "../_lib/suggested-due-date";
import { draftDocument, type DraftDocumentInput } from "../_lib/draft-document";
import {
  lineAmountErrors,
  defaultRevenueAccountId,
  defaultSegmentId,
  draftLineTotals,
} from "../_lib/line-totals";
import {
  createInvoiceDraftAction,
  createQuoteRevisionDraftAction,
  issueInvoiceAction,
  updateInvoiceDraftAction,
} from "../actions";
import { initialPaymentMethods, PaymentMethods, requiredPaymentMethod } from "./payment-methods";
import { InvoiceLivePreview } from "./invoice-live-preview";
import { PartnerPicker } from "@/components/partners/partner-picker";

import { detailHref } from "./list-query";
import { useDraftNavigation } from "@/lib/use-draft-navigation";
import {
  blankEditorLine,
  InvoiceLinesEditor,
  InvoiceTotalsSummary,
  RevenueFieldset,
  type EditorLine,
} from "./invoice-lines";

const ADVANCE_COLUMNS = {
  columns: "minmax(0,1fr) 94px 110px 132px",
  mobileColumns: "minmax(0,1fr) 112px",
};

export type InvoiceFormMode =
  { kind: "new" } | { kind: "edit"; id: string } | { kind: "revision"; sourceId: string };

type LineDraft = EditorLine & InvoiceLineFormValues;

interface FormDraft {
  partnerId: string;
  recipientContactName: string;
  recipientHonorific: "company" | "individual" | "none";
  title: string;
  issueDate: string;
  revenueDate: string;
  dueDate: string;
  pricesIncludeTax: boolean;
  note: string;
  paymentMethods: NonNullable<InvoiceFormOptions["paymentMethods"]>;
  paymentMethod: "bank_transfer" | "direct_debit" | "card" | "cash" | "";
  deliveryDate: string;
  deliveryDeadline: string;
  deliveryPlace: string;
  issuerContactName: string;
  internalMemo: string;
  revenueAccountId: string;
  segmentId: string;
  lines: LineDraft[];
  /** Chosen by hand: a change of the issue date, the partner or the account no longer moves it. */
  edited: { dueDate: boolean; revenueAccountId: boolean; segmentId: boolean };
}

const HEADER_FIELDS = new Set([
  "partnerId",
  "recipientContactName",
  "recipientHonorific",
  "lines",
  "title",
  "issueDate",
  "revenueDate",
  "dueDate",
  "pricesIncludeTax",
  "note",
  "paymentMethod",
  "paymentMethods",
  "deliveryDate",
  "deliveryDeadline",
  "deliveryPlace",
  "issuerContactName",
  "internalMemo",
  "revenueAccountId",
  "segmentId",
]);
const LINE_FIELD = /^lines\.(\d+)\.(kind|date|name|quantity|unit|unitPrice|taxCategoryCode)$/;

function blankLine(key: string): LineDraft {
  return { ...blankEditorLine(key), kind: "amount", date: "" };
}

/**
 * 新規・編集 of a document (18 §8): the partner, the title, the dates and the tax of the unit prices,
 * for an invoice the revenue account and the segment, then the lines. The line amounts, the totals
 * per rate and the checklist are computed as the owner types (the same pure functions the server
 * runs); the server computes them again on save and on issue.
 */
export function InvoiceForm({
  deal = null,
  copiedFrom,
  mode,
  docType,
  options,
  showSegments,
  initial,
  supplierDetails = null,
  sourceNote,
  revisionSource,
  listQuery = "",
  completedHref,
}: {
  deal?: DocumentDeal | null;
  copiedFrom?: string;
  mode: InvoiceFormMode;
  docType: InvoiceDocType;
  options: InvoiceFormOptions;
  showSegments: boolean;
  initial: InvoiceDraftFormValues;
  supplierDetails?: DraftDocumentInput["supplierDetails"];
  /** 「見積書 QT-… から作成」 for a conversion. */
  sourceNote?: string | null;
  revisionSource?: InvoiceRef | null;
  listQuery?: string;
  completedHref?: string;
}) {
  const [savedSelection, setSavedSelection] = useState(deal?.value ?? "");
  const [selection, setSelection] = useState<string | undefined>(
    deal?.title ? deal.value : undefined,
  );
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  const [dirty, setDirty] = useState(false);
  const [newPartners, setNewPartners] = useState<InvoiceFormOptions["partners"]>([]);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [showAccounting, setShowAccounting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [persistedId, setPersistedId] = useState(mode.kind === "edit" ? mode.id : null);
  const navigation = useDraftNavigation(dirty);
  const advance = initial.advance;
  const isInvoice = docType === "invoice" && !advance;
  const [advances, setAdvances] = useState(() =>
    (initial.advances ?? []).map((a) => ({ ...a, amount: formatYen(BigInt(a.amount)) })),
  );
  const revisionUnavailable = revisionSource?.status === "void";
  const editorNote = revisionSource
    ? revisionUnavailable
      ? `元の見積書 ${revisionSource.number} は無効です。この修正版は発行できません。`
      : `修正版 · 元の見積書 ${revisionSource.number}`
    : sourceNote;
  const dueLabel = INVOICE_DUE_DATE_LABELS[docType];

  const partnerOptions = [...options.partners, ...newPartners];
  const partners = new Map(partnerOptions.map((partner) => [partner.id, partner]));
  function dueDateFor(partnerId: string, issueDate: string, revenueDate: string) {
    const date = isInvoice && revenueDate ? revenueDate : issueDate;
    const company = options.billing;
    const terms =
      partners.get(partnerId)?.billingTerms ??
      (company
        ? {
            closingDay: company.billingClosingDay,
            dueMonths: company.billingDueMonths,
            dueDay: company.billingDueDay,
          }
        : null);
    return suggestedDueDate(docType, issueDate, date, terms);
  }
  const defaultAccount = (partnerId: string) => defaultRevenueAccountId(options, partnerId);
  const defaultSegment = (accountId: string, partnerId: string) =>
    defaultSegmentId(options, accountId, partnerId);

  const [draft, setDraft] = useState<FormDraft>(() => {
    const revenueAccountId = initial.revenueAccountId || defaultAccount(initial.partnerId);
    return {
      partnerId: initial.partnerId,
      recipientContactName: initial.recipientContactName,
      recipientHonorific: initial.recipientHonorific,
      title: initial.title,
      issueDate: initial.issueDate,
      revenueDate: initial.revenueDate ?? "",
      dueDate:
        docType === "invoice" && mode.kind !== "edit"
          ? dueDateFor(initial.partnerId, initial.issueDate, initial.revenueDate ?? "")
          : initial.dueDate,
      pricesIncludeTax: initial.pricesIncludeTax,
      note: initial.note,
      paymentMethods: initialPaymentMethods(initial, options, mode.kind === "edit" || !!copiedFrom),
      paymentMethod: initial.paymentMethod,
      deliveryDate: initial.deliveryDate ?? "",
      deliveryDeadline: initial.deliveryDeadline ?? "",
      deliveryPlace: initial.deliveryPlace ?? "",
      issuerContactName: initial.issuerContactName,
      internalMemo: initial.internalMemo,
      revenueAccountId,
      segmentId: initial.segmentId || defaultSegment(revenueAccountId, initial.partnerId),
      lines:
        initial.lines.length > 0
          ? initial.lines.map((line, index) => ({
              ...line,
              kind: line.kind ?? "amount",
              key: `line-${index}`,
            }))
          : [blankLine("line-0")],
      edited: {
        dueDate:
          mode.kind === "edit" &&
          (initial.recurring === true ||
            initial.dueDate !==
              dueDateFor(initial.partnerId, initial.issueDate, initial.revenueDate ?? "")),
        revenueAccountId: initial.revenueAccountId !== "",
        segmentId: initial.segmentId !== "",
      },
    };
  });

  function change(patch: Partial<FormDraft>) {
    setDirty(true);
    setError(null);
    setDraft({ ...draft, ...patch });
  }

  function changePartner(partnerId: string) {
    if (partnerId !== draft.partnerId) setAdvances([]);
    const selected = partners.get(partnerId);
    const revenueAccountId = draft.edited.revenueAccountId
      ? draft.revenueAccountId
      : defaultAccount(partnerId);
    change({
      partnerId,
      dueDate: draft.edited.dueDate
        ? draft.dueDate
        : dueDateFor(partnerId, draft.issueDate, draft.revenueDate),
      recipientContactName:
        selected?.contactName ?? (draft.partnerId ? "" : draft.recipientContactName),
      recipientHonorific: selected?.recipientHonorific ?? "company",
      revenueAccountId,
      segmentId: draft.edited.segmentId
        ? draft.segmentId
        : defaultSegment(revenueAccountId, partnerId),
    });
  }

  function changeDates(issueDate: string, revenueDate: string) {
    change({
      issueDate,
      revenueDate,
      dueDate: draft.edited.dueDate
        ? draft.dueDate
        : dueDateFor(draft.partnerId, issueDate, revenueDate),
    });
  }

  const [percentage, setPercentage] = useState("100");
  function applyPercentage() {
    if (!initial.orderLines) return;
    const lines = initial.orderLines.flatMap((line, index) => {
      const row = initial.orderQuantities?.find((r) => r.id === line.orderLineId);
      if (!row) return line.kind === "text" ? [{ ...line, key: "line-" + index }] : [];
      const quantity = orderPercentage(row, percentage);
      return quantity && quantity !== "0" ? [{ ...line, key: "line-" + index, quantity }] : [];
    });
    changeLines(lines);
  }
  function changeLines(lines: EditorLine[]) {
    change({
      ...draft,
      lines: lines.map((line) => ({
        ...line,
        kind: line.kind ?? "amount",
        date: line.date ?? "",
      })),
    });
  }

  // The amounts as the server computes them: lines with a quantity and a unit price.
  const issueDate = isCalendarDate(draft.issueDate) ? draft.issueDate : null;
  const date = draft.revenueDate || draft.issueDate;
  const revenueDate = isCalendarDate(date) ? date : null;
  const partner = partners.get(draft.partnerId);
  const rounding = partner?.invoiceRounding ?? options.billing?.invoiceRounding;
  const { parsed, totals, ruleProblems } = draftLineTotals(draft.lines, {
    pricesIncludeTax: draft.pricesIncludeTax,
    date: revenueDate,
    rounding,
    taxRules: options.taxRules,
  });
  const addressee = recipientAddressee(
    partner?.legalName ?? partner?.name ?? "",
    draft.recipientContactName,
    "御中",
    draft.recipientHonorific,
  );
  const checklist = issueDate
    ? invoiceChecklist({
        advance,
        issuer: options.issuer,
        issueDate,
        recipientName: partner?.legalName ?? partner?.name ?? null,
        recipientHonorific: draft.recipientHonorific,
        lines: draft.lines.map((line) => ({
          name: line.name,
          date: isCalendarDate(line.date) ? line.date : null,
          taxCategoryCode: line.taxCategoryCode,
        })),
        totals,
      })
    : null;

  const fiscalYear = options.fiscalYears.find(
    (year) => revenueDate && year.startDate <= revenueDate && year.endDate >= revenueDate,
  );
  const issueDateHelp =
    (!isInvoice || draft.revenueDate) &&
    issueDate &&
    !options.fiscalYears.some((year) => year.startDate <= issueDate && year.endDate >= issueDate)
      ? `${formatDate(issueDate)} を含む会計期間がありません`
      : null;
  let revenueDateHelp: string | null = null;
  if (isInvoice && revenueDate) {
    if (!fiscalYear) revenueDateHelp = `${formatDate(revenueDate)} を含む会計期間がありません`;
    else if (fiscalYear.status === "closed")
      revenueDateHelp = "決算を確定した会計期間には発行できません";
    else if (fiscalYear.status === "closing")
      revenueDateHelp = "決算整理中の会計期間には発行できません";
    else if (fiscalYear.lockedThrough && revenueDate <= fiscalYear.lockedThrough)
      revenueDateHelp = `${formatDate(fiscalYear.lockedThrough)} までは締めています。設定 › 会計期間 で締めを戻してください`;
  }

  const available = isInvoice
    ? (options.advances ?? []).filter((a) => a.partnerId === draft.partnerId)
    : [];
  const missing = advances.filter(
    (a) => !available.some((source) => source.invoiceId === a.invoiceId),
  );
  const due = invoiceDueNow(
    totals?.total ?? 0n,
    advances.map((a) => ({ amount: parseYenInput(a.amount) ?? 0n })),
  );
  function chooseAdvance(
    { invoiceId, number, name }: Omit<(typeof advances)[number], "amount">,
    amount: string | null,
  ) {
    setDirty(true);
    setError(null);
    const others = advances.filter((a) => a.invoiceId !== invoiceId);
    setAdvances(amount === null ? others : [...others, { invoiceId, number, name, amount }]);
  }
  const values: InvoiceDraftFormValues = {
    advance,
    advances,
    docType,
    partnerId: draft.partnerId,
    recipientContactName: draft.recipientContactName,
    recipientHonorific: draft.recipientHonorific,
    title: draft.title,
    issueDate: draft.issueDate,
    revenueDate: isInvoice ? draft.revenueDate : "",
    dueDate: docType === "delivery" ? "" : draft.dueDate,
    pricesIncludeTax: draft.pricesIncludeTax,
    note: draft.note,
    paymentMethods: isInvoice ? draft.paymentMethods : undefined,
    paymentMethod: advance ? "" : draft.paymentMethod,
    deliveryDate: draft.deliveryDate,
    deliveryDeadline: draft.deliveryDeadline,
    deliveryPlace: draft.deliveryPlace,
    issuerContactName: draft.issuerContactName,
    internalMemo: draft.internalMemo,
    revenueAccountId: isInvoice ? draft.revenueAccountId : "",
    segmentId: isInvoice ? draft.segmentId : "",
    sourceInvoiceId: initial.sourceInvoiceId,
    dealOrderId: initial.dealOrderId,
    lines: draft.lines.map(({ key: _key, ...line }) => line),
  };
  const preview =
    issueDate && totals
      ? draftDocument(
          {
            ...values,
            advances: advances.map((a) => ({
              ...a,
              amount: String(parseYenInput(a.amount) ?? 0n),
            })),
            supplierDetails,
            title: values.title.trim() || null,
            note: values.note.trim() || null,
            issueDate,
            dueDate: isCalendarDate(values.dueDate) ? values.dueDate : null,
            deliveryDate: isCalendarDate(values.deliveryDate ?? "")
              ? (values.deliveryDate as CalendarDate)
              : null,
            deliveryDeadline: isCalendarDate(values.deliveryDeadline ?? "")
              ? (values.deliveryDeadline as CalendarDate)
              : null,
            lines: draft.lines.flatMap<DraftDocumentInput["lines"][number]>((line, index) => {
              const common = {
                date: isCalendarDate(line.date) ? line.date : null,
                name: line.name.trim() || "（品名未入力）",
              };
              if (line.kind === "text") return [{ kind: "text" as const, ...common }];
              const input = parsed[index];
              return input
                ? [{ kind: "amount" as const, ...input, ...common, unit: line.unit.trim() || null }]
                : [];
            }),
          },
          options,
          partner,
          totals,
        )
      : null;

  const reviewErrors: Record<string, string> = {};
  if (isInvoice && !draft.paymentMethods.length)
    reviewErrors.paymentMethods = requiredPaymentMethod;
  if (!partner?.isActive) reviewErrors.partnerId = "有効な取引先を選んでください";
  if (!issueDate || issueDateHelp)
    reviewErrors.issueDate = issueDateHelp ?? "発行日を入力してください";
  if (isInvoice && (!revenueDate || revenueDateHelp))
    reviewErrors.revenueDate = revenueDateHelp ?? "売上の計上日を入力してください";
  if (docType !== "payment_notice" && draft.dueDate && issueDate && draft.dueDate < issueDate) {
    reviewErrors.dueDate = "期限は発行日以後にしてください";
  }
  draft.lines.forEach((line, index) => {
    const key = `lines.${index}`;
    if (!line.name.trim()) reviewErrors[`${key}.name`] = "品名を入力してください";
    if (line.kind === "text") return;
    const errors = lineAmountErrors(line.quantity, line.unitPrice);
    if (errors.quantity) reviewErrors[`${key}.quantity`] = errors.quantity;
    if (errors.unitPrice) reviewErrors[`${key}.unitPrice`] = errors.unitPrice;
  });
  if (advance && !(parseYenInput(draft.lines[0]!.unitPrice) ?? 0n))
    reviewErrors["lines.0.unitPrice"] = "税込金額を入力してください";
  if (
    missing.length ||
    due < 0n ||
    advances.some((a) => {
      const amount = parseYenInput(a.amount) ?? 0n;
      return (
        amount <= 0n ||
        amount >
          BigInt(available.find((source) => source.invoiceId === a.invoiceId)?.remaining ?? "0")
      );
    })
  )
    reviewErrors.advances = "前受金の充当額を確認してください";
  if (isInvoice && !draft.lines.some((line) => line.kind === "amount")) {
    reviewErrors.lines = "請求書の発行には金額のある行を 1 行以上入れてください";
  }
  const issuanceProblems =
    checklist?.items.filter(
      (item) => item.state === "error" && (item.key === "issuer" || item.key === "amounts"),
    ) ?? [];
  const ready = Object.keys(reviewErrors).length === 0 && checklist?.ready === true;

  function review() {
    setChecking(true);
    if (!ready) {
      setPreviewOnly(false);
      requestAnimationFrame(() => {
        const form = document.getElementById(`${id}-form`);
        form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      });
      return;
    }
    if (revisionSource) setReviewOpen(true);
    else save(false);
  }

  function save(thenIssue: boolean) {
    if (pending || reviewErrors.paymentMethods) return;
    startTransition(async () => {
      let result;
      if (persistedId) result = await updateInvoiceDraftAction(persistedId, values, selection);
      else if (mode.kind === "revision")
        result = await createQuoteRevisionDraftAction(mode.sourceId, values, selection);
      else result = await createInvoiceDraftAction(values, selection, copiedFrom);
      if (!result.ok) {
        setError(result);
        setReviewOpen(false);
        setPreviewOnly(false);
        return;
      }

      setPersistedId(result.data.id);
      setSavedSelection(selection ?? savedSelection);
      setSelection(undefined);
      setDirty(false);
      setError(null);
      if (thenIssue) {
        const issued = await issueInvoiceAction(result.data.id);
        if (!issued.ok) {
          setError(issued);
          setReviewOpen(false);
          setPreviewOnly(false);
          toast("下書きは保存されました。発行できなかった理由を確認してください", {
            tone: "error",
          });
          return;
        }
        toast(
          issued.data.pdfDocumentId
            ? "書類を発行しました"
            : "書類を発行しました。詳細から PDF を証憑に保存できます",
        );
      } else {
        toast("下書きを保存しました");
      }
      router.push(completedHref ?? detailHref(result.data.id, listQuery));
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save(false);
  }

  const fieldError = (name: string) => {
    if (name === "issueDate" && isInvoice && !draft.revenueDate && issueDate) return undefined;
    const errorField =
      isInvoice && !draft.revenueDate && name === "revenueDate" ? "issueDate" : name;
    return (
      error?.fieldErrors[name] ??
      error?.fieldErrors[errorField] ??
      (checking ? reviewErrors[name] : undefined)
    );
  };
  const shows = (field: string) => {
    if (field === "advances") return true;
    if (HEADER_FIELDS.has(field)) {
      if (field === "revenueDate") return isInvoice;
      if (field === "dueDate") return dueLabel !== null;
      if (field === "paymentMethods") return isInvoice;
      if (field === "paymentMethod") return !advance && docType !== "delivery";
      if (field === "revenueAccountId" || field === "segmentId") return isInvoice;
      return true;
    }
    const match = LINE_FIELD.exec(field);
    return match !== null && Number(match[1]) < draft.lines.length;
  };
  const alerts = formLevelErrors(error, shows);
  const field = (name: string) => `${id}-${name}`;

  const accountingError = Boolean(fieldError("revenueAccountId") || fieldError("segmentId"));
  const priceControls = (
    <label className="flex flex-wrap items-center gap-1.5 text-[12px] font-bold text-muted">
      単価の税
      <Select
        id={field("prices")}
        value={draft.pricesIncludeTax ? "inclusive" : "exclusive"}
        onChange={(event) =>
          change({ pricesIncludeTax: event.currentTarget.value === "inclusive" })
        }
        aria-invalid={fieldError("pricesIncludeTax") ? true : undefined}
      >
        <option value="exclusive">税抜</option>
        <option value="inclusive">税込</option>
      </Select>
      {fieldError("pricesIncludeTax") ? (
        <span role="alert" className="text-danger">
          {fieldError("pricesIncludeTax")}
        </span>
      ) : null}
    </label>
  );

  return (
    <form id={field("form")} onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="flex gap-2" role="group" aria-label="作成画面の表示">
        <Button
          size="sm"
          variant={previewOnly ? "secondary" : "primary"}
          aria-pressed={!previewOnly}
          onClick={() => setPreviewOnly(false)}
        >
          入力
        </Button>
        <Button
          size="sm"
          variant={previewOnly ? "primary" : "secondary"}
          aria-pressed={previewOnly}
          onClick={() => setPreviewOnly(true)}
        >
          仕上がり
        </Button>
      </div>
      <div className="min-w-0">
        <div className={`min-w-0 flex-col gap-5 ${previewOnly ? "hidden" : "flex"}`}>
          {editorNote ? (
            <p className="rounded-lg bg-surface-2 px-3.5 py-2.5 text-[14px]">{editorNote}</p>
          ) : null}
          {alerts.length > 0 ? (
            <div
              role="alert"
              className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger"
            >
              {alerts.map((message) => (
                <p key={message}>{message}</p>
              ))}
            </div>
          ) : null}

          <section aria-label="基本情報" className="grid min-w-0 gap-3 sm:grid-cols-2">
            <FormField
              label="取引先"
              htmlFor={field("partner")}
              required
              error={fieldError("partnerId")}
            >
              <PartnerPicker
                allowCreate={docType !== "purchase_order" && docType !== "payment_notice"}
                id={field("partner")}
                partners={partnerOptions}
                selectedId={draft.partnerId}
                invalid={Boolean(fieldError("partnerId"))}
                onSelect={changePartner}
                onCreated={(created) => {
                  setNewPartners((current) => [...current, created]);
                  changePartner(created.id);
                }}
              />
            </FormField>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2">
              <FormField
                label="担当者名（任意）"
                htmlFor={field("recipient-contact-name")}
                error={fieldError("recipientContactName")}
              >
                <Input
                  id={field("recipient-contact-name")}
                  value={draft.recipientContactName}
                  maxLength={RECIPIENT_CONTACT_NAME_MAX}
                  {...describedBy(field("recipient-contact-name"), {
                    error: fieldError("recipientContactName"),
                  })}
                  onChange={(event) => change({ recipientContactName: event.currentTarget.value })}
                />
              </FormField>
              <FormField
                label="敬称"
                htmlFor={field("recipient-honorific")}
                error={fieldError("recipientHonorific")}
              >
                <Select
                  id={field("recipient-honorific")}
                  value={draft.recipientHonorific}
                  onChange={(event) =>
                    change({
                      recipientHonorific: event.currentTarget
                        .value as FormDraft["recipientHonorific"],
                    })
                  }
                >
                  <option value="company">御中</option>
                  <option value="individual">様</option>
                  <option value="none">なし</option>
                </Select>
              </FormField>
            </div>
            <FormField
              label="件名"
              htmlFor={field("title")}
              error={fieldError("title")}
              className="sm:col-span-2"
            >
              <Input
                id={field("title")}
                value={draft.title}
                maxLength={200}
                aria-invalid={fieldError("title") ? true : undefined}
                onChange={(event) => change({ title: event.currentTarget.value })}
              />
            </FormField>
            <DealField
              deal={deal}
              partnerId={draft.partnerId}
              value={selection ?? savedSelection}
              copy={!!copiedFrom}
              delivery={docType === "delivery"}
              onChange={(value) => {
                setSelection(value);
                setDirty(true);
              }}
            />
            <FormField
              label="発行日"
              htmlFor={field("issue-date")}
              required
              error={fieldError("issueDate")}
            >
              <Input
                id={field("issue-date")}
                type="date"
                value={draft.issueDate}
                aria-invalid={fieldError("issueDate") ? true : undefined}
                onChange={(event) => changeDates(event.currentTarget.value, draft.revenueDate)}
              />
            </FormField>
            {isInvoice ? (
              <FormField
                label="売上の計上日"
                htmlFor={field("revenue-date")}
                className={draft.revenueDate ? "min-w-0" : "min-w-0 text-muted"}
                error={fieldError("revenueDate") ?? revenueDateHelp ?? undefined}
              >
                <Input
                  id={field("revenue-date")}
                  type="date"
                  className={draft.revenueDate ? "min-w-0" : "min-w-0 text-muted"}
                  value={draft.revenueDate || draft.issueDate}
                  aria-invalid={Boolean(fieldError("revenueDate") || revenueDateHelp)}
                  onChange={(event) =>
                    changeDates(
                      draft.issueDate,
                      event.currentTarget.value === draft.issueDate
                        ? ""
                        : event.currentTarget.value,
                    )
                  }
                />
              </FormField>
            ) : null}
            {dueLabel ? (
              <FormField label={dueLabel} htmlFor={field("due-date")} error={fieldError("dueDate")}>
                <Input
                  id={field("due-date")}
                  type="date"
                  value={draft.dueDate}
                  aria-invalid={fieldError("dueDate") ? true : undefined}
                  onChange={(event) =>
                    change({
                      dueDate: event.currentTarget.value,
                      edited: { ...draft.edited, dueDate: true },
                    })
                  }
                />
              </FormField>
            ) : null}
            {isInvoice ? (
              <PaymentMethods
                value={draft.paymentMethods}
                cardAvailable={!!options.cardPaymentAvailable}
                onChange={(paymentMethods) => change({ paymentMethods })}
                error={fieldError("paymentMethods")}
              />
            ) : null}
            {!advance && (
              <DeliveryFields
                type={docType}
                values={draft}
                change={(patch) => change(patch as Partial<FormDraft>)}
                error={fieldError}
              />
            )}
            <FormField
              label="自社担当（任意）"
              htmlFor={field("issuer-contact-name")}
              error={fieldError("issuerContactName")}
            >
              <Input
                id={field("issuer-contact-name")}
                value={draft.issuerContactName}
                maxLength={RECIPIENT_CONTACT_NAME_MAX}
                onChange={(event) => change({ issuerContactName: event.currentTarget.value })}
              />
            </FormField>
          </section>

          {issueDateHelp ? (
            <p role="status" className="text-[13px] text-warn">
              {issueDateHelp}
            </p>
          ) : null}
          {advance ? (
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <FormField
                label="内容"
                htmlFor={field("content")}
                required
                error={fieldError("lines.0.name")}
              >
                <Input
                  id={field("content")}
                  value={draft.lines[0]!.name}
                  onChange={(e) =>
                    change({ lines: [{ ...draft.lines[0]!, name: e.target.value }] })
                  }
                />
              </FormField>
              <FormField
                label="金額（税込・円）"
                htmlFor={field("amount")}
                required
                error={fieldError("lines.0.unitPrice")}
              >
                <MoneyInput
                  id={field("amount")}
                  value={draft.lines[0]!.unitPrice}
                  onValueChange={(unitPrice) =>
                    change({ lines: [{ ...draft.lines[0]!, unitPrice }] })
                  }
                />
              </FormField>
            </div>
          ) : (
            <InvoiceLinesEditor
              orderQuantities={initial.orderQuantities}
              idPrefix={id}
              lines={draft.lines}
              onLinesChange={changeLines}
              parsed={parsed}
              rounding={rounding}
              taxCategories={options.taxCategories}
              taxDate={date}
              pricesIncludeTax={draft.pricesIncludeTax}
              withDate
              compact
              allowTextLines
              itemSuggestions={options.itemSuggestions}
              items={options.items}
              taxRules={options.taxRules}
              supplier={docType === "purchase_order" || docType === "payment_notice"}
              controls={
                <>
                  {priceControls}
                  {initial.orderLines && (
                    <div className="flex items-end gap-1.5">
                      <label className="grid gap-1.5 text-[12px] font-bold text-muted">
                        受注に対する割合（%）
                        <Input
                          className="w-20 num max-lg:min-h-11"
                          inputMode="numeric"
                          value={percentage}
                          onChange={(e) => setPercentage(e.target.value)}
                        />
                      </label>
                      <Button
                        className="max-lg:min-h-11"
                        disabled={!/^(?:[1-9][0-9]?|100)$/.test(percentage)}
                        onClick={applyPercentage}
                      >
                        数量に反映
                      </Button>
                    </div>
                  )}
                </>
              }
              fieldError={fieldError}
              ruleProblems={ruleProblems}
            />
          )}
          {available.length + missing.length > 0 ? (
            <section aria-labelledby={field("advances")}>
              <h2 id={field("advances")} className="mb-2 text-[14px] font-bold">
                前受金
              </h2>
              <Table label="前受金">
                <TableHead {...ADVANCE_COLUMNS}>
                  <Th>番号・内容</Th>
                  <Th sm="hide">入金日</Th>
                  <Th sm="hide" align="right">
                    残り（円）
                  </Th>
                  <Th align="right">充当額（円）</Th>
                </TableHead>
                {[...missing, ...available].map((source) => {
                  const selected = advances.find((a) => a.invoiceId === source.invoiceId);
                  const open = "remaining" in source ? source : null;
                  const limit = open ? advanceLimit(BigInt(open.remaining), due) : 0n;
                  return (
                    <TableRow {...ADVANCE_COLUMNS} key={source.invoiceId}>
                      <Td className="min-w-0">
                        <label className="flex min-h-11 items-center gap-2.5">
                          <input
                            type="checkbox"
                            className="size-4 shrink-0 accent-primary"
                            checked={!!selected}
                            disabled={!selected && limit <= 0n}
                            onChange={(event) =>
                              chooseAdvance(source, event.target.checked ? formatYen(limit) : null)
                            }
                          />
                          <span className="min-w-0">
                            <span className="num block font-bold whitespace-nowrap">
                              {source.number}
                            </span>
                            <span className="block text-xs break-words text-muted">
                              {source.name}
                              {open ? (
                                <span className="num md:hidden">
                                  {" "}
                                  · 残り {formatYenDisplay(BigInt(open.remaining))} 円
                                </span>
                              ) : null}
                            </span>
                          </span>
                        </label>
                      </Td>
                      <Td sm="hide" className="num">
                        {open ? formatDate(open.lastPaid) : "—"}
                      </Td>
                      <Td sm="hide" align="right">
                        {open ? formatYenDisplay(BigInt(open.remaining)) : "0"}
                      </Td>
                      <Td align="right">
                        {selected ? (
                          <MoneyInput
                            aria-label={`${source.number} の充当額（円）`}
                            className="w-full"
                            value={selected.amount}
                            onValueChange={(amount) => chooseAdvance(source, amount)}
                          />
                        ) : (
                          "—"
                        )}
                      </Td>
                    </TableRow>
                  );
                })}
              </Table>
            </section>
          ) : null}
          {fieldError("advances") ? (
            <p role="alert" className="text-[13px] font-bold text-danger">
              {fieldError("advances")}
            </p>
          ) : null}
          {fieldError("lines") ? (
            <p role="alert" className="text-[13px] font-bold text-danger">
              {fieldError("lines")}
            </p>
          ) : null}

          {checking && issuanceProblems.length > 0 ? (
            <ul role="alert" className="space-y-1 text-[13px] text-danger">
              {issuanceProblems.map((item) => (
                <li key={item.key}>{item.detail}</li>
              ))}
            </ul>
          ) : null}
          <FormField
            label="備考"
            htmlFor={field("note")}
            error={fieldError("note")}
            help="1,000 字まで"
          >
            <Textarea
              id={field("note")}
              value={draft.note}
              maxLength={1000}
              rows={2}
              onChange={(event) => change({ note: event.currentTarget.value })}
            />
          </FormField>
          <FormField
            label="社内メモ"
            htmlFor={field("internal-memo")}
            error={fieldError("internalMemo")}
          >
            <Textarea
              id={field("internal-memo")}
              value={draft.internalMemo}
              maxLength={1000}
              rows={2}
              onChange={(event) => change({ internalMemo: event.currentTarget.value })}
            />
          </FormField>

          {isInvoice ? (
            <details
              open={showAccounting || accountingError}
              onToggle={(event) => {
                if (!accountingError) setShowAccounting(event.currentTarget.open);
              }}
              className="rounded-lg border border-border px-3 py-2.5"
            >
              <summary className="cursor-pointer text-[14px] font-bold">会計設定</summary>
              <div className="mt-3">
                <RevenueFieldset
                  idPrefix={id}
                  options={options}
                  showSegments={showSegments}
                  revenueAccountId={draft.revenueAccountId}
                  segmentId={draft.segmentId}
                  onAccountChange={(revenueAccountId) =>
                    change({
                      revenueAccountId,
                      segmentId: draft.edited.segmentId
                        ? draft.segmentId
                        : defaultSegment(revenueAccountId, draft.partnerId),
                      edited: { ...draft.edited, revenueAccountId: true },
                    })
                  }
                  onSegmentChange={(segmentId) =>
                    change({ segmentId, edited: { ...draft.edited, segmentId: true } })
                  }
                  fieldError={fieldError}
                />
              </div>
            </details>
          ) : null}
        </div>

        <div className={`min-w-0 ${previewOnly ? "block" : "hidden"}`}>
          <InvoiceLivePreview
            document={preview}
            values={values}
            pending={pending}
            previewInvoiceId={mode.kind === "edit" ? mode.id : undefined}
          />
        </div>
      </div>

      <div className="sticky bottom-[calc(63px+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface py-3 md:bottom-0">
        <div className="flex min-w-0 grow basis-full flex-wrap items-baseline gap-x-3 gap-y-1 md:basis-0">
          <span className="num text-[14px] font-bold">
            合計（税込）{totals ? `${formatYenDisplay(totals.total)} 円` : "—"}
          </span>
          {advances.length > 0 && (
            <>
              <span className="num text-[13px] whitespace-nowrap text-muted">
                前受金 −{formatYenDisplay((totals?.total ?? 0n) - due)} 円
              </span>
              <span className="num text-[14px] font-bold whitespace-nowrap">
                今回の請求額 {formatYenDisplay(due)} 円
              </span>
            </>
          )}
          {!advance && (
            <InvoiceTotalsSummary
              totals={totals}
              pricesIncludeTax={draft.pricesIncludeTax}
              hasDate={issueDate !== null}
              noDateText="発行日を入れると集計します"
              compact
            />
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            className="min-h-11"
            disabled={pending || !!reviewErrors.paymentMethods}
          >
            {pending ? "処理中…" : "下書きを保存"}
          </Button>
          <Button
            variant="primary"
            className="min-h-11"
            disabled={pending || revisionUnavailable || !!reviewErrors.paymentMethods}
            onClick={review}
          >
            発行内容を確認
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={reviewOpen}
        title={
          advance
            ? "前受金の請求書の発行内容"
            : revisionSource
              ? "修正版の発行内容"
              : `${INVOICE_DOC_TYPE_LABELS[docType]}の発行内容`
        }
        confirmLabel={revisionSource ? "修正版を発行" : "発行"}
        pending={pending}
        onConfirm={() => save(true)}
        onCancel={() => setReviewOpen(false)}
      >
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          <dt className="text-muted">宛名</dt>
          <dd className="break-words">
            <div>{addressee.name}</div>
            {addressee.contactLine ? <div>{addressee.contactLine}</div> : null}
          </dd>
          <dt className="text-muted">発行日</dt>
          <dd className="num">{issueDate ? displayDate(issueDate) : "—"}</dd>
          <dt className="text-muted">合計（税込）</dt>
          <dd className="num">{totals ? `${formatYenDisplay(totals.total)} 円` : "—"}</dd>
          <dt className="text-muted">番号</dt>
          <dd>発行時に確定します</dd>
        </dl>
        {advance && (
          <p className="mt-3">発行では売上を計上しません。入金したときに前受金に計上します</p>
        )}
        {advances.length > 0 && <p className="num mt-3">今回の請求額 {formatYenDisplay(due)} 円</p>}
        {isInvoice && totals && revenueDate ? (
          <p className="mt-3">
            {formatDate(revenueDate)} 付で売掛金 {formatYenDisplay(totals.total)}{" "}
            円と売上を計上します。
          </p>
        ) : null}
        <p className="mt-2 text-[13px] text-muted">
          {revisionSource
            ? `修正版を発行すると元の見積書 ${revisionSource.number} を無効にします。`
            : "発行した書類の内容は確定します。"}
          宛先への送付は発行後に操作できます。
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={navigation.destination !== null}
        title="未保存の入力があります"
        confirmLabel="移動する"
        onCancel={navigation.cancelNavigation}
        onConfirm={() => {
          if (navigation.destination) router.push(navigation.destination);
          navigation.cancelNavigation();
        }}
      >
        <p>移動すると編集中の内容が失われます。残すには下書きを保存してください。</p>
      </ConfirmDialog>
    </form>
  );
}
