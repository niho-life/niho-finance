"use client";

import type {
  InvoiceDraftFormValues,
  InvoiceFormOptions,
  InvoiceLineFormValues,
  InvoiceRef,
} from "@niho-finance/db";
import {
  defaultDueDate,
  displayDate,
  INVOICE_DOC_TYPE_LABELS,
  INVOICE_DUE_DATE_LABELS,
  invoiceChecklist,
  isCalendarDate,
  parseQuantity,
  parseYenInput,
  RECIPIENT_CONTACT_NAME_MAX,
  type CalendarDate,
  type InvoiceDocType,
} from "@niho-finance/ledger";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { describedBy, FormField, Input, Select, Textarea } from "@/components/ui/form";
import { useToast } from "@/components/ui/toast";
import { formLevelErrors, type ActionError } from "@/lib/action-types";
import { formatYenDisplay } from "@/lib/format";
import { recipientAddressee } from "@/lib/recipient-addressee";
import { draftDocument, type DraftDocumentInput } from "../_lib/draft-document";
import { defaultRevenueAccountId, defaultSegmentId, draftLineTotals } from "../_lib/line-totals";
import {
  createInvoiceDraftAction,
  createQuoteRevisionDraftAction,
  issueInvoiceAction,
  updateInvoiceDraftAction,
} from "../actions";
import { InvoiceLivePreview } from "./invoice-live-preview";
import { InvoiceRecipientPicker } from "./recipient-picker";
import type { CreatedInvoicePartner } from "../actions";
import { detailHref } from "./list-query";
import { useDraftNavigation } from "./use-draft-navigation";
import {
  blankEditorLine,
  InvoiceLinesEditor,
  InvoiceTotalsSummary,
  RevenueFieldset,
  type EditorLine,
} from "./invoice-lines";

export type InvoiceFormMode =
  { kind: "new" } | { kind: "edit"; id: string } | { kind: "revision"; sourceId: string };

type LineDraft = EditorLine & InvoiceLineFormValues;

interface FormDraft {
  partnerId: string;
  recipientContactName: string;
  recipientHonorific: "company" | "individual" | "none";
  title: string;
  issueDate: string;
  dueDate: string;
  pricesIncludeTax: boolean;
  note: string;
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
  "dueDate",
  "pricesIncludeTax",
  "note",
  "paymentMethod",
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

function dueDateFor(docType: InvoiceDocType, issueDate: string): string {
  return isCalendarDate(issueDate) ? (defaultDueDate(docType, issueDate) ?? "") : "";
}

/**
 * 新規・編集 of a document (18 §8): the partner, the title, the dates and the tax of the unit prices,
 * for an invoice the revenue account and the segment, then the lines. The line amounts, the totals
 * per rate and the checklist are computed as the owner types (the same pure functions the server
 * runs); the server computes them again on save and on issue.
 */
export function InvoiceForm({
  mode,
  docType,
  options,
  initial,
  supplierDetails = null,
  sourceNote,
  revisionSource,
  listQuery = "",
}: {
  mode: InvoiceFormMode;
  docType: InvoiceDocType;
  options: InvoiceFormOptions;
  initial: InvoiceDraftFormValues;
  supplierDetails?: DraftDocumentInput["supplierDetails"];
  /** 「見積書 QT-… から作成」 for a conversion. */
  sourceNote?: string | null;
  revisionSource?: InvoiceRef | null;
  listQuery?: string;
}) {
  const id = useId();
  const router = useRouter();
  const toast = useToast();
  const [error, setError] = useState<ActionError | null>(null);
  const [pending, startTransition] = useTransition();
  const [dirty, setDirty] = useState(false);
  const [newPartners, setNewPartners] = useState<CreatedInvoicePartner[]>([]);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [showAccounting, setShowAccounting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [persistedId, setPersistedId] = useState(mode.kind === "edit" ? mode.id : null);
  const navigation = useDraftNavigation(dirty);
  const isInvoice = docType === "invoice";
  const revisionUnavailable = revisionSource?.status === "void";
  const editorNote = revisionSource
    ? revisionUnavailable
      ? `元の見積書 ${revisionSource.number} は無効です。この修正版は発行できません。`
      : `修正版 · 元の見積書 ${revisionSource.number}`
    : sourceNote;
  const dueLabel = INVOICE_DUE_DATE_LABELS[docType];

  const partnerOptions = [...options.partners, ...newPartners];
  const partners = new Map(partnerOptions.map((partner) => [partner.id, partner]));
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
      dueDate: initial.dueDate,
      pricesIncludeTax: initial.pricesIncludeTax,
      note: initial.note,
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
        dueDate: initial.dueDate !== dueDateFor(docType, initial.issueDate),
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
    const selected = partners.get(partnerId);
    const revenueAccountId = draft.edited.revenueAccountId
      ? draft.revenueAccountId
      : defaultAccount(partnerId);
    change({
      partnerId,
      recipientContactName:
        selected?.contactName ?? (draft.partnerId ? "" : draft.recipientContactName),
      recipientHonorific: selected?.recipientHonorific ?? "company",
      revenueAccountId,
      segmentId: draft.edited.segmentId
        ? draft.segmentId
        : defaultSegment(revenueAccountId, partnerId),
    });
  }

  function changeIssueDate(issueDate: string) {
    change({
      issueDate,
      dueDate: draft.edited.dueDate ? draft.dueDate : dueDateFor(docType, issueDate),
    });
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
  const { parsed, totals, ruleProblems } = draftLineTotals(draft.lines, {
    pricesIncludeTax: draft.pricesIncludeTax,
    date: issueDate,
    taxRules: options.taxRules,
  });
  const partner = partners.get(draft.partnerId);
  const addressee = recipientAddressee(
    partner?.legalName ?? partner?.name ?? "",
    draft.recipientContactName,
    "御中",
    draft.recipientHonorific,
  );
  const checklist = issueDate
    ? invoiceChecklist({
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

  const fiscalYear = issueDate
    ? options.fiscalYears.find((year) => year.startDate <= issueDate && year.endDate >= issueDate)
    : undefined;
  let issueDateHelp: string | null = null;
  if (issueDate && !fiscalYear) {
    issueDateHelp = `${displayDate(issueDate)} を含む会計期間がありません。保存はできますが、発行には会計期間が要ります`;
  } else if (isInvoice && fiscalYear?.status === "closed") {
    issueDateHelp = "決算を確定した会計期間には発行できません";
  } else if (isInvoice && fiscalYear?.status === "closing") {
    issueDateHelp = "決算整理中の会計期間には発行できません。発行日を変えてください";
  } else if (
    isInvoice &&
    issueDate &&
    fiscalYear?.lockedThrough &&
    issueDate <= fiscalYear.lockedThrough
  ) {
    issueDateHelp = `${displayDate(fiscalYear.lockedThrough)} までは締めています。この発行日では発行できません`;
  }

  const values: InvoiceDraftFormValues = {
    docType,
    partnerId: draft.partnerId,
    recipientContactName: draft.recipientContactName,
    recipientHonorific: draft.recipientHonorific,
    title: draft.title,
    issueDate: draft.issueDate,
    dueDate: docType === "delivery" ? "" : draft.dueDate,
    pricesIncludeTax: draft.pricesIncludeTax,
    note: draft.note,
    paymentMethod: draft.paymentMethod,
    deliveryDate: draft.deliveryDate,
    deliveryDeadline: draft.deliveryDeadline,
    deliveryPlace: draft.deliveryPlace,
    issuerContactName: draft.issuerContactName,
    internalMemo: draft.internalMemo,
    revenueAccountId: isInvoice ? draft.revenueAccountId : "",
    segmentId: isInvoice ? draft.segmentId : "",
    sourceInvoiceId: initial.sourceInvoiceId,
    lines: draft.lines.map(({ key: _key, ...line }) => line),
  };
  const preview =
    issueDate && totals
      ? draftDocument(
          {
            ...values,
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
  if (!partner?.isActive) reviewErrors.partnerId = "有効な取引先を選んでください";
  if (!issueDate || issueDateHelp)
    reviewErrors.issueDate = issueDateHelp ?? "発行日を入力してください";
  if (docType !== "payment_notice" && draft.dueDate && issueDate && draft.dueDate < issueDate) {
    reviewErrors.dueDate = "期限は発行日以後にしてください";
  }
  draft.lines.forEach((line, index) => {
    const key = `lines.${index}`;
    if (!line.name.trim()) reviewErrors[`${key}.name`] = "品名を入力してください";
    if (line.kind === "text") return;
    if (parseQuantity(line.quantity) === null)
      reviewErrors[`${key}.quantity`] = "数量を確認してください（0 より大きく、小数 2 桁まで）";
    if (parseYenInput(line.unitPrice, { allowNegative: true }) === null)
      reviewErrors[`${key}.unitPrice`] = "単価を円の整数で入力してください";
  });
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
    if (pending) return;
    startTransition(async () => {
      let result;
      if (persistedId) result = await updateInvoiceDraftAction(persistedId, values);
      else if (mode.kind === "revision")
        result = await createQuoteRevisionDraftAction(mode.sourceId, values);
      else result = await createInvoiceDraftAction(values);
      if (!result.ok) {
        setError(result);
        setReviewOpen(false);
        setPreviewOnly(false);
        return;
      }

      setPersistedId(result.data.id);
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
      router.push(detailHref(result.data.id, listQuery));
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save(false);
  }

  const fieldError = (name: string) =>
    error?.fieldErrors[name] ?? (checking ? reviewErrors[name] : undefined);
  const shows = (field: string) => {
    if (HEADER_FIELDS.has(field)) {
      if (field === "dueDate") return dueLabel !== null;
      if (field === "paymentMethod") return docType !== "delivery";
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
              <InvoiceRecipientPicker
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
                onChange={(event) => changeIssueDate(event.currentTarget.value)}
              />
            </FormField>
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
            {docType === "delivery" ? (
              <FormField
                label="納品日"
                htmlFor={field("delivery-date")}
                error={fieldError("deliveryDate")}
              >
                <Input
                  id={field("delivery-date")}
                  type="date"
                  value={draft.deliveryDate || draft.issueDate}
                  onChange={(event) => change({ deliveryDate: event.currentTarget.value })}
                />
              </FormField>
            ) : null}
            {docType === "purchase_order" || docType === "quote" ? (
              <>
                <FormField
                  label="納品期限"
                  htmlFor={field("delivery-deadline")}
                  error={fieldError("deliveryDeadline")}
                >
                  <Input
                    id={field("delivery-deadline")}
                    type="date"
                    min={draft.issueDate}
                    value={draft.deliveryDeadline}
                    onChange={(event) => change({ deliveryDeadline: event.currentTarget.value })}
                  />
                </FormField>
                <FormField
                  label="納品場所"
                  htmlFor={field("delivery-place")}
                  error={fieldError("deliveryPlace")}
                >
                  <Input
                    id={field("delivery-place")}
                    value={draft.deliveryPlace}
                    maxLength={200}
                    onChange={(event) => change({ deliveryPlace: event.currentTarget.value })}
                  />
                </FormField>
              </>
            ) : null}
            {docType !== "delivery" ? (
              <FormField
                label="お支払方法（書類に記載）"
                htmlFor={field("payment-method")}
                error={fieldError("paymentMethod")}
              >
                <Select
                  id={field("payment-method")}
                  value={draft.paymentMethod}
                  onChange={(event) =>
                    change({
                      paymentMethod: event.currentTarget.value as FormDraft["paymentMethod"],
                    })
                  }
                >
                  <option value="">記載しない</option>
                  <option value="bank_transfer">銀行振込</option>
                  <option value="direct_debit">口座振替</option>
                  <option value="card">カード</option>
                  {docType === "purchase_order" ? <option value="cash">現金</option> : null}
                </Select>
              </FormField>
            ) : null}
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
          <InvoiceLinesEditor
            idPrefix={id}
            lines={draft.lines}
            onLinesChange={changeLines}
            parsed={parsed}
            taxCategories={options.taxCategories}
            pricesIncludeTax={draft.pricesIncludeTax}
            withDate
            compact
            allowTextLines
            itemSuggestions={options.itemSuggestions}
            controls={priceControls}
            fieldError={fieldError}
            ruleProblems={ruleProblems}
          />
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
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="num text-[14px] font-bold">
            合計（税込）{totals ? `${formatYenDisplay(totals.total)} 円` : "—"}
          </span>
          <InvoiceTotalsSummary
            totals={totals}
            pricesIncludeTax={draft.pricesIncludeTax}
            hasDate={issueDate !== null}
            noDateText="発行日を入れると集計します"
            compact
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending}>
            {pending ? "処理中…" : "下書きを保存"}
          </Button>
          <Button variant="primary" disabled={pending || revisionUnavailable} onClick={review}>
            発行内容を確認
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={reviewOpen}
        title={
          revisionSource ? "修正版の発行内容" : `${INVOICE_DOC_TYPE_LABELS[docType]}の発行内容`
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
        {isInvoice && totals && issueDate ? (
          <p className="mt-3">
            {displayDate(issueDate)} 付で売掛金 {formatYenDisplay(totals.total)}{" "}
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
